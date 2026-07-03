# Security Remediation Plan — Overview

**Audit date:** 2026-07-02
**Scope:** Full codebase audit of AssoPOS (`tev2`) — backend (Express + Prisma + PostgreSQL), frontend (React + Vite), Nginx, Docker Compose, `mega-sidecar` cloud-backup service, and git history.
**Repo / branch audited:** `github.com/plasticpippo/tev2`, branch `master`, commit `2617f24`.
**Plan status:** Ready for implementation (documentation only — no code changes have been made by this plan).

---

## Executive summary

A full security audit identified **6 Critical, 9 High, ~9 Medium, and 7 Low/Info** issues spanning secrets management, cloud-backup integrity, the sidecar service, authentication, authorization, input validation, container hardening, and client-side defenses.

The most severe problems are operational, not purely code:

1. **Real production secrets (JWT signing key + DB password) are committed to git and pushed to the public GitHub remote** — anyone with read access can forge admin JWTs and take over the installation.
2. **A full database dump (bcrypt password hashes + PII) is committed to git.**
3. **The cloud-backup sidecar has a command-injection vulnerability and is unauthenticated by default**, and **all containers run as root** — together this yields unauthenticated remote code execution.

These require an **incident-response Phase 0** (rotate secrets, purge history, revoke tokens) *before* the code fixes are meaningful, because every fix that changes code still leaves the compromised secrets valid until they are rotated.

The application has several **strong existing controls** to build on (bcrypt hashing, JWT secret validation at boot, token blacklist, atomic payment transaction with optimistic locking, parameterized Prisma queries, DTO password stripping, allow-listed CORS). This plan hardens the gaps around them.

---

## Severity rollup

| Severity | Count | Findings |
|---|---|---|
| 🔴 Critical | 6 | C1 secrets in git, C2 DB dump in git, C3 default creds, C4 `.env` bundled into backups, C5 sidecar `/find` RCE, C6 sidecar no-auth-by-default |
| 🟠 High | 9 | H1 no login rate limit, H2 broad IDOR, H3 mass assignment, H4 SVG stored XSS + open `/uploads`, H5 JWT in `localStorage`, H6 CSRF defined but unwired, H7 containers run as root, H8 SMTP creds plaintext at rest, H9 MEGA password in argv |
| 🟡 Medium | 9 | M1 price tampering, M2 negative quantity, M3 backup restore zip-slip/DoS, M4 password change doesn't revoke tokens, M5 bcrypt cost 10, M6 CSP `unsafe-eval`/`unsafe-inline`, M7 brittle backup CLI args, M8 `cookies.txt` committed, M9 `/api/version` fingerprint |
| 🟢 Low / Info | 7 | L1 PDF path helpers, L2 compose fallback creds, L3 logger redaction gaps, L4 PII at rest unencrypted, L5 no CI/CD, L6 unescaped invoice template field, L7 header policy inconsistency |

---

## Phase roadmap & sequencing

Phasing is **dependency-driven**, not just severity-driven. Rationale: rotated secrets invalidate old backups/tokens, so Phase 0 must precede code fixes; the sidecar RCE (C5/C6) is what elevates "sidecar reachable" to "full root compromise", so it is grouped with container de-rooting (H7).

| Phase | Doc | Theme | Contains | Blocks |
|---|---|---|---|---|
| **Phase 0** | `01-incident-response.md` | Incident response — treat as a live compromise | C1, C2 (rotate + purge history), token revocation | Nothing can be considered "fixed" until Phase 0 lands |
| **Phase 1** | `02-critical-fixes.md` | Eliminate remaining critical exploit paths | C3 default creds, C4 `.env` in backups, C5 sidecar RCE, C6 sidecar auth | Should land immediately after Phase 0 |
| **Phase 2** | `03-high-fixes.md` | Close authorization, auth-hardening, XSS, container | H1–H9 | After Phase 1 (so hardened sidecar/containers are in place) |
| **Phase 3** | `04-medium-fixes.md` | Integrity, hardening, correctness | M1–M9 | Can overlap with Phase 2 |
| **Phase 4** | `05-low-and-hardening.md` | Defense-in-depth + tooling | L1–L7 | After Phase 2/3 |
| **Verification** | `06-verification-and-rollout.md` | Per-phase testing, rollout order, rollback, acceptance | — | Cross-cutting |

### Recommended implementation order
1. **Phase 0 today** — rotate secrets, revoke tokens, purge git history, force password resets.
2. **Phase 1 within days** — sidecar fix + fail-closed auth, stop bundling `.env`, fix default-cred seeding.
3. **Phase 2** — the bulk of backend/frontend code hardening + container de-rooting.
4. **Phase 3 + 4** — integrity and defense-in-depth, ideally with CI gates added in Phase 4 to prevent regressions.

---

## Cross-cutting notes

- **Already-completed controls** (do not re-implement; verified present in current code):
  - bcrypt password hashing (migrated off the old `password_HACK` column — see `backend/prisma/migrations`).
  - JWT via `jose`, HS256, with a **startup secret validator** (`backend/src/utils/jwtSecretValidation.ts`) that rejects empty/short/default secrets; `none` algorithm is not accepted.
  - Token blacklist on logout (`backend/src/services/tokenBlacklistService.ts`).
  - `process-payment` uses JWT-derived identity (ignores client `userId`/`userName`), validates the till against the DB, runs in an **atomic `prisma.$transaction`** with idempotency keys and **optimistic stock locking** (`updateMany` with `quantity: { gte }`).
  - Prisma raw SQL uses **parameterized tagged templates** — no string-interpolated SQL injection found in backend `src`.
  - User responses go through `toUserDTO` (strips the password hash).
  - CORS is an explicit **allow-list** (not `*`) with validated origins.
  - Production-aware error handler (no stack traces in production).
  - No `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`document.write` in frontend app code; no secrets shipped to the client; no source maps.
- **Relationship to prior docs:** `security/security_report.md` is partly **stale** (it still flags plaintext `password_HACK` storage and a default JWT secret — both since fixed). `security/plans/lan-critical.md` covers the bcrypt + token-revocation work that was already done. This plan supersedes both for current-state remediation; do not rely on `security_report.md` for current status.

---

## Per-finding entry format (used in Phase docs)

```
### [ID] Title — SEVERITY
- Location: file_path:line   (clickable)
- Current behavior: short code/config excerpt
- Risk: concrete exploitability
- Fix: concrete steps + representative snippet
- Verification: how to confirm
- Effort: S / M / L
```

Effort guide: **S** ≈ <1 h, **M** ≈ a few hours, **L** ≈ ≥ a day (or cross-cutting).

---

## Findings index

| ID | Sev | Title | Phase | Doc |
|---|---|---|---|---|
| C1 | 🔴 | Production secrets committed to git | 0 | `01-incident-response.md` |
| C2 | 🔴 | DB dump (bcrypt hashes) committed to git | 0 | `01-incident-response.md` |
| C3 | 🔴 | Default/weak admin creds, no forced reset | 1 | `02-critical-fixes.md` |
| C4 | 🔴 | `.env` bundled into downloadable backups | 1 | `02-critical-fixes.md` |
| C5 | 🔴 | Command injection in sidecar `/find` | 1 | `02-critical-fixes.md` |
| C6 | 🔴 | Sidecar unauthenticated by default | 1 | `02-critical-fixes.md` |
| H1 | 🟠 | No rate limiting on login | 2 | `03-high-fixes.md` |
| H2 | 🟠 | Broad IDOR / no ownership checks | 2 | `03-high-fixes.md` |
| H3 | 🟠 | Mass assignment (settings/users) | 2 | `03-high-fixes.md` |
| H4 | 🟠 | SVG stored XSS + open `/uploads` | 2 | `03-high-fixes.md` |
| H5 | 🟠 | JWT stored in `localStorage` | 2 | `03-high-fixes.md` |
| H6 | 🟠 | CSRF middleware defined but never wired | 2 | `03-high-fixes.md` |
| H7 | 🟠 | All containers run as root | 2 | `03-high-fixes.md` |
| H8 | 🟠 | SMTP credentials plaintext at rest | 2 | `03-high-fixes.md` |
| H9 | 🟠 | MEGA password passed in argv | 2 | `03-high-fixes.md` |
| M1 | 🟡 | Price tampering (client-supplied price) | 3 | `04-medium-fixes.md` |
| M2 | 🟡 | Negative/unvalidated item quantity | 3 | `04-medium-fixes.md` |
| M3 | 🟡 | Backup restore zip-slip / DoS | 3 | `04-medium-fixes.md` |
| M4 | 🟡 | Password change doesn't revoke tokens | 3 | `04-medium-fixes.md` |
| M5 | 🟡 | bcrypt cost factor = 10 | 3 | `04-medium-fixes.md` |
| M6 | 🟡 | CSP allows `unsafe-eval` + `unsafe-inline` | 3 | `04-medium-fixes.md` |
| M7 | 🟡 | Brittle backup CLI arg interpolation | 3 | `04-medium-fixes.md` |
| M8 | 🟡 | `cookies.txt` and stray artifacts committed | 3 | `04-medium-fixes.md` |
| M9 | 🟡 | `/api/version` exposes Node version + env | 3 | `04-medium-fixes.md` |
| L1 | 🟢 | PDF path helpers lack traversal guard | 4 | `05-low-and-hardening.md` |
| L2 | 🟢 | Compose fallback default credentials | 4 | `05-low-and-hardening.md` |
| L3 | 🟢 | Logger redaction is exact-key only | 4 | `05-low-and-hardening.md` |
| L4 | 🟢 | PII/financial data unencrypted at rest | 4 | `05-low-and-hardening.md` |
| L5 | 🟢 | No CI/CD (no SAST/secret-scan/dep-check) | 4 | `05-low-and-hardening.md` |
| L6 | 🟢 | Unescaped `{{{ }}}` in invoice template | 4 | `05-low-and-hardening.md` |
| L7 | 🟢 | Header policy inconsistency | 4 | `05-low-and-hardening.md` |

See `06-verification-and-rollout.md` for the cross-phase test plan, rollout order, rollback notes, and the final acceptance checklist.
