# Handover for the next Claude developer

Read this file first. It covers what this project is, how it is laid out, the rules that must not be broken, how to run and test it, and what is not finished. Longer detail is in `docs/` (ARCHITECTURE, DEPLOYMENT, HARDWARE, OPERATIONS).

## 1. What this is

A white-label POS for supermarkets and grocery shops. One shop owns one repository and one deployment, with one or more branches. It was built for Isira, who plans to roll it out to several shops, so the shop name, branches, tills, tax and owner login all come from `config/shop.config.json`. Never hard-code a shop name, currency, tax rate or branch in code.

Each branch can run online against head office (HQ), offline on its own, or both. That is chosen per branch from the admin side. The till keeps working with no network at all.

Modules built: billing and sales, inventory, purchasing and suppliers, customers and loyalty, barcode and label printing, HQ reports, staff and access control, expenses and cash, system and device management.

Default demo data: Lanka Fresh Supermarket, branches CMB and KDY, login `owner` / `ChangeMe123!`, PIN `9999`. Change these before any real use.

## 2. Stack and layout

TypeScript everywhere. pnpm monorepo (`packageManager` pnpm 10.28, Node 20 or newer).

| Path | What it is |
|---|---|
| `packages/shared` | Logic used by both till and server: permissions matrix, money, cart pricing engine, barcode and scale parsing, receipt/ESC-POS builder, label builder (ZPL/TSPL), settings schema, shared types. Has the unit tests. |
| `apps/server` | NestJS 10 API. Drizzle ORM, PostgreSQL 16, zod validation, JWT. |
| `apps/web` | React 18, Vite, Tailwind 4, TanStack Query, Zustand, HashRouter. Contains both the till (`src/pos`) and the back office (`src/admin`). |
| `apps/terminal` | Electron shell for till PCs. Adds raw printing, cash drawer, silent print, customer display window through `window.posBridge`. |
| `config/shop.config.json` | The white-label file read on first start. |
| `deploy/` | Windows installer and backup for a branch server. |
| `docs/` | Architecture, deployment, hardware, operations. |

Server modules live in `apps/server/src/modules/`: auth, catalog, inventory, customers, sales, cash, purchasing, users, system, devices, reports, sync. `modules/sales/sales.service.ts` is the core. `apps/server/src/common/` holds the auth guard, shared services (sequences, audit, settings, node info, approvals) and error helpers. The schema is `apps/server/src/db/schema.ts`.

## 3. Commands

Run from the repo root.

```
pnpm install
pnpm build            # shared, then web, then server
pnpm typecheck        # all packages
pnpm test             # shared unit tests only (26), no database needed
pnpm db:migrate       # needs DATABASE_URL, run after build
pnpm db:seed          # demo data
pnpm test:e2e         # 22 API checks, needs a running, freshly seeded server
pnpm test:sync        # 10 HQ/branch sync checks, see below
pnpm dev:server       # tsc-watch plus node
pnpm dev:web          # Vite dev server
pnpm dev:terminal     # Electron
pnpm dist:terminal:win
```

Run the server: copy `apps/server/.env.example` to `apps/server/.env`, set `DATABASE_URL` and a `JWT_SECRET` of at least 32 characters, then `pnpm --filter @pos/server start`. It serves the built web app at http://localhost:4000. On an empty database it bootstraps itself from `config/shop.config.json`.

Server modes (`SERVER_MODE`): `central` is HQ or cloud. `branch` is a local LAN server and needs `BRANCH_CODE`, and for syncing also `HQ_URL` and `SYNC_KEY`. A branch without `HQ_URL` runs standalone.

`test:e2e` expects the server already running and seeded on :4000 (optional URL argument). `test:sync` expects the seeded HQ on :4000 and an empty branch database (`BRANCH_DB`, default `postgresql://postgres:postgres@localhost:5432/pos_branch`), and starts the branch server on :4001 itself (it also listens on :4002 to simulate an internet outage). Start the HQ server with `SYNC_SAFE_LAG_SEC=1` for it.

## 4. Rules that must hold

Break these and the system will lose money or data.

1. **Money is integer minor units.** Use `packages/shared/src/money.ts`. No floats for currency.
2. **The server checks till prices** (`price-check.ts`). Online sales with a wrong price or tax are refused; offline sales are kept and audit logged. **One pricing engine.** `computeCart` in shared is used by the till (for display and offline) and by the server (for the authoritative total). Change pricing only there. Per line the best promotion wins (PERCENT, AMOUNT, FIXED_PRICE, BUY_X_GET_Y, MULTI_BUY), then manual discounts, then the cart discount is spread over lines, then VAT (inclusive or exclusive per `tax.pricesIncludeTax`), then cash rounding.
3. **Sales are idempotent.** The till generates the sale UUID and bill number. Re-posting the same sale must not create a second one. Keep this when touching `sales.service.ts` or the offline queue.
4. **Ledgers are append-only.** Stock movements, loyalty points and customer credit are ledgers. `stock_level`, `customer.points` and `customer.balance` are caches that are rebuilt after sync. Never edit a ledger row. Correct with a new row.
5. **Sync has a fixed design.**
   - Rows the other side rejects are kept in `sync_state.retry` and tried again (`SYNC_RETRY_SEC`, default 300).
   - HQ accepts from a branch only that branch's own rows, and never owner, accountant or developer accounts.
   - Every synced table has `updated_at`, `row_version`, `version_at`, `sync_origin` (added by `syncCols()` in the schema).
   - A global sequence `pos_sync_seq` and the trigger `pos_bump_row_version()` set the version on every write (migration `0001_sync_triggers.sql`).
   - Readers only take rows older than `SAFE_LAG_SECONDS` (20 s) so an uncommitted lower version is not skipped.
   - Rows applied by sync get version 0 (`pos.sync_apply=on`) and HQ sets `pos.sync_origin`, so rows are not echoed back.
   - Direction per table (down, up, both) is in `modules/sync/entities.ts`. Newest `updated_at` wins. A branch cannot write another branch's rows. Branch auth is a per-branch SHA-256-hashed sync key.
   - A new table needs a `syncCols()`, a trigger, and an entry in `entities.ts`, or it will silently not sync.
6. **Permissions come from one matrix.** `ACCESS_MATRIX` in `packages/shared/src/permissions.ts` (roles: Owner, Branch Manager, Cashier, Inventory Manager, Accountant, Developer). Server routes use `@Perm()` with `AuthGuard`. Branch scoping uses `scopeBranch` and `requireBranch`. Add a permission in the matrix first, then guard the route, then hide the UI.
7. **Approvals are scoped.** A manager override is a 5-minute token for one permission. PIN login works only on a paired till (terminal token). PIN and password attempts are rate limited. Keep all three.
8. **Costs are stored ex-VAT.** Profit reports depend on that when prices include tax.
9. **Migrations are plain SQL** in `apps/server/drizzle/`, generated with `drizzle-kit` and then edited if needed. Never edit an applied migration. Add a new one.
10. **Offline till.** The catalogue is cached in IndexedDB and sales queue in `idb-keyval` (`apps/web/src/lib/offline.ts`). Any till feature must still work with no network, or must say clearly that it cannot.

## 5. Decisions already made

- **Drizzle, not Prisma.** Prisma's engine download was blocked in the build environment. Do not swap it back without a reason.
- **HashRouter** in the web app so it works inside Electron and behind any static path.
- **Customer display** uses `BroadcastChannel` between windows.
- **Scale barcodes:** prefix 20 to 29, 5-digit item code, 5-digit weight or price, set in `settings.scale`.
- **Scanners** are keyboard-wedge. The till has scanner-input detection for them.
- **Receipts** are ESC/POS bytes built in shared and sent raw through Electron. **Labels** are ZPL or TSPL.
- **Product search** uses `pg_trgm`.

## 6. State at handover

Verified in the build environment (Linux, clean PostgreSQL): shared unit tests (22 as of 2026-12-26), e2e (22), sync (10), typecheck in all four packages, production bundle boots on an empty database, web build works.

Not verified, treat as untested:
- The Electron app was never launched.
- Docker files were removed on 2026-12-27 at the owner's request. Planned online hosting: Firebase (portals, logins, functions) with Supabase PostgreSQL. Not built.
- No real printer, cash drawer, scanner or scale was tested. Only the byte output is unit tested.
- Behaviour on Node 26 and on Windows paths. The user's PC has Node 26 and was getting set up when this was written.
- The repo was copied to `D:\a2z_max\pose-me` on the user's PC and committed there. The first `git push` failed with 403 because GitHub account `isira-aw` has no write access to `a2z-max/pose-me`. This is an access problem, not a code problem.

Single installer (added 2026-12-26): `apps/terminal/src/local-server.ts` runs the bundled PostgreSQL and server, `main-pc.ts` handles first run and tray, `scripts/stage-server.mjs` gathers the files (needs `PG_DIR`). The `.exe` builds and the unpacked app passed first-run and restart checks; the installer has not been run. Product plan: `docs/PLAN.md`.

Licences (`apps/server/src/common/licence.ts`, rules in `packages/shared/src/licence.ts`, vendor tool `tools/licence.mjs`) are **off until `VENDOR_PUBLIC_KEY` is filled in**. A licence never stops selling. `node apps/server/test/licence-test.mjs` needs an empty database (`LICENCE_DB`). Backup and restore for the single installer is in `local-server.ts`.

## 7. Known limits in v1

- Gift vouchers are recorded by number only. There is no balance or issue/redeem flow.
- No card terminal integration. Card payments are recorded manually.
- Scales that report live weight over a serial port are not read. Only price-embedded or weight-embedded barcodes work.
- Returns are accepted only at the branch that issued the sale.

Likely next work, in the order the user is likely to need it: get the first pilot branch running with real hardware (see `docs/HARDWARE.md`), fix whatever the hardware shows, then voucher balances, then card terminal integration.

## 8. Working agreements with this user

- The user is Isira, a software and machine learning engineer. The project is business critical and will go to several shops.
- Be direct and keep answers short. Give exact commands for Windows PowerShell when they need to run something on their PC.
- Do not claim something works unless it was run. Say what was and was not tested.
- Ask before large scope changes. Do not change the stack, the sync design or the permission matrix without being asked.
- Do not commit or push for them unless asked. Commit messages from Claude end with the attribution lines the session specifies.

## 9. Before you change things

1. Read `docs/ARCHITECTURE.md` and the file you are about to touch.
2. Run `pnpm typecheck` and `pnpm test` before and after.
3. For anything that touches sales, stock, sync or permissions, also run `pnpm test:e2e` and `pnpm test:sync` on a clean database.
4. Add or update a test for the rule you changed. Shared logic goes in `packages/shared/src/tests`.
5. Update this file and the relevant `docs/` page when behaviour or setup changes.
