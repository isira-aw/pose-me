import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCart,
  parseScaleBarcode,
  DEFAULT_SCALE_CONFIG,
  isValidEan13,
  makeInternalEan13,
  can,
  permissionsForRole,
  receiptToEscPos,
  labelsToZpl,
  labelsToTspl,
  DEFAULT_PRODUCT_LABEL,
  roundCash,
  pointsForAmount,
  mergeSettings,
  DEFAULT_SETTINGS,
  ScannerInputDetector,
} from '../index';

const line = (o: Partial<Parameters<typeof computeCart>[0]['lines'][0]> = {}) => ({
  key: 'k' + Math.random(),
  productId: 'p1',
  name: 'Milk',
  qty: 1,
  unitPrice: 100,
  taxRate: 18,
  ...o,
});

test('tax inclusive totals', () => {
  const r = computeCart({ lines: [line({ qty: 2, unitPrice: 118 })], taxInclusive: true });
  assert.equal(r.subtotal, 236);
  assert.equal(r.total, 236);
  assert.equal(r.taxTotal, 36);
});

test('tax exclusive totals', () => {
  const r = computeCart({ lines: [line({ qty: 1, unitPrice: 100 })], taxInclusive: false });
  assert.equal(r.taxTotal, 18);
  assert.equal(r.total, 118);
});

test('best promotion wins, buy 2 get 1', () => {
  const r = computeCart({
    lines: [line({ qty: 3, unitPrice: 50, taxRate: 0 })],
    taxInclusive: true,
    promotions: [
      { id: 'a', name: '10% off', type: 'PERCENT', value: 10, productIds: ['p1'] },
      { id: 'b', name: 'B2G1', type: 'BUY_X_GET_Y', value: 0, buyQty: 2, getQty: 1, productIds: ['p1'] },
    ],
  });
  assert.equal(r.lines[0].promotionId, 'b');
  assert.equal(r.total, 100);
});

test('multi buy 3 for 250', () => {
  const r = computeCart({
    lines: [line({ qty: 4, unitPrice: 100, taxRate: 0 })],
    taxInclusive: true,
    promotions: [{ id: 'm', name: '3 for 250', type: 'MULTI_BUY', value: 250, buyQty: 3, appliesToAll: true }],
  });
  assert.equal(r.total, 350);
});

test('expired promotion ignored', () => {
  const r = computeCart({
    lines: [line({ taxRate: 0 })],
    taxInclusive: true,
    promotions: [{ id: 'x', name: 'old', type: 'PERCENT', value: 50, appliesToAll: true, endAt: '2000-01-01' }],
  });
  assert.equal(r.total, 100);
});

test('cart discount spreads across lines exactly', () => {
  const r = computeCart({
    lines: [line({ unitPrice: 33.33, taxRate: 0 }), line({ productId: 'p2', unitPrice: 66.67, taxRate: 0 })],
    taxInclusive: true,
    cartDiscount: { type: 'AMOUNT', value: 10 },
  });
  assert.equal(r.total, 90);
  assert.equal(r.lines.reduce((s, l) => s + l.cartDiscountShare, 0).toFixed(2), '10.00');
});

test('discount never exceeds line value', () => {
  const r = computeCart({ lines: [line({ manualDiscount: { type: 'AMOUNT', value: 500 } })], taxInclusive: true });
  assert.equal(r.total, 0);
});

test('cash rounding', () => {
  assert.equal(roundCash(123.26, 0.5), 123.5);
  assert.equal(roundCash(123.24, 1), 123);
  assert.equal(roundCash(123.249, 0), 123.25);
});

test('weighed scale barcode', () => {
  const p = parseScaleBarcode('2012345012505', DEFAULT_SCALE_CONFIG);
  assert.deepEqual(p, { itemCode: '12345', weight: 1.25 });
  assert.equal(parseScaleBarcode('4791234567890', DEFAULT_SCALE_CONFIG), null);
});

test('ean13', () => {
  assert.ok(isValidEan13('4006381333931'));
  const code = makeInternalEan13('29', 42);
  assert.equal(code.length, 13);
  assert.ok(isValidEan13(code));
});

test('permissions follow the matrix', () => {
  assert.ok(can({ role: 'CASHIER' }, 'sales:create'));
  assert.ok(!can({ role: 'CASHIER' }, 'inventory:view'));
  assert.ok(can({ role: 'CASHIER' }, 'customers:create'));
  assert.ok(!can({ role: 'CASHIER' }, 'customers:manage'));
  assert.ok(can({ role: 'ACCOUNTANT' }, 'reports:financial'));
  assert.ok(!can({ role: 'ACCOUNTANT' }, 'reports:stock'));
  assert.ok(can({ role: 'INVENTORY_MANAGER' }, 'reports:stock'));
  assert.ok(!can({ role: 'INVENTORY_MANAGER' }, 'sales:view'));
  assert.ok(can({ role: 'CASHIER', extraPermissions: ['inventory:view'] }, 'inventory:view'));
  assert.ok(!can({ role: 'OWNER', deniedPermissions: ['sync:run'] }, 'sync:run'));
  assert.ok(permissionsForRole('DEVELOPER').length > 50);
});

test('escpos receipt and labels build', () => {
  const bytes = receiptToEscPos({
    shopName: 'Test', number: 'B1-T1-0001', date: new Date(), lines: [{ name: 'Rice', qty: 1, unitPrice: 200, total: 200 }],
    subtotal: 200, discountTotal: 0, taxTotal: 30.51, total: 200, payments: [{ method: 'CASH', amount: 500 }], change: 300,
  }, { openDrawer: true });
  assert.ok(bytes.length > 100);
  assert.equal(bytes[0], 0x1b);
  const item = { name: 'Rice 1kg', barcode: '4006381333931', price: 250, mrp: 280, copies: 2 };
  assert.match(labelsToZpl([item], DEFAULT_PRODUCT_LABEL, 'Shop'), /\^XA[\s\S]*\^PQ2[\s\S]*\^XZ/);
  assert.match(labelsToTspl([item], DEFAULT_PRODUCT_LABEL), /PRINT 1,2/);
});

test('loyalty and settings merge', () => {
  assert.equal(pointsForAmount(1050, 100, 1.5), 15);
  const s = mergeSettings(DEFAULT_SETTINGS, { brand: { shopName: 'X' }, sales: { cashRounding: 1 } });
  assert.equal(s.brand.shopName, 'X');
  assert.equal(s.brand.primaryColor, DEFAULT_SETTINGS.brand.primaryColor);
  assert.equal(s.sales.cashRounding, 1);
  assert.equal(s.sales.maxCashierDiscountPercent, 5);
});

test('scanner detector separates scans from typing', () => {
  const scans: string[] = [];
  const d = new ScannerInputDetector((c) => scans.push(c));
  let t = 1000;
  for (const ch of '4791234567890') d.handleKey(ch, (t += 10));
  d.handleKey('Enter', (t += 10));
  for (const ch of 'abc') d.handleKey(ch, (t += 200));
  d.handleKey('Enter', (t += 200));
  assert.deepEqual(scans, ['4791234567890']);
});
