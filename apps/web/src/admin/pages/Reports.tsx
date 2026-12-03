import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { paymentLabel } from '@pos/shared';
import { api, qs } from '../../lib/api';
import { useCan } from '../../lib/session';
import { date, downloadCsv, money, toInputDate, daysAgo } from '../../lib/format';
import { Button, Card, Input, PageHeader, Spinner, Stat, Tabs } from '../../components/ui';
import { Column, Table } from '../../components/DataTable';
import { useBranchScope } from '../AdminApp';
import { DateRange, endOfDay } from './Sales';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;

type Tab = 'summary' | 'pl' | 'products' | 'category' | 'payment' | 'cashier' | 'tax' | 'branches' | 'valuation' | 'expiring' | 'slow';

function ReportTable({ path, params, columns, title }: { path: string; params: Record<string, unknown>; columns: Column<R>[]; title: string }) {
  const q = useQuery({ queryKey: ['report', path, params], queryFn: () => api<R[]>('GET', path + qs(params)) });
  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Button size="sm" variant="secondary" disabled={!q.data?.length} onClick={() => downloadCsv(`${title}.csv`, q.data ?? [])}>
          Export CSV
        </Button>
      </div>
      <Table rows={q.data ?? []} loading={q.isLoading} columns={columns} />
    </div>
  );
}

export function ReportsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(29)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const [days, setDays] = useState('30');
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'summary', label: 'Daily sales', show: can('reports:sales') },
    { id: 'pl', label: 'Profit & loss', show: can('reports:financial') },
    { id: 'products', label: 'By item', show: can('reports:sales') },
    { id: 'category', label: 'By category', show: can('reports:sales') },
    { id: 'payment', label: 'By payment', show: can('reports:sales') },
    { id: 'cashier', label: 'By cashier', show: can('reports:sales') },
    { id: 'tax', label: 'VAT', show: can('reports:financial') },
    { id: 'branches', label: 'Branches', show: can('reports:all_branches') },
    { id: 'valuation', label: 'Stock value', show: can('reports:stock') || can('reports:financial') },
    { id: 'expiring', label: 'Expiring', show: can('reports:stock') },
    { id: 'slow', label: 'Slow moving', show: can('reports:stock') },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<Tab>(visible[0]?.id ?? 'summary');
  const params = { branchId, from, to: endOfDay(to) };
  const fin = can('reports:financial');
  return (
    <div>
      <PageHeader title="Reports" actions={<DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />} />
      <Tabs tabs={visible} value={tab} onChange={setTab} />
      {tab === 'summary' && <SummaryReport params={params} financial={fin} />}
      {tab === 'pl' && <PLReport params={params} />}
      {tab === 'products' && (
        <ReportTable title="items" path="/reports/products" params={{ ...params, limit: 500 }} columns={[
          { key: 'sku', header: 'SKU' },
          { key: 'name', header: 'Item' },
          { key: 'qty', header: 'Qty sold', align: 'right', render: (r: R) => Number(r.qty).toFixed(2).replace(/\.00$/, '') },
          { key: 'revenue', header: 'Sales', align: 'right', render: (r: R) => money(r.revenue) },
          ...(fin ? [{ key: 'profit', header: 'Profit', align: 'right' as const, render: (r: R) => money(r.profit) }, { key: 'margin', header: 'Margin %', align: 'right' as const }] : []),
        ]} />
      )}
      {tab === 'category' && (
        <ReportTable title="categories" path="/reports/by-category" params={params} columns={[
          { key: 'category', header: 'Category' },
          { key: 'qty', header: 'Qty', align: 'right' },
          { key: 'revenue', header: 'Sales', align: 'right', render: (r: R) => money(r.revenue) },
          ...(fin ? [{ key: 'profit', header: 'Profit', align: 'right' as const, render: (r: R) => money(r.profit) }] : []),
        ]} />
      )}
      {tab === 'payment' && (
        <ReportTable title="payments" path="/reports/by-payment" params={params} columns={[
          { key: 'method', header: 'Method', render: (r: R) => paymentLabel(r.method) },
          { key: 'bills', header: 'Bills', align: 'right' },
          { key: 'amount', header: 'Amount', align: 'right', render: (r: R) => money(r.amount) },
        ]} />
      )}
      {tab === 'cashier' && (
        <ReportTable title="cashiers" path="/reports/by-cashier" params={params} columns={[
          { key: 'name', header: 'Cashier' },
          { key: 'bills', header: 'Bills', align: 'right' },
          { key: 'sales', header: 'Sales', align: 'right', render: (r: R) => money(r.sales) },
          { key: 'discounts', header: 'Discounts', align: 'right', render: (r: R) => money(r.discounts) },
          { key: 'voids', header: 'Voids', align: 'right' },
        ]} />
      )}
      {tab === 'tax' && (
        <ReportTable title="vat" path="/reports/tax" params={params} columns={[
          { key: 'rate', header: 'Rate %' },
          { key: 'sales', header: 'Sales', align: 'right', render: (r: R) => money(r.sales) },
          { key: 'tax', header: 'VAT', align: 'right', render: (r: R) => money(r.tax) },
        ]} />
      )}
      {tab === 'branches' && (
        <ReportTable title="branches" path="/reports/branches" params={{ from, to: endOfDay(to) }} columns={[
          { key: 'name', header: 'Branch' },
          { key: 'bills', header: 'Bills', align: 'right' },
          { key: 'sales', header: 'Sales', align: 'right', render: (r: R) => money(r.sales) },
          { key: 'returns', header: 'Returns', align: 'right', render: (r: R) => money(r.returns) },
          { key: 'expenses', header: 'Expenses', align: 'right', render: (r: R) => money(r.expenses) },
          ...(fin ? [{ key: 'profit', header: 'Margin (before VAT)', align: 'right' as const, render: (r: R) => money(r.profit) }] : []),
        ]} />
      )}
      {tab === 'valuation' && (
        <ReportTable title="stock-value" path="/reports/stock-valuation" params={{ branchId }} columns={[
          { key: 'category', header: 'Category' },
          { key: 'items', header: 'Items', align: 'right' },
          { key: 'qty', header: 'Units', align: 'right' },
          { key: 'costValue', header: 'At cost', align: 'right', render: (r: R) => money(r.costValue) },
          { key: 'retailValue', header: 'At selling price', align: 'right', render: (r: R) => money(r.retailValue) },
        ]} />
      )}
      {tab === 'expiring' && (
        <>
          <div className="mb-2 flex items-center gap-2 text-sm">Expiring within <Input className="w-20" value={days} onChange={(e) => setDays(e.target.value)} /> days</div>
          <ReportTable title="expiring" path="/reports/expiring" params={{ branchId, days: Number(days) || 30 }} columns={[
            { key: 'expiryDate', header: 'Expiry', render: (r: R) => date(r.expiryDate) },
            { key: 'name', header: 'Item' },
            { key: 'batchNo', header: 'Batch' },
            { key: 'grn', header: 'GRN' },
            { key: 'receivedQty', header: 'Received', align: 'right' },
            { key: 'currentStock', header: 'In stock now', align: 'right' },
          ]} />
        </>
      )}
      {tab === 'slow' && (
        <ReportTable title="slow-moving" path="/reports/slow-moving" params={{ ...params, limit: 300 }} columns={[
          { key: 'sku', header: 'SKU' },
          { key: 'name', header: 'Item' },
          { key: 'qty', header: 'In stock', align: 'right' },
          { key: 'lastSold', header: 'Last sold', render: (r: R) => (r.lastSold ? date(r.lastSold) : 'Never') },
        ]} />
      )}
    </div>
  );
}

function SummaryReport({ params, financial }: { params: Record<string, unknown>; financial: boolean }) {
  const q = useQuery({ queryKey: ['summary', params], queryFn: () => api<{ rows: Record<string, number | string | null>[]; totals: Record<string, number | null> }>('GET', '/reports/sales-summary' + qs(params)) });
  if (!q.data) return <Spinner />;
  const t = q.data.totals;
  return (
    <div>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Net sales" value={money(t.net)} sub={`${t.bills} bills`} />
        <Stat label="Discounts" value={money(t.discounts)} />
        <Stat label="Returns" value={money(t.returns)} />
        <Stat label="VAT" value={money(t.netTax)} />
        {financial && <Stat label="Gross profit" value={money(t.profit)} tone={(t.profit ?? 0) >= 0 ? 'green' : 'red'} />}
      </div>
      <div className="mb-2 flex justify-end">
        <Button size="sm" variant="secondary" onClick={() => downloadCsv('daily-sales.csv', q.data.rows)}>Export CSV</Button>
      </div>
      <Table rows={q.data.rows} columns={[
        { key: 'day', header: 'Day', render: (r) => date(String(r.day)) },
        { key: 'bills', header: 'Bills', align: 'right' },
        { key: 'gross', header: 'Before discount', align: 'right', render: (r) => money(r.gross) },
        { key: 'discounts', header: 'Discounts', align: 'right', render: (r) => money(r.discounts) },
        { key: 'returns', header: 'Returns', align: 'right', render: (r) => money(r.returns) },
        { key: 'net', header: 'Net sales', align: 'right', render: (r) => money(r.net) },
        ...(financial ? [{ key: 'cost', header: 'Cost', align: 'right' as const, render: (r: Record<string, unknown>) => money(r.cost as number) }, { key: 'profit', header: 'Profit', align: 'right' as const, render: (r: Record<string, unknown>) => money(r.profit as number) }] : []),
      ]} />
    </div>
  );
}

function PLReport({ params }: { params: Record<string, unknown> }) {
  const q = useQuery({ queryKey: ['pl', params], queryFn: () => api<Record<string, number> & { expenses: { category: string; amount: number }[] }>('GET', '/reports/profit-loss' + qs(params)) });
  if (!q.data) return <Spinner />;
  const d = q.data;
  const line = (label: string, v: number, bold = false, indent = false) => (
    <div className={`flex justify-between border-b border-slate-100 py-1.5 ${bold ? 'font-bold' : ''} ${indent ? 'pl-4 text-slate-600' : ''}`}>
      <span>{label}</span>
      <span className="num">{money(v)}</span>
    </div>
  );
  return (
    <Card className="max-w-xl" title="Profit & loss">
      {line('Sales', d.revenue)}
      {line('Less returns', -d.returns)}
      {line('Net sales (with VAT)', d.netRevenue, true)}
      {line('Less VAT collected', -d.outputTax)}
      {line('Net sales (before VAT)', d.netRevenueExTax, true)}
      {line('Cost of goods sold', -d.costOfSales)}
      {line(`Gross profit (${d.grossMargin}%)`, d.grossProfit, true)}
      {line('Stock losses (adjustments)', -d.stockLoss)}
      {d.expenses.map((e) => <div key={e.category}>{line(e.category, -e.amount, false, true)}</div>)}
      {line('Total expenses', -d.totalExpenses)}
      <div className={`mt-2 flex justify-between rounded-lg p-3 text-lg font-bold ${d.netProfit >= 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
        <span>Net profit</span>
        <span className="num">{money(d.netProfit)}</span>
      </div>
      <p className="mt-2 text-xs text-slate-500">Cost of goods uses the weighted average cost at the time of each sale.</p>
    </Card>
  );
}
