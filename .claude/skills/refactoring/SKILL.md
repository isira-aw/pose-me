---
name: refactoring
description: Behavior-preserving restructuring of the multi-shop POS code (checkout, payments, inventory, device integration, config layering) with impact analysis and backward compatibility. Use when asked to restructure, extract, split, rename, or simplify POS modules.
---

# POS Refactoring

## Purpose and responsibilities
Improve the structure of a live POS codebase while **keeping behavior identical**. Real shops depend on it daily, so every refactor must be small, reversible, covered by tests, and analyzed for impact on counters, branches, and devices before it starts.

## When to use
- Modules are too large or tangled (for example sale logic mixed with printing or UI).
- Device code (scanners, printers) is duplicated or hard to extend to new models.
- Common vs. shop-specific configuration handling is confusing or inconsistent.
- The user asks to extract, rename, split, or reorganize code.
- Not for bug fixes or new features (keep those separate), pure cleanup (`code-cleanup`), or speed work (`performance-optimization`).

## Step-by-step workflow
1. **Discover the architecture.** Read the repository: layers, entry points, how a sale flows from scan to payment to inventory to receipt, how config is merged, and how each device type is integrated. Do not assume. Write down what you verified and what is unknown.
2. **Clarify the goal and scope.** What pain is removed, which modules, what is explicitly out of scope.
3. **Impact analysis (before any edit).** List:
   - callers and dependents (search all references, including string/config/template-driven ones),
   - public interfaces, config keys, API fields, database columns, and file formats that other counters, branches, or older shop installs may rely on,
   - device behaviors affected (print formats, scanner input handling),
   - mixed-version risk: counters or branches running different versions at the same time during a rollout,
   - data and sync effects (queued sales, offline records in an old format).
   Present this to the user; stop and ask if risk is high or unknowns remain.
4. **Safety net.** Confirm tests cover the area. If not, add characterization tests that capture current behavior first (only new test files, no behavior change).
5. **Refactor in small steps**, one structural move at a time (extract, rename, move, split), running tests after each.
6. **Preserve compatibility.** Keep old function signatures, config keys, API fields, and data formats working, using adapters or deprecation shims when structure changes.
7. **Verify and report.** Tests before/after, outputs identical, structure changes listed, follow-ups noted.

## Production-level safety requirements
- No change to behavior, database schemas, migrations, or production configuration as part of a refactor.
- Do not delete or replace existing functionality. Deprecate with a shim; remove only in a separate, approved step after usage is proven zero.
- Public contracts stay stable: receipt and label output, config file formats, API payloads, stored data.
- Keep money, tax, discount, and rounding code paths bit-for-bit equivalent. Never "tidy" arithmetic while moving it.
- Each step independently deployable and revertible. Avoid big-bang rewrites.
- No destructive commands.

## Refactoring patterns for POS
- **Separate concerns in checkout**: pricing/tax engine, inventory movement, payment recording, and receipt rendering as distinct units with explicit inputs/outputs.
- **Device abstraction**: a common scanner and printer interface with per-model adapters, so a new scanner or printer model adds an adapter, not conditionals across the codebase.
- **Config layering**: one place that resolves common defaults, then shop overrides, with documented precedence and validation.
- **Templates**: receipt and label rendering driven by templates and data, not string building scattered in business code.
- **Idempotent, explicit sale lifecycle**: clear states (draft, paid, completed, voided) instead of implicit flags.

## POS-specific examples
- Extract `calculateTotals(cart, shopConfig)` into a pure function, then prove with fixed test carts that results are identical to the old inline code for each shop's tax setup.
- Replace scattered `if (printerModel === ...)` branches with adapters while keeping the old model names resolving from existing shop config.
- Rename an internal config key: support both old and new keys, with the new taking precedence and a warning log for the old.

## Testing and verification requirements
- Run the full existing suite before and after; results must match.
- Golden-output tests: identical totals, tax, discounts, receipt text/bytes, and label output for a fixed set of carts, including multi-shop configs, edge cases (zero price, large quantities, rounding), and refunds/voids.
- Compatibility tests: old config keys and data formats still load; mixed-version behavior considered.
- Device paths covered with fakes or mocks (never real payment gateways or live printers/shops).
- Report which areas had no coverage and were deliberately not refactored.
