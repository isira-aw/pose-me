import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CartTotals, ManualDiscount, PaymentMethod, paymentLabel, ReceiptData, round2, SalePaymentInput } from '@pos/shared';
import { api, errorMessage, qs } from '../lib/api';
import { useSession } from '../lib/session';
import { useSaleQueue } from '../lib/offline';
import { browserPrint, kickDrawer, printReceipt } from '../lib/printing';
import { dateTime, money, qty as fmtQty, uuid } from '../lib/format';
import { Badge, Button, Check, cx, Field, Input, Modal, Select, Spinner, toast } from '../components/ui';
import { Keypad, PinPad } from './Keypad';
import { CartCustomer, CartLine, requestApproval, useApproval, useCart, useTill } from './store';

// ---------- Manager approval ----------

export function ApprovalHost() {
  const { req, set } = useApproval();
  const [managerId, setManagerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const users = useQuery({
    queryKey: ['terminal-users'],
    queryFn: () => api<{ id: string; fullName: string; role: string; username: string }[]>('GET', '/auth/terminal-users', undefined, { token: null }),
    enabled: !!req,
  });
  if (!req) return null;
  const managers = (users.data ?? []).filter((u) => u.role !== 'CASHIER');
  const done = (t: string | null) => {
    req.resolve(t);
    set(null);
    setErr(null);
  };
  const submit = async (pin: string) => {
    const m = managers.find((x) => x.id === managerId);
    if (!m) return setErr('Choose the approving manager');
    setBusy(true);
    try {
      const r = await api<{ overrideToken: string; approverName: string }>('POST', '/auth/override', { username: m.username, secret: pin, permission: req.permission });
      toast.ok(`Approved by ${r.approverName}`);
      done(r.overrideToken);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Manager approval needed" onClose={() => done(null)} size="md">
      <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{req.reason}</p>
      <div className="flex gap-4">
        <div className="flex-1 space-y-2">
          {managers.map((m) => (
            <button key={m.id} onClick={() => setManagerId(m.id)} className={cx('w-full rounded-lg border-2 px-3 py-2 text-left', managerId === m.id ? 'border-brand bg-brand/5' : 'border-slate-200')}>
              <div className="font-medium">{m.fullName}</div>
              <div className="text-xs text-slate-500">{m.role.replace('_', ' ').toLowerCase()}</div>
            </button>
          ))}
          {users.isLoading && <Spinner />}
        </div>
        <PinPad onSubmit={submit} busy={busy} error={err} />
      </div>
    </Modal>
  );
}

// ---------- Payment ----------

/** Likely notes a customer hands over: the amount rounded up to common steps. */
function cashSuggestions(due: number): number[] {
  const out = new Set<number>();
  for (const step of [100, 500, 1000, 5000, 10000]) {
    const v = Math.ceil(due / step) * step;
    if (v > due) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

export function PaymentModal({ totals, onClose, onComplete }: { totals: CartTotals; onClose: () => void; onComplete: (p: SalePaymentInput[], print: boolean) => Promise<boolean> }) {
  const settings = useTill((s) => s.settings);
  const customer = useCart((s) => s.customer);
  const [payments, setPayments] = useState<SalePaymentInput[]>([]);
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [print, setPrint] = useState(settings.sales.printReceiptByDefault);
  const [busy, setBusy] = useState(false);

  const hasCash = method === 'CASH' || payments.some((p) => p.method === 'CASH');
  const due = hasCash ? totals.cashTotal : totals.total;
  const paid = round2(payments.reduce((a, p) => a + p.amount, 0));
  const remaining = round2(Math.max(0, due - paid));
  const change = round2(Math.max(0, paid - due));
  const methods = settings.sales.paymentMethods.filter((m) => (m === 'LOYALTY' ? settings.loyalty.enabled && !!customer : m === 'CREDIT' ? !!customer : true)) as PaymentMethod[];
  const maxLoyalty = customer ? round2(customer.points * settings.loyalty.pointValue) : 0;

  useEffect(() => setAmount(remaining ? String(remaining) : ''), [remaining, method]);

  const add = (amt?: number) => {
    const a = round2(amt ?? Number(amount));
    if (!(a > 0)) return;
    if (method !== 'CASH' && a > remaining + 0.001) return toast.error('Only cash can be more than the amount due');
    if (method === 'LOYALTY') {
      if (a > maxLoyalty) return toast.error(`Customer has points worth ${money(maxLoyalty)}`);
      if (a / settings.loyalty.pointValue < settings.loyalty.minRedeemPoints) return toast.error(`Minimum ${settings.loyalty.minRedeemPoints} points`);
    }
    if ((method === 'CARD' || method === 'VOUCHER') && method === 'VOUCHER' && !reference) return toast.error('Enter the voucher number');
    setPayments([...payments, { method, amount: a, reference: reference || undefined }]);
    setReference('');
    return [...payments, { method, amount: a }];
  };

  const finish = async (list = payments) => {
    const p = round2(list.reduce((a, x) => a + x.amount, 0));
    const d = list.some((x) => x.method === 'CASH') ? totals.cashTotal : totals.total;
    if (p + 0.001 < d) return toast.error(`Still due Rs ${money(d - p)}`);
    setBusy(true);
    try {
      await onComplete(list, print);
    } finally {
      setBusy(false);
    }
  };

  /** One tap: pay this note (or exact) in cash and finish. */
  const quickCash = (amt: number) => {
    const list = [...payments, { method: 'CASH' as const, amount: amt }];
    setPayments(list);
    void finish(list);
  };

  return (
    <Modal title="Payment" onClose={onClose} size="lg">
      <div className="flex gap-5">
        <div className="flex-1">
          <div className="num mb-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-slate-100 p-2">
              <div className="text-xs text-slate-500">Total</div>
              <div className="text-2xl font-bold">{money(due)}</div>
            </div>
            <div className="rounded-lg bg-slate-100 p-2">
              <div className="text-xs text-slate-500">Paid</div>
              <div className="text-2xl font-bold">{money(paid)}</div>
            </div>
            <div className={cx('rounded-lg p-2', change > 0 ? 'bg-emerald-100' : 'bg-amber-50')}>
              <div className="text-xs text-slate-500">{change > 0 ? 'Change' : 'Remaining'}</div>
              <div className="text-2xl font-bold">{money(change > 0 ? change : remaining)}</div>
            </div>
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {methods.map((m) => (
              <Button key={m} variant={method === m ? 'primary' : 'secondary'} onClick={() => setMethod(m)}>
                {paymentLabel(m)}
              </Button>
            ))}
          </div>
          {method === 'CASH' && remaining > 0 && (
            <div className="mb-3 grid grid-cols-3 gap-2">
              <Button size="lg" variant="success" loading={busy} onClick={() => quickCash(remaining)}>
                Exact {money(remaining)}
              </Button>
              {cashSuggestions(remaining).map((n) => (
                  <Button key={n} size="lg" variant="secondary" loading={busy} onClick={() => quickCash(n)}>
                    Rs {n.toLocaleString()}
                  </Button>
                ))}
            </div>
          )}
          {method === 'LOYALTY' && <p className="mb-2 text-sm text-slate-600">{customer?.points} points available (worth Rs {money(maxLoyalty)})</p>}
          {method === 'CREDIT' && customer && (
            <p className="mb-2 text-sm text-slate-600">
              Owes Rs {money(customer.balance)} of Rs {money(customer.creditLimit)} limit. A manager approves credit sales.
            </p>
          )}
          {(method === 'CARD' || method === 'QR' || method === 'VOUCHER' || method === 'BANK') && (
            <Field label={method === 'VOUCHER' ? 'Voucher number' : 'Approval / reference number (optional)'} className="mb-2">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </Field>
          )}
          <div className="space-y-1">
            {payments.map((p, i) => (
              <div key={i} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span>
                  {paymentLabel(p.method)} {p.reference && <span className="text-slate-500">({p.reference})</span>}
                </span>
                <span className="num flex items-center gap-3">
                  {money(p.amount)}
                  <button className="text-red-600" onClick={() => setPayments(payments.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </span>
              </div>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between">
            <Check label="Print receipt" checked={print} onChange={setPrint} />
            <Button size="xl" variant="success" loading={busy} disabled={paid + 0.001 < due} onClick={() => finish()}>
              Complete sale
            </Button>
          </div>
        </div>
        <div className="w-72">
          <Keypad value={amount} onChange={setAmount} />
          <Button size="lg" className="mt-2 w-full" disabled={!(Number(amount) > 0) || (remaining <= 0 && method !== 'CASH')} onClick={() => add()}>
            Add {paymentLabel(method)} payment
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- Customer ----------

export function CustomerModal({ onClose }: { onClose: () => void }) {
  const setCustomer = useCart((s) => s.setCustomer);
  const user = useSession((s) => s.user)!;
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['pos-customers', search],
    queryFn: () => api<{ rows: (CartCustomer & { balance: string | number; creditLimit: string | number })[] }>('GET', '/customers' + qs({ search, pageSize: 20 })),
    enabled: search.length >= 2,
  });
  const pick = (c: CartCustomer & { balance: string | number; creditLimit: string | number }) => {
    setCustomer({ ...c, balance: Number(c.balance), creditLimit: Number(c.creditLimit) });
    onClose();
  };
  const create = async () => {
    setBusy(true);
    try {
      const c = await api<CartCustomer & { balance: number; creditLimit: number }>('POST', '/customers', { name, phone: phone || null });
      pick(c);
      toast.ok(`Customer ${c.code} registered`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Customer" onClose={onClose} size="md">
      {!adding ? (
        <>
          <Input autoFocus placeholder="Phone number, name or loyalty card number" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="mt-3 max-h-80 overflow-y-auto">
            {q.data?.rows.map((c) => (
              <button key={c.id} onClick={() => pick(c)} className="flex w-full justify-between border-b px-2 py-2 text-left hover:bg-slate-50">
                <div>
                  <div className="font-medium">{c.name}</div>
                  <div className="text-xs text-slate-500">
                    {c.code} · {c.phone}
                  </div>
                </div>
                <div className="text-right text-xs">
                  <div>{c.points} pts</div>
                  {Number(c.balance) > 0 && <div className="text-red-600">owes {money(c.balance)}</div>}
                </div>
              </button>
            ))}
            {q.isFetching && <Spinner />}
          </div>
          {user.permissions.includes('customers:create') && (
            <Button className="mt-3" variant="secondary" onClick={() => { setAdding(true); setPhone(/^\d+$/.test(search) ? search : ''); setName(/^\d+$/.test(search) ? '' : search); }}>
              Register new customer
            </Button>
          )}
        </>
      ) : (
        <div className="space-y-3">
          <Field label="Name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Mobile number">
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAdding(false)}>
              Back
            </Button>
            <Button loading={busy} disabled={!name} onClick={create}>
              Save customer
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- Discount ----------

export function DiscountModal({ selected, onClose }: { selected: CartLine | null; onClose: () => void }) {
  const cart = useCart();
  const settings = useTill((s) => s.settings);
  const [scope, setScope] = useState<'line' | 'bill'>(selected ? 'line' : 'bill');
  const [type, setType] = useState<ManualDiscount['type']>('PERCENT');
  const [v, setV] = useState('');
  const apply = () => {
    const d = Number(v) > 0 ? { type, value: Number(v) } : null;
    if (scope === 'line' && selected) {
      if (!selected.allowDiscount && d) return toast.error('This item cannot be discounted');
      cart.setLineDiscount(selected.key, d);
    } else cart.setCartDiscount(d);
    onClose();
  };
  return (
    <Modal title="Discount" onClose={onClose} size="sm">
      <div className="mb-3 grid grid-cols-2 gap-2">
        <Button variant={scope === 'line' ? 'primary' : 'secondary'} disabled={!selected} onClick={() => setScope('line')}>
          This item
        </Button>
        <Button variant={scope === 'bill' ? 'primary' : 'secondary'} onClick={() => setScope('bill')}>
          Whole bill
        </Button>
        <Button variant={type === 'PERCENT' ? 'primary' : 'secondary'} onClick={() => setType('PERCENT')}>
          Percent %
        </Button>
        <Button variant={type === 'AMOUNT' ? 'primary' : 'secondary'} onClick={() => setType('AMOUNT')}>
          Amount Rs
        </Button>
      </div>
      {scope === 'line' && selected && <p className="mb-2 text-sm text-slate-600">{selected.name}</p>}
      <Keypad value={v} onChange={setV} onEnter={apply} />
      <p className="mt-2 text-center text-xs text-slate-500">Over {settings.sales.maxCashierDiscountPercent}% needs a manager PIN at payment. Enter 0 to remove.</p>
    </Modal>
  );
}

// ---------- Held bills ----------

export function HeldModal({ onClose }: { onClose: () => void }) {
  const load = useCart((s) => s.load);
  const hasLines = useCart((s) => s.lines.length > 0);
  const q = useQuery({ queryKey: ['held'], queryFn: () => api<{ id: string; label: string | null; cashierName: string; createdAt: string; cart: { lines: CartLine[]; customer: CartCustomer | null; cartDiscount: ManualDiscount | null } }[]>('GET', '/sales/held') });
  const recall = async (id: string) => {
    if (hasLines) return toast.error('Finish or hold the current bill first');
    try {
      const h = await api<{ cart: { lines: CartLine[]; customer: CartCustomer | null; cartDiscount: ManualDiscount | null } }>('DELETE', `/sales/held/${id}`);
      load(h.cart);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal title="Held bills" onClose={onClose} size="md">
      {q.isLoading && <Spinner />}
      {q.data?.length === 0 && <p className="text-sm text-slate-500">No bills on hold.</p>}
      {q.data?.map((h) => (
        <button key={h.id} onClick={() => recall(h.id)} className="flex w-full justify-between border-b px-2 py-3 text-left hover:bg-slate-50">
          <div>
            <div className="font-medium">{h.label || `${h.cart.lines.length} items`}</div>
            <div className="text-xs text-slate-500">
              {h.cashierName} · {dateTime(h.createdAt)}
            </div>
          </div>
          <div className="text-sm">{h.cart.lines.length} items</div>
        </button>
      ))}
    </Modal>
  );
}

// ---------- Returns ----------

interface SaleDetail {
  id: string;
  number: string;
  createdAt: string;
  total: string;
  status: string;
  customerId: string | null;
  customer: { name: string } | null;
  lines: { id: string; name: string; qty: string; returnedQty: string; lineTotal: string; unitPrice: string }[];
  payments: { method: string; amount: string }[];
}

export function ReturnModal({ onClose }: { onClose: () => void }) {
  const { settings, shift, hardware } = useTill();
  const user = useSession((s) => s.user)!;
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [busy, setBusy] = useState(false);

  const find = async () => {
    try {
      const s = await api<SaleDetail>('GET', `/sales/by-number/${encodeURIComponent(number.trim())}`);
      setSale(s);
      setQtys({});
      setRestock(Object.fromEntries(s.lines.map((l) => [l.id, true])));
      setMethod(s.payments.some((p) => p.method === 'CREDIT') ? 'CREDIT' : 'CASH');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const lines = sale?.lines.map((l) => ({ ...l, remaining: Number(l.qty) - Number(l.returnedQty), q: Number(qtys[l.id] || 0) })) ?? [];
  const total = round2(lines.reduce((a, l) => a + (l.q ? (Number(l.lineTotal) * l.q) / Number(l.qty) : 0), 0));

  const submit = async () => {
    if (!sale) return;
    const picked = lines.filter((l) => l.q > 0);
    if (!picked.length) return toast.error('Enter the quantity being returned');
    if (picked.some((l) => l.q > l.remaining + 0.0005)) return toast.error('Quantity is more than was bought');
    if (reason.trim().length < 2) return toast.error('Enter a reason');
    const tokens: Record<string, string> = {};
    const ageDays = (Date.now() - new Date(sale.createdAt).getTime()) / 86_400_000;
    const needApproval = total > settings.sales.refundApprovalLimit || !user.permissions.includes('returns:approve') || (settings.sales.returnWindowDays > 0 && ageDays > settings.sales.returnWindowDays);
    if (needApproval && (user.role === 'CASHIER' || !user.permissions.includes('returns:approve'))) {
      const t = await requestApproval('returns:approve', `Refund Rs ${money(total)} on bill ${sale.number}`);
      if (!t) return;
      tokens['returns:approve'] = t;
    }
    setBusy(true);
    try {
      const r = await api<{ id: string; number: string }>('POST', '/sales/returns', {
        id: uuid(),
        originalSaleId: sale.id,
        lines: picked.map((l) => ({ saleLineId: l.id, qty: l.q, restock: restock[l.id] })),
        refundMethod: method,
        reason,
        shiftId: shift?.id,
        overrideTokens: tokens,
      });
      const receipt = await api<ReceiptData>('GET', `/sales/returns/${r.id}/receipt`);
      await printReceipt(receipt, hardware, { openDrawer: method === 'CASH', returnId: r.id }).catch((e) => toast.error(`Printing failed: ${errorMessage(e)}`));
      toast.ok(`Return ${r.number}: refund Rs ${money(total)} by ${paymentLabel(method)}`);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Return / refund" onClose={onClose} size="lg">
      <div className="mb-3 flex gap-2">
        <Input autoFocus placeholder="Scan the barcode on the receipt or type the bill number" value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && find()} />
        <Button onClick={find}>Find bill</Button>
      </div>
      {sale && (
        <>
          <div className="mb-2 text-sm text-slate-600">
            Bill {sale.number} · {dateTime(sale.createdAt)} · Rs {money(sale.total)} {sale.customer && `· ${sale.customer.name}`}{' '}
            {sale.status !== 'COMPLETED' && <Badge tone="red">{sale.status}</Badge>}
          </div>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Item</th>
                <th className="text-right">Bought</th>
                <th className="text-right">Can return</th>
                <th className="w-28 text-right">Return qty</th>
                <th className="text-center">Back to shelf</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="border-t">
                  <td className="py-2">{l.name}</td>
                  <td className="num text-right">{fmtQty(l.qty)}</td>
                  <td className="num text-right">{fmtQty(l.remaining)}</td>
                  <td className="text-right">
                    <Input className="w-24 text-right" disabled={l.remaining <= 0} value={qtys[l.id] ?? ''} onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })} placeholder="0" />
                  </td>
                  <td className="text-center">
                    <input type="checkbox" className="h-4 w-4" checked={restock[l.id] ?? true} onChange={(e) => setRestock({ ...restock, [l.id]: e.target.checked })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field label="Reason">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Damaged, expired, wrong item..." />
            </Field>
            <Field label="Refund by">
              <Select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                <option value="CASH">Cash from drawer</option>
                <option value="CARD">Card reversal</option>
                {sale.customerId && <option value="CREDIT">Customer credit account</option>}
              </Select>
            </Field>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <div className="num text-2xl font-bold">Refund Rs {money(total)}</div>
            <Button size="lg" variant="danger" loading={busy} disabled={!total || sale.status !== 'COMPLETED'} onClick={submit}>
              Complete return
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------- Cash in / out ----------

export function CashMoveModal({ onClose }: { onClose: () => void }) {
  const { shift, hardware } = useTill();
  const user = useSession((s) => s.user)!;
  const [type, setType] = useState<'PAY_IN' | 'PAY_OUT' | 'DROP'>('DROP');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(Number(amount) > 0) || reason.length < 2) return toast.error('Enter amount and reason');
    const tokens: Record<string, string> = {};
    if (user.role === 'CASHIER') {
      const t = await requestApproval('cash:pay_in_out', `${type.replace('_', ' ').toLowerCase()} Rs ${money(Number(amount))}`);
      if (!t) return;
      tokens['cash:pay_in_out'] = t;
    }
    setBusy(true);
    try {
      await api('POST', '/cash/movements', { shiftId: shift!.id, type, amount: Number(amount), reason, overrideTokens: tokens });
      await kickDrawer(hardware).catch(() => {});
      toast.ok('Recorded');
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Cash in / out" onClose={onClose} size="md">
      <div className="flex gap-4">
        <div className="flex-1 space-y-3">
          <div className="grid gap-2">
            <Button variant={type === 'DROP' ? 'primary' : 'secondary'} onClick={() => setType('DROP')}>Cash pickup to safe</Button>
            <Button variant={type === 'PAY_OUT' ? 'primary' : 'secondary'} onClick={() => setType('PAY_OUT')}>Pay out (petty cash)</Button>
            <Button variant={type === 'PAY_IN' ? 'primary' : 'secondary'} onClick={() => setType('PAY_IN')}>Pay in (add change)</Button>
          </div>
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button className="w-full" size="lg" loading={busy} onClick={submit}>
            Save
          </Button>
        </div>
        <div className="w-64">
          <Keypad value={amount} onChange={setAmount} />
        </div>
      </div>
    </Modal>
  );
}

// ---------- Close shift ----------

const DENOMS = [5000, 2000, 1000, 500, 100, 50, 20, 10, 5, 2, 1];

interface ShiftSummary {
  salesCount: number;
  voidCount: number;
  returnCount: number;
  grossSales: number;
  returnsTotal: number;
  netSales: number;
  byMethod: Record<string, number | null>;
  openingFloat: number;
  expectedCash: number | null;
  cashRefunds: number;
  payIns: number;
  payOuts: number;
  drops: number;
  cashExpenses: number;
}

export function CloseShiftModal({ onClose }: { onClose: () => void }) {
  const { shift, settings } = useTill();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ summary: ShiftSummary; variance: number; counted: number } | null>(null);
  const counted = useMemo(() => DENOMS.reduce((a, d) => a + d * (Number(counts[d]) || 0), 0), [counts]);
  const qc = useQueryClient();

  const close = async () => {
    if (!confirm(`Close shift with Rs ${money(counted)} counted?`)) return;
    setBusy(true);
    try {
      const r = await api<{ summary: ShiftSummary; variance: number }>('POST', `/cash/shifts/${shift!.id}/close`, {
        countedCash: counted,
        denominations: Object.fromEntries(Object.entries(counts).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])),
        note,
      });
      setResult({ ...r, counted });
      qc.clear();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const finish = () => {
    useTill.getState().setShift(null);
    useSession.getState().logout();
  };
  const printZ = () => {
    if (!result) return;
    const s = result.summary;
    const row = (a: string, b: string | number) => `<tr><td>${a}</td><td style="text-align:right">${typeof b === 'number' ? money(b) : b}</td></tr>`;
    void browserPrint(`<html><body style="font-family:monospace;font-size:12px;width:72mm"><h3 style="text-align:center">${settings.brand.shopName}<br>SHIFT REPORT (Z)</h3>
      <p>Shift ${shift?.number}<br>${dateTime(new Date())}</p><table style="width:100%">
      ${row('Bills', String(s.salesCount))}${row('Voids', String(s.voidCount))}${row('Returns', String(s.returnCount))}
      ${row('Gross sales', s.grossSales)}${row('Returns', s.returnsTotal)}${row('Net sales', s.netSales)}
      ${Object.entries(s.byMethod).map(([m, v]) => row(paymentLabel(m), v ?? 0)).join('')}
      ${row('Opening float', s.openingFloat)}${row('Cash refunds', s.cashRefunds)}${row('Pay ins', s.payIns)}${row('Pay outs', s.payOuts)}${row('Pickups', s.drops)}${row('Cash expenses', s.cashExpenses)}
      ${row('Expected cash', s.expectedCash ?? 0)}${row('Counted cash', result.counted)}${row('Difference', result.variance)}</table></body></html>`);
  };

  if (result) {
    return (
      <Modal title="Shift closed" onClose={finish} size="md" footer={<><Button variant="secondary" onClick={printZ}>Print Z report</Button><Button onClick={finish}>Sign out</Button></>}>
        <div className="num space-y-1 text-sm">
          <Line a="Bills" b={String(result.summary.salesCount)} />
          <Line a="Net sales" b={money(result.summary.netSales)} />
          {Object.entries(result.summary.byMethod).map(([m, v]) => (
            <Line key={m} a={paymentLabel(m)} b={money(v ?? 0)} />
          ))}
          <Line a="Expected cash" b={money(result.summary.expectedCash)} />
          <Line a="Counted cash" b={money(result.counted)} />
          <div className={cx('mt-2 rounded-lg p-3 text-center text-xl font-bold', Math.abs(result.variance) < 0.01 ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800')}>
            {Math.abs(result.variance) < 0.01 ? 'Cash balanced' : result.variance > 0 ? `Over by Rs ${money(result.variance)}` : `Short by Rs ${money(-result.variance)}`}
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={`Close shift ${shift?.number}`} onClose={onClose} size="md">
      <p className="mb-3 text-sm text-slate-600">Count every note and coin in the drawer.{settings.shifts.blindClose && ' The expected amount is shown after you close.'}</p>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        {DENOMS.map((d) => (
          <label key={d} className="flex items-center gap-2">
            <span className="num w-16 text-right text-sm font-semibold">{d.toLocaleString()} ×</span>
            <Input className="w-20" inputMode="numeric" value={counts[d] ?? ''} onChange={(e) => setCounts({ ...counts, [d]: e.target.value.replace(/\D/g, '') })} />
            <span className="num text-sm text-slate-500">{money(d * (Number(counts[d]) || 0))}</span>
          </label>
        ))}
      </div>
      <Field label="Note (optional)" className="mt-3">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="mt-4 flex items-center justify-between">
        <div className="num text-2xl font-bold">Counted Rs {money(counted)}</div>
        <Button size="lg" loading={busy} onClick={close}>
          Close shift
        </Button>
      </div>
    </Modal>
  );
}

function Line({ a, b }: { a: string; b: string }) {
  return (
    <div className="flex justify-between border-b border-slate-100 py-1">
      <span>{a}</span>
      <span>{b}</span>
    </div>
  );
}

// ---------- Bills on this shift ----------

export function BillsModal({ onClose }: { onClose: () => void }) {
  const { shift, hardware } = useTill();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['shift-bills', shift?.id],
    queryFn: () => api<{ rows: { id: string; number: string; total: string; status: string; createdAt: string; customerName: string | null }[] }>('GET', '/sales' + qs({ shiftId: shift?.id, pageSize: 100 })),
  });
  const reprint = async (id: string) => {
    try {
      const r = await api<ReceiptData>('GET', `/sales/${id}/receipt?copy=true`);
      await printReceipt(r, hardware, { saleId: id });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const voidSale = async (id: string, number: string) => {
    const reason = prompt(`Reason for voiding ${number}?`);
    if (!reason) return;
    const t = await requestApproval('sales:void', `Void bill ${number}`);
    if (!t) return;
    try {
      await api('POST', `/sales/${id}/void`, { reason, overrideTokens: { 'sales:void': t } });
      toast.ok(`Bill ${number} voided. Return the cash to the customer.`);
      await kickDrawer(hardware).catch(() => {});
      void qc.invalidateQueries({ queryKey: ['shift-bills'] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal title="Bills this shift" onClose={onClose} size="lg">
      {q.isLoading && <Spinner />}
      <table className="w-full text-sm">
        <tbody>
          {q.data?.rows.map((s) => (
            <tr key={s.id} className="border-b">
              <td className="py-2">
                <div className="font-medium">{s.number}</div>
                <div className="text-xs text-slate-500">
                  {dateTime(s.createdAt)} {s.customerName && `· ${s.customerName}`}
                </div>
              </td>
              <td className="num text-right font-semibold">{money(s.total)}</td>
              <td className="text-center">{s.status === 'VOIDED' ? <Badge tone="red">Voided</Badge> : <Badge tone="green">Paid</Badge>}</td>
              <td className="space-x-1 text-right">
                <Button size="sm" variant="secondary" onClick={() => reprint(s.id)}>
                  Reprint
                </Button>
                {s.status === 'COMPLETED' && (
                  <Button size="sm" variant="danger" onClick={() => voidSale(s.id, s.number)}>
                    Void
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

// ---------- Offline queue ----------

export function QueueModal({ onClose }: { onClose: () => void }) {
  const { items, flush, retry, discard, flushing } = useSaleQueue();
  return (
    <Modal title="Sales waiting to send" onClose={onClose} size="md" footer={<Button loading={flushing} onClick={() => flush()}>Send now</Button>}>
      <p className="mb-3 text-sm text-slate-600">These sales were made while the server could not be reached. They are kept safely on this till and sent automatically.</p>
      {items.map((it) => (
        <div key={it.body.id} className="flex items-center justify-between border-b py-2 text-sm">
          <div>
            <div className="font-medium">{it.body.number}</div>
            <div className="text-xs text-slate-500">{dateTime(it.queuedAt)}</div>
            {it.rejected && <div className="text-xs text-red-600">Refused by server: {it.rejected}</div>}
            {!it.rejected && it.lastError && <div className="text-xs text-amber-600">Will try again: {it.lastError}</div>}
          </div>
          <div className="flex items-center gap-2">
            <span className="num">{money(it.body.clientTotal ?? 0)}</span>
            {it.rejected && (
              <Button size="sm" disabled={flushing} onClick={() => retry(it.body.id)}>
                Retry
              </Button>
            )}
            {it.rejected && (
              <Button size="sm" variant="danger" onClick={() => confirm('Remove this sale from the till? Write it down first.') && discard(it.body.id)}>
                Remove
              </Button>
            )}
          </div>
        </div>
      ))}
    </Modal>
  );
}
