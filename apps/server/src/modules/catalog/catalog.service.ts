import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, ilike, inArray, isNull, lte, or, sql, SQL, desc } from 'drizzle-orm';
import { z } from 'zod';
import { makeInternalEan13, parseScaleBarcode } from '@pos/shared';
import { DbService, DbOrTx, schema } from '../../db/client';
import { AuditService, NodeService, SequenceService, SettingsService } from '../../common/services';
import { RequestUser } from '../../common/auth';
import { BusinessError } from '../../common/errors';
import { PageQuery } from '../../common/zod';
import { StockService } from '../inventory/stock.service';

const { product, productBarcode, category, taxRate, branchPrice, promotion, stockLevel } = schema;

export const zBarcode = z.object({
  barcode: z.string().trim().min(1).max(64),
  packQty: z.coerce.number().positive().default(1),
  packPrice: z.coerce.number().min(0).nullable().optional(),
});

export const zProduct = z.object({
  sku: z.string().trim().max(64).optional().nullable(),
  name: z.string().trim().min(1).max(200),
  nameLocal: z.string().trim().max(200).optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  unit: z.string().trim().max(16).default('pcs'),
  isWeighed: z.boolean().default(false),
  pluCode: z.string().trim().max(16).optional().nullable(),
  costPrice: z.coerce.number().min(0).default(0),
  sellPrice: z.coerce.number().min(0),
  mrp: z.coerce.number().min(0).optional().nullable(),
  taxRateId: z.string().uuid().optional().nullable(),
  trackStock: z.boolean().default(true),
  reorderLevel: z.coerce.number().min(0).default(0),
  reorderQty: z.coerce.number().min(0).default(0),
  openPrice: z.boolean().default(false),
  allowDiscount: z.boolean().default(true),
  showOnPos: z.boolean().default(false),
  supplierId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
  barcodes: z.array(zBarcode).default([]),
  /** Make an in-store EAN-13 when no barcode is given. */
  generateBarcode: z.boolean().optional(),
  openingStock: z.object({ branchId: z.string().uuid(), qty: z.coerce.number(), unitCost: z.coerce.number().min(0).optional() }).optional(),
});
export type ProductInput = z.infer<typeof zProduct>;

export const zImportRow = z.object({
  sku: z.string().trim().optional().nullable(),
  barcode: z.string().trim().optional().nullable(),
  name: z.string().trim().min(1),
  category: z.string().trim().optional().nullable(),
  brand: z.string().trim().optional().nullable(),
  unit: z.string().trim().optional().nullable(),
  isWeighed: z.coerce.boolean().optional(),
  pluCode: z.string().trim().optional().nullable(),
  costPrice: z.coerce.number().min(0).default(0),
  sellPrice: z.coerce.number().min(0),
  mrp: z.coerce.number().min(0).optional().nullable(),
  taxRate: z.coerce.number().min(0).optional().nullable(),
  reorderLevel: z.coerce.number().min(0).optional().nullable(),
  openingQty: z.coerce.number().optional().nullable(),
});

export const zPromotion = z.object({
  name: z.string().trim().min(1).max(120),
  type: z.enum(['PERCENT', 'AMOUNT', 'FIXED_PRICE', 'BUY_X_GET_Y', 'MULTI_BUY']),
  value: z.coerce.number().min(0),
  buyQty: z.coerce.number().int().positive().optional().nullable(),
  getQty: z.coerce.number().int().positive().optional().nullable(),
  minQty: z.coerce.number().positive().optional().nullable(),
  appliesToAll: z.boolean().default(false),
  productIds: z.array(z.string().uuid()).default([]),
  categoryIds: z.array(z.string().uuid()).default([]),
  branchIds: z.array(z.string().uuid()).default([]),
  startAt: z.coerce.date().optional().nullable(),
  endAt: z.coerce.date().optional().nullable(),
  isActive: z.boolean().default(true),
});

@Injectable()
export class CatalogService {
  constructor(
    private dbs: DbService,
    private seq: SequenceService,
    private settings: SettingsService,
    private node: NodeService,
    private stock: StockService,
    private audit: AuditService,
  ) {}

  // ---------- Products ----------

  async list(q: PageQuery & { categoryId?: string; active?: boolean; lowStock?: boolean }, branchId?: string) {
    const db = this.dbs.db;
    const where: SQL[] = [];
    if (q.search) {
      const s = `%${q.search}%`;
      where.push(
        or(
          ilike(product.name, s),
          ilike(product.sku, s),
          eq(product.pluCode, q.search),
          sql`${product.id} IN (SELECT product_id FROM product_barcode WHERE barcode = ${q.search} AND deleted_at IS NULL)`,
        )!,
      );
    }
    if (q.categoryId) where.push(eq(product.categoryId, q.categoryId));
    if (q.active !== undefined) where.push(eq(product.isActive, q.active));
    const stockJoin = branchId
      ? sql`(SELECT qty FROM stock_level sl WHERE sl.product_id = ${product.id} AND sl.branch_id = ${branchId})`
      : sql`(SELECT SUM(qty) FROM stock_level sl WHERE sl.product_id = ${product.id})`;
    if (q.lowStock) where.push(sql`${product.trackStock} AND COALESCE(${stockJoin}, 0) <= ${product.reorderLevel}`);
    const cond = where.length ? and(...where) : undefined;
    const [rows, [{ count }]] = await Promise.all([
      db
        .select({
          p: product,
          stock: sql<number>`COALESCE(${stockJoin}, 0)::float`,
          categoryName: category.name,
          barcodes: sql<string[]>`COALESCE((SELECT array_agg(barcode) FROM product_barcode b WHERE b.product_id = ${product.id} AND b.deleted_at IS NULL), '{}')`,
        })
        .from(product)
        .leftJoin(category, eq(category.id, product.categoryId))
        .where(cond)
        .orderBy(asc(product.name))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db.select({ count: sql<number>`count(*)::int` }).from(product).where(cond),
    ]);
    return {
      rows: rows.map((r) => ({ ...r.p, stock: r.stock, categoryName: r.categoryName, barcodes: r.barcodes })),
      total: count,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async get(id: string) {
    const p = await this.dbs.db.query.product.findFirst({ where: eq(product.id, id) });
    if (!p) throw new NotFoundException('Product not found');
    const [barcodes, prices, levels] = await Promise.all([
      this.dbs.db.select().from(productBarcode).where(and(eq(productBarcode.productId, id), isNull(productBarcode.deletedAt))),
      this.dbs.db.select().from(branchPrice).where(eq(branchPrice.productId, id)),
      this.dbs.db.select().from(stockLevel).where(eq(stockLevel.productId, id)),
    ]);
    return { ...p, barcodes, branchPrices: prices, stockLevels: levels };
  }

  private async nextSku(tx: DbOrTx) {
    const n = await this.seq.next(tx, 'product:sku');
    return `P${String(n).padStart(6, '0')}`;
  }

  private async internalBarcode(tx: DbOrTx) {
    const s = await this.settings.get();
    for (let i = 0; i < 20; i++) {
      const code = makeInternalEan13(s.labels.internalBarcodePrefix, await this.seq.next(tx, 'product:barcode'));
      const exists = await tx.query.productBarcode.findFirst({ where: eq(productBarcode.barcode, code) });
      if (!exists) return code;
    }
    throw new BusinessError('Could not make a unique barcode');
  }

  private async saveBarcodes(tx: DbOrTx, productId: string, barcodes: ProductInput['barcodes']) {
    const existing = await tx.select().from(productBarcode).where(eq(productBarcode.productId, productId));
    const wanted = new Map(barcodes.map((b) => [b.barcode, b]));
    for (const e of existing) {
      const w = wanted.get(e.barcode);
      if (!w && !e.deletedAt) await tx.update(productBarcode).set({ deletedAt: new Date() }).where(eq(productBarcode.id, e.id));
      if (w) {
        await tx.update(productBarcode).set({ packQty: w.packQty, packPrice: w.packPrice ?? null, deletedAt: null }).where(eq(productBarcode.id, e.id));
        wanted.delete(e.barcode);
      }
    }
    for (const b of wanted.values()) {
      const taken = await tx.query.productBarcode.findFirst({ where: eq(productBarcode.barcode, b.barcode) });
      if (taken && !taken.deletedAt) throw new BusinessError(`Barcode ${b.barcode} already belongs to another product`, 409);
      if (taken) {
        await tx.update(productBarcode).set({ productId, packQty: b.packQty, packPrice: b.packPrice ?? null, deletedAt: null }).where(eq(productBarcode.id, taken.id));
      } else {
        await tx.insert(productBarcode).values({ productId, barcode: b.barcode, packQty: b.packQty, packPrice: b.packPrice ?? null });
      }
    }
  }

  async create(input: ProductInput, user: RequestUser) {
    await this.node.assertMasterWritable();
    if (input.isWeighed && !input.pluCode) throw new BusinessError('Weighed items need a scale PLU code');
    return this.dbs.tx(async (tx) => {
      const { barcodes, generateBarcode, openingStock, ...data } = input;
      const sku = data.sku || (await this.nextSku(tx));
      if (!barcodes.length && generateBarcode) barcodes.push({ barcode: await this.internalBarcode(tx), packQty: 1 });
      const [p] = await tx.insert(product).values({ ...data, sku, pluCode: data.pluCode || null }).returning();
      await this.saveBarcodes(tx, p.id, barcodes);
      if (openingStock && openingStock.qty) {
        await this.stock.move(tx, {
          branchId: openingStock.branchId,
          productId: p.id,
          type: 'OPENING',
          qty: openingStock.qty,
          unitCost: openingStock.unitCost ?? data.costPrice,
          refType: 'product',
          refId: p.id,
          userId: user.id,
        });
      }
      await this.audit.log(tx, user, 'PRODUCT_CREATED', 'product', p.id, { name: p.name, sellPrice: p.sellPrice });
      return p;
    });
  }

  async update(id: string, input: Partial<ProductInput>, user: RequestUser) {
    await this.node.assertMasterWritable();
    return this.dbs.tx(async (tx) => {
      const before = await tx.query.product.findFirst({ where: eq(product.id, id) });
      if (!before) throw new NotFoundException('Product not found');
      const { barcodes, generateBarcode, openingStock: _o, ...data } = input;
      const [p] = await tx.update(product).set({ ...data, sku: data.sku || undefined, pluCode: data.pluCode === undefined ? undefined : data.pluCode || null }).where(eq(product.id, id)).returning();
      if (barcodes) {
        if (!barcodes.length && generateBarcode) barcodes.push({ barcode: await this.internalBarcode(tx), packQty: 1 });
        await this.saveBarcodes(tx, id, barcodes);
      }
      if (data.sellPrice !== undefined && Number(before.sellPrice) !== data.sellPrice) {
        await this.audit.log(tx, user, 'PRICE_CHANGED', 'product', id, { from: before.sellPrice, to: data.sellPrice });
      }
      return p;
    });
  }

  async setBranchPrice(productId: string, branchId: string, price: number | null, user: RequestUser) {
    await this.node.assertMasterWritable();
    if (price === null) {
      await this.dbs.db.delete(branchPrice).where(and(eq(branchPrice.productId, productId), eq(branchPrice.branchId, branchId)));
    } else {
      await this.dbs.db
        .insert(branchPrice)
        .values({ productId, branchId, sellPrice: price })
        .onConflictDoUpdate({ target: [branchPrice.productId, branchPrice.branchId], set: { sellPrice: price, updatedAt: new Date() } });
    }
    await this.audit.log(null, user, 'BRANCH_PRICE_SET', 'product', productId, { branchId, price }, branchId);
    return { ok: true };
  }

  /** Bulk create or update products from a spreadsheet (matched by SKU, then barcode). */
  async import(rows: z.infer<typeof zImportRow>[], branchId: string | undefined, user: RequestUser) {
    await this.node.assertMasterWritable();
    const result = { created: 0, updated: 0, errors: [] as { row: number; message: string }[] };
    const cats = new Map((await this.dbs.db.select().from(category)).map((c) => [c.name.toLowerCase(), c.id]));
    const taxes = await this.dbs.db.select().from(taxRate);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        await this.dbs.tx(async (tx) => {
          let categoryId: string | null = null;
          if (r.category) {
            categoryId = cats.get(r.category.toLowerCase()) ?? null;
            if (!categoryId) {
              const [c] = await tx.insert(category).values({ name: r.category }).returning();
              cats.set(r.category.toLowerCase(), c.id);
              categoryId = c.id;
            }
          }
          const taxRateId =
            r.taxRate === undefined || r.taxRate === null ? undefined : taxes.find((t) => Number(t.rate) === r.taxRate)?.id ?? null;
          let existing = r.sku ? await tx.query.product.findFirst({ where: eq(product.sku, r.sku) }) : undefined;
          if (!existing && r.barcode) {
            const b = await tx.query.productBarcode.findFirst({ where: and(eq(productBarcode.barcode, r.barcode), isNull(productBarcode.deletedAt)) });
            if (b) existing = await tx.query.product.findFirst({ where: eq(product.id, b.productId) });
          }
          const data = {
            name: r.name,
            categoryId,
            brand: r.brand ?? null,
            unit: r.unit || (r.isWeighed ? 'kg' : 'pcs'),
            isWeighed: !!r.isWeighed,
            pluCode: r.pluCode || null,
            costPrice: r.costPrice,
            sellPrice: r.sellPrice,
            mrp: r.mrp ?? null,
            reorderLevel: r.reorderLevel ?? 0,
            ...(taxRateId !== undefined ? { taxRateId } : {}),
          };
          let id: string;
          if (existing) {
            await tx.update(product).set(data).where(eq(product.id, existing.id));
            id = existing.id;
            result.updated++;
          } else {
            const [p] = await tx.insert(product).values({ ...data, sku: r.sku || (await this.nextSku(tx)) }).returning();
            id = p.id;
            result.created++;
          }
          if (r.barcode) {
            const b = await tx.query.productBarcode.findFirst({ where: eq(productBarcode.barcode, r.barcode) });
            if (!b) await tx.insert(productBarcode).values({ productId: id, barcode: r.barcode });
            else if (b.productId !== id && !b.deletedAt) throw new Error(`Barcode ${r.barcode} belongs to another product`);
          }
          if (branchId && r.openingQty) {
            await this.stock.move(tx, { branchId, productId: id, type: 'OPENING', qty: r.openingQty, unitCost: r.costPrice, refType: 'import', userId: user.id });
          }
        });
      } catch (e) {
        result.errors.push({ row: i + 1, message: (e as Error).message });
      }
    }
    await this.audit.log(null, user, 'PRODUCTS_IMPORTED', 'product', undefined, { created: result.created, updated: result.updated, errors: result.errors.length });
    return result;
  }

  // ---------- Till lookups ----------

  private async priceFor(productIds: string[], branchId: string) {
    if (!productIds.length) return new Map<string, number>();
    const rows = await this.dbs.db
      .select()
      .from(branchPrice)
      .where(and(eq(branchPrice.branchId, branchId), inArray(branchPrice.productId, productIds)));
    return new Map(rows.map((r) => [r.productId, Number(r.sellPrice)]));
  }

  /** Finds a product by a scanned code: barcode, scale barcode, PLU or SKU. */
  async lookup(code: string, branchId: string) {
    const s = await this.settings.get();
    const scale = parseScaleBarcode(code, s.scale);
    let p: typeof product.$inferSelect | undefined;
    let packQty = 1;
    let packPrice: number | null = null;
    if (scale) {
      p = await this.dbs.db.query.product.findFirst({ where: and(eq(product.pluCode, scale.itemCode), eq(product.isActive, true)) });
    }
    if (!p) {
      const b = await this.dbs.db.query.productBarcode.findFirst({ where: and(eq(productBarcode.barcode, code), isNull(productBarcode.deletedAt)) });
      if (b) {
        p = await this.dbs.db.query.product.findFirst({ where: eq(product.id, b.productId) });
        packQty = Number(b.packQty);
        packPrice = b.packPrice === null ? null : Number(b.packPrice);
      }
    }
    if (!p) p = await this.dbs.db.query.product.findFirst({ where: or(eq(product.sku, code), eq(product.pluCode, code)) });
    if (!p || !p.isActive) throw new NotFoundException(`No product for code ${code}`);
    const prices = await this.priceFor([p.id], branchId);
    const tax = p.taxRateId ? await this.dbs.db.query.taxRate.findFirst({ where: eq(taxRate.id, p.taxRateId) }) : null;
    return {
      product: { ...p, sellPrice: prices.get(p.id) ?? Number(p.sellPrice), taxRate: tax ? Number(tax.rate) : 0 },
      packQty,
      packPrice,
      scale,
    };
  }

  /** Version stamp of everything in the till catalogue; tills reload when it changes. */
  async posVersion() {
    // Max row_version catches edits; the branch price count catches deletes.
    // Max updated_at catches rows written by sync (they carry row_version 0).
    const r = await this.dbs.db.execute<{ v: string }>(sql`
      SELECT GREATEST(
        (SELECT COALESCE(MAX(row_version),0) FROM product),
        (SELECT COALESCE(MAX(row_version),0) FROM product_barcode),
        (SELECT COALESCE(MAX(row_version),0) FROM branch_price),
        (SELECT COALESCE(MAX(row_version),0) FROM category),
        (SELECT COALESCE(MAX(row_version),0) FROM promotion),
        (SELECT COALESCE(MAX(row_version),0) FROM tax_rate)
      )::text || ':' || (SELECT count(*) FROM branch_price)::text || ':' ||
      COALESCE(EXTRACT(EPOCH FROM GREATEST(
        (SELECT MAX(updated_at) FROM product), (SELECT MAX(updated_at) FROM product_barcode),
        (SELECT MAX(updated_at) FROM branch_price), (SELECT MAX(updated_at) FROM promotion),
        (SELECT MAX(updated_at) FROM category)))::bigint, 0)::text AS v`);
    return { version: r.rows[0].v };
  }

  /**
   * Everything a till needs to sell offline: products with barcodes and
   * branch prices, categories, tax rates and live promotions.
   */
  async posSnapshot(branchId: string) {
    const db = this.dbs.db;
    const now = new Date();
    const [products, barcodes, prices, cats, taxes, promos, version] = await Promise.all([
      db.select().from(product).where(eq(product.isActive, true)),
      db.select().from(productBarcode).where(isNull(productBarcode.deletedAt)),
      db.select().from(branchPrice).where(eq(branchPrice.branchId, branchId)),
      db.select().from(category).where(eq(category.isActive, true)).orderBy(asc(category.sortOrder), asc(category.name)),
      db.select().from(taxRate),
      db
        .select()
        .from(promotion)
        .where(
          and(
            eq(promotion.isActive, true),
            or(isNull(promotion.endAt), gte(promotion.endAt, now)),
            or(sql`cardinality(${promotion.branchIds}) = 0`, sql`${branchId} = ANY(${promotion.branchIds})`),
          ),
        ),
      this.posVersion(),
    ]);
    const priceMap = new Map(prices.map((p) => [p.productId, Number(p.sellPrice)]));
    const taxMap = new Map(taxes.map((t) => [t.id, Number(t.rate)]));
    const defaultTax = taxes.find((t) => t.isDefault);
    const bcByProduct = new Map<string, { barcode: string; packQty: number; packPrice: number | null }[]>();
    for (const b of barcodes) {
      const list = bcByProduct.get(b.productId) ?? [];
      list.push({ barcode: b.barcode, packQty: Number(b.packQty), packPrice: b.packPrice === null ? null : Number(b.packPrice) });
      bcByProduct.set(b.productId, list);
    }
    return {
      version: version.version,
      generatedAt: now.toISOString(),
      products: products.map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        nameLocal: p.nameLocal,
        categoryId: p.categoryId,
        unit: p.unit,
        isWeighed: p.isWeighed,
        pluCode: p.pluCode,
        sellPrice: priceMap.get(p.id) ?? Number(p.sellPrice),
        mrp: p.mrp === null ? null : Number(p.mrp),
        taxRate: p.taxRateId ? taxMap.get(p.taxRateId) ?? 0 : defaultTax ? Number(defaultTax.rate) : 0,
        openPrice: p.openPrice,
        allowDiscount: p.allowDiscount,
        showOnPos: p.showOnPos,
        barcodes: bcByProduct.get(p.id) ?? [],
      })),
      categories: cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, showOnPos: c.showOnPos, color: c.color })),
      promotions: promos.map((p) => ({
        ...p,
        value: Number(p.value),
        minQty: p.minQty === null ? null : Number(p.minQty),
      })),
    };
  }

  // ---------- Categories, tax, promotions ----------

  categories() {
    return this.dbs.db.select().from(category).orderBy(asc(category.sortOrder), asc(category.name));
  }

  async saveCategory(id: string | null, data: { name: string; parentId?: string | null; sortOrder?: number; showOnPos?: boolean; color?: string | null; isActive?: boolean }) {
    await this.node.assertMasterWritable();
    if (id) return (await this.dbs.db.update(category).set(data).where(eq(category.id, id)).returning())[0];
    return (await this.dbs.db.insert(category).values(data).returning())[0];
  }

  taxRates() {
    return this.dbs.db.select().from(taxRate).orderBy(asc(taxRate.rate));
  }

  async saveTaxRate(id: string | null, data: { name: string; rate: number; isDefault?: boolean; isActive?: boolean }) {
    await this.node.assertMasterWritable();
    return this.dbs.tx(async (tx) => {
      if (data.isDefault) await tx.update(taxRate).set({ isDefault: false }).where(eq(taxRate.isDefault, true));
      if (id) return (await tx.update(taxRate).set(data).where(eq(taxRate.id, id)).returning())[0];
      return (await tx.insert(taxRate).values(data).returning())[0];
    });
  }

  async promotions(activeOnly = false) {
    const now = new Date();
    return this.dbs.db
      .select()
      .from(promotion)
      .where(activeOnly ? and(eq(promotion.isActive, true), or(isNull(promotion.startAt), lte(promotion.startAt, now)), or(isNull(promotion.endAt), gte(promotion.endAt, now))) : undefined)
      .orderBy(desc(promotion.createdAt));
  }

  async savePromotion(id: string | null, data: z.infer<typeof zPromotion>, user: RequestUser) {
    await this.node.assertMasterWritable();
    if ((data.type === 'BUY_X_GET_Y' && (!data.buyQty || !data.getQty)) || (data.type === 'MULTI_BUY' && !data.buyQty)) {
      throw new BusinessError('Set the buy quantity (and free quantity) for this promotion type');
    }
    if (data.type === 'PERCENT' && data.value > 100) throw new BusinessError('Percent cannot be over 100');
    if (!data.appliesToAll && !data.productIds.length && !data.categoryIds.length) {
      throw new BusinessError('Choose products or categories, or apply to all items');
    }
    const row = id
      ? (await this.dbs.db.update(promotion).set(data).where(eq(promotion.id, id)).returning())[0]
      : (await this.dbs.db.insert(promotion).values(data).returning())[0];
    await this.audit.log(null, user, id ? 'PROMOTION_UPDATED' : 'PROMOTION_CREATED', 'promotion', row.id, data);
    return row;
  }
}
