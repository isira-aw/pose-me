import { Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, gte, lte, sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { round2 } from '@pos/shared';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, RequestUser, requireBranch, scopeBranch } from '../../common/auth';
import { ApprovalService, AuditService, NodeService, SequenceService, SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { PageQuery, zPage, ZodPipe } from '../../common/zod';

const { shift, cashMovement, expense, expenseCategory, user: userT, terminal } = schema;

export interface ShiftSummary {
  shiftId: string;
  salesCount: number;
  voidCount: number;
  returnCount: number;
  grossSales: number;
  discounts: number;
  returnsTotal: number;
  netSales: number;
  byMethod: Record<string, number>;
  openingFloat: number;
  cashSales: number;
  cashRefunds: number;
  payIns: number;
  payOuts: number;
  drops: number;
  cashExpenses: number;
  customerCashPayments: number;
  expectedCash: number;
}

const zExpense = z.object({
  branchId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional().nullable(),
  amount: z.coerce.number().positive(),
  method: z.enum(['CASH', 'CARD', 'QR', 'BANK']).default('CASH'),
  shiftId: z.string().uuid().optional().nullable(),
  payee: z.string().max(120).optional().nullable(),
  reference: z.string().max(100).optional().nullable(),
  note: z.string().max(500).optional().nullable(),
  expenseDate: z.coerce.date().optional(),
});

@Injectable()
export class CashService {
  constructor(
    private dbs: DbService,
    private seq: SequenceService,
    private node: NodeService,
    private audit: AuditService,
    private approvals: ApprovalService,
    private settings: SettingsService,
  ) {}

  async current(user: RequestUser) {
    if (!user.terminalId) return null;
    const sh = await this.dbs.db.query.shift.findFirst({ where: and(eq(shift.terminalId, user.terminalId), eq(shift.status, 'OPEN')) });
    if (!sh) return null;
    const u = await this.dbs.db.query.user.findFirst({ where: eq(userT.id, sh.userId), columns: { fullName: true } });
    return { ...sh, userName: u?.fullName };
  }

  async open(user: RequestUser, openingFloat: number) {
    if (!user.terminalId || !user.terminalBranchId) throw new BusinessError('Open shifts on a paired till');
    const existing = await this.current(user);
    if (existing) throw new BusinessError(`A shift is already open on this till (${existing.userName})`);
    return this.dbs.tx(async (tx) => {
      const term = await tx.query.terminal.findFirst({ where: eq(terminal.id, user.terminalId!) });
      const number = await this.seq.docNumber(tx, `${await this.node.branchCode(user.terminalBranchId!)}-${term!.code}`, 'SH', 5);
      const [sh] = await tx
        .insert(shift)
        .values({ number, branchId: user.terminalBranchId!, terminalId: user.terminalId!, userId: user.id, openingFloat: round2(openingFloat) })
        .returning();
      await this.audit.log(tx, user, 'SHIFT_OPENED', 'shift', sh.id, { number, openingFloat }, sh.branchId);
      return sh;
    });
  }

  async summary(shiftId: string): Promise<ShiftSummary> {
    const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, shiftId) });
    if (!sh) throw new NotFoundException('Shift not found');
    const r = await this.dbs.db.execute<Record<string, number>>(sql`
      SELECT
        (SELECT count(*) FROM sale WHERE shift_id = ${shiftId} AND status = 'COMPLETED')::int AS sales_count,
        (SELECT count(*) FROM sale WHERE shift_id = ${shiftId} AND status = 'VOIDED')::int AS void_count,
        (SELECT count(*) FROM sale_return WHERE shift_id = ${shiftId})::int AS return_count,
        COALESCE((SELECT SUM(total) FROM sale WHERE shift_id = ${shiftId} AND status = 'COMPLETED'),0)::float AS gross,
        COALESCE((SELECT SUM(discount_total) FROM sale WHERE shift_id = ${shiftId} AND status = 'COMPLETED'),0)::float AS discounts,
        COALESCE((SELECT SUM(total) FROM sale_return WHERE shift_id = ${shiftId}),0)::float AS returns_total,
        COALESCE((SELECT SUM(p.amount) FROM sale_payment p JOIN sale s ON s.id = p.sale_id
                  WHERE s.shift_id = ${shiftId} AND s.status = 'COMPLETED' AND p.method = 'CASH'),0)::float
          - COALESCE((SELECT SUM(change_due) FROM sale WHERE shift_id = ${shiftId} AND status = 'COMPLETED'),0)::float AS cash_sales,
        COALESCE((SELECT SUM(total) FROM sale_return WHERE shift_id = ${shiftId} AND refund_method = 'CASH'),0)::float AS cash_refunds,
        COALESCE((SELECT SUM(amount) FROM cash_movement WHERE shift_id = ${shiftId} AND type = 'PAY_IN'),0)::float AS pay_ins,
        COALESCE((SELECT SUM(amount) FROM cash_movement WHERE shift_id = ${shiftId} AND type = 'PAY_OUT'),0)::float AS pay_outs,
        COALESCE((SELECT SUM(amount) FROM cash_movement WHERE shift_id = ${shiftId} AND type = 'DROP'),0)::float AS drops,
        COALESCE((SELECT SUM(amount) FROM expense WHERE shift_id = ${shiftId} AND method = 'CASH'),0)::float AS cash_expenses,
        COALESCE((SELECT -SUM(amount) FROM customer_account_entry WHERE shift_id = ${shiftId} AND method = 'CASH'),0)::float AS customer_cash,
        COALESCE((SELECT SUM(change_due) FROM sale WHERE shift_id = ${shiftId} AND status = 'COMPLETED'),0)::float AS change_total`);
    const m = await this.dbs.db.execute<{ method: string; amount: number }>(sql`
      SELECT p.method::text AS method, SUM(p.amount)::float AS amount FROM sale_payment p JOIN sale s ON s.id = p.sale_id
      WHERE s.shift_id = ${shiftId} AND s.status = 'COMPLETED' GROUP BY p.method`);
    const x = r.rows[0];
    const byMethod: Record<string, number> = {};
    for (const row of m.rows) byMethod[row.method] = round2(row.amount);
    // Cash taken minus change given back is what stayed in the drawer.
    if (byMethod.CASH !== undefined) byMethod.CASH = round2(byMethod.CASH - x.change_total);
    const opening = Number(sh.openingFloat);
    const expected = round2(opening + x.cash_sales - x.cash_refunds + x.pay_ins - x.pay_outs - x.drops - x.cash_expenses + x.customer_cash);
    return {
      shiftId,
      salesCount: x.sales_count,
      voidCount: x.void_count,
      returnCount: x.return_count,
      grossSales: round2(x.gross),
      discounts: round2(x.discounts),
      returnsTotal: round2(x.returns_total),
      netSales: round2(x.gross - x.returns_total),
      byMethod,
      openingFloat: opening,
      cashSales: round2(x.cash_sales),
      cashRefunds: round2(x.cash_refunds),
      payIns: round2(x.pay_ins),
      payOuts: round2(x.pay_outs),
      drops: round2(x.drops),
      cashExpenses: round2(x.cash_expenses),
      customerCashPayments: round2(x.customer_cash),
      expectedCash: expected,
    };
  }

  /** X report. With blind close a cashier does not see the expected cash. */
  async xReport(shiftId: string, user: RequestUser) {
    const s = await this.summary(shiftId);
    const st = await this.settings.get();
    if (st.shifts.blindClose && user.role === 'CASHIER') {
      return { ...s, expectedCash: null, cashSales: null, byMethod: { ...s.byMethod, CASH: null } };
    }
    return s;
  }

  async close(shiftId: string, body: { countedCash: number; denominations?: Record<string, number>; note?: string | null }, user: RequestUser) {
    const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, shiftId) });
    if (!sh) throw new NotFoundException('Shift not found');
    if (sh.status !== 'OPEN') throw new BusinessError('Shift is already closed');
    if (sh.userId !== user.id && !user.permissions.has('cash:reconcile')) throw new BusinessError('Only the cashier or a manager can close this shift', 403);
    const s = await this.summary(shiftId);
    const variance = round2(body.countedCash - s.expectedCash);
    const [closed] = await this.dbs.db
      .update(shift)
      .set({
        status: 'CLOSED',
        closedAt: new Date(),
        expectedCash: s.expectedCash,
        countedCash: round2(body.countedCash),
        variance,
        denominations: body.denominations ?? null,
        summary: s as unknown as object,
        closeNote: body.note ?? null,
        closedById: user.id,
      })
      .where(and(eq(shift.id, shiftId), eq(shift.status, 'OPEN')))
      .returning();
    if (!closed) throw new BusinessError('Shift was closed by someone else');
    await this.audit.log(null, user, 'SHIFT_CLOSED', 'shift', shiftId, { number: sh.number, expected: s.expectedCash, counted: body.countedCash, variance }, sh.branchId);
    return { shift: closed, summary: s, variance };
  }

  async list(q: PageQuery & { status?: 'OPEN' | 'CLOSED' }, branchId: string | undefined, onlyUserId?: string) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(shift.branchId, branchId));
    if (onlyUserId) where.push(eq(shift.userId, onlyUserId));
    if (q.status) where.push(eq(shift.status, q.status));
    if (q.from) where.push(gte(shift.openedAt, q.from));
    if (q.to) where.push(lte(shift.openedAt, q.to));
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ s: shift, userName: userT.fullName, terminalCode: terminal.code })
      .from(shift)
      .leftJoin(userT, eq(userT.id, shift.userId))
      .leftJoin(terminal, eq(terminal.id, shift.terminalId))
      .where(cond)
      .orderBy(desc(shift.openedAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(shift).where(cond);
    return { rows: rows.map((r) => ({ ...r.s, userName: r.userName, terminalCode: r.terminalCode })), total: count, page: q.page, pageSize: q.pageSize };
  }

  async cashMove(body: { shiftId: string; type: 'PAY_IN' | 'PAY_OUT' | 'DROP'; amount: number; reason: string; overrideTokens?: Record<string, string> }, user: RequestUser) {
    const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, body.shiftId) });
    if (!sh || sh.status !== 'OPEN') throw new BusinessError('Shift is not open');
    const approver = await this.approvals.require(user, 'cash:pay_in_out', body.overrideTokens?.['cash:pay_in_out'], body.type.toLowerCase().replace('_', ' '));
    if (body.type !== 'PAY_IN') {
      const s = await this.summary(body.shiftId);
      if (body.amount > s.expectedCash + 0.005) throw new BusinessError('Not that much cash in the drawer');
    }
    const [m] = await this.dbs.db
      .insert(cashMovement)
      .values({ shiftId: sh.id, branchId: sh.branchId, type: body.type, amount: round2(body.amount), reason: body.reason, userId: user.id, approvedById: approver !== user.id ? approver : null })
      .returning();
    await this.audit.log(null, user, 'CASH_' + body.type, 'cash_movement', m.id, { amount: body.amount, reason: body.reason }, sh.branchId);
    return m;
  }

  async movements(shiftId: string) {
    return this.dbs.db.select().from(cashMovement).where(eq(cashMovement.shiftId, shiftId)).orderBy(desc(cashMovement.createdAt));
  }

  // ---------- Expenses ----------

  async createExpense(body: z.infer<typeof zExpense>, branchId: string, user: RequestUser) {
    if (body.shiftId) {
      const sh = await this.dbs.db.query.shift.findFirst({ where: eq(shift.id, body.shiftId) });
      if (!sh || sh.status !== 'OPEN') throw new BusinessError('Shift is not open');
      if (body.method === 'CASH') {
        const s = await this.summary(body.shiftId);
        if (body.amount > s.expectedCash + 0.005) throw new BusinessError('Not that much cash in the drawer');
      }
    }
    return this.dbs.tx(async (tx) => {
      const number = await this.seq.docNumber(tx, await this.node.branchCode(branchId), 'EXP');
      const { branchId: _b, ...data } = body;
      const [e] = await tx.insert(expense).values({ ...data, number, branchId, userId: user.id }).returning();
      await this.audit.log(tx, user, 'EXPENSE_CREATED', 'expense', e.id, { number, amount: e.amount }, branchId);
      return e;
    });
  }

  async expenses(q: PageQuery & { categoryId?: string }, branchId: string | undefined) {
    const where: SQL[] = [];
    if (branchId) where.push(eq(expense.branchId, branchId));
    if (q.categoryId) where.push(eq(expense.categoryId, q.categoryId));
    if (q.from) where.push(gte(expense.expenseDate, q.from));
    if (q.to) where.push(lte(expense.expenseDate, q.to));
    const cond = where.length ? and(...where) : undefined;
    const rows = await this.dbs.db
      .select({ e: expense, categoryName: expenseCategory.name, userName: userT.fullName })
      .from(expense)
      .leftJoin(expenseCategory, eq(expenseCategory.id, expense.categoryId))
      .leftJoin(userT, eq(userT.id, expense.userId))
      .where(cond)
      .orderBy(desc(expense.expenseDate))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const [agg] = await this.dbs.db.select({ count: sql<number>`count(*)::int`, sum: sql<number>`COALESCE(SUM(${expense.amount}),0)::float` }).from(expense).where(cond);
    return { rows: rows.map((r) => ({ ...r.e, categoryName: r.categoryName, userName: r.userName })), total: agg.count, sum: agg.sum, page: q.page, pageSize: q.pageSize };
  }

  categories() {
    return this.dbs.db.select().from(expenseCategory).orderBy(expenseCategory.name);
  }

  async saveCategory(id: string | null, data: { name: string; isActive?: boolean }) {
    if (id) return (await this.dbs.db.update(expenseCategory).set(data).where(eq(expenseCategory.id, id)).returning())[0];
    return (await this.dbs.db.insert(expenseCategory).values(data).returning())[0];
  }
}

@Controller('cash')
export class CashController {
  constructor(private svc: CashService) {}

  @Get('shifts/current')
  @Perm('cash:open_shift', 'sales:create')
  current(@CurrentUser() u: RequestUser) {
    return this.svc.current(u).then((s) => s ?? { shift: null });
  }

  @Post('shifts/open')
  @Perm('cash:open_shift')
  open(@Body(new ZodPipe(z.object({ openingFloat: z.coerce.number().min(0) }))) b: { openingFloat: number }, @CurrentUser() u: RequestUser) {
    return this.svc.open(u, b.openingFloat);
  }

  @Get('shifts')
  @Perm('cash:view', 'cash:reconcile', 'reports:own_shift', 'reports:financial')
  list(@Query(new ZodPipe(zPage.extend({ status: z.enum(['OPEN', 'CLOSED']).optional() }))) q: PageQuery & { status?: 'OPEN' | 'CLOSED' }, @CurrentUser() u: RequestUser) {
    const own = !u.permissions.has('cash:view') && !u.permissions.has('reports:financial') ? u.id : undefined;
    return this.svc.list(q, scopeBranch(u, q.branchId), own);
  }

  @Get('shifts/:id/summary')
  @Perm('cash:close_shift', 'cash:view', 'reports:own_shift', 'reports:financial')
  summary(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.xReport(id, u);
  }

  @Get('shifts/:id/movements')
  @Perm('cash:close_shift', 'cash:view')
  movements(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.movements(id);
  }

  @Post('shifts/:id/close')
  @Perm('cash:close_shift')
  @HttpCode(200)
  close(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ countedCash: z.coerce.number().min(0), denominations: z.record(z.coerce.number().int().min(0)).optional(), note: z.string().max(500).optional().nullable() })))
    b: { countedCash: number; denominations?: Record<string, number>; note?: string | null },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.close(id, b, u);
  }

  @Post('movements')
  @Perm('cash:pay_in_out')
  move(
    @Body(
      new ZodPipe(
        z.object({
          shiftId: z.string().uuid(),
          type: z.enum(['PAY_IN', 'PAY_OUT', 'DROP']),
          amount: z.coerce.number().positive(),
          reason: z.string().trim().min(2).max(200),
          overrideTokens: z.record(z.string()).optional(),
        }),
      ),
    )
    b: { shiftId: string; type: 'PAY_IN' | 'PAY_OUT' | 'DROP'; amount: number; reason: string; overrideTokens?: Record<string, string> },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.cashMove(b, u);
  }

  @Get('expenses')
  @Perm('cash:expenses', 'cash:view', 'reports:financial')
  expenses(@Query(new ZodPipe(zPage.extend({ categoryId: z.string().uuid().optional() }))) q: PageQuery & { categoryId?: string }, @CurrentUser() u: RequestUser) {
    return this.svc.expenses(q, scopeBranch(u, q.branchId));
  }

  @Post('expenses')
  @Perm('cash:expenses')
  createExpense(@Body(new ZodPipe(zExpense)) b: z.infer<typeof zExpense>, @CurrentUser() u: RequestUser) {
    return this.svc.createExpense(b, requireBranch(u, b.branchId), u);
  }

  @Get('expense-categories')
  @Perm('cash:expenses', 'cash:view')
  categories() {
    return this.svc.categories();
  }

  @Post('expense-categories')
  @Perm('cash:expenses')
  createCategory(@Body(new ZodPipe(z.object({ name: z.string().trim().min(1).max(80), isActive: z.boolean().optional() }))) b: { name: string; isActive?: boolean }) {
    return this.svc.saveCategory(null, b);
  }

  @Put('expense-categories/:id')
  @Perm('cash:expenses')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ name: z.string().trim().min(1).max(80), isActive: z.boolean().optional() }))) b: { name: string; isActive?: boolean }) {
    return this.svc.saveCategory(id, b);
  }
}

@Module({ controllers: [CashController], providers: [CashService], exports: [CashService] })
export class CashModule {}
