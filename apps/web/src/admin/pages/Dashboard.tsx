import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { money } from '../../lib/format';
import { Card, PageHeader, Spinner, Stat } from '../../components/ui';
import { Table } from '../../components/DataTable';
import { useBranchScope } from '../AdminApp';

interface Dash {
  today: { sales: number; bills: number; voids: number; avgBasket: number; discounts: number; returns: number; netSales: number; grossProfit: number | null };
  byHour: { hour: number; total: number; bills: number }[];
  trend: { day: string; total: number; bills: number }[];
  topProducts: { productId: string; name: string; qty: number; revenue: number }[];
  lowStockCount: number;
  openShifts: number;
  branches: { id: string; code: string; name: string; total: number; bills: number }[];
}

function Bars({ data, label }: { data: { key: string; value: number }[]; label: (k: string) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex h-44 items-end gap-1">
      {data.map((d) => (
        <div key={d.key} className="group flex h-full flex-1 flex-col items-center gap-1" title={`${label(d.key)}: ${money(d.value)}`}>
          <div className="flex w-full flex-1 items-end">
            <div className="w-full rounded-t bg-brand/80 transition group-hover:bg-brand" style={{ height: `${(d.value / max) * 100}%`, minHeight: d.value ? 2 : 0 }} />
          </div>
          <div className="text-[10px] text-slate-500">{label(d.key)}</div>
        </div>
      ))}
    </div>
  );
}

export function Dashboard() {
  const branchId = useBranchScope();
  const q = useQuery({ queryKey: ['dashboard', branchId], queryFn: () => api<Dash>('GET', '/reports/dashboard' + qs({ branchId })), refetchInterval: 60_000 });
  if (!q.data) return <Spinner />;
  const d = q.data;
  const hours = Array.from({ length: 16 }, (_, i) => i + 7).map((h) => ({ key: String(h), value: d.byHour.find((x) => x.hour === h)?.total ?? 0 }));
  return (
    <div>
      <PageHeader title="Today" subtitle={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Net sales" value={money(d.today.netSales)} sub={`${d.today.bills} bills`} />
        <Stat label="Average bill" value={money(d.today.avgBasket)} />
        {d.today.grossProfit !== null && <Stat label="Gross profit" value={money(d.today.grossProfit)} sub="after VAT and cost" tone={d.today.grossProfit >= 0 ? 'green' : 'red'} />}
        <Stat label="Discounts" value={money(d.today.discounts)} />
        <Stat label="Returns" value={money(d.today.returns)} sub={`${d.today.voids} voided bills`} />
        <Stat label="Low stock items" value={<Link to="../stock" className="underline">{d.lowStockCount}</Link>} sub={`${d.openShifts} shifts open`} tone={d.lowStockCount ? 'red' : undefined} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Sales by hour">
          <Bars data={hours} label={(k) => k} />
        </Card>
        <Card title="Last 14 days">
          <Bars data={d.trend.map((t) => ({ key: t.day, value: t.total }))} label={(k) => k.slice(8)} />
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Top items today" padded={false}>
          <Table
            columns={[
              { key: 'name', header: 'Item' },
              { key: 'qty', header: 'Qty', align: 'right' },
              { key: 'revenue', header: 'Sales', align: 'right', render: (r) => money(r.revenue) },
            ]}
            rows={d.topProducts}
          />
        </Card>
        {d.branches.length > 0 && (
          <Card title="Branches today" padded={false}>
            <Table
              columns={[
                { key: 'name', header: 'Branch', render: (r) => `${r.name} (${r.code})` },
                { key: 'bills', header: 'Bills', align: 'right' },
                { key: 'total', header: 'Sales', align: 'right', render: (r) => money(r.total) },
              ]}
              rows={d.branches}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
