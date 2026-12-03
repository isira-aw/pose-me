import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { date, dateTime, money } from '../../lib/format';
import { Badge, Button, Check, Field, Input, Modal, PageHeader, Select, Stat, Tabs, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';

interface Customer {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  nic: string | null;
  points: number;
  balance: string;
  lifetimeSpend: string;
  tier: string | null;
  creditLimit: string;
  isActive: boolean;
}

export function CustomersPage() {
  const can = useCan();
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<Partial<Customer> | null>(null);
  return (
    <div>
      <PageHeader title="Customers & loyalty" actions={can('customers:create') && <Button onClick={() => setEdit({ isActive: true })}>Add customer</Button>} />
      <PagedTable<Customer>
        path="/customers"
        searchPlaceholder="Name, phone, code or NIC"
        onRowClick={(r) => setOpen(r.id)}
        columns={[
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Name' },
          { key: 'phone', header: 'Phone' },
          { key: 'tier', header: 'Tier', render: (r) => r.tier && <Badge tone="blue">{r.tier}</Badge> },
          { key: 'points', header: 'Points', align: 'right' },
          { key: 'lifetimeSpend', header: 'Total spent', align: 'right', render: (r) => money(r.lifetimeSpend) },
          { key: 'balance', header: 'Owes', align: 'right', render: (r) => (Number(r.balance) > 0 ? <span className="font-semibold text-red-600">{money(r.balance)}</span> : '') },
        ]}
      />
      {open && <CustomerView id={open} onClose={() => setOpen(null)} onEdit={(c) => { setOpen(null); setEdit(c); }} />}
      {edit && <CustomerEditor customer={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function CustomerEditor({ customer, onClose }: { customer: Partial<Customer>; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const [c, setC] = useState(customer);
  const save = async () => {
    try {
      const body = { name: c.name, phone: c.phone || null, email: c.email || null, address: c.address || null, nic: c.nic || null, ...(can('customers:manage') ? { creditLimit: Number(c.creditLimit || 0), isActive: c.isActive !== false } : {}) };
      if (c.id) await api('PUT', `/customers/${c.id}`, body);
      else await api('POST', '/customers', body);
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const f = (k: keyof Customer, label: string) => (
    <Field label={label}>
      <Input value={String(c[k] ?? '')} onChange={(e) => setC({ ...c, [k]: e.target.value })} />
    </Field>
  );
  return (
    <Modal title={c.id ? 'Edit customer' : 'New customer'} onClose={onClose} footer={<Button onClick={save} disabled={!c.name}>Save</Button>}>
      <div className="grid grid-cols-2 gap-3">
        {f('name', 'Name')}
        {f('phone', 'Mobile')}
        {f('email', 'Email')}
        {f('nic', 'NIC')}
        {f('address', 'Address')}
        {can('customers:manage') && f('creditLimit', 'Credit limit (0 = no credit)')}
      </div>
      {can('customers:manage') && <Check label="Active" checked={c.isActive !== false} onChange={(v) => setC({ ...c, isActive: v })} />}
    </Modal>
  );
}

function CustomerView({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: Customer) => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'sales' | 'points' | 'account'>('sales');
  const q = useQuery({
    queryKey: ['customer', id],
    queryFn: () =>
      api<Customer & { sales: { id: string; number: string; total: string; createdAt: string; status: string; pointsEarned: number }[]; loyalty: { id: string; type: string; points: number; note: string | null; createdAt: string }[]; account: { id: string; type: string; amount: string; method: string | null; reference: string | null; createdAt: string }[] }>('GET', `/customers/${id}`),
  });
  const [pts, setPts] = useState('');
  const [ptsNote, setPtsNote] = useState('');
  const [pay, setPay] = useState('');
  const [method, setMethod] = useState('CASH');
  const adjust = async () => {
    try {
      await api('POST', `/customers/${id}/points`, { points: Number(pts), note: ptsNote });
      setPts('');
      void qc.invalidateQueries({ queryKey: ['customer', id] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const receive = async () => {
    try {
      await api('POST', `/customers/${id}/payments`, { amount: Number(pay), method });
      toast.ok('Payment received');
      setPay('');
      void qc.invalidateQueries();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const c = q.data;
  if (!c) return null;
  return (
    <Modal title={`${c.name} (${c.code})`} onClose={onClose} size="lg" footer={can('customers:manage') && <Button variant="secondary" onClick={() => onEdit(c)}>Edit details</Button>}>
      <div className="mb-4 grid grid-cols-4 gap-3">
        <Stat label="Points" value={c.points} />
        <Stat label="Tier" value={c.tier ?? '-'} />
        <Stat label="Total spent" value={money(c.lifetimeSpend)} />
        <Stat label="Owes" value={money(c.balance)} sub={`limit ${money(c.creditLimit)}`} tone={Number(c.balance) > 0 ? 'red' : undefined} />
      </div>
      <Tabs tabs={[{ id: 'sales', label: 'Purchases' }, { id: 'points', label: 'Points history' }, { id: 'account', label: 'Credit account' }]} value={tab} onChange={setTab} />
      {tab === 'sales' && (
        <Table rows={c.sales} columns={[
          { key: 'number', header: 'Bill' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'status', header: 'Status', render: (r) => (r.status === 'VOIDED' ? <Badge tone="red">Voided</Badge> : '') },
          { key: 'pointsEarned', header: 'Points', align: 'right' },
          { key: 'total', header: 'Total', align: 'right', render: (r) => money(r.total) },
        ]} />
      )}
      {tab === 'points' && (
        <>
          <Table rows={c.loyalty} columns={[
            { key: 'createdAt', header: 'Date', render: (r) => date(r.createdAt) },
            { key: 'type', header: 'Type' },
            { key: 'note', header: 'Note' },
            { key: 'points', header: 'Points', align: 'right', render: (r) => (r.points > 0 ? `+${r.points}` : r.points) },
          ]} />
          {can('customers:adjust_points') && (
            <div className="mt-3 flex items-end gap-2">
              <Field label="Add or remove points"><Input value={pts} onChange={(e) => setPts(e.target.value)} placeholder="e.g. 100 or -50" /></Field>
              <Field label="Reason"><Input value={ptsNote} onChange={(e) => setPtsNote(e.target.value)} /></Field>
              <Button disabled={!Number(pts) || !ptsNote} onClick={adjust}>Apply</Button>
            </div>
          )}
        </>
      )}
      {tab === 'account' && (
        <>
          <Table rows={c.account} columns={[
            { key: 'createdAt', header: 'Date', render: (r) => date(r.createdAt) },
            { key: 'type', header: 'Type' },
            { key: 'method', header: 'Method' },
            { key: 'reference', header: 'Reference' },
            { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
          ]} />
          {can('customers:credit') && (
            <div className="mt-3 flex items-end gap-2">
              <Field label="Receive payment"><Input value={pay} onChange={(e) => setPay(e.target.value)} /></Field>
              <Field label="Method">
                <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="CASH">Cash</option>
                  <option value="CARD">Card</option>
                  <option value="BANK">Bank transfer</option>
                  <option value="QR">QR</option>
                </Select>
              </Field>
              <Button disabled={!(Number(pay) > 0)} onClick={receive}>Record</Button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
