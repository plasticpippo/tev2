# Phase 6 — Cleanup: Dead Code, BackupSettings Split, Backend Guards

**Outcome:** Dead code deleted (verified before each deletion), the 1,302-line `BackupSettings` split into manageable sections with a real service module, unguarded backend write endpoints get `requireAdmin`, and the duplicated `'ADMIN' || 'Admin'` checks collapse into one helper.

## 1. Frontend dead code (verify each with `npx knip` + `git grep <name>` before deleting)

Delete:

| File | Evidence |
|---|---|
| `frontend/components/IngredientManagement.tsx` | 0 bytes, unimported |
| `frontend/components/dashboard/LiveSalesFeed.tsx` | 0 bytes, unimported |
| `frontend/components/HelpSystem.tsx` | 158 lines, imported by nothing |
| `frontend/components/ExpandedTopSellingProducts.tsx` (+ its test) | only imported by its test |
| `frontend/src/components/POSWithLayoutDemo.tsx` | demo, unimported |
| `frontend/services/geminiService.ts` | placeholder comment only |
| `frontend/services/tokenRefresh.ts` | placeholder comment only |
| `frontend/components/AvailableProductsPanel.tsx`, `CategoryTabs.tsx`, `frontend/src/components/layout/*` | only used among themselves in the `src/` island — delete only if knip confirms |

Also remove `geminiService`/`tokenRefresh` re-exports from `frontend/services/apiService.ts` (the backward-compat barrel). Backend dead code items are catalogued in `docs/dead-code-report.md` (1-line `handlers/ingredients.ts`, `middleware/responseSanitizer.ts`, `utils/layoutValidation.ts`, `utils/costConversion.ts`) — delete the ones that report confirms, running backend tests after.

## 2. Backup endpoint unification

`BackupSettings.tsx:252` currently calls the **legacy** `/api/settings/backup` for partial backups and `/api/backup/local/full` for full ones:

```ts
const endpoint = isFull ? '/api/backup/local/full' : '/api/settings/backup';  // ← remove this duality
```

Steps:
1. Create `frontend/services/backupService.ts` wrapping all backup endpoints (`/api/backup/local`, `/api/backup/local/full`, cloud endpoints, schedule, jobs) via `makeApiRequest` from `apiBase.ts` — kills the last raw-`fetch`-with-manual-error-handling block in settings.
2. Point `BackupSettings` at the service: partial → `POST /api/backup/local`, full → `POST /api/backup/local/full`.
3. `git grep -n "settings/backup"` (also check `install.sh`) — once no caller remains, delete the duplicate route `POST /api/settings/backup` in `backend/src/handlers/settings.ts` (~line 517).

## 3. `BackupSettings.tsx` split (1,302 lines → 4 sections + 1 hook)

```
frontend/components/settings/backup/
  useBackup.ts                  shared state: cloud status, jobs, schedule, per-section loading/error/success
  LocalBackupSection.tsx        download local backup (partial/full)
  CloudBackupSection.tsx        MEGA login/logout, backup list, jobs, cloud restore
  BackupScheduleSection.tsx     schedule + backup settings CRUD
  RestoreSection.tsx            upload-restore + local restore
  BackupSettings.tsx            thin composition of the four sections
```

The 38 `useState` hooks collapse into `useBackup.ts` (per-section state objects). Each section is independently testable. `SettingsView` imports from the new location (path already planned in Phase 2 as `settings/backup/BackupSettings`).

## 4. Backend guard fixes

```ts
// backend/src/handlers/rooms.ts
import { requireAdmin } from '../middleware/authorization';

roomsRouter.post('/',      authenticateToken, requireAdmin, async (req, res) => { /* unchanged */ });
roomsRouter.put('/:id',    authenticateToken, requireAdmin, async (req, res) => { /* unchanged */ });
roomsRouter.delete('/:id', authenticateToken, requireAdmin, async (req, res) => { /* unchanged */ });

// backend/src/handlers/tables.ts — same for:
//   POST '/', PUT '/:id', DELETE '/:id', PUT '/:id/position'
// PUT '/:id/status' stays authenticate-only — git grep its callers first;
// cashiers may set table occupied/free during service (floor-plan interaction).

// backend/src/handlers/customerHandler.ts:
customersRouter.delete('/:id', authenticateToken, requireAdmin, async (req, res) => { /* unchanged */ });
// POST '/', PUT '/:id', PATCH '/:id/toggle-status' deliberately stay cashier-accessible:
// cashiers create/select customers at checkout via CustomerSelectionModal (intended behavior).
```

### Role-check normalization

Add to `backend/src/middleware/authorization.ts`:

```ts
export const isAdminRole = (role: string | undefined): boolean =>
  role === 'ADMIN' || role === 'Admin';
```

Use it inside `requireAdmin`/`requireRole` and replace the ~8 duplicated inline checks (`handlers/users.ts:127,357,394`, `handlers/receiptHandler.ts:52,161`, `handlers/layouts.ts:182`, `services/businessDayScheduler.ts:242`, …). Behavior identical, single source of truth.

### New Jest tests (`backend/src/__tests__/` or alongside existing suites)

- Cashier JWT → 403 on `POST /api/rooms`, `PUT /api/rooms/:id`, `DELETE /api/rooms/:id`
- Cashier JWT → 403 on `POST /api/tables`, `PUT /api/tables/:id`, `DELETE /api/tables/:id`
- Cashier JWT → 403 on `DELETE /api/customers/:id`
- Cashier JWT → 200 on `POST /api/customers` and `PATCH /api/customers/:id/toggle-status` (regression guard for intended access)
- Admin JWT → all of the above succeed

## 5. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
cd ../backend && npm test
npx knip   # from repo root — confirm zero new unused exports
```
Manual: backup partial + full both download; cloud status still loads; schedule saves; cashier login cannot reach rooms/tables writes (403 rendered as error banner, not crash).
