import { Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, gte, ilike, lte, sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { branchLimit, DEFAULT_TERMINAL_HARDWARE, isExpired, mergeSettings, ShopSettings, TerminalHardware } from '@pos/shared';
import { config } from '../../config';
import { licensingOn } from '../../common/licence';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, Public, RequestUser, scopeBranch, seesAllBranches } from '../../common/auth';
import { AuditService, NodeService, SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { PageQuery, zPage, ZodPipe } from '../../common/zod';

const { branch, terminal, auditLog, user: userT } = schema;

const zBranch = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,6}$/, 'Code must be 2-6 letters or numbers'),
  name: z.string().trim().min(1).max(100),
  address: z.string().max(300).optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
  isActive: z.boolean().default(true),
  syncEnabled: z.boolean().default(true),
});
const zPrinter = z.object({
  mode: z.enum(['network', 'system', 'browser', 'none']),
  host: z.string().max(100).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  printerName: z.string().max(200).optional(),
  language: z.enum(['escpos', 'zpl', 'tspl', 'html']).optional(),
  paperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
});
const zHardware = z.object({
  receiptPrinter: zPrinter.optional(),
  labelPrinter: zPrinter.optional(),
  cashDrawer: z.object({ enabled: z.boolean(), viaPrinter: z.boolean() }).optional(),
  customerDisplay: z.object({ enabled: z.boolean() }).optional(),
  scanner: z.object({ mode: z.enum(['keyboard', 'serial']), serialPath: z.string().optional(), baudRate: z.coerce.number().optional() }).optional(),
  scale: z.object({ enabled: z.boolean(), serialPath: z.string().optional(), baudRate: z.coerce.number().optional(), protocol: z.enum(['cas', 'toledo', 'generic']).optional() }).optional(),
});
const zTerminal = z.object({
  branchId: z.string().uuid(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/, 'Code must be 1-6 letters or numbers'),
  name: z.string().trim().min(1).max(60),
  isActive: z.boolean().default(true),
  hardware: zHardware.optional(),
});

@Injectable()
export class SystemService {
  constructor(
    private dbs: DbService,
    private audit: AuditService,
    private node: NodeService,
    private settings: SettingsService,
  ) {}

  branches(all: boolean, user: RequestUser) {
    // Everyone sees active branches (needed to pick a transfer destination);
    // inactive ones only show for users who manage all branches.
    const cond = all && seesAllBranches(user) ? undefined : eq(branch.isActive, true);
    return this.dbs.db.select().from(branch).where(cond).orderBy(branch.code);
  }

  async saveBranch(id: string | null, data: z.infer<typeof zBranch>, user: RequestUser) {
    if (data.isActive && (!id || (await this.dbs.db.query.branch.findFirst({ where: eq(branch.id, id) }))?.isActive === false)) {
      await this.assertBranchAllowed();
    }
    if (id) {
      const isManage = user.permissions.has('branches:manage');
      if (!isManage && user.branchId !== id) throw new BusinessError('You can only edit your own branch', 403);
      // Branch managers may edit contact details but not codes or status.
      const set = isManage ? data : { name: data.name, address: data.address, phone: data.phone };
      const [b] = await this.dbs.db.update(branch).set(set).where(eq(branch.id, id)).returning();
      this.node.resetCache();
      await this.audit.log(null, user, 'BRANCH_UPDATED', 'branch', id, set, id);
      return b;
    }
    await this.node.assertMasterWritable();
    const [b] = await this.dbs.db.insert(branch).values(data).returning();
    await this.audit.log(null, user, 'BRANCH_CREATED', 'branch', b.id, data, b.id);
    return b;
  }

  private async assertBranchAllowed() {
    if (!licensingOn()) return;
    const limit = branchLimit(await this.settings.licence());
    const active = await this.dbs.db.select({ id: branch.id }).from(branch).where(eq(branch.isActive, true));
    if (active.length >= limit) {
      throw new BusinessError(`Your licence allows ${limit} branch${limit === 1 ? '' : 'es'}. Contact us to add more.`, 403);
    }
  }

  async licenceStatus() {
    const l = await this.settings.licence();
    return {
      required: licensingOn(),
      licence: l && { shopId: l.shopId, shopName: l.shopName, edition: l.edition, branches: branchLimit(l), expires: l.expires },
      expired: !!l && isExpired(l.expires, await this.settings.now()),
    };
  }

  async installLicence(code: string, user: RequestUser) {
    const l = await this.settings.installLicence(code);
    await this.audit.log(null, user, 'LICENCE_INSTALLED', 'setting', 'licence', { edition: l.edition, branches: l.branches, expires: l.expires });
    return this.licenceStatus();
  }

  async updateSettings(patch: Partial<ShopSettings>, user: RequestUser) {
    await this.node.assertMasterWritable();
    const s = await this.settings.update(patch);
    await this.audit.log(null, user, 'SETTINGS_UPDATED', 'setting', 'shop', patch);
    return s;
  }

  async terminals(branchId: string | undefined) {
    const rows = await this.dbs.db
      .select({ t: terminal, branchCode: branch.code, branchName: branch.name })
      .from(terminal)
      .leftJoin(branch, eq(branch.id, terminal.branchId))
      .where(branchId ? eq(terminal.branchId, branchId) : undefined)
      .orderBy(branch.code, terminal.code);
    return rows.map((r) => ({ ...r.t, hardware: mergeSettings(DEFAULT_TERMINAL_HARDWARE, r.t.hardware), branchCode: r.branchCode, branchName: r.branchName }));
  }

  async terminal(id: string) {
    const t = await this.dbs.db.query.terminal.findFirst({ where: eq(terminal.id, id) });
    if (!t) throw new NotFoundException('Till not found');
    const b = await this.dbs.db.query.branch.findFirst({ where: eq(branch.id, t.branchId) });
    return { ...t, hardware: mergeSettings(DEFAULT_TERMINAL_HARDWARE, t.hardware) as TerminalHardware, branchCode: b?.code, branchName: b?.name };
  }

  async saveTerminal(id: string | null, data: z.infer<typeof zTerminal>, user: RequestUser) {
    if (!seesAllBranches(user) && data.branchId !== user.branchId) throw new BusinessError('You can only set up tills in your branch', 403);
    if (id) {
      const current = await this.terminal(id);
      const hardware = data.hardware ? mergeSettings(current.hardware, data.hardware) : current.hardware;
      const [t] = await this.dbs.db.update(terminal).set({ ...data, hardware }).where(eq(terminal.id, id)).returning();
      await this.audit.log(null, user, 'TERMINAL_UPDATED', 'terminal', id, data, t.branchId);
      return t;
    }
    const hardware = mergeSettings(DEFAULT_TERMINAL_HARDWARE, data.hardware ?? {});
    const [t] = await this.dbs.db.insert(terminal).values({ ...data, hardware }).returning();
    await this.audit.log(null, user, 'TERMINAL_CREATED', 'terminal', t.id, data, t.branchId);
    return t;
  }

  async heartbeat(terminalId: string, appVersion?: string) {
    await this.dbs.db.update(terminal).set({ lastSeenAt: new Date(), appVersion: appVersion ?? null }).where(eq(terminal.id, terminalId));
    return { ok: true, serverTime: new Date().toISOString() };
  }

  async auditLog(q: PageQuery & { action?: string; entity?: string; userId?: string }, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(auditLog.branchId, branchId));
    const action = q.action ?? q.search;
    if (action) where.push(ilike(auditLog.action, `%${action}%`));
    if (q.entity) where.push(eq(auditLog.entity, q.entity));
    if (q.userId) where.push(eq(auditLog.userId, q.userId));
    if (q.from) where.push(gte(auditLog.createdAt, q.from));
    if (q.to) where.push(lte(auditLog.createdAt, q.to));
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ a: auditLog, userName: userT.fullName })
      .from(auditLog)
      .leftJoin(userT, eq(userT.id, auditLog.userId))
      .where(cond)
      .orderBy(desc(auditLog.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(auditLog).where(cond);
    return { rows: rows.map((r) => ({ ...r.a, userName: r.userName })), total: count, page: q.page, pageSize: q.pageSize };
  }
}

@Controller()
export class SystemController {
  constructor(
    private svc: SystemService,
    private settings: SettingsService,
    private dbs: DbService,
    private node: NodeService,
  ) {}

  @Public()
  @Get('health')
  async health() {
    await this.dbs.db.execute(sql`SELECT 1`);
    return { status: 'ok', mode: config.mode, version: config.version, time: new Date().toISOString(), masterDataLocked: await this.node.masterDataLocked() };
  }

  @Get('branches')
  branches(@Query('all') all: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.branches(all === 'true', u);
  }

  @Post('branches')
  @Perm('branches:manage')
  createBranch(@Body(new ZodPipe(zBranch)) b: z.infer<typeof zBranch>, @CurrentUser() u: RequestUser) {
    return this.svc.saveBranch(null, b, u);
  }

  @Put('branches/:id')
  @Perm('branches:manage', 'branches:edit_own')
  updateBranch(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zBranch)) b: z.infer<typeof zBranch>, @CurrentUser() u: RequestUser) {
    return this.svc.saveBranch(id, b, u);
  }

  @Get('settings')
  async getSettings() {
    return { ...(await this.settings.get()), _meta: { mode: config.mode, masterDataLocked: await this.node.masterDataLocked() } };
  }

  @Put('settings')
  @Perm('system:settings')
  updateSettings(@Body() body: Partial<ShopSettings>, @CurrentUser() u: RequestUser) {
    if (!body || typeof body !== 'object') throw new BusinessError('Invalid settings');
    delete (body as Record<string, unknown>)._meta;
    return this.svc.updateSettings(body, u);
  }

  @Get('licence')
  @Perm('system:settings')
  licence() {
    return this.svc.licenceStatus();
  }

  @Put('licence')
  @Perm('system:settings')
  setLicence(@Body(new ZodPipe(z.object({ code: z.string().min(20).max(4000) }))) b: { code: string }, @CurrentUser() u: RequestUser) {
    return this.svc.installLicence(b.code, u);
  }

  @Get('terminals')
  @Perm('system:view', 'system:devices')
  terminals(@Query('branchId') branchId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.terminals(scopeBranch(u, branchId));
  }

  @Get('terminals/me')
  me(@CurrentUser() u: RequestUser) {
    if (!u.terminalId) throw new BusinessError('This device is not paired as a till', 404);
    return this.svc.terminal(u.terminalId);
  }

  @Post('terminals/heartbeat')
  @HttpCode(200)
  heartbeat(@Body() b: { appVersion?: string }, @CurrentUser() u: RequestUser) {
    if (!u.terminalId) return { ok: false };
    return this.svc.heartbeat(u.terminalId, typeof b?.appVersion === 'string' ? b.appVersion.slice(0, 40) : undefined);
  }

  @Get('terminals/:id')
  @Perm('system:view', 'system:devices')
  terminal(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.terminal(id);
  }

  @Post('terminals')
  @Perm('system:devices')
  createTerminal(@Body(new ZodPipe(zTerminal)) b: z.infer<typeof zTerminal>, @CurrentUser() u: RequestUser) {
    return this.svc.saveTerminal(null, b, u);
  }

  @Put('terminals/:id')
  @Perm('system:devices')
  updateTerminal(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zTerminal)) b: z.infer<typeof zTerminal>, @CurrentUser() u: RequestUser) {
    return this.svc.saveTerminal(id, b, u);
  }

  @Get('audit')
  @Perm('system:audit')
  audit(
    @Query(new ZodPipe(zPage.extend({ action: z.string().optional(), entity: z.string().optional(), userId: z.string().uuid().optional() })))
    q: PageQuery & { action?: string; entity?: string; userId?: string },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.auditLog(q, scopeBranch(u, q.branchId));
  }
}

@Module({ controllers: [SystemController], providers: [SystemService], exports: [SystemService] })
export class SystemModule {}
