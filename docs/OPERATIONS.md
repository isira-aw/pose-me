# Operations

## Roles

| Module | Owner | Branch manager | Cashier | Inventory manager | Accountant | Developer |
|---|---|---|---|---|---|---|
| Dashboard | ✓ | ✓ | Limited | ✓ | ✓ | ✓ |
| Sales & billing | ✓ | ✓ | ✓ | — | View | ✓ |
| Products & categories | ✓ | ✓ | View | ✓ | View | ✓ |
| Inventory | ✓ | ✓ | — | ✓ | View | ✓ |
| Purchasing & suppliers | ✓ | ✓ | — | ✓ | View | ✓ |
| Customers & loyalty | ✓ | ✓ | Limited | — | View | ✓ |
| Barcode & label printing | ✓ | ✓ | Limited | ✓ | — | ✓ |
| Returns & refunds | ✓ | ✓ | Limited | — | View | ✓ |
| Promotions & discounts | ✓ | ✓ | Apply only | — | View | ✓ |
| Employees | ✓ | ✓ | — | — | — | ✓ |
| Expenses & cash | ✓ | ✓ | Limited | — | ✓ | ✓ |
| Reports | ✓ | ✓ | Own shift | Stock | Financial | ✓ |
| Branch management | ✓ | Limited | — | — | — | ✓ |
| System & hardware | ✓ | Limited | — | Limited | — | ✓ |
| Sync monitoring | ✓ | ✓ | — | — | — | ✓ |

The matrix lives in `packages/shared/src/permissions.ts` and is enforced by the server on every request. The back office shows it under Employees, Role access. Single permissions can be added or removed per person in the employee form.

Owners, accountants and developers see all branches. Everyone else is held to their own branch.

## Manager approvals at the till

A manager taps their name and enters their PIN on the cashier's screen. Needed for:

- price changes (except items marked "price typed at till")
- discounts above the cashier limit (Settings, Sales rules)
- credit sales to a customer account
- voiding a bill
- refunds above the limit, or on bills older than the return window
- pay ins, pay outs and cash pickups

Every approval is written to the audit log with who asked and who approved.

## Daily routine

1. Cashier signs in with their PIN, counts the float and opens the shift.
2. Sell. Hold a bill (F6) when a customer steps away; recall it (F7) on any till in the branch.
3. Pick up surplus cash to the safe during the day (Cash in/out, Cash pickup).
4. At close, the cashier counts notes and coins into the close-shift screen. With blind close on, they do not see the expected amount first. The difference shows on screen and in Shifts & cash-up.
5. Managers check Shifts & cash-up, the dashboard and the audit log for voids and overrides.

Keyboard: F2 quantity, F3 price, F4 discount, F5 customer, F6 hold, F7 recall, F8 return, F12 pay, Delete remove line, arrows move between lines.

## Stock

- Goods arrive: Goods received (GRN). Stock goes up, cost is averaged, selling prices can be updated from the GRN, expiry dates are kept for the Expiring report. Print shelf or product labels for the GRN from Labels.
- Damage, expiry, theft: Adjustments. Full or partial counts: New stock count (enter what is on the shelf).
- Between branches: Transfers. Stock leaves when sent and arrives when the receiving branch confirms.
- Reorder: Purchase orders, "Fill with items below reorder level".

The till lets you sell items that show zero stock (Settings can block this), because the shelf is usually right and a waiting queue costs more. Counts then correct the books.

## Offline behaviour

- Branch server offline from HQ: nothing changes at the tills. Sync status shows the waiting changes; they send automatically.
- Till cannot reach its server: the till keeps its price list and keeps selling. Sales are stored on the till ("sales waiting to send" in the top bar) and sent when the server is back. Receipts still print.
- Prices changed at HQ reach tills within about a minute of the branch server receiving them.

## Backups and restore

The Windows branch installer dumps the database every night to `C:\POS-Backups` (14 days kept). The single `.exe` install has no automatic backup yet. Copy backups off the machine: a cloud drive folder or a USB drive taken home weekly.

Restore:

```bash
createdb pos_restore
pg_restore -d pos_restore backups/pos-2026-12-01.dump
# point DATABASE_URL at pos_restore and restart
```

A lost branch server can also be rebuilt from HQ: install a fresh one with the same branch code and a new sync key; it downloads everything again. Sales not yet synced are only on the old machine, so keep its backups.

## Troubleshooting

| Problem | Check |
|---|---|
| Till says Offline | Network cable, server PC on, `http://<server>:4000/api/health` opens in a browser |
| Printer not printing | Printer IP pings, port 9100, Tills and devices, Print test page |
| Scan adds the wrong item or nothing | Barcode on the product, scanner sends Enter, scale prefix settings |
| Branch not syncing | Back office, Sync: last error. HQ reachable from the branch PC, sync key correct, branch sync enabled at HQ |
| "Manager approval needed" | Expected for the actions listed above |
| Cashier forgot PIN | Manager sets a new PIN in Employees |
