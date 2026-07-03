# Phase 1 — Critical Code & Infrastructure Fixes

**Priority:** 🔴 CRITICAL — implement immediately after Phase 0 (rotation/purge) lands.
**Prerequisite:** Phase 0 complete (secrets rotated, history purged). Without Phase 0, these fixes still run on top of a compromised secret.

This phase closes the four remaining critical exploit paths that are **code/infra-level** (Phase 0 handled the two that are purely operational/git-level):

- **C3** default/weak seeded credentials
- **C4** `.env` (with secrets) bundled into downloadable backups
- **C5** command injection in `mega-sidecar` `/find`
- **C6** sidecar unauthenticated by default

> **Note on H7:** Container de-rooting (all containers run as root) is scheduled in Phase 2 (`03-high-fixes.md`) because it is a broad hardening change. However, it directly amplifies C5/C6 — an RCE that lands as root is what makes those issues critical. If you can de-root the sidecar container alongside C5/C6, do so; the Phase 2 entry covers the implementation.

---

## [C3] Default/weak admin credentials seeded into every install — 🔴 CRITICAL

- **Location:** `backend/prisma/seed.ts:36-38`; surfaced to operators at `install.sh:2298` (`Password: admin123`). No forced password change on first login.
  ```ts
  const specs = [
    { name: 'Admin User', username: 'admin', password: 'admin123', role: 'Admin' },
    { name: 'Cashier User', username: 'cashier', password: 'cashier123', role: 'Cashier' },
    { name: 'Manager User', username: 'manager', password: 'manager123', role: 'Admin' },
  ];
  ```
- **Risk:** Trivial admin login on any deployment that didn't manually change credentials. Combined with the leaked JWT secret (C1, rotated in Phase 0), an attacker historically didn't even need the password.
- **Fix:**
  1. **Stop seeding fixed passwords.** In `seed.ts`, generate a random per-install password for the admin (e.g. `crypto.randomBytes(12).toString('base64url')`), print it **once** to the installer/stdout, and write it to a root-only file (mode `0600`) the operator can read. Non-admin demo accounts can be omitted or disabled in production seeding.
  2. **Add a `mustChangePassword` flag** (or rely on the existing `tokensRevokedAt`/password-change flow). Mark seeded users so that on first login they are forced to set a new password before any other action. Enforce this in the auth middleware and the login handler.
  3. **Update `install.sh`** to print the generated password (not a hardcoded `admin123`) and to instruct the operator to change it immediately.
- **Verification:**
  - Fresh seed produces a unique admin password each run; `admin123` no longer works on a fresh install.
  - First login with a `mustChangePassword` user redirects to a password-change flow; all other API calls return 403 until changed.
- **Effort:** M (seed + login/middleware change + first-login flow).

---

## [C4] `.env` (with secrets) bundled into downloadable backups — 🔴 CRITICAL

- **Location:** `backend/src/handlers/backup.ts:429` and `:615` (local full backup + cloud backup both stage `/app/.env`).
  ```js
  try { await fs.copyFile('/app/.env', path.join(stagingDir, 'config', '.env')); } catch { /* no .env */ }
  try { await fs.copyFile('/app/VERSION', path.join(stagingDir, 'config', 'VERSION')); } catch { /* no VERSION */ }
  ```
  `POST /api/backup/local/full` streams the staged tarball straight to the HTTP response; `POST /api/backup/cloud` uploads it to MEGA.
- **Risk:** An admin (or anyone who coerces an admin, or reaches the sidecar via C5/C6) exfiltrates the JWT secret + DB credentials via a single backup download. This defeats rotation: the next backup immediately re-leaks the new secrets.
- **Fix:**
  1. **Remove the `.env` copy** from both backup paths (`:429` and `:615`). Keep the `VERSION` copy if desired (non-sensitive).
  2. **Make restore work without shipping plaintext secrets:** restore should expect secrets to be provided by the operator at restore time (re-mount the secret manager / re-supply `.env`), never read back from the archive. If config *must* be backed up, store only non-secret config and document that secrets are out of band.
  3. **Add a regression guard:** a unit/integration test asserting the staged backup directory never contains a file named `.env` or any path matching common secret patterns.
- **Verification:**
  - Trigger a full backup; `tar -tzf <archive> | grep -E 'config/\.env$'` returns nothing.
  - Restore succeeds using out-of-band secrets without any `.env` in the archive.
- **Effort:** S.

---

## [C5] Command injection in `mega-sidecar` `/find` — 🔴 CRITICAL

- **Location:** `mega-sidecar/server.js:227-237`.
  ```js
  app.get('/find', async (req, res) => {
    const path = req.query.path || '/';
    const pattern = req.query.pattern || '*';
    const { stdout } = await execAsync(
      `mega-find ${shellEscape(path)} --pattern="${pattern.replace(/"/g, '\\"')}" --time-format="%s"`
    );
  ```
  `pattern` is interpolated **raw** into a shell string — only `"` is escaped. Backtick/`$()` command substitution survives. (`path` is `shellEscape`d and is safe; the bug is `pattern`.)
- **Risk:** An attacker who can reach the sidecar executes arbitrary commands as the sidecar process user. Combined with C6 (no auth by default) and H7 (root), this is unauthenticated **remote code execution as root**.
- **Fix:**
  1. **Never interpolate into a shell string.** Use `spawn` with an **arg array** (the file already does this safely for `/upload`, `/download`, `/login` via `spawnCommand`):
     ```js
     const { stdout } = await runJob('mega-find', [path, `--pattern=${pattern}`, '--time-format=%s']);
     ```
     where `runJob` wraps `spawn` (no `shell: true`) and collects stdout — mirror the existing `spawnCommand(command, args, job)` helper at `:36`.
  2. **Validate `pattern`** against an allow-list (e.g. `^[\w.*?\[\]\- ]+$`, reasonable length) and reject otherwise, so even a future caller can't smuggle metacharacters.
  3. **Audit the other shell-interpolated calls** for the same class of bug:
     - `:189` `mega-ls -l ${shellEscape(listPath)}` — `shellEscape` single-quote wraps; low risk but prefer arg-array for consistency.
     - `:211` `mega-mkdir ${shellEscape(path)}`, `:222` `mega-rm ${shellEscape(path)}` — same; prefer arg-array.
     - `:107` `mega-whoami`, `:143` `mega-logout`, `:150` `pkill -f mega-cmd-server` — static strings, no injection.
     Refactor all `execAsync(\`mega-... ${...}\`)` forms to arg-array `spawn`.
  4. **Stop leaking internals:** `/list` (`:201`) and `/find` (`:235`) return raw `err.message` to the client — replace with a generic error and log details server-side.
- **Verification:**
  - `curl 'http://sidecar/find?pattern=$(id)'` (with auth enabled per C6) executes no command; it is treated as a literal pattern or rejected.
  - Add a regression test that feeds shell-metacharacter payloads for `path` and `pattern` and asserts the spawned argv contains them verbatim (no shell interpretation). `grep -n "execAsync(\`" mega-sidecar/server.js` returns nothing for user-influenced calls.
- **Effort:** S (M if you also refactor the sibling endpoints for consistency).

---

## [C6] Cloud sidecar unauthenticated by default — 🔴 CRITICAL

- **Location:** `mega-sidecar/server.js:83-99`; default key empty in `docker-compose.yml` (`SIDECAR_API_KEY=${MEGA_SIDECAR_API_KEY:-}`).
  ```js
  function apiKeyMiddleware(req, res, next) {
    const configuredKey = process.env.SIDECAR_API_KEY;
    if (!configuredKey) {
      return next();            // no key configured => fully unauthenticated
    }
    ...
  }
  ```
- **Risk:** With the default (empty) key, every endpoint (`/login`, `/logout`, `/upload`, `/download`, `/list`, `/rm`, `/mkdir`, `/find`, `/recover`) is open. `/download` reads arbitrary `localPath`/`remotePath`; `/rm` deletes; `/recover` runs `pkill`. Reachable from the `external-network` the sidecar is attached to.
- **Fix:**
  1. **Fail closed at boot.** If `SIDECAR_API_KEY` is unset/empty, refuse to start (or deny every request with 503 and log loudly):
     ```js
     if (!process.env.SIDECAR_API_KEY) {
       console.error('FATAL: SIDECAR_API_KEY not set; refusing to start (fail-closed).');
       process.exit(1);
     }
     ```
     Use a constant-time comparison in the middleware (`crypto.timingSafeEqual`) to avoid key timing leaks.
  2. **Require a strong key by default** in `docker-compose.yml` — remove the empty `:-` fallback, or generate one on first run and persist it. Document that the backend must pass the matching key.
  3. **Bind only to the internal network** (the sidecar does not need to be reachable externally). Ensure it is on `internal-network` only, not `external-network`.
  4. **Allow-list `localPath`/`remotePath`** in `/upload`/`/download` to permitted roots (e.g. only under `/app/storage`), preventing arbitrary file read/write even when authenticated.
- **Verification:**
  - Starting the sidecar without `SIDECAR_API_KEY` exits non-zero.
  - With a key set, unauthenticated requests to every endpoint return 401; authenticated requests succeed.
  - `/download` of a path outside the allow-list is rejected (e.g. `/app/.env`).
- **Effort:** S (M including the path allow-listing).

---

## Phase 1 completion checklist

- [ ] **C3** Seeded credentials are random per-install; `admin123`/`cashier123`/`manager123` removed; first-login forced password change works.
- [ ] **C4** `.env` copy removed from both backup paths (`backup.ts:429`, `:615`); archive contains no `.env`; restore works with out-of-band secrets; regression test added.
- [ ] **C5** `/find` (and sibling `mega-*` calls) use arg-array `spawn`, no shell interpolation; shell-metacharacter payload regression test passes; `/find`/`/list` no longer echo raw `err.message`.
- [ ] **C6** Sidecar fails closed when `SIDECAR_API_KEY` unset; constant-time key compare; bind to internal network only; `localPath`/`remotePath` allow-listed.
- [ ] (If feasible here) **H7 (partial)** Sidecar container runs as a non-root user.

> Next: Phase 2 (`03-high-fixes.md`) — authorization, auth hardening, XSS, CSRF wiring, container de-rooting, SMTP encryption, MEGA argv.
