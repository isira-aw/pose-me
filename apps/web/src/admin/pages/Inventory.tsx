import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, qs } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { dateTime, downloadCsv, money } from '../../lib/format';
import { Badge, Button, Check, Field, Input, Modal, PageHeader, Select, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { ProductPicker } from '../../components/ProductPicker';
import { useBranchScope, useBranches } from '../AdminApp';
import { useCategories } from './Catalog';

interface StockRow {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  qty: number;
  avgCost: number;
  reorderLevel: string;
  sellPrice: string;
}

export function StockPage() {
  const branchId = useBranchScope();
  const can = useCan();
  const cats = useCategories();
  const [lowStock, setLowStock] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const exportAll = async () => {
    const r = await api<{ rows: StockRow[] }>('GET', '/inventory/stock' + qs({ branchId, lowStock: lowStock || undefined, categoryId, pageSize: 500 }));
    downloadCsv('stock.csv', r.rows.map((x) => ({ sku: x.sku, name: x.name, qty: x.qty, unit: x.unit, avgCost: x.avgCost, value: x.qty * x.avgCost })));
  };
  return (
    <div>
      <PageHeader title="Stock levels" subtitle={branchId ? undefined : 'All branches combined. Pick a branch at the top to see one branch.'} actions={<Button variant="secondary" onClick={exportAll}>Export CSV</Button>} />
      <PagedTable<StockRow>
        path="/inventory/stock"
        params={{ branchId, lowStock: lowStock || undefined, categoryId }}
        summary={(d) => (can('products:view_cost') ? <>Stock value at cost: <b>Rs {money(d.stockValue as number)}</b></> : null)}
        toolbar={
          <>
            <Select className="w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All categories</option>
              {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Check label="At or below reorder level" checked={lowStock} onChange={setLowStock} />
          </>
        }
        columns={[
          { key: 'sku', header: 'SKU' },
          { key: 'name', header: 'Item' },
          { key: 'qty', header: 'On hand', align: 'right', render: (r) => <span className={r.qty <= Number(r.reorderLevel) ? 'font-semibold text-red-600' : ''}>{r.qty} {r.unit}</span> },
          { key: 'reorderLevel', header: 'Reorder at', align: 'right', render: (r) => Number(r.reorderLevel) },
          ...(can('products:view_cost') ? [{ key: 'avgCost', header: 'Avg cost', align: 'right' as const, render: (r: StockRow) => money(r.avgCost) }, { key: 'value', header: 'Value', align: 'right' as const, render: (r: StockRow) => money(Math.max(0, r.qty) * r.avgCost) }] : []),
        ]}
      />
    </div>
  );
}

const MOVE_TONE: Record<string, 'green' | 'red' | 'blue' | 'amber' | 'gray'> = { SALE: 'blue', GRN: 'green', SALE_RETURN: 'amber', ADJUSTMENT: 'amber', TRANSFER_IN: 'green', TRANSFER_OUT: 'red', PURCHASE_RETURN: 'red', VOID: 'gray', OPENING: 'gray' };

export function MovementsPage() {
  const branchId = useBranchScope();
  const [type, setType] = useState('');
  return (
    <div>
      <PageHeader title="Stock movements" subtitle="Every change to stock, newest first." />
      <PagedTable<{ id: string; createdAt: string; productName: string; type: string; qty: string; unitCost: string; branchCode: string; note: string | null; refType: string | null }>
        path="/inventory/movements"
        params={{ branchId, type }}
        searchPlaceholder={null}
        toolbar={
          <Select className="w-48" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {Object.keys(MOVE_TONE).map((t) => <option key={t}>{t}</option>)}
          </Select>
        }
        columns={[
          { key: 'createdAt', header: 'When', render: (r) => dateTime(r.createdAt) },
          { key: 'branchCode', header: 'Branch' },
          { key: 'productName', header: 'Item' },
          { key: 'type', header: 'Type', render: (r) => <Badge tone={MOVE_TONE[r.type]}>{r.type.replace('_', ' ')}</Badge> },
          { key: 'qty', header: 'Qty', align: 'right', render: (r) => <span className={Number(r.qty) < 0 ? 'text-red-600' : 'text-emerald-700'}>{Number(r.qty) > 0 ? '+' : ''}{Number(r.qty)}</span> },
          { key: 'note', header: 'Note' },
        ]}
      />
    </div>
  );
}

export function AdjustmentsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const [mode, setMode] = useState<'adjust' | 'count' | null>(null);
  const [view, setView] = useState<string | null>(null);
  return (
    <div>
      <PageHeader
        title="Adjustments & stock counts"
        actions={
          (can('inventory:adjust') || can('inventory:count')) && (
            <>
              <Button variant="secondary" onClick={() => setMode('count')}>New stock count</Button>
              <Button onClick={() => setMode('adjust')}>New adjustment</Button>
            </>
          )
        }
      />
      <PagedTable<{ id: string; number: string; reason: string; isCount: boolean; createdAt: string }>
        path="/inventory/adjustments"
        params={{ branchId }}
        searchPlaceholder={null}
        onRowClick={(r) => setView(r.id)}
        columns={[
          { key: 'number', header: 'Number' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'isCount', header: 'Type', render: (r) => (r.isCount ? 'Stock count' : 'Adjustment') },
          { key: 'reason', header: 'Reason' },
        ]}
      />
      {mode && <AdjustmentEditor isCount={mode === 'count'} onClose={() => setMode(null)} />}
      {view && <AdjustmentView id={view} onClose={() => setView(null)} />}
    </div>
  );
}

function AdjustmentView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['adjustment', id], queryFn: () => api<{ number: string; reason: string; lines: { id: string; name: string; qtyChange: string; systemQty: string | null; countedQty: string | null; unitCost: string }[] }>('GET', `/inventory/adjustments/${id}`) });
  return (
    <Modal title={q.data?.number ?? 'Adjustment'} onClose={onClose} size="lg">
      <p className="mb-2 text-sm">{q.data?.reason}</p>
      <Table
        rows={q.data?.lines ?? []}
        columns={[
          { key: 'name', header: 'Item' },
          { key: 'systemQty', header: 'System', align: 'right', render: (r) => (r.systemQty === null ? '' : Number(r.systemQty)) },
          { key: 'countedQty', header: 'Counted', align: 'right', render: (r) => (r.countedQty === null ? '' : Number(r.countedQty)) },
          { key: 'qtyChange', header: 'Change', align: 'right', render: (r) => Number(r.qtyChange) },
          { key: 'value', header: 'Value', align: 'right', render: (r) => money(Number(r.qtyChange) * Number(r.unitCost)) },
        ]}
      />
    </Modal>
  );
}

const REASONS = ['Damaged', 'Expired', 'Theft / missing', 'Found', 'Internal use', 'Data correction', 'Monthly count'];

function AdjustmentEditor({ isCount, onClose }: { isCount: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const scope = useBranchScope();
  const branches = useBranches();
  const [branchId, setBranchId] = useState(scope ?? '');
  const [reason, setReason] = useState(isCount ? 'Monthly count' : 'Damaged');
  const [lines, setLines] = useState<{ productId: string; name: string; stock: number; value: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api('POST', '/inventory/adjustments', {
        branchId,
        reason,
        isCount,
        lines: lines.map((l) => (isCount ? { productId: l.productId, countedQty: Number(l.value) } : { productId: l.productId, qtyChange: Number(l.value) })),
      });
      toast.ok('Saved and stock updated');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={isCount ? 'Stock count' : 'Stock adjustment'} onClose={onClose} size="lg" footer={<Button loading={busy} disabled={!lines.length || !branchId || lines.some((l) => l.value === '')} onClick={save}>Save</Button>}>
      <div className="mb-3 grid grid-cols-2 gap-3">
        <Field label="Branch">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)} disabled={!!useSession.getState().user?.branchId}>
            <option value="">Choose</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Reason">
          <Input list="adj-reasons" value={reason} onChange={(e) => setReason(e.target.value)} />
          <datalist id="adj-reasons">{REASONS.map((r) => <option key={r} value={r} />)}</datalist>
        </Field>
      </div>
      <p className="mb-2 text-xs text-slate-500">{isCount ? 'Enter the quantity you counted on the shelf. The system sets stock to that number.' : 'Enter a negative number to remove stock (e.g. -3) or positive to add.'}</p>
      <ProductPicker branchId={branchId || undefined} onPick={(p) => !lines.some((l) => l.productId === p.id) && setLines([...lines, { productId: p.id, name: p.name, stock: p.stock, value: '' }])} />
      <table className="mt-3 w-full text-sm">
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.productId} className="border-b">
              <td className="py-1">{l.name}</td>
              <td className="num text-right text-slate-500">system {l.stock}</td>
              <td className="w-32 pl-2"><Input autoFocus={i === lines.length - 1} value={l.value} placeholder={isCount ? 'Counted' : '+/- qty'} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} /></td>
              <td><button className="px-2 text-red-600" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

interface Transfer {
  id: string;
  number: string;
  fromBranchId: string;
  toBranchId: string;
  status: 'DRAFT' | 'SENT' | 'RECEIVED' | 'CANCELLED';
  createdAt: string;
  note: string | null;
}

export function TransfersPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const branches = useBranches();
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const bname = (id: string) => branches.data?.find((b) => b.id === id)?.name ?? '';
  return (
    <div>
      <PageHeader title="Stock transfers" subtitle="Move stock between branches. Stock leaves when sent and arrives when the other branch receives it." actions={can('inventory:transfer') && <Button onClick={() => setCreating(true)}>New transfer</Button>} />
      <PagedTable<Transfer>
        path="/inventory/transfers"
        params={{ branchId }}
        searchPlaceholder={null}
        onRowClick={(r) => setView(r.id)}
        columns={[
          { key: 'number', header: 'Number' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'from', header: 'From', render: (r) => bname(r.fromBranchId) },
          { key: 'to', header: 'To', render: (r) => bname(r.toBranchId) },
          { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'RECEIVED' ? 'green' : r.status === 'SENT' ? 'blue' : r.status === 'CANCELLED' ? 'red' : 'gray'}>{r.status}</Badge> },
        ]}
      />
      {creating && <TransferEditor onClose={() => setCreating(false)} />}
      {view && <TransferView id={view} onClose={() => setView(null)} />}
    </div>
  );
}

function TransferEditor({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const scope = useBranchScope();
  const branches = useBranches();
  const [from, setFrom] = useState(scope ?? '');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<{ productId: string; name: string; stock: number; qty: string }[]>([]);
  const save = async (send: boolean) => {
    try {
      const t = await api<{ id: string }>('POST', '/inventory/transfers', { fromBranchId: from, toBranchId: to, note, lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty) })) });
      if (send) await api('POST', `/inventory/transfers/${t.id}/send`);
      toast.ok(send ? 'Transfer sent' : 'Draft saved');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const ok = from && to && lines.length && lines.every((l) => Number(l.qty) > 0);
  return (
    <Modal title="New transfer" onClose={onClose} size="lg" footer={<><Button variant="secondary" disabled={!ok} onClick={() => save(false)}>Save draft</Button><Button disabled={!ok} onClick={() => save(true)}>Send now</Button></>}>
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Field label="From">
          <Select value={from} onChange={(e) => setFrom(e.target.value)} disabled={!!useSession.getState().user?.branchId}>
            <option value="">Choose</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="To">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose</option>
            {branches.data?.filter((b) => b.id !== from).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <ProductPicker branchId={from || undefined} onPick={(p) => !lines.some((l) => l.productId === p.id) && setLines([...lines, { productId: p.id, name: p.name, stock: p.stock, qty: '' }])} />
      <table className="mt-3 w-full text-sm">
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.productId} className="border-b">
              <td className="py-1">{l.name}</td>
              <td className="num text-right text-slate-500">in stock {l.stock}</td>
              <td className="w-28 pl-2"><Input value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} /></td>
              <td><button className="px-2 text-red-600" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function TransferView({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const user = useSession((s) => s.user)!;
  const branches = useBranches();
  const q = useQuery({ queryKey: ['transfer', id], queryFn: () => api<Transfer & { lines: { id: string; name: string; qty: string; receivedQty: string | null }[] }>('GET', `/inventory/transfers/${id}`) });
  const [received, setReceived] = useState<Record<string, string>>({});
  const act = async (action: 'send' | 'receive' | 'cancel') => {
    try {
      await api('POST', `/inventory/transfers/${id}/${action}`, action === 'receive' ? { lines: Object.entries(received).map(([lineId, v]) => ({ lineId, receivedQty: Number(v) })) } : {});
      toast.ok('Done');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const t = q.data;
  const mineFrom = !user.branchId || user.branchId === t?.fromBranchId;
  const mineTo = !user.branchId || user.branchId === t?.toBranchId;
  return (
    <Modal
      title={t ? `Transfer ${t.number}` : 'Transfer'}
      onClose={onClose}
      size="lg"
      footer={
        t && (
          <>
            {t.status === 'DRAFT' && mineFrom && <Button variant="danger" onClick={() => act('cancel')}>Cancel transfer</Button>}
            {t.status === 'DRAFT' && mineFrom && <Button onClick={() => act('send')}>Send</Button>}
            {t.status === 'SENT' && mineTo && <Button variant="success" onClick={() => act('receive')}>Receive</Button>}
          </>
        )
      }
    >
      {t && (
        <>
          <p className="mb-2 text-sm">
            {branches.data?.find((b) => b.id === t.fromBranchId)?.name} to {branches.data?.find((b) => b.id === t.toBranchId)?.name} · <Badge>{t.status}</Badge>
          </p>
          <table className="w-full text-sm">
            <tbody>
              {t.lines.map((l) => (
                <tr key={l.id} className="border-b">
                  <td className="py-1">{l.name}</td>
                  <td className="num text-right">sent {Number(l.qty)}</td>
                  <td className="w-36 pl-2 text-right">
                    {t.status === 'SENT' && mineTo ? <Input placeholder={`received (${Number(l.qty)})`} value={received[l.id] ?? ''} onChange={(e) => setReceived({ ...received, [l.id]: e.target.value })} /> : l.receivedQty !== null ? `received ${Number(l.receivedQty)}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}

