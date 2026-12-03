---
name: security-review
description: Review code or pending changes for security vulnerabilities such as injection, broken auth, secrets exposure, unsafe deserialization, and insecure dependencies. Use when asked to audit, security-check, or harden code.
---

# Security Review

## Scope
Default to the pending changes (`git diff main...HEAD` plus uncommitted work). If the user names files or a directory, review those instead.

## Checklist
1. **Injection**: SQL, shell/command, template, path traversal, XSS, SSRF. Trace untrusted input to every sink.
2. **Authentication & authorization**: missing checks, IDOR, privilege escalation, weak session/token handling.
3. **Secrets**: hardcoded keys, tokens, passwords, credentials in logs, config, or test fixtures.
4. **Data handling**: sensitive data in logs/errors, missing encryption, over-broad responses, PII leaks.
5. **Input validation**: missing bounds/type/size checks, unsafe deserialization, regex DoS.
6. **Dependencies**: known-vulnerable or unpinned packages; run the ecosystem's audit tool if available (`npm audit`, `pip-audit`, etc.).
7. **Config**: permissive CORS, debug mode, missing security headers, insecure defaults.

## Process
- Read the code; don't guess. Follow data flow from source to sink.
- Only report issues you can describe with a concrete exploit path. Avoid speculative noise.
- Do not modify code unless asked; report first.

## Output
For each finding: **Severity** (Critical/High/Medium/Low), **Location** (`file:line`), **Issue**, **Exploit scenario**, **Fix**. Order by severity. If nothing is found, say so and list what was checked.
