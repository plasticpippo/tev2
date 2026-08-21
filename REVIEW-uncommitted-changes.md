# Code Review — Uncommitted Changes on `master`

**Date:** 2026-08-21 · **Reviewer:** ZCode agent · **Base:** `d5689c3` (v1.2.6)

## What this changeset is

Implementation of the "admin panel simplification" plan (`plans/admin-panel-simplification/`):
router-based admin shell with grouped navigation (21 items → 14 destinations), a shared UI kit
(`FormModal`/`DataTable`/`PageHeader`/`FormField`/`AdminTabs`), a pagination hook, a dashboard with
KPI cards and quick actions, a split of the 1,302-line `BackupSettings` into six focused modules,
recharts migration for the three analytics charts, dead-code removal (7 components + 3 zero-byte
files), and backend `requireAdmin` guards on rooms/tables/customer-delete writes with a new
integration test. Net: **+2,234 / −4,529 lines across 42 tracked files, plus ~2,200 lines of new
untracked files.**

**Overall verdict: solid, well-executed refactor that is safe to commit after fixing 2 high- and
5 medium-severity findings below.** Deletions leave no dangling references; frontend/backend
typecheck and ESLint pass; all new tests pass; prop and API contracts line up everywhere I checked.

## Verification performed

| Check | Result |
|---|---|
| `tsc --noEmit` frontend & backend | ✅ pass |
| ESLint on all changed/new files | ✅ pass (0 findings) |
| Frontend vitest | ⚠️ 121 passed / 53 failed — **all 5 failing suites fail identically at HEAD** (verified in a temp worktree); the 3 new test files all pass |
| Backend jest | ⚠️ 239 passed / 40 failed — failures are environmental (`DATABASE_URL=postgres:5432` unreachable outside the docker network); **the new `admin-guards.test.ts` passes** |
| Deleted-file reference sweep | ✅ no component imports the deleted files |
| Backup endpoint migration | ✅ new `backupService` calls only routes that exist in `backend/src/handlers/backup.ts`; the removed `/api/settings/backup` had exactly one caller (the deleted `BackupSettings.tsx`) |

---

## Findings — High severity

### H1. `FormModal` custom-footer buttons trigger native form submission → full page reload

`frontend/components/ui/FormModal.tsx:56-59` renders the `footer` slot inside
`<form onSubmit={onSubmit}>`. Callers that pass `hideSubmit` + a custom `footer` usually pass **no
`onSubmit`**, and their footer buttons have no `type` attribute — per the HTML spec they default to
`type="submit"`, so clicking them performs a native GET submission: the SPA state is wiped and the
page reloads (losing the admin hash route). Buttons whose handlers unmount the modal (Close) escape
by timing luck; buttons that keep it mounted (**Issue / Download / Email / Resend**) reliably reload
the page mid-action.

Affected (all in this diff):
- `frontend/components/ReceiptManagement.tsx:826-882` — receipt detail modal: Close, Issue, Download, Email, Resend
- `frontend/components/CustomerManagement.tsx:386-406` — customer detail modal: Close, Edit
- `frontend/components/DailyClosingDetailsModal.tsx:32-39` — Close

In HEAD these buttons lived in plain `<div>` footers, never inside a `<form>`.

**Solution:** do both (defence in depth):
1. In `FormModal`, when rendering the form, use
   `onSubmit={(e) => { e.preventDefault(); onSubmit?.(e); }}` so an undefined handler can never
   navigate.
2. Add `type="button"` to the footer buttons at the three call sites.

### H2. Missing i18n keys without fallback — users see raw key strings

Introduced by this diff (no `defaultValue`, so the raw key renders):

| Key | Call site | Symptom |
|---|---|---|
| `taxRates.saveTaxRate` | `TaxRateManagement.tsx:140` (`submitLabel`) | Tax-rate **Save button literally shows "taxRates.saveTaxRate"** |
| `customers.detail.id` | `CustomerManagement.tsx:410` | Customer detail shows raw key |
| `errors.backup.emailAndPasswordRequired` | `settings/backup/CloudSetupSection.tsx:83` | MEGA login validation error shows raw key (exists only in backend `errors` locale) |

**Solution:** add the three keys to `frontend/public/locales/en/admin.json` **and**
`it/admin.json` (e.g. `"saveTaxRate": "Save Tax Rate"` / it `"Salva aliquota"`). For the backup key,
either add it to the frontend `admin` namespace or change the call to
`t('settings.backup.cloud.login.emailAndPasswordRequired')` with matching locale entries.

---

## Findings — Medium severity

### M1. Product form lost `noValidate` → decimal prices are rejected on native validation

The old form (`git show HEAD:frontend/components/ProductManagement.tsx:257`) had `noValidate`;
`FormModal`'s internal `<form>` does not, and offers no prop for it. The variant price input
(`ProductManagement.tsx:61`) is `type="number"` with `required` and **no `step`** → implicit
`step="1"`, so entering `25.50` fails constraint validation and **blocks submit** on touch devices
where `VKeyboardInput` renders a native input. The placeholder promises decimals
(`"e.g., 25.00"` / it `"es., 25,50"`). Also, empty-required-field errors now show as native bubbles
instead of the inline `errors.*` UI.

**Solution:** add a `noValidate?: boolean` prop to `FormModal` (default `true` is reasonable for
this codebase since every form has custom validation) and pass it from `ProductManagement`; or add
`step="0.01"` to the price/quantity `VKeyboardInput`s as well.

### M2. Profit chart tooltip formats Margin % as currency

`frontend/components/ProfitAnalyticsPanel.tsx:302-308`: the tooltip `formatter` compares
`name === 'marginPercent'`, but recharts passes the series' **`name` prop** — which is the
translated label `"Margin %"` — so the condition never matches and margin values render as
`€ 62.40` instead of `62.4%`.

**Solution:** compare against the same translated string, or use the third formatter argument:
`formatter={(value, name, item) => (item.dataKey === 'marginPercent' ? formatPercent(Number(value)) : formatCurrency(Number(value)))}`.

### M3. Comparison chart: per-hour ±% indicator lost, tooltip branch is dead code

`frontend/components/analytics/ComparisonChart.tsx:55-62` computes `difference`/`percentChange` per
hour but nothing renders them — the old UI showed a `+12%` / `−5%` indicator per row. The tooltip's
`if (name === 'difference')` branch (lines 140-146) can never run (no series named `difference`),
and its body compares an hour label against a revenue total anyway.

**Solution (choose one):** add the per-hour delta as a third `<Bar>` or in the tooltip
`labelFormatter`/`formatter` using the actual hovered hour (the first formatter arg for a Bar is the
value; use `label` to look up `series.find(s => s.hour === label)`), or delete the dead branch and
the unused series fields.

### M4. Hourly sales tooltip no longer shows transaction count

`frontend/components/analytics/HourlySalesChart.tsx:169-174` — the recharts tooltip formats only
`total`; `transactionCount` is still computed (lines 60/80/94) but never displayed. The old tooltip
showed "`N transactions`".

**Solution:** use a custom tooltip `content` component that renders both
`formatCurrency(entry.total)` and `entry.transactionCount`.

### M5. Stock-item modal can be closed mid-save

`frontend/components/StockItemManagement.tsx:111-133` passes a custom footer and tracks `isSaving`
but omits `submitting={isSaving}` on `FormModal`, so the Escape handler and backdrop-click close
(`FormModal.tsx:38-44,52-54`) fire while the save request is in flight (the old hand-rolled modal
had no Escape/backdrop close at all). Inconsistent with Table/TaxRate/ProductManagement, which pass it.

**Solution:** add `submitting={isSaving}` to the `FormModal` call (and disable the custom footer's
cancel button while saving).

---

## Findings — Low severity / hygiene

1. **Deep-link effects run only on mount** — `ProductManagement.tsx:363-370` and
   `UserManagement.tsx:160-167` read `?new=1` with `[]` deps. Latent only (QuickActions lives on
   another route so the target always remounts). *Solution:* add `searchParams` to the dep array
   (and clear the param inside the effect, which they already do).
2. **Dead props** — `AdminPanelProps.rooms`/`.tables` (`admin/AdminPanel.tsx:55-56`) are passed by
   `MainPOSInterface.tsx:106-107` but unused (the `/tables` route uses `TableProvider`, which
   fetches its own data). *Solution:* drop the props from the interface and the call site.
3. **Role spelling inconsistency** — the backend now (correctly) centralizes
   `role === 'ADMIN' || role === 'Admin'` in `isAdminRole`, but the frontend gates the admin panel
   on `'Admin'` only (`SessionContext.tsx:53`, `MainPOSInterface.tsx:90`). Works with the seed data
   (`'Admin'`), but a user stored as `'ADMIN'` would get admin API access yet no admin UI.
   *Solution:* long-term, normalize roles at the boundary (single canonical value + migration);
   short-term, mirror the two-spelling check in a shared frontend helper.
4. **Locale parity gaps** — `it/common.json` is missing 8 keys present in `en` (`tabs.*` errors,
   `transactionService.errorTransferringItems`); backend locales are missing ~16 Italian keys;
   `en/admin.json` has one orphan (`navigation.inventoryAudit`). All 27 keys added by this diff are
   correctly present in **both** languages. *Solution:* run the existing `compare-locales.js` /
   `i18n-cleanup.mjs` tooling before release and fill the gaps.
5. **Newly orphaned admin keys** — `tables.visualTableLayoutManagement`, `tables.organizeVenueRooms`,
   `tables.cancelChanges/saveRoomDetails/saveTableDetails` (help tooltips/modal tooltips dropped
   with the UI-kit migration). *Solution:* remove them in the next i18n cleanup pass.
6. **`usePaginatedList` footguns** (not live today): `parse` in `fetchRows`'s deps means an inline
   `parse` would refetch every render (`usePaginatedList.ts:142`); `defaultParse` defaults
   `totalPages` to 0 when the server omits it, which would hide the pager. *Solution:* document that
   `parse` must be module-level/`useCallback`-stable; default `totalPages` to
   `Math.ceil(totalItems / pageSize)`.
7. **Untracked artifacts not gitignored** — `.mimosa/`, `backend/.mimosa/`, `frontend/.mimosa/`,
   `.zcode/`, `gui-test-screenshots/`, `i18n-audit-results.json` all show in `git status` (and
   `gui-test-screenshots/**` was just added to the ESLint ignore list). *Solution:* add them to
   `.gitignore`; decide whether `plans/admin-panel-simplification/` should be committed (it reads
   like valuable design docs — I'd commit it) or ignored.
8. **`i18n-audit-results.json` is unreliable** — its orphaned-keys analysis mis-assigns
   admin-namespace keys to `common` (marks all 1,227 admin keys orphaned) and it has no
   missing-key check, so it missed every issue in H2. Its one accurate section is
   `placeholderIssues` (38 en→it gaps). *Solution:* don't trust this report as evidence; fix the
   extraction script (namespace tracking + dynamic keys + existence check) or regenerate it.
9. **Mobile info loss (accepted trade-offs, verify they're intended):** stock item base unit hidden
   on mobile (`StockItemManagement` `hideOnMobile` column); profit-margin bars lost their
   threshold colour coding (uniform accent colour now); DailyClosing modal is narrower
   (`max-w-md`); TableManagement help "?" tooltips gone.
10. **Dependency additions** — `react-router-dom@^6.30.6` and `recharts@^2.15.4` (planned,
    owner-approved). Lockfile consistent (~35 transitive packages, mostly d3). Bundle impact is
    mitigated because the chart-bearing panels are `lazy()`-loaded. No known advisories triggered
    by the lockfile diff.

---

## Pre-existing issues (present at HEAD, not caused by this diff — fix separately)

- **5 frontend test suites fail at HEAD and still fail unchanged**: `apiService`, `room-api-sync`,
  `TableContext`, `TableLayoutEditor`, `TableManagement` (fetch/mock-related). The diff actually
  removes one failing suite (`expandedTopSellingProducts`) along with its dead component.
- **40 backend tests fail without docker-network DB access** (`postgres:5432` hostname); also
  "Jest did not exit one second after the test run" — open handles in the existing suite.
- Missing i18n keys used by unchanged code: `taxRates.validation.*` (near-misses exist under
  `taxRates.errors.*`), `taxRates.errors.failedToSave/failedToLoad/failedToDelete`,
  `taxRates.{taxRateDescription,rateHint,descriptionHint,settingDefault}`,
  `receipts.errors.{downloadFailed,noEmail,resendFailed}`, `common:confirmation.error`,
  `dashboard/UnifiedOpenTabs.tsx:18` uses `globalDataContext.unknownTill` under the wrong namespace.

---

## Verified good (worth knowing it was checked)

- **Backend guards are correct and tested**: `requireAdmin` added to rooms CUD (`rooms.ts:69,139,225`),
  tables CUD + position (`tables.ts:68,134,241,283`), customer delete (`customerHandler.ts:267`);
  `isAdminRole()` centralizes the dual role spelling previously duplicated in ~8 places. The new
  `admin-guards.test.ts` asserts cashiers get 403 **before** any handler/DB access, with an admin
  control request per case — log output confirms exactly that ordering.
- **Removed `/api/settings/backup` endpoint** (139 lines, `settings.ts`) is safe: its only caller
  was the deleted `BackupSettings.tsx`; the new `backupService` uses the already-committed
  `/api/backup/local*` routes. The old endpoint's secrets-in-memory pattern (PGPASSWORD env) is gone
  entirely.
- **`BackupSettings` split is a faithful port**: same endpoints, same poll semantics (150×2s, 10
  error retries with 3s backoff), unmount-safe via `isMountedRef`; the two raw-`fetch` exceptions
  (binary download > 10s timeout, multipart upload) are documented in `backupService.ts:9-16` and
  both use `getAuthHeaders()` (CSRF included).
- **CSRF audit**: every mutation in the new code goes through `getAuthHeaders()` or
  `makeApiRequest`; no `Content-Type`-only raw calls anywhere in scope.
- **`CustomerManagement` ↔ backend contract verified**: `GET /api/customers` supports
  `search`/`isActive`/`page`/`limit` and returns `{customers, pagination}` matching the hook's
  `defaultParse`; `PUT` accepts a partial `{isActive}` body for the toggle action.
- **AdminPanel ↔ children prop compatibility** checked for all 14 destinations; receipts
  pending-receipt badge, failed-generation retry, filters, and pagination all preserved.
- **Session/deep-link handling**: hash-based admin boot (`SessionContext.tsx:51-54`) and hash
  clearing on logout/switch-to-POS correctly avoid `hashchange`-triggered router churn
  (`replaceState`), so a reload after leaving the panel boots into the POS.

## Suggested order of operations before committing

1. Fix H1 (FormModal `preventDefault` + `type="button"`) and H2 (three locale keys).
2. Fix M1–M5 (small, localized patches).
3. Add `.gitignore` entries for tool/screenshot artifacts; decide on committing `plans/`.
4. Optionally cherry-pick the low-severity cleanups (dead props, orphaned keys).
5. Commit the backend guards + test, the deletions, and the new admin/UI kit — the bulk of the
   changeset is in good shape.
