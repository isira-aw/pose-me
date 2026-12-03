/** Money and quantity helpers. Amounts are rounded to 2 dp, weights to 3 dp. */

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

/** Round a cash total to the nearest step, e.g. 0.5 or 1. Step 0 disables it. */
export function roundCash(amount: number, step: number): number {
  if (!step || step <= 0) return round2(amount);
  return round2(Math.round(amount / step) * step);
}

export function toNumber(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && v !== null && 'toNumber' in v) {
    return (v as { toNumber(): number }).toNumber();
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function formatMoney(amount: number, currency = 'LKR', locale = 'en-LK'): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatAmount(amount: number): string {
  return amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatQty(qty: number, weighed = false): string {
  return weighed ? qty.toFixed(3) : String(round3(qty));
}
