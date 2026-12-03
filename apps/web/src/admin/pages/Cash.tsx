import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { paymentLabel } from '@pos/shared';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { date, dateTime, money, toInputDate, daysAgo } from '../../lib/format';
import { Badge, Button, Field, Input, Modal, PageHeader, Select, toast } from '../../components/ui';
import { PagedTable } from '../../components/DataTable';
import { useBranchScope, useBranches } from '../AdminApp';
import { DateRange, endOfDay } from './Sales';

interface ShiftRow {
  id: string;
  number: string;
  userName: string;
  terminalCode: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  openingFloat: string;
  expectedCash: string | null;
  countedCash: string | null;
  variance: string | null;
}

export function ShiftsPage() {
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(7)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const [open, setOpen] = useState<ShiftRow | null>(null);
  return (
    <div>
      <PageHeader title="Shifts & cash-up" subtitle="Every till shift with its cash count. Red means the drawer was short or over." />
      <PagedTable<ShiftRow>
        path="/cash/shifts"
        params={{ branchId, from, to: endOfDay(to) }}
        searchPlaceholder={null}
        onRowClick={setOpen}
        toolbar={<DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />}
        columns={[
          { key: 'number', header: 'Shift' },
          { key: 'terminalCode', header: 'Till' },
          { key: 'userName', header: 'Cashier' },
          { key: 'openedAt', header: 'Opened', render: (r) => dateTime(r.openedAt) },
          { key: 'closedAt', header: 'Closed', render: (r) => (r.closedAt ? dateTime(r.closedAt) : <Badge tone="green">Open</Badge>) },
          { key: 'expectedCash', header: 'Expected', align: 'right', render: (r) => money(r.expectedCash) },
          { key: 'countedCash', header: 'Counted', align: 'right', render: (r) => money(r.countedCash) },
          { key: 'variance', header: 'Difference', align: 'right', render: (r) => (r.variance === null ? '' : <span className={Math.abs(Number(r.variance)) >= 0.01 ? 'font-semibold text-red-600' : 'text-emerald-700'}>{money(r.variance)}</span>) },
        ]}
      />
      {open && <ShiftView shift={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ShiftView({ shift, onClose }: { shift: ShiftRow; onClose: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['shift-summary', shift.id], queryFn: () => api<Record<string, number | null> & { byMethod: Record<string, number | null> }>('GET', `/cash/shifts/${shift.id}/summary`) });
  const moves = useQuery({ queryKey: ['shift-moves', shift.id], enabled: can('cash:view'), queryFn: () => api<{ id: string; type: string; amount: string; reason: string; createdAt: string }[]>('GET', `/cash/shifts/${shift.id}/movements`) });
  const [counted, setCounted] = useState('');
  const forceClose = async () => {
    try {
      await api('POST', `/cash/shifts/${shift.id}/close`, { countedCash: Number(counted), note: 'Closed from back office' });
      toast.ok('Shift closed');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const s = q.data;
  const row = (a: string, b: number | null | undefined) => (
    <div className="flex justify-between border-b border-slate-100 py-1">
      <span>{a}</span>
      <span className="num">{money(b ?? 0)}</span>
    </div>
  );
  return (
    <Modal title={`Shift ${shift.number}`} onClose={onClose} size="md">
      {s && (
        <div className="text-sm">
          <div className="flex justify-between border-b py-1"><span>Bills / voids / returns</span><span>{s.salesCount} / {s.voidCount} / {s.returnCount}</span></div>
          {row('Gross sales', s.grossSales)}
          {row('Returns', s.returnsTotal)}
          {row('Net sales', s.netSales)}
          {Object.entries(s.byMethod).map(([m, v]) => <div key={m}>{row(paymentLabel(m), v)}</div>)}
          {row('Opening float', s.openingFloat)}
          {row('Cash refunds', s.cashRefunds)}
          {row('Pay ins', s.payIns)}
          {row('Pay outs', s.payOuts)}
          {row('Pickups to safe', s.drops)}
          {row('Cash expenses', s.cashExpenses)}
          {row('Customer credit payments', s.customerCashPayments)}
          <div className="mt-1 flex justify-between font-bold"><span>Expected cash</span><span className="num">{money(s.expectedCash)}</span></div>
        </div>
      )}
      {moves.data && moves.data.length > 0 && (
        <div className="mt-3 text-sm">
          <h4 className="font-semibold">Cash movements</h4>
          {moves.data.map((m) => <div key={m.id} className="flex justify-between"><span>{m.type} · {m.reason}</span><span className="num">{money(m.amount)}</span></div>)}
        </div>
      )}
      {shift.status === 'OPEN' && can('cash:reconcile') && (
        <div className="mt-4 flex items-end gap-2 rounded-lg bg-amber-50 p-3">
          <Field label="Counted cash (close for the cashier)"><Input value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          <Button variant="danger" disabled={counted === ''} onClick={forceClose}>Close shift</Button>
        </div>
      )}
    </Modal>
  );
}

export function ExpensesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const scope = useBranchScope();
  const branches = useBranches();
  const cats = useQuery({ queryKey: ['expense-cats'], queryFn: () => api<{ id: string; name: string }[]>('GET', '/cash/expense-categories') });
  const [from, setFrom] = useState(toInputDate(daysAgo(30)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const [edit, setEdit] = useState<{ branchId: string; categoryId: string; amount: string; method: string; payee: string; reference: string; note: string; expenseDate: string } | null>(null);
  const [newCat, setNewCat] = useState('');
  const save = async () => {
    try {
      await api('POST', '/cash/expenses', { ...edit, amount: Number(edit!.amount), categoryId: edit!.categoryId || null });
      toast.ok('Expense saved');
      void qc.invalidateQueries();
      setEdit(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const addCat = async () => {
    try {
      await api('POST', '/cash/expense-categories', { name: newCat });
      setNewCat('');
      void cats.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <PageHeader
        title="Expenses"
        actions={can('cash:expenses') && <Button onClick={() => setEdit({ branchId: scope ?? '', categoryId: '', amount: '', method: 'CASH', payee: '', reference: '', note: '', expenseDate: toInputDate(new Date()) })}>Add expense</Button>}
      />
      <PagedTable<{ id: string; number: string; expenseDate: string; categoryName: string | null; payee: string | null; method: string; amount: string; note: string | null; userName: string }>
        path="/cash/expenses"
        params={{ branchId: scope, from, to: endOfDay(to) }}
        searchPlaceholder={null}
        summary={(d) => <>Total <b>Rs {money(d.sum as number)}</b></>}
        toolbar={<DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />}
        columns={[
          { key: 'number', header: 'Number' },
          { key: 'expenseDate', header: 'Date', render: (r) => date(r.expenseDate) },
          { key: 'categoryName', header: 'Category' },
          { key: 'payee', header: 'Paid to' },
          { key: 'method', header: 'Method', render: (r) => paymentLabel(r.method) },
          { key: 'note', header: 'Note' },
          { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
        ]}
      />
      {edit && (
        <Modal title="New expense" onClose={() => setEdit(null)} footer={<Button disabled={!edit.branchId || !(Number(edit.amount) > 0)} onClick={save}>Save</Button>}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Branch">
              <Select value={edit.branchId} disabled={!!useSession.getState().user?.branchId} onChange={(e) => setEdit({ ...edit, branchId: e.target.value })}>
                <option value="">Choose</option>
                {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <Field label="Category">
              <Select value={edit.categoryId} onChange={(e) => setEdit({ ...edit, categoryId: e.target.value })}>
                <option value="">Other</option>
                {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Amount"><Input value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></Field>
            <Field label="Paid by" hint="Cash paid from a till drawer should be entered at the till as a pay out.">
              <Select value={edit.method} onChange={(e) => setEdit({ ...edit, method: e.target.value })}>
                <option value="CASH">Cash (office / safe)</option>
                <option value="BANK">Bank transfer</option>
                <option value="CARD">Card</option>
              </Select>
            </Field>
            <Field label="Paid to"><Input value={edit.payee} onChange={(e) => setEdit({ ...edit, payee: e.target.value })} /></Field>
            <Field label="Bill / reference"><Input value={edit.reference} onChange={(e) => setEdit({ ...edit, reference: e.target.value })} /></Field>
            <Field label="Date"><Input type="date" value={edit.expenseDate} onChange={(e) => setEdit({ ...edit, expenseDate: e.target.value })} /></Field>
            <Field label="Note"><Input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
          </div>
          <div className="mt-3 flex items-end gap-2">
            <Field label="New category"><Input value={newCat} onChange={(e) => setNewCat(e.target.value)} /></Field>
            <Button variant="secondary" disabled={!newCat} onClick={addCat}>Add</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
