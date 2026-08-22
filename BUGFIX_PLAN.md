# Codebase Bug Audit & Fix Plan

- **Date:** 2026-08-22
- **Scope:** Full audit — backend (handlers, services, Prisma schema/migrations), frontend (components, contexts, services), `shared/types.ts`, localization (en/it), Docker/deploy, and test suites.
- **Status:** Audit only. **No code was modified.** This document is the record and the fix plan.
- **Context:** Large uncommitted WIP adds the invoicing feature and receipt-from-payment-modal. Findings focus there but cover the whole codebase.

Findings are grouped into phases ordered by severity; each phase can be a separate commit. Every item lists file:line, the problem, a concrete failure scenario, and the proposed fix.

## Summary of severity

| Phase | Area | Count | Worst items |
|---|---|---|---|
| 0 | Type-checking disabled for most of the frontend app | 1 | `tsc` covers almost nothing |
| 1 | Money-correctness in the payment flow (frontend) | 7 | stale tip/discount charged to next customer; modal total ≠ charged total |
| 2 | Fiscal document generation (backend) | 12+ | receipts stuck pending/issuing; poisoned Puppeteer launch; double-issue race |
| 3 | Security & authorization | 4 | path traversal via receipt prefix; unmounted rate limiter; missing role checks |
| 4 | Deploy/infra | 3 | migration-failure handling is dead code under `set -e` |
| 5 | i18n / UX correctness | ~20 | raw i18n keys shown to users; stale detail pane; mixed-language void flow |
| 6 | Type & API contract cleanup | 2 groups | drifted duplicate types; dead endpoint calls |

---

## Phase 0 — Turn the type-checker back on (masks many bugs)

### 0.1 Frontend `tsconfig.json` excludes the entire app layer — HIGH (process bug)
`frontend/tsconfig.json` `include: ["src", "../shared", "utils"]` — but the app lives in root-level `components/`, `contexts/`, `services/`, `hooks/`, `index.tsx`, `App.tsx` (entry: `frontend/index.html` → `/index.tsx`). `npm run build` = `tsc && vite build`, so virtually none of the contract/state code is type-checked (confirmed via `tsconfig.tsbuildinfo`, which contains no trace of `transactionService`, `PaymentContext`, etc.). This is why several bugs below compile silently.

**Known errors it is already hiding:**
- `frontend/services/transactionService.ts:2,133` — `OrderItem` used (`itemsToMove: OrderItem[]`) but not imported → TS2304 under any direct check.
- `frontend/services/receiptService.ts` — `pagination.pageSize` key not present on `PaginatedResponse`.

**Fix:** add the missing dirs/files to `include`, run `tsc`, fix everything it surfaces.

---

## Phase 1 — Money-correctness in the payment flow (frontend, highest priority)

### 1.1 PaymentModal keeps the previous order's tip/discount — HIGH
`frontend/components/PaymentModal.tsx:33-56`. The modal stays mounted (returns null when closed); the open/reset effect resets only `documentChoice`, `customerQuery`, `selectedCustomer`, `customerResults`. `tip`, `discount`, `discountReason` are never reset.

*Scenario:* cashier pays order A with €3 tip + €5 discount; next customer's modal opens with tip=3/discount=5 pre-applied (discount silently clamped to the new total) → wrong charge without the cashier noticing.

**Fix:** reset all three to `0 / 0 / ''` when `isOpen` becomes true.

### 1.2 Total shown in the modal ≠ total charged — HIGH
`PaymentModal.tsx:98-109` filters invalid items (`price >= 0 && quantity > 0`, `isMoneyValid`) and coerces invalid tax rates to 0. But `PaymentContext.tsx:75-96` recomputes over **all** `orderItems` with **no** validation and uses raw `divideMoney(price, 1 + effectiveTaxRate)` (modal uses `addMoney(1, taxRate)`).

*Scenario:* an item with NaN/undefined `effectiveTaxRate` (items loaded from tabs/checks via `TabManagementContext.handleLoadTab:93-97` / `TableCheckContext.handleLoadCheck:76-79` are not sanitized, unlike `OrderContext.tsx:71` for sessions) → `1 + NaN` → subtotal 0, whole gross counted as tax. Modal shows one total; the backend is charged another.

**Fix:** extract one shared, validated computation into a util used by both modal and context; sanitize `effectiveTaxRate` (`Number(x) || 0`) where tab/check items are loaded.

### 1.3 "Pay" opens the modal even when loading the check/tab silently failed — HIGH
`MainPOSInterface.tsx:69-77` calls `await handleLoadCheck(checkId)` then `setIsPaymentModalOpen(true)` unconditionally. `TableCheckContext.handleLoadCheck:72-74` (`if (!check) return;`) and `TabManagementContext.handleLoadTab:89-91` (`if (tab) {...}`) fail silently when the check/tab is missing from stale `appData` (closed on another terminal, deleted after transfer, race with `debouncedFetchData`). The modal then shows the **current cart** — possibly a different table's order or empty (€0.00 payment). Related: loading a check/tab silently replaces any unsaved cart contents with no confirmation.

**Fix:** make the loaders report success/failure; open the modal only on success and non-empty cart; confirm before replacing a non-empty cart.

### 1.4 Login session-restore race can clobber a just-loaded check — MEDIUM
`OrderContext.tsx:57-103`: on `currentUser` change, `getOrderSession()` is awaited then `setOrderItems(session.items)` unconditionally. If the user immediately taps "Pay" on a check, the still-in-flight GET resolves with old items and overwrites the cart (the 500 ms autosave then writes them back). The open modal displays/charges old items while `activeTableCheckId` points at the check.

**Fix:** generation/cancellation guard in the effect (ignore stale responses).

### 1.5 Order-session autosave: unhandled rejection, silent failure — MEDIUM
`OrderContext.tsx:114-122`: the non-empty `saveSession` branch has no `.catch` (the empty branch at `:130-138` does). Network blips produce unhandled rejections and a silently stale server session — which `TabManagementContext.tsx:100-109` says causes payment 500s.

**Fix:** add catch + user-visible failure (toast).

### 1.6 Settings fetch failure permanently bricks the app — MEDIUM
`GlobalDataContext.tsx:130-149`: on failed `getSettings()`, `appData.settings = null` (only a toast). `MainPOSInterface.tsx:94` then renders "Loading POS…" forever — no retry, no logout; only a manual reload recovers.

**Fix:** add retry/logout path on that screen.

### 1.7 Float money math outside `utils/money.ts` — LOW
Raw `+` / `price * quantity` reductions in `TransactionHistory.tsx:108-112, 426`, `FloorPlanView.tsx:118`, `BarTabsView.tsx:23-25`, `TableDetailPanel.tsx:34-36`, `MoveItemsModal.tsx:123` (while `EditItemsModal.tsx:50` uses `addMoney/multiplyMoney` correctly). Display drift possible (`€10.100000000000001`); `FloorPlanView` chip uses `toFixed(0)` (lossy, but asserted by test — intended).

**Fix:** route through `utils/money.ts` where displayed values are computed.

---

## Phase 2 — Fiscal document generation correctness (backend)

Architecture for reference: `POST /api/transactions/process-payment` (`transactions.ts:56`) runs one Prisma `$transaction` (transaction + ledger + stock + session/tab/check cleanup, idempotent 24 h). After commit, `issueDocument` = receipt/invoice calls `createReceiptFromPayment` / `createInvoiceFromPayment`; errors are non-fatal (`documentError`). Documents are serialized per-transaction by advisory-lock `withDocumentTransactionLock` (`documentLock.ts`); numbers allocated under advisory locks on a settings row; PDF = Handlebars → Puppeteer → storage. PDF failure → queue (`invoiceQueueService`/`receiptQueueService`) retried by `generationQueueWorker` (cron 30 s, max 5 attempts). `GET /:id/pdf` regenerates on the fly when the file is missing.

### 2.1 Receipts from the manual flow never get `generationStatus: 'completed'` — HIGH
`receiptService.ts:415-423` (`issueDraftReceipt` final update) and `:585-599` (`updateReceiptPdfPath`) set `pdfPath/status/version` but not `generationStatus` (schema default `pending`). Contrast the invoice twin `invoiceService.ts:600-623` which sets it.

*Consequences:* every manual/draft receipt pollutes `GET /api/receipts/pending` forever (`receiptHandler.ts:55-71` filters `pending/failed`); `POST /:id/retry` accepts healthy receipts; the worker dedupe check (`generationQueueWorker.ts:90`) never short-circuits, so a receipt healed on-the-fly by `GET /:id/pdf` is regenerated again by the still-pending queue row, orphaning a file on disk.

**Fix:** set `generationStatus: 'completed'` in both places.

### 2.2 Receipts stuck in `status: 'issuing'` are unrecoverable — HIGH
`receiptService.ts:389-439`: `issuing` + number allocated; only success or PDF-failure-rollback change status. A crash between the `$transaction` and the final update leaves the receipt `issuing` forever — cannot re-issue ("Only draft"), cannot void ("Only issued"), never queued, and `updateReceiptPdfPath` has no healing (unlike `invoiceService.updateInvoicePdfPath:616-618` which heals `issuing → issued`). The consumed number is silently lost.

**Fix:** mirror the invoice healing; optionally allow re-issue from stale `issuing`.

### 2.3 Puppeteer launch failure poisons the browser forever — HIGH
`pdfService.ts:26-52`: `browserLaunchPromise = puppeteer.launch(...); browserInstance = await browserLaunchPromise; browserLaunchPromise = null;` — if `launch()` rejects, the null-assignment never runs and every later `getBrowser()` returns the same **rejected** promise. All PDF generation, queue retries, and `GET /:id/pdf` fail with the original error until restart. `closeBrowser()` (`:54-59`) doesn't clear the promise either.

**Fix:** `try { browserInstance = await browserLaunchPromise } finally { browserLaunchPromise = null }`; clear it in `closeBrowser` too.

### 2.4 Double-issue race → duplicate fiscal numbers — MEDIUM
`invoiceService.ts:450-503` and `receiptService.ts:367-407`: read `status !== 'draft'`, later `update({ where: { id }, ... })` with **no status guard** and no lock. Two concurrent `POST /:id/issue` both pass, both allocate a number (one orphaned — legal numbering gap), both render PDFs, last write wins. The `version` column is incremented everywhere but never checked (no optimistic locking).

**Fix:** `updateMany({ where: { id, status: 'draft' }, ... })`, abort when `count === 0`.

### 2.5 Retry endpoints stomp in-flight `processing` rows; attempts never reset — MEDIUM
`invoiceHandler.ts:502-508`, `receiptHandler.ts:179-185`: `updateMany({ where: { invoiceId/receiptId }, data: { status: 'pending', nextAttemptAt: now } })` with no status filter. Mid-flight retry flips a `processing` row back to `pending` → next poll regenerates the same PDF (duplicate file with UUID name). Also `attempts` isn't reset: a manually retried entry that already hit maxAttempts (5) fails once and goes straight back to `failed` (`invoiceQueueService.ts:124`) — backoff ladder dead.

**Fix:** filter `status: 'pending' | 'failed'` in the where; set `attempts: 0`.

### 2.6 Queue claim not atomic; no recovery for stuck `processing` — MEDIUM
`invoiceQueueService.ts:51-80` and `receiptQueueService.ts:51-82`: `findFirst` then unconditional `update` to `processing` — no `FOR UPDATE SKIP LOCKED`, no lease/heartbeat. A crash (or SIGTERM, see 2.10) between the two strands a row in `processing` forever (pollers select only `pending`). With >1 backend instance the race double-processes even without a crash.

**Fix:** atomic claim (`updateMany({ where: { id, status: 'pending' } })` or raw `FOR UPDATE SKIP LOCKED`); add a lease/heartbeat and reclaim rows `processing` longer than N minutes.

### 2.7 Tax-rate names containing `-` corrupt the payment-modal tax breakdown — MEDIUM
`paymentModalReceiptService.ts:114, 143-147`: map key `` `${taxRateName}-${taxRatePercent}` `` later parsed with `key.split('-')` + `parseInt`. A rate named `IVA-10` → wrong/`NaN` `ratePercent` persisted in `taxBreakdown` and printed on the fiscal receipt. `receiptService.calculateTaxBreakdown` (`receiptService.ts:94-131`) does not have this bug.

**Fix:** reuse `calculateTaxBreakdown` instead of the string-encoding copy.

### 2.8 `|| 0.22` treats a legitimate 0% tax rate as 22% — MEDIUM
`paymentModalReceiptService.ts:104,112` and `receiptService.ts:98`: `item.taxRatePercent ?? Math.round((item.effectiveTaxRate || 0.22) * 100)`. An exempt item (`effectiveTaxRate: 0`) becomes 22% in the printed VAT breakdown while `transaction.tax` (computed with `?? 0` in `transactions.ts:162`) is 0 — legal document contradicts itself.

**Fix:** default only when the value is `null/undefined`, not falsy.

### 2.9 `regenerate-pdf` deletes the old PDF before producing the new one — MEDIUM
`receiptHandler.ts:713-729`, `invoiceService.regenerateInvoicePdf` (`invoiceService.ts:638-644`): `deletePDFFromStorage(old)` first; if the render then throws, `pdfPath` points at a deleted file (downloads 404).

**Fix:** render new → update DB → then delete old.

### 2.10 Graceless shutdown — LOW
`index.ts:297-305`: `stopGenerationWorker()` only stops the cron (`generationQueueWorker.ts:37-43`); in-flight `processQueue` not awaited before `process.exit(0)`; `closeBrowser()` and `prisma.$disconnect()` never called. Combined with 2.6 this is the easiest way to strand a queue row.

**Fix:** track the in-flight batch promise, await it (with timeout), close browser + disconnect Prisma.

### 2.11 Invoice numbering settings unreachable via API — LOW
`schema.prisma:387-393` / migration `20260822130000_add_invoices` add `invoice_prefix` etc., but `handlers/settings.ts` GET/PUT never reads/writes/validates them.

**Fix:** expose + validate in settings endpoints.

### 2.12 Smaller backend items — LOW
- **Idempotent payment replay returns no document info** — `transactions.ts:530`: documents only created when `!isDuplicate`; a replayed request returns `receipt`/`invoice: undefined` even if the original created one.
- **Auto-email dead code** — `paymentModalReceiptService.ts:257,272` calls `triggerAutoEmail(options.customerEmail...)`, but `transactions.ts` never extracts `customerEmail` from the body → always `undefined`.
- **`/api/health/pdfs` only inspects the receipts dir** — `router.ts:78`; invoices live elsewhere (`pdfService.ts:16-18`).
- **Rollback incomplete** — `invoiceService.ts:529-537` resets `status/issuedAt/invoiceNumber` but not `dueDate`, `issuedBy`, `generationStatus`; same shape in `receiptService.ts:431-439`; allocated number burned either way.
- **Float math in templates** — `invoiceTemplateService.ts:48`, `types/receipt-template.ts:135`: `Number(price) * quantity` while all stored money goes through `utils/money.ts`.
- **`voidInvoice` DTO keeps stale `pdfPath`** after deleting the file (`invoiceService.ts:570-597`) — clients offer a 404 link. Same for voided receipts.
- **Advisory-lock waits vs Prisma default tx timeout** (5 s) — `documentLock.ts:21` + number locks can turn contention into spurious 500s under load; consider raising the timeout explicitly.
- **`pdfService.generateReceiptPDF` (`:174-204`) still writes the file itself**, unlike every other path — dead code that double-writes if reused.

---

## Phase 3 — Security & authorization

### 3.1 Path traversal / header injection via `receiptPrefix` — MEDIUM
`handlers/settings.ts:317-327` validates only `numberLength`/`startNumber`; `receiptPrefix` (`:354,396`) is free-form. It flows into the filename (`receiptTemplateService.ts:54`) and `pdfService.savePDFToStorage` (`pdfService.ts:233-243`) does a raw `path.join` — a prefix like `x/../../` writes outside `storage/receipts`. It is also interpolated unescaped into `Content-Disposition` (`receiptHandler.ts:623,683`; the invoice side escapes only `/` — `invoiceHandler.ts:383`). Admin-only trigger, but `generateInvoicePDF` already sanitizes (`pdfService.ts:214`).

**Fix:** validate the prefix (alnum + limited symbols) in the settings PUT; sanitize in `savePDFToStorage` like the invoice path; escape header values.

### 3.2 Auth rate limiter is created but never mounted — MEDIUM
`index.ts:158-164`: `rateLimit({ max: 20, ... })` for auth endpoints — result discarded, never `app.use`d. Brute-force protection is a no-op; only the general 2000/15 min limiter applies.

**Fix:** mount it on the auth routes.

### 3.3 Invoice create/issue allowed for any authenticated user — MEDIUM
`invoiceHandler.ts:61` (`POST /`), `:279` (`POST /:id/issue`), `:447` (`regenerate-pdf`): only `authenticateToken`, while the equivalent payment path requires `ADMIN|CASHIER` (`transactions.ts:56`) and voiding requires admin (`invoiceHandler.ts:321`). Role is a free string (`schema.prisma:17`).

**Fix:** add the same role guard.

### 3.4 `allowReceiptFromPaymentModal` not enforced server-side — MEDIUM
The admin off-switch is enforced **only in the frontend** (`PaymentModal.tsx:155`); the backend (`transactions.ts:530-561`) never consults it and `canIssueReceiptFromPaymentModal` (`paymentModalReceiptService.ts:30`) is dead code. Any API client (or stale cached frontend) can force issuance after the admin disabled the feature — despite migration `20260822120000` promising admins can turn it off.

**Fix:** enforce in `process-payment`.

---

## Phase 4 — Deploy / infra

### 4.1 `set -e` defeats migration-failure handling — HIGH
`backend/docker-entrypoint.sh:2` (`set -e`), `:58` (`npx prisma migrate deploy 2>&1` unguarded). On failure the script **exits at line 58**; the `exit_code` check and `sleep infinity` guard (whose stated purpose is preventing restart loops) are dead code. With `restart: unless-stopped` (`docker-compose.yml:88`) you get a crash-restart loop against a half-migrated DB — the exact failure mode commit d76c4e6 fixed in `install.sh` (`|| status_code=$?`) but not here. Same dead-check pattern at `:33-37`.

**Fix:** `npx prisma migrate deploy 2>&1 || exit_code=$?` pattern; fix the `if [ $? -eq 0 ]` after the DELETE.

### 4.2 Failed-migration detection can never detect anything — MEDIUM
`docker-entrypoint.sh:20`: `prisma db execute` does not print query results (documented), so `FAILED_MIGRATIONS` is always empty, `resolve_failed_migrations` is a no-op, and a genuinely failed migration proceeds to `migrate deploy` → P3008 → loop (with 4.1).

**Fix:** use `psql -tA` (as `install.sh` does) or a small node script.

### 4.3 Frontend compose healthcheck uses `curl` in nginx:alpine — MEDIUM
`docker-compose.yml:142`: `curl -f http://localhost:3000/health`. nginx:alpine ships busybox `wget`, not `curl` → every probe fails, container permanently `unhealthy`. The Dockerfile's own HEALTHCHECK uses `wget` correctly; `/health` exists in `frontend/nginx.conf:41`.

**Fix:** `wget -q -O /dev http://localhost:3000/health`.

**Verified OK:** PDF storage paths match compose; seed compile path (`dist/prisma/seed.js`) correct; `/health` + `/api/health` exist; wget present in backend image; storage dirs pre-created with right ownership; all package.json scripts referenced by Docker/compose exist.

---

## Phase 5 — i18n / UX correctness

### 5.1 Raw i18n keys shown to users — MEDIUM (multiple)
- **Frontend, PaymentContext** — `PaymentContext.tsx:49` (`useTranslation()` → default NS `common`, no `fallbackNS`) with `:59,65,70` using `errors.api.auth.authenticationFailed`, `errors.api.transactions.noTillAssigned`, `errors.general.loadFailed` — these live in the `errors` namespace; `common.json` has no `errors` subtree. Users see the literal dotted key in an `alert()`.
- **Frontend, OrderContext** — `OrderContext.tsx:83,120,134,137,163,180,201,240` use `orderContext.*` keys that exist in neither en nor it `common.json` (parallel `paymentContext.*`, `tabManagementContext.*`, `globalDataContext.*` subtrees all exist). `orderContext.itemFallbackName` is user-visible (activity log / fallback item name).
- **Backend, new handlers** — i18n has `defaultNS: 'common'`, no `fallbackNS`; `backend/locales/*/common.json` contains only `customers/receipts/invoices/unknownUser`. Keys returned raw to API clients: `auth.userNotFound`, `auth.accessDenied`, `transactions.notFound`, `transactions.itemsMustBeArray/itemNameRequired/itemInvalidProperties`, `transactions.createFailed/fetchFailed/fetchOneFailed`, `receipts.emailQueueFetchFailed/emailJobsFetchFailed/emailResent/emailResendFailed` (last one is a *success* message). Also `t('errors:receipts.notFound')` (`receiptHandler.ts:734`) references a nonexistent section in `errors.json`. (Pre-existing same disease: `tabs.*`, `users.*`, `tills.*`, `categories.*`, `orderActivityLogs.*`.)
- **Backend, it/errors.json** — 16 keys present in EN missing from IT (backup.*, `transactions.fetchConsumptionFailed`, `transactions.inventoryAuditFailed`).

**Fix:** add `errors:` prefixes on the frontend; add all missing keys to both languages; fix the nonexistent `errors:receipts.notFound` reference.

### 5.2 TransactionHistory issues — MEDIUM
- **Stale detail pane after document generation** — `TransactionHistory.tsx:144-147,154-156`: `selectedTransaction` is a click-time snapshot; after issuing, the list refreshes but the pane still shows no receipt/invoice and keeps "Generate Receipt/Invoice" buttons clickable. (`handleConfirmVoid` correctly clears the selection.)
- **Consumption fetch race + setState after unmount** — `:115-137`: no cancellation; clicking A then B, A's slower response can win; loading flag cleared early; setters called after unmount.
- **Hardcoded English throughout the void flow** — `"VOIDED"`, `"Void Transaction"`, entire void modal ("This will restore stock…", "Reason for voiding *", …), `"Inventory Deduction"`, `"Loading..."`, `"Voided at"` (`:217,381,411,417,432-434,571,603-640`) — Italian users get mixed-language fiscal UI.
- **`bg-amber-60` doesn't exist** — `:363`: selected-row highlight silently loses its background (should be `bg-amber-600`).
- **Missing key** — `admin.transactions.ariaLabels.endDate` used at `:315`, absent from both en and it `admin.json`.

### 5.3 Date filter presets mix business-day and calendar-day semantics — MEDIUM
`TransactionHistory.tsx:60-69`: `today` uses `getBusinessDayStart(settings)` (business day may start yesterday 06:00), `yesterday` uses calendar midnight. With default 06:00 cutoff, 00:00–06:00 transactions are in "today" and excluded from "yesterday" — totals misalign, Z-reports won't match.

**Fix:** derive yesterday from business-day boundaries too.

### 5.4 Misc frontend — LOW/MEDIUM
- **FloorPlanView** — `:75,139-146`: long-press timer not cleared on unmount (fires on unmounted component); `:148-154`: `longPressFired` reset only in `handleChipClick` — on touch where the post-long-press click is suppressed, the next tap is swallowed (needs two taps).
- **View receipt/invoice** — `TransactionHistory.tsx:158-206`: errors only `console.error`'d (button looks dead); object URLs never revoked (leak per view); 401 redirects to `/login` which doesn't exist in this SPA (rest of app redirects to `/`); duplicates `apiUrl()` with an undefined `VITE_API_BASE` that works only via the vite proxy.
- **AdminPanel** — `:72-75`: `handleSettingsUpdate` awaits `saveSettings` with no try/catch → failed save = unhandled rejection, `onDataUpdate()` never runs, UI shows unsaved values as applied.
- **Fire-and-forget audit logs** — `OrderContext.tsx:178-184, 203-208`: `saveOrderActivityLog` never caught.
- **Silent no-ops** — `TabManagementContext.tsx:36` (`handleCreateTab` returns silently with no till assigned — button does nothing); `TableCheckContext.tsx:168-171` (failed status update only `console.warn`s, tab twin shows a toast); `BarTabsView.tsx:93-100` shows the tab "Close/Delete" button to any user while the check equivalent is admin-only (`TableDetailPanel.tsx:185`).
- **`formatCurrency` ignores locale** — `frontend/utils/formatting.ts:14`: always comma decimals, no thousands separators (Italian-only convention; possibly intended).
- **TransactionHistory render hygiene** — `DateRangeButton` redefined in the component body (remounts each render); items `key={index}`; duplicate `data-testid="till-select"` on preset/custom selects (only one in the DOM at a time — test trap).

---

## Phase 6 — Type & API contract cleanup

### 6.1 Drifted/duplicated types — MEDIUM
- `shared/types.ts:1-8` header says "Do not duplicate these types elsewhere — edit them here only", yet `backend/src/types/invoice.ts:32-54` redefines `CreateInvoiceInput/UpdateInvoiceInput/IssueInvoiceInput/VoidInvoiceInput` with **different shapes** (e.g. shared has `transactionId`, backend doesn't; `dueDate: string|Date` mismatch).
- `TransactionDocumentInfo.number` is required (`shared/types.ts:125-130`) but the draft path returns only `{ id, status }` (`paymentModalReceiptService.ts:284-289`) — works only because `PaymentContext.tsx:150` defends with `|| ''`.
- `Invoice.itemsSnapshot` typed `ReceiptItemSnapshot[]` in shared but the backend DTO sends a richer `InvoiceItemSnapshot` (with `id`, `taxRateName`, …).
- `'queued'` status (`paymentModalReceiptService.ts:278`, `invoiceService.ts:305`) is absent from both status unions — type-checks only because usages are loose `string`.
- `PaginatedResponse.pagination.totalItems` (`shared/types.ts:637-647`) vs backend `totalCount` (`invoiceService.ts:383-393`, `receiptService.ts:350-356`) — `pagination.totalItems` is `undefined` at runtime; `InvoiceManagement.tsx` only reads `page/totalPages` by coincidence.
- `AppContext.tsx:74` declares `handleConfirmPayment` without the `documentChoice`/`invoiceCustomerId` params the real contract has — facade type lies to new callers.

**Fix:** deduplicate per the shared-header rule (backend imports from shared); make `number` optional; add `'queued'`; align pagination naming; update the AppContext type.

### 6.2 Dead endpoint calls / params — LOW
- `frontend/services/receiptService.ts:331-342`: `checkTransactionHasReceipt` calls unrouted `GET /api/transactions/:id/receipt` → always 404 (currently unreferenced landmine).
- `receiptService.ts:288-294`: sends `?regenerate=true`; backend `receiptHandler.ts:599-655` never reads it → "Regenerate and view" serves the stale PDF. Implement or drop.
- `en/admin.json` has `navigation.inventoryAudit` but it doesn't (unused dead key).
- `DailyClosing` duplicated verbatim in `frontend/services/apiBase.ts:17-34` and `shared/types.ts:385-402`.

---

## Explicitly checked and found OK (no action needed)

- Route ordering: literal routes precede `/:id` in both receipt and invoice handlers — no shadowing.
- Migration `20260822130000_add_invoices` SQL matches the `Invoice`/`InvoiceGenerationQueue` models incl. unique constraints and indexes; `20260822120000` correctly references the pre-existing column.
- Template partial collision (commit 9b8e201) genuinely fixed: invoice partials registered prefixed, template references match.
- P2002 → "pre-existing invoice" fallback in `createInvoiceFromPayment` is safe under Postgres locking semantics.
- All frontend↔backend REST paths/verbs for invoices/receipts/transactions match; `process-payment` response shape matches `ProcessPaymentResponse`.
- Payment double-click guarded by `isProcessingRef`; failed payments keep the modal open; 409/network retry logic correct.
- Invoice modal draft-reuse avoids the one-invoice-per-transaction conflict; customer searches debounced with cancellation.
- All 4 relevant test suites (`navConfig.test.ts`, `FloorPlanView.test.tsx`, `invoiceService.test.ts`, `paymentModalReceiptService.test.ts`) match current code — would pass.
- en/it key parity: frontend `common.json` (512/512), `pos.json` (221/221), backend `common.json` match; all 56 `invoices.*` keys exist in both.

## Verification (once fixes start)

1. Backend: `npm test` in `backend/` (existing suites stay green); add regression tests for 2.1, 2.3, 2.4, 2.5, 2.8.
2. Frontend: fix tsconfig (Phase 0) first, then `tsc --noEmit` clean + existing jest suites; add a PaymentModal test asserting tip/discount reset (1.1).
3. i18n: run an en↔it key-set comparison over all locale files (backend + frontend).
4. Deploy: `docker compose config`; review entrypoint logic after the `set -e` fix.
5. Manual smoke: pay with receipt from modal; pay with tip then pay again (verify reset); concurrent issue test if feasible.

## Suggested execution order

Phase 0 → 1 → 2 → 3 → 4 → 5 → 6, one commit per phase.
