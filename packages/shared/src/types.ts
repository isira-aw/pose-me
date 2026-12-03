/** Request and response shapes shared by the till, admin app and server. */
import type { ManualDiscount } from './cart';
import type { Role } from './permissions';

export type PaymentMethod = 'CASH' | 'CARD' | 'QR' | 'CREDIT' | 'LOYALTY' | 'VOUCHER' | 'BANK';

export interface SalePaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string;
}

export interface SaleLineInput {
  productId: string;
  barcode?: string;
  name: string;
  qty: number;
  unitPrice: number;
  originalPrice?: number;
  taxRate: number;
  categoryId?: string | null;
  isWeighed?: boolean;
  manualDiscount?: ManualDiscount | null;
  noPromotion?: boolean;
  /** Promotion the till applied, so the server prices the line the same way. */
  promotionId?: string | null;
}

/**
 * A completed sale as sent by a till. The till creates the id so the request
 * can be retried safely after a network failure (the server ignores repeats).
 */
export interface CreateSaleInput {
  id: string;
  number?: string;
  shiftId?: string | null;
  customerId?: string | null;
  lines: SaleLineInput[];
  cartDiscount?: ManualDiscount | null;
  payments: SalePaymentInput[];
  note?: string;
  createdAt?: string;
  /** Manager approvals keyed by permission, e.g. {"sales:price_override": "<token>"}. */
  overrideTokens?: Record<string, string>;
  /** Total the till showed the customer, checked against the server's calculation. */
  clientTotal?: number;
  /** True when the till queued this sale while it could not reach the server. */
  offline?: boolean;
}

export interface ReturnLineInput {
  saleLineId: string;
  qty: number;
  restock?: boolean;
}

export interface CreateReturnInput {
  id: string;
  originalSaleId: string;
  lines: ReturnLineInput[];
  refundMethod: PaymentMethod;
  reason: string;
  shiftId?: string | null;
  overrideTokens?: Record<string, string>;
}

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  permissions: string[];
}

export interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export interface TerminalPrinterConfig {
  /** network: raw TCP to ip:port. system: OS printer by name (Electron only). browser: print dialog. none: no printer. */
  mode: 'network' | 'system' | 'browser' | 'none';
  host?: string;
  port?: number;
  printerName?: string;
  /** escpos for receipts, zpl or tspl for label printers, html for system printers. */
  language?: 'escpos' | 'zpl' | 'tspl' | 'html';
  paperWidth?: 58 | 80;
}

export interface TerminalHardware {
  receiptPrinter: TerminalPrinterConfig;
  labelPrinter: TerminalPrinterConfig;
  cashDrawer: { enabled: boolean; viaPrinter: boolean };
  customerDisplay: { enabled: boolean };
  scanner: { mode: 'keyboard' | 'serial'; serialPath?: string; baudRate?: number };
  scale: { enabled: boolean; serialPath?: string; baudRate?: number; protocol?: 'cas' | 'toledo' | 'generic' };
}

export const DEFAULT_TERMINAL_HARDWARE: TerminalHardware = {
  receiptPrinter: { mode: 'browser', language: 'escpos', port: 9100, paperWidth: 80 },
  labelPrinter: { mode: 'none', language: 'tspl', port: 9100 },
  cashDrawer: { enabled: true, viaPrinter: true },
  customerDisplay: { enabled: false },
  scanner: { mode: 'keyboard' },
  scale: { enabled: false, baudRate: 9600, protocol: 'generic' },
};

export interface SyncStatus {
  mode: 'central' | 'branch';
  enabled: boolean;
  hqUrl?: string;
  online: boolean;
  pendingOutbox: number;
  lastPushAt?: string | null;
  lastPullAt?: string | null;
  lastError?: string | null;
}
