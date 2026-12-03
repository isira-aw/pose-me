/**
 * Which tables sync, in which direction, and which rows each branch gets.
 *
 *  down  HQ -> branch only (master data owned by head office)
 *  up    branch -> HQ only (data only ever created at a branch)
 *  both  either way, newest updated_at wins
 *
 * scope(b) limits what HQ sends to branch b. Global tables send everything.
 */
import { sql, SQL } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { schema } from '../../db/client';

export interface SyncEntity {
  name: string;
  table: PgTable & { id: unknown; updatedAt: unknown; rowVersion: unknown };
  direction: 'down' | 'up' | 'both';
  scope?: (branchId: string) => SQL;
}

const byBranch = (col: string) => (b: string) => sql.raw(`${col} = '${b.replace(/[^0-9a-f-]/gi, '')}'`);
const childOf = (fk: string, parent: string, col = 'branch_id') => (b: string) =>
  sql.raw(`${fk} IN (SELECT id FROM ${parent} WHERE ${col} = '${b.replace(/[^0-9a-f-]/gi, '')}')`);

const s = schema;
export const SYNC_ENTITIES: SyncEntity[] = [
  // Master data from head office
  { name: 'branch', table: s.branch, direction: 'down' },
  { name: 'setting', table: s.setting, direction: 'down' },
  { name: 'taxRate', table: s.taxRate, direction: 'down' },
  { name: 'category', table: s.category, direction: 'down' },
  { name: 'product', table: s.product, direction: 'down' },
  { name: 'productBarcode', table: s.productBarcode, direction: 'down' },
  { name: 'branchPrice', table: s.branchPrice, direction: 'down', scope: byBranch('branch_id') },
  { name: 'promotion', table: s.promotion, direction: 'down' },
  { name: 'supplier', table: s.supplier, direction: 'down' },
  { name: 'expenseCategory', table: s.expenseCategory, direction: 'down' },

  // Shared both ways
  { name: 'user', table: s.user, direction: 'both', scope: (b) => sql.raw(`(branch_id IS NULL OR branch_id = '${b.replace(/[^0-9a-f-]/gi, '')}')`) },
  { name: 'terminal', table: s.terminal, direction: 'both', scope: byBranch('branch_id') },
  { name: 'customer', table: s.customer, direction: 'both' },
  { name: 'loyaltyTransaction', table: s.loyaltyTransaction, direction: 'both' },
  { name: 'customerAccountEntry', table: s.customerAccountEntry, direction: 'both' },
  { name: 'stockMovement', table: s.stockMovement, direction: 'both', scope: byBranch('branch_id') },
  { name: 'stockAdjustment', table: s.stockAdjustment, direction: 'both', scope: byBranch('branch_id') },
  { name: 'stockAdjustmentLine', table: s.stockAdjustmentLine, direction: 'both', scope: childOf('adjustment_id', 'stock_adjustment') },
  {
    name: 'stockTransfer',
    table: s.stockTransfer,
    direction: 'both',
    scope: (b) => sql.raw(`(from_branch_id = '${b.replace(/[^0-9a-f-]/gi, '')}' OR to_branch_id = '${b.replace(/[^0-9a-f-]/gi, '')}')`),
  },
  {
    name: 'stockTransferLine',
    table: s.stockTransferLine,
    direction: 'both',
    scope: (b) =>
      sql.raw(`transfer_id IN (SELECT id FROM stock_transfer WHERE from_branch_id = '${b.replace(/[^0-9a-f-]/gi, '')}' OR to_branch_id = '${b.replace(/[^0-9a-f-]/gi, '')}')`),
  },
  { name: 'purchaseOrder', table: s.purchaseOrder, direction: 'both', scope: byBranch('branch_id') },
  { name: 'purchaseOrderLine', table: s.purchaseOrderLine, direction: 'both', scope: childOf('order_id', 'purchase_order') },
  { name: 'goodsReceipt', table: s.goodsReceipt, direction: 'both', scope: byBranch('branch_id') },
  { name: 'goodsReceiptLine', table: s.goodsReceiptLine, direction: 'both', scope: childOf('receipt_id', 'goods_receipt') },
  { name: 'purchaseReturn', table: s.purchaseReturn, direction: 'both', scope: byBranch('branch_id') },
  { name: 'purchaseReturnLine', table: s.purchaseReturnLine, direction: 'both', scope: childOf('return_id', 'purchase_return') },
  { name: 'supplierPayment', table: s.supplierPayment, direction: 'both', scope: byBranch('branch_id') },
  { name: 'expense', table: s.expense, direction: 'both', scope: byBranch('branch_id') },

  // Created only at the branch
  { name: 'sale', table: s.sale, direction: 'up' },
  { name: 'saleLine', table: s.saleLine, direction: 'up' },
  { name: 'salePayment', table: s.salePayment, direction: 'up' },
  { name: 'saleReturn', table: s.saleReturn, direction: 'up' },
  { name: 'saleReturnLine', table: s.saleReturnLine, direction: 'up' },
  { name: 'shift', table: s.shift, direction: 'up' },
  { name: 'cashMovement', table: s.cashMovement, direction: 'up' },
  { name: 'attendance', table: s.attendance, direction: 'up' },
  { name: 'auditLog', table: s.auditLog, direction: 'up' },
];

export const ENTITY_BY_NAME = new Map(SYNC_ENTITIES.map((e) => [e.name, e]));
export const PUSHED = SYNC_ENTITIES.filter((e) => e.direction !== 'down');
export const PULLED = SYNC_ENTITIES.filter((e) => e.direction !== 'up');

/** Seconds a version must age before it is read, so late commits are not skipped. */
export const SAFE_LAG_SECONDS = Number(process.env.SYNC_SAFE_LAG_SEC ?? 20);
export const BATCH = 500;
