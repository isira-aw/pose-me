import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { computeCart, CreateSaleInput, ReceiptData, ScannerInputDetector, SalePaymentInput } from '@pos/shared';
import { api, ApiError, errorMessage, NetworkError } from '../lib/api';
import { useSession } from '../lib/session';
import { lookupCode, nextBillNumber, PosProduct, searchProducts, useCatalog, useSaleQueue } from '../lib/offline';
import { bridge, kickDrawer, printReceipt, updateCustomerDisplay } from '../lib/printing';
import { money, qty as fmtQty, uuid } from '../lib/format';
import { Badge, Button, cx, Modal, toast } from '../components/ui';
import { NumberPrompt } from './Keypad';
import { CartLine, requestApproval, useCart, useTill } from './store';
import { ApprovalHost, BillsModal, CashMoveModal, CloseShiftModal, CustomerModal, DiscountModal, HeldModal, PaymentModal, QueueModal, ReturnModal } from './modals';

type Prompt =
  | { kind: 'qty'; line: CartLine }
  | { kind: 'price'; line: CartLine }
  | { kind: 'weight'; product: PosProduct }
  | { kind: 'openPrice'; product: PosProduct; qty: number }
  | null;

type Panel = 'pay' | 'customer' | 'discount' | 'held' | 'return' | 'cash' | 'close' | 'bills' | 'queue' | 'search' | null;

export function PosScreen() {
  const nav = useNavigate();
  const { user, terminal } = useSession();
  const { settings, hardware, shift } = useTill();
  const catalog = useCatalog((s) => s.catalog);
  const catalogStale = useCatalog((s) => s.stale);
  const queue = useSaleQueue((s) => s.items);
  const cart = useCart();
  const [code, setCode] = useState('');
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [searchText, setSearchText] = useState('');
  const [lastSale, setLastSale] = useState<{ number: string; total: number; paid: number; change: number; offline: boolean } | null>(null);
  const [online, setOnline] = useState(true);
  const [category, setCategory] = useState<string | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const can = (p: string) => !!user?.permissions.includes(p);

  const totals = useMemo(
    () =>
      computeCart({
        lines: cart.lines.map((l) => ({ ...l })),
        promotions: catalog?.promotions ?? [],
        cartDiscount: cart.cartDiscount,
        taxInclusive: settings.tax.pricesIncludeTax,
        cashRounding: settings.sales.cashRounding,
        branchId: terminal?.branchId,
      }),
    [cart.lines, cart.cartDiscount, catalog, settings, terminal],
  );

  // Customer-facing display mirrors the basket.
  useEffect(() => {
    updateCustomerDisplay({
      shopName: settings.brand.shopName,
      lines: totals.lines.map((l) => ({ name: l.name, qty: l.qty, total: l.net })),
      total: totals.total,
      ...(lastSale && !cart.lines.length ? { paid: lastSale.paid, change: lastSale.change, total: lastSale.total, message: 'Thank you!' } : {}),
    });
  }, [totals, settings, lastSale, cart.lines.length]);

  // Online indicator
  useEffect(() => {
    const ping = () => api('GET', '/health', undefined, { timeoutMs: 4000 }).then(() => setOnline(true)).catch((e) => setOnline(!(e instanceof NetworkError)));
    ping();
    const t = setInterval(ping, 10_000);
    return () => clearInterval(t);
  }, []);

  const focusScan = useCallback(() => setTimeout(() => scanRef.current?.focus(), 30), []);
  useEffect(() => {
    if (!panel && !prompt) focusScan();
  }, [panel, prompt, focusScan]);

  const addProduct = useCallback(
    (p: PosProduct, mult = 1) => {
      setLastSale(null);
      if (p.isWeighed) return setPrompt({ kind: 'weight', product: p });
      if (p.openPrice) return setPrompt({ kind: 'openPrice', product: p, qty: mult });
      cart.add({ product: p, qty: 1, unitPrice: p.sellPrice, barcode: p.barcodes[0]?.barcode ?? p.sku, fromScale: false }, mult);
    },
    [cart],
  );

  const handleCode = useCallback(
    (raw: string) => {
      let text = raw.trim();
      if (!text || !catalog) return;
      let mult = 1;
      const m = text.match(/^(\d+(?:\.\d+)?)\*(.+)$/); // "3*4791234567890" sells 3
      if (m) {
        mult = Number(m[1]);
        text = m[2];
      }
      const r = lookupCode(text, catalog, settings.scale);
      if (r) {
        setLastSale(null);
        if (r.product.openPrice && !r.fromScale) return setPrompt({ kind: 'openPrice', product: r.product, qty: r.qty * mult });
        if (r.product.isWeighed && !r.fromScale) return setPrompt({ kind: 'weight', product: r.product });
        cart.add(r, mult);
        return;
      }
      if (/^\d{6,}$/.test(text)) {
        toast.error(`Barcode ${text} not found`);
        return;
      }
      setSearchText(text);
      setPanel('search');
    },
    [catalog, settings.scale, cart],
  );

  // Hardware scanners type fast and end with Enter. Catch them even when the
  // scan box does not have focus (but not while a dialog is open).
  useEffect(() => {
    const det = new ScannerInputDetector((c) => handleCode(c));
    const h = (e: KeyboardEvent) => {
      if (panel || prompt) return;
      const el = document.activeElement as HTMLElement | null;
      if (el === scanRef.current) return;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (det.handleKey(e.key, e.timeStamp)) e.preventDefault();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [handleCode, panel, prompt]);

  const selected = cart.lines.find((l) => l.key === cart.selected) ?? null;

  // Keyboard shortcuts
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (panel || prompt) return;
      const map: Record<string, () => void> = {
        F2: () => selected && setPrompt({ kind: 'qty', line: selected }),
        F3: () => selected && setPrompt({ kind: 'price', line: selected }),
        F4: () => cart.lines.length && setPanel('discount'),
        F5: () => setPanel('customer'),
        F6: () => holdCart(),
        F7: () => setPanel('held'),
        F8: () => setPanel('return'),
        F9: () => cart.lines.length && setPanel('pay'),
        F12: () => cart.lines.length && setPanel('pay'),
        Delete: () => selected && cart.remove(selected.key),
      };
      const fn = map[e.key];
      if (fn) {
        e.preventDefault();
        fn();
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const i = cart.lines.findIndex((l) => l.key === cart.selected);
        const next = cart.lines[Math.max(0, Math.min(cart.lines.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)))];
        if (next) cart.select(next.key);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  async function holdCart() {
    if (!cart.lines.length) return;
    try {
      await api('POST', '/sales/held', { label: cart.customer?.name ?? null, cart: { lines: cart.lines, customer: cart.customer, cartDiscount: cart.cartDiscount } });
      cart.clear();
      toast.ok('Bill put on hold');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  /** Approvals the server will ask for, gathered before sending the sale. */
  async function gatherApprovals(payments: SalePaymentInput[]): Promise<Record<string, string> | null> {
    const needs: { perm: string; reason: string }[] = [];
    const cashier = user?.role === 'CASHIER';
    if (cart.lines.some((l) => !l.openPrice && Math.abs(l.unitPrice - l.originalPrice) > 0.001) && (cashier || !can('sales:price_override'))) {
      needs.push({ perm: 'sales:price_override', reason: 'Price change' });
    }
    if (totals.manualDiscount > 0) {
      const pct = totals.subtotal ? (totals.manualDiscount / totals.subtotal) * 100 : 0;
      if ((cashier && pct > settings.sales.maxCashierDiscountPercent + 0.001) || !can('sales:discount')) needs.push({ perm: 'sales:discount', reason: `Discount ${pct.toFixed(1)}%` });
    }
    if (payments.some((p) => p.method === 'CREDIT') && (cashier || !can('customers:credit'))) needs.push({ perm: 'customers:credit', reason: `Credit sale to ${cart.customer?.name}` });
    const tokens: Record<string, string> = {};
    for (const n of needs) {
      const t = await requestApproval(n.perm, n.reason);
      if (!t) return null;
      tokens[n.perm] = t;
    }
    return tokens;
  }

  function localReceipt(body: CreateSaleInput, change: number): ReceiptData {
    return {
      shopName: settings.brand.shopName,
      addressLines: settings.brand.addressLines,
      phone: settings.brand.phone,
      taxId: settings.brand.taxId,
      headerLines: settings.receipt.headerLines,
      footerLines: [...settings.receipt.footerLines, '(Saved offline)'],
      branchName: terminal?.branchName,
      terminalCode: terminal?.code,
      cashierName: user?.fullName,
      number: body.number!,
      date: new Date(),
      customerName: cart.customer?.name,
      lines: totals.lines.map((l) => ({ name: l.name, qty: l.qty, unitPrice: l.unitPrice, total: l.net, discount: l.discount || undefined, weighed: l.isWeighed, unit: cart.lines.find((x) => x.key === l.key)?.unit })),
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      taxTotal: totals.taxTotal,
      taxInclusive: settings.tax.pricesIncludeTax,
      total: body.payments.some((p) => p.method === 'CASH') ? totals.cashTotal : totals.total,
      rounding: body.payments.some((p) => p.method === 'CASH') ? totals.roundingAdjustment : 0,
      payments: body.payments,
      change,
      currency: settings.locale.currencySymbol,
      paperWidth: settings.receipt.paperWidth,
      showBarcode: settings.receipt.showBarcode,
    };
  }

  async function completeSale(payments: SalePaymentInput[], print: boolean): Promise<boolean> {
    const tokens = await gatherApprovals(payments);
    if (!tokens) return false;
    const hasCash = payments.some((p) => p.method === 'CASH');
    const payable = hasCash ? totals.cashTotal : totals.total;
    const paid = payments.reduce((a, p) => a + p.amount, 0);
    const change = Math.round((paid - payable) * 100) / 100;
    const body: CreateSaleInput = {
      id: uuid(),
      number: nextBillNumber(terminal!.branchCode ?? 'B', terminal!.code),
      shiftId: shift?.id,
      customerId: cart.customer?.id ?? null,
      lines: totals.lines.map((l) => ({
        productId: l.productId,
        barcode: cart.lines.find((x) => x.key === l.key)?.barcode,
        name: l.name,
        qty: l.qty,
        unitPrice: l.unitPrice,
        originalPrice: l.originalPrice ?? l.unitPrice,
        taxRate: l.taxRate,
        categoryId: l.categoryId,
        isWeighed: l.isWeighed,
        manualDiscount: l.manualDiscount,
        promotionId: l.promotionId,
      })),
      cartDiscount: cart.cartDiscount,
      payments,
      clientTotal: totals.total,
      overrideTokens: tokens,
      createdAt: new Date().toISOString(),
    };
    let receipt: ReceiptData;
    let offline = false;
    let saleId: string | undefined;
    try {
      const sale = await api<{ id: string; number: string }>('POST', '/sales', body, { timeoutMs: 15000 });
      saleId = sale.id;
      receipt = await api<ReceiptData>('GET', `/sales/${sale.id}/receipt`).catch(() => localReceipt({ ...body, number: sale.number }, change));
    } catch (e) {
      if (e instanceof NetworkError) {
        await useSaleQueue.getState().add(body);
        receipt = localReceipt(body, change);
        offline = true;
        toast.info('Server not reachable. Sale saved on this till and will be sent automatically.');
      } else {
        // The price list on this till may be out of date.
        if (e instanceof ApiError && e.status === 409) void useCatalog.getState().load(true);
        toast.error(errorMessage(e));
        return false;
      }
    }
    try {
      if (print) await printReceipt(receipt, hardware, { openDrawer: hasCash, saleId: offline ? undefined : saleId });
      else if (hasCash) await kickDrawer(hardware);
    } catch (e) {
      toast.error(`Sale saved, but printing failed: ${errorMessage(e)}`);
    }
    setLastSale({ number: receipt.number, total: receipt.total, paid, change, offline });
    cart.clear();
    return true;
  }

  const quickProducts = useMemo(() => {
    if (!catalog) return [];
    if (category) return catalog.products.filter((p) => p.categoryId === category).slice(0, 60);
    return catalog.products.filter((p) => p.showOnPos).slice(0, 60);
  }, [catalog, category]);
  const quickCats = catalog?.categories.filter((c) => c.showOnPos) ?? [];

  return (
    <div className="pos flex h-full flex-col bg-slate-100">
      {/* Top bar */}
      <header className="flex items-center gap-3 bg-slate-900 px-4 py-2 text-white">
        <div className="font-bold">{settings.brand.shopName}</div>
        <div className="text-sm text-slate-300">
          {terminal?.branchName} · {terminal?.name} · {user?.fullName} · Shift {shift?.number}
        </div>
        <div className="ml-auto flex items-center gap-2 text-sm">
          {!online && <Badge tone="red">Offline</Badge>}
          {catalogStale && <Badge tone="amber">Saved price list</Badge>}
          {queue.length > 0 && (
            <button onClick={() => setPanel('queue')}>
              <Badge tone="amber">{queue.length} sale(s) waiting to send</Badge>
            </button>
          )}
          <Clock />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Basket */}
        <section className="flex min-w-0 flex-[3] flex-col rounded-xl bg-white shadow-sm">
          <div className="flex gap-2 border-b p-3">
            <input
              ref={scanRef}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleCode(code);
                  setCode('');
                }
              }}
              placeholder="Scan barcode, or type name / code and press Enter  (3*code sells 3)"
              className="flex-1 rounded-lg border-2 border-slate-300 px-4 py-3 text-lg outline-none focus:border-brand"
              autoFocus
            />
            <Button size="lg" variant="secondary" onClick={() => { setSearchText(code); setPanel('search'); setCode(''); }}>
              Search
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {lastSale && !cart.lines.length ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <div className="text-slate-500">Bill {lastSale.number} {lastSale.offline && <Badge tone="amber">saved offline</Badge>}</div>
                <div className="text-xl">Total Rs {money(lastSale.total)} · Paid Rs {money(lastSale.paid)}</div>
                <div className="num text-6xl font-extrabold text-emerald-600">Change Rs {money(lastSale.change)}</div>
                <div className="mt-2 text-sm text-slate-400">Scan the next item to start a new bill</div>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Price</th>
                    <th className="px-3 py-2 text-right">Discount</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {totals.lines.map((l, i) => (
                    <tr key={l.key} onClick={() => cart.select(l.key)} className={cx('cursor-pointer border-t', cart.selected === l.key ? 'bg-brand/10' : 'hover:bg-slate-50')}>
                      <td className="px-3 py-2 text-slate-400">{i + 1}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium">{l.name}</div>
                        {l.promotionName && <div className="text-xs text-emerald-700">{l.promotionName}</div>}
                        {Math.abs(l.unitPrice - (l.originalPrice ?? l.unitPrice)) > 0.001 && <div className="text-xs text-amber-700">Price changed from {money(l.originalPrice!)}</div>}
                      </td>
                      <td className="num px-3 py-2 text-right">{fmtQty(l.qty, l.isWeighed)}</td>
                      <td className="num px-3 py-2 text-right">{money(l.unitPrice)}</td>
                      <td className="num px-3 py-2 text-right text-emerald-700">{l.discount ? `-${money(l.discount)}` : ''}</td>
                      <td className="num px-3 py-2 text-right font-semibold">{money(l.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!cart.lines.length && !lastSale && <div className="py-20 text-center text-slate-400">Basket is empty. Scan an item to begin.</div>}
          </div>
          {/* Line actions */}
          <div className="grid grid-cols-6 gap-2 border-t p-2">
            <Button variant="secondary" size="lg" disabled={!selected} onClick={() => selected && cart.setQty(selected.key, selected.qty + 1)}>+1</Button>
            <Button variant="secondary" size="lg" disabled={!selected || selected.qty <= 1} onClick={() => selected && cart.setQty(selected.key, selected.qty - 1)}>-1</Button>
            <Button variant="secondary" size="lg" disabled={!selected} onClick={() => selected && setPrompt({ kind: 'qty', line: selected })}>Qty F2</Button>
            <Button variant="secondary" size="lg" disabled={!selected} onClick={() => selected && setPrompt({ kind: 'price', line: selected })}>Price F3</Button>
            <Button variant="secondary" size="lg" disabled={!cart.lines.length} onClick={() => setPanel('discount')}>Discount F4</Button>
            <Button variant="danger" size="lg" disabled={!selected} onClick={() => selected && cart.remove(selected.key)}>Remove</Button>
          </div>
        </section>

        {/* Totals and actions */}
        <section className="flex w-[420px] shrink-0 flex-col gap-3">
          <div className="rounded-xl bg-white p-3 shadow-sm">
            <button className="flex w-full items-center justify-between rounded-lg border border-dashed border-slate-300 px-3 py-2 text-left hover:bg-slate-50" onClick={() => setPanel('customer')}>
              {cart.customer ? (
                <div>
                  <div className="font-semibold">{cart.customer.name}</div>
                  <div className="text-xs text-slate-500">
                    {cart.customer.code} · {cart.customer.points} points{cart.customer.tier ? ` · ${cart.customer.tier}` : ''}
                    {cart.customer.balance > 0 ? ` · owes ${money(cart.customer.balance)}` : ''}
                  </div>
                </div>
              ) : (
                <span className="text-slate-500">Add customer (F5)</span>
              )}
              {cart.customer && (
                <span className="text-sm text-red-600" onClick={(e) => { e.stopPropagation(); cart.setCustomer(null); }}>Remove</span>
              )}
            </button>
            <div className="num mt-3 space-y-1 text-sm">
              <Row label={`Items (${cart.lines.length})`} value={money(totals.subtotal)} />
              {totals.discountTotal > 0 && <Row label="Discounts" value={`-${money(totals.discountTotal)}`} className="text-emerald-700" />}
              <Row label={settings.tax.pricesIncludeTax ? `${settings.tax.label} included` : settings.tax.label} value={money(totals.taxTotal)} className="text-slate-500" />
            </div>
            <div className="num mt-2 flex items-baseline justify-between border-t pt-2">
              <span className="text-lg font-semibold">Total</span>
              <span className="text-4xl font-extrabold">{settings.locale.currencySymbol} {money(totals.total)}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button size="xl" variant="success" className="col-span-2 h-16 text-xl" disabled={!cart.lines.length} onClick={() => setPanel('pay')}>
              Pay (F12)
            </Button>
            <Button size="lg" variant="secondary" disabled={!cart.lines.length} onClick={holdCart}>Hold F6</Button>
            <Button size="lg" variant="secondary" onClick={() => setPanel('held')}>Recall F7</Button>
            {can('returns:create') && <Button size="lg" variant="secondary" onClick={() => setPanel('return')}>Return F8</Button>}
            <Button size="lg" variant="secondary" onClick={() => setPanel('bills')}>Bills / reprint</Button>
            <Button size="lg" variant="secondary" disabled={!cart.lines.length} onClick={async () => { if (confirm('Clear this bill?')) cart.clear(); }}>Clear bill</Button>
            <Button size="lg" variant="secondary" onClick={() => kickDrawer(hardware).catch((e) => toast.error(errorMessage(e)))} disabled={!can('cash:pay_in_out') && !can('sales:create')}>
              Open drawer
            </Button>
          </div>

          {/* Quick keys for loose items */}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-xl bg-white p-2 shadow-sm">
            <div className="mb-2 flex flex-wrap gap-1">
              <button onClick={() => setCategory(null)} className={cx('rounded-full px-3 py-1 text-xs font-semibold', !category ? 'bg-slate-800 text-white' : 'bg-slate-100')}>Quick items</button>
              {quickCats.map((c) => (
                <button key={c.id} onClick={() => setCategory(c.id)} className={cx('rounded-full px-3 py-1 text-xs font-semibold', category === c.id ? 'bg-slate-800 text-white' : 'bg-slate-100')}>
                  {c.name}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {quickProducts.map((p) => (
                <button key={p.id} onClick={() => addProduct(p)} className="rounded-lg border border-slate-200 p-2 text-left hover:border-brand hover:bg-brand/5">
                  <div className="line-clamp-2 text-xs font-semibold">{p.name}</div>
                  <div className="num mt-1 text-xs text-slate-500">
                    {money(p.sellPrice)}
                    {p.isWeighed ? `/${p.unit}` : ''}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 text-xs">
            {can('cash:pay_in_out') && <Button size="sm" variant="ghost" onClick={() => setPanel('cash')}>Cash in/out</Button>}
            <Button size="sm" variant="ghost" onClick={() => api<{ status: string }>('POST', '/attendance/clock').then((r) => toast.ok(r.status === 'IN' ? 'Clocked in' : 'Clocked out')).catch((e) => toast.error(errorMessage(e)))}>Clock in/out</Button>
            {bridge()?.openCustomerDisplay ? (
              <Button size="sm" variant="ghost" onClick={() => bridge()!.openCustomerDisplay!()}>Customer screen</Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => window.open('#/display', 'customer-display', 'popup')}>Customer screen</Button>
            )}
            {can('cash:close_shift') && <Button size="sm" variant="ghost" onClick={() => setPanel('close')}>Close shift</Button>}
            <Button size="sm" variant="ghost" onClick={() => useCatalog.getState().load(true).then(() => toast.ok('Price list reloaded'))}>Reload prices</Button>
            <Button size="sm" variant="ghost" onClick={() => { if (cart.lines.length && !confirm('The open bill stays on this till. Lock?')) return; useSession.getState().logout(); }}>Lock</Button>
            {can('dashboard:view') && <Button size="sm" variant="ghost" onClick={() => nav('/admin')}>Back office</Button>}
          </div>
        </section>
      </div>

      {/* Prompts */}
      {prompt?.kind === 'qty' && (
        <NumberPrompt title={`Quantity: ${prompt.line.name}`} initial={String(prompt.line.qty)} allowDecimal={prompt.line.isWeighed} onClose={() => setPrompt(null)} onSubmit={(n) => { if (n > 0) cart.setQty(prompt.line.key, n); setPrompt(null); }} />
      )}
      {prompt?.kind === 'price' && (
        <NumberPrompt
          title={`Price: ${prompt.line.name}`}
          initial={String(prompt.line.unitPrice)}
          suffix={prompt.line.openPrice ? undefined : `Shelf price ${money(prompt.line.originalPrice)}. A manager approves price changes at payment.`}
          onClose={() => setPrompt(null)}
          onSubmit={(n) => { cart.setPrice(prompt.line.key, n); setPrompt(null); }}
        />
      )}
      {prompt?.kind === 'weight' && (
        <NumberPrompt
          title={`Weight in ${prompt.product.unit}: ${prompt.product.name}`}
          suffix={`Rs ${money(prompt.product.sellPrice)} per ${prompt.product.unit}`}
          onClose={() => setPrompt(null)}
          onSubmit={(n) => {
            if (n > 0) cart.add({ product: prompt.product, qty: n, unitPrice: prompt.product.sellPrice, barcode: prompt.product.pluCode ?? prompt.product.sku, fromScale: true });
            setPrompt(null);
          }}
        />
      )}
      {prompt?.kind === 'openPrice' && (
        <NumberPrompt
          title={`Enter price: ${prompt.product.name}`}
          onClose={() => setPrompt(null)}
          onSubmit={(n) => {
            if (n > 0) cart.add({ product: prompt.product, qty: 1, unitPrice: n, barcode: prompt.product.sku, fromScale: true }, prompt.qty);
            setPrompt(null);
          }}
        />
      )}

      {panel === 'search' && (
        <SearchModal
          initial={searchText}
          onClose={() => setPanel(null)}
          onPick={(p) => {
            setPanel(null);
            addProduct(p);
          }}
        />
      )}
      {panel === 'pay' && <PaymentModal totals={totals} onClose={() => setPanel(null)} onComplete={async (pays, print) => { const ok = await completeSale(pays, print); if (ok) setPanel(null); return ok; }} />}
      {panel === 'customer' && <CustomerModal onClose={() => setPanel(null)} />}
      {panel === 'discount' && <DiscountModal selected={selected} onClose={() => setPanel(null)} />}
      {panel === 'held' && <HeldModal onClose={() => setPanel(null)} />}
      {panel === 'return' && <ReturnModal onClose={() => setPanel(null)} />}
      {panel === 'cash' && <CashMoveModal onClose={() => setPanel(null)} />}
      {panel === 'close' && <CloseShiftModal onClose={() => setPanel(null)} />}
      {panel === 'bills' && <BillsModal onClose={() => setPanel(null)} />}
      {panel === 'queue' && <QueueModal onClose={() => setPanel(null)} />}
      <ApprovalHost />
    </div>
  );
}

function Row({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cx('flex justify-between', className)}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return <span className="num text-slate-300">{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>;
}

function SearchModal({ initial, onClose, onPick }: { initial: string; onClose: () => void; onPick: (p: PosProduct) => void }) {
  const catalog = useCatalog((s) => s.catalog);
  const [text, setText] = useState(initial);
  const [i, setI] = useState(0);
  const results = useMemo(() => (catalog ? searchProducts(catalog, text) : []), [catalog, text]);
  return (
    <Modal title="Find item" onClose={onClose} size="lg">
      <input
        autoFocus
        value={text}
        onChange={(e) => { setText(e.target.value); setI(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setI(Math.min(results.length - 1, i + 1));
          if (e.key === 'ArrowUp') setI(Math.max(0, i - 1));
          if (e.key === 'Enter' && results[i]) onPick(results[i]);
        }}
        placeholder="Type part of the name, SKU or PLU"
        className="mb-3 w-full rounded-lg border-2 border-slate-300 px-4 py-3 text-lg outline-none focus:border-brand"
      />
      <div className="max-h-[55vh] overflow-y-auto">
        {results.map((p, idx) => (
          <button key={p.id} onClick={() => onPick(p)} className={cx('flex w-full items-center justify-between border-b px-3 py-2 text-left', idx === i ? 'bg-brand/10' : 'hover:bg-slate-50')}>
            <div>
              <div className="font-medium">{p.name}</div>
              <div className="text-xs text-slate-500">
                {p.sku} {p.pluCode ? `· PLU ${p.pluCode}` : ''} {p.barcodes[0] ? `· ${p.barcodes[0].barcode}` : ''}
              </div>
            </div>
            <div className="num font-semibold">
              {money(p.sellPrice)}
              {p.isWeighed ? `/${p.unit}` : ''}
            </div>
          </button>
        ))}
        {text && !results.length && <p className="py-6 text-center text-slate-500">No matching items</p>}
      </div>
    </Modal>
  );
}
