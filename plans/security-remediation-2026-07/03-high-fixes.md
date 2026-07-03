# Phase 2 — High-Severity Fixes

**Priority:** 🟠 HIGH — implement after Phase 1.
**Prerequisite:** Phase 0 (rotation/purge) and Phase 1 (sidecar/container) complete. The fixes below assume the app is no longer running on compromised secrets or an RCE-exposed sidecar.

This phase covers the 9 High findings: **H1** login rate limiting, **H2** IDOR/ownership checks, **H3** mass assignment, **H4** SVG stored XSS + open `/uploads`, **H5** JWT in `localStorage`, **H6** CSRF wiring, **H7** container de-rooting, **H8** SMTP-at-rest encryption, **H9** MEGA password in argv.

---

## [H1] No rate limiting / brute-force protection on login — 🟠 HIGH

- **Location:** `authRateLimit` defined at `backend/src/index.ts:157` but **never applied** (zero references). Login at `backend/src/handlers/users.ts:230` (`POST /login`) has no limiter. General limiter (`index.ts:148`) allows 2000 req/15min/IP.
- **Risk:** Effectively unlimited online password brute-force / credential stuffing up to the 2000-req cap.
- **Fix:**
  1. Apply `authRateLimit` (tighten it: e.g. 5–10 attempts / 15 min / IP, and optionally per-username) to the login route — either where the router is mounted in `index.ts`/`router.ts`, or as route-level middleware:
     ```ts
     usersRouter.post('/login', authRateLimit, async (req, res) => { ... });
     ```
  2. Apply the same limiter to any other credential-touching endpoint (password reset, first-login change). The customer router already uses a router-level limiter (`customerRateLimiter`) as a pattern to follow.
  3. Consider a stricter keying on username (not just IP) with a short lockout, plus progressive backoff; optionally add CAPTCHA after N failures.
- **Verification:** Automated `curl` loop of wrong passwords hits 429 after the threshold; legitimate logins still succeed.
- **Effort:** S.

---

## [H2] Broad IDOR / no ownership checks — 🟠 HIGH

- **Location:** `authenticateToken` (any authenticated user) guards most `GET/PUT /:id` with no per-object authorization. Examples (single-tenant app, so blast radius is within one install, but still a real authorization failure):
  - `backend/src/handlers/users.ts:38` — `GET /api/users/:id` returns any user's DTO (contrast with `/receipt-preference` which does self/admin-check).
  - `backend/src/handlers/transactions.ts:994` — `GET /api/transactions/:id`.
  - `backend/src/handlers/customerHandler.ts:149` — `GET /api/customers/:id`.
  - Receipts (`receiptHandler.ts:308,547,606,721…`) — `GET /:id`, `/:id/pdf`, `/:id/download`, `POST /:id/email` expose customer PII (name, email, VAT) to any authenticated user.
  - `dailyClosings.ts:73`, `orderActivityLogs.ts:58`, `stockAdjustments.ts:28`, `tabs.ts:38`, `tableChecks.ts:68`, `tills.ts:26`.
  - `tabs.ts:151`, `tableChecks.ts:169` — transfer/assign operate on caller-supplied IDs with no ownership check.
  - (Counter-examples done right: `tables`/`shared layouts` use `verifyTableOwnership`/`verifyLayoutOwnership`.)
- **Risk:** A low-privilege cashier can read/modify other users' data, download any receipt (PII/PCI), view other users' profiles — full horizontal/vertical authorization bypass.
- **Fix:**
  1. Add a per-object authorization helper alongside the existing `verifyTableOwnership`/`verifyLayoutOwnership` and apply it in **every** `/:id` handler. For an object owned by a user, confirm `obj.userId === req.user.id` (or `req.user.role === 'ADMIN'`).
  2. For objects with no clear owner (transactions, daily closings, tills), gate by **role** (`requireRole(['ADMIN','MANAGER'])` for read where appropriate, admin-only for mutation) and document the policy.
  3. For receipts specifically, require the caller to be admin/manager (or the creating cashier) before returning PDFs/PII or sending email.
  4. Add automated tests: a low-priv token requesting another user's resource must get 403/404.
- **Verification:** A 403/404 is returned when a cashier reads another user's profile, another user's transaction, or any receipt they didn't create. Test suite covers at least one negative case per resource type.
- **Effort:** L (cross-cutting across ~15 handlers; mostly mechanical but touches many files).

---

## [H3] Mass assignment / over-binding on settings & users — 🟠 HIGH

- **Location:** `backend/src/handlers/settings.ts:359-407` (`PUT /api/settings`) destructures `req.body` and binds `email.smtpPassword`, `receipt.currentNumber`, `receipt.sequenceYear` straight to Prisma. `backend/src/handlers/users.ts` (`PUT /:id`) binds `name`/`username` with no schema validation (`zod` is a dependency, used only in `customerHandler`).
- **Risk:** Integrity: client can overwrite the receipt counter/sequence (financial integrity) or set arbitrary SMTP creds; unvalidated `name`/`username` allow malformed/hostile values.
- **Fix:**
  1. Validate every mutation body with `zod`. Allowlist the exact fields that may be set, and reject unknown fields.
  2. **Do not bind financial-counter fields** (`receiptCurrentNumber`, `receiptSequenceYear`) from client input — these must be server-managed only. If an admin truly needs to set them, gate behind a dedicated admin-only endpoint with explicit intent and an audit-log entry.
  3. Validate `smtpPassword` format/length before storing (and see H8 for at-rest encryption).
- **Verification:** A PUT containing `receiptCurrentNumber` or unknown fields is rejected (400) or silently ignored per policy; malformed `username` is rejected.
- **Effort:** M.

---

## [H4] Stored XSS via SVG upload + unauthenticated `/uploads` — 🟠 HIGH

- **Location:** SVG allowed in `backend/src/middleware/upload.ts:7` and `backend/src/services/logoUploadService.ts:7`. Uploaded files served from the **unauthenticated** static route `backend/src/index.ts:214` (`app.use('/uploads', express.static(...))`) with `Access-Control-Allow-Origin: *`.
- **Risk:** SVG can carry `<script>`/event handlers and execute in a browser when navigated to directly → stored XSS, compounded by H5 (JWT in `localStorage` = token theft). Open `/uploads` makes any dropped file world-readable if the port is reachable.
- **Fix:**
  1. **Disallow SVG** (`image/svg+xml`) from the upload allow-list, or sanitize SVGs server-side before storing.
  2. Serve uploads with `Content-Disposition: attachment` and a sandboxing `Content-Security-Policy: sandbox` header so they never render inline in the origin.
  3. **Require auth for `/uploads`** (or serve only specific generated filenames behind auth), and drop `Access-Control-Allow-Origin: *` on that route.
  4. Prefer serving uploads from a **cookieless origin** (e.g. a separate host/subdomain without the auth cookie/`credentials: 'include'`).
- **Verification:** Upload of an SVG is rejected (or sanitized); a direct browser GET of an uploaded file downloads rather than rendering/running scripts; `/uploads` returns 401 without a token.
- **Effort:** M.

---

## [H5] JWT stored in `localStorage` — 🟠 HIGH

- **Location:** `frontend/services/userService.ts:82-85` (writes `currentUser` + `authToken` to `localStorage`); read on every request at `frontend/services/apiBase.ts:78,117,179`.
- **Risk:** Any XSS anywhere in the origin can read `localStorage.getItem('authToken')` and exfiltrate a live JWT → full session takeover, bypassing the (good) httpOnly CSRF cookie controls. This combines badly with H4 and M6.
- **Fix:**
  1. **Move the bearer token into an httpOnly, Secure, SameSite=Strict (or Lax) cookie** set by the backend. The codebase already has a `credentials: 'include'` channel (`apiBase.ts:233`) and a CSRF double-submit setup — this migration is consistent with existing design.
  2. Remove all `localStorage.setItem('authToken', …)` / `getItem('authToken')` usage; keep at most a non-sensitive "remembered username" in `localStorage`.
  3. Keep only an in-memory reference (module-scoped / React context) for SPA session awareness; the cookie is the source of truth the server checks.
  4. Pair with a refresh-token rotation if you need long sessions; never persist tokens client-side-readable.
- **Verification:** `localStorage` contains no `authToken` after login; an XSS PoC can no longer exfiltrate a token; authenticated API calls still work via the httpOnly cookie.
- **Effort:** M (backend sets/parses cookie; frontend removes localStorage reads; CSRF already partly wired).

---

## [H6] CSRF middleware defined but never wired in — 🟠 HIGH

- **Location:** `backend/src/middleware/csrf.ts:164` exports `csrfMiddleware`; it is never registered in `index.ts`/`router.ts`. Login (`users.ts:285`) only *sets* CSRF cookies; no route verifies them.
- **Risk:** The app advertises a double-submit CSRF scheme that provides **no protection** because it is not enforced. Today the risk is mitigated because auth is bearer-header (not an ambient cookie), and CORS is allow-listed. But: (a) it's a defense-in-depth failure; (b) the moment auth drifts toward cookie-based (which H5 *recommends*), CSRF becomes live.
- **Fix:** This depends on H5:
  - **If you adopt the httpOnly cookie for auth (H5):** you **must** wire in `csrfMiddleware` on every state-changing route (POST/PUT/PATCH/DELETE), validating the double-submit token (`XSRF-TOKEN` cookie + `x-csrf-token` header, both already plumbed in the frontend).
  - **If you keep bearer-header auth:** either (a) remove the dead CSRF code to avoid false confidence, or (b) still wire it in as defense-in-depth (low cost, harmless, future-proof).
- **Verification:** After wiring, a state-changing request without the matching CSRF header is rejected (403); a correctly-tokened request succeeds. If you removed it, confirm no code references `csrfMiddleware` and document that CSRF is mitigated via bearer-header + CORS allow-list.
- **Effort:** S (wire-in) / S (removal).

---

## [H7] All containers run as root — 🟠 HIGH

- **Location:** `backend/Dockerfile`, `frontend/Dockerfile`, `mega-sidecar/Dockerfile` — none declare a `USER`. `docker-compose.yml` mounts `mega_config:/root/.megaCmd` (confirming root). The backend shells out to `pg_dump`/`psql`/`tar`/`gunzip`/`npx prisma`; the sidecar runs `mega-*` and `pkill`.
- **Risk:** A single container escape or the sidecar RCE (C5) yields **root over the whole compose stack** and all mounted volumes (DB data, uploads, backups, `.env`). This is what elevates C5/C6 to "critical".
- **Fix:**
  1. In **each** Dockerfile, create a non-root user and switch to it:
     ```dockerfile
     RUN addgroup -S app && adduser -S app -G app
     USER app
     ```
     Ensure volume mount ownership/permissions allow the non-root user to read/write its data dirs (chown at build or via an entrypoint, or set `user:` in compose).
  2. In `docker-compose.yml`, set `user:` and add Docker-level hardening:
     ```yaml
     security_opt: [no-new-privileges:true]
     cap_drop: [ALL]
     read_only: true   # where feasible; mount tmpfs for /tmp, /run, writable dirs
     ```
  3. Move the MEGA config volume off `/root/.megaCmd` to the non-root user's home (e.g. `/home/app/.megaCmd`) and update compose accordingly.
  4. Keep the DB port off `external-network` (also L2).
- **Verification:** `docker exec <svc> id` shows the non-root uid; a PoC trying to write to `/etc` or read `/app/.env` fails; the app still boots and functions normally.
- **Effort:** M–L (per-image ownership/permissions tuning can be fiddly).

---

## [H8] SMTP credentials stored plaintext at rest — 🟠 HIGH

- **Location:** `backend/prisma/schema.prisma:391` (`emailSmtpPassword String?`); read in `backend/src/services/emailService.ts:78`, passed to nodemailer at `:126-133`. Masked (`'********'`) on API read (`settings.ts:156,467`) but stored unencrypted in Postgres and shipped in every backup dump (the committed `database_backup.sql` includes the `settings` row).
- **Risk:** Anyone with DB or backup access recovers live SMTP credentials, usable for spam/phishing impersonation or account takeover of mail-based flows.
- **Fix:**
  1. **Encrypt at rest** with application-level envelope encryption (a KMS or a master key in env/secret manager). Decrypt only in `emailService` at send time.
  2. Add a migration to re-encrypt existing values (and rotate any SMTP password that was in the leaked dump — Phase 0).
  3. Ensure backups that include `settings` are themselves protected/encrypted (and that secret bundles never ship in plaintext archives — see C4).
- **Verification:** DB column holds ciphertext (not the plaintext password); email sending still works after decrypt-in-memory; a raw `SELECT` does not reveal the password.
- **Effort:** M.

---

## [H9] MEGA account password exposed via process arguments — 🟠 HIGH

- **Location:** `mega-sidecar/server.js:137` — `spawnCommand('mega-login', [email, password], job)`. The password is passed as a CLI arg to `mega-login`.
- **Risk:** Process args are visible to any process on the host/container via `/proc/<pid>/cmdline` or `ps`, and may be captured in process-accounting/audit logs.
- **Fix:**
  1. Use a credential mechanism that reads from **stdin / a file / an env var** rather than argv. `mega-cmd` supports session-based login; prefer persisting a session once and reconnecting, so the password is rarely handled.
  2. If interactive stdin is required, drive `mega-login` via a pipe writing the credentials (never as args).
  3. Tighten container isolation so `/proc` of other processes isn't trivially readable (de-rooting — H7 — and `hidepid=2`/namespace isolation help).
- **Verification:** `ps -ef | grep mega-login` shows no password; login still succeeds.
- **Effort:** S–M.

---

## Phase 2 completion checklist

- [ ] **H1** `authRateLimit` applied to `/login` (+ credential endpoints); brute-force returns 429.
- [ ] **H2** Ownership/role checks added to every `/:id` handler; negative tests per resource pass.
- [ ] **H3** `zod` validation on settings/users mutations; financial-counter fields not client-settable.
- [ ] **H4** SVG disallowed or sanitized; uploads served as attachments behind auth; `Access-Control-Allow-Origin: *` removed from `/uploads`.
- [ ] **H5** JWT moved to httpOnly cookie; `localStorage` no longer holds the token.
- [ ] **H6** CSRF wired in (if cookie-auth) **or** dead CSRF code removed (if bearer-auth) — decision recorded.
- [ ] **H7** All containers run as non-root with dropped caps and `no-new-privileges`.
- [ ] **H8** SMTP password encrypted at rest; migration re-encrypts existing values.
- [ ] **H9** MEGA password no longer passed as argv (stdin/session instead).

> Next: Phase 3 (`04-medium-fixes.md`) — price/quantity integrity, backup-restore hardening, token revocation on password change, bcrypt cost, CSP tightening, and more.
