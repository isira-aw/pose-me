---
name: code-cleanup
description: Clean up code by removing dead code, unused imports and variables, stale comments, and debug leftovers, and by fixing formatting and naming inconsistencies without changing behavior. Use when asked to tidy, clean, or lint code.
---

# Code Cleanup

## Rules
- **Behavior must not change.** This is hygiene, not refactoring or feature work.
- Keep the diff small and reviewable. Touch only files in scope (the user's target, or the files changed on this branch).
- Match existing project conventions; run the project's formatter/linter if one is configured.

## What to clean
- Unused imports, variables, parameters, functions, and files (verify with a search that nothing references them, including dynamic/string usage).
- Commented-out code, stale TODOs that are already done, misleading comments.
- Debug leftovers: `console.log`, `print`, `debugger`, temporary files.
- Duplicated trivial code, inconsistent naming, inconsistent formatting.
- Obvious simplifications (redundant conditionals, needless temporaries).

## What to leave alone
- Public APIs and exports unless confirmed unused.
- Code you don't understand. Ask instead of deleting.
- Generated files and vendored code.

## Process
1. Identify scope and run existing lint/format/test commands for a baseline.
2. Make the cleanups in small logical groups.
3. Re-run lint and tests; confirm results match the baseline.
4. Summarize what was removed or changed and anything skipped and why.
