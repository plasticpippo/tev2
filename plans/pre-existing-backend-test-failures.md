# Pre-existing backend test failures & hangs — investigation report

> **Addendum 2026-08-22:** further investigation + the fix plan live in
> `plans/fix-backend-test-failures.md` (it corrects two claims here —
> `emailTemplateService.ts` is still live code, and `pdfService.test.ts` already
> calls `closeBrowser()` — and adds 4 newly found issues, including a receipts/
> invoices Handlebars partial-name collision).


**Date:** 2026-08-22
**Scope:** `backend/` Jest suites that fail or hang independently of the Tables UX
Simplification work (all findings verified to exist identically on the unmodified
base via `git stash` before investigation; re-confirmed on the working tree).

**How to reproduce any item below:**

```bash
cd backend
timeout 120 npx jest "src/__tests__/<SUITE>.test.ts" --verbose   # 124 = hang
```

## Summary

| Suite | Result | Root cause | Fix size |
|---|---|---|---|
| `emailTemplateService` | FAIL (0 tests) | Placeholder stub left by dead-code removal | XS — delete file |
| `costConversion` | FAIL (0 tests) | Placeholder stub left by dead-code removal | XS — delete file |
| `templateEngine` | FAIL (2 tests) | Test bug: `locale: 'en'` fixture asserts Italian strings | XS — fix fixture |
| `varianceService` | FAIL (1/14) | Test mock missing `stockConsumptionLedger` model | S — add to mock |
| `pdfService` | FAIL (1/10) | `receipt-standard` template calls partials without label keys → `t` helper crashes on `undefined` | S |
| `receiptTemplateService` | FAIL 1 (11 pass) + **hang on exit** | Same `t`-helper crash via `receipt-standard`; hang = puppeteer singleton never closed | S + S |
| `costManagement` | **HANG** | Handler calls `req.t.bind(req)` outside `try` with no i18n middleware mounted → every request times out; pending sockets keep jest alive | S |
| `integration/admin-guards` | 10 pass, **hang on exit** | Module-level `setInterval` in `handlers/backup.ts` never cleared | S |
| `integration/payment-receipt` | **HANG** (0 tests) | Needs live PostgreSQL at `postgres:5432` (Docker hostname); Prisma retries forever when unreachable | M — env/test-infra |

Everything else in the backend suite passes (spot-verified:
`services/paymentModalReceiptService`, `services/receiptQueueService`,
`services/logoUploadService`, `analyticsService`, `money`,
`costCalculationService`, `costHistoryService`, `services/invoiceTemplateEngine`,
plus the new `tableStatus` / `tabNaming` suites).

---

## XS effort

### 1. `emailTemplateService.test.ts` / `costConversion.test.ts` — dead stubs

Both files contain only a comment, no tests, so Jest fails them with
"Your test suite must contain at least one test":

```ts
// Dead code removed - test for deleted costConversion.ts
// Dead code removed - test for deleted emailTemplateService.ts
```

Left behind by commit `f2169c5` ("refactor: remove dead code across backend and
frontend"). The source modules they tested (`costConversion.ts`,
`emailTemplateService.ts`) are gone.

**Fix:** delete both files.

### 2. `templateEngine.test.ts` — watermark/voided tests assert wrong locale

Two failures:

- `template rendering › should show draft watermark` — expects `BOZZA`
- `template rendering › should show voided stamp` — expects `ANNULLATA`

The template and translations are fine — the `watermark` div *does* render
(the `toContain('watermark')` assertion passes), and the Italian i18n test
passes (`status.draft` → `BOZZA`). The bug is in the test fixtures: they render
with `locale: 'en'` but assert the **Italian** strings, so the helper emits
`DRAFT`/`VOIDED` instead.

- Fixture: `src/__tests__/templateEngine.test.ts:292` (`locale: 'en'`, draft)
  and the voided fixture (~line 333).
- Translations: `locales/{en,it}/receipt.json` → `status.draft` / `status.voided`.

**Fix:** either set `locale: 'it'` in both fixtures, or assert `DRAFT`/`VOIDED`
(and ideally add the counterpart case for the other locale).

---

## S effort

### 3. `varianceService.test.ts` — mock missing `stockConsumptionLedger`

`generateVarianceReport › should generate report with theoretical usage from transactions` fails:

```
Failed to generate variance report: Cannot read properties of undefined (reading 'findMany')
    at generateVarianceReport (src/services/varianceService.ts:393)
```

The service was extended to read the consumption ledger
(`src/services/varianceService.ts:222` — `prisma.stockConsumptionLedger.findMany`),
but the test's `mockPrisma` (`src/__tests__/varianceService.test.ts:10-38`)
still only defines `inventoryCount`, `inventoryCountItem`, `stockAdjustment`,
`transaction`, `stockConsumption`, `stockItem`, `varianceReport`,
`varianceReportItem` — no `stockConsumptionLedger`. (The Prisma model exists;
`prisma/schema.prisma:127` → `model StockConsumptionLedger`.)

**Fix:** add to `mockPrisma`:

```ts
stockConsumptionLedger: {
  findMany: jest.fn().mockResolvedValue([ /* ledger rows */ ]),
},
```

with rows shaped like the service expects (`stockItemId`, `quantity`, plus the
`transaction` relation filter is in `where`, not the select).

### 4. `receipt-standard` template breaks the `t` helper (2 suites)

One template bug causes failures in two suites:

- `pdfService.test.ts` — `PDF generation with templates › should generate PDF from receipt-standard template`
- `receiptTemplateService.test.ts` — `renderReceiptHTML › should use custom template name`

Both fail with:

```
TypeError: Cannot read properties of undefined (reading 'startsWith')
    at templateEngine.ts:159  (if (key.startsWith('receipt.')))
```

**Root cause:** `templates/receipts/receipt-standard.html.hbs` invokes the
shared partials **bare** (lines 165 and 192):

```hbs
{{> header}}
...
{{> footer}}
```

but `templates/shared/partials/header.html.hbs` / `footer.html.hbs` expect the
caller to pass translation label keys (`phoneLabelKey`, `vatLabelKey`,
`paymentMethodLabelKey`, `notesLabelKey`, `legalDisclaimerKey`, `thankYouKey`,
`pageKey`, `ofKey`). `receipt-main.html.hbs` does this correctly (lines
365-380):

```hbs
{{> header receipt.business phoneLabelKey="receipt.phone" vatLabelKey="receipt.vatNumber"}}
{{> footer receipt
  paymentMethodLabelKey="receipt.paymentMethod" notesLabelKey="receipt.notes"
  legalDisclaimerKey="receipt.legalDisclaimer" thankYouKey="receipt.thankYou"
  pageKey="receipt.page" ofKey="receipt.of"}}
```

With no key provided, the `t` Handlebars helper receives `undefined` and crashes
at `src/services/templateEngine.ts:159`.

**Fix (two layers, do both):**
1. Template: pass the same label-key parameters in `receipt-standard.html.hbs`
   as `receipt-main` does.
2. Defensive: guard the helper —
   ```ts
   Handlebars.registerHelper('t', (key: string, options?) => {
     if (typeof key !== 'string' || !key) return '';
     ...
   });
   ```
   so a future missing key renders empty instead of throwing mid-render.

### 5. `handlers/backup.ts` — module-level `setInterval` keeps jest alive

`integration/admin-guards.test.ts`: **all 10 tests pass**, then the process
never exits. `--detectOpenHandles` pinpointed it:

```
Jest has detected the following 1 open handle potentially keeping Jest from exiting:
  ● Timeout
    > 54 | setInterval(() => {        // src/handlers/backup.ts:54
    at Object.<anonymous> (src/handlers/backup.ts:54:1)
    at Object.<anonymous> (src/router.ts:30:1)
    at Object.<anonymous> (src/index.ts:5:1)
    at Object.<anonymous> (src/__tests__/integration/admin-guards.test.ts:2:1)
```

`backup.ts` starts a job-TTL reaper interval at **import time**. Any test that
imports the app (`import { app } from '../../index'`) inherits a live timer that
is never cleared (`gracefulShutdown` calls `stopScheduler`/`stopEmailWorker`,
but nothing stops this reaper — check whether one exists; if not, add it).

**Fix:** export a `stopBackupJobReaper()` (call it in `gracefulShutdown`), and
make the interval non-blocking for the event loop exit:

```ts
const reaper = setInterval(() => { ... });
reaper.unref(); // lets Node/jest exit when nothing else is pending
```

(Preferably both: `unref()` fixes tests; an explicit stop belongs in graceful
shutdown.)

### 6. `pdfService` puppeteer singleton — never closed

`receiptTemplateService.test.ts`: 11/12 tests pass (the 12th is item 4 above),
then the process never exits. Verified by elimination:

- `-t "prepare template data"` (no PDF tests) → **exits 0**
- any run including a PDF test → tests pass, process hangs

`src/services/pdfService.ts` keeps a module-level singleton:

```ts
let browserInstance: Browser | null = null;   // line 21
```

with a `closeBrowser()` export (line 52) that nothing calls in tests. Launched
Chrome keeps handles open forever.

**Fix (either):**
- In PDF-generating test suites: `afterAll(() => closeBrowser())`.
- Better, product-side: expose an idle auto-close (close the browser N seconds
  after the last PDF) so the server doesn't hold a Chrome instance forever either.

### 7. `costManagement.test.ts` — every request hangs on `req.t`

Suite produces **zero completed tests** and hangs (with `--testTimeout=5000`
each test fails at 5 s, and even after the run the process stays alive).

**Root cause:** every route in `src/handlers/costManagement.ts` starts with
(see `/ingredients`, line 26-27):

```ts
costManagementRouter.get('/ingredients', authenticateToken, requireAdmin, async (req, res) => {
  const t = req.t.bind(req);   // ← line 27, OUTSIDE the try block
  try { ... } catch { ... }
```

`req.t` is installed by the i18next express middleware. The test app
(`createApp()` in the test) mounts only `express.json()` and the router — no
i18n middleware — so `req.t` is `undefined`, `(undefined).bind(req)` throws a
TypeError **before** the `try`, the async handler's rejection is unhandled
(Express 4 doesn't catch async errors), and **no response is ever sent**.
Supertest waits → per-test timeout; pending sockets then keep jest from exiting.

Note the catch block also uses `t(...)` at line 61 — same fragility.

**Fix (pick per taste, minimum is the first):**
1. Test-side: mount the i18n middleware in `createApp()` (or inject
   `req.t = (k) => k` via a tiny stub middleware before the router).
2. Handler-side (more robust for prod too): move `const t = req.t?.bind(req)`-
   style acquisition inside `try` and/or fall back:
   `const t = (req as any).t?.bind(req) ?? ((k: string) => k);`
3. Consider an Express 4 `asyncHandler` wrapper so async throws reach the error
   middleware instead of producing silent 500-forever hangs — this class of bug
   (route never responds) can recur in any handler.

---

## M effort

### 8. `integration/payment-receipt.test.ts` — requires live PostgreSQL, hangs without it

Suite completes **zero tests** and hangs. The log shows it directly:

```
prisma:error
Invalid `prisma.settings.upsert()` invocation in
  src/__tests__/integration/payment-receipt.test.ts:56:27
Can't reach database server at `postgres:5432`
```

`beforeAll` (line 56) and a describe-level `beforeAll` (line 167) issue real
Prisma writes against `DATABASE_URL`, whose host is `postgres` — a
docker-compose service name. In an environment without that container, the
Prisma client retries the connection indefinitely → jest hangs (no fail-fast).

**Options (in increasing order of effort):**
1. **Fail fast:** set `connect_timeout` in the datasource URL and/or guard
   `beforeAll` with a short `prisma.$queryRaw\`SELECT 1\`` probe +
   `console.warn` + `process.exit(1)`-style skip so the suite *fails loudly in
   seconds* instead of hanging for the runner's full timeout.
2. **Skip when no DB:** detect the missing DB and call `it.skip` dynamically /
   use `describe.skipIf` (jest ≥ 28.3 has `describe.skipIf`) so local runs
   without Docker stay green while CI (with the DB) still runs it.
3. **Proper test DB:** run against a disposable Postgres (testcontainers or a
   `docker compose up test-db` step in the CI job) — this suite is a true
   integration suite and that's the honest way to run it.

Whatever is chosen, document the requirement in the suite header
(needs `postgres:5432`, e.g. `docker compose up db`).

---

## Suggested order of attack

1. Items 1–2 (deletions + fixture locale) — unblocks a green "failures" list in
   minutes.
2. Items 3–4 (mock gap + template label keys + `t` guard) — restores
   variance/pdf/receipt-template suites to green.
3. Items 5–6 (`backup.ts` reaper `unref()` + `closeBrowser()` in afterAll) —
   makes the passing-but-hanging suites exit; also unblocks running the **full**
   backend suite in one jest invocation (currently the hangs make a full run
   impractical).
4. Item 7 (`costManagement` `req.t`) — decide test-stub vs handler-hardening;
   the `asyncHandler` wrapper is worth considering repo-wide.
5. Item 8 (payment-receipt DB strategy) — needs a decision on CI/local test
   database policy.

## Verification checklist for the fixing task

```bash
cd backend
# each should now exit 0 …
npx jest src/__tests__/emailTemplateService.test.ts            # after delete: "No tests found" — use --passWithNoTests or ensure file gone
npx jest src/__tests__/templateEngine.test.ts
npx jest src/__tests__/varianceService.test.ts
npx jest src/__tests__/pdfService.test.ts
npx jest src/__tests__/receiptTemplateService.test.ts
npx jest src/__tests__/costManagement.test.ts
npx jest src/__tests__/integration/admin-guards.test.ts
# …and each run must TERMINATE (no `timeout` needed):
time npx jest src/__tests__/receiptTemplateService.test.ts
```

Final goal: `npx jest` (full suite) completes end-to-end in CI without
`--forceExit`.
