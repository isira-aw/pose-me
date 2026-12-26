/** Server-side check of the price and tax rate a till sent for a sale line. */
import { round2 } from './money';

export interface ListedProduct {
  /** Price at this branch. */
  sellPrice: number;
  taxRate: number;
  /** Price is typed at the till, so any price is accepted. */
  openPrice: boolean;
  packs: { packQty: number; packPrice: number | null }[];
}

export function isListedPrice(unitPrice: number, p: ListedProduct): boolean {
  if (p.openPrice) return true;
  const allowed = [p.sellPrice, ...p.packs.filter((k) => k.packPrice && k.packQty > 0).map((k) => round2(k.packPrice! / k.packQty))];
  return allowed.some((a) => Math.abs(a - unitPrice) <= 0.005);
}

export interface LineCheck {
  /** The cashier changed the price: a manager must approve. */
  needsApproval: boolean;
  /** The till's price is not on the price list and it did not report a change. */
  stalePrice: boolean;
  wrongTax: boolean;
}

export function checkSaleLine(line: { unitPrice: number; originalPrice?: number; taxRate: number }, p: ListedProduct): LineCheck {
  const declared = line.originalPrice !== undefined && Math.abs(line.originalPrice - line.unitPrice) > 0.001;
  return {
    needsApproval: !p.openPrice && declared,
    stalePrice: !declared && !isListedPrice(line.unitPrice, p),
    wrongTax: Math.abs(line.taxRate - p.taxRate) > 0.001,
  };
}
