---
name: security-review
description: Security review for the multi-shop POS system covering payments, receipts, shop/branch isolation, device access (scanners, printers, counters), config and secrets. Use when auditing or checking changes that touch auth, payments, sales, inventory, devices, sync, or configuration.
---

# POS Security Review

## Purpose and responsibilities
Find and report security weaknesses in a production POS used by real shops. This skill is **review-only**: it reports findings and recommended fixes. It never edits application source, database schemas, or production configuration unless the user explicitly asks for a fix afterward.

## When to use
- Reviewing any change touching login, roles, payments, refunds, discounts, voids, price overrides, or cash-drawer actions.
- Changes to inventory adjustments, sales sync between counters/branches, or reporting.
- Changes to device integration (barcode scanners, receipt/label printers) or network endpoints.
- Changes to shop-specific or common configuration, secrets handling, logging, or backups.
- Before a release, or when the user asks for an audit.

## Step 1: Discover (never assume)
Before judging anything, establish from the repository itself:
1. Language, framework, database, and how counters talk to a server or to each other (local DB, central API, sync/queue).
2. How authentication, roles, and shop/branch identity are represented.
3. How payments are handled (own code, external terminal, gateway SDK) and what card data, if any, ever touches the system.
4. How scanners and printers connect (USB/HID, serial, network, OS print spooler, vendor SDK).
5. Where common vs. shop-specific configuration lives and how it is merged.
Record these as "Verified" or "Not found / unknown". Do not fill gaps with guesses; list them as open questions.

## Step 2: Review checklist (POS-specific)
**Tenant isolation (shop/branch):** every query, API route, report, and config read is scoped by shop/branch. Look for IDOR (changing an ID to read another shop's sales, products, staff, or settings), missing scope in joins/exports, and shared caches keyed without shop ID.

**Authorization on sensitive actions:** refunds, voids, manual price changes, discounts above threshold, stock adjustments, end-of-day/Z-report, cash-drawer open, config edits. These need server-side permission checks (not UI-only), and an audit record of who/when/where (counter ID).

**Payments:** no storage or logging of full card numbers, CVV, or track data. Tokens/references only. Amount, currency, and tender type validated server-side; client-supplied totals never trusted. Refunds bounded by the original payment. Payment confirmation not forgeable by a replayed or crafted request. Idempotency on payment/sale submission so a retry cannot double-charge or double-record.

**Money integrity:** totals, tax, and discounts recalculated server-side; integer/decimal money types, no float arithmetic; rounding rules consistent between counter, receipt, and reports.

**Inventory integrity:** negative or overflow quantities rejected; concurrent sales from several counters cannot oversell silently or corrupt counts; adjustments are logged, not overwritten.

**Devices and input:** barcode input treated as untrusted text (injection into queries, oversized strings, control characters). Label/receipt templates cannot execute code or render unescaped user/product data into commands (ESC/POS or ZPL/EPL command injection via product name or note fields). Printer/scanner network endpoints not exposed beyond the LAN and not unauthenticated where avoidable.

**Config and secrets:** no secrets, API keys, gateway credentials, or DB passwords in the repo, logs, receipts, or shop config files. Shop-specific config cannot override security-critical common settings. Config changes are validated and audited.

**Sync and offline:** if counters work offline, check tamper resistance of queued sales, conflict handling, replay protection, and safe behavior when the central system is unreachable.

**Logging and data exposure:** no PII or payment data in logs; error messages do not leak internals; receipts show only masked identifiers.

**Dependencies:** run the ecosystem's audit tool if available and read-only; report known-vulnerable packages, especially device/printer drivers and payment SDKs.

## Production-level safety requirements
- Read-only investigation. Do not run destructive commands, migrations, or anything that writes to a real database, device, or printer.
- Never use real customer or payment data; use fixtures or test data.
- Do not print secrets you find into the report. Show file and line, mask the value.
- Analyze the impact on running shops of each recommendation (downtime, data migration, re-login of staff, device re-pairing) and keep fixes backward compatible.
- Do not recommend deleting or replacing existing functionality; propose additive or guarded changes.

## POS-specific examples
- A refund endpoint accepts `shopId` from the request body: Critical, cross-shop refund.
- A product name containing printer escape sequences breaks or hijacks the receipt: Medium/High, sanitize per printer language.
- Two counters sell the last unit simultaneously and both succeed: High, inventory race.
- Shop config file lets a shop disable tax or audit logging: High, config precedence.
- Retried "complete sale" request creates a second sale and second payment: High, missing idempotency.

## Verification and testing requirements
For each finding, state how to verify (a request to replay, a query, a test case) using test data only. Recommend regression tests for each fixed issue: cross-shop access denied, permission-denied for each sensitive action, idempotent retry, hostile barcode/product strings, and masked data in logs and receipts.

## Output format
Per finding: **Severity** (Critical/High/Medium/Low), **Location** (`file:line`), **Issue**, **Exploit scenario in shop terms**, **Impact on live operations**, **Recommended fix (backward compatible)**, **How to verify**. Order by severity. Finish with the "Verified facts", "Unknown/open questions", and "Checked and clean" lists.
