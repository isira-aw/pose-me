/** Barcode helpers: EAN check digits, in-store weighing scale barcodes. */

export function ean13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = Number(first12[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

export function isValidEan8(code: string): boolean {
  if (!/^\d{8}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(code[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(code[7]);
}

/**
 * Make an internal EAN-13 for products without a maker barcode.
 * Prefix 2xx is reserved for in-store use, so it never clashes with real products.
 */
export function makeInternalEan13(prefix: string, sequence: number): string {
  const body = (prefix + String(sequence).padStart(12 - prefix.length, '0')).slice(0, 12);
  return body + ean13CheckDigit(body);
}

export interface ScaleBarcodeConfig {
  enabled: boolean;
  /** Barcode prefixes printed by the shop's scales, e.g. ["20","21","22"]. */
  prefixes: string[];
  /** Digits for the item (PLU) code after the prefix. */
  itemCodeLength: number;
  /** Digits for the embedded value. */
  valueLength: number;
  /** Whether the embedded value is a weight or a total price. */
  valueType: 'WEIGHT' | 'PRICE';
  /** Decimal places in the value: 3 for grams to kg, 2 for cents. */
  valueDecimals: number;
}

export const DEFAULT_SCALE_CONFIG: ScaleBarcodeConfig = {
  enabled: true,
  prefixes: ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'],
  itemCodeLength: 5,
  valueLength: 5,
  valueType: 'WEIGHT',
  valueDecimals: 3,
};

export interface ParsedScaleBarcode {
  itemCode: string;
  weight?: number;
  price?: number;
}

/** Returns the PLU and weight or price if the code came from a shop scale. */
export function parseScaleBarcode(code: string, cfg: ScaleBarcodeConfig): ParsedScaleBarcode | null {
  if (!cfg.enabled || !/^\d{13}$/.test(code)) return null;
  const prefix = cfg.prefixes.find((p) => code.startsWith(p));
  if (!prefix) return null;
  const start = prefix.length;
  const itemCode = code.slice(start, start + cfg.itemCodeLength);
  const rawValue = code.slice(start + cfg.itemCodeLength, start + cfg.itemCodeLength + cfg.valueLength);
  if (itemCode.length !== cfg.itemCodeLength || rawValue.length !== cfg.valueLength) return null;
  const value = Number(rawValue) / Math.pow(10, cfg.valueDecimals);
  return cfg.valueType === 'WEIGHT' ? { itemCode, weight: value } : { itemCode, price: value };
}

/**
 * Detects a hardware barcode scanner that types like a keyboard (USB HID
 * "keyboard wedge"). Scanners type a whole code in well under 50 ms per key
 * and finish with Enter. People type much slower, so timing tells them apart.
 */
export class ScannerInputDetector {
  private buffer = '';
  private last = 0;
  constructor(
    private onScan: (code: string) => void,
    private opts: { maxGapMs?: number; minLength?: number } = {},
  ) {}

  /** Feed every keydown. Returns true when the key was part of a scan and should be swallowed. */
  handleKey(key: string, timeStamp: number): boolean {
    const maxGap = this.opts.maxGapMs ?? 35;
    const minLen = this.opts.minLength ?? 4;
    const gap = timeStamp - this.last;
    this.last = timeStamp;
    if (key === 'Enter') {
      const code = this.buffer;
      this.buffer = '';
      if (code.length >= minLen && gap <= maxGap * 4) {
        this.onScan(code);
        return true;
      }
      return false;
    }
    if (key.length !== 1) return false;
    if (gap > maxGap) this.buffer = '';
    this.buffer += key;
    return this.buffer.length > 1;
  }
}
