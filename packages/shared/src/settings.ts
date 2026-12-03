/**
 * System settings. Defaults come from config/shop.config.json at first start
 * (the white-label file for each shop) and are then edited in the admin app.
 */
import { DEFAULT_SCALE_CONFIG, ScaleBarcodeConfig } from './barcode';
import { DEFAULT_PRODUCT_LABEL, DEFAULT_SHELF_LABEL, LabelTemplate } from './labels';

export interface LoyaltyTier {
  name: string;
  /** Lifetime spend needed to reach the tier. */
  minSpend: number;
  /** Points multiplier for the tier. */
  multiplier: number;
}

export interface ShopSettings {
  brand: {
    shopName: string;
    legalName?: string;
    logoUrl?: string;
    primaryColor: string;
    phone?: string;
    email?: string;
    website?: string;
    taxId?: string;
    addressLines: string[];
  };
  locale: {
    currency: string;
    currencySymbol: string;
    locale: string;
    timezone: string;
  };
  tax: {
    /** Shelf prices include VAT (normal for Sri Lankan retail). */
    pricesIncludeTax: boolean;
    defaultRate: number;
    label: string;
  };
  sales: {
    allowNegativeStock: boolean;
    cashRounding: number;
    /** Cashier can give up to this percent discount without a manager PIN. */
    maxCashierDiscountPercent: number;
    /** Refunds above this amount need a manager PIN. */
    refundApprovalLimit: number;
    requireCustomerForCredit: boolean;
    paymentMethods: string[];
    /** Days after the sale a return is accepted. 0 means no limit. */
    returnWindowDays: number;
    printReceiptByDefault: boolean;
  };
  receipt: {
    paperWidth: 58 | 80;
    headerLines: string[];
    footerLines: string[];
    showBarcode: boolean;
    printLogo: boolean;
  };
  loyalty: {
    enabled: boolean;
    /** Spend this much to earn 1 point. */
    amountPerPoint: number;
    /** Value of 1 point when redeemed. */
    pointValue: number;
    minRedeemPoints: number;
    tiers: LoyaltyTier[];
  };
  scale: ScaleBarcodeConfig;
  labels: {
    product: LabelTemplate;
    shelf: LabelTemplate;
    /** Prefix for internal EAN-13 barcodes of products without one. */
    internalBarcodePrefix: string;
  };
  inventory: {
    lowStockAlerts: boolean;
    costingMethod: 'WEIGHTED_AVERAGE' | 'LAST_COST';
  };
  shifts: {
    requireOpenShift: boolean;
    blindClose: boolean;
    defaultOpeningFloat: number;
  };
}

export const DEFAULT_SETTINGS: ShopSettings = {
  brand: {
    shopName: 'My Supermarket',
    primaryColor: '#0f766e',
    addressLines: [],
  },
  locale: { currency: 'LKR', currencySymbol: 'Rs', locale: 'en-LK', timezone: 'Asia/Colombo' },
  tax: { pricesIncludeTax: true, defaultRate: 18, label: 'VAT' },
  sales: {
    allowNegativeStock: true,
    cashRounding: 0,
    maxCashierDiscountPercent: 5,
    refundApprovalLimit: 0,
    requireCustomerForCredit: true,
    paymentMethods: ['CASH', 'CARD', 'QR', 'CREDIT', 'LOYALTY', 'VOUCHER'],
    returnWindowDays: 14,
    printReceiptByDefault: true,
  },
  receipt: {
    paperWidth: 80,
    headerLines: [],
    footerLines: ['Thank you, come again!', 'Goods once sold are exchangeable within 14 days with the bill.'],
    showBarcode: true,
    printLogo: false,
  },
  loyalty: {
    enabled: true,
    amountPerPoint: 100,
    pointValue: 1,
    minRedeemPoints: 100,
    tiers: [
      { name: 'Silver', minSpend: 0, multiplier: 1 },
      { name: 'Gold', minSpend: 100000, multiplier: 1.5 },
      { name: 'Platinum', minSpend: 500000, multiplier: 2 },
    ],
  },
  scale: DEFAULT_SCALE_CONFIG,
  labels: { product: DEFAULT_PRODUCT_LABEL, shelf: DEFAULT_SHELF_LABEL, internalBarcodePrefix: '29' },
  inventory: { lowStockAlerts: true, costingMethod: 'WEIGHTED_AVERAGE' },
  shifts: { requireOpenShift: true, blindClose: true, defaultOpeningFloat: 5000 },
};

type Plain = Record<string, unknown>;
const isObj = (v: unknown): v is Plain => !!v && typeof v === 'object' && !Array.isArray(v);

/** Deep merge used to lay saved settings over defaults. Arrays replace. */
export function mergeSettings<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : (patch as T));
  const out: Plain = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isObj(v) && isObj((base as Plain)[k]) ? mergeSettings((base as Plain)[k], v) : v;
  }
  return out as T;
}

export function tierFor(lifetimeSpend: number, tiers: LoyaltyTier[]): LoyaltyTier | null {
  const sorted = [...tiers].sort((a, b) => b.minSpend - a.minSpend);
  return sorted.find((t) => lifetimeSpend >= t.minSpend) ?? null;
}
