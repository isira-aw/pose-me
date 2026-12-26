/**
 * Server configuration from environment variables. See .env.example.
 *
 * SERVER_MODE=central  The HQ / cloud server. Owns master data (products,
 *                      prices, users) and receives data from branch servers.
 *                      Tills can also connect to it directly over the internet.
 * SERVER_MODE=branch   A local server inside one branch. Tills on the shop LAN
 *                      connect to it, so selling never depends on the internet.
 *                      If HQ_URL and SYNC_KEY are set it syncs with HQ.
 */
import * as fs from 'fs';
import * as path from 'path';

function loadDotEnv() {
  for (const p of [path.resolve(process.cwd(), '.env'), path.resolve(__dirname, '../.env')]) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    break;
  }
}
loadDotEnv();

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const mode = (process.env.SERVER_MODE ?? 'central') as 'central' | 'branch';
if (mode !== 'central' && mode !== 'branch') throw new Error('SERVER_MODE must be central or branch');

const jwtSecret = req('JWT_SECRET', process.env.NODE_ENV === 'production' ? undefined : 'dev-secret-change-me');
if (process.env.NODE_ENV === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}

export const config = {
  mode,
  port: Number(process.env.PORT ?? 4000),
  /** How many reverse proxies are in front. 0 = none, so X-Forwarded-For is ignored. */
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: req('DATABASE_URL', 'postgresql://postgres:postgres@localhost:5432/pos'),
  dbPoolSize: Number(process.env.DB_POOL_SIZE ?? 20),
  jwtSecret,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '12h',
  terminalTokenTtl: process.env.TERMINAL_TOKEN_TTL ?? '3650d',
  /** Branch code this server serves (branch mode). */
  branchCode: process.env.BRANCH_CODE,
  hqUrl: process.env.HQ_URL?.replace(/\/$/, ''),
  syncKey: process.env.SYNC_KEY,
  syncIntervalSec: Number(process.env.SYNC_INTERVAL_SEC ?? 30),
  /** Folder with the built web app (apps/web/dist) to serve to browser tills. */
  webDist: process.env.WEB_DIST ?? path.resolve(__dirname, '../../web/dist'),
  /** White-label file used to seed settings on first start. */
  shopConfigPath: process.env.SHOP_CONFIG ?? path.resolve(__dirname, '../../../config/shop.config.json'),
  corsOrigins: (process.env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim()),
  version: '1.0.0',
};

export type AppConfig = typeof config;

export const syncConfigured = () => config.mode === 'branch' && !!config.hqUrl && !!config.syncKey;
