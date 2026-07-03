# Phase 0 — Incident Response (do first)

**Priority:** 🔴 CRITICAL — treat as an active compromise.
**Timing:** Begin **today**, before any code fixes. Until secrets are rotated, the code fixes in Phases 1–4 do not restore a trustworthy state.
**Who:** Requires an operator with deployment access, git admin rights, and the ability to coordinate a force-push + redeploy.

This phase covers the two findings that are **operational/git-level** rather than pure code: **C1** (secrets in git) and **C2** (DB dump in git). Because the secret material is published on a public remote, the correct posture is: **rotate, revoke, then purge history.**

---

## [C1] Production secrets committed to git & pushed to public remote — 🔴 CRITICAL

- **Location:** `.env` (tracked in current `HEAD` and on `origin/master`); committed **16 times** on master (`git log --oneline master -- .env`). Additional historical secrets scattered across older commits.
- **Current behavior:**
  ```
  POSTGRES_PASSWORD=ZNlSFuIQOozkFrfM5gb48BHYYoUIM
  JWT_SECRET=e6b4efd1517a444171d291dec7cadcdf3c9a6ea5fd3ff46e407d73295919485f...
  ```
  `.gitignore` lists `.env`, but that only stops *future* additions — the file was added before the ignore rule and remains tracked. Historical commits also contain other real hex secrets plus placeholders (`your-super-mega-sercret-jwt-code-change-this-paramenter!!!-…`, `dev_jwt_secret_key_change_in_prod`).
- **Risk:** Anyone with read access to the repo can forge valid JWTs for **any user/role** (the secret signs `{id, username, role}` HS256 tokens) → full admin takeover, including bypass of all authorization checks. The DB password is also exposed for direct DB access if the port is reachable.
- **Fix:**
  1. **Rotate first** (before publishing anything to git):
     - Generate a new **JWT secret** (≥ 64 random bytes, hex/base64). Update it on the running deployment (`.env`/secret manager), then restart the backend.
     - Generate a new **Postgres password**; change the `totalevo_user` password in the DB and update `DATABASE_URL`/`POSTGRES_PASSWORD` on all services; redeploy.
     - Rotate the **MEGA account password** (H9) and any **SMTP credentials** (H8) found in the committed `settings` data.
     - Rotate any other credentials present in your `.env` (third-party API keys, etc.).
  2. **Revoke all outstanding sessions:** after the JWT secret changes, all existing tokens are automatically invalid. Confirm the `tokenBlacklistService` and the `users.tokensRevokedAt` mechanism still behave correctly with the new secret (the migration `…_add_tokens_revoked_at_to_users` and `revokeAllUserTokens` exist).
  3. **Purge history** (after rotation, so a leaked old secret is already useless):
     ```bash
     # recommended: git filter-repo (install if needed)
     git filter-repo --invert-paths --path .env
     git filter-repo --invert-paths --path backups/database_backup.sql
     git filter-repo --invert-paths --path cookies.txt
     # also scrub any other identified paths (search history for known secret fragments)
     git push --force-with-lease origin master
     ```
     Have all collaborators/clones re-clone or `git reset --hard origin/master` afterwards.
  4. **Stop tracking** the files going forward: confirm `.env`, `backups/`, `*.sql`, `cookies.txt`, `console-errors.log` are in `.gitignore` and run `git rm --cached` on any that remain tracked.
  5. **Enable preventive controls:** turn on GitHub **Secret Scanning** + **Push Protection** on the repo; add a pre-commit hook (e.g. `gitleaks`) and CI secret-scan (see L5/Phase 4).
- **Verification:**
  - `git ls-files | grep -E '\.env$|database_backup\.sql|cookies\.txt'` returns nothing.
  - `git log --all -p | grep -F '<old-jwt-secret-prefix>'` returns nothing.
  - Login with a freshly-issued token works; any token minted under the old secret is rejected (401) — `curl` test against a protected endpoint.
  - GitHub "Security" tab shows no active secret alerts for the rotated values.
- **Effort:** M (mostly coordination; rotation + force-push + collaborator comms).

---

## [C2] Full database dump (bcrypt password hashes + PII) committed to git — 🔴 CRITICAL

- **Location:** `backups/database_backup.sql` (tracked in current `HEAD`). Notably the `users` table dump around line 1932, plus `settings` (SMTP creds), `customer` (PII), and financial/transactional data.
- **Current behavior:**
  ```
  COPY public.users (id, name, username, password, role, "tokensRevokedAt") FROM stdin;
  66	Admin User	admin	$2b$10$DnuCsuapHLEMNfID1Sc4Au.V2pgLqAMBu6U0Pec8UJ/401biaSS5K	Admin	\N
  67	Bar	bar	$2b$10$dRTOpXb5YRr0w0mWBprT5OBPKksj3Rg4PTG29UaQ3IdBOlh.QKTfu	Cashier	\N
  ```
- **Risk:** Offline cracking of the bcrypt hashes (cost-10 — see M5 makes this faster), full disclosure of business/financial data, customer PII, and any SMTP/MEGA credentials present in the `settings` rows.
- **Fix:**
  1. **Assume all user passwords are compromised.** Force a password reset for **every** user (admin, cashier, manager, and any real customer accounts). The new passwords must not reuse the seeded defaults (see C3).
  2. **Purge history** as in C1 step 3 (`git filter-repo --invert-paths --path backups/database_backup.sql`).
  3. **Remove from tracking:** `git rm --cached backups/database_backup.sql`; confirm `backups/` is gitignored.
  4. **Do not commit database dumps to git ever.** If a reference dataset is needed for dev, generate a synthetic/scrubbed seed via `prisma/seed.ts` (and keep real data out of the repo).
- **Verification:**
  - `git ls-files backups/` returns nothing.
  - `git log --all -p | grep -F '$2b$10$'` returns nothing.
  - All user passwords changed; old credentials no longer log in.
- **Effort:** S (history purge is a command; the password resets are the real cost).

---

## Cross-cutting Phase 0 checklist

- [ ] New JWT secret generated (≥ 64 random bytes) and deployed; backend restarted.
- [ ] Postgres password rotated; `DATABASE_URL`/`POSTGRES_PASSWORD` updated on all services; redeploy succeeded.
- [ ] MEGA account password rotated (H9).
- [ ] SMTP credentials rotated (H8).
- [ ] All outstanding JWT sessions invalidated (automatic via secret rotation) — verified a stale token is rejected.
- [ ] All user passwords reset (admin/cashier/manager + customers); seeded defaults (C3) are not in use on any real deployment.
- [ ] `.env`, `backups/database_backup.sql`, `cookies.txt` purged from git history via `git filter-repo`; force-pushed.
- [ ] `git ls-files` confirms none of the secret-bearing files are tracked.
- [ ] GitHub Secret Scanning + Push Protection enabled; pre-commit `gitleaks` hook added (hooks up CI in L5).
- [ ] All collaborators re-cloned from the rewritten history.
- [ ] (Optional but recommended) Incident note recorded: what was exposed, when rotated, what was notified to affected users (PII/GDPR consideration).

> **After Phase 0 is complete**, proceed to Phase 1 (`02-critical-fixes.md`) to close the remaining critical *code/infra* exploit paths (sidecar RCE, default-cred seeding, `.env` in backups).
