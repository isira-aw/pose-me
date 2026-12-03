/**
 * Cart calculation engine.
 *
 * Used by the till to price the basket and by the server to check that the
 * totals a till sends are consistent. Keep this file free of I/O so both
 * sides always agree on the numbers.
 */
import { round2, round3, roundCash } from './money';

export type PromotionType = 'PERCENT' | 'AMOUNT' | 'FIXED_PRICE' | 'BUY_X_GET_Y' | 'MULTI_BUY';

export interface PromotionDef {
  id: string;
  name: string;
  type: PromotionType;
  /** PERCENT: percent off. AMOUNT: amount off per unit. FIXED_PRICE: new unit price. MULTI_BUY: price for buyQty units. */
  value: number;
  buyQty?: number | null;
  getQty?: number | null;
  minQty?: number | null;
  appliesToAll?: boolean;
  productIds?: string[];
  categoryIds?: string[];
  branchIds?: string[];
  startAt?: string | Date | null;
  endAt?: string | Date | null;
  isActive?: boolean;
}

export interface ManualDiscount {
  type: 'PERCENT' | 'AMOUNT';
  value: number;
}

export interface CartLineInput {
  key: string;
  productId: string;
  name: string;
  qty: number;
  unitPrice: number;
  /** Price before any manual price override, for audit. */
  originalPrice?: number;
  taxRate: number;
  categoryId?: string | null;
  isWeighed?: boolean;
  manualDiscount?: ManualDiscount | null;
  /** Set to skip automatic promotions on this line. */
  noPromotion?: boolean;
}

export interface CartLineResult extends CartLineInput {
  gross: number;
  promotionId: string | null;
  promotionName: string | null;
  promoDiscount: number;
  manualDiscountAmount: number;
  cartDiscountShare: number;
  discount: number;
  net: number;
  tax: number;
}

export interface CartInput {
  lines: CartLineInput[];
  promotions?: PromotionDef[];
  cartDiscount?: ManualDiscount | null;
  taxInclusive: boolean;
  cashRounding?: number;
  branchId?: string;
  now?: Date;
}

export interface CartTotals {
  lines: CartLineResult[];
  itemCount: number;
  subtotal: number;
  promoDiscount: number;
  manualDiscount: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  /** Total after cash rounding. Use when the customer pays in cash. */
  cashTotal: number;
  roundingAdjustment: number;
}

function isPromoLive(p: PromotionDef, now: Date, branchId?: string): boolean {
  if (p.isActive === false) return false;
  if (p.startAt && new Date(p.startAt) > now) return false;
  if (p.endAt && new Date(p.endAt) < now) return false;
  if (branchId && p.branchIds && p.branchIds.length > 0 && !p.branchIds.includes(branchId)) return false;
  return true;
}

function promoMatchesLine(p: PromotionDef, line: CartLineInput): boolean {
  if (p.appliesToAll) return true;
  if (p.productIds?.includes(line.productId)) return true;
  if (line.categoryId && p.categoryIds?.includes(line.categoryId)) return true;
  return false;
}

/** Discount a single promotion gives on one line. Never more than the line value. */
export function promoDiscountFor(p: PromotionDef, line: CartLineInput): number {
  const qty = line.qty;
  const gross = round2(qty * line.unitPrice);
  if (p.minQty && qty < p.minQty) return 0;
  let d = 0;
  switch (p.type) {
    case 'PERCENT':
      d = gross * (p.value / 100);
      break;
    case 'AMOUNT':
      d = p.value * qty;
      break;
    case 'FIXED_PRICE':
      d = (line.unitPrice - p.value) * qty;
      break;
    case 'BUY_X_GET_Y': {
      const buy = p.buyQty ?? 0;
      const get = p.getQty ?? 0;
      if (buy > 0 && get > 0 && !line.isWeighed) {
        const free = Math.floor(qty / (buy + get)) * get;
        d = free * line.unitPrice;
      }
      break;
    }
    case 'MULTI_BUY': {
      const buy = p.buyQty ?? 0;
      if (buy > 0 && !line.isWeighed) {
        const groups = Math.floor(qty / buy);
        d = groups * (buy * line.unitPrice - p.value);
      }
      break;
    }
  }
  return Math.max(0, Math.min(round2(d), gross));
}

function manualAmount(md: ManualDiscount | null | undefined, base: number): number {
  if (!md || !md.value) return 0;
  const raw = md.type === 'PERCENT' ? base * (Math.min(md.value, 100) / 100) : md.value;
  return Math.max(0, Math.min(round2(raw), base));
}

export function taxFromAmount(amount: number, rate: number, inclusive: boolean): number {
  if (!rate) return 0;
  return inclusive ? round2((amount * rate) / (100 + rate)) : round2((amount * rate) / 100);
}

export function computeCart(input: CartInput): CartTotals {
  const now = input.now ?? new Date();
  const promos = (input.promotions ?? []).filter((p) => isPromoLive(p, now, input.branchId));

  const lines: CartLineResult[] = input.lines.map((l) => {
    const qty = l.isWeighed ? round3(l.qty) : l.qty;
    const line = { ...l, qty };
    const gross = round2(qty * l.unitPrice);
    let best: PromotionDef | null = null;
    let bestAmt = 0;
    if (!l.noPromotion) {
      for (const p of promos) {
        if (!promoMatchesLine(p, line)) continue;
        const amt = promoDiscountFor(p, line);
        if (amt > bestAmt) {
          best = p;
          bestAmt = amt;
        }
      }
    }
    const afterPromo = round2(gross - bestAmt);
    const manual = manualAmount(l.manualDiscount, afterPromo);
    return {
      ...line,
      gross,
      promotionId: best?.id ?? null,
      promotionName: best?.name ?? null,
      promoDiscount: bestAmt,
      manualDiscountAmount: manual,
      cartDiscountShare: 0,
      discount: round2(bestAmt + manual),
      net: round2(afterPromo - manual),
      tax: 0,
    };
  });

  // Spread a whole-cart discount over lines in proportion to their value so
  // that tax and returns stay correct per line.
  const netBefore = round2(lines.reduce((s, l) => s + l.net, 0));
  const cartDisc = manualAmount(input.cartDiscount, netBefore);
  if (cartDisc > 0 && netBefore > 0) {
    let allocated = 0;
    lines.forEach((l, i) => {
      const share =
        i === lines.length - 1 ? round2(cartDisc - allocated) : round2((cartDisc * l.net) / netBefore);
      allocated = round2(allocated + share);
      l.cartDiscountShare = share;
      l.discount = round2(l.discount + share);
      l.net = round2(l.net - share);
    });
  }

  for (const l of lines) l.tax = taxFromAmount(l.net, l.taxRate, input.taxInclusive);

  const subtotal = round2(lines.reduce((s, l) => s + l.gross, 0));
  const promoDiscount = round2(lines.reduce((s, l) => s + l.promoDiscount, 0));
  const manualDiscount = round2(lines.reduce((s, l) => s + l.manualDiscountAmount + l.cartDiscountShare, 0));
  const discountTotal = round2(promoDiscount + manualDiscount);
  const taxTotal = round2(lines.reduce((s, l) => s + l.tax, 0));
  const netTotal = round2(lines.reduce((s, l) => s + l.net, 0));
  const total = input.taxInclusive ? netTotal : round2(netTotal + taxTotal);
  const cashTotal = roundCash(total, input.cashRounding ?? 0);
  const itemCount = lines.reduce((s, l) => s + (l.isWeighed ? 1 : l.qty), 0);

  return {
    lines,
    itemCount,
    subtotal,
    promoDiscount,
    manualDiscount,
    discountTotal,
    taxTotal,
    total,
    cashTotal,
    roundingAdjustment: round2(cashTotal - total),
  };
}

/** Loyalty points earned for an amount. */
export function pointsForAmount(amount: number, amountPerPoint: number, multiplier = 1): number {
  if (!amountPerPoint || amountPerPoint <= 0 || amount <= 0) return 0;
  return Math.floor((amount / amountPerPoint) * multiplier);
}
