import { Body, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { round2, tierFor } from '@pos/shared';
import { DbOrTx, DbService, schema } from '../../db/client';
import { CurrentUser, Perm, RequestUser, requireBranch } from '../../common/auth';
import { AuditService, NodeService, SequenceService, SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { zPage, PageQuery, ZodPipe } from '../../common/zod';

const { customer, loyaltyTransaction, customerAccountEntry, sale, saleReturn } = schema;

const zCustomer = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().regex(/^[0-9+ -]{7,20}$/, 'Enter a valid phone number').optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal('')),
  address: z.string().trim().max(300).optional().nullable(),
  nic: z.string().trim().max(20).optional().nullable(),
  birthday: z.coerce.date().optional().nullable(),
  creditLimit: z.coerce.number().min(0).optional(),
  isActive: z.boolean().optional(),
});
type CustomerInput = z.infer<typeof zCustomer>;

@Injectable()
export class CustomersService {
  constructor(
    private dbs: DbService,
    private seq: SequenceService,
    private settings: SettingsService,
    private node: NodeService,
    private audit: AuditService,
  ) {}

  /** Rebuilds cached points, balance, lifetime spend and tier from the ledgers. */
  async recompute(tx: DbOrTx, customerId: string) {
    const s = await this.settings.get();
    const r = await tx.execute<{ points: number; balance: number; spend: number }>(sql`
      SELECT
        COALESCE((SELECT SUM(points) FROM loyalty_transaction WHERE customer_id = ${customerId}), 0)::int AS points,
        COALESCE((SELECT SUM(amount) FROM customer_account_entry WHERE customer_id = ${customerId}), 0)::float AS balance,
        (COALESCE((SELECT SUM(total) FROM sale WHERE customer_id = ${customerId} AND status = 'COMPLETED'), 0)
          - COALESCE((SELECT SUM(total) FROM sale_return WHERE customer_id = ${customerId}), 0))::float AS spend`);
    const { points, balance, spend } = r.rows[0];
    const tier = tierFor(spend, s.loyalty.tiers)?.name ?? null;
    await tx.update(customer).set({ points, balance: round2(balance), lifetimeSpend: round2(spend), tier }).where(eq(customer.id, customerId));
    return { points, balance, spend, tier };
  }

  async list(q: PageQuery) {
    const cond = q.search
      ? or(ilike(customer.name, `%${q.search}%`), ilike(customer.phone, `%${q.search}%`), ilike(customer.code, `%${q.search}%`), eq(customer.nic, q.search))
      : undefined;
    const [rows, [{ count }]] = await Promise.all([
      this.dbs.db.select().from(customer).where(cond).orderBy(customer.name).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.dbs.db.select({ count: sql<number>`count(*)::int` }).from(customer).where(cond),
    ]);
    return { rows, total: count, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string) {
    const c = await this.dbs.db.query.customer.findFirst({ where: eq(customer.id, id) });
    if (!c) throw new NotFoundException('Customer not found');
    const [sales, loyalty, account] = await Promise.all([
      this.dbs.db
        .select({ id: sale.id, number: sale.number, total: sale.total, createdAt: sale.createdAt, status: sale.status, pointsEarned: sale.pointsEarned })
        .from(sale)
        .where(eq(sale.customerId, id))
        .orderBy(desc(sale.createdAt))
        .limit(50),
      this.dbs.db.select().from(loyaltyTransaction).where(eq(loyaltyTransaction.customerId, id)).orderBy(desc(loyaltyTransaction.createdAt)).limit(100),
      this.dbs.db.select().from(customerAccountEntry).where(eq(customerAccountEntry.customerId, id)).orderBy(desc(customerAccountEntry.createdAt)).limit(100),
    ]);
    return { ...c, sales, loyalty, account };
  }

  async create(input: CustomerInput, user: RequestUser, branchId?: string) {
    return this.dbs.tx(async (tx) => {
      const prefix = branchId ? await this.node.branchCode(branchId) : 'HQ';
      const code = await this.seq.docNumber(tx, prefix, 'C');
      const [c] = await tx.insert(customer).values({ ...input, email: input.email || null, code }).returning();
      await this.audit.log(tx, user, 'CUSTOMER_CREATED', 'customer', c.id, { name: c.name, phone: c.phone }, branchId);
      return c;
    });
  }

  async update(id: string, input: Partial<CustomerInput>, user: RequestUser) {
    const [c] = await this.dbs.db.update(customer).set({ ...input, email: input.email === '' ? null : input.email }).where(eq(customer.id, id)).returning();
    if (!c) throw new NotFoundException('Customer not found');
    await this.audit.log(null, user, 'CUSTOMER_UPDATED', 'customer', id, input);
    return c;
  }

  async adjustPoints(id: string, points: number, note: string, user: RequestUser, branchId?: string) {
    return this.dbs.tx(async (tx) => {
      const c = await tx.query.customer.findFirst({ where: eq(customer.id, id) });
      if (!c) throw new NotFoundException('Customer not found');
      if (c.points + points < 0) throw new BusinessError('Points cannot go below zero');
      await tx.insert(loyaltyTransaction).values({ customerId: id, branchId: branchId ?? null, type: 'ADJUST', points, note });
      await this.audit.log(tx, user, 'POINTS_ADJUSTED', 'customer', id, { points, note }, branchId);
      return this.recompute(tx, id);
    });
  }

  /** The customer pays off part of their credit balance. */
  async receivePayment(
    id: string,
    body: { amount: number; method: 'CASH' | 'CARD' | 'QR' | 'BANK'; reference?: string | null; shiftId?: string | null; note?: string | null },
    user: RequestUser,
    branchId?: string,
  ) {
    return this.dbs.tx(async (tx) => {
      const c = await tx.query.customer.findFirst({ where: eq(customer.id, id) });
      if (!c) throw new NotFoundException('Customer not found');
      if (body.shiftId) {
        const sh = await tx.query.shift.findFirst({ where: and(eq(schema.shift.id, body.shiftId), eq(schema.shift.status, 'OPEN')) });
        if (!sh) throw new BusinessError('The till shift is not open');
      }
      const [entry] = await tx
        .insert(customerAccountEntry)
        .values({
          customerId: id,
          branchId: branchId ?? null,
          type: 'PAYMENT',
          amount: -round2(body.amount),
          method: body.method,
          reference: body.reference,
          note: body.note,
          shiftId: body.method === 'CASH' ? body.shiftId ?? null : null,
          userId: user.id,
        })
        .returning();
      await this.audit.log(tx, user, 'CUSTOMER_PAYMENT', 'customer', id, { amount: body.amount, method: body.method }, branchId);
      const totals = await this.recompute(tx, id);
      return { entry, ...totals };
    });
  }
}

@Controller('customers')
export class CustomersController {
  constructor(private svc: CustomersService) {}

  @Get()
  @Perm('customers:view')
  list(@Query(new ZodPipe(zPage)) q: PageQuery) {
    return this.svc.list(q);
  }

  @Get(':id')
  @Perm('customers:view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Post()
  @Perm('customers:create')
  create(@Body(new ZodPipe(zCustomer)) b: CustomerInput, @CurrentUser() u: RequestUser) {
    return this.svc.create(b, u, u.terminalBranchId ?? u.branchId ?? undefined);
  }

  @Put(':id')
  @Perm('customers:manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zCustomer.partial())) b: Partial<CustomerInput>, @CurrentUser() u: RequestUser) {
    return this.svc.update(id, b, u);
  }

  @Post(':id/points')
  @Perm('customers:adjust_points')
  points(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ points: z.coerce.number().int(), note: z.string().min(1).max(200) }))) b: { points: number; note: string },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.adjustPoints(id, b.points, b.note, u, u.terminalBranchId ?? u.branchId ?? undefined);
  }

  @Post(':id/payments')
  @Perm('customers:credit')
  payment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(
      new ZodPipe(
        z.object({
          amount: z.coerce.number().positive(),
          method: z.enum(['CASH', 'CARD', 'QR', 'BANK']),
          reference: z.string().max(100).optional().nullable(),
          shiftId: z.string().uuid().optional().nullable(),
          note: z.string().max(200).optional().nullable(),
          branchId: z.string().uuid().optional(),
        }),
      ),
    )
    b: { amount: number; method: 'CASH' | 'CARD' | 'QR' | 'BANK'; reference?: string | null; shiftId?: string | null; note?: string | null; branchId?: string },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.receivePayment(id, b, u, requireBranch(u, b.branchId));
  }
}

@Module({ controllers: [CustomersController], providers: [CustomersService], exports: [CustomersService] })
export class CustomersModule {}
