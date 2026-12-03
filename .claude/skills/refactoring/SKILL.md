---
name: refactoring
description: Restructure existing code to improve readability, modularity, and maintainability while preserving behavior. Use when asked to refactor, extract, split, rename, or simplify code structure.
---

# Refactoring

## Rules
- **Preserve behavior.** Refactor and feature changes never share a step.
- Have a safety net first: existing tests, or add characterization tests before changing untested code.
- Work in small steps; keep the code building and tests passing after each one.

## Process
1. Clarify the goal (what pain are we removing?) and scope.
2. Read the code and its callers; map dependencies before moving anything.
3. Ensure tests cover the area; add them if not.
4. Apply one refactoring at a time, running tests after each.
5. Update all references, imports, docs, and comments affected.
6. Summarize the structural changes.

## Typical moves
- Extract function/module/class; inline needless indirection.
- Rename for clarity; remove duplication.
- Split large functions and files; reduce nesting with early returns.
- Replace magic values with named constants; replace conditionals with polymorphism or lookup tables when it clarifies.
- Tighten interfaces; reduce coupling and circular dependencies.

## Avoid
- Speculative abstraction for hypothetical future needs.
- Mixing in formatting-only churn that hides real changes.
- Changing public APIs without flagging it and listing affected callers.

## Output
List what moved or changed, why it's better, test results before and after, and any follow-ups left out of scope.
