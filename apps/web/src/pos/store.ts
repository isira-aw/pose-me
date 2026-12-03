import { create } from 'zustand';
import { ManualDiscount, ShopSettings, TerminalHardware, DEFAULT_TERMINAL_HARDWARE, DEFAULT_SETTINGS, mergeSettings } from '@pos/shared';
import { api } from '../lib/api';
import { uuid } from '../lib/format';
import type { ScanResult } from '../lib/offline';

export interface CartLine {
  key: string;
  productId: string;
  name: string;
  barcode?: string;
  qty: number;
  unitPrice: number;
  originalPrice: number;
  taxRate: number;
  categoryId: string | null;
  isWeighed: boolean;
  unit: string;
  allowDiscount: boolean;
  openPrice: boolean;
  manualDiscount: ManualDiscount | null;
}

export interface CartCustomer {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  points: number;
  balance: number;
  creditLimit: number;
  tier: string | null;
}

interface CartState {
  lines: CartLine[];
  customer: CartCustomer | null;
  cartDiscount: ManualDiscount | null;
  selected: string | null;
  add(scan: ScanResult, qtyMultiplier?: number): void;
  setQty(key: string, qty: number): void;
  setPrice(key: string, price: number): void;
  setLineDiscount(key: string, d: ManualDiscount | null): void;
  setCartDiscount(d: ManualDiscount | null): void;
  remove(key: string): void;
  select(key: string | null): void;
  setCustomer(c: CartCustomer | null): void;
  clear(): void;
  load(state: { lines: CartLine[]; customer: CartCustomer | null; cartDiscount: ManualDiscount | null }): void;
}

export const useCart = create<CartState>((set, get) => ({
  lines: [],
  customer: null,
  cartDiscount: null,
  selected: null,
  add(scan, mult = 1) {
    const p = scan.product;
    const qty = scan.qty * mult;
    const lines = [...get().lines];
    // Same item scanned again: add to the existing line (not for weighed items).
    const same = !p.isWeighed && !scan.fromScale ? lines.find((l) => l.productId === p.id && l.unitPrice === scan.unitPrice && !l.manualDiscount) : undefined;
    if (same) {
      same.qty = Math.round((same.qty + qty) * 1000) / 1000;
      set({ lines, selected: same.key });
      return;
    }
    const line: CartLine = {
      key: uuid(),
      productId: p.id,
      name: p.name,
      barcode: scan.barcode,
      qty,
      unitPrice: scan.unitPrice,
      originalPrice: scan.unitPrice,
      taxRate: p.taxRate,
      categoryId: p.categoryId,
      isWeighed: p.isWeighed,
      unit: p.unit,
      allowDiscount: p.allowDiscount,
      openPrice: p.openPrice,
      manualDiscount: null,
    };
    set({ lines: [...lines, line], selected: line.key });
  },
  setQty(key, qty) {
    set({ lines: get().lines.map((l) => (l.key === key ? { ...l, qty: Math.max(0.001, Math.round(qty * 1000) / 1000) } : l)) });
  },
  setPrice(key, price) {
    set({ lines: get().lines.map((l) => (l.key === key ? { ...l, unitPrice: Math.max(0, price), ...(l.openPrice ? { originalPrice: price } : {}) } : l)) });
  },
  setLineDiscount(key, d) {
    set({ lines: get().lines.map((l) => (l.key === key ? { ...l, manualDiscount: d } : l)) });
  },
  setCartDiscount(d) {
    set({ cartDiscount: d });
  },
  remove(key) {
    const lines = get().lines.filter((l) => l.key !== key);
    set({ lines, selected: lines.length ? lines[lines.length - 1].key : null });
  },
  select(key) {
    set({ selected: key });
  },
  setCustomer(c) {
    set({ customer: c });
  },
  clear() {
    set({ lines: [], customer: null, cartDiscount: null, selected: null });
  },
  load(s) {
    set({ ...s, selected: s.lines[s.lines.length - 1]?.key ?? null });
  },
}));

// ---------- Till context: settings, hardware, shift ----------

export interface Shift {
  id: string;
  number: string;
  openedAt: string;
  openingFloat: number;
  userId: string;
  userName?: string;
}

interface TillState {
  settings: ShopSettings;
  hardware: TerminalHardware;
  shift: Shift | null;
  shiftChecked: boolean;
  loadSettings(): Promise<void>;
  loadHardware(): Promise<void>;
  loadShift(): Promise<void>;
  setShift(s: Shift | null): void;
}

function cached<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const useTill = create<TillState>((set) => ({
  settings: cached('pos.settings', DEFAULT_SETTINGS),
  hardware: cached('pos.hardware', DEFAULT_TERMINAL_HARDWARE),
  shift: cached<Shift | null>('pos.shift', null),
  shiftChecked: false,
  async loadSettings() {
    try {
      const s = mergeSettings(DEFAULT_SETTINGS, await api<ShopSettings>('GET', '/settings'));
      localStorage.setItem('pos.settings', JSON.stringify(s));
      document.documentElement.style.setProperty('--brand', s.brand.primaryColor);
      set({ settings: s });
    } catch {
      /* keep cached */
    }
  },
  async loadHardware() {
    try {
      const t = await api<{ hardware: TerminalHardware }>('GET', '/terminals/me');
      localStorage.setItem('pos.hardware', JSON.stringify(t.hardware));
      set({ hardware: t.hardware });
    } catch {
      /* keep cached */
    }
  },
  async loadShift() {
    try {
      const r = await api<Shift & { shift?: null }>('GET', '/cash/shifts/current');
      const shift = r && r.id ? r : null;
      localStorage.setItem('pos.shift', JSON.stringify(shift));
      set({ shift, shiftChecked: true });
    } catch {
      set({ shiftChecked: true });
    }
  },
  setShift(shift) {
    localStorage.setItem('pos.shift', JSON.stringify(shift));
    set({ shift });
  },
}));

// ---------- Manager approval requests ----------

interface ApprovalRequest {
  permission: string;
  reason: string;
  resolve: (token: string | null) => void;
}

export const useApproval = create<{ req: ApprovalRequest | null; set(r: ApprovalRequest | null): void }>((set) => ({ req: null, set: (req) => set({ req }) }));

/** Asks a manager to approve with their PIN. Resolves to an override token or null. */
export function requestApproval(permission: string, reason: string): Promise<string | null> {
  return new Promise((resolve) => useApproval.getState().set({ permission, reason, resolve }));
}
