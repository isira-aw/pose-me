# Deployment

## 1. Set up a new shop (white label)

Each shop gets its own copy of `config/shop.config.json`. It is read once, on the first start of an empty database:

- `settings`: shop name, brand colour, VAT number, address, currency, tax rate, receipt text, loyalty rules, scale barcode format, shift rules. All of these can be changed later in the back office (Settings).
- `branches`: code (2-6 letters, used in bill numbers) and name for each branch.
- `taxRates`, `categories`, `expenseCategories`: starting lists.
- `terminals`: the tills in each branch.
- `owner`: first login. Set `OWNER_PASSWORD` in the environment instead of putting a real password in the file, and change it after the first login.

Products are easiest to load from Excel: back office, Products, Import from Excel / CSV (a template is offered there).

## 2. Head office server (cloud)

Any Linux VPS with 2 CPU, 4 GB RAM and Docker is enough for several branches.

```bash
git clone <your repo> pos && cd pos
cp config/shop.config.json config/shop.config.json   # edit for this shop
cd deploy/central
cp .env.example .env        # set DOMAIN, DB_PASSWORD, JWT_SECRET, OWNER_PASSWORD
docker compose up -d --build
```

Point the domain's DNS at the server first; Caddy then gets an HTTPS certificate on its own. Backups land in `backups/` every night (30 days kept). Copy them off the server too (see Operations).

## 3. Branch server (shop LAN)

Use a branch server in every branch with more than one till or unreliable internet. Any PC that stays on works (i5, 8 GB, SSD). Give it a fixed IP address in the router.

First create its sync key at HQ: back office, System, Sync, Create sync key. Copy the lines shown.

On Windows (no Docker):

```powershell
# as Administrator, inside the repository folder
powershell -ExecutionPolicy Bypass -File deploy\windows\install-branch-server.ps1
```

The script builds the server, writes `apps\server\.env`, starts it at boot as a scheduled task, opens port 4000 in the firewall and sets a nightly backup to `C:\POS-Backups`.

On Linux with Docker:

```bash
cd deploy/branch && cp .env.example .env   # BRANCH_CODE, HQ_URL, SYNC_KEY, passwords
docker compose up -d --build
```

On first start the branch server downloads everything from HQ (products, prices, users, settings). Products, prices, promotions, suppliers and settings are then managed at HQ only; the branch back office shows them read-only. Sales, stock, shifts, cash and customers flow to HQ every 30 seconds while online.

To run a single shop with no HQ, leave `HQ_URL` and `SYNC_KEY` empty. The branch server then sets itself up from `shop.config.json` like an HQ server.

## 4. Tills

Two options per till.

Desktop app (recommended for silent printing, USB printers and the cash drawer):

```bash
pnpm --filter @pos/web build
pnpm --filter @pos/terminal dist:win      # makes apps/terminal/release/POS Till Setup.exe
```

Install it on each till PC. On first open it asks for the server address (the branch server, e.g. `http://192.168.1.10:4000`, or the HQ URL), a manager login, and which till this PC is.

Browser: open `http://<server>:4000/#/pos` in Chrome. Use Chrome's `--kiosk --kiosk-printing` flags to skip the print dialog. Works with network printers (printed by the server) and the browser dialog.

Till settings for kiosk use are in `%APPDATA%\POS Till\till-config.json`: `{"kiosk": true, "customerDisplay": true}`.

Each till is set up in the back office under System, Tills and devices: receipt printer, label printer, cash drawer, customer display.

## 5. Updating

HQ: `git pull && docker compose up -d --build`. Branch on Windows: `git pull`, run the install script again (it keeps the database). Database changes are applied automatically on start. Update HQ first, then branches; a branch running an older version keeps syncing.

## Environment variables

| Name | Used on | Meaning |
|---|---|---|
| `SERVER_MODE` | all | `central` (HQ/cloud) or `branch` |
| `DATABASE_URL` | all | PostgreSQL connection |
| `JWT_SECRET` | all | 32+ random characters, different on each server |
| `PORT` | all | default 4000 |
| `BRANCH_CODE` | branch | which branch this server is |
| `HQ_URL`, `SYNC_KEY` | branch | leave empty to run alone |
| `SYNC_INTERVAL_SEC` | branch | default 30 |
| `OWNER_PASSWORD` | first start | password for the first owner login |
| `AUTO_MIGRATE` | all | set `false` to run `pnpm db:migrate` by hand |
| `CORS_ORIGINS` | all | default `*`; set to your domains if the API is public |
