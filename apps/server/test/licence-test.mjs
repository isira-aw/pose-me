/**
 * Licence and password reset rules, against a real server.
 * Needs an EMPTY database; starts its own server on :4005.
 *   LICENCE_DB=postgresql://... node test/licence-test.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const tool = resolve(import.meta.dirname, '../../../tools/licence.mjs');
const run = (...a) => execFileSync(process.execPath, [tool, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const dir = mkdtempSync(join(tmpdir(), 'lic-'));
const publicKey = run('keygen', dir).match(/VENDOR_PUBLIC_KEY = '(.+)'/)[1];
const key = join(dir, 'private.pem');
const licence = (edition, extra = []) => run('licence', '--key', key, '--shop', 'Real Shop', '--shop-id', 'shop-1', '--edition', edition, ...extra).trim();

const BASE = 'http://127.0.0.1:4005/api';
const server = spawn(process.execPath, ['dist/main.js'], {
  cwd: resolve(import.meta.dirname, '..'),
  env: { ...process.env, DATABASE_URL: process.env.LICENCE_DB ?? 'postgresql://postgres:postgres@localhost:5432/pos_licence', PORT: '4005', SERVER_MODE: 'central', LICENCE_PUBLIC_KEY: publicKey, JWT_SECRET: 'licence-test-secret-licence-test-secret' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

let token;
async function api(method, path, body, expect = 200) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const text = await res.text();
  assert.ok(res.status === expect || (expect === 200 && res.status === 201), `${method} ${path} -> ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const name = async () => (await api('GET', '/settings')).brand.shopName;
const branch = (code, expect) => api('POST', '/branches', { code, name: code }, expect);

try {
  for (let i = 0; ; i++) {
    try { await api('GET', '/health'); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); }
  }
  token = (await api('POST', '/auth/login', { username: 'owner', password: 'ChangeMe123!' })).accessToken;

  await step('without a licence the shop is marked and cannot add branches', async () => {
    assert.equal(await name(), 'UNLICENSED COPY');
    await branch('AAA', 403);
  });
  await step('a changed or foreign licence is refused', async () => {
    const good = licence('online', ['--branches', '3', '--expires', '2099-01-01']);
    const [body, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), branches: 99 })).toString('base64url');
    await api('PUT', '/licence', { code: `${forged}.${sig}` }, 422);
    await api('PUT', '/licence', { code: good });
  });
  await step('online: the owner may rename the shop, up to the branch limit', async () => {
    await api('PUT', '/settings', { brand: { shopName: 'My New Name' } });
    assert.equal(await name(), 'My New Name');
    await branch('AAA'); // third active branch (CMB, KDY, AAA)
    await branch('BBB', 403);
  });
  await step('moving offline locks the name and cannot be undone', async () => {
    await api('PUT', '/licence', { code: licence('offline') });
    assert.equal(await name(), 'Real Shop');
    await api('PUT', '/settings', { brand: { shopName: 'Another Business' } });
    assert.equal(await name(), 'Real Shop');
    await branch('CCC', 403);
    await api('PUT', '/licence', { code: licence('online', ['--expires', '2099-01-01']) }, 422);
  });
  await step('a reset code changes the password once', async () => {
    const code = run('reset', '--key', key, '--shop-id', 'shop-1').trim();
    const other = run('reset', '--key', key, '--shop-id', 'shop-2').trim();
    token = null;
    await api('POST', '/auth/reset-password', { code: other, password: 'BrandNew123' }, 422);
    await api('POST', '/auth/reset-password', { code, password: 'BrandNew123' });
    await api('POST', '/auth/reset-password', { code, password: 'Stolen12345' }, 422);
    await api('POST', '/auth/login', { username: 'owner', password: 'BrandNew123' });
  });
  console.log(`\n${passed} licence checks passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}
