import { Body, Controller, Get, HttpCode, Injectable, Module, Post, Req, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { and, eq, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { AuthUser, effectivePermissions, MODULE_ACTIONS, PasswordReset, Role } from '@pos/shared';
import { config } from '../../config';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, Public, RequestUser, TerminalTokenPayload, UserTokenPayload, OverrideTokenPayload } from '../../common/auth';
import { ZodPipe } from '../../common/zod';
import { AuditService, NodeService, SettingsService } from '../../common/services';
import { readSigned } from '../../common/licence';
import { BusinessError } from '../../common/errors';

/** Simple per-key attempt limiter against PIN and password guessing. */
class AttemptLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private max = 8, private windowMs = 5 * 60_000) {}
  check(key: string) {
    const h = this.hits.get(key);
    if (h && h.n >= this.max && Date.now() < h.until) {
      throw new BusinessError('Too many failed attempts. Try again in a few minutes.', 429);
    }
  }
  fail(key: string) {
    const h = this.hits.get(key);
    if (!h || Date.now() > h.until) this.hits.set(key, { n: 1, until: Date.now() + this.windowMs });
    else h.n++;
  }
  ok(key: string) {
    this.hits.delete(key);
  }
}

const allPermissions = Object.entries(MODULE_ACTIONS).flatMap(([m, acts]) => acts.map((a) => `${m}:${a}`));

@Injectable()
export class AuthService {
  private limiter = new AttemptLimiter();
  constructor(
    private dbs: DbService,
    private jwt: JwtService,
    private audit: AuditService,
    private settings: SettingsService,
  ) {}

  /** The owner chooses a new password using a one-time code we gave them. */
  async resetPassword(code: string, password: string, ip: string) {
    const key = `reset:${ip}`;
    this.limiter.check(key);
    const r = readSigned<PasswordReset>(code);
    const shop = await this.settings.licence();
    const today = (await this.settings.now()).toISOString().slice(0, 10);
    const used = r && (await this.dbs.db.query.auditLog.findFirst({ where: and(eq(schema.auditLog.action, 'PASSWORD_RESET_BY_CODE'), eq(schema.auditLog.entity, r.id)) }));
    const u = r && (await this.dbs.db.query.user.findFirst({ where: eq(schema.user.username, r.username) }));
    if (!r || r.type !== 'reset' || r.shopId !== shop?.shopId || r.expires < today || used || !u) {
      this.limiter.fail(key);
      throw new BusinessError('This reset code is not valid or has already been used.');
    }
    await this.dbs.db.update(schema.user).set({ passwordHash: await bcrypt.hash(password, 10) }).where(eq(schema.user.id, u.id));
    this.limiter.ok(key);
    // entity holds the code id, so the same code cannot be used twice.
    await this.audit.log(null, u, 'PASSWORD_RESET_BY_CODE', r.id, u.id, { ip }, u.branchId);
    return { ok: true, username: u.username };
  }

  toAuthUser(u: typeof schema.user.$inferSelect): AuthUser {
    return {
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      role: u.role as Role,
      branchId: u.branchId,
      permissions: [...effectivePermissions(u)],
    };
  }

  private async issue(u: typeof schema.user.$inferSelect) {
    await this.dbs.db.update(schema.user).set({ lastLoginAt: new Date() }).where(eq(schema.user.id, u.id));
    const payload: UserTokenPayload = { typ: 'user', sub: u.id };
    return { accessToken: await this.jwt.signAsync(payload, { expiresIn: config.accessTokenTtl }), user: this.toAuthUser(u) };
  }

  async login(username: string, password: string, ip: string) {
    const key = `pw:${ip}:${username.toLowerCase()}`;
    this.limiter.check(key);
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.username, username.toLowerCase()) });
    if (!u || !u.isActive || !(await bcrypt.compare(password, u.passwordHash))) {
      this.limiter.fail(key);
      await this.audit.log(null, u ?? null, 'LOGIN_FAILED', 'user', u?.id, { username, ip });
      throw new UnauthorizedException('Wrong username or password');
    }
    this.limiter.ok(key);
    await this.audit.log(null, u, 'LOGIN', 'user', u.id, { ip }, u.branchId);
    return this.issue(u);
  }

  async pinLogin(userId: string, pin: string, terminal: { id: string; branchId: string } | null) {
    if (!terminal) throw new UnauthorizedException('PIN login only works on a paired till');
    const key = `pin:${terminal.id}:${userId}`;
    this.limiter.check(key);
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.id, userId) });
    if (!u || !u.isActive || !u.pinHash || !(await bcrypt.compare(pin, u.pinHash))) {
      this.limiter.fail(key);
      throw new UnauthorizedException('Wrong PIN');
    }
    if (u.branchId && u.branchId !== terminal.branchId) throw new UnauthorizedException('This user works at another branch');
    this.limiter.ok(key);
    await this.audit.log(null, u, 'PIN_LOGIN', 'terminal', terminal.id, undefined, terminal.branchId);
    return this.issue(u);
  }

  /** A manager approves one action for a cashier with their PIN or password. */
  async override(username: string, secret: string, permission: string, actor: RequestUser) {
    if (!allPermissions.includes(permission)) throw new BusinessError('Unknown permission');
    const key = `ovr:${actor.terminalId ?? actor.id}`;
    this.limiter.check(key);
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.username, username.toLowerCase()) });
    const okSecret =
      !!u && u.isActive && ((u.pinHash && (await bcrypt.compare(secret, u.pinHash))) || (await bcrypt.compare(secret, u.passwordHash)));
    if (!u || !okSecret) {
      this.limiter.fail(key);
      throw new UnauthorizedException('Approval failed: wrong user or PIN');
    }
    const perms = effectivePermissions(u);
    if (u.role === 'CASHIER' || !perms.has(permission)) throw new BusinessError(`${u.fullName} cannot approve this`, 403);
    if (u.branchId && actor.terminalBranchId && u.branchId !== actor.terminalBranchId) {
      throw new BusinessError('Approver works at another branch', 403);
    }
    this.limiter.ok(key);
    await this.audit.log(null, actor, 'OVERRIDE_GRANTED', 'user', u.id, { permission }, actor.terminalBranchId ?? actor.branchId);
    const payload: OverrideTokenPayload = { typ: 'override', approverId: u.id, permission };
    return { overrideToken: await this.jwt.signAsync(payload, { expiresIn: '5m' }), approverName: u.fullName };
  }

  async pairTerminal(terminalId: string, user: RequestUser) {
    const t = await this.dbs.db.query.terminal.findFirst({ where: eq(schema.terminal.id, terminalId) });
    if (!t || !t.isActive) throw new BusinessError('Till not found or disabled');
    if (user.branchId && user.branchId !== t.branchId && user.role !== 'OWNER' && user.role !== 'DEVELOPER') {
      throw new BusinessError('You can only pair tills in your branch', 403);
    }
    const payload: TerminalTokenPayload = { typ: 'terminal', terminalId: t.id, branchId: t.branchId };
    await this.audit.log(null, user, 'TERMINAL_PAIRED', 'terminal', t.id, undefined, t.branchId);
    const branch = await this.dbs.db.query.branch.findFirst({ where: eq(schema.branch.id, t.branchId) });
    return {
      terminalToken: await this.jwt.signAsync(payload, { expiresIn: config.terminalTokenTtl }),
      terminal: { ...t, branchCode: branch?.code, branchName: branch?.name },
    };
  }
}

@Controller('auth')
export class AuthController {
  constructor(
    private auth: AuthService,
    private dbs: DbService,
    private settings: SettingsService,
    private node: NodeService,
  ) {}

  @Public()
  @Get('public-info')
  async publicInfo() {
    const s = await this.settings.get();
    const local = await this.node.getLocalBranch();
    return {
      brand: s.brand,
      locale: s.locale,
      mode: config.mode,
      version: config.version,
      branch: local ? { id: local.id, code: local.code, name: local.name } : null,
    };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  login(
    @Body(new ZodPipe(z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) })))
    body: { username: string; password: string },
    @Req() req: { ip: string },
  ) {
    return this.auth.login(body.username, body.password, req.ip);
  }

  /** Users who can log in on this till (names for the PIN screen). */
  @Public()
  @Get('terminal-users')
  async terminalUsers(@Req() req: { terminal: { id: string; branchId: string } | null }) {
    if (!req.terminal) throw new UnauthorizedException('Till is not paired');
    const rows = await this.dbs.db
      .select({ id: schema.user.id, fullName: schema.user.fullName, role: schema.user.role, username: schema.user.username })
      .from(schema.user)
      .where(
        and(
          eq(schema.user.isActive, true),
          or(eq(schema.user.branchId, req.terminal.branchId), isNull(schema.user.branchId)),
        ),
      )
      .orderBy(schema.user.fullName);
    return rows;
  }

  @Public()
  @Post('pin-login')
  @HttpCode(200)
  pinLogin(
    @Body(new ZodPipe(z.object({ userId: z.string().uuid(), pin: z.string().regex(/^\d{4,8}$/) }))) body: { userId: string; pin: string },
    @Req() req: { terminal: { id: string; branchId: string } | null },
  ) {
    return this.auth.pinLogin(body.userId, body.pin, req.terminal);
  }

  @Post('override')
  @HttpCode(200)
  override(
    @Body(new ZodPipe(z.object({ username: z.string().min(1), secret: z.string().min(4), permission: z.string() })))
    body: { username: string; secret: string; permission: string },
    @CurrentUser() user: RequestUser,
  ) {
    return this.auth.override(body.username, body.secret, body.permission, user);
  }

  @Get('me')
  async me(@CurrentUser() user: RequestUser) {
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.id, user.id) });
    return { ...this.auth.toAuthUser(u!), terminalId: user.terminalId, terminalBranchId: user.terminalBranchId };
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  reset(
    @Body(new ZodPipe(z.object({ code: z.string().min(20).max(4000), password: z.string().min(8).max(200) }))) b: { code: string; password: string },
    @Req() req: { ip: string },
  ) {
    return this.auth.resetPassword(b.code, b.password, req.ip);
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @Body(new ZodPipe(z.object({ current: z.string(), next: z.string().min(8).max(200) }))) body: { current: string; next: string },
    @CurrentUser() user: RequestUser,
  ) {
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.id, user.id) });
    if (!u || !(await bcrypt.compare(body.current, u.passwordHash))) throw new UnauthorizedException('Current password is wrong');
    await this.dbs.db.update(schema.user).set({ passwordHash: await bcrypt.hash(body.next, 10) }).where(eq(schema.user.id, user.id));
    return { ok: true };
  }

  @Post('pair-terminal')
  @Perm('system:devices')
  @HttpCode(200)
  pair(@Body(new ZodPipe(z.object({ terminalId: z.string().uuid() }))) body: { terminalId: string }, @CurrentUser() user: RequestUser) {
    return this.auth.pairTerminal(body.terminalId, user);
  }
}

@Module({ controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
