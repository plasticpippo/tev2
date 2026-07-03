# Phase 4 — Low-Severity & Defense-in-Depth Hardening

**Priority:** 🟢 LOW / INFO — implement after Phase 2/3. These reduce residual risk, prevent regressions, and improve operational hygiene. Several of them (CI/CD, secret scanning) directly *prevent recurrence* of the Phase 0 issues.

This phase covers L1–L7: PDF path guards, compose defaults, logger redaction, PII-at-rest, CI/CD tooling, an unescaped invoice template field, and header-policy alignment.

---

## [L1] PDF path helpers lack a traversal guard — 🟢 LOW

- **Location:** `backend/src/services/pdfService.ts:237-248` — `getPDFPath`, `savePDFToStorage`, `deletePDFFromStorage` all do `path.join(STORAGE_PATH, filename)` with no `..`/basename check.
- **Risk:** Unsafe by design. Currently safe **only** because callers use the server-stored `receipt.pdfPath`; any future caller passing user-influenced input creates a path-traversal (read/write/delete outside storage).
- **Fix:**
  1. Normalize and validate: use `path.basename(filename)` and assert the resolved path stays within `STORAGE_PATH`:
     ```ts
     const safe = path.basename(filename);
     const resolved = path.resolve(STORAGE_PATH, safe);
     if (!resolved.startsWith(path.resolve(STORAGE_PATH) + path.sep)) throw new Error('invalid path');
     ```
  2. Add a unit test feeding `../../etc/passwd` and confirming rejection.
- **Verification:** Path-traversal test passes; no behavior change for legitimate filenames.
- **Effort:** S.

---

## [L2] Docker Compose fallback default credentials — 🟢 LOW

- **Location:** `docker-compose.yml` — `POSTGRES_PASSWORD:${POSTGRES_PASSWORD:-assopos_password}`, `POSTGRES_USER:${...:-assopos_user}`. The `db` service is on both `internal-network` and `external-network`.
- **Risk:** An unconfigured install boots with a known DB credential. The `external-network` attachment broadens exposure.
- **Fix:**
  1. **Fail closed:** remove the `:-assopos_password` fallback so compose refuses to start when `POSTGRES_PASSWORD` is unset. Document that `.env` must supply it.
  2. Remove `db` from `external-network` (it only needs to be reachable by the backend on `internal-network`).
- **Verification:** `docker compose up` without `.env` errors out; `db` is not on `external-network`.
- **Effort:** S.

---

## [L3] Logger redaction is exact-key only (and list contains bogus entries) — 🟢 LOW/INFO

- **Location:** `backend/src/utils/logger.ts:714` — redaction matches ~250 "sensitive" field names by exact case-insensitive equality (`lowerKey === …`). The `SENSITIVE_FIELDS` list also contains hundreds of nonsensical entries (`cardConnectingToServo`, …), reducing confidence.
- **Risk:** Keys outside the list, or that don't match exactly, are logged in cleartext (e.g. `pgpassword`, `databaseUrl`, `megaPassword`, `env`, `connectionString`).
- **Fix:**
  1. Switch to substring/regex matching for known secret-bearing keys (`password`, `secret`, `token`, `apiKey`, `databaseUrl`, `pgpassword`, `connectionString`, `…pwd`, `…key`).
  2. Trim the bogus entries from the list; keep it focused and reviewed.
  3. Add a test asserting a payload with `databaseUrl`/`pgpassword` is redacted.
- **Verification:** Log a payload with those keys; output shows `[REDACTED]`.
- **Effort:** S.

---

## [L4] PII / financial data stored unencrypted at rest — 🟢 INFO

- **Location:** `Customer` (`backend/prisma/schema.prisma`) stores `email`, `phone`, `vatNumber`, `address`, `postalCode` in plaintext; transactions store full financial data. No column-level encryption or DB-level TDE.
- **Risk:** Standard for an app DB, but relevant because backups (and the leaked dump — C2) carry this data in the clear. Relevant to GDPR/PII obligations.
- **Fix (context-dependent):**
  1. Ensure **backups are encrypted** at rest and access-controlled (tie to C4 — secret bundles must not ship in plaintext).
  2. Consider DB-level encryption-at-rest (Postgres TDE / disk encryption / volume encryption) for deployments handling real customer PII.
  3. Document a data-retention/disposal policy for customer PII.
  4. Lower priority than the above; treat as a compliance/architecture discussion, not a quick code fix.
- **Verification:** Backups encrypted on disk; documented retention policy.
- **Effort:** L (architecture).

---

## [L5] No CI/CD — no SAST / secret scanning / dependency checks — 🟢 LOW/INFO (but high preventive value)

- **Location:** No `.github/workflows` (only unrelated `node_modules` funding YAML).
- **Risk:** No automated guardrails → the Phase 0 failures (committed secrets) recur silently.
- **Fix:** Add a `.github/workflows/ci.yml` with:
  1. **Secret scanning** — `gitleaks` (or `trufflehog`) on every push/PR; enable GitHub **Push Protection** + **Secret Scanning** on the repo (org/repo settings).
  2. **SAST** — e.g. `eslint-security` / `semgrep` with OWASP rules.
  3. **Dependency audit** — `npm audit --production` (or ` Dependabot`/`osv-scanner`) gating on high/critical advisories.
  4. (Optional) **Snyk** / `trivy` image scan for the built containers.
  5. Run the existing test suite + lint on every PR.
- **Verification:** A PR adding a fake secret is blocked by CI; `npm audit` runs and reports.
- **Effort:** M.

---

## [L6] Unescaped `{{{ }}}` in invoice template — 🟢 LOW (stored-XSS sink if field becomes user-controllable)

- **Location:** `backend/templates/invoices/invoice-main.html.hbs:472` — `{{{invoice.paymentInstructions}}}` (triple-brace = unescaped). (Also `backend/templates/receipts/receipt-base.html.hbs:50` `{{{content}}}`, but that's internal partial composition — lower risk.)
- **Risk:** If `paymentInstructions` is ever user/store-controlled and not sanitized server-side, this is a stored-XSS sink into a browser-rendered invoice (PDF/preview). Customer PII fields in receipts are correctly double-brace escaped (good).
- **Fix:**
  1. Sanitize `paymentInstructions` server-side (a backend DOMPurify-equivalent; the frontend already has `frontend/utils/sanitization.ts` as a pattern).
  2. Prefer `{{invoice.paymentInstructions}}` (escaped) unless rich HTML is genuinely required; if rich HTML is required, run it through a sanitizer and constrain the allowed tag set.
- **Verification:** Inject `<script>` into `paymentInstructions`; rendered output has it stripped/escaped.
- **Effort:** S.

---

## [L7] Header policy inconsistency — 🟢 LOW/INFO

- **Location:** `headers.txt` (strong: `script-src 'self'`, `X-XSS-Protection: 0`, HSTS present) vs `nginx/nginx.conf` (weaker: `X-XSS-Protection "1; mode=block"`, `script-src 'self' 'unsafe-inline' 'unsafe-eval'`, HSTS commented out). The dev proxy `frontend/nginx.conf` sets no security headers at all.
- **Risk:** Confusion about which policy is live; the weaker nginx policy wins in production. `X-XSS-Protection: 1; mode=block` is deprecated and has introduced XSS in old browsers (recommended value is `0`).
- **Fix:**
  1. Standardize on the stricter policy in production `nginx/nginx.conf` (overlaps with M6).
  2. Set `X-XSS-Protection: 0`.
  3. Enable HSTS once TLS terminates at nginx.
  4. Add baseline headers to the dev proxy too (low effort, fewer surprises).
  5. Delete or repurpose `headers.txt` so there's a single source of truth.
- **Verification:** `curl -I` on production shows the strict policy; HSTS present; no `X-XSS-Protection: 1`.
- **Effort:** S.

---

## Phase 4 completion checklist

- [ ] **L1** PDF helpers validate basename + containment; traversal test added.
- [ ] **L2** Compose fails closed without `POSTGRES_PASSWORD`; `db` removed from `external-network`.
- [ ] **L3** Logger redacts by substring/regex; bogus list entries trimmed; test added.
- [ ] **L4** Backups encrypted at rest; retention/disposal policy documented (DB-level TDE optional).
- [ ] **L5** CI added: gitleaks + semgrep + `npm audit` + tests/lint; GitHub Push Protection on.
- [ ] **L6** Invoice `paymentInstructions` sanitized/escaped.
- [ ] **L7** Header policy unified on the strict variant; `X-XSS-Protection: 0`; HSTS on.

> Final step: cross-phase verification & rollout — see `06-verification-and-rollout.md`.
