import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Perm, RequestUser, requireBranch, scopeBranch } from '../../common/auth';
import { zPage, ZodPipe } from '../../common/zod';
import { InventoryModule } from '../inventory/inventory.module';
import { CatalogService, zImportRow, zProduct, zPromotion, ProductInput } from './catalog.service';

const zListQuery = zPage.extend({
  categoryId: z.string().uuid().optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  lowStock: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

const zCategory = z.object({
  name: z.string().trim().min(1).max(100),
  parentId: z.string().uuid().nullable().optional(),
  sortOrder: z.coerce.number().int().default(0),
  showOnPos: z.boolean().default(false),
  color: z.string().max(20).nullable().optional(),
  isActive: z.boolean().default(true),
});
const zTax = z.object({ name: z.string().trim().min(1), rate: z.coerce.number().min(0).max(100), isDefault: z.boolean().default(false), isActive: z.boolean().default(true) });

@Controller('catalog')
export class CatalogController {
  constructor(private svc: CatalogService) {}

  @Get('products')
  @Perm('products:view')
  list(@Query(new ZodPipe(zListQuery)) q: z.infer<typeof zListQuery>, @CurrentUser() u: RequestUser) {
    return this.svc.list(q, scopeBranch(u, q.branchId));
  }

  @Get('products/:id')
  @Perm('products:view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Post('products')
  @Perm('products:manage')
  create(@Body(new ZodPipe(zProduct)) body: ProductInput, @CurrentUser() u: RequestUser) {
    return this.svc.create(body, u);
  }

  @Put('products/:id')
  @Perm('products:manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zProduct.partial())) body: Partial<ProductInput>, @CurrentUser() u: RequestUser) {
    return this.svc.update(id, body, u);
  }

  @Put('products/:id/branch-price')
  @Perm('products:manage')
  branchPrice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ branchId: z.string().uuid(), sellPrice: z.coerce.number().min(0).nullable() }))) b: { branchId: string; sellPrice: number | null },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.setBranchPrice(id, requireBranch(u, b.branchId), b.sellPrice, u);
  }

  @Post('products/import')
  @Perm('products:manage')
  import(
    @Body(new ZodPipe(z.object({ rows: z.array(zImportRow).max(20000), branchId: z.string().uuid().optional() }))) b: { rows: z.infer<typeof zImportRow>[]; branchId?: string },
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.import(b.rows, b.branchId ? requireBranch(u, b.branchId) : undefined, u);
  }

  @Get('lookup')
  @Perm('sales:create', 'products:view')
  lookup(@Query('code') code: string, @Query('branchId') branchId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.lookup(String(code ?? '').trim(), requireBranch(u, branchId));
  }

  @Get('pos-version')
  @Perm('sales:create', 'products:view')
  posVersion() {
    return this.svc.posVersion();
  }

  @Get('pos-snapshot')
  @Perm('sales:create', 'products:view', 'labels:print')
  posSnapshot(@Query('branchId') branchId: string | undefined, @CurrentUser() u: RequestUser) {
    return this.svc.posSnapshot(requireBranch(u, branchId));
  }

  @Get('categories')
  @Perm('products:view', 'sales:create')
  categories() {
    return this.svc.categories();
  }

  @Post('categories')
  @Perm('products:manage')
  createCategory(@Body(new ZodPipe(zCategory)) b: z.infer<typeof zCategory>) {
    return this.svc.saveCategory(null, b);
  }

  @Put('categories/:id')
  @Perm('products:manage')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zCategory)) b: z.infer<typeof zCategory>) {
    return this.svc.saveCategory(id, b);
  }

  @Get('tax-rates')
  @Perm('products:view', 'sales:create')
  taxRates() {
    return this.svc.taxRates();
  }

  @Post('tax-rates')
  @Perm('products:manage')
  createTax(@Body(new ZodPipe(zTax)) b: z.infer<typeof zTax>) {
    return this.svc.saveTaxRate(null, b);
  }

  @Put('tax-rates/:id')
  @Perm('products:manage')
  updateTax(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zTax)) b: z.infer<typeof zTax>) {
    return this.svc.saveTaxRate(id, b);
  }

  @Get('promotions')
  @Perm('promotions:view')
  promotions(@Query('active') active?: string) {
    return this.svc.promotions(active === 'true');
  }

  @Post('promotions')
  @Perm('promotions:manage')
  createPromo(@Body(new ZodPipe(zPromotion)) b: z.infer<typeof zPromotion>, @CurrentUser() u: RequestUser) {
    return this.svc.savePromotion(null, b, u);
  }

  @Put('promotions/:id')
  @Perm('promotions:manage')
  updatePromo(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(zPromotion)) b: z.infer<typeof zPromotion>, @CurrentUser() u: RequestUser) {
    return this.svc.savePromotion(id, b, u);
  }
}

@Module({ imports: [InventoryModule], controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
