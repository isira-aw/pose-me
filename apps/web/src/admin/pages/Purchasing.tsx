import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, qs } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { date, dateTime, money } from '../../lib/format';
import { Badge, Button, Check, Field, Input, Modal, PageHeader, Select, Tabs, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { ProductPicker } from '../../components/ProductPicker';
import { useBranchScope, useBranches } from '../AdminApp';

interface Supplier {
  id: string;
  code: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  taxId: string | null;
  paymentTerms: number;
  isActive: boolean;
  balance: number;
}

const useSuppliers = () => useQuery({ queryKey: ['suppliers-all'], queryFn: () => api<{ rows: Supplier[] }>('GET', '/purchasing/suppliers?pageSize=500').then((r) => r.rows) });

function BranchSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const branches = useBranches();
  return (
    <Field label="Branch">
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={!!useSession.getState().user?.branchId}>
        <option value="">Choose</option>
        {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </Select>
    </Field>
  );
}

export function SuppliersPage() {
  const can = useCan();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Partial<Supplier> | null>(null);
  const [statement, setStatement] = useState<Supplier | null>(null);
  const save = async () => {
    try {
      const { id, balance: _b, ...body } = edit as Supplier;
      for (const k of ['createdAt', 'updatedAt', 'rowVersion', 'versionAt', 'syncOrigin']) delete (body as Record<string, unknown>)[k];
      if (id) await api('PUT', `/purchasing/suppliers/${id}`, body);
      else await api('POST', '/purchasing/suppliers', body);
      void qc.invalidateQueries();
      setEdit(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const f = (k: keyof Supplier, label: string) => (
    <Field label={label}>
      <Input value={String(edit?.[k] ?? '')} onChange={(e) => setEdit({ ...edit, [k]: k === 'paymentTerms' ? Number(e.target.value) : e.target.value })} />
    </Field>
  );
  return (
    <div>
      <PageHeader title="Suppliers" actions={can('purchasing:manage') && <Button onClick={() => setEdit({ paymentTerms: 30, isActive: true })}>Add supplier</Button>} />
      <PagedTable<Supplier>
        path="/purchasing/suppliers"
        onRowClick={(r) => setStatement(r)}
        columns={[
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Name' },
          { key: 'phone', header: 'Phone' },
          { key: 'paymentTerms', header: 'Terms', render: (r) => `${r.paymentTerms} days` },
          { key: 'balance', header: 'We owe', align: 'right', render: (r) => <span className={r.balance > 0 ? 'font-semibold' : ''}>{money(r.balance)}</span> },
          { key: 'edit', header: '', render: (r) => can('purchasing:manage') && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEdit(r); }}>Edit</Button> },
        ]}
      />
      {edit && (
        <Modal title={edit.id ? 'Edit supplier' : 'New supplier'} onClose={() => setEdit(null)} footer={<Button onClick={save} disabled={!edit.name}>Save</Button>}>
          <div className="grid grid-cols-2 gap-3">
            {f('name', 'Name')}
            {f('code', 'Code (auto if empty)')}
            {f('contactName', 'Contact person')}
            {f('phone', 'Phone')}
            {f('email', 'Email')}
            {f('taxId', 'VAT / TIN')}
            {f('paymentTerms', 'Payment terms (days)')}
            {f('address', 'Address')}
          </div>
          <Check label="Active" checked={edit.isActive !== false} onChange={(v) => setEdit({ ...edit, isActive: v })} />
        </Modal>
      )}
      {statement && <SupplierStatement supplier={statement} onClose={() => setStatement(null)} />}
    </div>
  );
}

function SupplierStatement({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['statement', supplier.id], queryFn: () => api<{ entries: { date: string; type: string; ref: string; amount: number; balance: number }[]; balance: number }>('GET', `/purchasing/suppliers/${supplier.id}/statement`) });
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('BANK');
  const [reference, setReference] = useState('');
  const pay = async () => {
    try {
      await api('POST', '/purchasing/payments', { supplierId: supplier.id, amount: Number(amount), method, reference: reference || null });
      toast.ok('Payment recorded');
      setAmount('');
      void qc.invalidateQueries();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal title={`${supplier.name} statement`} onClose={onClose} size="lg">
      <Table
        rows={q.data?.entries ?? []}
        loading={q.isLoading}
        columns={[
          { key: 'date', header: 'Date', render: (r) => date(r.date) },
          { key: 'type', header: 'Type', render: (r) => <Badge tone={r.type === 'PAYMENT' ? 'green' : r.type === 'RETURN' ? 'amber' : 'blue'}>{r.type}</Badge> },
          { key: 'ref', header: 'Reference' },
          { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
          { key: 'balance', header: 'Balance', align: 'right', render: (r) => money(r.balance) },
        ]}
      />
      <div className="mt-3 text-right text-lg font-bold">Balance owed: Rs {money(q.data?.balance ?? 0)}</div>
      {can('purchasing:pay') && (
        <div className="mt-3 grid grid-cols-4 items-end gap-2">
          <Field label="Pay amount"><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Method">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="BANK">Bank transfer</option>
              <option value="CASH">Cash</option>
              <option value="CARD">Card</option>
            </Select>
          </Field>
          <Field label="Cheque / reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <Button disabled={!(Number(amount) > 0)} onClick={pay}>Record payment</Button>
        </div>
      )}
    </Modal>
  );
}

interface Line {
  productId: string;
  name: string;
  qty: string;
  freeQty?: string;
  unitCost: string;
  sellPrice?: string;
  expiryDate?: string;
  batchNo?: string;
}

function LinesEditor({ lines, setLines, grn, branchId }: { lines: Line[]; setLines: (l: Line[]) => void; grn?: boolean; branchId?: string }) {
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <>
      <ProductPicker branchId={branchId} onPick={(p) => setLines([...lines, { productId: p.id, name: p.name, qty: '', freeQty: '', unitCost: p.costPrice, sellPrice: p.sellPrice }])} />
      <table className="mt-3 w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th>Item</th>
            <th className="w-20">Qty</th>
            {grn && <th className="w-20">Free</th>}
            <th className="w-28">Unit cost</th>
            {grn && <th className="w-28">New price</th>}
            {grn && <th className="w-36">Expiry</th>}
            <th className="w-24 text-right">Total</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className="border-b">
              <td className="py-1 pr-2">{l.name}</td>
              <td><Input value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
              {grn && <td><Input value={l.freeQty ?? ''} onChange={(e) => set(i, { freeQty: e.target.value })} /></td>}
              <td><Input value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} /></td>
              {grn && <td><Input value={l.sellPrice ?? ''} onChange={(e) => set(i, { sellPrice: e.target.value })} /></td>}
              {grn && <td><Input type="date" value={l.expiryDate ?? ''} onChange={(e) => set(i, { expiryDate: e.target.value })} /></td>}
              <td className="num text-right">{money(Number(l.qty) * Number(l.unitCost) || 0)}</td>
              <td><button className="px-2 text-red-600" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="num mt-2 text-right font-semibold">Total Rs {money(lines.reduce((a, l) => a + (Number(l.qty) * Number(l.unitCost) || 0), 0))}</div>
    </>
  );
}

interface PO {
  id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  status: string;
  total: string;
  createdAt: string;
  expectedDate: string | null;
}

export function OrdersPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const [receiveFrom, setReceiveFrom] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Purchase orders" actions={can('purchasing:manage') && <Button onClick={() => setCreating(true)}>New order</Button>} />
      <PagedTable<PO>
        path="/purchasing/orders"
        params={{ branchId }}
        onRowClick={(r) => setView(r.id)}
        columns={[
          { key: 'number', header: 'Number' },
          { key: 'createdAt', header: 'Date', render: (r) => date(r.createdAt) },
          { key: 'supplierName', header: 'Supplier' },
          { key: 'total', header: 'Total', align: 'right', render: (r) => money(r.total) },
          { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'RECEIVED' ? 'green' : r.status === 'CANCELLED' ? 'red' : r.status === 'PARTIAL' ? 'amber' : 'blue'}>{r.status}</Badge> },
        ]}
      />
      {creating && <OrderEditor onClose={() => setCreating(false)} />}
      {view && <OrderView id={view} onClose={() => setView(null)} onReceive={(id) => { setView(null); setReceiveFrom(id); }} />}
      {receiveFrom && <GrnEditor orderId={receiveFrom} onClose={() => setReceiveFrom(null)} />}
    </div>
  );
}

function OrderEditor({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const scope = useBranchScope();
  const suppliers = useSuppliers();
  const [branchId, setBranchId] = useState(scope ?? '');
  const [supplierId, setSupplierId] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const suggest = async () => {
    try {
      const rows = await api<{ productId: string; name: string; unitCost: number; suggestedQty: number }[]>('GET', '/purchasing/orders/suggestions' + qs({ branchId, supplierId }));
      setLines(rows.map((r) => ({ productId: r.productId, name: r.name, qty: String(r.suggestedQty), unitCost: String(r.unitCost) })));
      if (!rows.length) toast.info('Nothing is below its reorder level');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const save = async () => {
    try {
      await api('POST', '/purchasing/orders', { branchId, supplierId, expectedDate: expectedDate || null, lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty), unitCost: Number(l.unitCost) })) });
      toast.ok('Order saved');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal title="New purchase order" onClose={onClose} size="xl" footer={<Button disabled={!supplierId || !branchId || !lines.length} onClick={save}>Save order</Button>}>
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Field label="Supplier">
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Choose</option>
            {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <BranchSelect value={branchId} onChange={setBranchId} />
        <Field label="Expected date"><Input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} /></Field>
      </div>
      <Button size="sm" variant="secondary" className="mb-2" disabled={!branchId} onClick={suggest}>Fill with items below reorder level</Button>
      <LinesEditor lines={lines} setLines={setLines} branchId={branchId || undefined} />
    </Modal>
  );
}

function OrderView({ id, onClose, onReceive }: { id: string; onClose: () => void; onReceive: (id: string) => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['po', id], queryFn: () => api<PO & { lines: { id: string; name: string; qty: string; receivedQty: string; unitCost: string }[] }>('GET', `/purchasing/orders/${id}`) });
  const status = async (s: 'ORDERED' | 'CANCELLED') => {
    try {
      await api('POST', `/purchasing/orders/${id}/status`, { status: s });
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const po = q.data;
  return (
    <Modal
      title={po ? `Order ${po.number}` : 'Order'}
      onClose={onClose}
      size="lg"
      footer={
        po &&
        can('purchasing:manage') && (
          <>
            <Button variant="secondary" onClick={() => window.print()}>Print</Button>
            {['DRAFT', 'ORDERED'].includes(po.status) && <Button variant="danger" onClick={() => status('CANCELLED')}>Cancel order</Button>}
            {po.status === 'DRAFT' && <Button onClick={() => status('ORDERED')}>Mark as ordered</Button>}
            {['DRAFT', 'ORDERED', 'PARTIAL'].includes(po.status) && can('purchasing:receive') && <Button variant="success" onClick={() => onReceive(id)}>Receive goods</Button>}
          </>
        )
      }
    >
      {po && (
        <Table
          rows={po.lines}
          columns={[
            { key: 'name', header: 'Item' },
            { key: 'qty', header: 'Ordered', align: 'right', render: (r) => Number(r.qty) },
            { key: 'receivedQty', header: 'Received', align: 'right', render: (r) => Number(r.receivedQty) },
            { key: 'unitCost', header: 'Unit cost', align: 'right', render: (r) => money(r.unitCost) },
            { key: 't', header: 'Total', align: 'right', render: (r) => money(Number(r.qty) * Number(r.unitCost)) },
          ]}
        />
      )}
    </Modal>
  );
}

export function ReceiptsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Goods received (GRN)" subtitle="Receiving stock adds it to the branch and updates cost prices." actions={can('purchasing:receive') && <Button onClick={() => setCreating(true)}>Receive goods</Button>} />
      <PagedTable<{ id: string; number: string; supplierName: string; invoiceNo: string | null; total: string; createdAt: string }>
        path="/purchasing/receipts"
        params={{ branchId }}
        searchPlaceholder="GRN or invoice number"
        onRowClick={(r) => setView(r.id)}
        columns={[
          { key: 'number', header: 'GRN' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'supplierName', header: 'Supplier' },
          { key: 'invoiceNo', header: 'Invoice' },
          { key: 'total', header: 'Total', align: 'right', render: (r) => money(r.total) },
        ]}
      />
      {creating && <GrnEditor onClose={() => setCreating(false)} />}
      {view && <GrnView id={view} onClose={() => setView(null)} />}
    </div>
  );
}

function GrnView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['grn', id], queryFn: () => api<{ number: string; invoiceNo: string; subtotal: string; discount: string; tax: string; total: string; lines: { id: string; name: string; qty: string; freeQty: string; unitCost: string; lineTotal: string; expiryDate: string | null }[] }>('GET', `/purchasing/receipts/${id}`) });
  const g = q.data;
  return (
    <Modal title={g ? `GRN ${g.number}` : 'GRN'} onClose={onClose} size="lg">
      {g && (
        <>
          <Table
            rows={g.lines}
            columns={[
              { key: 'name', header: 'Item' },
              { key: 'qty', header: 'Qty', align: 'right', render: (r) => Number(r.qty) },
              { key: 'freeQty', header: 'Free', align: 'right', render: (r) => Number(r.freeQty) || '' },
              { key: 'unitCost', header: 'Cost', align: 'right', render: (r) => money(r.unitCost) },
              { key: 'expiryDate', header: 'Expiry', render: (r) => (r.expiryDate ? date(r.expiryDate) : '') },
              { key: 'lineTotal', header: 'Total', align: 'right', render: (r) => money(r.lineTotal) },
            ]}
          />
          <div className="num mt-3 space-y-1 text-right text-sm">
            <div>Subtotal {money(g.subtotal)}</div>
            <div>Discount -{money(g.discount)}</div>
            <div>Tax {money(g.tax)}</div>
            <div className="text-lg font-bold">Total {money(g.total)}</div>
          </div>
        </>
      )}
    </Modal>
  );
}

function GrnEditor({ onClose, orderId }: { onClose: () => void; orderId?: string }) {
  const qc = useQueryClient();
  const scope = useBranchScope();
  const suppliers = useSuppliers();
  const [branchId, setBranchId] = useState(scope ?? '');
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [discount, setDiscount] = useState('');
  const [tax, setTax] = useState('');
  const [updatePrices, setUpdatePrices] = useState(true);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  useQuery({
    queryKey: ['po-for-grn', orderId],
    enabled: !!orderId,
    queryFn: async () => {
      const po = await api<PO & { branchId: string; lines: { productId: string; name: string; qty: string; receivedQty: string; unitCost: string }[] }>('GET', `/purchasing/orders/${orderId}`);
      setSupplierId(po.supplierId);
      setBranchId(po.branchId);
      setLines(po.lines.filter((l) => Number(l.qty) > Number(l.receivedQty)).map((l) => ({ productId: l.productId, name: l.name, qty: String(Number(l.qty) - Number(l.receivedQty)), unitCost: String(Number(l.unitCost)), freeQty: '' })));
      return po;
    },
  });
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ number: string }>('POST', '/purchasing/receipts', {
        branchId,
        supplierId,
        orderId: orderId ?? null,
        invoiceNo: invoiceNo || null,
        discount: Number(discount) || 0,
        tax: Number(tax) || 0,
        updatePrices,
        lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty), freeQty: Number(l.freeQty) || 0, unitCost: Number(l.unitCost), sellPrice: l.sellPrice ? Number(l.sellPrice) : null, expiryDate: l.expiryDate || null })),
      });
      toast.ok(`${r.number} saved. Stock updated.`);
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Receive goods" onClose={onClose} size="xl" footer={<Button loading={busy} disabled={!supplierId || !branchId || !lines.length || lines.some((l) => !(Number(l.qty) > 0))} onClick={save}>Save GRN and add stock</Button>}>
      <div className="mb-3 grid grid-cols-5 gap-3">
        <Field label="Supplier" className="col-span-2">
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={!!orderId}>
            <option value="">Choose</option>
            {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <BranchSelect value={branchId} onChange={setBranchId} />
        <Field label="Supplier invoice no"><Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Discount"><Input value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
          <Field label="Tax"><Input value={tax} onChange={(e) => setTax(e.target.value)} /></Field>
        </div>
      </div>
      <LinesEditor lines={lines} setLines={setLines} grn branchId={branchId || undefined} />
      <Check label="Update selling prices from the 'New price' column" checked={updatePrices} onChange={setUpdatePrices} />
    </Modal>
  );
}

export function SupplierReturnsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const qc = useQueryClient();
  const suppliers = useSuppliers();
  const [tab, setTab] = useState<'returns' | 'payments'>('returns');
  const [creating, setCreating] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [reason, setReason] = useState('');
  const [b, setB] = useState(branchId ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const save = async () => {
    try {
      await api('POST', '/purchasing/returns', { supplierId, branchId: b, reason, lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty), unitCost: Number(l.unitCost) })) });
      toast.ok('Return to supplier saved. Stock reduced.');
      void qc.invalidateQueries();
      setCreating(false);
      setLines([]);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <PageHeader title="Supplier returns & payments" actions={can('purchasing:manage') && tab === 'returns' && <Button onClick={() => setCreating(true)}>Return to supplier</Button>} />
      <Tabs tabs={[{ id: 'returns', label: 'Returns' }, { id: 'payments', label: 'Payments' }]} value={tab} onChange={setTab} />
      {tab === 'returns' ? (
        <PagedTable<{ id: string; number: string; supplierName: string; reason: string; total: string; createdAt: string }>
          path="/purchasing/returns"
          params={{ branchId }}
          searchPlaceholder={null}
          columns={[
            { key: 'number', header: 'Number' },
            { key: 'createdAt', header: 'Date', render: (r) => date(r.createdAt) },
            { key: 'supplierName', header: 'Supplier' },
            { key: 'reason', header: 'Reason' },
            { key: 'total', header: 'Total', align: 'right', render: (r) => money(r.total) },
          ]}
        />
      ) : (
        <PagedTable<{ id: string; supplierName: string; method: string; reference: string | null; amount: string; paidAt: string }>
          path="/purchasing/payments"
          searchPlaceholder={null}
          columns={[
            { key: 'paidAt', header: 'Date', render: (r) => date(r.paidAt) },
            { key: 'supplierName', header: 'Supplier' },
            { key: 'method', header: 'Method' },
            { key: 'reference', header: 'Reference' },
            { key: 'amount', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
          ]}
        />
      )}
      {creating && (
        <Modal title="Return goods to supplier" onClose={() => setCreating(false)} size="xl" footer={<Button disabled={!supplierId || !b || !reason || !lines.length} onClick={save}>Save return</Button>}>
          <div className="mb-3 grid grid-cols-3 gap-3">
            <Field label="Supplier">
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">Choose</option>
                {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            <BranchSelect value={b} onChange={setB} />
            <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Expired, damaged..." /></Field>
          </div>
          <LinesEditor lines={lines} setLines={setLines} branchId={b || undefined} />
        </Modal>
      )}
    </div>
  );
}
