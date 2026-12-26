# Product plan (2026-12-26)

From a voice call with the owner, taken from speech, so please check it. Marks: **Decided** (said by the owner), **Proposed** (our suggestion, not yet agreed), **Open** (needs an answer). Nothing new in this plan is built yet unless it says "built".

## 1. Goal (Decided)

- A shop-ready, user-friendly POS for supermarkets and grocery shops. Not a university project.
- Sold to many shops, in an online and an offline edition.
- Build on the current code. No rebuild from zero.

## 2. The three parts (Decided)

| Part | What | Who uses it |
|---|---|---|
| Shop app | One `.exe` for every shop PC | Cashiers, managers, shop admin |
| Shop owner web portal | Set up and monitor the shop from anywhere (online edition) | Shop owners |
| Super admin web portal | Manage customer shops, licences and branch payments | Us only |

The owner portal and the super admin portal are **separate**, so one shop can never see another shop's data.

## 3. Editions and payment (Decided)

| | Online | Offline |
|---|---|---|
| Offered | On the landing page | On request, mainly small businesses |
| Payment | Every year | Once |
| Delivery | `.exe`, licence, web portal | USB drive with the `.exe` and a separate licence |
| Managed from | `.exe` and owner web portal | `.exe` only |
| Internet | For sync and the portal; selling works without it | Never |
| Branches | Yes, each new branch paid for separately | No branch management; blocked |
| Number of PCs | No limit | No limit |
| Owner changes the shop name | Yes | No |

- **Licence expires:** the shop keeps selling. The owner portal and cloud backup stop.
- **Online to offline:** the shop asks us, we give a one-time code, and the system goes offline **permanently**. The shop name is locked from then on.
- **Open:** all prices. For a new branch "half" was mentioned, probably half the price of the system.

## 4. Shop app: one installer (Decided)

- One `.exe` with the till, the server and PostgreSQL. The customer installs nothing else.
- Works fully offline. Tills connect by network cable or ordinary Wi-Fi, with no internet connection.
- (Proposed) On install choose **Main PC** (holds the database) or **Extra till** (connects to it). A shop with one till needs no network.

## 5. Sync (Decided, mostly built)

**Requirement:** changes made on any PC (stock, customers, sales and the rest) show in the owner portal at least within the hour.

- Every till saves to the shop's main PC. The main PC syncs with our online server every 30 seconds, both ways. A change normally arrives in about a minute, or when the internet returns.
- Products, prices, promotions, users and settings are changed in the owner portal; the shop shows them read-only.
- **State:** built and passing `test:sync`, including an outage, with both servers on one PC. It still needs hosting online, which has a monthly cost (not priced).
- Sync uses PostgreSQL on our server, not Firebase.

## 6. Owner web portal

- **Decided:** the owner sets up everything and gets the overall picture from the web, without needing a shop PC.
- The existing back office is already a web app and is the base for this.
- The phone screen layout has not been checked.

## 7. Super admin portal (Proposed details, to build)

- List of customer shops, edition, expiry date and payments.
- Issue and renew licences, and one-time offline codes.
- Approve paid branches.
- Change a locked shop name by issuing a new licence.

## 8. Licences (to build)

**Decided:** a shop must not be able to give a working copy to another business, change the system, or (offline) change the shop name. Licensing should be simple and carefully tested.

**Proposed:**

- A licence file signed with our private key. The app holds only the public key, so others cannot make or edit a licence.
- It states the edition, shop name, allowed number of branches and expiry date.
- Offline, the name comes from the licence, not from Settings. A copy given away still prints the first shop's name.
- The offline code is a signed licence, so it works with no internet.
- The server refuses a branch beyond the number allowed.
- Before switching to offline, the main PC syncs once so portal data is not lost.
- The private key stays on our platform server, never in the repository.
- Automated tests for each rule, including edited licence files and a PC clock set back.

**Limits:** files can always be copied, and a skilled programmer can remove the lock. Obfuscating the code raises the effort but does not prevent it. Each shop should sign a sales agreement.

## 9. Backup and a broken main PC (Proposed)

Backup is a separate, password-locked copy used to rebuild a broken main PC.

| Layer | What it does | Most that can be lost | State |
|---|---|---|---|
| Tills keep selling | Signed-in tills sell from the saved price list and send sales later | Nothing from those tills | Built, not tried with a dead server. No new sign-in or shift while it is down |
| Automatic backup | Every hour to a second disk or USB; to Firebase Cloud Storage when online | Up to 1 hour | To build |
| One-click restore | New PC: install, pick the backup. Tills stay connected | Same as the backup used | To build |
| Standby PC (optional, later) | A second PC keeps a live copy and takes over | A few seconds | To build |

Also use a UPS, and test a restore regularly. Firebase Cloud Storage likely needs the paid Blaze plan (not checked). No Firebase master key inside the `.exe`.

**Open:** who keeps the backup password (if it is lost, backups cannot be opened); whether online shops need Firebase at all, as our server already holds their synced data.

## 10. Roles (built)

Owner, branch manager, cashier, inventory manager, accountant and developer. The full table is in `README.md`. "Developer" here is a role inside one shop, not our super admin.

## 11. Features

**Priority (Proposed):** shop name and logo, then products, prices and stock, then staff, roles and PINs, then today's sales, profit, low stock, refunds and voids.

| Area | Already in the code | Missing |
|---|---|---|
| Bill | Shop name, address, phone, tax number, header and footer lines, paper width | Logo upload and printing |
| Money | Tax rate, prices with or without tax, cash rounding, discount and refund limits | Currency check on screen |
| Selling | Promotions, loyalty, customer credit, returns, held bills | Gift voucher balances, **card machine link (needed)** |
| Stock | Counts, adjustments, transfers, suppliers, purchase orders, expiry report | |
| Day end | Shift open and close, cash count, expenses | |
| Reports | Sales, profit, low stock, each cashier's takings, best sellers, audit log | |
| Hardware | Receipt and label printers, drawer, scanner, scale barcodes | Live weight from a serial scale; testing on real devices |
| Running the business | Staff roles, audit log | Licences, single installer, backup and restore, updates that keep data, support logs, app window showing the shop name |

"Already in the code" does not mean tried in a shop. The screens have not been tried by hand.

**Open:** which card machine and bank the shops use.

## 12. Repository layout (Decided: separated parts; folders not created)

One repository (github.com/isira-aw/pose-me), one folder per shipped part:

| Folder | What | State |
|---|---|---|
| `apps/terminal` | The `.exe` | Till shell built; server and database not packed in |
| `apps/web` | Till and shop back office; online, the owner portal | Built |
| `apps/server` | Shop server, and HQ for online shops | Built |
| `apps/platform-web` | Super admin portal | New |
| `apps/platform-server` | Licences, payments and customer shops, with its own database | New |
| `packages/shared` | Common logic, including licence checking | Licence part new |

The repository is public today. The owner said this does not matter at this stage. Before licensing is released, make it private.

## 13. Before going live

- Fixes from the code review are done and tested but not committed (see `PROJECT_STATUS.md`).
- Change the default owner password and PIN. **Open:** force this at first login?
- Upgrade outdated libraries, then run all tests again.
- Test on a real receipt printer, label printer, cash drawer, scanner, scale and card machine.
- Test the screens by hand, including on a phone.
- Test restoring a backup and updating a shop without losing data.
- Use HTTPS for the online server and keep its backups off the machine.
- Start with one pilot shop.

## 14. Order of work (Proposed)

1. Single offline installer.
2. Backup and restore, and updates that keep data.
3. Licences, locked shop name and super admin portal.
4. Online hosting and owner portal, checked on a phone.
5. Card machine link.
6. Hardware test and one pilot shop.

## Data storage and hosting (Decided, 2026-12-27, not built)

| Part | Where |
|---|---|
| Shop `.exe` | PostgreSQL on the shop PC |
| Online database | Supabase (hosted PostgreSQL) |
| Owner and super admin portals, logins, functions | Firebase |
| Cloud backup files | Firebase Storage |

- Docker files were removed.
- The sync server moves into Firebase Cloud Functions, which needs the paid Blaze plan. The existing NestJS server may run inside a function with little change (not tried).
- Supabase free plan (quoted on the call, check on their site): 500 MB, pauses after a week idle. Paid plan about $25 a month.

This replaces earlier mentions of hosting our own online server.

## Answers and build status (2026-12-27)

- **Branches:** the owner chooses per branch from the owner panel (own prices or the same). Per-branch prices already exist. Branch fee not decided.
- **Card machine:** later.
- **Password reset:** the owner contacts us; we give a one-time code and they choose the new password. It is logged in the shop's audit log. Built. We never set or see their password, and there is no silent change: that would be a hidden way into a customer's data.
- **Backup password:** we keep it. Applies to encrypted cloud backup, not built.
- **Built and tested:** hourly local backup and restore; signed licences with offline name lock and branch limit (off until the vendor key is set); password reset codes.
- **Needs Firebase and Supabase accounts:** cloud sync, owner portal, super admin portal, cloud backup, update delivery.
- **Still to build without accounts:** logo upload, gift voucher balances, card machine link (later), app icon, installer signing.

## 15. Open questions

1. Prices: yearly online, one-time offline, and each extra branch.
2. Which card machine and bank?
3. Who keeps the backup password?
4. Force a password change at first login?
