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

The Docker setup was removed on 2026-12-27. The planned hosting is Firebase (portals, logins, functions) with the database on Supabase; **that is not built**, so there is no ready-made way to host head office today. It is the same server as a branch, run with `SERVER_MODE=central` (see Environment variables), and needs HTTPS in front and its own database backups.

## 3. Branch server (shop LAN)

Use a branch server in every branch with more than one till or unreliable internet. Any PC that stays on works (i5, 8 GB, SSD). Give it a fixed IP address in the router.

First create its sync key at HQ: back office, System, Sync, Create sync key. Copy the lines shown.

On Windows:

```powershell
# as Administrator, inside the repository folder
powershell -ExecutionPolicy Bypass -File deploy\windows\install-branch-server.ps1
```

The script builds the server, writes `apps\server\.env`, starts it at boot as a scheduled task, opens port 4000 in the firewall and sets a nightly backup to `C:\POS-Backups`.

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

HQ: `git pull`, `pnpm install`, `pnpm build`, restart. Branch on Windows: `git pull`, run the install script again (it keeps the database). Database changes are applied automatically on start. Update HQ first, then branches; a branch running an older version keeps syncing.

## Environment variables

| Name | Used on | Meaning |
|---|---|---|
| `SERVER_MODE` | all | `central` (HQ/cloud) or `branch` |
| `DATABASE_URL` | all | PostgreSQL connection |
| `JWT_SECRET` | all | 32+ random characters, different on each server |
| `PORT` | all | default 4000 |
| `TRUST_PROXY` | behind a proxy | number of reverse proxies in front, default 0 |
| `BRANCH_CODE` | branch | which branch this server is |
| `HQ_URL`, `SYNC_KEY` | branch | leave empty to run alone |
| `SYNC_INTERVAL_SEC` | branch | default 30 |
| `OWNER_PASSWORD` | first start | password for the first owner login |
| `AUTO_MIGRATE` | all | set `false` to run `pnpm db:migrate` by hand |
| `CORS_ORIGINS` | all | default `*`; set to your domains if the API is public |

## Single installer (Main PC / Extra till)

Status (2026-12-27): the `.exe` builds. The unpacked app was tested with a temporary data folder: first-run setup, pairing, PIN sign-in, open shift, hiding the till, restart after a forced stop, normal close. **The installer itself has not been run**, so the firewall rule, start with Windows, the tray menu and an extra till on a second PC are untested. No sale was made (a new shop has no products).

Known gaps: the installer is not signed (Windows will warn), it has no icon, and if the app is force-closed PostgreSQL keeps running, which may block an update until the PC restarts.

Build on a Windows PC with the PostgreSQL 16 binaries unpacked:

If `electron` has no `dist` folder or `winCodeSign` fails with "Cannot create symbolic link", see the note below.

```powershell
pnpm build
```
```powershell
$env:PG_DIR="D:\a2z_max\tools\postgresql-16.15\pgsql"; pnpm dist:terminal:win
```

Two build problems seen on Windows: Electron's unpack step stops early on Node 26 (unzip the cached file into `node_modules/electron/dist` with `tar -xf`, and write `electron.exe` to `node_modules/electron/path.txt`); the `winCodeSign` archive needs admin rights for its Mac links (extract it with `7za x -xr!darwin` into `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`).

The installer is written to `apps/terminal/release/`.

On first open the app asks:

- **Main PC:** shop name, owner password and PIN. It runs PostgreSQL (127.0.0.1:54329) and the server (port 4000), stays in the tray when the till is closed and starts with Windows.
- **Extra till:** enter the main PC address (tray icon, "Address for extra tills") on the pairing screen.

Data is in `%APPDATA%\<app name>\shop-data` of the Windows user who set it up. Keep `secrets.json` with `pgdata`. 
### Backup and restore

The Main PC backs up every hour to `shop-data\backups` (48 newest, plus the last of each day for 30 days). From the tray icon: **Back up now**, **Copy backups to a disk or USB**, **Restore from a backup**. On a new PC choose **Restore a main PC** in the first screen. Backup files are **not encrypted**. There is no cloud copy yet.

### Licences

Off until a key is set. Once, on your own PC, keep the private key outside the repository and back it up:

```powershell
node tools\licence.mjs keygen D:\a2z_max\vendor-keys
```

Paste the printed line into `apps/server/src/common/licence.ts`, then build. Issue licences and password reset codes:

```powershell
node tools\licence.mjs licence --key D:\a2z_max\vendor-keys\private.pem --shop "Shop name" --edition offline
```
```powershell
node tools\licence.mjs licence --key D:\a2z_max\vendor-keys\private.pem --shop "Shop name" --edition online --branches 2 --expires 2027-12-31
```
```powershell
node tools\licence.mjs reset --key D:\a2z_max\vendor-keys\private.pem --shop-id <id>
```

The owner pastes a licence in Back office, Settings. A reset code goes in "Forgot password?" on the sign-in screen. Use the same `--shop-id` for renewals. The installer is per machine and opens TCP 4000 to the local network.
