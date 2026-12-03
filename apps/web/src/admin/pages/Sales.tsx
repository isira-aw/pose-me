import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { paymentLabel, receiptToHtml, ReceiptData } from '@pos/shared';
import { api, errorMessage } from '../../lib/api';
import { dateTime, money, qty as fmtQty, toInputDate, daysAgo } from '../../lib/format';
import { browserPrint } from '../../lib/printing';
import { Badge, Button, Field, Input, Modal, PageHeader, Select, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { useBranchScope } from '../AdminApp';

interface SaleRow {
  id: string;
  number: string;
  createdAt: string;
  total: string;
  status: string;
  cashierName: string;
  customerName: string | null;
  branchCode: string;
  discountTotal: string;
}

function DateRange({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  return (
    <>
      <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
      <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
    </>
  );
}

const endOfDay = (d: string) => (d ? `${d}T23:59:59` : undefined);

export function SalesPage() {
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(0)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Bills" />
      <PagedTable<SaleRow>
        path="/sales"
        params={{ branchId, from: from || undefined, to: endOfDay(to), status: status || undefined }}
        searchPlaceholder="Bill number"
        onRowClick={(r) => setOpen(r.id)}
        summary={(d) => <>Total <b>Rs {money(d.sum as number)}</b> in {d.total} bills</>}
        toolbar={
          <>
            <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />
            <Select className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              <option value="COMPLETED">Paid</option>
              <option value="VOIDED">Voided</option>
            </Select>
          </>
        }
        columns={[
          { key: 'number', header: 'Bill' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'branchCode', header: 'Branch' },
          { key: 'cashierName', header: 'Cashier' },
          { key: 'customerName', header: 'Customer' },
          { key: 'discountTotal', header: 'Discount', align: 'right', render: (r) => (Number(r.discountTotal) ? money(r.discountTotal) : '') },
          { key: 'total', header: 'Total', align: 'right', render: (r) => money(r.total) },
          { key: 'status', header: '', render: (r) => r.status === 'VOIDED' && <Badge tone="red">Voided</Badge> },
        ]}
      />
      {open && <SaleView id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SaleView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['sale', id],
    queryFn: () =>
      api<SaleRow & { subtotal: string; taxTotal: string; changeDue: string; voidReason: string | null; lines: { id: string; name: string; qty: string; unitPrice: string; discount: string; lineTotal: string; returnedQty: string }[]; payments: { method: string; amount: string; reference: string | null }[]; returns: { id: string; number: string; total: string }[] }>('GET', `/sales/${id}`),
  });
  const reprint = async () => {
    try {
      const r = await api<ReceiptData>('GET', `/sales/${id}/receipt?copy=true`);
      await browserPrint(receiptToHtml(r));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const s = q.data;
  return (
    <Modal title={s ? `Bill ${s.number}` : 'Bill'} onClose={onClose} size="lg" footer={<Button variant="secondary" onClick={reprint}>Print copy</Button>}>
      {s && (
        <>
          <p className="mb-2 text-sm text-slate-600">
            {dateTime(s.createdAt)} · {s.cashierName} {s.customerName && `· ${s.customerName}`} {s.status === 'VOIDED' && <Badge tone="red">Voided: {s.voidReason}</Badge>}
          </p>
          <Table
            rows={s.lines}
            columns={[
              { key: 'name', header: 'Item' },
              { key: 'qty', header: 'Qty', align: 'right', render: (r) => fmtQty(r.qty) },
              { key: 'unitPrice', header: 'Price', align: 'right', render: (r) => money(r.unitPrice) },
              { key: 'discount', header: 'Discount', align: 'right', render: (r) => (Number(r.discount) ? money(r.discount) : '') },
              { key: 'lineTotal', header: 'Amount', align: 'right', render: (r) => money(r.lineTotal) },
              { key: 'returnedQty', header: 'Returned', align: 'right', render: (r) => (Number(r.returnedQty) ? fmtQty(r.returnedQty) : '') },
            ]}
          />
          <div className="num mt-3 grid grid-cols-2 gap-4 text-sm">
            <div>
              {s.payments.map((p, i) => (
                <div key={i} className="flex justify-between">
                  <span>{paymentLabel(p.method)} {p.reference && `(${p.reference})`}</span>
                  <span>{money(p.amount)}</span>
                </div>
              ))}
              {Number(s.changeDue) > 0 && <div className="flex justify-between"><span>Change</span><span>{money(s.changeDue)}</span></div>}
            </div>
            <div className="text-right">
              <div>Subtotal {money(s.subtotal)}</div>
              <div>Discount -{money(s.discountTotal)}</div>
              <div>Tax {money(s.taxTotal)}</div>
              <div className="text-lg font-bold">Total {money(s.total)}</div>
            </div>
          </div>
          {s.returns.length > 0 && <p className="mt-3 text-sm">Returns: {s.returns.map((r) => `${r.number} (Rs ${money(r.total)})`).join(', ')}</p>}
        </>
      )}
    </Modal>
  );
}

export function ReturnsPage() {
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(30)));
  const [to, setTo] = useState(toInputDate(new Date()));
  return (
    <div>
      <PageHeader title="Returns & refunds" />
      <PagedTable<{ id: string; number: string; saleNumber: string; createdAt: string; cashierName: string; refundMethod: string; reason: string; total: string }>
        path="/sales/returns"
        params={{ branchId, from, to: endOfDay(to) }}
        searchPlaceholder="Return number"
        toolbar={<DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />}
        columns={[
          { key: 'number', header: 'Return' },
          { key: 'saleNumber', header: 'Bill' },
          { key: 'createdAt', header: 'Date', render: (r) => dateTime(r.createdAt) },
          { key: 'cashierName', header: 'By' },
          { key: 'reason', header: 'Reason' },
          { key: 'refundMethod', header: 'Refund', render: (r) => paymentLabel(r.refundMethod) },
          { key: 'total', header: 'Amount', align: 'right', render: (r) => money(r.total) },
        ]}
      />
    </div>
  );
}

export { DateRange, endOfDay, Field };
