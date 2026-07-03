# Phase 3 — Medium-Severity Fixes

**Priority:** 🟡 MEDIUM — implement after Phase 2 (can overlap with later Phase 2 work).
**Prerequisite:** Phases 0–1 complete; Phase 2 in progress. These are integrity, hardening, and correctness fixes that reduce exploit impact and close smaller gaps.

This phase covers M1–M9: price/quantity integrity, backup-restore hardening, token revocation on password change, bcrypt cost, CSP tightening, brittle CLI args, committed stray files, and version fingerprinting.

---

## [M1] Price tampering — client-supplied price trusted — 🟡 MEDIUM

- **Location:** `backend/src/handlers/transactions.ts:137` — `const itemPrice = item.price;` (straight from `req.body`). The recalculation (`:136-184`) recomputes `calculatedSubtotal`/`calculatedTax` from each item's **client-supplied** `price`, then only checks the client's totals match the recomputed totals. The product/variant lookup (`:294`, `tx.product.findUnique`) is used only for stock/naming — **never to compare `item.price` against the canonical DB price**.
- **Risk:** An authenticated cashier/attacker submits an order with an artificially low `price` per item; it's accepted, recording a fraudulent transaction and decrementing real stock. Financial-integrity compromise.
- **Fix:**
  1. Inside the payment transaction, look up the authoritative variant price from the DB (the `product.findUnique` already fetches the variant — extend it to read the sale price) and **recompute totals from that**, ignoring client `price`.
  2. If business rules require per-line price overrides (discounts/manual pricing), treat those as a privileged, audited action — require a role and log each override; never accept an arbitrary client price silently.
  3. Reject if the client-supplied price differs from the DB price beyond an allowed tolerance (or, better, drop client price entirely).
- **Verification:** Submitting an order with `price: 0.01` for a known-priced item is rejected; the recorded total uses the DB price.
- **Effort:** M.

---

## [M2] Negative / unvalidated item quantity — 🟡 MEDIUM

- **Location:** `backend/src/handlers/transactions.ts:127` — only `typeof item.quantity !== 'number'` is checked; no `quantity > 0` / upper-bound check.
- **Risk:** Negative quantities flow into stock math (`consumptions.set`, `multiplyMoney`, ledger rows) and totals; the stock-decrement guard at `:419-424` uses `quantity: { gte }`, which a negative quantity bypasses (no decrement = no guard failure). Combined with M1 this allows manipulation of computed totals and stock/consumption ledgers.
- **Fix:** Validate `Number.isFinite(quantity) && quantity > 0` (and within a sane per-line cap) before processing; reject otherwise.
- **Verification:** An order with `quantity: -5` or `0` is rejected (400).
- **Effort:** S.

---

## [M3] Backup restore zip-slip / DoS — 🟡 MEDIUM (admin-only today)

- **Location:** `backend/src/handlers/backup.ts:1109` — `spawn('tar', ['xzf', tarPath, '-C', extractDir])` after `:825` accepts an uploaded `.tar.gz` (up to **500 MB** via `backupUpload`, `backend/src/middleware/upload.ts:35` with `multer.memoryStorage()`). Restored SQL is piped into `psql` (`:1192`), and restore does `fs.rm('/app/storage/*')` (`:1221`).
- **Risk:** (a) **DoS/OOM** — a 500 MB memory-backed upload can OOM the ~768 MB backend container. (b) **Path traversal** — `tar` extraction without member-name validation (symlink/absolute-path tricks). (c) Admin (or forged-JWT admin via C1, now rotated) can overwrite the entire DB and storage volumes.
- **Fix:**
  1. **Drastically reduce the upload size limit** for restore (e.g. a few tens of MB, or whatever your real backups need), and **stream to disk** (`multer.diskStorage` / a temp file) instead of buffering in memory.
  2. **Validate archive members** before extraction: reject absolute paths, `..` segments, and symlinks; or extract with `tar --strip-components` + explicit member allow-list. Verify each resolved path stays within the extract dir.
  3. Gate restore behind a confirmation/audit step (already admin-only via `requireAdmin`, but log who/when/what-hash).
  4. Consider checksum verification of the uploaded archive before trusting its contents.
- **Verification:** An upload over the new limit is rejected; an archive containing `../etc/passwd`-style members or symlinks is rejected; restore of a valid archive still works.
- **Effort:** M.

---

## [M4] Password change doesn't revoke existing tokens — 🟡 MEDIUM

- **Location:** `backend/src/handlers/users.ts:163-177` — password change updates the hash but does **not** call `revokeAllUserTokens(user.id)`. The infra exists (`revokeAllUserTokens`, `users.tokensRevokedAt`).
- **Risk:** A compromised session survives a password reset.
- **Fix:** On password change, call `revokeAllUserTokens(user.id)` (and on role change / forced admin reset). Optionally re-issue a fresh token to the *current* caller so they aren't logged out mid-flow.
- **Verification:** After a password change, tokens issued before the change are rejected (401).
- **Effort:** S.

---

## [M5] bcrypt cost factor = 10 — 🟡 MEDIUM

- **Location:** `backend/src/utils/password.ts:3` — `const SALT_ROUNDS = 10;`.
- **Risk:** Cost 10 is the bcrypt default and increasingly cheap for offline cracking if the DB (or a backup — C2) leaks.
- **Fix:** Raise to **12** (or higher if latency budget allows for a POS with limited users). Add a one-time re-hash-on-login upgrade so existing hashes migrate to the new cost on next successful login. Make the cost configurable via env for future tuning.
- **Verification:** New passwords hash with cost 12 (`$2b$12$…`); a login under an old cost-10 hash succeeds and the stored hash is upgraded.
- **Effort:** S.

---

## [M6] CSP allows `unsafe-eval` + `unsafe-inline` — 🟡 MEDIUM

- **Location:** `nginx/nginx.conf` (security headers block): `script-src 'self' 'unsafe-inline' 'unsafe-eval'`. (`default-src 'self'` and `frame-ancestors 'none'` are present — good.)
- **Risk:** `unsafe-eval` re-enables `eval`/`Function(...)`, one of the main vectors CSP exists to block; combined with H5 (token in `localStorage`) a single XSS both steals the token and gets CSP's blessing to execute. App source contains **no** `eval`/`new Function`, so `unsafe-eval` appears unnecessary (likely a leftover or a dependency). `unsafe-inline` is plausibly driven by `@vitejs/plugin-legacy` inline bootstrap snippets in `dist/index.html`.
- **Fix:**
  1. **Remove `unsafe-eval`** — deploy with `Content-Security-Policy-Report-Only` first to confirm no dependency needs it, then enforce.
  2. Replace `unsafe-inline` with per-request **nonces** (or hashes for stable inline scripts).
  3. Reconcile the stricter sample policy in `headers.txt` (`script-src 'self'`, `X-XSS-Protection: 0`, HSTS present) vs the weaker nginx policy — align nginx to the stricter one. Pick one clickjacking stance (`X-Frame-Options: DENY` + `frame-ancestors 'none'`).
  4. Enable **HSTS** (`Strict-Transport-Security`) now that TLS terminates at nginx.
- **Verification:** CSP header in responses has no `unsafe-eval`; `unsafe-inline` replaced by nonce; no CSP violation reports in normal use.
- **Effort:** M.

---

## [M7] Brittle backup CLI arg interpolation — 🟡 MEDIUM

- **Location:** `backend/src/handlers/backup.ts` — `pg_dump`/`psql` called via arg arrays (good) after an `^[a-zA-Z0-9_.-]+$` allow-list (`parseDatabaseUrl`). However the `database` name is interpolated into SQL strings at `:1171,1178,1185` (`DROP DATABASE ${dbConfig.database}`) and into a shell `psql … -c "…"` at `:924,955`.
- **Risk:** Borderline-safe **only because** values come from the server's own `DATABASE_URL` (allow-list regex prevents injection). Brittle by construction — a future refactor could route user input into these paths.
- **Fix:**
  1. Prefer `psql --set ON_ERROR_STOP=on` with identifiers passed via `psql` variables / `quote_ident`, not string interpolation, for `DROP DATABASE` etc.
  2. Keep the allow-list regex as a hard guard and add a test asserting no user-controllable value reaches these strings.
  3. Prefer using the `pg` library / Prisma for DB-management operations where feasible instead of shelling out.
- **Verification:** Unit test that a `database` value with shell metacharacters is rejected by the allow-list before any CLI/SQL use.
- **Effort:** M.

---

## [M8] `cookies.txt` and stray artifacts committed — 🟡 MEDIUM

- **Location:** `cookies.txt` (Netscape cookie file, tracked), plus a unix socket file literally named `{{PORT}}` and a `.playwright-mcp/` directory with page dumps at repo root. `console-errors.log` exists (gitignored).
- **Risk:** Repo pollution and a risk of leaking session data if `cookies.txt` is ever populated. The `{{PORT}}` socket indicates an unexpanded template variable somewhere in tooling.
- **Fix:**
  1. `git rm --cached cookies.txt` and add `cookies.txt` to `.gitignore`. Purge from history if it ever held real cookies (Phase 0 pattern).
  2. Remove the stray `{{PORT}}` socket and fix the tooling that created it (unexpanded env substitution). Add `*.sock`, `{{*}}`, `.playwright-mcp/` to `.gitignore`.
  3. Ensure logs never land in the repo (keep `*.log` gitignored).
- **Verification:** `git ls-files | grep -E 'cookies\.txt|^\{\{PORT\}\}|\.playwright-mcp'` returns nothing.
- **Effort:** S.

---

## [M9] `/api/version` exposes Node version + env — 🟡 MEDIUM

- **Location:** `backend/src/router.ts:133-142` — returns `nodeVersion: process.version` and `environment` to any caller (the `/api` router has the general rate limiter but no auth).
- **Risk:** Unnecessary fingerprinting (aids targeted exploits against a known Node version).
- **Fix:** Remove `nodeVersion`/detailed env from the public response; return only the app version (and even that only if needed by the frontend). If diagnostic detail is required, gate it behind admin auth.
- **Verification:** Anonymous `GET /api/version` no longer returns `nodeVersion`/`environment`.
- **Effort:** S.

---

## Phase 3 completion checklist

- [ ] **M1** Item totals recomputed from DB (authoritative) variant price; client `price` no longer trusted.
- [ ] **M2** `quantity` validated `> 0` and bounded.
- [ ] **M3** Restore upload limit lowered; streamed to disk; archive members validated (no traversal/symlinks).
- [ ] **M4** Password change calls `revokeAllUserTokens`; old tokens rejected.
- [ ] **M5** bcrypt cost raised to 12 with re-hash-on-login upgrade.
- [ ] **M6** CSP: no `unsafe-eval`; `unsafe-inline` replaced by nonces; HSTS on; policy aligned with `headers.txt`.
- [ ] **M7** Backup CLI/SQL identifiers no longer string-interpolated; allow-list test added.
- [ ] **M8** `cookies.txt`/`{{PORT}}`/`.playwright-mcp` untracked/removed; gitignore updated.
- [ ] **M9** `/api/version` no longer leaks Node version/env.

> Next: Phase 4 (`05-low-and-hardening.md`) — PDF path guards, compose defaults, logger redaction, CI/CD, header policy alignment.
