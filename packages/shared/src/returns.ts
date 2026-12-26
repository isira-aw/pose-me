import { round3 } from './money';

/**
 * Joins repeated entries for one bill line, so the "how much can still be
 * returned" check always sees the full quantity asked for.
 */
export function mergeReturnLines<T extends { saleLineId: string; qty: number; restock?: boolean }>(
  lines: T[],
): { saleLineId: string; qty: number; restock: boolean }[] {
  const out = new Map<string, { saleLineId: string; qty: number; restock: boolean }>();
  for (const l of lines) {
    const restock = l.restock !== false;
    // Restocked and written-off quantities of the same line stay separate.
    const key = `${l.saleLineId.toLowerCase()}:${restock}`;
    const hit = out.get(key);
    if (hit) hit.qty = round3(hit.qty + l.qty);
    else out.set(key, { saleLineId: l.saleLineId.toLowerCase(), qty: l.qty, restock });
  }
  return [...out.values()];
}
