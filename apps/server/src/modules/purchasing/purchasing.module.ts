import { Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { round2, round3 } from '@pos/shared';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, RequestUser, requireBranch, scopeBranch, seesAllBranches } from '../../common/auth';
import { AuditService, NodeService, SequenceService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { PageQuery, zPage, ZodPipe } from '../../common/zod';
import { InventoryModule } from '../inventory/inventory.module';
import { StockService } from '../inventory/stock.service';

const { supplier, purchaseOrder, purchaseOrderLine, goodsReceipt, goodsReceiptLine, purchaseReturn, purchaseReturnLine, supplierPayment, product } = schema;

const zSupplier = z.object({
  code: z.string().trim().max(20).optional(),
  name: z.string().trim().min(1).max(150),
  contactName: z.string().max(100).optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal('')),
  address: z.string().max(300).optional().nullable(),
  taxId: z.string().max(40).optional().nullable(),
  paymentTerms: z.coerce.number().int().min(0).max(365).default(30),
  isActive: z.boolean().default(true),
});
const zPO = z.object({
  supplierId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  expectedDate: z.coerce.date().optional().nullable(),
  note: z.string().max(500).optional().nullable(),
  lines: z.array(z.object({ productId: z.string().uuid(), qty: z.coerce.number().positive(), unitCost: z.coerce.number().min(0) })).min(1).max(2000),
});
const zGRN = z.object({
  supplierId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional().nullable(),
  invoiceNo: z.string().max(60).optional().nullable(),
  invoiceDate: z.coerce.date().optional().nullable(),
  discount: z.coerce.number().min(0).default(0),
  tax: z.coerce.number().min(0).default(0),
  note: z.string().max(500).optional().nullable(),
  /** Update the product's selling price from the GRN line when given. */
  updatePrices: z.boolean().default(true),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        qty: z.coerce.number().positive(),
        freeQty: z.coerce.number().min(0).default(0),
        unitCost: z.coerce.number().min(0),
        sellPrice: z.coerce.number().min(0).optional().nullable(),
        batchNo: z.string().max(40).optional().nullable(),
        expiryDate: z.coerce.date().optional().nullable(),
      }),
    )
    .min(1)
    .max(2000),
});
const zPReturn = z.object({
  supplierId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  receiptId: z.string().uuid().optional().nullable(),
  reason: z.string().trim().min(2).max(200),
  lines: z.array(z.object({ productId: z.string().uuid(), qty: z.coerce.number().positive(), unitCost: z.coerce.number().min(0) })).min(1),
});
const zPayment = z.object({
  supplierId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  amount: z.coerce.number().positive(),
  method: z.enum(['CASH', 'CARD', 'QR', 'BANK', 'CREDIT', 'VOUCHER', 'LOYALTY']).default('BANK'),
  reference: z.string().max(100).optional().nullable(),
  note: z.string().max(300).optional().nullable(),
  paidAt: z.coerce.date().optional(),
});

@Injectable()
export class PurchasingService {
  constructor(
    private dbs: DbService,
    private seq: SequenceService,
    private node: NodeService,
    private stock: StockService,
    private audit: AuditService,
  ) {}

  // ---------- Suppliers ----------

  async suppliers(q: PageQuery) {
    const cond = q.search ? or(ilike(supplier.name, `%${q.search}%`), ilike(supplier.code, `%${q.search}%`), ilike(supplier.phone, `%${q.search}%`)) : undefined;
    const rows = await this.dbs.db
      .select({
        s: supplier,
        balance: sql<number>`(
          COALESCE((SELECT SUM(total) FROM goods_receipt WHERE supplier_id = ${supplier.id}),0)
          - COALESCE((SELECT SUM(total) FROM purchase_return WHERE supplier_id = ${supplier.id}),0)
          - COALESCE((SELECT SUM(amount) FROM supplier_payment WHERE supplier_id = ${supplier.id}),0))::float`,
      })
      .from(supplier)
      .where(cond)
      .orderBy(supplier.name)
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(supplier).where(cond);
    return { rows: rows.map((r) => ({ ...r.s, balance: round2(r.balance) })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async saveSupplier(id: string | null, data: z.infer<typeof zSupplier>, user: RequestUser) {
    await this.node.assertMasterWritable();
    const values = { ...data, email: data.email || null };
    if (id) return (await this.dbs.db.update(supplier).set(values).where(eq(supplier.id, id)).returning())[0];
    return this.dbs.tx(async (tx) => {
      const code = data.code || `S${String(await this.seq.next(tx, 'supplier')).padStart(5, '0')}`;
      const [s] = await tx.insert(supplier).values({ ...values, code }).returning();
      await this.audit.log(tx, user, 'SUPPLIER_CREATED', 'supplier', s.id, { name: s.name });
      return s;
    });
  }

  /** Supplier statement: invoices, returns and payments with a running balance. */
  async statement(supplierId: string) {
    const s = await this.dbs.db.query.supplier.findFirst({ where: eq(supplier.id, supplierId) });
    if (!s) throw new NotFoundException('Supplier not found');
    const r = await this.dbs.db.execute<{ date: Date; type: string; ref: string; amount: number }>(sql`
      SELECT created_at AS date, 'INVOICE' AS type, COALESCE(invoice_no, number) AS ref, total::float AS amount FROM goods_receipt WHERE supplier_id = ${supplierId}
      UNION ALL SELECT created_at, 'RETURN', number, -total::float FROM purchase_return WHERE supplier_id = ${supplierId}
      UNION ALL SELECT paid_at, 'PAYMENT', COALESCE(reference, method::text), -amount::float FROM supplier_payment WHERE supplier_id = ${supplierId}
      ORDER BY 1`);
    let balance = 0;
    const entries = r.rows.map((e) => ({ ...e, balance: (balance = round2(balance + e.amount)) }));
    return { supplier: s, entries, balance };
  }

  // ---------- Purchase orders ----------

  async createPO(body: z.infer<typeof zPO>, branchId: string, user: RequestUser) {
    return this.dbs.tx(async (tx) => {
      const number = await this.seq.docNumber(tx, await this.node.branchCode(branchId), 'PO');
      const total = round2(body.lines.reduce((a, l) => a + l.qty * l.unitCost, 0));
      const [po] = await tx
        .insert(purchaseOrder)
        .values({ number, supplierId: body.supplierId, branchId, expectedDate: body.expectedDate, note: body.note, total, createdById: user.id })
        .returning();
      await tx.insert(purchaseOrderLine).values(body.lines.map((l) => ({ orderId: po.id, ...l })));
      return po;
    });
  }

  async setPOStatus(id: string, status: 'ORDERED' | 'CANCELLED', user: RequestUser) {
    const po = await this.dbs.db.query.purchaseOrder.findFirst({ where: eq(purchaseOrder.id, id) });
    if (!po) throw new NotFoundException();
    if (status === 'ORDERED' && po.status !== 'DRAFT') throw new BusinessError('Only drafts can be marked as ordered');
    if (status === 'CANCELLED' && !['DRAFT', 'ORDERED'].includes(po.status)) throw new BusinessError('This order has receipts and cannot be cancelled');
    await this.audit.log(null, user, 'PO_' + status, 'purchase_order', id, { number: po.number }, po.branchId);
    return (await this.dbs.db.update(purchaseOrder).set({ status }).where(eq(purchaseOrder.id, id)).returning())[0];
  }

  async orders(q: PageQuery & { status?: string; supplierId?: string }, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(purchaseOrder.branchId, branchId));
    if (q.status) where.push(sql`${purchaseOrder.status}::text = ${q.status}`);
    if (q.supplierId) where.push(eq(purchaseOrder.supplierId, q.supplierId));
    if (q.search) where.push(ilike(purchaseOrder.number, `%${q.search}%`));
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ o: purchaseOrder, supplierName: supplier.name })
      .from(purchaseOrder)
      .leftJoin(supplier, eq(supplier.id, purchaseOrder.supplierId))
      .where(cond)
      .orderBy(desc(purchaseOrder.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(purchaseOrder).where(cond);
    return { rows: rows.map((r) => ({ ...r.o, supplierName: r.supplierName })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async order(id: string) {
    const po = await this.dbs.db.query.purchaseOrder.findFirst({ where: eq(purchaseOrder.id, id) });
    if (!po) throw new NotFoundException();
    const lines = await this.dbs.db
      .select({ l: purchaseOrderLine, name: product.name, sku: product.sku })
      .from(purchaseOrderLine)
      .leftJoin(product, eq(product.id, purchaseOrderLine.productId))
      .where(eq(purchaseOrderLine.orderId, id));
    return { ...po, lines: lines.map((r) => ({ ...r.l, name: r.name, sku: r.sku })) };
  }

  /** Suggested order: items at or below reorder level, with their reorder quantity. */
  async reorderSuggestions(branchId: string, supplierId?: string) {
    const r = await this.dbs.db.execute(sql`
      SELECT p.id AS "productId", p.name, p.sku, p.cost_price::float AS "unitCost", p.reorder_level::float AS "reorderLevel",
        COALESCE(sl.qty, 0)::float AS qty,
        GREATEST(p.reorder_qty, p.reorder_level - COALESCE(sl.qty,0))::float AS "suggestedQty"
      FROM product p LEFT JOIN stock_level sl ON sl.product_id = p.id AND sl.branch_id = ${branchId}
      WHERE p.is_active AND p.track_stock AND p.reorder_level > 0 AND COALESCE(sl.qty,0) <= p.reorder_level
      ${supplierId ? sql`AND p.supplier_id = ${supplierId}` : sql``}
      ORDER BY p.name LIMIT 1000`);
    return r.rows;
  }

  // ---------- Goods receipts ----------

  async createGRN(body: z.infer<typeof zGRN>, branchId: string, user: RequestUser) {
    return this.dbs.tx(async (tx) => {
      const number = await this.seq.docNumber(tx, await this.node.branchCode(branchId), 'GRN');
      const subtotal = round2(body.lines.reduce((a, l) => a + l.qty * l.unitCost, 0));
      const total = round2(subtotal - body.discount + body.tax);
      const [grn] = await tx
        .insert(goodsReceipt)
        .values({ number, supplierId: body.supplierId, branchId, orderId: body.orderId, invoiceNo: body.invoiceNo, invoiceDate: body.invoiceDate, subtotal, discount: body.discount, tax: body.tax, total, note: body.note, createdById: user.id })
        .returning();
      // An invoice discount lowers the real cost of every unit received.
      const discountFactor = subtotal > 0 ? (subtotal - body.discount) / subtotal : 1;
      for (const l of body.lines) {
        const lineTotal = round2(l.qty * l.unitCost);
        await tx.insert(goodsReceiptLine).values({ receiptId: grn.id, productId: l.productId, qty: l.qty, freeQty: l.freeQty, unitCost: l.unitCost, sellPrice: l.sellPrice ?? null, batchNo: l.batchNo, expiryDate: l.expiryDate, lineTotal });
        const units = round3(l.qty + l.freeQty);
        const effectiveCost = units > 0 ? Math.round(((lineTotal * discountFactor) / units) * 10000) / 10000 : l.unitCost;
        await this.stock.move(tx, { branchId, productId: l.productId, type: 'GRN', qty: units, unitCost: effectiveCost, refType: 'grn', refId: grn.id, userId: user.id });
        const upd: Partial<typeof product.$inferInsert> = { costPrice: round2(effectiveCost) };
        if (body.updatePrices && l.sellPrice) upd.sellPrice = l.sellPrice;
        await tx.update(product).set(upd).where(eq(product.id, l.productId));
        if (body.orderId) {
          await tx
            .update(purchaseOrderLine)
            .set({ receivedQty: sql`${purchaseOrderLine.receivedQty} + ${l.qty}` })
            .where(and(eq(purchaseOrderLine.orderId, body.orderId), eq(purchaseOrderLine.productId, l.productId)));
        }
      }
      if (body.orderId) {
        const r = await tx.execute<{ open: number }>(sql`SELECT count(*)::int AS open FROM purchase_order_line WHERE order_id = ${body.orderId} AND received_qty < qty`);
        await tx.update(purchaseOrder).set({ status: r.rows[0].open > 0 ? 'PARTIAL' : 'RECEIVED' }).where(eq(purchaseOrder.id, body.orderId));
      }
      await this.audit.log(tx, user, 'GRN_CREATED', 'goods_receipt', grn.id, { number, total, invoiceNo: body.invoiceNo }, branchId);
      return grn;
    });
  }

  async receipts(q: PageQuery & { supplierId?: string }, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(goodsReceipt.branchId, branchId));
    if (q.supplierId) where.push(eq(goodsReceipt.supplierId, q.supplierId));
    if (q.search) where.push(or(ilike(goodsReceipt.number, `%${q.search}%`), ilike(goodsReceipt.invoiceNo, `%${q.search}%`))!);
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ g: goodsReceipt, supplierName: supplier.name })
      .from(goodsReceipt)
      .leftJoin(supplier, eq(supplier.id, goodsReceipt.supplierId))
      .where(cond)
      .orderBy(desc(goodsReceipt.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(goodsReceipt).where(cond);
    return { rows: rows.map((r) => ({ ...r.g, supplierName: r.supplierName })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async receipt(id: string) {
    const g = await this.dbs.db.query.goodsReceipt.findFirst({ where: eq(goodsReceipt.id, id) });
    if (!g) throw new NotFoundException();
    const lines = await this.dbs.db
      .select({ l: goodsReceiptLine, name: product.name, sku: product.sku })
      .from(goodsReceiptLine)
      .leftJoin(product, eq(product.id, goodsReceiptLine.productId))
      .where(eq(goodsReceiptLine.receiptId, id));
    return { ...g, lines: lines.map((r) => ({ ...r.l, name: r.name, sku: r.sku })) };
  }

  // ---------- Returns to supplier and payments ----------

  async createReturn(body: z.infer<typeof zPReturn>, branchId: string, user: RequestUser) {
    return this.dbs.tx(async (tx) => {
      const number = await this.seq.docNumber(tx, await this.node.branchCode(branchId), 'PRN');
      const total = round2(body.lines.reduce((a, l) => a + l.qty * l.unitCost, 0));
      const [ret] = await tx.insert(purchaseReturn).values({ number, supplierId: body.supplierId, branchId, receiptId: body.receiptId, reason: body.reason, total, createdById: user.id }).returning();
      for (const l of body.lines) {
        await tx.insert(purchaseReturnLine).values({ returnId: ret.id, productId: l.productId, qty: l.qty, unitCost: l.unitCost, lineTotal: round2(l.qty * l.unitCost) });
        await this.stock.move(tx, { branchId, productId: l.productId, type: 'PURCHASE_RETURN', qty: -l.qty, unitCost: l.unitCost, refType: 'purchase_return', refId: ret.id, userId: user.id, note: body.reason });
      }
      await this.audit.log(tx, user, 'PURCHASE_RETURN', 'purchase_return', ret.id, { number, total }, branchId);
      return ret;
    });
  }

  async returns(q: PageQuery, branchId: string | undefined) {
    const cond = branchId ? eq(purchaseReturn.branchId, branchId) : undefined;
    const rows = await this.dbs.db
      .select({ r: purchaseReturn, supplierName: supplier.name })
      .from(purchaseReturn)
      .leftJoin(supplier, eq(supplier.id, purchaseReturn.supplierId))
      .where(cond)
      .orderBy(desc(purchaseReturn.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(purchaseReturn).where(cond);
    return { rows: rows.map((r) => ({ ...r.r, supplierName: r.supplierName })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async pay(body: z.infer<typeof zPayment>, user: RequestUser) {
    const [p] = await this.dbs.db.insert(supplierPayment).values({ ...body, createdById: user.id }).returning();
    await this.audit.log(null, user, 'SUPPLIER_PAID', 'supplier_payment', p.id, { supplierId: body.supplierId, amount: body.amount }, body.branchId);
    return p;
  }

  async payments(q: PageQuery & { supplierId?: string }) {
    const cond = q.supplierId ? eq(supplierPayment.supplierId, q.supplierId) : undefined;
    const rows = await this.dbs.db
      .select({ p: supplierPayment, supplierName: supplier.name })
      .from(supplierPayment)
      .leftJoin(supplier, eq(supplier.id, supplierPayment.supplierId))
      .where(cond)
      .orderBy(desc(supplierPayment.paidAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    return { rows: rows.map((r) => ({ ...r.p, supplierName: r.supplierName })) };
  }
}

const zDocQuery = zPage.extend({ status: z.string().optional(), supplierId: z.string().uuid().optional() });

@Controller('purchasing')
export class PurchasingController {
  constructor(private svc: PurchasingService) {}

  @Get('suppliers')
  @Perm('purchasing:view')
  suppliers(@Query(new ZodPipe(zPage)) q: PageQuery) {
    return this.svc.suppliers(q);
  }

  @Post('suppliers')
  @Perm('purchasing:manage')
  createSupplier(@Body(new ZodPipe(zSupplier)) b: z.infer<typeof zSupplier>, @CurrentUser() u: RequestUser) {
    return this.svc.saveSupplier(null, b, u);
  }

  @Put('suppliers/:id')
  @Perm('purchasing:manage')
  updateSupplier(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zSupplier)) b: z.infer<typeof zSupplier>, @CurrentUser() u: RequestUser) {
    return this.svc.saveSupplier(id, b, u);
  }

  @Get('suppliers/:id/statement')
  @Perm('purchasing:view')
  statement(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.statement(id);
  }

  @Get('orders')
  @Perm('purchasing:view')
  orders(@Query(new ZodPipe(zDocQuery)) q: z.infer<typeof zDocQuery>, @CurrentUser() u: RequestUser) {
    return this.svc.orders(q, scopeBranch(u, q.branchId));
  }

  @Get('orders/suggestions')
  @Perm('purchasing:manage')
  suggestions(@Query('branchId') branchId: string | undefined, @Query('supplierId') supplierId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.reorderSuggestions(requireBranch(u, branchId), supplierId);
  }

  @Get('orders/:id')
  @Perm('purchasing:view')
  order(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.order(id);
  }

  @Post('orders')
  @Perm('purchasing:manage')
  createOrder(@Body(new ZodPipe(zPO)) b: z.infer<typeof zPO>, @CurrentUser() u: RequestUser) {
    return this.svc.createPO(b, requireBranch(u, b.branchId), u);
  }

  @Post('orders/:id/status')
  @Perm('purchasing:manage')
  @HttpCode(200)
  orderStatus(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ status: z.enum(['ORDERED', 'CANCELLED']) }))) b: { status: 'ORDERED' | 'CANCELLED' }, @CurrentUser() u: RequestUser) {
    return this.svc.setPOStatus(id, b.status, u);
  }

  @Get('receipts')
  @Perm('purchasing:view')
  receipts(@Query(new ZodPipe(zDocQuery)) q: z.infer<typeof zDocQuery>, @CurrentUser() u: RequestUser) {
    return this.svc.receipts(q, scopeBranch(u, q.branchId));
  }

  @Get('receipts/:id')
  @Perm('purchasing:view')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.receipt(id);
  }

  @Post('receipts')
  @Perm('purchasing:receive')
  createReceipt(@Body(new ZodPipe(zGRN)) b: z.infer<typeof zGRN>, @CurrentUser() u: RequestUser) {
    return this.svc.createGRN(b, requireBranch(u, b.branchId), u);
  }

  @Get('returns')
  @Perm('purchasing:view')
  returns(@Query(new ZodPipe(zPage)) q: PageQuery, @CurrentUser() u: RequestUser) {
    return this.svc.returns(q, scopeBranch(u, q.branchId));
  }

  @Post('returns')
  @Perm('purchasing:manage')
  createReturn(@Body(new ZodPipe(zPReturn)) b: z.infer<typeof zPReturn>, @CurrentUser() u: RequestUser) {
    return this.svc.createReturn(b, requireBranch(u, b.branchId), u);
  }

  @Get('payments')
  @Perm('purchasing:view')
  payments(@Query(new ZodPipe(zDocQuery)) q: z.infer<typeof zDocQuery>) {
    return this.svc.payments(q);
  }

  @Post('payments')
  @Perm('purchasing:pay')
  pay(@Body(new ZodPipe(zPayment)) b: z.infer<typeof zPayment>, @CurrentUser() u: RequestUser) {
    if (b.branchId && !seesAllBranches(u) && u.branchId !== b.branchId) throw new BusinessError('Wrong branch', 403);
    return this.svc.pay({ ...b, branchId: b.branchId ?? u.branchId }, u);
  }
}

@Module({ imports: [InventoryModule], controllers: [PurchasingController], providers: [PurchasingService] })
export class PurchasingModule {}
