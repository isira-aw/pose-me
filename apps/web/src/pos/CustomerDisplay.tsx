import { useEffect, useState } from 'react';
import { DisplayState, onCustomerDisplay } from '../lib/printing';
import { money, qty } from '../lib/format';

/** Second screen facing the customer. Opened from the till. */
export function CustomerDisplay() {
  const [s, setS] = useState<DisplayState | null>(null);
  useEffect(() => onCustomerDisplay(setS), []);
  const brand = (() => {
    try {
      return JSON.parse(localStorage.getItem('pos.settings') ?? '{}').brand?.shopName ?? '';
    } catch {
      return '';
    }
  })();
  return (
    <div className="flex h-full flex-col bg-slate-900 text-white">
      <div className="bg-brand px-8 py-5 text-3xl font-bold">{s?.shopName || brand || 'Welcome'}</div>
      <div className="flex-1 overflow-hidden px-8 py-4">
        {s?.lines.slice(-12).map((l, i) => (
          <div key={i} className="flex justify-between border-b border-slate-700 py-2 text-2xl">
            <span className="truncate pr-4">
              {l.name} <span className="text-slate-400">× {qty(l.qty)}</span>
            </span>
            <span className="num">{money(l.total)}</span>
          </div>
        ))}
        {!s?.lines.length && !s?.change && <div className="mt-32 text-center text-4xl text-slate-400">Welcome!</div>}
      </div>
      <div className="num bg-slate-800 px-8 py-6">
        <div className="flex justify-between text-5xl font-extrabold">
          <span>Total</span>
          <span>Rs {money(s?.total ?? 0)}</span>
        </div>
        {s?.change !== undefined && s.change > 0 && (
          <div className="mt-3 flex justify-between text-4xl font-bold text-emerald-400">
            <span>Change</span>
            <span>Rs {money(s.change)}</span>
          </div>
        )}
        {s?.message && <div className="mt-3 text-center text-3xl text-slate-300">{s.message}</div>}
      </div>
    </div>
  );
}
