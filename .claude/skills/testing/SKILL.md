---
name: testing
description: Write, run, and fix tests, including unit, integration, and edge-case coverage, and diagnose failing tests. Use when asked to add tests, improve coverage, or investigate test failures.
---

# Testing

## Discover first
- Find the existing test framework, config, naming conventions, and how to run tests (check `package.json`, `pyproject.toml`, `Makefile`, CI config, README).
- Read neighboring tests and follow their style, fixtures, and helpers. Don't introduce a new framework unless asked.

## Writing tests
1. Read the code under test and identify its behavior and contract.
2. Cover: the happy path, boundaries, invalid input, error handling, empty/null cases, and any bug being fixed (regression test).
3. One behavior per test; descriptive names (`does X when Y`); Arrange-Act-Assert.
4. Test behavior, not implementation details.
5. Keep tests deterministic: mock time, randomness, network, and filesystem; no order dependence.
6. Prefer real objects over heavy mocking where practical.

## Running and fixing
- Run the new tests and the surrounding suite. Confirm new tests fail when the code is broken (or would catch the bug) and pass when correct.
- For failures: read the full error, determine whether the test or the code is wrong, and fix the root cause. Never weaken or delete an assertion just to get green.
- Flag flaky tests rather than retrying them silently.

## Output
Report: tests added and what they cover, commands run with pass/fail results, and any gaps or bugs discovered in the code under test.
