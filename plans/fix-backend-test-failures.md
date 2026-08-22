# Fix plan: backend test failures & hangs (supersedes the fix list in pre-existing-backend-test-failures.md)

**Date:** 2026-08-22
**Scope:** all backend Jest failures, hangs, and latent rendering bugs found by re-verifying
`plans/pre-existing-backend-test-failures.md` against the current tree plus a further sweep.

**Goal:** `cd backend && npx jest` runs green and terminates without `--forceExit`;
DB integration tests are opt-in via `npm run test:integration`.

## Corrections to the previous report

1. `backend/src/services/emailTemplateService.ts` **still exists** as live code
   (renderEmailHtml/renderEmailText used by email receipts). Only `costConversion.ts`
   was deleted. Deleting the two stub *test* files remains the right fix; the module
   itself is not dead code (it currently has no test coverage).
2. `pdfService.test.ts` already calls `closeBrowser()` in `afterAll` (lines 15-17).
   The remaining puppeteer exit-hang is `receiptTemplateService.test.ts`, which renders
   real PDFs (lines 388/428/464) and has no `afterAll` at all.

## New issues found by the further investigation

| # | Issue | Where | Severity |
|---|---|---|---|
| N1 | `receipt-base.html.hbs` calls shared partials bare (`{{> header}}` / `{{> footer}}`), same bug family as `receipt-standard` — crashes the `t` helper if ever rendered | `templates/receipts/receipt-base.html.hbs:47,53` | latent (template unused by services today) |
| N2 | Receipts and invoices partials are registered under the SAME names (`line-items`, `tax-breakdown`, `totals`) on one global Handlebars registry. `loadPartial` skips re-registration once "loaded", so whichever family loaded last silently wins for later renders of the other family → NaN currency / wrong labels. Also affects production (receipts + invoices in one server process) | `src/services/templateEngine.ts:13-24,190-218,220-254` | real correctness bug |
| N3 | Winston File transports (logs/*.log) created at module scope whenever `NODE_ENV !== 'production'` — every jest worker opens real log streams | `src/utils/logger.ts` (logger creation) | low (open-handle noise, stray writes) |
| N4 | `const t = req.t.bind(req)` sits outside `try` in 22 of 23 handler files; without the i18n middleware every request in those routes hangs (Express 4 doesn't catch async throws). An unused `asyncHandler` exists at `src/middleware/errorHandler.ts:602`; the safe fallback pattern already exists in `middleware/rateLimiter.ts` | all of `src/handlers/*` except `orderSessions.ts` | latent outside costManagement (per decision: only costManagement hardened this pass; rest is follow-up) |

## Fixes (in implementation order)

1. **Dead stubs** — delete `src/__tests__/emailTemplateService.test.ts` and
   `src/__tests__/costConversion.test.ts`.
2. **Locale fixtures** — `templateEngine.test.ts` draft-watermark (~291) and
   voided-stamp (~330) fixtures: `locale: 'en'` → `locale: 'it'` so the
   BOZZA/ANNULLATA assertions match.
3. **varianceService mock** — add `stockConsumptionLedger.findMany` to `mockPrisma`
   with `{ stockItemId, quantity }` rows matching the theoretical-usage expectations.
4. **Templates + `t` guard** — pass the label-key params to `{{> header}}` /
   `{{> footer}}` in `receipt-standard.html.hbs` and `receipt-base.html.hbs`
   (mirroring `receipt-main.html.hbs:365-387`); guard the `t` helper in
   `templateEngine.ts` (`if (typeof key !== 'string' || !key) return '';`).
5. **Partial collision** — invoice partials are registered under prefixed names
   (`invoice-line-items`, `invoice-tax-breakdown`, `invoice-totals`; refs updated in
   `invoice-main.html.hbs`), because Handlebars resolves partial names from one global
   registry at *render* time — re-registering per load alone cannot protect a cached
   template rendered after the other family loads (loaders also re-register their
   family on every call, and `clearTemplateCache` resets cache state); regression
   test renders a cached receipt template after an invoice load (verified to fail
   with `NaN €` on the pre-fix code).
6. **backup.ts reaper** — capture the module-level `setInterval`, `unref()` it,
   export `stopBackupJobReaper()`, call it from `gracefulShutdown` in `src/index.ts`.
7. **puppeteer close** — `receiptTemplateService.test.ts` gets
   `afterAll(() => closeBrowser())`.
8. **costManagement `req.t`** — test `createApp()` mounts a `req.t` stub middleware;
   handler uses `getT(req)` (`req.t?.bind(req) ?? key => key`) at all 18 bind sites.
9. **payment-receipt DB strategy (decided: skip unless opted in)** — suite is
   `describe.skip` unless `BACKEND_DB_INTEGRATION=1`; when enabled, `beforeAll`
   probes with `Promise.race([$queryRaw SELECT 1, 8s timeout])` and fails fast
   with a clear message; new backend script `test:integration`; header documents
   the DB requirement (compose override exposes localhost:5432; the suite mutates
   `settings` id=1 — never point it at a database you care about).
10. **Logger under test** — skip File transports when `NODE_ENV === 'test'`.

## Follow-ups deliberately out of scope

- Repo-wide `req.t` hardening / `asyncHandler` adoption for the other 21 handler
  files (N4) — mechanical but wide; do as its own change.
- Idle auto-close for the pdfService browser singleton (server-side improvement).
- CI workflow with a real Postgres service (no CI exists in the repo at all today).
- Test coverage for the still-untested live `emailTemplateService.ts`.

## Verification

**Status: implemented and verified 2026-08-22.**

1. Each previously failing/hanging suite green AND terminating without `--forceExit`:
   templateEngine, varianceService, pdfService, receiptTemplateService, costManagement,
   integration/admin-guards. ✅
2. `npx jest --detectOpenHandles` on receiptTemplateService + admin-guards: clean. ✅
3. `npx jest` (full suite): **16 suites passed + 1 skipped, 282 tests passed + 13
   skipped, exits 0 in ~23s**, no `--forceExit`. ✅
4. `BACKEND_DB_INTEGRATION=1` with DB unreachable: fails in ~7s with the probe error
   (P1001 + setup context), process exits on its own. ✅
5. `npx tsc --noEmit`: clean. ✅
6. Partial-collision regression test passes, and was verified to fail with `NaN €`
   output when the fix is reverted (via `git stash`). ✅

## Addendum 2026-08-22 (later the same day): container rebuild + real DB run

Docker images were rebuilt and the stack brought up healthy (all 6 containers);
smoke tests through nginx pass (`/health`, `/api/health`, frontend 200), and all
source fixes were verified live inside the running container (label keys,
`invoice-` prefixed partials, compiled `t` guard, reaper `unref`).

Running the payment-receipt suite for real (against a disposable
`bar_pos_test` database created inside the compose postgres — the dev
`bar_pos` volume was never touched; apply schema with
`DATABASE_URL=…@localhost:5432/bar_pos_test npx prisma migrate deploy`) exposed
fixture drift that was invisible while the suite hung:

- `process-payment` fixtures predated the hardened endpoint contract: payments
  now require `idempotencyKey` (unique per request), `tillName` matching the
  till row, items with `id`/`productId`/`variantId`/`effectiveTaxRate`
  (fraction, not percent), and JWT users 1/2 must exist (`Transaction.userId`
  FK) — the suite's `beforeAll` now upserts them.
- Direct `prisma.transaction.create` fixtures lacked the now-required
  `tip`/`userName`/`tillName` fields.
- Post-suite exit hang (suite green but jest wouldn't exit): the un-cleared
  8s probe `setTimeout` (now cleared in a `finally`) plus the puppeteer
  singleton launched by the app's receipt-PDF flow (now closed via
  `closeBrowser()` in `afterAll`).

Final state with a live DB: `BACKEND_DB_INTEGRATION=1 DATABASE_URL=…bar_pos_test
npx jest src/__tests__/integration/payment-receipt.test.ts` → **13/13 passed,
process exits 0 in ~16s**. Default full suite and `tsc --noEmit` re-verified
green after these changes.
