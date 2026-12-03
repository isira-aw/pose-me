import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { money } from '../lib/format';
import { Input, useDebounced } from './ui';

export interface ProductRow {
  id: string;
  sku: string;
  name: string;
  unit: string;
  isWeighed: boolean;
  sellPrice: string;
  costPrice: string;
  mrp: string | null;
  stock: number;
  barcodes: string[];
  categoryName: string | null;
  categoryId: string | null;
  isActive: boolean;
  reorderLevel: string;
}

/** Type or scan to find a product, then pick it. Enter picks an exact barcode match. */
export function ProductPicker({ onPick, branchId, placeholder = 'Scan or search a product to add' }: { onPick: (p: ProductRow) => void; branchId?: string; placeholder?: string }) {
  const [text, setText] = useState('');
  const s = useDebounced(text, 200);
  const q = useQuery({
    queryKey: ['picker', s, branchId],
    queryFn: () => api<{ rows: ProductRow[] }>('GET', '/catalog/products' + qs({ search: s, pageSize: 15, active: true, branchId })),
    enabled: s.length >= 2,
  });
  const pick = (p: ProductRow) => {
    onPick(p);
    setText('');
  };
  return (
    <div className="relative">
      <Input
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key !== 'Enter' || !text) return;
          e.preventDefault();
          const r = await api<{ rows: ProductRow[] }>('GET', '/catalog/products' + qs({ search: text, pageSize: 5, branchId }));
          const exact = r.rows.find((p) => p.barcodes.includes(text) || p.sku === text) ?? (r.rows.length === 1 ? r.rows[0] : undefined);
          if (exact) pick(exact);
        }}
      />
      {text.length >= 2 && q.data && q.data.rows.length > 0 && (
        <div className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border bg-white shadow-lg">
          {q.data.rows.map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p)} className="flex w-full justify-between border-b px-3 py-2 text-left text-sm hover:bg-slate-50">
              <span>
                <span className="font-medium">{p.name}</span> <span className="text-xs text-slate-500">{p.sku}</span>
              </span>
              <span className="num text-xs text-slate-500">
                stock {p.stock} · {money(p.sellPrice)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
