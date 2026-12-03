---
name: testing
description: Write, run, and diagnose tests for the multi-shop POS: checkout and totals, payments and refunds, inventory under concurrent counters, scanner input, receipt and label printing, shop-specific configuration, and sync. Use to add coverage, verify changes, or investigate failures.
---

# POS Testing

## Purpose and responsibilities
Prove the POS behaves correctly where mistakes cost real money: wrong totals, double charges, lost sales, wrong stock, broken receipts, wrong shop configuration. This skill designs, writes, runs, and interprets tests, and verifies other skills' changes.

## When to use
- Adding coverage for existing behavior before a refactor.
- Verifying any change to checkout, payments, inventory, devices, or config.
- Adding a regression test for a reported bug.
- Investigating failing or flaky tests.

## Step-by-step workflow
1. **Discover.** Find the test framework, runner command, config, fixtures, and naming conventions in the repository (manifest files, CI config, README). Do not assume a framework or add a new one without asking.
2. **Map the behavior under test**: inputs, outputs, side effects (database writes, device output, sync messages), and which shop/branch context it depends on.
3. **Choose the test level**: unit for pricing/tax/discount/config merge; integration for sale save plus inventory plus receipt; contract tests for device adapters using fakes; concurrency tests for multi-counter scenarios.
4. **Write tests** following the project's existing style, using Arrange-Act-Assert and one behavior per test.
5. **Run** the new tests and the related suite. Confirm a new test fails when the behavior is broken (or would catch the bug) and passes when correct.
6. **Diagnose failures** from the full error: decide whether the test or the code is wrong; fix the root cause. Never weaken, skip, or delete an assertion just to get green.
7. **Report** tests added, commands run with results, gaps, and bugs discovered.

## Production-level safety requirements
- Tests run only against test databases, in-memory/temp stores, and fakes. Never against production or live shop data, real payment gateways, real cash drawers, or physical printers.
- No schema changes or migrations on shared environments; tests create and tear down their own data.
- Test data uses fake customers and masked/test card tokens only.
- Tests must be deterministic: control time, randomness, IDs, and ordering; no dependence on network or hardware being present.
- Do not modify application source to make a test pass unless the user asked for the fix; report the defect instead.
- No destructive commands.

## Priority test areas for this POS
**Totals and money**
- Line totals, tax, discounts, rounding, and currency per shop configuration; zero-price items, large quantities, multi-line carts, mixed tax rates.
- Refunds and voids never exceed the original; partial refunds; split tenders; change due.

**Sale lifecycle and reliability**
- Idempotent completion: a retried "complete sale" creates one sale and one payment.
- Failure mid-sale (payment declined, crash before save) leaves consistent state and no phantom stock movement.
- Offline/queued sales sync once, in order, without duplicates after reconnect.

**Inventory with multiple counters**
- Concurrent sales of the same product from several counters: no lost updates, no silent overselling, correct final stock.
- Returns restore stock; adjustments are recorded; stock is isolated per branch.

**Multi-shop and configuration**
- Common config applies when no override exists; shop-specific override wins by the documented precedence; one shop's config never leaks to another.
- Data scoping: queries and reports for shop A never return shop B's records.
- Backward compatibility: old config keys and stored data formats still load.

**Barcode scanners**
- Valid and invalid barcodes, different symbologies and lengths, leading/trailing control characters, very fast repeated scans, unknown barcode handling, and multiple scanners sending input at once.

**Receipt and label printers**
- Golden-output tests for receipt text/bytes and label layout per shop template and paper/label size, including long product names, non-ASCII characters, and missing optional fields.
- Hostile content (printer control sequences in product names) is sanitized.
- Printer offline, paper out, or timeout: the sale is not lost, the failure is visible, and reprint works. Several printers handled independently.

**Security-relevant**
- Permission checks on refund, void, discount, price override, and stock adjustment; cross-shop access denied; sensitive data absent from logs and receipts.

## POS-specific example test cases
- `completeSale` called twice with the same request ID yields one sale record, one payment record, and stock reduced once.
- Two simulated counters each sell the last unit: exactly one succeeds, the other gets a clear out-of-stock result.
- Shop B overrides the receipt footer; shop A still prints the common footer.
- A product named with printer escape characters renders as plain text on the receipt.
- Refund of 12.00 against a 10.00 payment is rejected.

## Verification requirements
- Run the new tests, then the whole suite; report exact commands and pass/fail counts.
- Show the regression test fails before the fix and passes after, when verifying a bug fix.
- Include flaky-test handling: re-run to confirm, find the cause (timing, shared state, ordering), never silently retry.
- State clearly what is not covered (for example real-hardware behavior) and recommend a manual checklist on a test counter with real devices, run outside live trading hours.
