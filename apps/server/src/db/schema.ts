/**
 * Retail POS database schema (PostgreSQL, Drizzle ORM).
 *
 * Sync rules:
 *  - Every table that syncs between a branch server and the HQ server has a
 *    UUID id, updated_at and row_version. row_version is set by a database
 *    trigger from one global sequence on every write (see the custom
 *    migration), which gives a change cursor that does not depend on clocks.
 *  - Stock is an append-only ledger (stock_movement). stock_level is a cache
 *    rebuilt from the ledger, so movements written on different servers merge.
 *
 * Column names are snake_case in the database (casing option in db/client.ts).
 */
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  bigint,
  jsonb,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const money = (name?: string) => (name ? numeric(name, { precision: 14, scale: 2, mode: 'number' }) : numeric({ precision: 14, scale: 2, mode: 'number' }));
const qty = () => numeric({ precision: 14, scale: 3, mode: 'number' });
const cost = () => numeric({ precision: 14, scale: 4, mode: 'number' });
const rate = () => numeric({ precision: 6, scale: 3, mode: 'number' });
const ts = () => timestamp({ withTimezone: true, mode: 'date' });

/**
 * Columns every synced table carries. The last three are maintained by the
 * pos_bump_row_version() trigger and never set by application code:
 *  row_version  next value of a global sequence on every write
 *  version_at   wall-clock time that version was taken (for a safe read lag)
 *  sync_origin  branch whose push wrote the row on HQ, so it is not echoed back
 */
const syncCols = () => ({
  updatedAt: ts().notNull().defaultNow().$onUpdate(() => new Date()),
  rowVersion: bigint({ mode: 'number' }).notNull().default(0),
  versionAt: ts().notNull().defaultNow(),
  syncOrigin: uuid(),
});

export const roleEnum = pgEnum('role', ['OWNER', 'BRANCH_MANAGER', 'CASHIER', 'INVENTORY_MANAGER', 'ACCOUNTANT', 'DEVELOPER']);
export const saleStatusEnum = pgEnum('sale_status', ['COMPLETED', 'VOIDED']);
export const paymentMethodEnum = pgEnum('payment_method', ['CASH', 'CARD', 'QR', 'CREDIT', 'LOYALTY', 'VOUCHER', 'BANK']);
export const movementTypeEnum = pgEnum('movement_type', [
  'OPENING', 'SALE', 'SALE_RETURN', 'GRN', 'PURCHASE_RETURN', 'ADJUSTMENT', 'TRANSFER_OUT', 'TRANSFER_IN', 'VOID',
]);
export const shiftStatusEnum = pgEnum('shift_status', ['OPEN', 'CLOSED']);
export const cashMovementTypeEnum = pgEnum('cash_movement_type', ['PAY_IN', 'PAY_OUT', 'DROP']);
export const docStatusEnum = pgEnum('doc_status', ['DRAFT', 'ORDERED', 'PARTIAL', 'RECEIVED', 'CANCELLED']);
export const transferStatusEnum = pgEnum('transfer_status', ['DRAFT', 'SENT', 'RECEIVED', 'CANCELLED']);
export const promotionTypeEnum = pgEnum('promotion_type', ['PERCENT', 'AMOUNT', 'FIXED_PRICE', 'BUY_X_GET_Y', 'MULTI_BUY']);
export const loyaltyTypeEnum = pgEnum('loyalty_type', ['EARN', 'REDEEM', 'ADJUST', 'REVERSE']);
export const accountEntryTypeEnum = pgEnum('account_entry_type', ['CHARGE', 'PAYMENT', 'REFUND', 'ADJUST']);

// ---------- Organisation ----------

export const branch = pgTable('branch', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  address: text(),
  phone: text(),
  isActive: boolean().notNull().default(true),
  /** When false this branch runs alone even if an HQ URL is configured. */
  syncEnabled: boolean().notNull().default(true),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const setting = pgTable('setting', {
  id: uuid().primaryKey().defaultRandom(),
  key: text().notNull().unique(),
  value: jsonb().notNull(),
  ...syncCols(),
});

export const user = pgTable('app_user', {
  id: uuid().primaryKey().defaultRandom(),
  username: text().notNull().unique(),
  fullName: text().notNull(),
  passwordHash: text().notNull(),
  pinHash: text(),
  role: roleEnum().notNull(),
  branchId: uuid(),
  phone: text(),
  email: text(),
  employeeCode: text(),
  extraPermissions: text().array().notNull().default([]),
  deniedPermissions: text().array().notNull().default([]),
  isActive: boolean().notNull().default(true),
  lastLoginAt: ts(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const attendance = pgTable('attendance', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid().notNull(),
  branchId: uuid().notNull(),
  clockIn: ts().notNull(),
  clockOut: ts(),
  note: text(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.userId, t.clockIn)]);

export const terminal = pgTable('terminal', {
  id: uuid().primaryKey().defaultRandom(),
  branchId: uuid().notNull(),
  code: text().notNull(),
  name: text().notNull(),
  /** Printers, cash drawer, scale and customer display (TerminalHardware). */
  hardware: jsonb().notNull().default({}),
  isActive: boolean().notNull().default(true),
  lastSeenAt: ts(),
  appVersion: text(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [uniqueIndex().on(t.branchId, t.code)]);

export const auditLog = pgTable('audit_log', {
  id: uuid().primaryKey().defaultRandom(),
  branchId: uuid(),
  userId: uuid(),
  action: text().notNull(),
  entity: text(),
  entityId: text(),
  data: jsonb(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.entity, t.entityId), index().on(t.createdAt)]);

// ---------- Catalogue ----------

export const taxRate = pgTable('tax_rate', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  rate: rate().notNull(),
  isDefault: boolean().notNull().default(false),
  isActive: boolean().notNull().default(true),
  ...syncCols(),
});

export const category = pgTable('category', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  parentId: uuid(),
  sortOrder: integer().notNull().default(0),
  /** Shown as a quick button on the till. */
  showOnPos: boolean().notNull().default(false),
  color: text(),
  isActive: boolean().notNull().default(true),
  ...syncCols(),
});

export const product = pgTable('product', {
  id: uuid().primaryKey().defaultRandom(),
  sku: text().notNull().unique(),
  name: text().notNull(),
  /** Sinhala or Tamil name for labels and HTML receipts. */
  nameLocal: text(),
  categoryId: uuid(),
  brand: text(),
  unit: text().notNull().default('pcs'),
  isWeighed: boolean().notNull().default(false),
  /** Item code the weighing scale prints inside its barcodes. */
  pluCode: text().unique(),
  costPrice: money().notNull().default(0),
  sellPrice: money().notNull(),
  /** Maximum retail price printed by the maker. */
  mrp: money(),
  taxRateId: uuid(),
  trackStock: boolean().notNull().default(true),
  reorderLevel: qty().notNull().default(0),
  reorderQty: qty().notNull().default(0),
  /** Price is typed at the till. */
  openPrice: boolean().notNull().default(false),
  allowDiscount: boolean().notNull().default(true),
  showOnPos: boolean().notNull().default(false),
  supplierId: uuid(),
  isActive: boolean().notNull().default(true),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.name), index().on(t.categoryId)]);

export const productBarcode = pgTable('product_barcode', {
  id: uuid().primaryKey().defaultRandom(),
  productId: uuid().notNull(),
  barcode: text().notNull().unique(),
  /** Units per scan, e.g. 12 for a case barcode. */
  packQty: qty().notNull().default(1),
  /** Optional price for the whole pack. */
  packPrice: money(),
  deletedAt: ts(),
  ...syncCols(),
}, (t) => [index().on(t.productId)]);

export const branchPrice = pgTable('branch_price', {
  id: uuid().primaryKey().defaultRandom(),
  productId: uuid().notNull(),
  branchId: uuid().notNull(),
  sellPrice: money().notNull(),
  ...syncCols(),
}, (t) => [uniqueIndex().on(t.productId, t.branchId)]);

export const promotion = pgTable('promotion', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  type: promotionTypeEnum().notNull(),
  value: money().notNull(),
  buyQty: integer(),
  getQty: integer(),
  minQty: qty(),
  appliesToAll: boolean().notNull().default(false),
  productIds: uuid().array().notNull().default([]),
  categoryIds: uuid().array().notNull().default([]),
  branchIds: uuid().array().notNull().default([]),
  startAt: ts(),
  endAt: ts(),
  isActive: boolean().notNull().default(true),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

// ---------- Stock ----------

export const stockLevel = pgTable('stock_level', {
  branchId: uuid().notNull(),
  productId: uuid().notNull(),
  qty: qty().notNull().default(0),
  /** Weighted average cost at this branch. */
  avgCost: cost().notNull().default(0),
  updatedAt: ts().notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [primaryKey({ columns: [t.branchId, t.productId] })]);

export const stockMovement = pgTable('stock_movement', {
  id: uuid().primaryKey().defaultRandom(),
  branchId: uuid().notNull(),
  productId: uuid().notNull(),
  type: movementTypeEnum().notNull(),
  qty: qty().notNull(),
  unitCost: cost().notNull().default(0),
  refType: text(),
  refId: text(),
  note: text(),
  userId: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.branchId, t.productId, t.createdAt), index().on(t.refType, t.refId)]);

export const stockAdjustment = pgTable('stock_adjustment', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  branchId: uuid().notNull(),
  reason: text().notNull(),
  note: text(),
  /** A stock count: lines hold counted quantities. */
  isCount: boolean().notNull().default(false),
  userId: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const stockAdjustmentLine = pgTable('stock_adjustment_line', {
  id: uuid().primaryKey().defaultRandom(),
  adjustmentId: uuid().notNull(),
  productId: uuid().notNull(),
  qtyChange: qty().notNull(),
  countedQty: qty(),
  systemQty: qty(),
  unitCost: cost().notNull().default(0),
  ...syncCols(),
}, (t) => [index().on(t.adjustmentId)]);

export const stockTransfer = pgTable('stock_transfer', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  fromBranchId: uuid().notNull(),
  toBranchId: uuid().notNull(),
  status: transferStatusEnum().notNull().default('DRAFT'),
  note: text(),
  createdById: uuid(),
  sentAt: ts(),
  receivedAt: ts(),
  receivedById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const stockTransferLine = pgTable('stock_transfer_line', {
  id: uuid().primaryKey().defaultRandom(),
  transferId: uuid().notNull(),
  productId: uuid().notNull(),
  qty: qty().notNull(),
  receivedQty: qty(),
  unitCost: cost().notNull().default(0),
  ...syncCols(),
}, (t) => [index().on(t.transferId)]);

// ---------- Purchasing ----------

export const supplier = pgTable('supplier', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  contactName: text(),
  phone: text(),
  email: text(),
  address: text(),
  taxId: text(),
  paymentTerms: integer().notNull().default(30),
  isActive: boolean().notNull().default(true),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const purchaseOrder = pgTable('purchase_order', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  supplierId: uuid().notNull(),
  branchId: uuid().notNull(),
  status: docStatusEnum().notNull().default('DRAFT'),
  expectedDate: ts(),
  note: text(),
  total: money().notNull().default(0),
  createdById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const purchaseOrderLine = pgTable('purchase_order_line', {
  id: uuid().primaryKey().defaultRandom(),
  orderId: uuid().notNull(),
  productId: uuid().notNull(),
  qty: qty().notNull(),
  receivedQty: qty().notNull().default(0),
  unitCost: cost().notNull(),
  ...syncCols(),
}, (t) => [index().on(t.orderId)]);

export const goodsReceipt = pgTable('goods_receipt', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  supplierId: uuid().notNull(),
  branchId: uuid().notNull(),
  orderId: uuid(),
  invoiceNo: text(),
  invoiceDate: ts(),
  subtotal: money().notNull().default(0),
  discount: money().notNull().default(0),
  tax: money().notNull().default(0),
  total: money().notNull().default(0),
  note: text(),
  createdById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.supplierId)]);

export const goodsReceiptLine = pgTable('goods_receipt_line', {
  id: uuid().primaryKey().defaultRandom(),
  receiptId: uuid().notNull(),
  productId: uuid().notNull(),
  qty: qty().notNull(),
  freeQty: qty().notNull().default(0),
  unitCost: cost().notNull(),
  sellPrice: money(),
  batchNo: text(),
  expiryDate: ts(),
  lineTotal: money().notNull(),
  ...syncCols(),
}, (t) => [index().on(t.receiptId)]);

export const purchaseReturn = pgTable('purchase_return', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  supplierId: uuid().notNull(),
  branchId: uuid().notNull(),
  receiptId: uuid(),
  reason: text().notNull(),
  total: money().notNull().default(0),
  createdById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
});

export const purchaseReturnLine = pgTable('purchase_return_line', {
  id: uuid().primaryKey().defaultRandom(),
  returnId: uuid().notNull(),
  productId: uuid().notNull(),
  qty: qty().notNull(),
  unitCost: cost().notNull(),
  lineTotal: money().notNull(),
  ...syncCols(),
}, (t) => [index().on(t.returnId)]);

export const supplierPayment = pgTable('supplier_payment', {
  id: uuid().primaryKey().defaultRandom(),
  supplierId: uuid().notNull(),
  branchId: uuid(),
  amount: money().notNull(),
  method: paymentMethodEnum().notNull(),
  reference: text(),
  note: text(),
  paidAt: ts().notNull().defaultNow(),
  createdById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.supplierId)]);

// ---------- Customers ----------

export const customer = pgTable('customer', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  phone: text(),
  email: text(),
  address: text(),
  nic: text(),
  birthday: ts(),
  /** Cached sum of loyalty_transaction. */
  points: integer().notNull().default(0),
  /** Cached sum of customer_account_entry. Positive means the customer owes the shop. */
  balance: money().notNull().default(0),
  lifetimeSpend: money().notNull().default(0),
  tier: text(),
  creditLimit: money().notNull().default(0),
  isActive: boolean().notNull().default(true),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.name), index().on(t.phone)]);

export const loyaltyTransaction = pgTable('loyalty_transaction', {
  id: uuid().primaryKey().defaultRandom(),
  customerId: uuid().notNull(),
  branchId: uuid(),
  type: loyaltyTypeEnum().notNull(),
  points: integer().notNull(),
  saleId: text(),
  note: text(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.customerId)]);

export const customerAccountEntry = pgTable('customer_account_entry', {
  id: uuid().primaryKey().defaultRandom(),
  customerId: uuid().notNull(),
  branchId: uuid(),
  type: accountEntryTypeEnum().notNull(),
  /** Positive increases what the customer owes. */
  amount: money().notNull(),
  method: paymentMethodEnum(),
  saleId: text(),
  /** Set when a cash payment went into a till drawer. */
  shiftId: uuid(),
  reference: text(),
  note: text(),
  userId: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.customerId)]);

// ---------- Sales ----------

export const sale = pgTable('sale', {
  /** Created by the till so a retried request never makes a second sale. */
  id: uuid().primaryKey(),
  number: text().notNull().unique(),
  branchId: uuid().notNull(),
  terminalId: uuid(),
  shiftId: uuid(),
  cashierId: uuid().notNull(),
  customerId: uuid(),
  status: saleStatusEnum().notNull().default('COMPLETED'),
  subtotal: money().notNull(),
  discountTotal: money().notNull().default(0),
  taxTotal: money().notNull().default(0),
  rounding: money().notNull().default(0),
  total: money().notNull(),
  paidTotal: money().notNull(),
  changeDue: money().notNull().default(0),
  costTotal: money().notNull().default(0),
  pointsEarned: integer().notNull().default(0),
  pointsRedeemed: integer().notNull().default(0),
  note: text(),
  approvedById: uuid(),
  voidedById: uuid(),
  voidedAt: ts(),
  voidReason: text(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.branchId, t.createdAt), index().on(t.shiftId), index().on(t.customerId)]);

export const saleLine = pgTable('sale_line', {
  id: uuid().primaryKey().defaultRandom(),
  saleId: uuid().notNull(),
  lineNo: integer().notNull(),
  productId: uuid().notNull(),
  barcode: text(),
  name: text().notNull(),
  qty: qty().notNull(),
  unitPrice: money().notNull(),
  originalPrice: money().notNull(),
  promoDiscount: money().notNull().default(0),
  manualDiscount: money().notNull().default(0),
  discount: money().notNull().default(0),
  taxRate: rate().notNull().default(0),
  taxAmount: money().notNull().default(0),
  lineTotal: money().notNull(),
  unitCost: cost().notNull().default(0),
  promotionId: uuid(),
  returnedQty: qty().notNull().default(0),
  ...syncCols(),
}, (t) => [index().on(t.saleId), index().on(t.productId)]);

export const salePayment = pgTable('sale_payment', {
  id: uuid().primaryKey().defaultRandom(),
  saleId: uuid().notNull(),
  method: paymentMethodEnum().notNull(),
  amount: money().notNull(),
  reference: text(),
  ...syncCols(),
}, (t) => [index().on(t.saleId)]);

export const saleReturn = pgTable('sale_return', {
  id: uuid().primaryKey(),
  number: text().notNull().unique(),
  originalSaleId: uuid().notNull(),
  branchId: uuid().notNull(),
  terminalId: uuid(),
  shiftId: uuid(),
  cashierId: uuid().notNull(),
  approvedById: uuid(),
  customerId: uuid(),
  refundMethod: paymentMethodEnum().notNull(),
  reason: text().notNull(),
  total: money().notNull(),
  taxTotal: money().notNull().default(0),
  pointsReversed: integer().notNull().default(0),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.originalSaleId), index().on(t.shiftId)]);

export const saleReturnLine = pgTable('sale_return_line', {
  id: uuid().primaryKey().defaultRandom(),
  returnId: uuid().notNull(),
  saleLineId: uuid().notNull(),
  productId: uuid().notNull(),
  name: text().notNull(),
  qty: qty().notNull(),
  amount: money().notNull(),
  taxAmount: money().notNull().default(0),
  restock: boolean().notNull().default(true),
  unitCost: cost().notNull().default(0),
  ...syncCols(),
}, (t) => [index().on(t.returnId)]);

/** Parked baskets. Local to one server, not synced. */
export const heldSale = pgTable('held_sale', {
  id: uuid().primaryKey().defaultRandom(),
  branchId: uuid().notNull(),
  terminalId: uuid(),
  cashierId: uuid().notNull(),
  label: text(),
  cart: jsonb().notNull(),
  createdAt: ts().notNull().defaultNow(),
});

// ---------- Cash ----------

export const shift = pgTable('shift', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  branchId: uuid().notNull(),
  terminalId: uuid().notNull(),
  userId: uuid().notNull(),
  status: shiftStatusEnum().notNull().default('OPEN'),
  openedAt: ts().notNull().defaultNow(),
  closedAt: ts(),
  openingFloat: money().notNull(),
  expectedCash: money(),
  countedCash: money(),
  variance: money(),
  /** Note counts at close, e.g. {"5000": 3, "1000": 7}. */
  denominations: jsonb(),
  /** Totals per payment method at close. */
  summary: jsonb(),
  closeNote: text(),
  closedById: uuid(),
  ...syncCols(),
}, (t) => [index().on(t.terminalId, t.status)]);

export const cashMovement = pgTable('cash_movement', {
  id: uuid().primaryKey().defaultRandom(),
  shiftId: uuid().notNull(),
  branchId: uuid().notNull(),
  type: cashMovementTypeEnum().notNull(),
  amount: money().notNull(),
  reason: text().notNull(),
  userId: uuid().notNull(),
  approvedById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.shiftId)]);

export const expenseCategory = pgTable('expense_category', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull().unique(),
  isActive: boolean().notNull().default(true),
  ...syncCols(),
});

export const expense = pgTable('expense', {
  id: uuid().primaryKey().defaultRandom(),
  number: text().notNull().unique(),
  branchId: uuid().notNull(),
  categoryId: uuid(),
  amount: money().notNull(),
  method: paymentMethodEnum().notNull().default('CASH'),
  /** Set when paid from a till drawer, so the shift cash count includes it. */
  shiftId: uuid(),
  payee: text(),
  reference: text(),
  note: text(),
  expenseDate: ts().notNull().defaultNow(),
  userId: uuid().notNull(),
  createdAt: ts().notNull().defaultNow(),
  ...syncCols(),
}, (t) => [index().on(t.branchId, t.expenseDate)]);

// ---------- Infrastructure ----------

export const documentSequence = pgTable('document_sequence', {
  key: text().primaryKey(),
  next: integer().notNull().default(1),
});

export interface SyncRetry {
  /** Local row ids HQ rejected, per table. */
  push?: Record<string, string[]>;
  /** Rows from HQ this branch could not apply, per table. */
  pull?: Record<string, Record<string, unknown>[]>;
  /** When they were last tried again. */
  at?: string;
}

export const syncState = pgTable('sync_state', {
  id: text().primaryKey(),
  /** Highest remote row_version already pulled, per table. */
  pullCursors: jsonb().$type<Record<string, number>>().notNull().default({}),
  /** Highest local row_version already pushed, per table. */
  pushCursors: jsonb().$type<Record<string, number>>().notNull().default({}),
  /** Rows the other side did not accept, kept to be sent or applied again. */
  retry: jsonb().$type<SyncRetry>().notNull().default({}),
  lastPullAt: ts(),
  lastPushAt: ts(),
  lastError: text(),
  updatedAt: ts().notNull().defaultNow().$onUpdate(() => new Date()),
});

/** Branch servers allowed to sync with this HQ server. */
export const syncNode = pgTable('sync_node', {
  id: uuid().primaryKey().defaultRandom(),
  branchId: uuid().notNull().unique(),
  /** SHA-256 of the branch server's sync key. */
  keyHash: text().notNull(),
  lastSeenAt: ts(),
  lastIp: text(),
  createdAt: ts().notNull().defaultNow(),
});
