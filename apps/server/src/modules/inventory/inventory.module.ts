import { Body, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { round3 } from '@pos/shared';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, RequestUser, requireBranch, scopeBranch, seesAllBranches } from '../../common/auth';
import { AuditService, NodeService, SequenceService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { PageQuery, zPage, ZodPipe } from '../../common/zod';
import { StockService } from './stock.service';

const { product, stockLevel, stockMovement, stockAdjustment, stockAdjustmentLine, stockTransfer, stockTransferLine, branch } = schema;

const zAdjustment = z.object({
  branchId: z.string().uuid().optional(),
  reason: z.string().trim().min(1).max(100),
  note: z.string().max(500).optional().nullable(),
  isCount: z.boolean().default(false),
  lines: z
    .array(z.object({ productId: z.string().uuid(), qtyChange: z.coerce.number().optional(), countedQty: z.coerce.number().min(0).optional() }))
    .min(1)
    .max(5000),
});
const zTransfer = z.object({
  fromBranchId: z.string().uuid().optional(),
  toBranchId: z.string().uuid(),
  note: z.string().max(500).optional().nullable(),
  lines: z.array(z.object({ productId: z.string().uuid(), qty: z.coerce.number().positive() })).min(1).max(2000),
});
const zReceive = z.object({ lines: z.array(z.object({ lineId: z.string().uuid(), receivedQty: z.coerce.number().min(0) })).optional() });
const zStockQuery = zPage.extend({
  lowStock: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  categoryId: z.string().uuid().optional(),
});
const zMoveQuery = zPage.extend({ productId: z.string().uuid().optional(), type: z.string().optional() });

@Injectable()
export class InventoryService {
  constructor(
    private dbs: DbService,
    private stock: StockService,
    private seq: SequenceService,
    private node: NodeService,
    private audit: AuditService,
  ) {}

  async stockList(q: z.infer<typeof zStockQuery>, branchId: string | undefined) {
    const where: SQL[] = [eq(product.isActive, true), eq(product.trackStock, true)];
    if (q.search) where.push(or(ilike(product.name, `%${q.search}%`), ilike(product.sku, `%${q.search}%`))!);
    if (q.categoryId) where.push(eq(product.categoryId, q.categoryId));
    const levelQty = branchId
      ? sql`COALESCE((SELECT qty FROM stock_level WHERE product_id = ${product.id} AND branch_id = ${branchId}), 0)`
      : sql`COALESCE((SELECT SUM(qty) FROM stock_level WHERE product_id = ${product.id}), 0)`;
    const avgCost = branchId
      ? sql`COALESCE(NULLIF((SELECT avg_cost FROM stock_level WHERE product_id = ${product.id} AND branch_id = ${branchId}), 0), ${product.costPrice})`
      : product.costPrice;
    if (q.lowStock) where.push(sql`${levelQty} <= ${product.reorderLevel}`);
    const cond = and(...where);
    const [rows, [{ count, value }]] = await Promise.all([
      this.dbs.db
        .select({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          unit: product.unit,
          reorderLevel: product.reorderLevel,
          reorderQty: product.reorderQty,
          sellPrice: product.sellPrice,
          qty: sql<number>`${levelQty}::float`,
          avgCost: sql<number>`${avgCost}::float`,
        })
        .from(product)
        .where(cond)
        .orderBy(asc(product.name))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.dbs.db
        .select({ count: sql<number>`count(*)::int`, value: sql<number>`COALESCE(SUM(GREATEST(${levelQty},0) * ${avgCost}),0)::float` })
        .from(product)
        .where(cond),
    ]);
    return { rows, total: count, stockValue: value, page: q.page, pageSize: q.pageSize };
  }

  async movements(q: z.infer<typeof zMoveQuery>, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(stockMovement.branchId, branchId));
    if (q.productId) where.push(eq(stockMovement.productId, q.productId));
    if (q.type) where.push(sql`${stockMovement.type}::text = ${q.type}`);
    if (q.from) where.push(gte(stockMovement.createdAt, q.from));
    if (q.to) where.push(lte(stockMovement.createdAt, q.to));
    const cond = where.length ? and(...where) : undefined;
    const [rows, [{ count }]] = await Promise.all([
      this.dbs.db
        .select({ m: stockMovement, productName: product.name, branchCode: branch.code })
        .from(stockMovement)
        .leftJoin(product, eq(product.id, stockMovement.productId))
        .leftJoin(branch, eq(branch.id, stockMovement.branchId))
        .where(cond)
        .orderBy(desc(stockMovement.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(stockMovement).where(cond),
    ]);
    return { rows: rows.map((r) => ({ ...r.m, productName: r.productName, branchCode: r.branchCode })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async createAdjustment(body: z.infer<typeof zAdjustment>, branchId: string, user: RequestUser) {
    return this.dbs.tx(async (tx) => {
      const code = await this.node.branchCode(branchId);
      const number = await this.seq.docNumber(tx, code, body.isCount ? 'CNT' : 'ADJ');
      const [adj] = await tx.insert(stockAdjustment).values({ number, branchId, reason: body.reason, note: body.note, isCount: body.isCount, userId: user.id }).returning();
      const ids = body.lines.map((l) => l.productId);
      const [levels, costs] = await Promise.all([this.stock.levels(tx, branchId, ids), this.stock.unitCosts(tx, branchId, ids)]);
      for (const l of body.lines) {
        const systemQty = levels.get(l.productId) ?? 0;
        let change: number;
        if (body.isCount) {
          if (l.countedQty === undefined) throw new BusinessError('Counted quantity is required on every line of a stock count');
          change = round3(l.countedQty - systemQty);
        } else {
          if (l.qtyChange === undefined || l.qtyChange === 0) throw new BusinessError('Quantity change is required');
          change = l.qtyChange;
        }
        const unitCost = costs.get(l.productId) ?? 0;
        await tx.insert(stockAdjustmentLine).values({ adjustmentId: adj.id, productId: l.productId, qtyChange: change, countedQty: l.countedQty ?? null, systemQty, unitCost });
        await this.stock.move(tx, { branchId, productId: l.productId, type: 'ADJUSTMENT', qty: change, unitCost, refType: 'adjustment', refId: adj.id, note: body.reason, userId: user.id });
      }
      await this.audit.log(tx, user, 'STOCK_ADJUSTED', 'stock_adjustment', adj.id, { number, reason: body.reason, lines: body.lines.length }, branchId);
      return adj;
    });
  }

  async adjustments(q: PageQuery, branchId: string | undefined) {
    const cond = branchId ? eq(stockAdjustment.branchId, branchId) : undefined;
    const rows = await this.dbs.db.select().from(stockAdjustment).where(cond).orderBy(desc(stockAdjustment.createdAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(stockAdjustment).where(cond);
    return { rows, total: count, page: q.page, pageSize: q.pageSize };
  }

  async adjustment(id: string) {
    const a = await this.dbs.db.query.stockAdjustment.findFirst({ where: eq(stockAdjustment.id, id) });
    if (!a) throw new NotFoundException();
    const lines = await this.dbs.db
      .select({ l: stockAdjustmentLine, name: product.name, sku: product.sku })
      .from(stockAdjustmentLine)
      .leftJoin(product, eq(product.id, stockAdjustmentLine.productId))
      .where(eq(stockAdjustmentLine.adjustmentId, id));
    return { ...a, lines: lines.map((r) => ({ ...r.l, name: r.name, sku: r.sku })) };
  }

  // ---------- Transfers ----------

  async createTransfer(body: z.infer<typeof zTransfer>, fromBranchId: string, user: RequestUser) {
    if (fromBranchId === body.toBranchId) throw new BusinessError('Choose a different destination branch');
    return this.dbs.tx(async (tx) => {
      const number = await this.seq.docNumber(tx, await this.node.branchCode(fromBranchId), 'TRF');
      const [t] = await tx.insert(stockTransfer).values({ number, fromBranchId, toBranchId: body.toBranchId, note: body.note, createdById: user.id }).returning();
      const costs = await this.stock.unitCosts(tx, fromBranchId, body.lines.map((l) => l.productId));
      await tx.insert(stockTransferLine).values(body.lines.map((l) => ({ transferId: t.id, productId: l.productId, qty: l.qty, unitCost: costs.get(l.productId) ?? 0 })));
      return t;
    });
  }

  private async loadTransfer(id: string) {
    const t = await this.dbs.db.query.stockTransfer.findFirst({ where: eq(stockTransfer.id, id) });
    if (!t) throw new NotFoundException('Transfer not found');
    return t;
  }

  private assertBranchAccess(user: RequestUser, branchId: string) {
    if (!seesAllBranches(user) && user.branchId !== branchId) throw new BusinessError('This transfer belongs to another branch', 403);
  }

  async sendTransfer(id: string, user: RequestUser) {
    const t = await this.loadTransfer(id);
    this.assertBranchAccess(user, t.fromBranchId);
    if (t.status !== 'DRAFT') throw new BusinessError('Only draft transfers can be sent');
    return this.dbs.tx(async (tx) => {
      const lines = await tx.select().from(stockTransferLine).where(eq(stockTransferLine.transferId, id));
      for (const l of lines) {
        await this.stock.move(tx, { branchId: t.fromBranchId, productId: l.productId, type: 'TRANSFER_OUT', qty: -Number(l.qty), unitCost: Number(l.unitCost), refType: 'transfer', refId: id, userId: user.id });
      }
      const [r] = await tx.update(stockTransfer).set({ status: 'SENT', sentAt: new Date() }).where(eq(stockTransfer.id, id)).returning();
      await this.audit.log(tx, user, 'TRANSFER_SENT', 'stock_transfer', id, { number: t.number }, t.fromBranchId);
      return r;
    });
  }

  async receiveTransfer(id: string, body: z.infer<typeof zReceive>, user: RequestUser) {
    const t = await this.loadTransfer(id);
    this.assertBranchAccess(user, t.toBranchId);
    if (t.status !== 'SENT') throw new BusinessError('Only sent transfers can be received');
    return this.dbs.tx(async (tx) => {
      const lines = await tx.select().from(stockTransferLine).where(eq(stockTransferLine.transferId, id));
      const given = new Map((body.lines ?? []).map((l) => [l.lineId, l.receivedQty]));
      for (const l of lines) {
        const qty = given.get(l.id) ?? Number(l.qty);
        await tx.update(stockTransferLine).set({ receivedQty: qty }).where(eq(stockTransferLine.id, l.id));
        await this.stock.move(tx, { branchId: t.toBranchId, productId: l.productId, type: 'TRANSFER_IN', qty, unitCost: Number(l.unitCost), refType: 'transfer', refId: id, userId: user.id });
      }
      const [r] = await tx.update(stockTransfer).set({ status: 'RECEIVED', receivedAt: new Date(), receivedById: user.id }).where(eq(stockTransfer.id, id)).returning();
      await this.audit.log(tx, user, 'TRANSFER_RECEIVED', 'stock_transfer', id, { number: t.number }, t.toBranchId);
      return r;
    });
  }

  async cancelTransfer(id: string, user: RequestUser) {
    const t = await this.loadTransfer(id);
    this.assertBranchAccess(user, t.fromBranchId);
    if (t.status !== 'DRAFT') throw new BusinessError('Only draft transfers can be cancelled');
    return (await this.dbs.db.update(stockTransfer).set({ status: 'CANCELLED' }).where(eq(stockTransfer.id, id)).returning())[0];
  }

  async transfers(q: PageQuery, branchId: string | undefined) {
    const cond = branchId ? or(eq(stockTransfer.fromBranchId, branchId), eq(stockTransfer.toBranchId, branchId)) : undefined;
    const rows = await this.dbs.db.select().from(stockTransfer).where(cond).orderBy(desc(stockTransfer.createdAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(stockTransfer).where(cond);
    return { rows, total: count, page: q.page, pageSize: q.pageSize };
  }

  async transfer(id: string) {
    const t = await this.loadTransfer(id);
    const lines = await this.dbs.db
      .select({ l: stockTransferLine, name: product.name, sku: product.sku })
      .from(stockTransferLine)
      .leftJoin(product, eq(product.id, stockTransferLine.productId))
      .where(eq(stockTransferLine.transferId, id));
    return { ...t, lines: lines.map((r) => ({ ...r.l, name: r.name, sku: r.sku })) };
  }

  async productLevels(productIds: string[], branchId: string) {
    if (!productIds.length) return [];
    return this.dbs.db.select().from(stockLevel).where(and(eq(stockLevel.branchId, branchId), inArray(stockLevel.productId, productIds)));
  }
}

@Controller('inventory')
export class InventoryController {
  constructor(private svc: InventoryService) {}

  @Get('stock')
  @Perm('inventory:view', 'reports:stock')
  stock(@Query(new ZodPipe(zStockQuery)) q: z.infer<typeof zStockQuery>, @CurrentUser() u: RequestUser) {
    return this.svc.stockList(q, scopeBranch(u, q.branchId));
  }

  @Get('movements')
  @Perm('inventory:view', 'reports:stock')
  movements(@Query(new ZodPipe(zMoveQuery)) q: z.infer<typeof zMoveQuery>, @CurrentUser() u: RequestUser) {
    return this.svc.movements(q, scopeBranch(u, q.branchId));
  }

  @Get('adjustments')
  @Perm('inventory:view')
  adjustments(@Query(new ZodPipe(zPage)) q: PageQuery, @CurrentUser() u: RequestUser) {
    return this.svc.adjustments(q, scopeBranch(u, q.branchId));
  }

  @Get('adjustments/:id')
  @Perm('inventory:view')
  adjustment(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.adjustment(id);
  }

  @Post('adjustments')
  @Perm('inventory:adjust', 'inventory:count')
  createAdjustment(@Body(new ZodPipe(zAdjustment)) b: z.infer<typeof zAdjustment>, @CurrentUser() u: RequestUser) {
    return this.svc.createAdjustment(b, requireBranch(u, b.branchId), u);
  }

  @Get('transfers')
  @Perm('inventory:view')
  transfers(@Query(new ZodPipe(zPage)) q: PageQuery, @CurrentUser() u: RequestUser) {
    return this.svc.transfers(q, scopeBranch(u, q.branchId));
  }

  @Get('transfers/:id')
  @Perm('inventory:view')
  transfer(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.transfer(id);
  }

  @Post('transfers')
  @Perm('inventory:transfer')
  createTransfer(@Body(new ZodPipe(zTransfer)) b: z.infer<typeof zTransfer>, @CurrentUser() u: RequestUser) {
    return this.svc.createTransfer(b, requireBranch(u, b.fromBranchId), u);
  }

  @Post('transfers/:id/send')
  @Perm('inventory:transfer')
  send(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.sendTransfer(id, u);
  }

  @Post('transfers/:id/receive')
  @Perm('inventory:transfer')
  receive(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zReceive)) b: z.infer<typeof zReceive>, @CurrentUser() u: RequestUser) {
    return this.svc.receiveTransfer(id, b, u);
  }

  @Post('transfers/:id/cancel')
  @Perm('inventory:transfer')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.cancelTransfer(id, u);
  }
}

@Module({ controllers: [InventoryController], providers: [InventoryService, StockService], exports: [StockService, InventoryService] })
export class InventoryModule {}
