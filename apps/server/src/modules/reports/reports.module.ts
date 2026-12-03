import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { round2 } from '@pos/shared';
import { DbService } from '../../db/client';
import { CurrentUser, Perm, RequestUser, scopeBranch, seesAllBranches } from '../../common/auth';
import { SettingsService } from '../../common/services';
import { ZodPipe } from '../../common/zod';

const zRange = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  branchId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  days: z.coerce.number().int().min(1).max(365).default(30),
});
type Range = z.infer<typeof zRange>;

function startOfToday(tz: string) {
  // Midnight in the shop's time zone, expressed as a Date.
  const now = new Date();
  const local = new Date(now.toLocaleString('en-US', { timeZone: tz }));
  const offset = now.getTime() - local.getTime();
  local.setHours(0, 0, 0, 0);
  return new Date(local.getTime() + offset);
}

@Injectable()
export class ReportsService {
  constructor(
    private dbs: DbService,
    private settings: SettingsService,
  ) {}

  private async q<T = Record<string, unknown>>(query: SQL) {
    return (await this.dbs.db.execute(query)).rows as T[];
  }

  private async range(r: Range) {
    const tz = (await this.settings.get()).locale.timezone;
    const to = r.to ?? new Date();
    const from = r.from ?? new Date(startOfToday(tz).getTime() - 29 * 86_400_000);
    return { from, to, tz };
  }

  private branchCond(col: string, branchId?: string) {
    return branchId ? sql.raw(`AND ${col} = '${branchId.replace(/[^0-9a-f-]/gi, '')}'`) : sql``;
  }

  async dashboard(branchId: string | undefined, user: RequestUser) {
    const s = await this.settings.get();
    const tz = s.locale.timezone;
    const today = startOfToday(tz);
    const b = this.branchCond('branch_id', branchId);
    const bs = this.branchCond('s.branch_id', branchId);
    const financial = user.permissions.has('dashboard:view_financial');
    const [totals] = await this.q<Record<string, number>>(sql`
      SELECT
        COALESCE(SUM(total) FILTER (WHERE status='COMPLETED'),0)::float AS sales,
        COUNT(*) FILTER (WHERE status='COMPLETED')::int AS bills,
        COUNT(*) FILTER (WHERE status='VOIDED')::int AS voids,
        COALESCE(SUM(discount_total) FILTER (WHERE status='COMPLETED'),0)::float AS discounts,
        COALESCE(SUM(total - cost_total ${s.tax.pricesIncludeTax ? sql`- tax_total` : sql``}) FILTER (WHERE status='COMPLETED'),0)::float AS profit
      FROM sale WHERE created_at >= ${today} ${b}`);
    const [ret] = await this.q<{ returns: number }>(sql`SELECT COALESCE(SUM(total),0)::float AS returns FROM sale_return WHERE created_at >= ${today} ${b}`);
    const byHour = await this.q(sql`
      SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE ${tz})::int AS hour, SUM(total)::float AS total, COUNT(*)::int AS bills
      FROM sale WHERE status='COMPLETED' AND created_at >= ${today} ${b} GROUP BY 1 ORDER BY 1`);
    const trend = await this.q(sql`
      SELECT (created_at AT TIME ZONE ${tz})::date::text AS day, SUM(total)::float AS total, COUNT(*)::int AS bills
      FROM sale WHERE status='COMPLETED' AND created_at >= ${new Date(today.getTime() - 13 * 86_400_000)} ${b}
      GROUP BY 1 ORDER BY 1`);
    const top = await this.q(sql`
      SELECT l.product_id AS "productId", l.name, SUM(l.qty)::float AS qty, SUM(l.line_total)::float AS revenue
      FROM sale_line l JOIN sale s ON s.id = l.sale_id
      WHERE s.status='COMPLETED' AND s.created_at >= ${today} ${bs}
      GROUP BY 1,2 ORDER BY revenue DESC LIMIT 10`);
    const [low] = await this.q<{ n: number }>(sql`
      SELECT COUNT(*)::int AS n FROM product p
      WHERE p.is_active AND p.track_stock AND p.reorder_level > 0 AND
        COALESCE((SELECT ${branchId ? sql`qty FROM stock_level WHERE branch_id = ${branchId} AND` : sql`SUM(qty) FROM stock_level WHERE`} product_id = p.id),0) <= p.reorder_level`);
    const [open] = await this.q<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM shift WHERE status='OPEN' ${b}`);
    const branches =
      seesAllBranches(user) && !branchId
        ? await this.q(sql`
            SELECT br.id, br.code, br.name, COALESCE(SUM(s.total) FILTER (WHERE s.status='COMPLETED'),0)::float AS total,
              COUNT(s.id) FILTER (WHERE s.status='COMPLETED')::int AS bills
            FROM branch br LEFT JOIN sale s ON s.branch_id = br.id AND s.created_at >= ${today}
            WHERE br.is_active GROUP BY br.id ORDER BY br.code`)
        : [];
    return {
      today: {
        sales: round2(totals.sales),
        bills: totals.bills,
        voids: totals.voids,
        avgBasket: totals.bills ? round2(totals.sales / totals.bills) : 0,
        discounts: round2(totals.discounts),
        returns: round2(ret.returns),
        netSales: round2(totals.sales - ret.returns),
        grossProfit: financial ? round2(totals.profit) : null,
      },
      byHour,
      trend,
      topProducts: top,
      lowStockCount: low.n,
      openShifts: open.n,
      branches,
    };
  }

  /** Daily sales. Profit is after VAT when shelf prices include VAT. */
  async salesSummary(r: Range, branchId: string | undefined, financial: boolean) {
    const { from, to, tz } = await this.range(r);
    const inclusive = (await this.settings.get()).tax.pricesIncludeTax;
    const b = this.branchCond('branch_id', branchId);
    const rows = await this.q<Record<string, number | string>>(sql`
      WITH s AS (
        SELECT (created_at AT TIME ZONE ${tz})::date AS day, COUNT(*)::int AS bills, SUM(subtotal) AS gross, SUM(discount_total) AS discounts,
          SUM(tax_total) AS tax, SUM(total) AS sales, SUM(cost_total) AS cost
        FROM sale WHERE status='COMPLETED' AND created_at BETWEEN ${from} AND ${to} ${b} GROUP BY 1),
      r AS (
        SELECT (created_at AT TIME ZONE ${tz})::date AS day, SUM(total) AS returns, SUM(tax_total) AS returns_tax,
          SUM((SELECT COALESCE(SUM(qty*unit_cost),0) FROM sale_return_line WHERE return_id = sale_return.id AND restock)) AS returns_cost
        FROM sale_return WHERE created_at BETWEEN ${from} AND ${to} ${b} GROUP BY 1)
      SELECT COALESCE(s.day, r.day)::text AS day, COALESCE(bills,0) AS bills, COALESCE(gross,0)::float AS gross,
        COALESCE(discounts,0)::float AS discounts, COALESCE(tax,0)::float AS tax, COALESCE(sales,0)::float AS sales,
        COALESCE(returns,0)::float AS returns, (COALESCE(sales,0) - COALESCE(returns,0))::float AS net,
        (COALESCE(tax,0) - COALESCE(returns_tax,0))::float AS net_tax,
        (COALESCE(cost,0) - COALESCE(returns_cost,0))::float AS cost
      FROM s FULL JOIN r ON r.day = s.day ORDER BY 1`);
    const exTax = (x: Record<string, number | string>) => Number(x.net) - (inclusive ? Number(x.net_tax) : 0);
    const out = rows.map((x) => ({
      ...x,
      cost: financial ? round2(Number(x.cost)) : null,
      profit: financial ? round2(exTax(x) - Number(x.cost)) : null,
    }));
    const sum = (k: string) => round2(rows.reduce((a, x) => a + Number(x[k] ?? 0), 0));
    const netExTax = round2(rows.reduce((a, x) => a + exTax(x), 0));
    return {
      from,
      to,
      rows: out,
      totals: {
        bills: rows.reduce((a, x) => a + Number(x.bills), 0),
        gross: sum('gross'),
        discounts: sum('discounts'),
        tax: sum('tax'),
        sales: sum('sales'),
        returns: sum('returns'),
        net: sum('net'),
        netTax: sum('net_tax'),
        netExTax,
        cost: financial ? sum('cost') : null,
        profit: financial ? round2(netExTax - sum('cost')) : null,
      },
    };
  }

  async byPayment(r: Range, branchId?: string) {
    const { from, to } = await this.range(r);
    return this.q(sql`
      SELECT p.method::text AS method, COUNT(DISTINCT s.id)::int AS bills,
        (SUM(p.amount) - CASE WHEN p.method='CASH' THEN COALESCE((SELECT SUM(change_due) FROM sale x WHERE x.status='COMPLETED' AND x.created_at BETWEEN ${from} AND ${to} ${this.branchCond('x.branch_id', branchId)}),0) ELSE 0 END)::float AS amount
      FROM sale_payment p JOIN sale s ON s.id = p.sale_id
      WHERE s.status='COMPLETED' AND s.created_at BETWEEN ${from} AND ${to} ${this.branchCond('s.branch_id', branchId)}
      GROUP BY p.method ORDER BY amount DESC`);
  }

  async byCashier(r: Range, branchId?: string) {
    const { from, to } = await this.range(r);
    return this.q(sql`
      SELECT u.id, u.full_name AS name, COUNT(*) FILTER (WHERE s.status='COMPLETED')::int AS bills,
        COALESCE(SUM(s.total) FILTER (WHERE s.status='COMPLETED'),0)::float AS sales,
        COALESCE(SUM(s.discount_total) FILTER (WHERE s.status='COMPLETED'),0)::float AS discounts,
        COUNT(*) FILTER (WHERE s.status='VOIDED')::int AS voids
      FROM sale s JOIN app_user u ON u.id = s.cashier_id
      WHERE s.created_at BETWEEN ${from} AND ${to} ${this.branchCond('s.branch_id', branchId)}
      GROUP BY u.id ORDER BY sales DESC`);
  }

  async byCategory(r: Range, branchId: string | undefined, financial: boolean) {
    const { from, to } = await this.range(r);
    const rows = await this.q<Record<string, number | string>>(sql`
      SELECT COALESCE(c.name, 'Uncategorised') AS category, SUM(l.qty)::float AS qty, SUM(l.line_total)::float AS revenue,
        SUM(l.qty * l.unit_cost)::float AS cost
      FROM sale_line l JOIN sale s ON s.id = l.sale_id LEFT JOIN product p ON p.id = l.product_id LEFT JOIN category c ON c.id = p.category_id
      WHERE s.status='COMPLETED' AND s.created_at BETWEEN ${from} AND ${to} ${this.branchCond('s.branch_id', branchId)}
      GROUP BY 1 ORDER BY revenue DESC`);
    return rows.map((x) => ({ ...x, cost: financial ? round2(Number(x.cost)) : null, profit: financial ? round2(Number(x.revenue) - Number(x.cost)) : null }));
  }

  async products(r: Range, branchId: string | undefined, financial: boolean) {
    const { from, to } = await this.range(r);
    const rows = await this.q<Record<string, number | string>>(sql`
      SELECT l.product_id AS "productId", p.sku, l.name, SUM(l.qty - l.returned_qty)::float AS qty,
        SUM(l.line_total * (1 - l.returned_qty / NULLIF(l.qty,0)))::float AS revenue,
        SUM((l.qty - l.returned_qty) * l.unit_cost)::float AS cost, SUM(l.discount)::float AS discount
      FROM sale_line l JOIN sale s ON s.id = l.sale_id LEFT JOIN product p ON p.id = l.product_id
      WHERE s.status='COMPLETED' AND s.created_at BETWEEN ${from} AND ${to} ${this.branchCond('s.branch_id', branchId)}
      GROUP BY 1,2,3 ORDER BY revenue DESC LIMIT ${r.limit}`);
    return rows.map((x) => ({
      ...x,
      revenue: round2(Number(x.revenue)),
      cost: financial ? round2(Number(x.cost)) : null,
      profit: financial ? round2(Number(x.revenue) - Number(x.cost)) : null,
      margin: financial && Number(x.revenue) ? round2(((Number(x.revenue) - Number(x.cost)) / Number(x.revenue)) * 100) : null,
    }));
  }

  async profitLoss(r: Range, branchId?: string) {
    const { from, to } = await this.range(r);
    const summary = await this.salesSummary(r, branchId, true);
    const expenses = await this.q<{ category: string; amount: number }>(sql`
      SELECT COALESCE(c.name, 'Other') AS category, SUM(e.amount)::float AS amount
      FROM expense e LEFT JOIN expense_category c ON c.id = e.category_id
      WHERE e.expense_date BETWEEN ${from} AND ${to} ${this.branchCond('e.branch_id', branchId)}
      GROUP BY 1 ORDER BY amount DESC`);
    const [adj] = await this.q<{ loss: number }>(sql`
      SELECT COALESCE(-SUM(qty * unit_cost) FILTER (WHERE qty < 0),0)::float AS loss
      FROM stock_movement WHERE type='ADJUSTMENT' AND created_at BETWEEN ${from} AND ${to} ${this.branchCond('branch_id', branchId)}`);
    const totalExpenses = round2(expenses.reduce((a, e) => a + e.amount, 0));
    const t = summary.totals;
    const grossProfit = t.profit ?? 0;
    return {
      from,
      to,
      revenue: t.sales,
      returns: t.returns,
      netRevenue: t.net,
      outputTax: t.netTax,
      netRevenueExTax: t.netExTax,
      costOfSales: t.cost,
      grossProfit,
      grossMargin: t.netExTax ? round2((grossProfit / t.netExTax) * 100) : 0,
      stockLoss: round2(adj.loss),
      expenses,
      totalExpenses,
      netProfit: round2(grossProfit - adj.loss - totalExpenses),
    };
  }

  async tax(r: Range, branchId?: string) {
    const { from, to } = await this.range(r);
    return this.q(sql`
      SELECT l.tax_rate::float AS rate, SUM(l.line_total)::float AS sales, SUM(l.tax_amount)::float AS tax
      FROM sale_line l JOIN sale s ON s.id = l.sale_id
      WHERE s.status='COMPLETED' AND s.created_at BETWEEN ${from} AND ${to} ${this.branchCond('s.branch_id', branchId)}
      GROUP BY 1 ORDER BY 1`);
  }

  async branches(r: Range) {
    const { from, to } = await this.range(r);
    return this.q(sql`
      SELECT br.id, br.code, br.name,
        COUNT(s.id) FILTER (WHERE s.status='COMPLETED')::int AS bills,
        COALESCE(SUM(s.total) FILTER (WHERE s.status='COMPLETED'),0)::float AS sales,
        COALESCE(SUM(s.total - s.cost_total) FILTER (WHERE s.status='COMPLETED'),0)::float AS profit,
        COALESCE((SELECT SUM(total) FROM sale_return WHERE branch_id = br.id AND created_at BETWEEN ${from} AND ${to}),0)::float AS returns,
        COALESCE((SELECT SUM(amount) FROM expense WHERE branch_id = br.id AND expense_date BETWEEN ${from} AND ${to}),0)::float AS expenses
      FROM branch br LEFT JOIN sale s ON s.branch_id = br.id AND s.created_at BETWEEN ${from} AND ${to}
      GROUP BY br.id ORDER BY sales DESC`);
  }

  async stockValuation(branchId?: string) {
    return this.q(sql`
      SELECT COALESCE(c.name,'Uncategorised') AS category, COUNT(*)::int AS items,
        SUM(GREATEST(sl.qty,0))::float AS qty,
        SUM(GREATEST(sl.qty,0) * COALESCE(NULLIF(sl.avg_cost,0), p.cost_price))::float AS "costValue",
        SUM(GREATEST(sl.qty,0) * p.sell_price)::float AS "retailValue"
      FROM stock_level sl JOIN product p ON p.id = sl.product_id LEFT JOIN category c ON c.id = p.category_id
      WHERE p.track_stock ${this.branchCond('sl.branch_id', branchId)}
      GROUP BY 1 ORDER BY "costValue" DESC`);
  }

  /** Stock received with an expiry date inside the next N days. */
  async expiring(days: number, branchId?: string) {
    return this.q(sql`
      SELECT g.number AS grn, g.branch_id AS "branchId", p.name, p.sku, l.batch_no AS "batchNo", l.expiry_date AS "expiryDate",
        (l.qty + l.free_qty)::float AS "receivedQty",
        COALESCE((SELECT qty FROM stock_level WHERE product_id = p.id AND branch_id = g.branch_id),0)::float AS "currentStock"
      FROM goods_receipt_line l JOIN goods_receipt g ON g.id = l.receipt_id JOIN product p ON p.id = l.product_id
      WHERE l.expiry_date IS NOT NULL AND l.expiry_date <= now() + (${days} || ' days')::interval ${this.branchCond('g.branch_id', branchId)}
      ORDER BY l.expiry_date LIMIT 500`);
  }

  /** Items with stock but no sales in the period. */
  async slowMoving(r: Range, branchId?: string) {
    const { from } = await this.range(r);
    return this.q(sql`
      SELECT p.id, p.sku, p.name, SUM(sl.qty)::float AS qty, MAX(s.created_at) AS "lastSold"
      FROM product p JOIN stock_level sl ON sl.product_id = p.id ${this.branchCond('sl.branch_id', branchId)}
      LEFT JOIN sale_line l ON l.product_id = p.id LEFT JOIN sale s ON s.id = l.sale_id AND s.status='COMPLETED'
      WHERE p.is_active AND sl.qty > 0
      GROUP BY p.id HAVING MAX(s.created_at) IS NULL OR MAX(s.created_at) < ${from}
      ORDER BY qty DESC LIMIT ${r.limit}`);
  }
}

@Controller('reports')
export class ReportsController {
  constructor(private svc: ReportsService) {}

  @Get('dashboard')
  @Perm('dashboard:view')
  dashboard(@Query('branchId') branchId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.dashboard(scopeBranch(u, branchId), u);
  }

  @Get('sales-summary')
  @Perm('reports:sales')
  summary(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.salesSummary(r, scopeBranch(u, r.branchId), u.permissions.has('reports:financial'));
  }

  @Get('by-payment')
  @Perm('reports:sales')
  byPayment(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.byPayment(r, scopeBranch(u, r.branchId));
  }

  @Get('by-cashier')
  @Perm('reports:sales')
  byCashier(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.byCashier(r, scopeBranch(u, r.branchId));
  }

  @Get('by-category')
  @Perm('reports:sales')
  byCategory(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.byCategory(r, scopeBranch(u, r.branchId), u.permissions.has('reports:financial'));
  }

  @Get('products')
  @Perm('reports:sales', 'reports:stock')
  products(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.products(r, scopeBranch(u, r.branchId), u.permissions.has('reports:financial'));
  }

  @Get('profit-loss')
  @Perm('reports:financial')
  pl(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.profitLoss(r, scopeBranch(u, r.branchId));
  }

  @Get('tax')
  @Perm('reports:financial')
  tax(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.tax(r, scopeBranch(u, r.branchId));
  }

  @Get('branches')
  @Perm('reports:all_branches')
  branches(@Query(new ZodPipe(zRange)) r: Range) {
    return this.svc.branches(r);
  }

  @Get('stock-valuation')
  @Perm('reports:stock', 'reports:financial')
  valuation(@Query('branchId') branchId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.stockValuation(scopeBranch(u, branchId));
  }

  @Get('expiring')
  @Perm('reports:stock')
  expiring(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.expiring(r.days, scopeBranch(u, r.branchId));
  }

  @Get('slow-moving')
  @Perm('reports:stock')
  slow(@Query(new ZodPipe(zRange)) r: Range, @CurrentUser() u: RequestUser) {
    return this.svc.slowMoving(r, scopeBranch(u, r.branchId));
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
