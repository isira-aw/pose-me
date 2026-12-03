# Architecture

## Stack

- Server: Node.js 22, NestJS, Drizzle ORM, PostgreSQL 16, zod validation, JWT auth.
- Web: React 18, Vite, TanStack Query, Zustand, Tailwind. Hash routing so one build runs from the server and inside the desktop app.
- Desktop till: Electron with a narrow preload bridge (`window.posBridge`) for printing and the customer display.
- Shared package: pricing engine, permission matrix, ESC/POS / ZPL / TSPL output, barcode parsing. Used by till and server so both compute identical numbers.

## Data model

Main groups (see `apps/server/src/db/schema.ts`):

- Organisation: branch, app_user, terminal, setting, attendance, audit_log
- Catalogue: product, product_barcode (several per product, pack quantities), branch_price, category, tax_rate, promotion
- Stock: stock_movement (append-only ledger), stock_level (cache), stock_adjustment, stock_transfer
- Purchasing: supplier, purchase_order, goods_receipt, purchase_return, supplier_payment
- Customers: customer, loyalty_transaction (points ledger), customer_account_entry (credit ledger)
- Sales: sale, sale_line, sale_payment, sale_return, held_sale
- Cash: shift, cash_movement, expense, expense_category

Money is `numeric(14,2)`, quantities `numeric(14,3)` (weights to the gram), costs `numeric(14,4)`.

Stock, points and credit balances are ledgers. The cached figures (stock_level, customer.points, customer.balance) are rebuilt from the ledgers whenever rows arrive by sync, so two servers writing at once never lose a movement.

## Pricing

`packages/shared/src/cart.ts` prices a basket: per-line best promotion (percent, amount, fixed price, buy X get Y, X for a price), manual line discounts, a whole-bill discount spread over lines, VAT inclusive or exclusive, and cash rounding. The server re-prices every sale with the same code, using the promotions the till applied, and refuses a sale whose total differs (offline sales are accepted and flagged in the audit log instead, because the money was already taken).

## Sales are safe to retry

The till creates the sale id (UUID) and bill number (`CMB-T1-261203-0042`). If a request times out the till sends it again; the server returns the existing sale rather than making a second one. Sales that cannot be sent wait in the till's IndexedDB queue.

## Sync between HQ and branch servers

Each synced table has `row_version`, `version_at` and `sync_origin`, maintained by one trigger (`drizzle/0001_sync_triggers.sql`):

- every write takes the next value of a global sequence, so "changes after N" is reliable without trusting clocks
- readers only take versions older than 20 seconds, so a transaction that took a low number but committed late is not skipped
- rows HQ receives from branch X are stamped with X and never sent back to X
- rows a branch receives from HQ get version 0 so they are not pushed back

Direction per table is in `apps/server/src/modules/sync/entities.ts`: master data flows down only, sales/shifts/audit flow up only, stock documents, customers and users flow both ways with newest `updated_at` winning. Each branch receives only rows for its own branch (plus global tables). HQ rejects pushed rows that belong to another branch. A branch authenticates with a per-branch key (stored as a SHA-256 hash at HQ).

A row that cannot be applied (for example a duplicate code) is skipped, the rest of the batch continues, and the conflict is written to the audit log.

## Security

- Passwords and PINs hashed with bcrypt. PIN and password attempts are rate limited.
- Each till holds a terminal token from pairing; cashier PIN login only works on a paired till of the same branch.
- Manager approvals are short-lived (5 minute) tokens scoped to one permission.
- Every endpoint declares the permissions it needs; branch users are held to their branch on the server, not only in the UI.
- Audit log for logins, price changes, discounts with approval, voids, returns, cash movements, stock adjustments, settings and user changes.
- Run HQ behind HTTPS (Caddy in the compose file does this). Use a different `JWT_SECRET` on every server.

## Known limits of v1

- Returns are taken at the branch that issued the bill.
- Gift vouchers are recorded by number as a payment type; there is no voucher balance tracking yet.
- Serial (RS-232) scales that send live weight are not read yet; labelling scales and typed weights are supported.
- Card terminals are not integrated; the cashier keys the amount on the card machine and records the approval code.
