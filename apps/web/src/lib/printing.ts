/**
 * Receipt, label and cash drawer output for the till.
 *
 * Order of preference, per the till's hardware settings:
 *  1. Desktop till app (Electron) bridge: raw ESC/POS to network or USB
 *     printers, silent HTML printing to any installed printer.
 *  2. Server: raw ESC/POS to a network printer (works from any browser).
 *  3. Browser print dialog with an HTML receipt.
 */
import { drawerKickBytes, ReceiptData, receiptToEscPos, receiptToHtml, TerminalHardware, TerminalPrinterConfig } from '@pos/shared';
import JsBarcode from 'jsbarcode';
import { api } from './api';

export interface PosBridge {
  version: string;
  printRaw(target: TerminalPrinterConfig, data: number[]): Promise<void>;
  printHtml(target: TerminalPrinterConfig, html: string): Promise<void>;
  listPrinters(): Promise<{ name: string; isDefault: boolean }[]>;
  openCustomerDisplay?(): Promise<void>;
  serverUrl?(): Promise<string | null>;
}

declare global {
  interface Window {
    posBridge?: PosBridge;
  }
}

export const bridge = (): PosBridge | undefined => window.posBridge;

/** Prints HTML through the browser's own print dialog using a hidden frame. */
export function browserPrint(html: string): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    renderBarcodes(doc);
    setTimeout(() => {
      frame.contentWindow!.focus();
      frame.contentWindow!.print();
      setTimeout(() => {
        frame.remove();
        resolve();
      }, 1000);
    }, 250);
  });
}

/** Draws <svg data-barcode> placeholders produced by the label renderer. */
export function renderBarcodes(root: Document | HTMLElement) {
  root.querySelectorAll<SVGElement>('svg[data-barcode]').forEach((el) => {
    try {
      JsBarcode(el, el.dataset.barcode!, { format: el.dataset.format === 'EAN13' ? 'EAN13' : 'CODE128', displayValue: true, margin: 0, height: 40, fontSize: 12 });
    } catch {
      JsBarcode(el, el.dataset.barcode!, { format: 'CODE128', displayValue: true, margin: 0, height: 40, fontSize: 12 });
    }
  });
}

export async function printReceipt(receipt: ReceiptData, hw: TerminalHardware | null, opts: { openDrawer?: boolean; saleId?: string; returnId?: string } = {}) {
  const p = hw?.receiptPrinter ?? { mode: 'browser' as const };
  const openDrawer = !!opts.openDrawer && !!hw?.cashDrawer.enabled;
  if (p.paperWidth) receipt = { ...receipt, paperWidth: p.paperWidth };
  const b = bridge();
  if (p.mode === 'none') {
    if (openDrawer) await kickDrawer(hw);
    return;
  }
  if (b && (p.mode === 'network' || p.mode === 'system')) {
    if (p.language === 'html') {
      await b.printHtml(p, receiptToHtml(receipt));
      if (openDrawer) await kickDrawer(hw);
    } else {
      await b.printRaw(p, Array.from(receiptToEscPos(receipt, { openDrawer })));
    }
    return;
  }
  if (p.mode === 'network' && (opts.saleId || opts.returnId)) {
    if (opts.saleId) await api('POST', `/devices/print-receipt/${opts.saleId}`, { openDrawer, copy: receipt.copyLabel === 'REPRINT' });
    else await api('POST', `/devices/print-return/${opts.returnId}`, { openDrawer });
    return;
  }
  await browserPrint(receiptToHtml(receipt));
}

export async function kickDrawer(hw: TerminalHardware | null) {
  if (!hw?.cashDrawer.enabled) return;
  const b = bridge();
  if (b && hw.receiptPrinter.mode !== 'browser' && hw.receiptPrinter.mode !== 'none') {
    await b.printRaw(hw.receiptPrinter, Array.from(drawerKickBytes()));
  } else if (hw.receiptPrinter.mode === 'network') {
    await api('POST', '/devices/kick-drawer');
  }
}

/** Prints labels: on the till's label printer if it has one, else via the browser. */
export async function printLabels(items: { productId: string; copies: number }[], template: 'product' | 'shelf', hw: TerminalHardware | null, sheet = false) {
  const lp = hw?.labelPrinter;
  const b = bridge();
  if (lp && lp.mode !== 'none' && lp.mode !== 'browser' && lp.language !== 'html') {
    const lang = lp.language === 'zpl' ? 'zpl' : 'tspl';
    if (b) {
      const out = await api<{ content: string }>('POST', '/labels/render', { items, template, format: lang });
      await b.printRaw(lp, Array.from(new TextEncoder().encode(out.content)));
      return;
    }
    if (lp.mode === 'network') {
      await api('POST', '/labels/print', { items, template });
      return;
    }
  }
  const out = await api<{ content: string }>('POST', '/labels/render', { items, template, format: sheet ? 'html-sheet' : 'html' });
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0">${out.content}</body></html>`;
  if (b && lp && lp.mode === 'system') await b.printHtml(lp, html);
  else await browserPrint(html);
}

// ---------- Customer display ----------

export interface DisplayState {
  shopName: string;
  lines: { name: string; qty: number; total: number }[];
  total: number;
  paid?: number;
  change?: number;
  message?: string;
}

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('pos-customer-display') : null;
export function updateCustomerDisplay(s: DisplayState) {
  channel?.postMessage(s);
}
export function onCustomerDisplay(fn: (s: DisplayState) => void) {
  if (!channel) return () => {};
  const h = (e: MessageEvent) => fn(e.data);
  channel.addEventListener('message', h);
  return () => channel.removeEventListener('message', h);
}
