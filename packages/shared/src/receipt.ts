/**
 * Receipt rendering for thermal printers.
 *
 * Two outputs from one data model:
 *  - ESC/POS bytes, sent raw to a network (TCP 9100) or USB printer. Fast and
 *    supports the cash drawer kick, but only ASCII text.
 *  - HTML, printed through the operating system driver. Use this when the
 *    receipt needs Sinhala or Tamil text or a logo image.
 */
import { formatAmount } from './money';

export interface ReceiptLine {
  name: string;
  qty: number;
  unitPrice: number;
  total: number;
  discount?: number;
  weighed?: boolean;
  unit?: string;
}

export interface ReceiptPayment {
  method: string;
  amount: number;
  reference?: string | null;
}

export interface ReceiptData {
  shopName: string;
  addressLines?: string[];
  phone?: string;
  taxId?: string;
  headerLines?: string[];
  footerLines?: string[];
  branchName?: string;
  terminalCode?: string;
  cashierName?: string;
  number: string;
  date: string | Date;
  customerName?: string | null;
  customerCode?: string | null;
  pointsEarned?: number;
  pointsRedeemed?: number;
  pointsBalance?: number | null;
  lines: ReceiptLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  taxInclusive?: boolean;
  total: number;
  rounding?: number;
  payments: ReceiptPayment[];
  change: number;
  title?: string;
  copyLabel?: string;
  currency?: string;
  /** Paper width in mm: 58 gives 32 columns, 80 gives 48. */
  paperWidth?: 58 | 80;
  showBarcode?: boolean;
}

const PAYMENT_LABELS: Record<string, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  QR: 'QR / LankaQR',
  CREDIT: 'Credit account',
  LOYALTY: 'Loyalty points',
  VOUCHER: 'Gift voucher',
  BANK: 'Bank transfer',
};

export function paymentLabel(method: string): string {
  return PAYMENT_LABELS[method] ?? method;
}

function columns(width?: number): number {
  return width === 58 ? 32 : 48;
}

function ascii(s: string): string {
  return s.replace(/[^\x20-\x7E]/g, '?');
}

function padRow(left: string, right: string, width: number): string {
  left = ascii(left);
  right = ascii(right);
  const space = width - right.length - 1;
  if (left.length > space) left = left.slice(0, Math.max(0, space));
  return left + ' '.repeat(width - left.length - right.length) + right;
}

function wrap(text: string, width: number): string[] {
  const words = ascii(text).split(/\s+/);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > width) {
      if (cur) out.push(cur);
      cur = w.slice(0, width);
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) out.push(cur);
  return out;
}

function fmtDate(d: string | Date): string {
  const dt = new Date(d);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

/** Minimal ESC/POS command builder. */
export class EscPos {
  private bytes: number[] = [];
  init() { this.bytes.push(0x1b, 0x40); return this; }
  align(a: 'left' | 'center' | 'right') { this.bytes.push(0x1b, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2); return this; }
  bold(on: boolean) { this.bytes.push(0x1b, 0x45, on ? 1 : 0); return this; }
  size(w: 1 | 2, h: 1 | 2) { this.bytes.push(0x1d, 0x21, ((w - 1) << 4) | (h - 1)); return this; }
  text(s: string) { for (const ch of ascii(s)) this.bytes.push(ch.charCodeAt(0)); return this; }
  line(s = '') { return this.text(s).feed(1); }
  feed(n = 1) { for (let i = 0; i < n; i++) this.bytes.push(0x0a); return this; }
  rule(width: number, ch = '-') { return this.line(ch.repeat(width)); }
  /** CODE128 barcode with human readable text below. */
  barcode128(data: string) {
    const d = ascii(data);
    this.bytes.push(0x1d, 0x68, 60); // height
    this.bytes.push(0x1d, 0x77, 2); // module width
    this.bytes.push(0x1d, 0x48, 2); // HRI below
    this.bytes.push(0x1d, 0x6b, 73, d.length + 2, 0x7b, 0x42);
    for (const ch of d) this.bytes.push(ch.charCodeAt(0));
    return this.feed(1);
  }
  /** Pulse the cash drawer on pin 2. */
  openDrawer() { this.bytes.push(0x1b, 0x70, 0x00, 0x19, 0xfa); return this; }
  cut() { this.bytes.push(0x1d, 0x56, 0x42, 0x03); return this; }
  build(): Uint8Array { return Uint8Array.from(this.bytes); }
}

export function drawerKickBytes(): Uint8Array {
  return new EscPos().init().openDrawer().build();
}

export function receiptToEscPos(r: ReceiptData, opts: { openDrawer?: boolean } = {}): Uint8Array {
  const W = columns(r.paperWidth);
  const p = new EscPos().init();
  p.align('center').bold(true).size(2, 2).line(r.shopName).size(1, 1).bold(false);
  for (const l of r.addressLines ?? []) p.line(l);
  if (r.phone) p.line(`Tel: ${r.phone}`);
  if (r.taxId) p.line(`VAT Reg: ${r.taxId}`);
  for (const l of r.headerLines ?? []) p.line(l);
  if (r.title) p.feed(1).bold(true).line(r.title).bold(false);
  if (r.copyLabel) p.line(`*** ${r.copyLabel} ***`);
  p.align('left').rule(W);
  p.line(padRow(`Bill: ${r.number}`, fmtDate(r.date), W));
  p.line(padRow(`Cashier: ${r.cashierName ?? ''}`, `${r.branchName ?? ''} ${r.terminalCode ?? ''}`.trim(), W));
  if (r.customerName) p.line(`Customer: ${r.customerName}${r.customerCode ? ' (' + r.customerCode + ')' : ''}`);
  p.rule(W);
  for (const l of r.lines) {
    for (const nl of wrap(l.name, W)) p.line(nl);
    const qty = l.weighed ? `${l.qty.toFixed(3)}${l.unit ?? 'kg'}` : String(l.qty);
    p.line(padRow(`  ${qty} x ${formatAmount(l.unitPrice)}`, formatAmount(l.total + (l.discount ?? 0)), W));
    if (l.discount) p.line(padRow('  Discount', '-' + formatAmount(l.discount), W));
  }
  p.rule(W);
  p.line(padRow('Sub total', formatAmount(r.subtotal), W));
  if (r.discountTotal) p.line(padRow('Discount', '-' + formatAmount(r.discountTotal), W));
  if (r.taxTotal) p.line(padRow(r.taxInclusive ? 'VAT (included)' : 'VAT', formatAmount(r.taxTotal), W));
  if (r.rounding) p.line(padRow('Rounding', formatAmount(r.rounding), W));
  p.bold(true).size(1, 2).line(padRow('TOTAL', `${r.currency ?? ''} ${formatAmount(r.total)}`.trim(), W)).size(1, 1).bold(false);
  for (const pay of r.payments) p.line(padRow(paymentLabel(pay.method), formatAmount(pay.amount), W));
  if (r.change) p.bold(true).line(padRow('Change', formatAmount(r.change), W)).bold(false);
  if (r.pointsEarned || r.pointsRedeemed || r.pointsBalance != null) {
    p.rule(W);
    if (r.pointsEarned) p.line(padRow('Points earned', String(r.pointsEarned), W));
    if (r.pointsRedeemed) p.line(padRow('Points redeemed', String(r.pointsRedeemed), W));
    if (r.pointsBalance != null) p.line(padRow('Points balance', String(r.pointsBalance), W));
  }
  p.rule(W).align('center');
  p.line(`Items: ${r.lines.length}`);
  for (const l of r.footerLines ?? []) p.line(l);
  if (r.showBarcode !== false) p.barcode128(r.number);
  p.feed(3).cut();
  if (opts.openDrawer) p.openDrawer();
  return p.build();
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/** HTML receipt for printing through a system printer driver (Unicode safe). */
export function receiptToHtml(r: ReceiptData, opts: { logoUrl?: string } = {}): string {
  const width = r.paperWidth === 58 ? '48mm' : '72mm';
  const row = (l: string, rt: string, cls = '') =>
    `<div class="row ${cls}"><span>${esc(l)}</span><span>${esc(rt)}</span></div>`;
  const items = r.lines
    .map((l) => {
      const qty = l.weighed ? `${l.qty.toFixed(3)} ${l.unit ?? 'kg'}` : String(l.qty);
      return `<div class="item"><div>${esc(l.name)}</div>${row(`${qty} x ${formatAmount(l.unitPrice)}`, formatAmount(l.total + (l.discount ?? 0)))}${
        l.discount ? row('Discount', '-' + formatAmount(l.discount)) : ''
      }</div>`;
    })
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  @page { margin: 0; size: ${r.paperWidth === 58 ? '58mm' : '80mm'} auto; }
  body { margin: 0; font-family: 'Noto Sans Sinhala','Noto Sans Tamil','Courier New',monospace; font-size: 12px; color:#000; }
  .r { width: ${width}; padding: 2mm 3mm; }
  .c { text-align: center; } .b { font-weight: 700; } .big { font-size: 16px; }
  .row { display: flex; justify-content: space-between; gap: 4px; }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
  .item { margin-bottom: 2px; } img.logo { max-width: 60%; }
  </style></head><body><div class="r">
  <div class="c">${opts.logoUrl ? `<img class="logo" src="${esc(opts.logoUrl)}"><br>` : ''}
  <div class="b big">${esc(r.shopName)}</div>
  ${(r.addressLines ?? []).map((l) => `<div>${esc(l)}</div>`).join('')}
  ${r.phone ? `<div>Tel: ${esc(r.phone)}</div>` : ''}${r.taxId ? `<div>VAT Reg: ${esc(r.taxId)}</div>` : ''}
  ${(r.headerLines ?? []).map((l) => `<div>${esc(l)}</div>`).join('')}
  ${r.title ? `<div class="b">${esc(r.title)}</div>` : ''}${r.copyLabel ? `<div>*** ${esc(r.copyLabel)} ***</div>` : ''}
  </div><hr>
  ${row(`Bill: ${r.number}`, fmtDate(r.date))}
  ${row(`Cashier: ${r.cashierName ?? ''}`, `${r.branchName ?? ''} ${r.terminalCode ?? ''}`)}
  ${r.customerName ? `<div>Customer: ${esc(r.customerName)}</div>` : ''}<hr>
  ${items}<hr>
  ${row('Sub total', formatAmount(r.subtotal))}
  ${r.discountTotal ? row('Discount', '-' + formatAmount(r.discountTotal)) : ''}
  ${r.taxTotal ? row(r.taxInclusive ? 'VAT (included)' : 'VAT', formatAmount(r.taxTotal)) : ''}
  ${r.rounding ? row('Rounding', formatAmount(r.rounding)) : ''}
  ${row('TOTAL', `${r.currency ?? ''} ${formatAmount(r.total)}`, 'b big')}
  ${r.payments.map((p) => row(paymentLabel(p.method), formatAmount(p.amount))).join('')}
  ${r.change ? row('Change', formatAmount(r.change), 'b') : ''}
  ${r.pointsEarned ? row('Points earned', String(r.pointsEarned)) : ''}
  ${r.pointsRedeemed ? row('Points redeemed', String(r.pointsRedeemed)) : ''}
  ${r.pointsBalance != null ? row('Points balance', String(r.pointsBalance)) : ''}
  <hr><div class="c">Items: ${r.lines.length}</div>
  ${(r.footerLines ?? []).map((l) => `<div class="c">${esc(l)}</div>`).join('')}
  </div></body></html>`;
}
