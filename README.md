# Retail POS

A point of sale system for a supermarket with one or more branches. One code base, white-labelled per shop with a single config file.

- Till screen for touch screens and keyboards, with barcode scanners, weighing-scale barcodes, receipt printers, cash drawers and a customer display.
- Back office for products, stock, purchasing, customers and loyalty, cash, staff, reports and settings.
- Works offline. A branch can run its own server on the shop network and keep selling with no internet, then sync with head office when the line comes back.
- Role-based access for owner, branch manager, cashier, inventory manager, accountant and developer, plus manager PIN approvals at the till.

## How it fits together

```
                 Head office server (cloud)            SERVER_MODE=central
                 PostgreSQL + API + back office
                    ▲                ▲
         sync over  │                │  tills or back office
         HTTPS      │                │  straight over the internet
                    │                │
   Branch server (shop LAN)      Small branch with no local server
   SERVER_MODE=branch
   PostgreSQL + API
      ▲      ▲      ▲
   Till 1  Till 2  Back office PC
   (desktop app or browser, scanners, printers, drawer)
```

A shop picks per branch:

| Set-up | When to use it | Sells with no internet? |
|---|---|---|
| Branch server + HQ sync | Busy branches, several tills | Yes, fully |
| Tills straight to HQ | Small branch, good internet | Yes, for a while: sales queue on the till and send later |
| Branch server, no HQ | Single shop, no head office | Yes, fully |

## Roles

| Module | Owner | Branch manager | Cashier | Inventory manager | Accountant | Developer |
|---|---|---|---|---|---|---|
| Dashboard | Full | Full | Limited | Full | Full | Full |
| Sales & billing | Full | Full | Full, with approvals | No | View | Full |
| Products & categories | Full | Full | View | Full | View | Full |
| Inventory | Full | Full | No | Full | View | Full |
| Purchasing & suppliers | Full | Full | No | Full | View | Full |
| Customers & loyalty | Full | Full | View and add | No | View | Full |
| Barcode & label printing | Full | Full | View and print | Full | No | Full |
| Returns & refunds | Full | Full | View and create, with approval | No | View | Full |
| Promotions & discounts | Full | Full | Apply | No | View | Full |
| Employees | Full | Full | No | No | No | Full |
| Expenses & cash | Full | Full | Shifts and pay in/out, with approval | No | Full | Full |
| Reports | Full | Full | Own shift | Stock | Financial | Full |
| Branch management | Full | Own branch | No | No | No | Full |
| System & hardware | Full | View and devices | No | View and devices | No | Full |
| Sync monitoring | Full | Full | No | No | No | Full |

Owners, accountants and developers see all branches; everyone else sees only their own. A cashier needs a manager PIN to void a bill, change a price, approve a return, pay cash in or out, sell on credit, or give a discount over the limit. Single permissions can be added or removed per person. The rules are in `packages/shared/src/permissions.ts` and are enforced by the server.

## Repository

| Folder | What it is |
|---|---|
| `apps/server` | API server (NestJS, Drizzle ORM, PostgreSQL). Same build runs as HQ or branch. |
| `apps/web` | Till screen and back office (React). Served by the server, also bundled in the desktop app. |
| `apps/terminal` | Desktop till app (Electron): silent printing, USB printers, cash drawer, customer display. |
| `packages/shared` | Code used by both sides: pricing engine, permissions, receipt and label printing, barcodes. |
| `config/shop.config.json` | The white-label file: shop name, branches, tax, tills, first owner login. |
| `deploy/` | Windows installer script and backup for a branch PC. |
| `docs/` | Set-up, hardware, daily operation and design notes. |

## Quick start (development)

Needs Node.js 22, pnpm 10 and PostgreSQL 16.

```bash
pnpm install
createdb pos
cp apps/server/.env.example apps/server/.env      # set DATABASE_URL
pnpm build
pnpm db:seed          # optional demo data: products, staff, stock
pnpm --filter @pos/server start
```

Open http://localhost:4000. Sign in to the back office as `owner` / `ChangeMe123!` (from `config/shop.config.json`; change it). For the till, open http://localhost:4000/#/pos, pair it as a till, then sign in with a staff PIN. Demo staff: `cmb.cashier1` PIN 1234, `cmb.manager` PIN 2222 (password `Password123!`).

For live editing run `pnpm dev:server` and `pnpm dev:web` (web on port 5173).

## Tests

```bash
pnpm --filter @pos/shared test                    # pricing, tax, promotions, barcodes, permissions
node apps/server/test/e2e.mjs                     # 22 end-to-end checks against a seeded server
node apps/server/test/sync-test.mjs               # HQ + branch sync, including an outage
```

## Documents

- [Deployment](docs/DEPLOYMENT.md): HQ in the cloud, branch servers, tills, a new shop
- [Hardware](docs/HARDWARE.md): scanners, receipt and label printers, cash drawers, scales, customer display
- [Operations](docs/OPERATIONS.md): roles, daily routine, approvals, backups, troubleshooting
- [Architecture](docs/ARCHITECTURE.md): data model, pricing, sync design, security
