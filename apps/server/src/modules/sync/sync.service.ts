import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { and, asc, eq, getTableColumns, gt, inArray, isNull, or, sql, SQL } from 'drizzle-orm';
import { ALL_BRANCH_ROLES, permissionsForRole, Role, SyncStatus } from '@pos/shared';
import { config, syncConfigured } from '../../config';
import { DbService, schema, Tx } from '../../db/client';
import { AuthGuard } from '../../common/auth';
import { AuditService, NodeService, SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { StockService } from '../inventory/stock.service';
import { CustomersService } from '../customers/customers.module';
import { BATCH, ENTITY_BY_NAME, PULLED, PUSHED, SAFE_LAG_SECONDS, SyncEntity } from './entities';

type Row = Record<string, unknown>;
/** Line tables carry no branch of their own: it comes from the parent document. */
const PARENT: Record<string, [string, string]> = {
  saleLine: ['saleId', 'sale'],
  salePayment: ['saleId', 'sale'],
  saleReturnLine: ['returnId', 'saleReturn'],
  stockAdjustmentLine: ['adjustmentId', 'stockAdjustment'],
  stockTransferLine: ['transferId', 'stockTransfer'],
  purchaseOrderLine: ['orderId', 'purchaseOrder'],
  goodsReceiptLine: ['receiptId', 'goodsReceipt'],
  purchaseReturnLine: ['returnId', 'purchaseReturn'],
};
type PushReply = { conflicts?: { id: unknown }[] };
/** How long to wait before trying rejected rows again. */
const RETRY_SEC = Number(process.env.SYNC_RETRY_SEC ?? 300);
const waiting = (r: schema.SyncRetry) => [...Object.values(r.push ?? {}), ...Object.values(r.pull ?? {})].reduce((n, x) => n + x.length, 0);
const TRACKING = new Set(['rowVersion', 'versionAt', 'syncOrigin']);
const snake = (k: string) => k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());
const uuidOnly = (v: string) => v.replace(/[^0-9a-f-]/gi, '');
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

@Injectable()
export class SyncService {
  private log = new Logger('Sync');

  constructor(
    private dbs: DbService,
    private stock: StockService,
    private customers: CustomersService,
    private settings: SettingsService,
    private node: NodeService,
    private audit: AuditService,
    private guard: AuthGuard,
  ) {}

  // ---------- Reading changes ----------

  /** Rows of one table changed after a version, oldest first. */
  async readChanges(e: SyncEntity, after: number, opts: { scopeBranch?: string; excludeOrigin?: string; limit?: number } = {}) {
    const t = e.table as unknown as Record<string, unknown> & typeof schema.sale;
    const conds: SQL[] = [
      gt(t.rowVersion, after),
      sql`${t.versionAt} < now() - make_interval(secs => ${SAFE_LAG_SECONDS})`,
    ];
    if (opts.scopeBranch && e.scope) conds.push(e.scope(opts.scopeBranch));
    if (opts.excludeOrigin) conds.push(or(isNull(t.syncOrigin), sql`${t.syncOrigin} <> ${opts.excludeOrigin}`)!);
    const rows = (await this.dbs.db
      .select()
      .from(e.table)
      .where(and(...conds))
      .orderBy(asc(t.rowVersion))
      .limit(opts.limit ?? BATCH)) as Row[];
    const cursor = rows.length ? Number(rows[rows.length - 1].rowVersion) : after;
    return { rows: rows.map((r) => this.stripTracking(r)), cursor, more: rows.length >= (opts.limit ?? BATCH) };
  }

  private stripTracking(r: Row): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) if (!TRACKING.has(k)) out[k] = v;
    return out;
  }

  // ---------- Applying changes ----------

  private normalise(e: SyncEntity, raw: Row): Row {
    const cols = getTableColumns(e.table);
    const out: Row = {};
    for (const [k, col] of Object.entries(cols)) {
      if (TRACKING.has(k) || !(k in raw)) continue;
      const v = raw[k];
      out[k] = col.columnType === 'PgTimestamp' && typeof v === 'string' ? new Date(v) : v;
    }
    return out;
  }

  /**
   * Upserts rows; a row only replaces an existing one when its updated_at is
   * newer (last write wins). Returns rows that could not be applied.
   */
  async apply(tx: Tx, e: SyncEntity, rows: Row[]): Promise<{ applied: number; conflicts: { id: unknown; error: string }[] }> {
    if (!rows.length) return { applied: 0, conflicts: [] };
    const table = e.table as unknown as typeof schema.sale;
    const data = rows.map((r) => this.normalise(e, r));
    const keys = Object.keys(getTableColumns(e.table)).filter((k) => !TRACKING.has(k) && k !== 'id');
    const set = Object.fromEntries(keys.map((k) => [k, sql.raw(`excluded."${snake(k)}"`)]));
    const upsert = (vals: Row[]) =>
      tx
        .insert(e.table)
        .values(vals as never)
        .onConflictDoUpdate({ target: table.id, set: set as never, setWhere: sql`${table.updatedAt} < excluded.updated_at` });
    try {
      await tx.execute(sql`SAVEPOINT sync_batch`);
      await upsert(data);
      await tx.execute(sql`RELEASE SAVEPOINT sync_batch`);
      return { applied: data.length, conflicts: [] };
    } catch {
      // One bad row (e.g. a duplicate code) must not block the rest.
      await tx.execute(sql`ROLLBACK TO SAVEPOINT sync_batch`);
      const conflicts: { id: unknown; error: string }[] = [];
      let applied = 0;
      for (const row of data) {
        try {
          await tx.execute(sql`SAVEPOINT sync_row`);
          await upsert([row]);
          await tx.execute(sql`RELEASE SAVEPOINT sync_row`);
          applied++;
        } catch (err) {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT sync_row`);
          conflicts.push({ id: row.id, error: (err as { detail?: string; message: string }).detail ?? (err as Error).message });
        }
      }
      return { applied, conflicts };
    }
  }

  /** Rebuilds caches that depend on synced rows (stock levels, customer balances). */
  private async afterApply(tx: Tx, e: SyncEntity, rows: Row[], effects: { stock: { branchId: string; productId: string }[]; customers: Set<string> }) {
    switch (e.name) {
      case 'stockMovement':
        for (const r of rows) effects.stock.push({ branchId: String(r.branchId), productId: String(r.productId) });
        break;
      case 'customer':
        for (const r of rows) effects.customers.add(String(r.id));
        break;
      case 'loyaltyTransaction':
      case 'customerAccountEntry':
      case 'sale':
      case 'saleReturn':
        for (const r of rows) if (r.customerId) effects.customers.add(String(r.customerId));
        break;
      case 'setting':
        this.settings.invalidate();
        break;
      case 'branch':
        this.node.resetCache();
        break;
      case 'user':
        this.guard.invalidate();
        break;
    }
    void tx;
  }

  private async finishEffects(tx: Tx, effects: { stock: { branchId: string; productId: string }[]; customers: Set<string> }) {
    if (effects.stock.length) await this.stock.rebuild(tx, effects.stock);
    for (const id of effects.customers) {
      const exists = await tx.query.customer.findFirst({ where: eq(schema.customer.id, id), columns: { id: true } });
      if (exists) await this.customers.recompute(tx, id);
    }
  }

  // ---------- HQ side ----------

  async authenticateNode(branchCode: string | undefined, key: string | undefined, ip?: string) {
    if (config.mode !== 'central') throw new UnauthorizedException('This server does not accept sync');
    if (!branchCode || !key) throw new UnauthorizedException('Missing sync credentials');
    const b = await this.dbs.db.query.branch.findFirst({ where: eq(schema.branch.code, branchCode) });
    const n = b ? await this.dbs.db.query.syncNode.findFirst({ where: eq(schema.syncNode.branchId, b.id) }) : undefined;
    const ok = !!n && timingSafeEqual(Buffer.from(n.keyHash), Buffer.from(sha256(key)));
    if (!b || !ok) throw new UnauthorizedException('Invalid sync credentials');
    if (!b.syncEnabled) throw new UnauthorizedException('Sync is turned off for this branch');
    await this.dbs.db.update(schema.syncNode).set({ lastSeenAt: new Date(), lastIp: ip ?? null }).where(eq(schema.syncNode.id, n!.id));
    return b;
  }

  /** Checks a pushed row belongs to the pushing branch. */
  private ownedBy(e: SyncEntity, row: Row, branchId: string): boolean {
    if (e.name === 'stockTransfer') return row.fromBranchId === branchId || row.toBranchId === branchId;
    if (e.name === 'user') return row.branchId === branchId;
    if ('branchId' in row && row.branchId !== null && row.branchId !== undefined) return row.branchId === branchId;
    return true;
  }

  private async existing(e: SyncEntity, ids: string[]) {
    const t = e.table as unknown as typeof schema.sale;
    const found = ids.length ? ((await this.dbs.db.select().from(e.table).where(inArray(t.id, ids))) as Row[]) : [];
    return new Map(found.map((r) => [String(r.id), r]));
  }

  /**
   * The rows a branch may write: its own, judged by both what it sends and
   * what HQ already holds under the same id. A branch can never create or
   * change an account that sees every branch.
   */
  private async allowedFrom(e: SyncEntity, rows: Row[], branchId: string): Promise<Row[]> {
    const current = await this.existing(e, rows.map((r) => String(r.id)));
    const link = PARENT[e.name];
    const parentIds = link ? [...rows, ...current.values()].map((r) => String(r[link[0]])) : [];
    const parents = link ? await this.existing(ENTITY_BY_NAME.get(link[1])!, [...new Set(parentIds)]) : new Map<string, Row>();
    const parentOk = (r: Row) => {
      const parent = parents.get(String(r[link![0]]));
      return !parent || this.ownedBy(ENTITY_BY_NAME.get(link![1])!, parent, branchId);
    };
    const managerMax = new Set<string>(permissionsForRole('BRANCH_MANAGER'));
    return rows.filter((row) => {
      const old = current.get(String(row.id));
      if (!this.ownedBy(e, row, branchId)) return false;
      if (link) return parentOk(row) && (!old || parentOk(old));
      if (old && 'branchId' in old && e.name !== 'stockTransfer' && old.branchId !== branchId) return false;
      if (old && e.name === 'stockTransfer' && !this.ownedBy(e, old, branchId)) return false;
      if (e.name === 'user') {
        if (ALL_BRANCH_ROLES.includes(row.role as Role) || (old && ALL_BRANCH_ROLES.includes(old.role as Role))) return false;
        row.extraPermissions = ((row.extraPermissions as string[] | undefined) ?? []).filter((x) => managerMax.has(x));
      }
      return true;
    });
  }

  async receivePush(branchId: string, entityName: string, rows: Row[]) {
    const e = ENTITY_BY_NAME.get(entityName);
    if (!e || e.direction === 'down') throw new BusinessError(`Entity ${entityName} cannot be pushed`, 400);
    // A branch may only change its own rows. Others (e.g. a head-office
    // user record touched at the branch) are dropped, never applied.
    const allowed = await this.allowedFrom(e, rows, branchId);
    const foreign = rows.filter((r) => !allowed.includes(r));
    rows = allowed;
    return this.dbs.tx(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL pos.sync_origin = '${uuidOnly(branchId)}'`));
      if (foreign.length) {
        await this.audit.log(tx, null, 'SYNC_REJECTED', entityName, undefined, { count: foreign.length, ids: foreign.slice(0, 20).map((r) => r.id) }, branchId);
      }
      const res = await this.apply(tx, e, rows);
      const effects = { stock: [] as { branchId: string; productId: string }[], customers: new Set<string>() };
      await this.afterApply(tx, e, rows, effects);
      await this.finishEffects(tx, effects);
      if (res.conflicts.length) {
        this.log.warn(`Push ${entityName} from ${branchId}: ${res.conflicts.length} conflicts`);
        await this.audit.log(tx, null, 'SYNC_CONFLICT', entityName, undefined, { conflicts: res.conflicts.slice(0, 50) }, branchId);
      }
      return res;
    });
  }

  async servePull(branchId: string, entityName: string, after: number) {
    const e = ENTITY_BY_NAME.get(entityName);
    if (!e || e.direction === 'up') throw new BusinessError(`Entity ${entityName} cannot be pulled`, 400);
    return this.readChanges(e, after, { scopeBranch: branchId, excludeOrigin: branchId });
  }

  async createNodeKey(branchId: string) {
    if (config.mode !== 'central') throw new BusinessError('Sync keys are made on the HQ server');
    const b = await this.dbs.db.query.branch.findFirst({ where: eq(schema.branch.id, branchId) });
    if (!b) throw new BusinessError('Branch not found');
    const key = randomBytes(32).toString('base64url');
    await this.dbs.db
      .insert(schema.syncNode)
      .values({ branchId, keyHash: sha256(key) })
      .onConflictDoUpdate({ target: schema.syncNode.branchId, set: { keyHash: sha256(key), createdAt: new Date() } });
    return { branchCode: b.code, syncKey: key, hint: 'Put BRANCH_CODE and SYNC_KEY in the branch server .env. The key is shown only once.' };
  }

  async nodes() {
    return this.dbs.db
      .select({ branchId: schema.syncNode.branchId, code: schema.branch.code, name: schema.branch.name, lastSeenAt: schema.syncNode.lastSeenAt, lastIp: schema.syncNode.lastIp, syncEnabled: schema.branch.syncEnabled })
      .from(schema.syncNode)
      .leftJoin(schema.branch, eq(schema.branch.id, schema.syncNode.branchId));
  }

  // ---------- Branch side ----------

  private async state() {
    const s = await this.dbs.db.query.syncState.findFirst({ where: eq(schema.syncState.id, 'hq') });
    if (s) return s;
    const [created] = await this.dbs.db.insert(schema.syncState).values({ id: 'hq' }).onConflictDoNothing().returning();
    return created ?? (await this.dbs.db.query.syncState.findFirst({ where: eq(schema.syncState.id, 'hq') }))!;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${config.hqUrl}/api/sync/${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-sync-branch-code': config.branchCode!, 'x-sync-key': config.syncKey! },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HQ ${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  private async applyPulled(e: SyncEntity, rows: Row[]) {
    return this.dbs.tx(async (tx) => {
      await tx.execute(sql`SET LOCAL pos.sync_apply = 'on'`);
      const res = await this.apply(tx, e, rows);
      const effects = { stock: [] as { branchId: string; productId: string }[], customers: new Set<string>() };
      await this.afterApply(tx, e, rows, effects);
      await this.finishEffects(tx, effects);
      if (res.conflicts.length) await this.audit.log(tx, null, 'SYNC_CONFLICT', e.name, undefined, { direction: 'pull', conflicts: res.conflicts.slice(0, 50) });
      return res;
    });
  }

  /** Records what happened to these rows: rejected ones are kept, the rest are dropped from the list. */
  private keepPush(retry: schema.SyncRetry, name: string, sent: Row[], reply: PushReply) {
    const done = new Set(sent.map((r) => String(r.id)));
    const ids = (retry.push?.[name] ?? []).filter((id) => !done.has(id));
    ids.push(...(reply.conflicts ?? []).map((c) => String(c.id)));
    retry.push = { ...retry.push, [name]: ids };
  }

  private keepPull(retry: schema.SyncRetry, name: string, tried: Row[], conflicts: { id: unknown }[]) {
    const done = new Set(tried.map((r) => String(r.id)));
    const failed = new Set(conflicts.map((c) => String(c.id)));
    const rows = (retry.pull?.[name] ?? []).filter((r) => !done.has(String(r.id)));
    rows.push(...tried.filter((r) => failed.has(String(r.id))));
    retry.pull = { ...retry.pull, [name]: rows };
  }

  private async retryRejected(retry: schema.SyncRetry) {
    if (!waiting(retry) || (retry.at && Date.now() - Date.parse(retry.at) < RETRY_SEC * 1000)) return;
    for (const e of PULLED) {
      const rows = retry.pull?.[e.name] ?? [];
      for (let i = 0; i < rows.length; i += BATCH) {
        const part = rows.slice(i, i + BATCH);
        this.keepPull(retry, e.name, part, (await this.applyPulled(e, part)).conflicts);
      }
    }
    for (const e of PUSHED) {
      const ids = retry.push?.[e.name] ?? [];
      const t = e.table as unknown as typeof schema.sale;
      for (let i = 0; i < ids.length; i += BATCH) {
        const part = ids.slice(i, i + BATCH);
        const found = (await this.dbs.db.select().from(e.table).where(inArray(t.id, part))) as Row[];
        const rows = found.map((r) => this.stripTracking(r));
        const reply = rows.length ? await this.call<PushReply>('POST', 'push', { entity: e.name, rows }) : {};
        // Ids that no longer exist here are dropped along with the accepted ones.
        this.keepPush(retry, e.name, part.map((id) => ({ id })), reply);
      }
    }
    retry.at = new Date().toISOString();
    await this.dbs.db.update(schema.syncState).set({ retry }).where(eq(schema.syncState.id, 'hq'));
  }

  private running = false;
  private online = false;

  /** One full round: pull from HQ, then push local changes. */
  async runOnce(): Promise<SyncStatus> {
    // An expired or offline licence stops sync. Selling is not affected.
    if (!syncConfigured() || !(await this.settings.cloudAllowed())) return this.status();
    if (this.running) return this.status();
    this.running = true;
    const st = await this.state();
    const pull = { ...(st.pullCursors ?? {}) } as Record<string, number>;
    const push = { ...(st.pushCursors ?? {}) } as Record<string, number>;
    const retry: schema.SyncRetry = { ...(st.retry ?? {}) };
    let error: string | null = null;
    try {
      await this.retryRejected(retry);
      for (const e of PULLED) {
        for (let guard = 0; guard < 10_000; guard++) {
          const page = await this.call<{ rows: Row[]; cursor: number; more: boolean }>('GET', `pull?entity=${e.name}&after=${pull[e.name] ?? 0}`);
          if (page.rows.length) this.keepPull(retry, e.name, page.rows, (await this.applyPulled(e, page.rows)).conflicts);
          pull[e.name] = page.cursor;
          await this.dbs.db.update(schema.syncState).set({ pullCursors: pull, retry }).where(eq(schema.syncState.id, 'hq'));
          if (!page.more) break;
        }
      }
      await this.dbs.db.update(schema.syncState).set({ lastPullAt: new Date() }).where(eq(schema.syncState.id, 'hq'));

      for (const e of PUSHED) {
        for (let guard = 0; guard < 10_000; guard++) {
          const page = await this.readChanges(e, push[e.name] ?? 0);
          if (!page.rows.length) break;
          const local = await this.node.getLocalBranch();
          const mine = local ? page.rows.filter((r) => this.ownedBy(e, r, local.id)) : page.rows;
          if (mine.length) this.keepPush(retry, e.name, mine, await this.call<PushReply>('POST', 'push', { entity: e.name, rows: mine }));
          push[e.name] = page.cursor;
          await this.dbs.db.update(schema.syncState).set({ pushCursors: push, retry }).where(eq(schema.syncState.id, 'hq'));
          if (!page.more) break;
        }
      }
      await this.dbs.db.update(schema.syncState).set({ lastPushAt: new Date(), lastError: waiting(retry) ? `${waiting(retry)} row(s) were not accepted and will be tried again. See the audit log.` : null }).where(eq(schema.syncState.id, 'hq'));
      this.online = true;
    } catch (e) {
      error = (e as Error).message;
      this.online = false;
      this.log.warn(`Sync round failed: ${error}`);
      await this.dbs.db.update(schema.syncState).set({ lastError: error.slice(0, 1000) }).where(eq(schema.syncState.id, 'hq'));
    } finally {
      this.running = false;
    }
    return this.status();
  }

  async pendingCount() {
    const st = await this.state();
    let n = Object.values(st.retry?.push ?? {}).reduce((a, ids) => a + ids.length, 0);
    for (const e of PUSHED) {
      const t = e.table as unknown as typeof schema.sale;
      const [{ c }] = await this.dbs.db
        .select({ c: sql<number>`count(*)::int` })
        .from(e.table)
        .where(gt(t.rowVersion, (st.pushCursors as Record<string, number>)[e.name] ?? 0));
      n += c;
    }
    return n;
  }

  async status(): Promise<SyncStatus> {
    if (config.mode === 'central') return { mode: 'central', enabled: true, online: true, pendingOutbox: 0 };
    const st = await this.state();
    return {
      mode: 'branch',
      enabled: syncConfigured(),
      hqUrl: config.hqUrl,
      online: this.online,
      pendingOutbox: syncConfigured() ? await this.pendingCount() : 0,
      lastPullAt: st.lastPullAt?.toISOString() ?? null,
      lastPushAt: st.lastPushAt?.toISOString() ?? null,
      lastError: st.lastError,
    };
  }

  static sha256 = sha256;
}

/** Runs sync rounds in the background on a branch server. */
@Injectable()
export class SyncWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private log = new Logger('SyncWorker');
  constructor(private sync: SyncService) {}

  onApplicationBootstrap() {
    if (!syncConfigured() || process.env.SYNC_WORKER === 'off') return;
    this.log.log(`Syncing with ${config.hqUrl} every ${config.syncIntervalSec}s as branch ${config.branchCode}`);
    const tick = () => void this.sync.runOnce().catch((e) => this.log.error(e));
    setTimeout(tick, 3000);
    this.timer = setInterval(tick, config.syncIntervalSec * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
