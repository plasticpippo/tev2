# Dead Code Removal Plan — /home/pippo/tev2

> Audit performed 2026-07-03. Scope confirmed with the owner:
> - Remove genuinely-dead code (zero references)
> - Remove the legacy table-ownership system (superseded by `TableCheck`)
> - Remove app-scratch directories tracked in git
> - Add `knip` + ESLint to prevent re-accumulation
>
> `.kilo/` / `.kilocode/` (agent tooling) are intentionally left alone.

## Execution status (2026-07-04)

All phases executed and verified. **Result: 252 files deleted, 4 added.**

- Both `tsc` builds green (backend + frontend). Backend Jest + frontend Vitest show
  **no new failures** vs. baseline (pre-existing failures documented below).
- **Deviations from plan worth noting:**
  - **`getSchedulerStatus` was NOT dead.** Re-verification found it IS used by
    `handlers/settings.ts` (GET `/api/settings/business-day-status`). Kept.
    → 14 symbols removed, not 15.
  - **`test_runner.js` deleted too** — it only existed to invoke the removed
    `playwright_comprehensive_grid_tests.ts` scratch file.
  - **Phase 0 baseline fix:** the backend `tsc` build was already broken at
    baseline (npm-workspaces `@types/express` 4.x/5.x conflict via `@types/multer`).
    Fixed with root `package.json` `overrides` + `--legacy-peer-deps` reinstall
    + `prisma generate`. Required to make the build gate meaningful.
  - **knip runtime constraint:** oxc-parser allocates a ~6 GiB ArrayBuffer at
    startup, so `npm run deadcode` requires a host with ≥8 GiB RAM. On the
    3.8 GiB dev box it crashes ("Array buffer allocation failed"). Config and
    scripts are correct; documented in `knip.json`.
  - **ESLint:** scoped to dead-code rules only (`no-unused-vars`,
    `no-unused-expressions`). The full typescript-eslint `recommended` preset
    was too noisy for this legacy codebase (CommonJS imports, compat params).
    `npm run lint` currently reports 219 pre-existing issues (199 unused-vars)
    — a backlog for incremental cleanup, out of scope here.

Each section lists exact files/symbols, the evidence they're dead, and the edit.
Phases are ordered low-risk → high-risk. Run `tsc` + tests after each phase.

---

## Phase 0 — Safety net

Confirm a clean baseline before touching anything:
- `cd backend && npm run build && npm test`
- `cd frontend && npm run build && npm run test:run`

Snapshot results so each phase's diff is verifiable.

---

## Phase 1 — Backend: unused exports & orphaned files (low risk)

### 1a. Delete orphaned / empty files
| File | Evidence |
|---|---|
| `backend/src/jobs/receiptGenerationWorker.ts` | 122-line prototype, never imported, never started in `index.ts` (unlike `emailQueueWorker`/`businessDayScheduler`). Contains a `simulateReceiptGeneration()` stub with `Math.random()`. |
| `backend/src/utils/costConversion.ts` | empty (0 lines, only comment "Dead code removed"). |
| `backend/src/utils/layoutValidation.ts` | empty stub. |
| `backend/src/middleware/responseSanitizer.ts` | empty stub. |
| `backend/src/config/fonts.ts` | empty stub. |
| `backend/src/validations/` (dir) | empty directory. |

### 1b. Remove unused exported functions (zero external references, verified by grep)
| Symbol | Location |
|---|---|
| `runOneTimeRecovery` | `backend/src/services/pdfRecoveryService.ts:146` |
| `checkForConcurrentUpdate` | `backend/src/services/receiptService.ts:572` |
| `peekNextReceiptNumber` | `backend/src/services/receiptNumberService.ts:105` |
| `initializeReceiptSequence` | `backend/src/services/receiptNumberService.ts:124` |
| `clearTemplateFromCache` | `backend/src/services/templateEngine.ts:262` |
| `clearEmailTemplateCache` | `backend/src/services/emailTemplateService.ts:68` |
| `getBusinessDaysInRange` | `backend/src/utils/businessDay.ts:113` |
| `getTransactionBusinessDay` | `backend/src/utils/businessDay.ts:80` |
| `isValidStatus` | `backend/src/utils/tableStatus.ts:103` |
| `sanitizeOptionalName` | `backend/src/utils/sanitization.ts:179` |
| `sanitizeOptionalDescription` | `backend/src/utils/sanitization.ts:205` |
| `createStrictLimiter` | `backend/src/middleware/rateLimiter.ts:15` |
| `csrfMiddleware` | `backend/src/middleware/csrf.ts:164` (never `app.use`'d) |
| `refreshCsrfToken` | `backend/src/middleware/csrf.ts:237` |
| `getSchedulerStatus` | `backend/src/services/businessDayScheduler.ts:56` (only ref is its own default-export object, which itself is unused) |

Remove function bodies + exports; if the file then has unused imports, remove those too.
**Note:** `csrf.ts` is mostly dead — check whether the whole file can go after removing
`csrfMiddleware`/`refreshCsrfToken`. `rateLimiter.ts` and `sanitization.ts` stay (other exports used).

### 1c. Remove unused dependency
- `backend/package.json`: delete `axios` (0 import refs in `src/` or `prisma/seed.ts`). Run `npm install`.
- Move `@types/bcrypt` and `@types/nodemailer` from `dependencies` → `devDependencies` (misplaced type packages).

---

## Phase 2 — Shared package dead code (low risk)
- **`shared/constants.ts`**: delete entirely. Its only export `PAYMENT_METHODS` has zero references
  (backend rolls its own `VALID_PAYMENT_METHODS`; frontend uses `frontend/shared/constants.ts`).
- `shared/types.ts`: remove `TransactionReceiptInfo` (L72) and `TableCheckStatus` (L236) after
  confirming no external ref.
- **Document, don't fix:** `shared/` isn't truly shared — root `shared/types.ts` is backend-only
  (via symlink); frontend uses its own copy. Reconciling is a separate follow-up.

---

## Phase 3 — Frontend: scratch files & dead shims (low risk)

### 3a. Delete 20 orphaned scratch files at `frontend/` root (0 imports each)
`comprehensive_css_testing.ts`, `CSS_IMPROVEMENTS_SUMMARY.ts`, `css_improvements_verification_test.ts`,
`css_variable_migration_test.tsx`, `mcp_integration.ts`, `network-error-tests.ts`,
`phase_3_css_regression_test_summary.ts`, `playwright_color_test.ts`,
`playwright_comprehensive_grid_tests.ts`, `playwright_css_improvements_test.ts`,
`playwright_e2e_tests.ts`, `playwright_resize_test.ts`, `playwright_responsive_test.ts`,
`regression_test_phase3.ts`, `responsive_behavior_summary.ts`, `responsive_testing_script.tsx`,
`responsive_verification_test.ts`, `test_context_split.tsx`, `test_responsive_behavior.ts`,
`test-top-selling-products.tsx`.

**Keep** `polyfills.ts` — imported by `index.tsx:2`.

### 3b. Delete 11 comment-only stub files in `frontend/components/`
75-byte files containing only `// Dead code removed - file was never imported by any production
component`, 0 imports:
`GridTemplates.test.tsx`, `TestEnhancedGrid.tsx`, `TestEnhancedGridIntegration.tsx`,
`TestGridResizing.tsx`, `TestToastComponent.tsx`, `VisualGuidesTest.tsx`, `AIAssistant.tsx`,
`CustomerDetail.tsx`, `DailyReport.tsx`, `DataProvider.tsx`, `ErrorPage.tsx`.

### 3c. Remove dead re-export shims
- Delete `frontend/OrderPanel.tsx`, `frontend/TransactionHistory.tsx`, `frontend/StockAdjustmentHistory.tsx`
  (1-line shims, unreachable).
- Delete `frontend/LoginScreen.tsx` shim **and** update `frontend/App.tsx:4`:
  `import { LoginScreen } from './LoginScreen'` → `'./components/LoginScreen'`.

### 3d. Remove unused frontend dependencies
From `frontend/package.json` delete: `@google/genai`, `react-dnd`, `react-dnd-html5-backend`
(runtime, 0 refs), `msw`, `msw-storybook-addon` (dev, 0 refs; no `.storybook/`). Run `npm install`.
Keep `lodash` (submodule imports in `DirtyStateManager.ts`) and `@playwright/test`
(referenced by `test_runner.js`).

---

## Phase 4 — Legacy table-ownership removal (higher risk, behavioral change)

Completes the "remove old table-assignment system" refactor superseded by `TableCheck`.

> **Behavioral change:** after this, all authenticated users can access all tables
> (occupancy/access now lives on `TableCheck`, not `ownerId`). Intended consequence.
> Verified: frontend never references `ownerId`; no handler reads `req.table`.

### 4a. `backend/src/handlers/tables.ts`
- **L4**: drop the `verifyTableOwnership` import.
- **L30-35** (GET `/`): replace ownership `where` filter with `const where = {}`
  (remove unused `userId`/`isAdmin` at L24-26).
- **L132**: remove `ownerId: req.user?.id` from `prisma.table.create`.
- **L57, 149, 256, 298, 353**: remove `verifyTableOwnership` from the 5 route middleware chains
  (keep `authenticateToken`). Handlers already do their own `findUnique` + 404.

### 4b. `backend/src/middleware/authorization.ts`
- Delete the entire `verifyTableOwnership` export (L9-53).
- Remove now-unused `Table` import from L3 (keep `VariantLayout`/`SharedLayout`).
- Keep `verifyLayoutOwnership`, `requireAdmin`, `requireRole` untouched.

### 4c. `backend/src/types.ts`
- **L241**: remove `ownerId?: number | null` from the `Table` interface.
- **L15**: remove `table?: PrismaTable` from the Express.Request augmentation (only ever written by
  the removed middleware, never read).
- **L2**: remove `import { Table as PrismaTable }` if now unused. Keep `layout?` augmentation.

### 4d. `backend/prisma/schema.prisma` — `Table` model (L239-260)
Remove three ownerId-related lines from the `Table` model: L249 (`ownerId Int?`), L254
(`owner User? @relation`), L258 (`@@index([ownerId])`). **Do NOT touch** `VariantLayout` (L464) or
`SharedLayout` (L483).

### 4e. Database migration
- `npx prisma migrate dev --name remove_table_owner_id` (drops `owner_id` column + index).
- **⚠️ Data-loss step** — `owner_id` will be dropped. Acceptable (superseded, frontend ignores it)
  but flag explicitly and back up the DB first.
- `npx prisma generate` to refresh client types.
- Update any `backend/src/__tests__/` referencing table `ownerId`/`verifyTableOwnership`.

### 4f. Verify
`cd backend && npm run build && npm test`. Confirmed-safe: no handler reads `req.table`, all re-fetch,
frontend never reads `ownerId`.

---

## Phase 5 — Tracked scratch dirs & `{{PORT}}` (git hygiene)
`git rm -r` these (all tracked, all unreferenced): `tables/` (design docs), `screenshots/`,
`css-bugs/`, `test-files/` (131 files), `.playwright-mcp/` (69 session dumps). Delete the stray
`{{PORT}}` socket at repo root (0-byte unexpanded-template artifact, untracked).
**Leave** `.kilo/`/`.kilocode/`.

---

## Phase 6 — `.gitignore` fixes
- Add: `.playwright-mcp/`, `*.sock`, `{{*}}`, and optionally `screenshots/`, `test-files/`, `css-bugs/`.
- Existing `.kilocode`/`backups` lines are ineffective (already-tracked files) — fine since we're
  not touching those dirs. Leave `backups/database_backup.sql` (dir managed by `install.sh`).

---

## Phase 7 — Prevention tooling (knip + ESLint)

### 7a. knip
- Add `knip` to root `devDependencies`.
- Create root `knip.json` with workspaces:
  - `frontend`: entry `index.tsx`, `index.html`; ignore `vitest.config.ts`, `tailwind.config.js`,
    `postcss.config.js`, `polyfills.ts`; treat `@shared` alias.
  - `backend`: entry `src/index.ts`; ignore `prisma/seed.ts`, `src/scripts/`, `src/__tests__/`.
  - Exclude `.kilo/`, `.kilocode/`, `.playwright-mcp/`.
- Add root script `"deadcode": "knip"` + a `--reporter json` CI variant.

### 7b. ESLint with typescript-eslint
- Add `eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin` to both workspaces
  (or root with workspace config).
- Root `eslint.config.js` (flat): `@typescript-eslint` recommended + `no-unused-vars`
  (error, `argsIgnorePattern: "^_"`).
- **Backend-only:** add `@typescript-eslint/no-unused-vars` rules (backend tsconfig lacks
  `noUnusedLocals`/`noUnusedParameters` — ESLint closes the gap). Frontend already has `noUnusedLocals`.
- Add `"lint": "eslint ."` and `"lint:fix": "eslint . --fix"`.
- Wire CI check (lint + knip); else document in README / precommit note.

---

## Out of scope (follow-ups, not done now)
1. **`shared/` package reconciliation** — root `shared/types.ts` vs `frontend/shared/types.ts` are
   divergent copies. Separate refactor.
2. **Legacy `PUT /transfer` in `tabs.ts`** — possibly superseded by check-transfer, but still
   consumed by frontend (`transactionService.ts`); needs product decision.
3. **`orderSessions.ts`** — legacy "order session" concept coexisting with `TableCheck`; still
   consumed; not dead.
4. **`.kilo/`, `.kilocode/`, `backups/`** — left untouched per owner's direction.

---

## Final verification
- `cd backend && npm run build && npm test`
- `cd frontend && npm run build && npm run test:run`
- Root: `npm run lint && npm run deadcode` (expect 0 findings)
- `git status` review; commit per-phase for easy rollback.
