# Verification & Rollout

This document defines the cross-phase test plan, the rollout order, rollback notes, and the final acceptance checklist for the security remediation. It applies to Phases 0–4 described in `01-incident-response.md` … `05-low-and-hardening.md`.

---

## 1. Rollout order (with rationale)

The order is fixed by real dependencies, not just severity:

1. **Phase 0 — Incident response (today).** Rotate every exposed secret **before** anything else. Code fixes are meaningless while the JWT secret and DB password are publicly known. Purging git history only removes *future* exposure — rotation is what neutralizes the already-leaked material. Force password resets.
2. **Phase 1 — Critical code/infra (within days).** Sidecar RCE (C5) + no-auth-by-default (C6) + containers-as-root (H7) = the most direct path to full compromise that survives Phase 0. Stop bundling `.env` into backups (C4) so the next backup doesn't re-leak the freshly rotated secrets. Fix default-cred seeding (C3).
3. **Phase 2 — High-severity code (after Phase 1).** Authorization (H2), auth hardening (H1, H5, H6), XSS/uploads (H4), container de-rooting (H7), secrets-at-rest (H8, H9). Bulk of the engineering work.
4. **Phase 3 — Medium (overlaps Phase 2 tail).** Integrity (M1, M2), restore hardening (M3), token revocation (M4), cost/CSP (M5, M6), hygiene (M7–M9).
5. **Phase 4 — Low + preventive tooling.** Adds CI/secret-scanning (L5) that **prevents recurrence** of the Phase 0 problems — prioritize this one early within Phase 4.

> **Sequencing rule:** never merge a Phase 2+ change that *depends* on a cookie-auth/CSRF design (H5/H6) until you've decided the H5/H6 direction, or you'll wire things twice.

---

## 2. Per-phase test plan

### Phase 0 verification
- `git ls-files | grep -E '\.env$|database_backup\.sql|cookies\.txt'` → empty.
- `git log --all -p | grep -F '<old-jwt-secret-prefix>'` → empty (history purged).
- Fresh login issues a token under the **new** secret; a stale token (old secret) is rejected with 401 against a protected endpoint.
- GitHub "Security" tab: no active alerts for the rotated secret values; Push Protection toggled on.
- All user passwords reset; seeded defaults no longer valid on any environment.
- DB reachable only with the new `totalevo_user` password.

### Phase 1 verification
- **C3:** fresh seed prints a unique admin password; `admin123` fails; first-login forces a password change (other API calls 403 until changed).
- **C4:** `tar -tzf <full-backup> | grep -E 'config/\.env$'` → empty; restore succeeds with out-of-band secrets.
- **C5:** `curl 'http://sidecar/find?pattern=$(id)'` (authenticated) executes no command; `grep -n "execAsync(\`" mega-sidecar/server.js` shows no user-influenced interpolation; `/find`/`/list` return generic errors, not raw `err.message`.
- **C6:** sidecar exits non-zero without `SIDECAR_API_KEY`; unauthenticated calls return 401; `/download` of `/app/.env` rejected by path allow-list.
- **H7 (if done here):** `docker exec <sidecar> id` → non-root; can't read `/app/.env`.

### Phase 2 verification
- **H1:** brute-force loop hits 429 after threshold; legit login still works.
- **H2:** for each resource type, a low-priv token reading another user's object → 403/404. Automated negative tests per resource pass.
- **H3:** PUT `/settings` with `receiptCurrentNumber` or unknown field → rejected/ignored; malformed `username` → 400.
- **H4:** SVG upload rejected/sanitized; direct GET of an upload → attachment (no script execution); `/uploads` → 401 without token.
- **H5:** `localStorage` has no `authToken` after login; XSS PoC can't exfiltrate a token; API calls work via httpOnly cookie.
- **H6:** state-changing request without CSRF header → 403 (if wired); or `csrfMiddleware` has no references (if removed) and the decision is documented.
- **H7:** `docker exec <svc> id` → non-root on all three images; `cap_drop: ALL`, `no-new-privileges` set; app functions normally.
- **H8:** `SELECT email_smtp_password FROM settings` → ciphertext (not plaintext); email send still works.
- **H9:** `ps -ef | grep mega-login` → no password visible.

### Phase 3 verification
- **M1:** order with `price: 0.01` for a known item → rejected; recorded total uses DB price.
- **M2:** order with `quantity: -5` or `0` → 400.
- **M3:** oversized upload → rejected; archive with `../`/symlink members → rejected; valid restore works; upload streamed to disk (memory bounded).
- **M4:** pre-change token → 401 after password change.
- **M5:** new hashes are `$2b$12$…`; old cost-10 hash upgrades on next login.
- **M6:** response headers contain no `unsafe-eval`; `unsafe-inline` replaced by nonce; HSTS present.
- **M7:** allow-list unit test rejects metacharacter `database` value.
- **M8:** `git ls-files | grep -E 'cookies\.txt|^\{\{PORT\}\}|\.playwright-mcp'` → empty.
- **M9:** anonymous `GET /api/version` → no `nodeVersion`/`environment`.

### Phase 4 verification
- **L1:** PDF helper rejects `../../etc/passwd`; legitimate names unchanged.
- **L2:** `docker compose up` without `.env` → error; `db` not in `external-network`.
- **L3:** logged `databaseUrl`/`pgpassword` payload → `[REDACTED]`.
- **L4:** backups encrypted on disk; retention policy documented.
- **L5:** PR with a fake secret → CI fails; `npm audit` runs.
- **L6:** `<script>` in `paymentInstructions` → stripped/escaped in rendered output.
- **L7:** `curl -I` production → strict CSP, `X-XSS-Protection: 0`, HSTS present.

---

## 3. Regression & automated test coverage to add

New tests required as part of the fixes (so they don't regress):

| Area | Test |
|---|---|
| Authz (H2) | Negative test per resource: low-priv user → 403/404 on other-user object |
| Payment integrity (M1/M2) | Tampered price → rejected; negative/zero qty → 400 |
| Backup (C4/M3) | Archive contains no `.env`; oversized/traversal archive rejected |
| Sidecar (C5/C6) | Shell-metachar pattern/path → no shell eval; no-key boot exits; unauth → 401 |
| Auth (H1/M4/M5) | Rate-limit 429; password-change revokes tokens; hash cost upgrade |
| Uploads (H4) | SVG rejected; `/uploads` 401; attachment disposition |
| Logger (L3) | Secret-bearing keys redacted |
| PDF (L1) | Path-traversal rejected |
| CI (L5) | gitleaks + semgrep + `npm audit` gates on PR |

Run `npm audit --production` and (if added) `semgrep`/`gitleaks` in CI as gates.

---

## 4. Rollback notes

- **Phase 0 is not rollback-able in the usual sense** — once secrets are rotated and history is force-pushed, you can't "undo" without re-exposing material. Treat Phase 0 as a one-way operation. Keep a written incident record.
- **Phase 1/2 code changes:** ship behind feature flags where feasible (e.g. cookie-auth behind a flag so you can flip back to bearer-header if needed). Each change should be independently revertible via `git revert`.
- **Sidecar (C5/C6):** keep the old behavior reachable only by setting `SIDECAR_API_KEY` empty *disabled by default* — do not ship a "bypass" path.
- **Container de-rooting (H7):** if a volume-permission issue breaks the app, the immediate mitigation is a `chown` entrypoint or a `user:` override in compose; avoid reverting to root.
- **bcrypt cost (M5):** if login latency is unacceptable, the cost is env-configurable (per the fix) — lower it deliberately rather than reverting the upgrade-on-login logic.
- **CSP (M6):** deploy enforcement **after** a `Content-Security-Policy-Report-Only` period collecting violations; keep the report-only config ready to re-enable if a dependency breaks.

---

## 5. Final acceptance checklist

Sign off only when all of the following hold on the production deployment:

### Secrets & history
- [ ] JWT secret, DB password, MEGA password, SMTP creds all rotated; old values invalid everywhere.
- [ ] `.env`, `backups/*.sql`, `cookies.txt` purged from git history; force-pushed; collaborators re-cloned.
- [ ] GitHub Secret Scanning + Push Protection on; pre-commit `gitleaks` hook + CI secret-scan active.

### Critical exploit paths
- [ ] Sidecar: arg-array `spawn` everywhere (no shell interpolation); fails closed without `SIDECAR_API_KEY`; internal-network only; path allow-list on up/download.
- [ ] Backups never contain `.env`; restore works with out-of-band secrets.
- [ ] No seeded default passwords; first-login forced reset works.

### Auth & authz
- [ ] Login rate-limited; brute-force → 429.
- [ ] Every `/:id` handler has ownership/role authorization; negative tests pass.
- [ ] Settings/users mutations `zod`-validated; financial counters not client-settable.
- [ ] Password change revokes existing tokens.
- [ ] JWT in httpOnly cookie (not `localStorage`); CSRF enforced (or dead CSRF code removed by decision).

### Hardening
- [ ] All containers non-root with dropped caps + `no-new-privileges`.
- [ ] SVG uploads disallowed/sanitized; `/uploads` auth-required; no `Access-Control-Allow-Origin: *` there.
- [ ] SMTP password encrypted at rest; MEGA password not in argv.
- [ ] Payment price/quantity validated server-side (DB-authoritative price, qty > 0).
- [ ] Restore upload size-limited, streamed, member-validated.
- [ ] bcrypt cost ≥ 12 with upgrade-on-login.
- [ ] CSP: no `unsafe-eval`, nonce-based inline, HSTS on, `X-XSS-Protection: 0`.

### Defense-in-depth
- [ ] PDF path guards; logger regex redaction; `/api/version` non-leaky.
- [ ] Compose fails closed without DB password; `db` off `external-network`.
- [ ] CI runs: secret-scan + SAST + `npm audit` + tests/lint on every PR.
- [ ] Invoice template fields sanitized; backups encrypted; retention policy documented.

### Operational
- [ ] Backups verified restorable end-to-end (including out-of-band secret re-supply).
- [ ] Incident report written (what was exposed, what was rotated, notifications sent).
- [ ] Monitoring/alerting on auth failures (rate-limit hits), sidecar errors, and backup failures.

---

## 6. Out of scope / follow-ups (not part of this plan)

- Deep penetration testing / red-team engagement (this plan is based on a code audit; a live pentest may find runtime issues).
- Formal GDPR/PCI compliance assessment (relevant to L4 and the leaked PII in C2 — seek legal/compliance guidance).
- Migration off MEGA to a different cloud provider (if the sidecar's risk profile remains a concern).
- Performance/load testing after de-rooting and bcrypt cost increase.
