import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, SQL } from 'drizzle-orm';
import {
  checkSaleLine,
  computeCart,
  CreateReturnInput,
  CreateSaleInput,
  mergeReturnLines,
  pointsForAmount,
  PromotionDef,
  ReceiptData,
  round2,
  round3,
  tierFor,
} from '@pos/shared';
import { DbService, schema, Tx } from '../../db/client';
import { RequestUser } from '../../common/auth';
import { ApprovalService, AuditService, NodeService, SequenceService, SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { StockService } from '../inventory/stock.service';
import { CustomersService } from '../customers/customers.module';

const { productBarcode, branchPrice, taxRate, sale, saleLine, salePayment, saleReturn, saleReturnLine, product, promotion, customer, loyaltyTransaction, customerAccountEntry, shift, terminal, branch, user: userT } = schema;

export interface SaleListQuery {
  page: number;
  pageSize: number;
  search?: string;
  from?: Date;
  to?: Date;
  cashierId?: string;
  shiftId?: string;
  customerId?: string;
  status?: 'COMPLETED' | 'VOIDED';
}

@Injectable()
export class SalesService {
  private log = new Logger('Sales');

  constructor(
    private dbs: DbService,
    private stock: StockService,
    private settings: SettingsService,
    private seq: SequenceService,
    private approvals: ApprovalService,
    private audit: AuditService,
    private customers: CustomersService,
    private node: NodeService,
  ) {}

  private tillContext(user: RequestUser) {
    if (!user.terminalId || !user.terminalBranchId) throw new BusinessError('Sales can only be made on a paired till', 403);
    return { terminalId: user.terminalId, branchId: user.terminalBranchId };
  }

  // ---------- Create sale ----------

  async create(input: CreateSaleInput, user: RequestUser) {
    const { terminalId, branchId } = this.tillContext(user);

    // Idempotent: a till retrying after a timeout gets the same sale back.
    const existing = await this.dbs.db.query.sale.findFirst({ where: eq(sale.id, input.id) });
    if (existing) return this.get(existing.id);

    const s = await this.settings.get();
    const tokens = input.overrideTokens ?? {};
    const approvers = new Set<string>();

    const result = await this.dbs.tx(async (tx) => {
      // Checks an offline sale was let through despite failing.
      const skipped: string[] = [];
      // Shift
      if (s.shifts.requireOpenShift && !input.shiftId) throw new BusinessError('Open a shift before selling');
      if (input.shiftId) {
        const sh = await tx.query.shift.findFirst({ where: eq(shift.id, input.shiftId) });
        if (!sh || sh.terminalId !== terminalId) throw new BusinessError('Shift does not belong to this till');
        if (sh.status !== 'OPEN') {
          if (!input.offline) throw new BusinessError('This shift is closed. Open a new shift.');
          skipped.push('shift already closed');
        }
      }

      // Products
      const productIds = [...new Set(input.lines.map((l) => l.productId))];
      const products = new Map((await tx.select().from(product).where(inArray(product.id, productIds))).map((p) => [p.id, p]));
      for (const id of productIds) if (!products.has(id)) throw new BusinessError('A product in the basket no longer exists');

      // The till's prices and tax rates are checked against the price list.
      const checks = await this.checkPrices(tx, branchId, input.lines, products);
      const wrong = input.lines.filter((_, i) => checks[i].stalePrice || checks[i].wrongTax);
      if (wrong.length) {
        const names = [...new Set(wrong.map((l) => products.get(l.productId)!.name))].join(', ');
        if (!input.offline) throw new BusinessError(`Price or tax has changed for ${names}. Remove the item and add it again.`, 409);
        // Already sold while offline: keep the sale and record it for a manager.
        this.log.warn(`Offline sale ${input.id} price or tax mismatch: ${names}`);
        await this.audit.log(tx, user, 'SALE_PRICE_MISMATCH', 'sale', input.id, { lines: wrong.map((l) => ({ productId: l.productId, unitPrice: l.unitPrice, taxRate: l.taxRate })) }, branchId);
      }

      // Approvals for price changes and discounts
      if (checks.some((c) => c.needsApproval)) approvers.add(await this.approvals.require(user, 'sales:price_override', tokens['sales:price_override'], 'price change'));
      const hasManualDiscount = !!input.cartDiscount?.value || input.lines.some((l) => !!l.manualDiscount?.value);
      for (const l of input.lines) {
        if (l.manualDiscount?.value && !products.get(l.productId)!.allowDiscount) {
          throw new BusinessError(`${products.get(l.productId)!.name} cannot be discounted`);
        }
      }

      // Promotions exactly as the till applied them
      const promoIds = [...new Set(input.lines.map((l) => l.promotionId).filter((x): x is string => !!x))];
      const promos: PromotionDef[] = promoIds.length
        ? (await tx.select().from(promotion).where(inArray(promotion.id, promoIds)))
            // A switched-off or other branch's promotion only counts if it was already applied offline.
            .filter((p) => input.offline || (p.isActive && (!p.branchIds.length || p.branchIds.includes(branchId))))
            .map((p) => ({
            id: p.id,
            name: p.name,
            type: p.type,
            value: Number(p.value),
            buyQty: p.buyQty,
            getQty: p.getQty,
            minQty: p.minQty === null ? null : Number(p.minQty),
            appliesToAll: p.appliesToAll,
            productIds: p.productIds,
            categoryIds: p.categoryIds,
          }))
        : [];

      const cart = computeCart({
        lines: input.lines.map((l, i) => ({
          key: String(i),
          productId: l.productId,
          name: l.name,
          qty: l.qty,
          unitPrice: l.unitPrice,
          originalPrice: l.originalPrice,
          taxRate: l.taxRate,
          categoryId: products.get(l.productId)!.categoryId,
          isWeighed: l.isWeighed,
          manualDiscount: l.manualDiscount,
          noPromotion: !l.promotionId,
        })),
        promotions: promos,
        cartDiscount: input.cartDiscount,
        taxInclusive: s.tax.pricesIncludeTax,
        cashRounding: s.sales.cashRounding,
      });
      if (cart.lines.some((l) => l.qty <= 0)) throw new BusinessError('Quantities must be above zero. Use a return for refunds.');

      if (hasManualDiscount) {
        const pct = cart.subtotal > 0 ? (cart.manualDiscount / cart.subtotal) * 100 : 0;
        const overLimit = pct > s.sales.maxCashierDiscountPercent + 0.001;
        approvers.add(await this.approvals.require(user, 'sales:discount', tokens['sales:discount'], `discount of ${pct.toFixed(1)}%`, overLimit));
      }

      // Payments
      const pay = input.payments.filter((p) => p.amount > 0);
      if (!pay.length) throw new BusinessError('Add a payment');
      const hasCash = pay.some((p) => p.method === 'CASH');
      const payable = hasCash ? cart.cashTotal : cart.total;
      const paid = round2(pay.reduce((a, p) => a + p.amount, 0));
      const cashPaid = round2(pay.filter((p) => p.method === 'CASH').reduce((a, p) => a + p.amount, 0));
      if (paid + 0.005 < payable) throw new BusinessError(`Payment is short by ${round2(payable - paid).toFixed(2)}`);
      const change = round2(paid - payable);
      if (change > cashPaid + 0.005) throw new BusinessError('Change can only be given from cash. Reduce the card or other payment.');

      if (input.clientTotal !== undefined && Math.abs(input.clientTotal - cart.total) > 0.01) {
        if (!input.offline) throw new BusinessError(`Totals do not match (till ${input.clientTotal}, server ${cart.total}). Refresh prices and try again.`, 409);
        this.log.warn(`Offline sale ${input.id} total mismatch: till ${input.clientTotal} server ${cart.total}`);
        await this.audit.log(tx, user, 'SALE_TOTAL_MISMATCH', 'sale', input.id, { client: input.clientTotal, server: cart.total }, branchId);
      }

      // Customer: credit and loyalty
      let cust: typeof customer.$inferSelect | undefined;
      if (input.customerId) {
        cust = await tx.query.customer.findFirst({ where: eq(customer.id, input.customerId) });
        if (!cust) throw new BusinessError('Customer not found');
      }
      const creditAmt = round2(pay.filter((p) => p.method === 'CREDIT').reduce((a, p) => a + p.amount, 0));
      if (creditAmt > 0) {
        if (!cust) throw new BusinessError('Select a customer for a credit sale');
        approvers.add(await this.approvals.require(user, 'customers:credit', tokens['customers:credit'], 'credit sale', true));
        const limit = Number(cust.creditLimit);
        if (limit <= 0) throw new BusinessError(`${cust.name} has no credit limit set`);
        if (Number(cust.balance) + creditAmt > limit + 0.005) {
          if (!input.offline) throw new BusinessError(`Credit limit exceeded. Balance ${Number(cust.balance).toFixed(2)}, limit ${limit.toFixed(2)}`);
          skipped.push('credit limit exceeded');
        }
      }
      const loyaltyAmt = round2(pay.filter((p) => p.method === 'LOYALTY').reduce((a, p) => a + p.amount, 0));
      let pointsRedeemed = 0;
      if (loyaltyAmt > 0) {
        if (!cust) throw new BusinessError('Select a customer to pay with points');
        if (!s.loyalty.enabled) throw new BusinessError('Loyalty is turned off');
        pointsRedeemed = Math.ceil(loyaltyAmt / s.loyalty.pointValue - 1e-9);
        if (pointsRedeemed < s.loyalty.minRedeemPoints) throw new BusinessError(`Minimum ${s.loyalty.minRedeemPoints} points to redeem`);
        if (pointsRedeemed > cust.points) {
          if (!input.offline) throw new BusinessError(`${cust.name} has only ${cust.points} points`);
          skipped.push('not enough loyalty points');
        }
      }
      for (const p of pay) if (p.method === 'VOUCHER' && !p.reference) throw new BusinessError('Enter the voucher number');
      let pointsEarned = 0;
      if (cust && s.loyalty.enabled) {
        const tier = tierFor(Number(cust.lifetimeSpend), s.loyalty.tiers);
        pointsEarned = pointsForAmount(payable - loyaltyAmt - creditAmt, s.loyalty.amountPerPoint, tier?.multiplier ?? 1);
      }

      // Stock check
      if (!s.sales.allowNegativeStock) {
        const need = new Map<string, number>();
        for (const l of cart.lines) if (products.get(l.productId)!.trackStock) need.set(l.productId, round3((need.get(l.productId) ?? 0) + l.qty));
        const levels = await this.stock.levels(tx, branchId, [...need.keys()]);
        for (const [pid, q] of need) {
          if ((levels.get(pid) ?? 0) >= q) continue;
          if (!input.offline) throw new BusinessError(`Not enough stock for ${products.get(pid)!.name}`);
          skipped.push(`not enough stock for ${products.get(pid)!.name}`);
        }
      }
      if (skipped.length) await this.audit.log(tx, user, 'OFFLINE_SALE_REVIEW', 'sale', input.id, { skipped }, branchId);

      // Number
      const term = await tx.query.terminal.findFirst({ where: eq(terminal.id, terminalId) });
      const br = await tx.query.branch.findFirst({ where: eq(branch.id, branchId) });
      let number = input.number?.trim() || `${br!.code}-${term!.code}-${String(await this.seq.next(tx, `sale:${terminalId}`)).padStart(6, '0')}`;
      if (await tx.query.sale.findFirst({ where: eq(sale.number, number), columns: { id: true } })) number = `${number}-${input.id.slice(0, 4)}`;

      const costs = await this.stock.unitCosts(tx, branchId, productIds);
      const costTotal = round2(cart.lines.reduce((a, l) => a + l.qty * (costs.get(l.productId) ?? 0), 0));
      const createdAt = input.createdAt ? new Date(input.createdAt) : new Date();
      const approvedBy = [...approvers].find((a) => a !== user.id) ?? null;

      await tx.insert(sale).values({
        id: input.id,
        number,
        branchId,
        terminalId,
        shiftId: input.shiftId ?? null,
        cashierId: user.id,
        customerId: cust?.id ?? null,
        subtotal: cart.subtotal,
        discountTotal: cart.discountTotal,
        taxTotal: cart.taxTotal,
        rounding: hasCash ? cart.roundingAdjustment : 0,
        total: payable,
        paidTotal: paid,
        changeDue: change,
        costTotal,
        pointsEarned,
        pointsRedeemed,
        note: input.note ?? null,
        approvedById: approvedBy,
        createdAt,
      });
      await tx.insert(saleLine).values(
        cart.lines.map((l, i) => ({
          saleId: input.id,
          lineNo: i + 1,
          productId: l.productId,
          barcode: input.lines[i].barcode ?? null,
          name: l.name,
          qty: l.qty,
          unitPrice: l.unitPrice,
          originalPrice: l.originalPrice ?? l.unitPrice,
          promoDiscount: l.promoDiscount,
          manualDiscount: round2(l.manualDiscountAmount + l.cartDiscountShare),
          discount: l.discount,
          taxRate: l.taxRate,
          taxAmount: l.tax,
          lineTotal: l.net,
          unitCost: costs.get(l.productId) ?? 0,
          promotionId: l.promotionId,
        })),
      );
      await tx.insert(salePayment).values(pay.map((p) => ({ saleId: input.id, method: p.method, amount: round2(p.amount), reference: p.reference ?? null })));

      for (const l of cart.lines) {
        if (!products.get(l.productId)!.trackStock) continue;
        await this.stock.move(tx, { branchId, productId: l.productId, type: 'SALE', qty: -l.qty, unitCost: costs.get(l.productId) ?? 0, refType: 'sale', refId: input.id, userId: user.id, createdAt });
      }

      if (cust) {
        if (pointsEarned) await tx.insert(loyaltyTransaction).values({ customerId: cust.id, branchId, type: 'EARN', points: pointsEarned, saleId: input.id });
        if (pointsRedeemed) await tx.insert(loyaltyTransaction).values({ customerId: cust.id, branchId, type: 'REDEEM', points: -pointsRedeemed, saleId: input.id });
        if (creditAmt) await tx.insert(customerAccountEntry).values({ customerId: cust.id, branchId, type: 'CHARGE', amount: creditAmt, saleId: input.id, userId: user.id });
        await this.customers.recompute(tx, cust.id);
      }
      if (approvedBy || cart.manualDiscount > 0) {
        await this.audit.log(tx, user, 'SALE_WITH_OVERRIDE', 'sale', input.id, { number, discount: cart.manualDiscount, approvedBy }, branchId);
      }
      return input.id;
    });
    return this.get(result);
  }

  /** Compares each line with the same price list the till was given. */
  private async checkPrices(tx: Tx, branchId: string, lines: CreateSaleInput['lines'], products: Map<string, typeof product.$inferSelect>) {
    const ids = [...products.keys()];
    const packs = await tx.select().from(productBarcode).where(and(inArray(productBarcode.productId, ids), isNull(productBarcode.deletedAt)));
    const local = await tx.select().from(branchPrice).where(and(eq(branchPrice.branchId, branchId), inArray(branchPrice.productId, ids)));
    const taxes = await tx.select().from(taxRate);
    const fallbackTax = taxes.find((t) => t.isDefault);
    return lines.map((l) => {
      const p = products.get(l.productId)!;
      const tax = p.taxRateId ? taxes.find((t) => t.id === p.taxRateId) : fallbackTax;
      return checkSaleLine(l, {
        sellPrice: Number(local.find((x) => x.productId === p.id)?.sellPrice ?? p.sellPrice),
        taxRate: Number(tax?.rate ?? 0),
        openPrice: p.openPrice,
        packs: packs.filter((b) => b.productId === p.id).map((b) => ({ packQty: Number(b.packQty), packPrice: b.packPrice === null ? null : Number(b.packPrice) })),
      });
    });
  }

  // ---------- Read ----------

  async get(id: string) {
    const s = await this.dbs.db.query.sale.findFirst({ where: eq(sale.id, id) });
    if (!s) throw new NotFoundException('Sale not found');
    const [lines, payments, returns, cashier, cust] = await Promise.all([
      this.dbs.db.select().from(saleLine).where(eq(saleLine.saleId, id)).orderBy(saleLine.lineNo),
      this.dbs.db.select().from(salePayment).where(eq(salePayment.saleId, id)),
      this.dbs.db.select().from(saleReturn).where(eq(saleReturn.originalSaleId, id)),
      this.dbs.db.query.user.findFirst({ where: eq(userT.id, s.cashierId), columns: { fullName: true } }),
      s.customerId ? this.dbs.db.query.customer.findFirst({ where: eq(customer.id, s.customerId) }) : Promise.resolve(undefined),
    ]);
    return { ...s, lines, payments, returns, cashierName: cashier?.fullName ?? '', customer: cust ?? null };
  }

  async getByNumber(number: string) {
    const s = await this.dbs.db.query.sale.findFirst({ where: eq(sale.number, number.trim()) });
    if (!s) throw new NotFoundException(`No bill ${number}`);
    return this.get(s.id);
  }

  async list(q: SaleListQuery, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(sale.branchId, branchId));
    if (q.search) where.push(ilike(sale.number, `%${q.search}%`));
    if (q.from) where.push(gte(sale.createdAt, q.from));
    if (q.to) where.push(lte(sale.createdAt, q.to));
    if (q.cashierId) where.push(eq(sale.cashierId, q.cashierId));
    if (q.shiftId) where.push(eq(sale.shiftId, q.shiftId));
    if (q.customerId) where.push(eq(sale.customerId, q.customerId));
    if (q.status) where.push(eq(sale.status, q.status));
    const cond = where.length ? and(...where) : undefined;
    const [rows, [agg]] = await Promise.all([
      this.dbs.db
        .select({ s: sale, cashierName: userT.fullName, customerName: customer.name, branchCode: branch.code })
        .from(sale)
        .leftJoin(userT, eq(userT.id, sale.cashierId))
        .leftJoin(customer, eq(customer.id, sale.customerId))
        .leftJoin(branch, eq(branch.id, sale.branchId))
        .where(cond)
        .orderBy(desc(sale.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.dbs.db
        .select({ count: sql<number>`count(*)::int`, total: sql<number>`COALESCE(SUM(CASE WHEN ${sale.status}='COMPLETED' THEN ${sale.total} END),0)::float` })
        .from(sale)
        .where(cond),
    ]);
    return {
      rows: rows.map((r) => ({ ...r.s, cashierName: r.cashierName, customerName: r.customerName, branchCode: r.branchCode })),
      total: agg.count,
      sum: agg.total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  /**
   * Holds the bill until the transaction ends, so two returns or voids of the
   * same bill cannot both pass their checks.
   */
  private async lockSale(tx: Tx, id: string) {
    const [row] = await tx.select({ status: sale.status }).from(sale).where(eq(sale.id, id)).for('update');
    return row;
  }

  // ---------- Void ----------

  async void(id: string, reason: string, tokens: Record<string, string>, user: RequestUser) {
    const s = await this.get(id);
    if (s.status !== 'COMPLETED') throw new BusinessError('Sale is already voided');
    if (s.returns.length) throw new BusinessError('This bill has returns. Use a return instead of a void.');
    if (s.shiftId) {
      const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, s.shiftId) });
      if (sh?.status !== 'OPEN') throw new BusinessError('The shift for this bill is closed. Use a return instead.');
    }
    if (user.branchId && user.branchId !== s.branchId) throw new BusinessError('This bill belongs to another branch', 403);
    const approver = await this.approvals.require(user, 'sales:void', tokens['sales:void'], 'void bill');
    await this.dbs.tx(async (tx) => {
      // Checked again under the lock: another request may have got here first.
      if ((await this.lockSale(tx, id)).status !== 'COMPLETED') throw new BusinessError('Sale is already voided');
      const returned = await tx.query.saleReturn.findFirst({ where: eq(saleReturn.originalSaleId, id), columns: { id: true } });
      if (returned) throw new BusinessError('This bill has returns. Use a return instead of a void.');
      const products = new Map((await tx.select().from(product).where(inArray(product.id, s.lines.map((l) => l.productId)))).map((p) => [p.id, p]));
      for (const l of s.lines) {
        if (!products.get(l.productId)?.trackStock) continue;
        await this.stock.move(tx, { branchId: s.branchId, productId: l.productId, type: 'VOID', qty: Number(l.qty), unitCost: Number(l.unitCost), refType: 'sale', refId: id, userId: user.id, note: reason });
      }
      if (s.customerId) {
        if (s.pointsEarned) await tx.insert(loyaltyTransaction).values({ customerId: s.customerId, branchId: s.branchId, type: 'REVERSE', points: -s.pointsEarned, saleId: id, note: 'Void' });
        if (s.pointsRedeemed) await tx.insert(loyaltyTransaction).values({ customerId: s.customerId, branchId: s.branchId, type: 'REVERSE', points: s.pointsRedeemed, saleId: id, note: 'Void' });
        const credit = s.payments.filter((p) => p.method === 'CREDIT').reduce((a, p) => a + Number(p.amount), 0);
        if (credit) await tx.insert(customerAccountEntry).values({ customerId: s.customerId, branchId: s.branchId, type: 'ADJUST', amount: -credit, saleId: id, note: 'Void', userId: user.id });
      }
      await tx.update(sale).set({ status: 'VOIDED', voidedById: approver, voidedAt: new Date(), voidReason: reason }).where(eq(sale.id, id));
      if (s.customerId) await this.customers.recompute(tx, s.customerId);
      await this.audit.log(tx, user, 'SALE_VOIDED', 'sale', id, { number: s.number, total: s.total, reason, approver }, s.branchId);
    });
    return this.get(id);
  }

  // ---------- Returns ----------

  async createReturn(input: CreateReturnInput, user: RequestUser) {
    const existing = await this.dbs.db.query.saleReturn.findFirst({ where: eq(saleReturn.id, input.id) });
    if (existing) return this.getReturn(existing.id);
    const st = await this.settings.get();
    const s = await this.get(input.originalSaleId);
    if (s.status !== 'COMPLETED') throw new BusinessError('A voided bill cannot be returned');
    const branchId = user.terminalBranchId ?? user.branchId ?? s.branchId;
    if (branchId !== s.branchId) throw new BusinessError('Returns are accepted only at the branch where the bill was issued');
    if (st.sales.returnWindowDays > 0) {
      const ageDays = (Date.now() - new Date(s.createdAt).getTime()) / 86_400_000;
      if (ageDays > st.sales.returnWindowDays) {
        await this.approvals.require(user, 'returns:approve', input.overrideTokens?.['returns:approve'], `bill is older than ${st.sales.returnWindowDays} days`, true);
      }
    }
    const lineMap = new Map(s.lines.map((l) => [l.id, l]));
    const items = mergeReturnLines(input.lines).map((r) => {
      const l = lineMap.get(r.saleLineId);
      if (!l) throw new BusinessError('Item is not on this bill');
      // Checked again under the lock below; this one answers before asking for approval.
      const remaining = round3(Number(l.qty) - Number(l.returnedQty));
      if (r.qty > remaining + 0.0005) throw new BusinessError(`${l.name}: only ${remaining} can be returned`);
      const ratio = r.qty / Number(l.qty);
      return { l, qty: r.qty, restock: r.restock, amount: round2(Number(l.lineTotal) * ratio), tax: round2(Number(l.taxAmount) * ratio) };
    });
    const total = round2(items.reduce((a, i) => a + i.amount, 0));
    const taxTotal = round2(items.reduce((a, i) => a + i.tax, 0));
    let approver = user.id;
    if (total > st.sales.refundApprovalLimit || !user.permissions.has('returns:approve')) {
      approver = await this.approvals.require(user, 'returns:approve', input.overrideTokens?.['returns:approve'], `refund of ${total.toFixed(2)}`, total > st.sales.refundApprovalLimit);
    }
    if (input.refundMethod === 'CASH') {
      if (!input.shiftId) throw new BusinessError('Open a shift to give a cash refund');
      const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, input.shiftId) });
      if (sh?.status !== 'OPEN') throw new BusinessError('Shift is not open');
    }
    if (input.refundMethod === 'CREDIT' && !s.customerId) throw new BusinessError('Credit refunds need a customer on the bill');
    if (input.refundMethod === 'LOYALTY') throw new BusinessError('Refund to points is not supported. Choose cash, card or credit.');

    const id = await this.dbs.tx(async (tx) => {
      const locked = await this.lockSale(tx, s.id);
      // A retry of this same return that was waiting on the lock.
      if (await tx.query.saleReturn.findFirst({ where: eq(saleReturn.id, input.id), columns: { id: true } })) return input.id;
      if (locked.status !== 'COMPLETED') throw new BusinessError('A voided bill cannot be returned');
      const current = await tx.select().from(saleLine).where(eq(saleLine.saleId, s.id));
      for (const l of current) {
        const asked = round3(items.filter((i) => i.l.id === l.id).reduce((a, i) => a + i.qty, 0));
        const remaining = round3(Number(l.qty) - Number(l.returnedQty));
        if (asked > remaining + 0.0005) throw new BusinessError(`${l.name}: only ${remaining} can be returned`);
      }
      // Money never paid cannot be handed back: the credit part goes back to the account.
      if (input.refundMethod !== 'CREDIT') {
        const onCredit = s.payments.filter((p) => p.method === 'CREDIT').reduce((a, p) => a + Number(p.amount), 0);
        if (onCredit > 0) {
          const earlier = await tx.select().from(saleReturn).where(eq(saleReturn.originalSaleId, s.id));
          const paidBack = earlier.filter((r) => r.refundMethod !== 'CREDIT').reduce((a, r) => a + Number(r.total), 0);
          const left = round2(Number(s.total) - onCredit - paidBack);
          if (total > left + 0.005) throw new BusinessError(`Only ${Math.max(0, left).toFixed(2)} of this bill was paid. Refund to the customer account instead.`);
        }
      }
      const number = await this.seq.docNumber(tx, await this.node.branchCode(branchId), 'RET');
      const pointsReversed = s.customerId && s.pointsEarned && Number(s.total) > 0 ? Math.floor((s.pointsEarned * total) / Number(s.total)) : 0;
      await tx.insert(saleReturn).values({
        id: input.id,
        number,
        originalSaleId: s.id,
        branchId,
        terminalId: user.terminalId,
        shiftId: input.shiftId ?? null,
        cashierId: user.id,
        approvedById: approver !== user.id ? approver : null,
        customerId: s.customerId,
        refundMethod: input.refundMethod,
        reason: input.reason,
        total,
        taxTotal,
        pointsReversed,
      });
      for (const it of items) {
        await tx.insert(saleReturnLine).values({
          returnId: input.id,
          saleLineId: it.l.id,
          productId: it.l.productId,
          name: it.l.name,
          qty: it.qty,
          amount: it.amount,
          taxAmount: it.tax,
          restock: it.restock,
          unitCost: Number(it.l.unitCost),
        });
        await tx.update(saleLine).set({ returnedQty: sql`${saleLine.returnedQty} + ${it.qty}` }).where(eq(saleLine.id, it.l.id));
        if (it.restock) {
          await this.stock.move(tx, { branchId, productId: it.l.productId, type: 'SALE_RETURN', qty: it.qty, unitCost: Number(it.l.unitCost), refType: 'return', refId: input.id, userId: user.id });
        }
      }
      if (s.customerId) {
        if (pointsReversed) await tx.insert(loyaltyTransaction).values({ customerId: s.customerId, branchId, type: 'REVERSE', points: -pointsReversed, saleId: s.id, note: `Return ${number}` });
        if (input.refundMethod === 'CREDIT') {
          await tx.insert(customerAccountEntry).values({ customerId: s.customerId, branchId, type: 'REFUND', amount: -total, saleId: s.id, reference: number, userId: user.id });
        }
        await this.customers.recompute(tx, s.customerId);
      }
      await this.audit.log(tx, user, 'SALE_RETURNED', 'sale_return', input.id, { number, bill: s.number, total, reason: input.reason, approver }, branchId);
      return input.id;
    });
    return this.getReturn(id);
  }

  async getReturn(id: string) {
    const r = await this.dbs.db.query.saleReturn.findFirst({ where: eq(saleReturn.id, id) });
    if (!r) throw new NotFoundException('Return not found');
    const lines = await this.dbs.db.select().from(saleReturnLine).where(eq(saleReturnLine.returnId, id));
    const original = await this.dbs.db.query.sale.findFirst({ where: eq(sale.id, r.originalSaleId), columns: { number: true } });
    return { ...r, lines, originalNumber: original?.number };
  }

  async listReturns(q: SaleListQuery, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(saleReturn.branchId, branchId));
    if (q.from) where.push(gte(saleReturn.createdAt, q.from));
    if (q.to) where.push(lte(saleReturn.createdAt, q.to));
    if (q.search) where.push(or(ilike(saleReturn.number, `%${q.search}%`))!);
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ r: saleReturn, cashierName: userT.fullName, saleNumber: sale.number })
      .from(saleReturn)
      .leftJoin(userT, eq(userT.id, saleReturn.cashierId))
      .leftJoin(sale, eq(sale.id, saleReturn.originalSaleId))
      .where(cond)
      .orderBy(desc(saleReturn.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(saleReturn).where(cond);
    return { rows: rows.map((r) => ({ ...r.r, cashierName: r.cashierName, saleNumber: r.saleNumber })), total: count, page: q.page, pageSize: q.pageSize };
  }

  // ---------- Receipts ----------

  async receipt(id: string, copy = false): Promise<ReceiptData> {
    const st = await this.settings.get();
    const s = await this.get(id);
    const [br, term] = await Promise.all([
      this.dbs.db.query.branch.findFirst({ where: eq(branch.id, s.branchId) }),
      s.terminalId ? this.dbs.db.query.terminal.findFirst({ where: eq(terminal.id, s.terminalId) }) : Promise.resolve(undefined),
    ]);
    const products = new Map(
      (await this.dbs.db.select({ id: product.id, isWeighed: product.isWeighed, unit: product.unit }).from(product).where(inArray(product.id, s.lines.map((l) => l.productId)))).map((p) => [p.id, p]),
    );
    return {
      shopName: st.brand.shopName,
      addressLines: br?.address ? [br.address] : st.brand.addressLines,
      phone: br?.phone ?? st.brand.phone,
      taxId: st.brand.taxId,
      headerLines: st.receipt.headerLines,
      footerLines: st.receipt.footerLines,
      branchName: br?.name,
      terminalCode: term?.code,
      cashierName: s.cashierName,
      number: s.number,
      date: s.createdAt,
      customerName: s.customer?.name ?? null,
      customerCode: s.customer?.code ?? null,
      pointsEarned: s.pointsEarned,
      pointsRedeemed: s.pointsRedeemed,
      pointsBalance: s.customer ? s.customer.points : null,
      lines: s.lines.map((l) => ({
        name: l.name,
        qty: Number(l.qty),
        unitPrice: Number(l.unitPrice),
        total: Number(l.lineTotal),
        discount: Number(l.discount) || undefined,
        weighed: products.get(l.productId)?.isWeighed,
        unit: products.get(l.productId)?.unit,
      })),
      subtotal: Number(s.subtotal),
      discountTotal: Number(s.discountTotal),
      taxTotal: Number(s.taxTotal),
      taxInclusive: st.tax.pricesIncludeTax,
      total: Number(s.total),
      rounding: Number(s.rounding),
      payments: s.payments.map((p) => ({ method: p.method, amount: Number(p.amount), reference: p.reference })),
      change: Number(s.changeDue),
      title: s.status === 'VOIDED' ? 'VOIDED' : undefined,
      copyLabel: copy ? 'REPRINT' : undefined,
      currency: st.locale.currencySymbol,
      paperWidth: st.receipt.paperWidth,
      showBarcode: st.receipt.showBarcode,
    };
  }

  async returnReceipt(id: string): Promise<ReceiptData> {
    const st = await this.settings.get();
    const r = await this.getReturn(id);
    const cashier = await this.dbs.db.query.user.findFirst({ where: eq(userT.id, r.cashierId), columns: { fullName: true } });
    const br = await this.dbs.db.query.branch.findFirst({ where: eq(branch.id, r.branchId) });
    return {
      shopName: st.brand.shopName,
      addressLines: br?.address ? [br.address] : st.brand.addressLines,
      phone: br?.phone ?? st.brand.phone,
      title: 'RETURN / REFUND',
      headerLines: [`Original bill: ${r.originalNumber}`, `Reason: ${r.reason}`],
      footerLines: [],
      branchName: br?.name,
      cashierName: cashier?.fullName,
      number: r.number,
      date: r.createdAt,
      lines: r.lines.map((l) => ({ name: l.name, qty: Number(l.qty), unitPrice: round2(Number(l.amount) / Number(l.qty)), total: Number(l.amount) })),
      subtotal: Number(r.total),
      discountTotal: 0,
      taxTotal: Number(r.taxTotal),
      taxInclusive: st.tax.pricesIncludeTax,
      total: Number(r.total),
      payments: [{ method: r.refundMethod, amount: Number(r.total) }],
      change: 0,
      currency: st.locale.currencySymbol,
      paperWidth: st.receipt.paperWidth,
      showBarcode: false,
    };
  }

  // ---------- Held baskets ----------

  async hold(user: RequestUser, label: string | null, cart: unknown) {
    const { terminalId, branchId } = this.tillContext(user);
    return (await this.dbs.db.insert(schema.heldSale).values({ branchId, terminalId, cashierId: user.id, label, cart: cart as object }).returning())[0];
  }

  async heldList(user: RequestUser) {
    const { branchId } = this.tillContext(user);
    return this.dbs.db
      .select({ h: schema.heldSale, cashierName: userT.fullName })
      .from(schema.heldSale)
      .leftJoin(userT, eq(userT.id, schema.heldSale.cashierId))
      .where(eq(schema.heldSale.branchId, branchId))
      .orderBy(desc(schema.heldSale.createdAt))
      .then((rows) => rows.map((r) => ({ ...r.h, cashierName: r.cashierName })));
  }

  async recall(id: string, user: RequestUser) {
    const { branchId } = this.tillContext(user);
    const rows = await this.dbs.db.delete(schema.heldSale).where(and(eq(schema.heldSale.id, id), eq(schema.heldSale.branchId, branchId))).returning();
    if (!rows.length) throw new NotFoundException('Held bill not found (maybe recalled on another till)');
    return rows[0];
  }
}

export type SaleTx = Tx;
