import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CreateReturnInput, CreateSaleInput, receiptToHtml } from '@pos/shared';
import { CurrentUser, Perm, RequestUser, scopeBranch } from '../../common/auth';
import { zPage, ZodPipe } from '../../common/zod';
import { CustomersModule } from '../customers/customers.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SaleListQuery, SalesService } from './sales.service';

const zDiscount = z.object({ type: z.enum(['PERCENT', 'AMOUNT']), value: z.coerce.number().min(0) }).nullable().optional();
const zMethod = z.enum(['CASH', 'CARD', 'QR', 'CREDIT', 'LOYALTY', 'VOUCHER', 'BANK']);

export const zCreateSale = z.object({
  id: z.string().uuid(),
  number: z.string().max(40).optional(),
  shiftId: z.string().uuid().nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        barcode: z.string().max(64).optional().nullable().transform((v) => v ?? undefined),
        name: z.string().min(1).max(200),
        qty: z.coerce.number().positive().max(100000),
        unitPrice: z.coerce.number().min(0).max(1e9),
        originalPrice: z.coerce.number().min(0).optional(),
        taxRate: z.coerce.number().min(0).max(100),
        categoryId: z.string().uuid().nullable().optional(),
        isWeighed: z.boolean().optional(),
        manualDiscount: zDiscount,
        noPromotion: z.boolean().optional(),
        promotionId: z.string().uuid().nullable().optional(),
      }),
    )
    .min(1)
    .max(1000),
  cartDiscount: zDiscount,
  payments: z.array(z.object({ method: zMethod, amount: z.coerce.number().min(0), reference: z.string().max(100).optional() })).min(1).max(10),
  note: z.string().max(500).optional(),
  createdAt: z.string().datetime().optional(),
  overrideTokens: z.record(z.string()).optional(),
  clientTotal: z.coerce.number().optional(),
  offline: z.boolean().optional(),
});

const zReturn = z.object({
  id: z.string().uuid(),
  originalSaleId: z.string().uuid(),
  lines: z.array(z.object({ saleLineId: z.string().uuid(), qty: z.coerce.number().positive(), restock: z.boolean().optional() })).min(1),
  refundMethod: zMethod,
  reason: z.string().trim().min(2).max(200),
  shiftId: z.string().uuid().nullable().optional(),
  overrideTokens: z.record(z.string()).optional(),
});

const zSaleQuery = zPage.extend({
  cashierId: z.string().uuid().optional(),
  shiftId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  status: z.enum(['COMPLETED', 'VOIDED']).optional(),
});

/** A branch user cannot open another branch's documents. */
function inBranch<T extends { branchId: string }>(doc: T, user: RequestUser): T {
  const scope = scopeBranch(user);
  if (scope && doc.branchId !== scope) throw new ForbiddenException('This belongs to another branch');
  return doc;
}

@Controller('sales')
export class SalesController {
  constructor(private svc: SalesService) {}

  @Post()
  @Perm('sales:create')
  create(@Body(new ZodPipe(zCreateSale)) body: CreateSaleInput, @CurrentUser() u: RequestUser) {
    return this.svc.create(body, u);
  }

  @Get()
  @Perm('sales:view', 'reports:own_shift')
  list(@Query(new ZodPipe(zSaleQuery)) q: z.infer<typeof zSaleQuery> & SaleListQuery, @CurrentUser() u: RequestUser) {
    // A user who can only see their own shift sees only their own bills.
    if (!u.permissions.has('sales:view')) q.cashierId = u.id;
    return this.svc.list(q, scopeBranch(u, q.branchId));
  }

  @Get('held')
  @Perm('sales:hold')
  held(@CurrentUser() u: RequestUser) {
    return this.svc.heldList(u);
  }

  @Post('held')
  @Perm('sales:hold')
  hold(@Body(new ZodPipe(z.object({ label: z.string().max(60).nullable().optional(), cart: z.any() }))) b: { label?: string | null; cart: unknown }, @CurrentUser() u: RequestUser) {
    return this.svc.hold(u, b.label ?? null, b.cart);
  }

  @Delete('held/:id')
  @Perm('sales:hold')
  recall(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.recall(id, u);
  }

  @Get('returns')
  @Perm('returns:view')
  returns(@Query(new ZodPipe(zSaleQuery)) q: z.infer<typeof zSaleQuery> & SaleListQuery, @CurrentUser() u: RequestUser) {
    return this.svc.listReturns(q, scopeBranch(u, q.branchId));
  }

  @Post('returns')
  @Perm('returns:create')
  createReturn(@Body(new ZodPipe(zReturn)) body: CreateReturnInput, @CurrentUser() u: RequestUser) {
    return this.svc.createReturn(body, u);
  }

  @Get('returns/:id')
  @Perm('returns:view')
  async getReturn(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return inBranch(await this.svc.getReturn(id), u);
  }

  @Get('returns/:id/receipt')
  @Perm('returns:view', 'returns:create')
  async returnReceipt(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    inBranch(await this.svc.getReturn(id), u);
    return this.svc.returnReceipt(id);
  }

  @Get('by-number/:number')
  @Perm('sales:view', 'returns:create')
  async byNumber(@Param('number') number: string, @CurrentUser() u: RequestUser) {
    return inBranch(await this.svc.getByNumber(number), u);
  }

  @Get(':id')
  @Perm('sales:view', 'returns:create', 'sales:create')
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return inBranch(await this.svc.get(id), u);
  }

  @Get(':id/receipt')
  @Perm('sales:create', 'sales:reprint', 'sales:view')
  async receipt(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser, @Query('copy') copy?: string) {
    inBranch(await this.svc.get(id), u);
    return this.svc.receipt(id, copy === 'true');
  }

  @Get(':id/receipt.html')
  @Perm('sales:create', 'sales:reprint', 'sales:view')
  async receiptHtml(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser, @Query('copy') copy?: string) {
    inBranch(await this.svc.get(id), u);
    return { html: receiptToHtml(await this.svc.receipt(id, copy === 'true')) };
  }

  @Post(':id/void')
  @Perm('sales:void', 'sales:create')
  @HttpCode(200)
  void(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ reason: z.string().trim().min(2).max(200), overrideTokens: z.record(z.string()).optional() }))) b: { reason: string; overrideTokens?: Record<string, string> },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.void(id, b.reason, b.overrideTokens ?? {}, u);
  }
}

@Module({ imports: [InventoryModule, CustomersModule], controllers: [SalesController], providers: [SalesService], exports: [SalesService] })
export class SalesModule {}
