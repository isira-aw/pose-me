import { Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { and, desc, eq, gte, isNull, lte, sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ROLES, Role } from '@pos/shared';
import { DbService, schema } from '../../db/client';
import { AuthGuard, CurrentUser, Perm, RequestUser, scopeBranch, seesAllBranches } from '../../common/auth';
import { AuditService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { PageQuery, zPage, ZodPipe } from '../../common/zod';

const { user: userT, attendance, branch } = schema;

const zUser = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Use 3-32 letters, numbers, dots or dashes'),
  fullName: z.string().trim().min(1).max(100),
  role: z.enum(ROLES),
  branchId: z.string().uuid().nullable().optional(),
  phone: z.string().max(30).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal('')),
  employeeCode: z.string().max(20).optional().nullable(),
  password: z.string().min(8).max(200).optional(),
  pin: z.string().regex(/^\d{4,8}$/, 'PIN must be 4 to 8 digits').optional(),
  extraPermissions: z.array(z.string()).default([]),
  deniedPermissions: z.array(z.string()).default([]),
  isActive: z.boolean().default(true),
});
type UserInput = z.infer<typeof zUser>;

const PRIVILEGED: Role[] = ['OWNER', 'DEVELOPER', 'ACCOUNTANT'];

@Injectable()
export class UsersService {
  constructor(
    private dbs: DbService,
    private audit: AuditService,
    private guard: AuthGuard,
  ) {}

  private assertCanManage(actor: RequestUser, role: Role, branchId: string | null | undefined) {
    const top = actor.role === 'OWNER' || actor.role === 'DEVELOPER';
    if (!top && PRIVILEGED.includes(role)) throw new BusinessError('Only the owner can create owner, accountant or developer accounts', 403);
    if (!top && actor.role === 'DEVELOPER' && role === 'OWNER') throw new BusinessError('Not allowed', 403);
    if (!seesAllBranches(actor) && branchId !== actor.branchId) throw new BusinessError('You can only manage staff in your branch', 403);
    if (!PRIVILEGED.includes(role) && !branchId) throw new BusinessError('Choose a branch for this user');
  }

  private strip(u: typeof userT.$inferSelect) {
    const { passwordHash: _p, pinHash, ...rest } = u;
    return { ...rest, hasPin: !!pinHash };
  }

  async list(q: PageQuery, branchId: string | undefined) {
    const cond = branchId ? eq(userT.branchId, branchId) : undefined;
    const rows = await this.dbs.db
      .select({ u: userT, branchCode: branch.code })
      .from(userT)
      .leftJoin(branch, eq(branch.id, userT.branchId))
      .where(cond)
      .orderBy(userT.fullName)
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    return { rows: rows.map((r) => ({ ...this.strip(r.u), branchCode: r.branchCode })) };
  }

  async create(input: UserInput, actor: RequestUser) {
    this.assertCanManage(actor, input.role, input.branchId);
    if (!input.password) throw new BusinessError('Set a password (at least 8 characters)');
    const { password, pin, ...data } = input;
    const [u] = await this.dbs.db
      .insert(userT)
      .values({ ...data, email: data.email || null, branchId: data.branchId ?? null, passwordHash: await bcrypt.hash(password, 10), pinHash: pin ? await bcrypt.hash(pin, 10) : null })
      .returning();
    await this.audit.log(null, actor, 'USER_CREATED', 'user', u.id, { username: u.username, role: u.role }, u.branchId);
    return this.strip(u);
  }

  async update(id: string, input: Partial<UserInput>, actor: RequestUser) {
    const existing = await this.dbs.db.query.user.findFirst({ where: eq(userT.id, id) });
    if (!existing) throw new NotFoundException('User not found');
    this.assertCanManage(actor, (input.role ?? existing.role) as Role, input.branchId === undefined ? existing.branchId : input.branchId);
    this.assertCanManage(actor, existing.role as Role, existing.branchId);
    if (id === actor.id && input.isActive === false) throw new BusinessError('You cannot disable your own account');
    const { password, pin, ...data } = input;
    const set: Partial<typeof userT.$inferInsert> = { ...data };
    if (data.email !== undefined) set.email = data.email || null;
    if (password) set.passwordHash = await bcrypt.hash(password, 10);
    if (pin) set.pinHash = await bcrypt.hash(pin, 10);
    const [u] = await this.dbs.db.update(userT).set(set).where(eq(userT.id, id)).returning();
    this.guard.invalidate(id);
    await this.audit.log(null, actor, 'USER_UPDATED', 'user', id, { ...data, passwordChanged: !!password, pinChanged: !!pin }, u.branchId);
    return this.strip(u);
  }

  /** Clock in when not clocked in, otherwise clock out. */
  async clock(actor: RequestUser, note?: string) {
    const branchId = actor.terminalBranchId ?? actor.branchId;
    if (!branchId) throw new BusinessError('Clock in from a till or a branch account');
    const open = await this.dbs.db.query.attendance.findFirst({ where: and(eq(attendance.userId, actor.id), isNull(attendance.clockOut)) });
    if (open) {
      const [a] = await this.dbs.db.update(attendance).set({ clockOut: new Date(), note: note ?? open.note }).where(eq(attendance.id, open.id)).returning();
      return { status: 'OUT', record: a };
    }
    const [a] = await this.dbs.db.insert(attendance).values({ userId: actor.id, branchId, clockIn: new Date(), note }).returning();
    return { status: 'IN', record: a };
  }

  async myStatus(actor: RequestUser) {
    const open = await this.dbs.db.query.attendance.findFirst({ where: and(eq(attendance.userId, actor.id), isNull(attendance.clockOut)) });
    return { clockedIn: !!open, since: open?.clockIn ?? null };
  }

  async attendance(q: PageQuery & { userId?: string }, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(attendance.branchId, branchId));
    if (q.userId) where.push(eq(attendance.userId, q.userId));
    if (q.from) where.push(gte(attendance.clockIn, q.from));
    if (q.to) where.push(lte(attendance.clockIn, q.to));
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({
        a: attendance,
        fullName: userT.fullName,
        hours: sql<number>`ROUND(EXTRACT(EPOCH FROM (COALESCE(${attendance.clockOut}, now()) - ${attendance.clockIn})) / 3600.0, 2)::float`,
      })
      .from(attendance)
      .leftJoin(userT, eq(userT.id, attendance.userId))
      .where(cond)
      .orderBy(desc(attendance.clockIn))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    return { rows: rows.map((r) => ({ ...r.a, fullName: r.fullName, hours: r.hours })) };
  }
}

@Controller()
export class UsersController {
  constructor(private svc: UsersService) {}

  @Get('users')
  @Perm('employees:view')
  list(@Query(new ZodPipe(zPage)) q: PageQuery, @CurrentUser() u: RequestUser) {
    return this.svc.list(q, scopeBranch(u, q.branchId));
  }

  @Post('users')
  @Perm('employees:manage')
  create(@Body(new ZodPipe(zUser)) b: UserInput, @CurrentUser() u: RequestUser) {
    return this.svc.create(b, u);
  }

  @Put('users/:id')
  @Perm('employees:manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zUser.partial())) b: Partial<UserInput>, @CurrentUser() u: RequestUser) {
    return this.svc.update(id, b, u);
  }

  /** Any logged-in employee can clock themselves in or out. */
  @Post('attendance/clock')
  @HttpCode(200)
  clock(@Body(new ZodPipe(z.object({ note: z.string().max(200).optional() }))) b: { note?: string }, @CurrentUser() u: RequestUser) {
    return this.svc.clock(u, b.note);
  }

  @Get('attendance/me')
  me(@CurrentUser() u: RequestUser) {
    return this.svc.myStatus(u);
  }

  @Get('attendance')
  @Perm('employees:attendance')
  attendance(@Query(new ZodPipe(zPage.extend({ userId: z.string().uuid().optional() }))) q: PageQuery & { userId?: string }, @CurrentUser() u: RequestUser) {
    return this.svc.attendance(q, scopeBranch(u, q.branchId));
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
