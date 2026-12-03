---
name: performance-optimization
description: Find and fix performance problems such as slow algorithms, redundant work, N+1 queries, memory leaks, and heavy rendering or bundle size. Use when asked to speed up, profile, or optimize code.
---

# Performance Optimization

## Principle
Measure first, optimize second, measure again. Never optimize on intuition alone.

## Process
1. **Define the goal**: which operation, what metric (latency, throughput, memory, bundle size), what target.
2. **Baseline**: reproduce the slowness and record numbers (timers, profiler, benchmarks, Lighthouse, query logs).
3. **Locate the bottleneck**: profile rather than guess. Focus on the hottest path.
4. **Fix the biggest cost first**, one change at a time.
5. **Re-measure** and compare against baseline. Revert changes that don't help.
6. **Run tests** to confirm behavior is unchanged.

## Common targets
- Algorithmic complexity (nested loops, repeated scans, wrong data structure).
- Redundant computation: missing caching/memoization, recomputation in loops.
- I/O: N+1 queries, missing indexes, unbatched requests, sequential calls that could be parallel.
- Memory: leaks, unbounded caches/collections, large copies.
- Frontend: unnecessary re-renders, large bundles, unoptimized images, blocking scripts, layout thrash.

## Guardrails
- Don't trade correctness or readability for negligible gains.
- Note any added complexity, cache invalidation risk, or memory trade-off.

## Output
Report: baseline vs. after numbers, what changed and why, and remaining opportunities.
