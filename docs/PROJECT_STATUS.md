# Project status, 2026-12-26

Checked at commit `18a006f` on Windows 11, Node 26.15.1, pnpm 10.28.0.

## 1. Git

- `main` matches `origin/main` (github.com/isira-aw/pose-me). Nothing to pull or push.
- `upstream` (github.com/a2z-max/pose-me) has only the initial commit, 3 commits behind.
- Last commit: `18a006f`, 2026-12-03, "Add Claude handover file" (adds `CLAUDE.md` only, 121 lines).
- The application code is in `017edc4` (same day).

## 2. Platforms

| Platform | Folder | Technology |
|---|---|---|
| API server (HQ or branch) | `apps/server` | NestJS 10, Drizzle ORM, PostgreSQL 16, JWT, zod |
| Web: till and back office | `apps/web` | React 18, Vite 6, Tailwind 4, TanStack Query, Zustand |
| Windows/Linux till app | `apps/terminal` | Electron 33 |
| Shared logic | `packages/shared` | TypeScript |
| Deployment | `deploy/`, `Dockerfile` | Docker Compose, Caddy, PowerShell installer |

There is no Android or iOS app.

## 3. Size

113 tracked files, 42 database tables, 129 API route handlers.

| Language | Lines |
|---|---|
| TypeScript | 8,414 |
| TSX (React) | 5,577 |
| SQL | 786 |
| JavaScript (e2e and sync tests, scripts) | 443 |
| Other (CSS, HTML, PowerShell, YAML, Dockerfile) | about 180 |
| Markdown | 803 |

| Area | Code lines |
|---|---|
| `apps/server` | 7,262 |
| `apps/web` | 6,415 |
| `packages/shared` | 1,356 |
| `apps/terminal` | 235 |

## 4. How to start (Windows PowerShell)

Needed: Node.js (docs say 22 LTS), PostgreSQL 16, pnpm 10. pnpm is not installed globally on this PC; a portable PostgreSQL is (see the end).

```powershell
npm install -g pnpm@10.28.0
```

```powershell
cd D:\a2z_max\pose-me
```

```powershell
pnpm install
```

```powershell
& "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres pos
```

```powershell
Copy-Item apps\server\.env.example apps\server\.env
```

Edit `apps\server\.env`: set `DATABASE_URL` (with your postgres password) and a `JWT_SECRET` of 32+ characters.

```powershell
pnpm build
```

```powershell
pnpm db:migrate
```

```powershell
pnpm db:seed
```

```powershell
pnpm --filter "@pos/server" start
```

- Back office: http://localhost:4000, login `owner` / `ChangeMe123!`
- Till: http://localhost:4000/#/pos
- Live editing: `pnpm dev:server` and `pnpm dev:web` (port 5173)
- Desktop till: `pnpm dev:terminal`

## 5. How to test

| Command | Needs | Result today |
|---|---|---|
| `pnpm build` | nothing | Passed |
| `pnpm typecheck` | nothing | Passed, 4 packages |
| `pnpm test` | build first | Passed, 22 of 22 (after the fixes) |
| `pnpm test:e2e` | running, freshly seeded server | Passed, 22 of 22 |
| `pnpm test:sync` | seeded HQ plus empty `pos_branch` database | Passed, 10 of 10 |

Also not tested: Electron app, Docker images, real printer, drawer, scanner, scale.

## 6. Issues found in the review, and where they stand

Fixes are **not committed**. Tested on 2026-12-26 against PostgreSQL 16.15 on Windows: build, typecheck, 22 unit tests, `test:e2e` (22 of 22), `test:sync` (10 of 10) and 10 one-off attack checks on the new protections (all blocked; the script is not in the repo). The "How far checked" column was written before that run: the server items are now covered, except the offline review log, `deploy/` and the screens.

### Fixed

| Issue | What changed | How far checked |
|---|---|---|
| Same line twice in a return gave a double refund | Lines are merged; returns and voids lock the bill | Merge unit tested; locking not run |
| Offline queue could lose a sale | Each queue change is one IndexedDB transaction | Unit tested |
| Expired login marked queued sales refused | Sale stays queued; refused sales have Retry | Unit tested; button not tried |
| Server trusted the till's price and tax | Checked against the price list. Offline sales are kept and logged as `SALE_PRICE_MISMATCH` | Rule unit tested; server not run |
| Rows rejected by sync were dropped | Kept in `sync_state.retry`, tried again every 5 minutes | Not run |
| Installer rerun unpaired all tills | Existing `.env` is kept; server restarts | Script logic run with stubs, not a real install |
| Offline sales skipped checks silently | Logged as `OFFLINE_SALE_REVIEW` | Not run |
| Branch sync key could overwrite any row | HQ checks ownership; owner, accountant and developer accounts cannot come from a branch | Not run |
| Rate limit could be dodged with `X-Forwarded-For` | `TRUST_PROXY`, default 0 | Not run |
| Disabled till kept access | Till's active flag is checked | Not run |
| Installer used `corepack` | Installs pnpm with npm | Not run |
| Backup date format, no pruning, password in task | `deploy/windows/backup.ps1` with a locked password file | Script run with a stub `pg_dump` |
| Other branch's bills readable by id | Branch check added | Not run |
| Credit sale could be refunded as cash | Only the paid part can be refunded as money | Not run |

### Still open

- **Default owner password and PIN** work until changed. Needs a decision: force a change at first login?
- **Offline flag** is still set by the till. Offline sales are logged for review, not blocked. Someone should check the audit log daily.
- **Dependencies**: `pnpm audit` findings not upgraded. Do this after the database tests pass, so a break can be seen. NestJS and Electron need major version jumps.
- **Single installer**: the `.exe` is only the till; PostgreSQL and the server are installed separately.

## 7. Requirement from the owner, not started

Ship as **one `.exe` that works fully offline**, with nothing else to install. Tills in one shop join a main PC by network cable. Optional encrypted backup to Firebase Cloud Storage when there is internet, otherwise to USB or a second disk.

Proposed: keep the current code and package the Electron till, the server and PostgreSQL into one installer with a "Main PC" or "Extra till" choice.

## 8. Next steps

1. Agree and build the single installer.
2. Upgrade dependencies and run the tests again.
3. Hardware pilot in one branch (`docs/HARDWARE.md`).

## Local test database on this PC

PostgreSQL 16.15 (portable, localhost only, no password) is in `D:\a2z_max\tools\postgresql-16.15`. It is not a Windows service. Start it with:

```powershell
D:\a2z_max\tools\postgresql-16.15\pgsql\bin\pg_ctl.exe -D D:\a2z_max\tools\postgresql-16.15\data -l D:\a2z_max\tools\postgresql-16.15\server.log start
```
