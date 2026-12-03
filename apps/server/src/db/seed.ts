/**
 * Demo data for trying the system: staff for each role, products (including
 * weighed items), opening stock, a supplier, customers and a promotion.
 * Run once after the first start:  pnpm db:seed
 * Do not run on a live shop database.
 */
import * as bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { makeInternalEan13 } from '@pos/shared';
import { config } from '../config';
import { createDb, createPool, schema } from './client';
import { bootstrapData } from './bootstrap';
import { runMigrations } from './migrate';

const PRODUCTS: [string, string, number, number, number | null, string, string?][] = [
  // name, category, cost, sell, mrp, unit, plu (weighed)
  ['Keeri Samba Rice 5kg', 'Rice & Grains', 1150, 1290, 1350, 'pcs'],
  ['Nadu Rice 5kg', 'Rice & Grains', 980, 1095, 1150, 'pcs'],
  ['Red Lentils (Dhal) 1kg', 'Rice & Grains', 290, 335, 360, 'pcs'],
  ['Anchor Full Cream Milk Powder 400g', 'Dairy', 980, 1090, 1150, 'pcs'],
  ['Highland Fresh Milk 1L', 'Dairy', 420, 470, 490, 'pcs'],
  ['Elephant House Ice Cream 1L', 'Dairy', 690, 790, 850, 'pcs'],
  ['Sandwich Bread 450g', 'Bakery', 140, 170, null, 'pcs'],
  ['Ceylon Tea 200g', 'Beverages', 420, 495, 520, 'pcs'],
  ['Mineral Water 1.5L', 'Beverages', 95, 120, 130, 'pcs'],
  ['Coca-Cola 1.5L', 'Beverages', 340, 390, 400, 'pcs'],
  ['Sunlight Soap 110g', 'Household', 105, 125, 130, 'pcs'],
  ['Dish Wash Liquid 500ml', 'Household', 320, 375, 395, 'pcs'],
  ['Carrots', 'Vegetables', 280, 360, null, 'kg', '10001'],
  ['Big Onions', 'Vegetables', 230, 290, null, 'kg', '10002'],
  ['Potatoes', 'Vegetables', 260, 320, null, 'kg', '10003'],
  ['Bananas (Ambul)', 'Fruits', 180, 240, null, 'kg', '10004'],
  ['Papaya', 'Fruits', 150, 210, null, 'kg', '10005'],
];

async function main() {
  await runMigrations();
  await bootstrapData();
  const pool = createPool();
  const db = createDb(pool);
  try {
    if ((await db.select().from(schema.product).limit(1)).length) {
      console.log('Products already exist, demo seed skipped');
      return;
    }
    const branches = await db.select().from(schema.branch);
    const cats = new Map((await db.select().from(schema.category)).map((c) => [c.name, c.id]));
    const tax = (await db.select().from(schema.taxRate)).find((t) => t.isDefault);
    const exempt = (await db.select().from(schema.taxRate)).find((t) => Number(t.rate) === 0);
    const pin = await bcrypt.hash('1234', 10);
    const pw = await bcrypt.hash('Password123!', 10);

    await db.transaction(async (tx) => {
      for (const b of branches) {
        const code = b.code.toLowerCase();
        await tx.insert(schema.user).values([
          { username: `${code}.manager`, fullName: `${b.name} Manager`, role: 'BRANCH_MANAGER', branchId: b.id, passwordHash: pw, pinHash: await bcrypt.hash('2222', 10) },
          { username: `${code}.cashier1`, fullName: `${b.name} Cashier 1`, role: 'CASHIER', branchId: b.id, passwordHash: pw, pinHash: pin },
          { username: `${code}.cashier2`, fullName: `${b.name} Cashier 2`, role: 'CASHIER', branchId: b.id, passwordHash: pw, pinHash: await bcrypt.hash('5678', 10) },
          { username: `${code}.stores`, fullName: `${b.name} Stores`, role: 'INVENTORY_MANAGER', branchId: b.id, passwordHash: pw, pinHash: await bcrypt.hash('3333', 10) },
        ]);
      }
      await tx.insert(schema.user).values({ username: 'accounts', fullName: 'Accountant', role: 'ACCOUNTANT', passwordHash: pw });

      const [sup] = await tx.insert(schema.supplier).values({ code: 'S00001', name: 'Ceylon Wholesale Distributors', phone: '011 555 1234', paymentTerms: 30 }).returning();
      let seq = 1;
      for (const [name, cat, cost, sell, mrp, unit, plu] of PRODUCTS) {
        const weighed = !!plu;
        // Costs are recorded without claimable input VAT, as a VAT-registered shop does.
        const costEx = weighed ? cost : Math.round((cost / 1.18) * 100) / 100;
        const [p] = await tx
          .insert(schema.product)
          .values({
            sku: `P${String(seq).padStart(6, '0')}`,
            name,
            categoryId: cats.get(cat) ?? null,
            unit,
            isWeighed: weighed,
            pluCode: plu ?? null,
            costPrice: costEx,
            sellPrice: sell,
            mrp,
            taxRateId: weighed ? exempt?.id : tax?.id,
            reorderLevel: weighed ? 10 : 12,
            reorderQty: weighed ? 50 : 48,
            showOnPos: weighed,
            supplierId: sup.id,
          })
          .returning();
        if (!weighed) await tx.insert(schema.productBarcode).values({ productId: p.id, barcode: makeInternalEan13('479', 1000 + seq) });
        for (const b of branches) {
          const qty = weighed ? 80 : 60;
          await tx.insert(schema.stockMovement).values({ branchId: b.id, productId: p.id, type: 'OPENING', qty, unitCost: costEx, refType: 'seed' });
          await tx.insert(schema.stockLevel).values({ branchId: b.id, productId: p.id, qty, avgCost: costEx });
        }
        seq++;
      }
      await tx.insert(schema.documentSequence).values({ key: 'product:sku', next: seq }).onConflictDoNothing();
      const milk = await tx.query.product.findFirst({ where: eq(schema.product.name, 'Highland Fresh Milk 1L') });
      const soap = await tx.query.product.findFirst({ where: eq(schema.product.name, 'Sunlight Soap 110g') });
      await tx.insert(schema.promotion).values([
        { name: 'Milk 10% off', type: 'PERCENT', value: 10, productIds: [milk!.id] },
        { name: 'Soap buy 2 get 1', type: 'BUY_X_GET_Y', value: 0, buyQty: 2, getQty: 1, productIds: [soap!.id] },
      ]);
      await tx.insert(schema.customer).values([
        { code: 'HQ-C-000001', name: 'Nimal Perera', phone: '0771234567', creditLimit: 25000 },
        { code: 'HQ-C-000002', name: 'Kumari Silva', phone: '0719876543' },
      ]);
      await tx.insert(schema.documentSequence).values({ key: 'HQ:C', next: 3 }).onConflictDoNothing();
    });
    console.log(`Demo data added on ${config.databaseUrl.replace(/:[^:@/]+@/, ':***@')}`);
    console.log('Staff logins (password Password123!): cmb.manager (PIN 2222), cmb.cashier1 (PIN 1234), cmb.stores, accounts');
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
