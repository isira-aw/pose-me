/**
 * Product and shelf label output for common label printers.
 *  - ZPL for Zebra and compatible printers
 *  - TSPL for TSC, Xprinter and most low cost label printers
 *  - HTML for any printer through the OS driver (A4 sticker sheets too)
 */
import { formatAmount } from './money';

export interface LabelTemplate {
  widthMm: number;
  heightMm: number;
  dpi: 203 | 300;
  gapMm?: number;
  showShopName: boolean;
  showPrice: boolean;
  showMrp: boolean;
  showBarcode: boolean;
  showDate?: boolean;
  /** For an A4 sheet in HTML mode. */
  sheetColumns?: number;
}

export interface LabelItem {
  name: string;
  barcode: string;
  price: number;
  mrp?: number | null;
  unit?: string;
  date?: string;
  copies: number;
}

export const DEFAULT_PRODUCT_LABEL: LabelTemplate = {
  widthMm: 50,
  heightMm: 25,
  dpi: 203,
  gapMm: 2,
  showShopName: true,
  showPrice: true,
  showMrp: true,
  showBarcode: true,
  sheetColumns: 4,
};

export const DEFAULT_SHELF_LABEL: LabelTemplate = {
  widthMm: 70,
  heightMm: 35,
  dpi: 203,
  gapMm: 2,
  showShopName: false,
  showPrice: true,
  showMrp: true,
  showBarcode: true,
  sheetColumns: 3,
};

const dots = (mm: number, dpi: number) => Math.round((mm / 25.4) * dpi);
const clean = (s: string) => s.replace(/[^\x20-\x7E]/g, '').replace(/[\^~"\\]/g, '');

function barcodeType(code: string): 'EAN13' | 'CODE128' {
  return /^\d{13}$/.test(code) ? 'EAN13' : 'CODE128';
}

export function labelsToZpl(items: LabelItem[], t: LabelTemplate, shopName = ''): string {
  const w = dots(t.widthMm, t.dpi);
  const h = dots(t.heightMm, t.dpi);
  const m = dots(1.5, t.dpi);
  const out: string[] = [];
  for (const it of items) {
    const z: string[] = ['^XA', '^CI28', `^PW${w}`, `^LL${h}`, '^LH0,0'];
    let y = m;
    if (t.showShopName && shopName) { z.push(`^FO${m},${y}^A0N,${dots(2.5, t.dpi)},${dots(2.5, t.dpi)}^FB${w - 2 * m},1,0,C^FD${clean(shopName)}^FS`); y += dots(3, t.dpi); }
    z.push(`^FO${m},${y}^A0N,${dots(3, t.dpi)},${dots(2.6, t.dpi)}^FB${w - 2 * m},2,0,L^FD${clean(it.name)}^FS`);
    y += dots(6.5, t.dpi);
    if (t.showPrice) {
      z.push(`^FO${m},${y}^A0N,${dots(4.5, t.dpi)},${dots(4, t.dpi)}^FDRs ${formatAmount(it.price)}${it.unit ? '/' + clean(it.unit) : ''}^FS`);
      if (t.showMrp && it.mrp && it.mrp > it.price) z.push(`^FO${Math.round(w * 0.6)},${y + 4}^A0N,${dots(2.5, t.dpi)},${dots(2.2, t.dpi)}^FDMRP ${formatAmount(it.mrp)}^FS`);
      y += dots(5.5, t.dpi);
    }
    if (t.showBarcode) {
      const bh = Math.max(dots(5, t.dpi), h - y - dots(4, t.dpi));
      z.push(barcodeType(it.barcode) === 'EAN13'
        ? `^FO${m * 3},${y}^BY2^BEN,${bh},Y,N^FD${it.barcode.slice(0, 12)}^FS`
        : `^FO${m * 3},${y}^BY2^BCN,${bh},Y,N,N^FD${clean(it.barcode)}^FS`);
    }
    if (t.showDate && it.date) z.push(`^FO${m},${h - dots(3, t.dpi)}^A0N,${dots(2, t.dpi)},${dots(2, t.dpi)}^FD${clean(it.date)}^FS`);
    z.push(`^PQ${Math.max(1, it.copies)}`, '^XZ');
    out.push(z.join('\n'));
  }
  return out.join('\n');
}

export function labelsToTspl(items: LabelItem[], t: LabelTemplate, shopName = ''): string {
  const w = dots(t.widthMm, t.dpi);
  const m = dots(1.5, t.dpi);
  const out: string[] = [];
  for (const it of items) {
    const s: string[] = [`SIZE ${t.widthMm} mm,${t.heightMm} mm`, `GAP ${t.gapMm ?? 2} mm,0 mm`, 'DIRECTION 1', 'CLS'];
    let y = m;
    if (t.showShopName && shopName) { s.push(`TEXT ${m},${y},"2",0,1,1,"${clean(shopName)}"`); y += dots(3, t.dpi); }
    s.push(`BLOCK ${m},${y},${w - 2 * m},${dots(6, t.dpi)},"2",0,1,1,"${clean(it.name)}"`);
    y += dots(6.5, t.dpi);
    if (t.showPrice) {
      s.push(`TEXT ${m},${y},"3",0,1,1,"Rs ${formatAmount(it.price)}${it.unit ? '/' + clean(it.unit) : ''}"`);
      if (t.showMrp && it.mrp && it.mrp > it.price) s.push(`TEXT ${Math.round(w * 0.6)},${y + 4},"1",0,1,1,"MRP ${formatAmount(it.mrp)}"`);
      y += dots(5.5, t.dpi);
    }
    if (t.showBarcode) {
      const type = barcodeType(it.barcode) === 'EAN13' ? 'EAN13' : '128';
      s.push(`BARCODE ${m * 3},${y},"${type}",${dots(6, t.dpi)},1,0,2,2,"${clean(it.barcode)}"`);
    }
    s.push(`PRINT 1,${Math.max(1, it.copies)}`);
    out.push(s.join('\r\n'));
  }
  return out.join('\r\n') + '\r\n';
}

/**
 * HTML labels. Barcodes are left as <svg data-barcode="..."> placeholders and
 * rendered in the browser with JsBarcode.
 */
export function labelsToHtml(items: LabelItem[], t: LabelTemplate, shopName = '', sheet = false): string {
  const cells: string[] = [];
  for (const it of items) {
    for (let i = 0; i < Math.max(1, it.copies); i++) {
      cells.push(`<div class="lbl">
        ${t.showShopName && shopName ? `<div class="shop">${shopName}</div>` : ''}
        <div class="name">${it.name.replace(/</g, '&lt;')}</div>
        ${t.showPrice ? `<div class="price">Rs ${formatAmount(it.price)}${it.unit ? '/' + it.unit : ''}${t.showMrp && it.mrp && it.mrp > it.price ? `<span class="mrp">MRP ${formatAmount(it.mrp)}</span>` : ''}</div>` : ''}
        ${t.showBarcode ? `<svg class="bc" data-barcode="${it.barcode}" data-format="${barcodeType(it.barcode)}"></svg>` : ''}
      </div>`);
    }
  }
  const page = sheet ? `@page { size: A4; margin: 8mm; }` : `@page { size: ${t.widthMm}mm ${t.heightMm}mm; margin: 0; }`;
  const grid = sheet ? `display:grid;grid-template-columns:repeat(${t.sheetColumns ?? 4}, ${t.widthMm}mm);gap:2mm;` : '';
  return `<style>${page}
  .sheet{${grid}} .lbl{width:${t.widthMm}mm;height:${t.heightMm}mm;box-sizing:border-box;padding:1mm 1.5mm;overflow:hidden;font-family:Arial,'Noto Sans Sinhala',sans-serif;${sheet ? 'border:1px dashed #bbb;' : 'page-break-after:always;'}}
  .shop{font-size:7pt;text-align:center;font-weight:700}.name{font-size:8pt;line-height:1.1;max-height:2.3em;overflow:hidden}
  .price{font-size:12pt;font-weight:700}.mrp{font-size:7pt;font-weight:400;margin-left:2mm;text-decoration:line-through}
  .bc{width:100%;height:${Math.max(8, t.heightMm - 16)}mm}</style><div class="sheet">${cells.join('')}</div>`;
}
