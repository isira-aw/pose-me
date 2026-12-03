/**
 * First start set-up from the white-label file (config/shop.config.json).
 *
 * Runs on every start but only fills an empty database. A branch server that
 * syncs with HQ is never seeded here: it receives everything from HQ.
 */
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import { count, eq } from 'drizzle-orm';
import { DEFAULT_SETTINGS, DEFAULT_TERMINAL_HARDWARE, mergeSettings, ShopSettings } from '@pos/shared';
import { config, syncConfigured } from '../config';
import { createDb, createPool, schema } from './client';

export interface ShopConfigFile {
  settings?: Partial<ShopSettings>;
  branches?: { code: string; name: string; address?: string; phone?: string }[];
  taxRates?: { name: string; rate: number; isDefault?: boolean }[];
  owner?: { username: string; fullName: string; password?: string; pin?: string };
  terminals?: { branch: string; code: string; name: string }[];
  expenseCategories?: string[];
  categories?: { name: string; showOnPos?: boolean; color?: string }[];
}

export function readShopConfig(): ShopConfigFile {
  if (!fs.existsSync(config.shopConfigPath)) return {};
  return JSON.parse(fs.readFileSync(config.shopConfigPath, 'utf8'));
}

export async function bootstrapData() {
  if (syncConfigured()) return; // HQ provides the data
  const pool = createPool();
  const db = createDb(pool);
  try {
    const [{ n }] = await db.select({ n: count() }).from(schema.user);
    if (n > 0) return;
    const cfg = readShopConfig();
    console.log(`First start: setting up the shop from ${config.shopConfigPath}`);
    await db.transaction(async (tx) => {
      const settings = mergeSettings(DEFAULT_SETTINGS, cfg.settings ?? {});
      await tx.insert(schema.setting).values({ key: 'shop', value: settings as object }).onConflictDoNothing();

      const branches = cfg.branches?.length ? cfg.branches : [{ code: config.branchCode ?? 'MAIN', name: 'Main branch' }];
      const branchIds = new Map<string, string>();
      for (const b of branches) {
        const [row] = await tx.insert(schema.branch).values({ ...b, code: b.code.toUpperCase() }).onConflictDoNothing().returning();
        const id = row?.id ?? (await tx.query.branch.findFirst({ where: eq(schema.branch.code, b.code.toUpperCase()) }))!.id;
        branchIds.set(b.code.toUpperCase(), id);
      }
      for (const t of cfg.taxRates ?? [{ name: `${settings.tax.label} ${settings.tax.defaultRate}%`, rate: settings.tax.defaultRate, isDefault: true }, { name: 'Exempt', rate: 0 }]) {
        await tx.insert(schema.taxRate).values({ name: t.name, rate: t.rate, isDefault: !!t.isDefault });
      }
      for (const t of cfg.terminals ?? [{ branch: branches[0].code, code: 'T1', name: 'Till 1' }]) {
        const branchId = branchIds.get(t.branch.toUpperCase());
        if (branchId) await tx.insert(schema.terminal).values({ branchId, code: t.code.toUpperCase(), name: t.name, hardware: DEFAULT_TERMINAL_HARDWARE as object });
      }
      for (const name of cfg.expenseCategories ?? ['Electricity', 'Water', 'Rent', 'Salaries', 'Transport', 'Repairs', 'Cleaning', 'Other']) {
        await tx.insert(schema.expenseCategory).values({ name }).onConflictDoNothing();
      }
      for (const [i, c] of (cfg.categories ?? []).entries()) {
        await tx.insert(schema.category).values({ name: c.name, showOnPos: !!c.showOnPos, color: c.color, sortOrder: i });
      }
      const owner = cfg.owner ?? { username: 'owner', fullName: 'Shop owner' };
      const password = process.env.OWNER_PASSWORD || owner.password || 'ChangeMe123!';
      await tx.insert(schema.user).values({
        username: owner.username.toLowerCase(),
        fullName: owner.fullName,
        role: 'OWNER',
        passwordHash: await bcrypt.hash(password, 10),
        pinHash: owner.pin ? await bcrypt.hash(owner.pin, 10) : null,
      });
      console.log(`Created owner login "${owner.username}". Change the password after the first login.`);
    });
  } finally {
    await pool.end();
  }
}
