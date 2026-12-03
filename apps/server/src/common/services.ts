import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_SETTINGS, mergeSettings, Permission, ShopSettings, SUPERVISOR_ACTIONS } from '@pos/shared';
import { config, syncConfigured } from '../config';
import { DbOrTx, DbService, schema } from '../db/client';
import { OverrideTokenPayload, RequestUser } from './auth';
import { BusinessError } from './errors';

/** Gap-free running numbers for documents (bills, GRNs, shifts...). */
@Injectable()
export class SequenceService {
  async next(tx: DbOrTx, key: string): Promise<number> {
    const r = await tx.execute<{ next: number }>(sql`
      INSERT INTO document_sequence (key, next) VALUES (${key}, 2)
      ON CONFLICT (key) DO UPDATE SET next = document_sequence.next + 1
      RETURNING next - 1 AS next`);
    return Number(r.rows[0].next);
  }

  /** e.g. CMB-GRN-000042 */
  async docNumber(tx: DbOrTx, branchCode: string, type: string, pad = 6): Promise<string> {
    const n = await this.next(tx, `${branchCode}:${type}`);
    return `${branchCode}-${type}-${String(n).padStart(pad, '0')}`;
  }
}

@Injectable()
export class AuditService {
  constructor(private dbs: DbService) {}

  async log(
    tx: DbOrTx | null,
    user: Pick<RequestUser, 'id'> | null,
    action: string,
    entity?: string,
    entityId?: string,
    data?: unknown,
    branchId?: string | null,
  ) {
    await (tx ?? this.dbs.db).insert(schema.auditLog).values({
      action,
      entity,
      entityId,
      data: data === undefined ? null : (data as object),
      userId: user?.id ?? null,
      branchId: branchId ?? null,
    });
  }
}

@Injectable()
export class SettingsService {
  private cache: { at: number; value: ShopSettings } | null = null;
  constructor(private dbs: DbService) {}

  async get(): Promise<ShopSettings> {
    if (this.cache && Date.now() - this.cache.at < 10_000) return this.cache.value;
    const row = await this.dbs.db.query.setting.findFirst({ where: eq(schema.setting.key, 'shop') });
    const value = mergeSettings(DEFAULT_SETTINGS, row?.value ?? {});
    this.cache = { at: Date.now(), value };
    return value;
  }

  async update(patch: Partial<ShopSettings>): Promise<ShopSettings> {
    const current = await this.get();
    const next = mergeSettings(current, patch);
    await this.dbs.db
      .insert(schema.setting)
      .values({ key: 'shop', value: next as object })
      .onConflictDoUpdate({ target: schema.setting.key, set: { value: next as object, updatedAt: new Date() } });
    this.invalidate();
    return next;
  }

  invalidate() {
    this.cache = null;
  }
}

/** Knows whether this server is HQ or a branch, and which branch. */
@Injectable()
export class NodeService {
  private log = new Logger('Node');
  private localBranch: typeof schema.branch.$inferSelect | null = null;
  constructor(private dbs: DbService) {}

  get mode() {
    return config.mode;
  }

  async getLocalBranch() {
    if (config.mode !== 'branch') return null;
    if (this.localBranch) return this.localBranch;
    if (!config.branchCode) throw new Error('BRANCH_CODE is required when SERVER_MODE=branch');
    const b = await this.dbs.db.query.branch.findFirst({ where: eq(schema.branch.code, config.branchCode) });
    if (b) this.localBranch = b;
    return b ?? null;
  }

  resetCache() {
    this.localBranch = null;
  }

  /** True when HQ owns products, prices and users, so this server must not edit them. */
  async masterDataLocked(): Promise<boolean> {
    if (!syncConfigured()) return false;
    const b = await this.getLocalBranch();
    return !!b?.syncEnabled;
  }

  async assertMasterWritable() {
    if (await this.masterDataLocked()) {
      throw new ForbiddenException(
        'Products, prices, promotions and users are managed at head office. Make this change in the HQ admin.',
      );
    }
  }

  async branchCode(branchId: string): Promise<string> {
    const b = await this.dbs.db.query.branch.findFirst({ where: eq(schema.branch.id, branchId) });
    if (!b) throw new BusinessError('Branch not found');
    return b.code;
  }
}

/**
 * Manager approvals for actions a cashier may start but not finish alone.
 * The till asks a manager for their PIN, gets a short-lived override token
 * and sends it with the request.
 */
@Injectable()
export class ApprovalService {
  constructor(private jwt: JwtService) {}

  /**
   * Returns the approving user id, or the actor's id when they may act alone.
   * forceForCashier: a cashier always needs a manager, even for a permission
   * they hold (used for limits such as large discounts).
   */
  async require(
    user: RequestUser,
    permission: Permission,
    overrideToken?: string | null,
    reason?: string,
    forceForCashier = false,
  ): Promise<string> {
    const needsSupervisor = user.role === 'CASHIER' && (forceForCashier || SUPERVISOR_ACTIONS.includes(permission));
    if (user.permissions.has(permission) && !needsSupervisor) return user.id;
    if (!overrideToken) {
      throw new BusinessError(`Manager approval needed${reason ? ': ' + reason : ''}`, 403);
    }
    try {
      const p = await this.jwt.verifyAsync<OverrideTokenPayload>(overrideToken);
      if (p.typ !== 'override' || p.permission !== permission) throw new Error('scope');
      return p.approverId;
    } catch {
      throw new BusinessError('Manager approval is invalid or expired', 403);
    }
  }
}
