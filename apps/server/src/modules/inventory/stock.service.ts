import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { round2 } from '@pos/shared';
import { DbOrTx, schema } from '../../db/client';

type MovementType = (typeof schema.movementTypeEnum.enumValues)[number];

export interface MoveInput {
  branchId: string;
  productId: string;
  type: MovementType;
  /** Signed: positive adds stock, negative removes it. */
  qty: number;
  /** Cost per unit. Inbound movements update the weighted average cost. */
  unitCost?: number;
  refType?: string;
  refId?: string;
  note?: string | null;
  userId?: string | null;
  createdAt?: Date;
}

const INBOUND_COSTED: MovementType[] = ['GRN', 'TRANSFER_IN', 'OPENING'];

/**
 * The stock ledger. Every stock change goes through move(), which writes a
 * movement row and updates the cached level in the same transaction.
 */
@Injectable()
export class StockService {
  async move(tx: DbOrTx, m: MoveInput) {
    if (!m.qty) return;
    await tx.insert(schema.stockMovement).values({
      branchId: m.branchId,
      productId: m.productId,
      type: m.type,
      qty: m.qty,
      unitCost: m.unitCost ?? 0,
      refType: m.refType,
      refId: m.refId,
      note: m.note ?? null,
      userId: m.userId ?? null,
      createdAt: m.createdAt ?? new Date(),
    });

    const costed = INBOUND_COSTED.includes(m.type) && m.qty > 0 && (m.unitCost ?? 0) > 0;
    // Weighted average: only blend in when existing stock is positive, so
    // negative stock from offline selling does not distort cost.
    await tx.execute(sql`
      INSERT INTO stock_level (branch_id, product_id, qty, avg_cost, updated_at)
      VALUES (${m.branchId}, ${m.productId}, ${m.qty}, ${costed ? m.unitCost! : 0}, now())
      ON CONFLICT (branch_id, product_id) DO UPDATE SET
        avg_cost = CASE
          WHEN ${costed} THEN
            CASE WHEN stock_level.qty > 0
              THEN ROUND((stock_level.qty * stock_level.avg_cost + ${m.qty}::numeric * ${m.unitCost ?? 0}::numeric) / (stock_level.qty + ${m.qty}::numeric), 4)
              ELSE ${m.unitCost ?? 0}::numeric END
          ELSE stock_level.avg_cost END,
        qty = stock_level.qty + ${m.qty}::numeric,
        updated_at = now()`);
  }

  /** Current cost per unit at a branch, falling back to the product's cost price. */
  async unitCosts(tx: DbOrTx, branchId: string, productIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!productIds.length) return out;
    const rows = await tx
      .select({ id: schema.product.id, costPrice: schema.product.costPrice, avgCost: schema.stockLevel.avgCost })
      .from(schema.product)
      .leftJoin(schema.stockLevel, and(eq(schema.stockLevel.productId, schema.product.id), eq(schema.stockLevel.branchId, branchId)))
      .where(inArray(schema.product.id, productIds));
    for (const r of rows) out.set(r.id, Number(r.avgCost) > 0 ? Number(r.avgCost) : Number(r.costPrice));
    return out;
  }

  async levels(tx: DbOrTx, branchId: string, productIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!productIds.length) return out;
    const rows = await tx
      .select()
      .from(schema.stockLevel)
      .where(and(eq(schema.stockLevel.branchId, branchId), inArray(schema.stockLevel.productId, productIds)));
    for (const r of rows) out.set(r.productId, Number(r.qty));
    return out;
  }

  /**
   * Rebuilds cached levels from the ledger. Used after sync brings in
   * movements written on another server.
   */
  async rebuild(tx: DbOrTx, pairs: { branchId: string; productId: string }[]) {
    const seen = new Set<string>();
    for (const p of pairs) {
      const k = `${p.branchId}:${p.productId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      await tx.execute(sql`
        INSERT INTO stock_level (branch_id, product_id, qty, avg_cost, updated_at)
        SELECT ${p.branchId}, ${p.productId},
          COALESCE(SUM(qty), 0),
          COALESCE(
            (SELECT ROUND(SUM(qty * unit_cost) / NULLIF(SUM(qty), 0), 4) FROM stock_movement
              WHERE branch_id = ${p.branchId} AND product_id = ${p.productId}
                AND type IN ('GRN','TRANSFER_IN','OPENING') AND qty > 0 AND unit_cost > 0),
            0),
          now()
        FROM stock_movement WHERE branch_id = ${p.branchId} AND product_id = ${p.productId}
        ON CONFLICT (branch_id, product_id) DO UPDATE SET qty = EXCLUDED.qty,
          avg_cost = CASE WHEN EXCLUDED.avg_cost > 0 THEN EXCLUDED.avg_cost ELSE stock_level.avg_cost END,
          updated_at = now()`);
    }
  }
}

export const costOf = (qty: number, unitCost: number) => round2(qty * unitCost);
