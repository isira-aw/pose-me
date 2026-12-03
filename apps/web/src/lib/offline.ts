/**
 * Offline support for the till.
 *
 * The catalogue (products, barcodes, prices, promotions) is cached in the
 * browser's IndexedDB and every scan is looked up locally, so scanning is
 * instant and keeps working when the server cannot be reached. Sales that
 * cannot be sent are queued and sent again automatically.
 */
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { create } from 'zustand';
import { CreateSaleInput, parseScaleBarcode, PromotionDef, ScaleBarcodeConfig } from '@pos/shared';
import { api, ApiError, NetworkError } from './api';

export interface PosProduct {
  id: string;
  sku: string;
  name: string;
  nameLocal: string | null;
  categoryId: string | null;
  unit: string;
  isWeighed: boolean;
  pluCode: string | null;
  sellPrice: number;
  mrp: number | null;
  taxRate: number;
  openPrice: boolean;
  allowDiscount: boolean;
  showOnPos: boolean;
  barcodes: { barcode: string; packQty: number; packPrice: number | null }[];
}

export interface PosCategory {
  id: string;
  name: string;
  parentId: string | null;
  showOnPos: boolean;
  color: string | null;
}

export interface Snapshot {
  version: string;
  generatedAt: string;
  products: PosProduct[];
  categories: PosCategory[];
  promotions: (PromotionDef & { isActive: boolean })[];
}

export interface Catalog extends Snapshot {
  byId: Map<string, PosProduct>;
  byBarcode: Map<string, { product: PosProduct; packQty: number; packPrice: number | null }>;
  byPlu: Map<string, PosProduct>;
  bySku: Map<string, PosProduct>;
}

const CATALOG_KEY = 'pos.catalog';
const QUEUE_KEY = 'pos.saleQueue';

function index(s: Snapshot): Catalog {
  const byId = new Map<string, PosProduct>();
  const byBarcode = new Map<string, { product: PosProduct; packQty: number; packPrice: number | null }>();
  const byPlu = new Map<string, PosProduct>();
  const bySku = new Map<string, PosProduct>();
  for (const p of s.products) {
    byId.set(p.id, p);
    bySku.set(p.sku.toUpperCase(), p);
    if (p.pluCode) byPlu.set(p.pluCode, p);
    for (const b of p.barcodes) byBarcode.set(b.barcode, { product: p, packQty: b.packQty, packPrice: b.packPrice });
  }
  return { ...s, byId, byBarcode, byPlu, bySku };
}

interface CatalogState {
  catalog: Catalog | null;
  loading: boolean;
  error: string | null;
  stale: boolean;
  load(force?: boolean): Promise<void>;
}

export const useCatalog = create<CatalogState>((set, getState) => ({
  catalog: null,
  loading: false,
  error: null,
  stale: false,
  async load(force = false) {
    if (getState().loading) return;
    set({ loading: true, error: null });
    try {
      let cached = getState().catalog as Snapshot | null;
      if (!cached) cached = ((await idbGet(CATALOG_KEY)) as Snapshot | undefined) ?? null;
      if (cached && !getState().catalog) set({ catalog: index(cached) });
      const { version } = await api<{ version: string }>('GET', '/catalog/pos-version');
      if (!force && cached && cached.version === version) {
        set({ loading: false, stale: false });
        return;
      }
      const snap = await api<Snapshot>('GET', '/catalog/pos-snapshot', undefined, { timeoutMs: 120000 });
      await idbSet(CATALOG_KEY, snap);
      set({ catalog: index(snap), loading: false, stale: false });
    } catch (e) {
      set({ loading: false, stale: true, error: e instanceof NetworkError ? 'Offline: using saved price list' : (e as Error).message });
    }
  },
}));

export interface ScanResult {
  product: PosProduct;
  qty: number;
  unitPrice: number;
  barcode: string;
  /** Weight or price came from a scale label. */
  fromScale: boolean;
}

/** Resolves a scanned or typed code against the local catalogue. */
export function lookupCode(code: string, catalog: Catalog, scale: ScaleBarcodeConfig): ScanResult | null {
  const c = code.trim();
  if (!c) return null;
  const s = parseScaleBarcode(c, scale);
  if (s) {
    const p = catalog.byPlu.get(s.itemCode);
    if (p) {
      if (s.weight !== undefined) return { product: p, qty: s.weight, unitPrice: p.sellPrice, barcode: c, fromScale: true };
      if (s.price !== undefined) {
        const qty = p.sellPrice > 0 ? Math.round((s.price / p.sellPrice) * 1000) / 1000 : 1;
        return { product: p, qty, unitPrice: p.sellPrice, barcode: c, fromScale: true };
      }
    }
  }
  const b = catalog.byBarcode.get(c);
  if (b) {
    const unitPrice = b.packPrice ? Math.round((b.packPrice / b.packQty) * 100) / 100 : b.product.sellPrice;
    return { product: b.product, qty: b.packQty, unitPrice, barcode: c, fromScale: false };
  }
  const p = catalog.bySku.get(c.toUpperCase()) ?? catalog.byPlu.get(c);
  if (p) return { product: p, qty: 1, unitPrice: p.sellPrice, barcode: c, fromScale: false };
  return null;
}

export function searchProducts(catalog: Catalog, text: string, limit = 40): PosProduct[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out: PosProduct[] = [];
  for (const p of catalog.products) {
    const hay = `${p.name} ${p.nameLocal ?? ''} ${p.sku} ${p.pluCode ?? ''}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) {
      out.push(p);
      if (out.length >= limit) break;
    }
  }
  return out;
}

// ---------- Queued sales ----------

export interface QueuedSale {
  body: CreateSaleInput;
  queuedAt: string;
  attempts: number;
  /** Set when the server refused the sale; needs a manager to look at it. */
  rejected?: string;
}

interface QueueState {
  items: QueuedSale[];
  flushing: boolean;
  refresh(): Promise<void>;
  add(body: CreateSaleInput): Promise<void>;
  flush(): Promise<void>;
  discard(id: string): Promise<void>;
}

export const useSaleQueue = create<QueueState>((set, getState) => ({
  items: [],
  flushing: false,
  async refresh() {
    set({ items: ((await idbGet(QUEUE_KEY)) as QueuedSale[] | undefined) ?? [] });
  },
  async add(body) {
    const items = [...(((await idbGet(QUEUE_KEY)) as QueuedSale[] | undefined) ?? []), { body: { ...body, offline: true }, queuedAt: new Date().toISOString(), attempts: 0 }];
    await idbSet(QUEUE_KEY, items);
    set({ items });
  },
  async flush() {
    if (getState().flushing) return;
    set({ flushing: true });
    try {
      let items = ((await idbGet(QUEUE_KEY)) as QueuedSale[] | undefined) ?? [];
      for (const it of [...items]) {
        if (it.rejected) continue;
        try {
          await api('POST', '/sales', it.body);
          items = items.filter((x) => x.body.id !== it.body.id);
        } catch (e) {
          if (e instanceof NetworkError) break;
          it.attempts++;
          if (e instanceof ApiError && e.status < 500) it.rejected = e.message;
        }
        await idbSet(QUEUE_KEY, items);
      }
      set({ items });
    } finally {
      set({ flushing: false });
    }
  },
  async discard(id) {
    const items = (((await idbGet(QUEUE_KEY)) as QueuedSale[] | undefined) ?? []).filter((x) => x.body.id !== id);
    await idbSet(QUEUE_KEY, items);
    set({ items });
  },
}));

/** Till-side bill number, unique per till and day: CMB-T1-261203-0042 */
export function nextBillNumber(branchCode: string, terminalCode: string): string {
  const d = new Date();
  const day = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const key = `pos.billSeq.${day}`;
  const n = Number(localStorage.getItem(key) ?? '0') + 1;
  localStorage.setItem(key, String(n));
  for (const k of Object.keys(localStorage)) if (k.startsWith('pos.billSeq.') && k !== key) localStorage.removeItem(k);
  return `${branchCode}-${terminalCode}-${day}-${String(n).padStart(4, '0')}`;
}
