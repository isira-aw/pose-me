/**
 * Sync test between an HQ server and a branch server.
 * Needs: HQ on :4000 (seeded), an empty database for the branch, and this
 * script starts and stops the branch server itself.
 *   node test/sync-test.mjs
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const HQ = 'http://localhost:4000/api';
const BR = 'http://localhost:4001/api';
const BRANCH_DB = process.env.BRANCH_DB ?? 'postgresql://postgres:postgres@localhost:5432/pos_branch';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;

async function api(base, method, path, { token, terminal, body, expect = 200 } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(terminal ? { 'x-terminal-token': terminal } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!(res.status === expect || (expect === 200 && res.status === 201))) throw new Error(`${method} ${base}${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const step = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
async function waitFor(fn, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (e) { last = e; }
    await sleep(500);
  }
  throw last ?? new Error('timed out');
}

const login = (base, username, password) => api(base, 'POST', '/auth/login', { body: { username, password } }).then((r) => r.accessToken);
const O = await login(HQ, 'owner', 'ChangeMe123!');
const KDY = (await api(HQ, 'GET', '/branches', { token: O })).find((b) => b.code === 'KDY');
const key = await api(HQ, 'POST', '/sync/nodes', { token: O, body: { branchId: KDY.id } });

// The branch reaches HQ through this relay, so the test can cut the "internet"
// on any operating system.
let hqDown = false;
const links = new Set();
const relay = net.createServer((client) => {
  if (hqDown) return client.destroy();
  const hq = net.connect(4000, '127.0.0.1');
  for (const s of [client, hq]) {
    links.add(s);
    s.on('error', () => {});
    s.on('close', () => { links.delete(s); client.destroy(); hq.destroy(); });
  }
  client.pipe(hq).pipe(client);
});
await new Promise((resolve) => relay.listen(4002, '127.0.0.1', resolve));

let branch;
function startBranch() {
  branch = spawn('node', ['dist/main.js'], {
    env: { ...process.env, SERVER_MODE: 'branch', BRANCH_CODE: 'KDY', HQ_URL: 'http://127.0.0.1:4002', SYNC_KEY: key.syncKey, DATABASE_URL: BRANCH_DB, PORT: '4001', SYNC_INTERVAL_SEC: '2', SYNC_SAFE_LAG_SEC: '1', JWT_SECRET: 'branch-secret-branch-secret-branch-secret' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  branch.stdout.on('data', (d) => process.env.DEBUG && process.stdout.write('[branch] ' + d));
  branch.stderr.on('data', (d) => process.stdout.write('[branch err] ' + d));
}
startBranch();

try {
  console.log('Branch bootstrap from HQ');
  await step('branch server pulls master data', async () => {
    await waitFor(async () => (await api(BR, 'GET', '/health')).status === 'ok');
    await waitFor(async () => {
      const t = await login(BR, 'owner', 'ChangeMe123!');
      const p = await api(BR, 'GET', '/catalog/products?pageSize=100', { token: t });
      return p.total >= 17;
    });
  });
  const BO = await login(BR, 'owner', 'ChangeMe123!');
  await step('master data is read-only on the branch', async () => {
    await api(BR, 'POST', '/catalog/products', { token: BO, body: { name: 'Local item', sellPrice: 10 }, expect: 403 });
    const h = await api(BR, 'GET', '/health');
    assert.equal(h.masterDataLocked, true);
  });
  await step('branch stock levels match HQ', async () => {
    const hq = await api(HQ, 'GET', `/inventory/stock?branchId=${KDY.id}&search=Coca`, { token: O });
    await waitFor(async () => (await api(BR, 'GET', `/inventory/stock?search=Coca`, { token: BO })).rows[0].qty === hq.rows[0].qty);
  });

  // Till on the branch server
  const term = (await api(BR, 'GET', '/terminals', { token: BO })).find((t) => t.code === 'T1');
  const { terminalToken: TT } = await api(BR, 'POST', '/auth/pair-terminal', { token: BO, body: { terminalId: term.id } });
  const users = await api(BR, 'GET', '/auth/terminal-users', { terminal: TT });
  const C = (await api(BR, 'POST', '/auth/pin-login', { terminal: TT, body: { userId: users.find((u) => u.username === 'kdy.cashier1').id, pin: '1234' } })).accessToken;
  const shift = await api(BR, 'POST', '/cash/shifts/open', { token: C, terminal: TT, body: { openingFloat: 3000 } });
  const snap = await api(BR, 'GET', '/catalog/pos-snapshot', { token: C, terminal: TT });
  const tea = snap.products.find((p) => p.name.startsWith('Ceylon Tea'));
  const sell = (qty, extra = {}) =>
    api(BR, 'POST', '/sales', {
      token: C, terminal: TT,
      body: { id: randomUUID(), shiftId: shift.id, lines: [{ productId: tea.id, name: tea.name, qty, unitPrice: tea.sellPrice, taxRate: tea.taxRate }], payments: [{ method: 'CASH', amount: tea.sellPrice * qty }], ...extra },
    });

  console.log('Branch to HQ');
  let sale;
  let customer;
  await step('sale and new customer at the branch reach HQ', async () => {
    customer = await api(BR, 'POST', '/customers', { token: C, terminal: TT, body: { name: 'Kandy Shopper', phone: '0770000001' } });
    assert.match(customer.code, /^KDY-C-/);
    sale = await sell(2, { customerId: customer.id });
    await waitFor(async () => (await api(HQ, 'GET', `/sales/${sale.id}`, { token: O })).number === sale.number);
    await waitFor(async () => (await api(HQ, 'GET', `/customers/${customer.id}`, { token: O })).points === sale.pointsEarned);
  });
  await step('HQ stock for the branch follows branch sales', async () => {
    await waitFor(async () => {
      const hq = (await api(HQ, 'GET', `/inventory/stock?branchId=${KDY.id}&search=Ceylon Tea`, { token: O })).rows[0].qty;
      const br = (await api(BR, 'GET', `/inventory/stock?search=Ceylon Tea`, { token: BO })).rows[0].qty;
      return hq === br && br === 58;
    });
  });

  console.log('HQ to branch');
  await step('price change and new promotion at HQ reach the branch till', async () => {
    await api(HQ, 'PUT', `/catalog/products/${tea.id}`, { token: O, body: { sellPrice: 510 } });
    await api(HQ, 'POST', '/catalog/promotions', { token: O, body: { name: 'Tea week', type: 'PERCENT', value: 5, productIds: [tea.id] } });
    await waitFor(async () => {
      const s = await api(BR, 'GET', '/catalog/pos-snapshot', { token: C, terminal: TT });
      return s.products.find((p) => p.id === tea.id).sellPrice === 510 && s.promotions.some((p) => p.name === 'Tea week');
    });
    tea.sellPrice = 510; // later sales must use the new price
  });
  await step('GRN entered at HQ for the branch updates branch stock', async () => {
    const sup = (await api(HQ, 'GET', '/purchasing/suppliers', { token: O })).rows[0];
    await api(HQ, 'POST', '/purchasing/receipts', { token: O, body: { branchId: KDY.id, supplierId: sup.id, lines: [{ productId: tea.id, qty: 12, unitCost: 450 }] } });
    await waitFor(async () => (await api(BR, 'GET', `/inventory/stock?search=Ceylon Tea`, { token: BO })).rows[0].qty === 70);
  });
  await step('branch does not receive its own rows back', async () => {
    const r = await fetch(`http://localhost:4000/api/sync/pull?entity=stockMovement&after=0`, { headers: { 'x-sync-branch-code': 'KDY', 'x-sync-key': key.syncKey } }).then((x) => x.json());
    assert.ok(r.rows.every((m) => m.refType !== 'sale'), 'sale movements made at the branch are not echoed');
    assert.ok(r.rows.some((m) => m.refType === 'grn'), 'GRN made at HQ is sent');
  });
  await step('wrong sync key is refused', async () => {
    const r = await fetch(`http://localhost:4000/api/sync/pull?entity=product&after=0`, { headers: { 'x-sync-branch-code': 'KDY', 'x-sync-key': 'nope' } });
    assert.equal(r.status, 401);
  });

  console.log('Internet outage');
  await step('branch keeps selling while HQ is down, then catches up', async () => {
    hqDown = true;
    for (const s of links) s.destroy();
    const offline = [];
    for (let i = 0; i < 3; i++) offline.push(await sell(1));
    const st = await api(BR, 'GET', '/sync/status', { token: BO });
    assert.ok(st.pendingOutbox > 0);
    hqDown = false;
    await waitFor(async () => {
      for (const s of offline) await api(HQ, 'GET', `/sales/${s.id}`, { token: O });
      return true;
    }, 40000);
    await waitFor(async () => (await api(BR, 'GET', '/sync/status', { token: BO })).pendingOutbox === 0, 20000);
  });

  console.log(`\n${passed} sync checks passed`);
} finally {
  branch.kill();
  relay.close();
  for (const s of links) s.destroy();
}
