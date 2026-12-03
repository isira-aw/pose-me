---
name: code-cleanup
description: Safe, behavior-preserving cleanup for the multi-shop POS codebase. Removes dead code, debug leftovers and inconsistencies without breaking checkout, payments, inventory, device integration, or shop configuration. Use for tidying, lint fixes, and removing unused code.
---

# POS Code Cleanup

## Purpose and responsibilities
Improve hygiene in a live POS codebase **without changing behavior**. In a system running real checkouts, "unused" code is often used indirectly (by device drivers, shop-specific config, label templates, or scheduled jobs), so cleanup is conservative and evidence-based.

## When to use
- User asks to tidy, lint, or remove unused code, imports, or debug output.
- After a feature lands and leftovers (temp logs, commented-out blocks) remain.
- Not for restructuring (use `refactoring`) or speed work (use `performance-optimization`).

## Step-by-step workflow
1. **Discover.** Identify language, formatter, linter, test command, and project layout from the repo. Do not assume. If no tooling is configured, say so and do not introduce new tooling without asking.
2. **Scope.** Limit to the files the user named or files changed on the current branch. State the scope.
3. **Baseline.** Run existing lint/tests (non-destructive, against test/dev data only). Record results.
4. **Classify candidates** as: *Safe* (unused local variable/import, `console.log`/`print` debug, commented-out code), *Needs proof* (unused function, class, file, config key, route), *Do not touch*.
5. **Prove before removing.** For "needs proof" items, search for all references including dynamic use: string-built names, reflection, config-driven lookup, template placeholders, scheduled job names, route tables, and per-shop config. If proof is incomplete, leave it and list it in the report.
6. **Apply in small groups**, one logical kind of cleanup at a time.
7. **Re-run lint/tests.** Results must match the baseline.
8. **Report** removed, kept-and-why, and unverified items.

## Production-level safety requirements
- No change to runtime behavior, public APIs, database schema, migrations, or production configuration.
- Do not delete or replace functionality. Remove only code proven unreachable and unreferenced.
- Preserve backward compatibility: keep legacy config keys, old receipt/label template fields, and old API fields that any shop or counter may still use.
- Never run destructive commands (`git clean`, `reset --hard`, bulk deletes, DB or file purges).
- Do not "fix" rounding, tax, or pricing logic while cleaning. Report suspicious logic instead.
- Do not reformat whole files that carry unrelated changes; avoid noisy diffs that hide real edits.

## Do-not-touch zones unless verified (POS-specific)
- Device code for barcode scanners and receipt/label printers (timing, encodings, command byte sequences, vendor workarounds look odd but are often deliberate).
- Payment, refund, tax, discount, and rounding code.
- Sync/queue/offline logic between counters and branches.
- Shop-specific config handling and per-branch overrides.
- Receipt and label templates (an apparently unused field may be used by one shop's layout).
- Comments explaining hardware quirks or legal/tax requirements.

## POS-specific examples
- Safe: remove a leftover `print("scan:", code)` from the scanner handler. Check the log is not parsed by anything first.
- Needs proof: a `formatLabel58mm` function with no direct callers. Check label size lookup by shop config before removing.
- Leave and report: a legacy `receipt_footer_v1` config key still read for one branch.
- Leave alone: a `sleep(50ms)` in the printer driver. It may be a hardware timing workaround.

## Testing and verification requirements
- Lint/format/tests green and equal to baseline.
- If the repo has tests for checkout, receipts, labels, or config merging, run them. If it has none for the touched area, say so and avoid removing anything in that area.
- Confirm the diff contains no behavior-bearing changes: review it line by line before finishing.
- Report commands run, results, and anything skipped.
