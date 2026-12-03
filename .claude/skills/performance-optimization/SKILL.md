---
name: performance-optimization
description: Measure-first performance work for the multi-shop POS: scan-to-screen latency, checkout speed, receipt and label print time, product lookup, sync between counters and branches, and reporting. Use when checkout feels slow or before optimizing hot paths.
---

# POS Performance Optimization

## Purpose and responsibilities
Make the POS faster where cashiers feel it, without risking correctness. At a counter, seconds matter: a slow scan, a lagging total, or a stalled receipt creates queues. This skill measures, locates bottlenecks, and proposes or applies safe optimizations only when asked.

## When to use
- Slow barcode scan to product display, slow cart updates, slow payment completion.
- Slow receipt or label printing, especially bulk label runs.
- Product search or catalog load times grow with catalog size or shop count.
- Sync lag between counters or branches, slow end-of-day or stock reports.
- Memory growth or UI freezes during long shifts.

## Step-by-step workflow
1. **Discover the stack and data flow** from the repository: how a scan becomes a cart line, how totals are computed, how a sale is saved, how printing is triggered, how config is loaded and merged. Do not assume a database, framework, or device interface.
2. **Define the target**: operation, metric (p50/p95 latency, throughput, memory), and acceptable threshold, agreed with the user.
3. **Baseline** with measurements on test or dev data: timers, profiler, query logs, query plans (`EXPLAIN`), network traces. Record numbers before touching anything.
4. **Find the bottleneck** with evidence. Rank by share of total time.
5. **Analyze impact and risk** of each candidate fix before recommending it: correctness, behavior change, cache invalidation, memory, backward compatibility, effect on other shops.
6. **Propose the smallest change** with the best gain. Apply only if the user asked for implementation.
7. **Re-measure** against the baseline under comparable load. Drop changes that don't help.
8. **Report** before/after numbers, trade-offs, and remaining opportunities.

## POS hot spots to examine
- **Product lookup by barcode**: indexed exact-match vs. scans; barcode normalization cost; per-scan config reads.
- **Cart recalculation**: recomputing everything on each added line; repeated tax/discount rule lookups.
- **Config resolution**: merging common + shop-specific config on every request instead of once and cached with correct invalidation.
- **Sale persistence**: N+1 writes for sale lines, synchronous work (printing, sync) blocking the "sale complete" screen.
- **Printing**: template rendering cost, logo/image conversion each print, printer queue serialization across multiple printers, label batch generation.
- **Multi-counter contention**: lock contention on inventory rows, hot-row updates for popular items, polling instead of event-driven sync.
- **Reports**: unindexed date/shop filters, loading all rows to aggregate in application code.
- **Long-running sessions**: leaks in scanner listeners, unbounded in-memory caches or logs.

## Production-level safety requirements
- Measure only against test/dev data and non-production devices. Never run load tests against live shop databases, real payment gateways, or real printers.
- No schema changes, new indexes, or config changes on production as part of this skill. Recommend them with impact analysis (lock time, size, rollout order) for the user to schedule.
- Never trade correctness for speed: money, tax, and inventory results must be identical. Compare outputs before and after on the same inputs.
- Caches must be keyed by shop/branch and invalidated on config or price changes. A stale price or a cross-shop cache hit is worse than a slow scan.
- Preserve backward compatibility and existing functionality. Prefer additive, reversible changes, ideally behind a flag.
- Avoid destructive commands.

## POS-specific examples
- Scan lookup takes 400 ms because the barcode column has no index: recommend an index, estimate build time and lock impact on large tables, and propose rollout.
- Receipt printing blocks the sale-complete screen: move printing to an asynchronous queue with failure retry and a visible "reprint" path, verifying that a print failure never loses the sale.
- Shop config re-read from disk on every scan: cache per shop with invalidation on config change.
- Label batch of 500 items takes minutes: render templates once and fill fields, reuse converted logos.

## Testing and verification requirements
- Before/after numbers for the same scenario, with enough runs to show variance.
- Functional equivalence: identical totals, taxes, receipts, label output, and inventory deltas on a fixed test set.
- Concurrency check: several simulated counters selling the same items must not oversell or corrupt counts.
- Failure paths still work: printer offline, scanner disconnect, sync unreachable.
- Run the existing test suite; add a regression/benchmark test for the optimized path where the project has test infrastructure.
