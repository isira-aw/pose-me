/**
 * End-to-end API test against a running server seeded with demo data.
 *   node test/e2e.mjs [http://localhost:4000]
 * Covers the till, approvals, returns, voids, shifts, purchasing, stock,
 * transfers, reports and permissions.
 */
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { computeCart, parseScaleBarcode, DEFAULT_SCALE_CONFIG } = require('@pos/shared');

const BASE = (process.argv[2] ?? 'http://localhost:4000') + '/api';
let passed = 0;

async function api(method, path, { token, terminal, body, expect = 200 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(terminal ? { 'x-terminal-token': terminal } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  const ok = Array.isArray(expect) ? expect.includes(res.status) : res.status === expect || (expect === 200 && res.status === 201);
  if (!ok) throw new Error(`${method} ${path} -> ${res.status} (wanted ${expect}): ${text.slice(0, 300)}`);
  return data;
}
const step = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
};

const owner = await api('POST', '/auth/login', { body: { username: 'owner', password: 'ChangeMe123!' } });
const O = owner.accessToken;
const branches = await api('GET', '/branches', { token: O });
const CMB = branches.find((b) => b.code === 'CMB');
const KDY = branches.find((b) => b.code === 'KDY');
const terms = await api('GET', '/terminals?branchId=' + CMB.id, { token: O });
const T1 = terms.find((t) => t.code === 'T1');
const { terminalToken: TT } = await api('POST', '/auth/pair-terminal', { token: O, body: { terminalId: T1.id } });

const users = await api('GET', '/auth/terminal-users', { terminal: TT });
const cashierRow = users.find((u) => u.username === 'cmb.cashier1');
const managerRow = users.find((u) => u.username === 'cmb.manager');
const cashier = await api('POST', '/auth/pin-login', { terminal: TT, body: { userId: cashierRow.id, pin: '1234' } });
const C = cashier.accessToken;
const settings = await api('GET', '/settings', { token: C, terminal: TT });

console.log('Till');
await step('wrong PIN rejected', () => api('POST', '/auth/pin-login', { terminal: TT, body: { userId: cashierRow.id, pin: '0000' }, expect: 401 }));
await step('selling without a shift is blocked', async () => {
  const snap = await api('GET', '/catalog/pos-snapshot', { token: C, terminal: TT });
  const p = snap.products.find((x) => !x.isWeighed);
  await api('POST', '/sales', { token: C, terminal: TT, expect: 422, body: { id: randomUUID(), lines: [{ productId: p.id, name: p.name, qty: 1, unitPrice: p.sellPrice, taxRate: p.taxRate }], payments: [{ method: 'CASH', amount: 5000 }] } });
});
let shift;
await step('open shift', async () => {
  shift = await api('POST', '/cash/shifts/open', { token: C, terminal: TT, body: { openingFloat: 5000 } });
  await api('POST', '/cash/shifts/open', { token: C, terminal: TT, body: { openingFloat: 5000 }, expect: 422 });
});

const snap = await api('GET', '/catalog/pos-snapshot', { token: C, terminal: TT });
const byName = (n) => snap.products.find((p) => p.name.startsWith(n));
const milk = byName('Highland Fresh Milk');
const soap = byName('Sunlight Soap');
const rice = byName('Keeri Samba');
const carrots = byName('Carrots');
const customers = await api('GET', '/customers?search=Nimal', { token: C, terminal: TT });
const nimal = customers.rows[0];

function buildSale(lines, extra = {}) {
  const cart = computeCart({
    lines: lines.map((l, i) => ({ key: String(i), ...l })),
    promotions: snap.promotions,
    taxInclusive: settings.tax.pricesIncludeTax,
    cashRounding: settings.sales.cashRounding,
    cartDiscount: extra.cartDiscount,
    branchId: CMB.id,
  });
  return {
    cart,
    body: {
      id: randomUUID(),
      shiftId: shift.id,
      lines: cart.lines.map((l) => ({
        productId: l.productId, name: l.name, qty: l.qty, unitPrice: l.unitPrice, originalPrice: l.originalPrice ?? l.unitPrice,
        taxRate: l.taxRate, isWeighed: l.isWeighed, manualDiscount: l.manualDiscount, promotionId: l.promotionId,
      })),
      cartDiscount: extra.cartDiscount,
      clientTotal: cart.total,
      ...extra.body,
    },
  };
}
const line = (p, qty, more = {}) => ({ productId: p.id, name: p.name, qty, unitPrice: p.sellPrice, originalPrice: p.sellPrice, taxRate: p.taxRate, categoryId: p.categoryId, isWeighed: p.isWeighed, ...more });

let sale1;
await step('sale with promotions, scale barcode and loyalty', async () => {
  const scan = parseScaleBarcode('2010001012507', DEFAULT_SCALE_CONFIG); // 1.25 kg carrots
  assert.equal(scan.itemCode, carrots.pluCode);
  const { cart, body } = buildSale([line(milk, 2), line(soap, 3), line(rice, 1), line(carrots, scan.weight)]);
  assert.ok(cart.promoDiscount > 0, 'promotions applied');
  body.customerId = nimal.id;
  body.payments = [{ method: 'CASH', amount: Math.ceil(cart.total / 100) * 100 + 1000 }];
  sale1 = await api('POST', '/sales', { token: C, terminal: TT, body });
  assert.equal(Number(sale1.total), cart.total);
  assert.ok(sale1.pointsEarned > 0);
  assert.ok(Number(sale1.changeDue) > 0);
  const again = await api('POST', '/sales', { token: C, terminal: TT, body });
  assert.equal(again.id, sale1.id, 'retry returns same sale');
});
await step('receipt data and HTML', async () => {
  const r = await api('GET', `/sales/${sale1.id}/receipt`, { token: C, terminal: TT });
  assert.equal(r.number, sale1.number);
  assert.equal(r.lines.length, 4);
  const h = await api('GET', `/sales/${sale1.id}/receipt.html`, { token: C, terminal: TT });
  assert.match(h.html, /TOTAL/);
});
await step('tampered total is rejected', async () => {
  const { body } = buildSale([line(rice, 1)]);
  body.lines[0].unitPrice = 1; // price changed without approval
  body.lines[0].originalPrice = 1;
  body.payments = [{ method: 'CASH', amount: 5000 }];
  await api('POST', '/sales', { token: C, terminal: TT, body, expect: 409 });
  // Also refused when the till sends no total to compare against.
  delete body.clientTotal;
  await api('POST', '/sales', { token: C, terminal: TT, body, expect: 409 });
});
await step('big discount needs a manager PIN', async () => {
  const { cart, body } = buildSale([line(rice, 2)], { cartDiscount: { type: 'PERCENT', value: 20 } });
  body.payments = [{ method: 'CARD', amount: cart.total, reference: 'AUTH123' }];
  await api('POST', '/sales', { token: C, terminal: TT, body, expect: 403 });
  await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.cashier2', secret: '5678', permission: 'sales:discount' }, expect: 403 });
  const ov = await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.manager', secret: '2222', permission: 'sales:discount' } });
  body.overrideTokens = { 'sales:discount': ov.overrideToken };
  const s = await api('POST', '/sales', { token: C, terminal: TT, body });
  assert.ok(s.approvedById);
});
await step('change only from cash', async () => {
  const { cart, body } = buildSale([line(milk, 1)]);
  body.payments = [{ method: 'CARD', amount: cart.total + 100 }];
  await api('POST', '/sales', { token: C, terminal: TT, body, expect: 422 });
});
await step('credit sale needs approval and a limit', async () => {
  const { cart, body } = buildSale([line(rice, 1)]);
  body.customerId = nimal.id;
  body.payments = [{ method: 'CREDIT', amount: cart.total }];
  await api('POST', '/sales', { token: C, terminal: TT, body, expect: 403 });
  const ov = await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.manager', secret: '2222', permission: 'customers:credit' } });
  body.overrideTokens = { 'customers:credit': ov.overrideToken };
  await api('POST', '/sales', { token: C, terminal: TT, body });
  const c = await api('GET', `/customers/${nimal.id}`, { token: O });
  assert.equal(Number(c.balance), cart.total);
});
await step('pay with loyalty points', async () => {
  const c = await api('GET', `/customers/${nimal.id}`, { token: O });
  await api('POST', `/customers/${nimal.id}/points`, { token: O, body: { points: 500, note: 'Welcome bonus' } });
  const { cart, body } = buildSale([line(milk, 1)]);
  body.customerId = nimal.id;
  body.payments = [{ method: 'LOYALTY', amount: 200 }, { method: 'CASH', amount: cart.total - 200 }];
  const s = await api('POST', '/sales', { token: C, terminal: TT, body });
  assert.equal(s.pointsRedeemed, 200);
  const after = await api('GET', `/customers/${nimal.id}`, { token: O });
  assert.equal(after.points, c.points + 500 - 200 + s.pointsEarned);
});
await step('hold and recall a bill', async () => {
  const h = await api('POST', '/sales/held', { token: C, terminal: TT, body: { label: 'Customer forgot wallet', cart: { lines: [line(rice, 1)] } } });
  const list = await api('GET', '/sales/held', { token: C, terminal: TT });
  assert.ok(list.find((x) => x.id === h.id));
  await api('DELETE', `/sales/held/${h.id}`, { token: C, terminal: TT });
  await api('DELETE', `/sales/held/${h.id}`, { token: C, terminal: TT, expect: 404 });
});

console.log('Returns and voids');
let ret;
await step('partial return with manager approval and restock', async () => {
  const before = await api('GET', `/inventory/stock?branchId=${CMB.id}&search=Keeri`, { token: O });
  const riceLine = sale1.lines.find((l) => l.productId === rice.id);
  const body = { id: randomUUID(), originalSaleId: sale1.id, lines: [{ saleLineId: riceLine.id, qty: 1 }], refundMethod: 'CASH', reason: 'Damaged bag', shiftId: shift.id };
  await api('POST', '/sales/returns', { token: C, terminal: TT, body: { ...body, lines: [{ saleLineId: riceLine.id, qty: 2 }] }, expect: 422 });
  const ov = await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.manager', secret: '2222', permission: 'returns:approve' } });
  const twice = [{ saleLineId: riceLine.id, qty: 1 }, { saleLineId: riceLine.id, qty: 1 }];
  await api('POST', '/sales/returns', { token: C, terminal: TT, body: { ...body, lines: twice, overrideTokens: { 'returns:approve': ov.overrideToken } }, expect: 422 });
  ret = await api('POST', '/sales/returns', { token: C, terminal: TT, body: { ...body, overrideTokens: { 'returns:approve': ov.overrideToken } } });
  assert.equal(Number(ret.total), Number(riceLine.lineTotal));
  const after = await api('GET', `/inventory/stock?branchId=${CMB.id}&search=Keeri`, { token: O });
  assert.equal(after.rows[0].qty, before.rows[0].qty + 1);
  await api('POST', '/sales/returns', { token: C, terminal: TT, body: { ...body, id: randomUUID(), overrideTokens: { 'returns:approve': ov.overrideToken } }, expect: 422 });
});
await step('bill with a return cannot be voided', () => api('POST', `/sales/${sale1.id}/void`, { token: C, terminal: TT, body: { reason: 'test' }, expect: 422 }));
await step('void needs approval and restores stock', async () => {
  const { cart, body } = buildSale([line(soap, 1)]);
  body.payments = [{ method: 'CASH', amount: cart.total }];
  const s = await api('POST', '/sales', { token: C, terminal: TT, body });
  await api('POST', `/sales/${s.id}/void`, { token: C, terminal: TT, body: { reason: 'Wrong item' }, expect: 403 });
  const ov = await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.manager', secret: '2222', permission: 'sales:void' } });
  const v = await api('POST', `/sales/${s.id}/void`, { token: C, terminal: TT, body: { reason: 'Wrong item', overrideTokens: { 'sales:void': ov.overrideToken } } });
  assert.equal(v.status, 'VOIDED');
});

console.log('Cash');
await step('cash drop needs approval, X report hides expected cash from cashier', async () => {
  await api('POST', '/cash/movements', { token: C, terminal: TT, body: { shiftId: shift.id, type: 'DROP', amount: 1000, reason: 'Safe drop' }, expect: 403 });
  const ov = await api('POST', '/auth/override', { token: C, terminal: TT, body: { username: 'cmb.manager', secret: '2222', permission: 'cash:pay_in_out' } });
  await api('POST', '/cash/movements', { token: C, terminal: TT, body: { shiftId: shift.id, type: 'DROP', amount: 1000, reason: 'Safe drop', overrideTokens: { 'cash:pay_in_out': ov.overrideToken } } });
  const x = await api('GET', `/cash/shifts/${shift.id}/summary`, { token: C, terminal: TT });
  assert.equal(x.expectedCash, null);
});
await step('close shift and reconcile cash', async () => {
  const full = await api('GET', `/cash/shifts/${shift.id}/summary`, { token: O });
  const r = await api('POST', `/cash/shifts/${shift.id}/close`, { token: C, terminal: TT, body: { countedCash: full.expectedCash - 50, denominations: { 5000: 1 } } });
  assert.equal(r.variance, -50);
  await api('POST', `/cash/shifts/${shift.id}/close`, { token: C, terminal: TT, body: { countedCash: 0 }, expect: 422 });
  assert.equal(r.summary.openingFloat, 5000);
});

console.log('Purchasing and stock');
const stores = await api('POST', '/auth/login', { body: { username: 'cmb.stores', password: 'Password123!' } });
const S = stores.accessToken;
await step('GRN adds stock at weighted average cost', async () => {
  const sup = (await api('GET', '/purchasing/suppliers', { token: S })).rows[0];
  const before = (await api('GET', `/inventory/stock?search=Ceylon Tea`, { token: S })).rows[0];
  const grn = await api('POST', '/purchasing/receipts', { token: S, body: { supplierId: sup.id, invoiceNo: 'INV-77', lines: [{ productId: byName('Ceylon Tea').id, qty: 24, freeQty: 0, unitCost: 450 }] } });
  assert.match(grn.number, /^CMB-GRN-/);
  const after = (await api('GET', `/inventory/stock?search=Ceylon Tea`, { token: S })).rows[0];
  assert.equal(after.qty, before.qty + 24);
  assert.ok(after.avgCost > before.avgCost && after.avgCost < 450, 'weighted average moves toward the new cost');
  const st = await api('GET', `/purchasing/suppliers/${sup.id}/statement`, { token: S });
  assert.ok(st.balance >= 24 * 450);
});
await step('stock count sets the counted quantity', async () => {
  const p = byName('Mineral Water');
  await api('POST', '/inventory/adjustments', { token: S, body: { reason: 'Monthly count', isCount: true, lines: [{ productId: p.id, countedQty: 55 }] } });
  const r = (await api('GET', `/inventory/stock?search=Mineral`, { token: S })).rows[0];
  assert.equal(r.qty, 55);
});
await step('transfer Colombo to Kandy', async () => {
  const p = byName('Coca-Cola');
  const before = (await api('GET', `/inventory/stock?branchId=${KDY.id}&search=Coca`, { token: O })).rows[0].qty;
  const t = await api('POST', '/inventory/transfers', { token: S, body: { toBranchId: KDY.id, lines: [{ productId: p.id, qty: 10 }] } });
  await api('POST', `/inventory/transfers/${t.id}/send`, { token: S });
  await api('POST', `/inventory/transfers/${t.id}/receive`, { token: S, expect: 403 });
  const kdy = await api('POST', '/auth/login', { body: { username: 'kdy.stores', password: 'Password123!' } });
  await api('POST', `/inventory/transfers/${t.id}/receive`, { token: kdy.accessToken });
  const k = (await api('GET', `/inventory/stock?branchId=${KDY.id}&search=Coca`, { token: O })).rows[0];
  assert.equal(k.qty, before + 10);
});

console.log('Reports and permissions');
await step('dashboard and reports', async () => {
  const d = await api('GET', '/reports/dashboard', { token: O });
  assert.equal(d.today.bills + d.today.voids, 5);
  assert.ok(d.branches.length >= 2);
  const pl = await api('GET', '/reports/profit-loss', { token: O });
  assert.equal(typeof pl.grossProfit, 'number');
  assert.equal(Math.round((pl.netRevenueExTax - pl.costOfSales) * 100) / 100, pl.grossProfit);
  await api('GET', '/reports/by-payment', { token: O });
  await api('GET', '/reports/products', { token: O });
  await api('GET', '/reports/stock-valuation', { token: O });
});
await step('role limits are enforced', async () => {
  await api('GET', '/inventory/stock', { token: C, terminal: TT, expect: 403 });
  await api('GET', '/reports/profit-loss', { token: S, expect: 403 });
  await api('GET', '/reports/stock-valuation', { token: S });
  const acc = await api('POST', '/auth/login', { body: { username: 'accounts', password: 'Password123!' } });
  await api('GET', '/reports/profit-loss', { token: acc.accessToken });
  await api('POST', '/catalog/products', { token: acc.accessToken, body: { name: 'x', sellPrice: 1 }, expect: 403 });
  const mgr = await api('POST', '/auth/login', { body: { username: 'cmb.manager', password: 'Password123!' } });
  await api('POST', '/users', { token: mgr.accessToken, body: { username: 'evil.owner', fullName: 'x', role: 'OWNER', password: 'Password123!' }, expect: 403 });
  await api('GET', `/inventory/stock?branchId=${KDY.id}`, { token: mgr.accessToken }).then((r) => assert.ok(r.rows.length));
});
await step('audit trail recorded', async () => {
  const a = await api('GET', '/audit?action=SALE_VOIDED', { token: O });
  assert.ok(a.total >= 1);
});

console.log(`\n${passed} checks passed`);
