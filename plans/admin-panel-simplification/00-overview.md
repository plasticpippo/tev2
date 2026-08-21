# Admin Panel Simplification — Overview

**Goal:** Make the admin panel simpler and more user-friendly: grouped navigation instead of a flat 21-item sidebar, one shared UI kit instead of 12 hand-copied modals and inconsistent tables, deep-linkable views, a real dashboard with quick actions, and a cleanup of dead code and unguarded backend write endpoints.

**Status:** Implemented (see "Implementation notes" at the bottom for deviations from the original plan).

## Decisions (confirmed with owner, 2026-08-21)

| Decision | Choice |
|---|---|
| Redesign depth | Navigation restructure **+ shared UI kit** (not a full re-architecture) |
| Menu structure | Sections + merge overlapping views: **21 items → 14 destinations** |
| New libraries | **Yes, minimal:** `react-router-dom@^6` (hash routing scoped to admin) + `recharts@^2` |
| Adjacent cleanup | **All of:** dead-code removal, backend admin-guard fixes, mobile experience pass |

## Current-state problems (from codebase analysis)

1. `frontend/components/AdminPanel.tsx` (374 lines) is a flat `switch` over **21 views**; sidebar has no labels, only invisible spacers; Users and Customers share the same icon.
2. **12 management pages** (`UserManagement`, `ProductManagement`, `CategoryManagement`, `TillManagement`, `StockItemManagement`, `TableManagement` ×2, `TaxRateManagement`, `InventoryManagement`, `CostManagementPanel`, `CustomerManagement`, `ReceiptManagement`) each hand-roll the identical modal shell (`fixed inset-0 bg-black ... <form>`).
3. **Three competing data-fetching styles:** prop-drilling from `GlobalDataContext` (fetches all 14 collections at startup), per-resource service modules, and raw `fetch` bypassing the service layer (`BackupSettings`, `AnalyticsPanel`, `EmailSettings`, `TransactionHistory`, `CustomerManagement`, `BusinessDaySettings`, `LogoUploader`).
4. **Inconsistent lists:** half the pages use real `<table>` elements, half use div-rows; shared `analytics/PaginationControls.tsx` is used by only one component; `CustomerManagement`/`ReceiptManagement` hand-roll their own pagination.
5. **Monoliths:** `BackupSettings.tsx` (1,302 lines, 38 `useState`), `ReceiptManagement.tsx` (1,110), `TableManagement.tsx` (980). Settings is a "modal" rendered as a page with vestigial `isOpen`/`onClose` props.
6. **Dead code:** zero-byte files, unused components, duplicate backup endpoint still called by the UI.
7. **Backend:** rooms/tables writes and customer deletes have no `requireAdmin` — a cashier JWT can delete tables. Role checks `'ADMIN' || 'Admin'` are duplicated inline in ~8 places.

## Target navigation (14 destinations, 8 labeled sections)

```
OVERVIEW
  Dashboard            #/                (enhanced: KPI cards + quick actions)
SALES
  Transactions         #/transactions
  Receipts             #/receipts        (keeps live pending-receipt badge)
  Activity Log         #/activity
  Daily Closings       #/daily-closings
REPORTS
  Analytics            #/analytics       (tabs: Sales | Profit | Consumption)
INVENTORY
  Inventory            #/inventory       (tabs: Stock | Adjustments | Costs | Counts | Variance | Audit)
CATALOG
  Products             #/products
  Categories           #/categories
PEOPLE
  Users                #/users
  Customers            #/customers
VENUE
  Tills                #/tills
  Tables & Rooms       #/tables
SETTINGS
  Settings             #/settings/:section  (left sub-nav: General | Business Day | Tax | Receipt | Email | Backup)
```

No functionality is removed — merged views become URL-addressable tabs (`#/inventory/counts`, `#/analytics/profit`).

## Phases (each independently shippable)

| Phase | Document | Content |
|---|---|---|
| 1 | `01-navigation-shell.md` | Dependencies, `admin/` folder, icons extraction, `navConfig.ts`, router-based `AdminPanel` rewrite |
| 2 | `02-hubs-and-settings.md` | `AdminTabs`, `AnalyticsView`, `InventoryView`, `SettingsView` (replaces `SettingsModal`) |
| 3 | `03-ui-kit-form-modals.md` | `FormModal`, `FormField`, `PageHeader`, `EmptyState` + migration of the 12 modals |
| 4 | `04-datatable-pagination.md` | `DataTable` (responsive: table ≥ md, cards < md), `usePaginatedList` hook |
| 5 | `05-dashboard-and-charts.md` | Dashboard KPIs + quick actions, recharts migration of all charts |
| 6 | `06-cleanup-and-backend-guards.md` | Dead code deletion, `BackupSettings` split, backend `requireAdmin` fixes, role-check normalization |
| 7 | `07-i18n-testing-rollout.md` | New i18n keys (en/it), unit tests, verification commands, QA checklist |

## New files summary

```
frontend/components/admin/           <- new admin shell
  AdminPanel.tsx                     (rewritten: HashRouter + sidebar + <Routes>)
  navConfig.ts                       (sections/items config)
  icons.tsx                          (SVG icons extracted from old AdminPanel)
  views/
    DashboardView.tsx  AnalyticsView.tsx  InventoryView.tsx  SettingsView.tsx
frontend/components/ui/              <- new shared primitives
  FormModal.tsx  FormField.tsx  PageHeader.tsx  DataTable.tsx  EmptyState.tsx  AdminTabs.tsx
frontend/hooks/
  usePaginatedList.ts
frontend/components/settings/backup/ <- BackupSettings (1,302 lines) split
  useBackup.ts  LocalBackupSection.tsx  CloudBackupSection.tsx
  BackupScheduleSection.tsx  RestoreSection.tsx
```

Existing page components (`ProductManagement.tsx`, `UserManagement.tsx`, ...) **stay where they are** — no mass file moves; they are migrated internally in phases 3-4.

## Explicitly out of scope

- No migration of the global prop-drilling data layer for small collections (products/users/tills keep receiving props — `GlobalDataContext` stays).
- No backend API redesign, no light theme, no new languages, no removal of any admin functionality.
- No new state-management library (no react-query/redux/zustand) — repo convention is Context + hooks.

## Verification baseline (after every phase)

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
cd ../backend && npm test
```

## Implementation notes (deviations discovered during work)

1. **KPI cards:** 3 cards (transactions today, open tabs, out-of-stock items) instead of the planned 4 — `TotalSalesTicker` already displays today's sales prominently directly below, and `StockItem` has no `reorderPoint` field, so "low stock" became "out of stock" (`quantity <= 0`).
2. **`PUT /api/tables/:id/status` left authenticate-only:** it has no frontend callers today but is a plausible cashier service action (occupied/free); only structural writes were guarded.
3. **`AvailableProductsPanel`, `CategoryTabs`, `src/components/layout/*` were NOT deleted** — verification showed they are used by `ProductGridLayout` (live POS grid). The dead-code list in `06` was pruned accordingly.
4. **`CustomerForm` internals untouched** — it is also used by `CustomerSelectionModal` (POS checkout); only the modal shell around it in `CustomerManagement` was migrated.
5. **Backend integration tests** must run with `DATABASE_URL` pointing at the host-exposed postgres (`localhost:5432`), not the docker-internal hostname.
6. Frontend test suite has **56 pre-existing failures on master** (missing providers in tests) — baseline was verified identical before/after via git-stash comparison. After this work: 53 failed | 121 passed — the delta is fully explained by the 27 new passing tests (ui-primitives, usePaginatedList, navConfig) and the deletion of the dead `expandedTopSellingProducts.test.tsx` (19 tests, 3 of them failing). The same 5 files fail identically on pristine master.
7. **BackupSettings split** landed with a slightly different file set than planned: `components/settings/backup/` contains `index.tsx` (composition root), `useBackup.ts` (shared state + `useJobPoller`), `JobProgress.tsx` (shared Spinner/job output panel), `LocalBackupSection.tsx`, `CloudSetupSection.tsx`, `CloudBackupSection.tsx` (embeds `BackupScheduleSection`), `BackupScheduleSection.tsx` and `RestoreSection.tsx` (exports both `RestoreFileSection` and `CloudRestoreSection`). All HTTP calls moved to `services/backupService.ts`; JSON endpoints use `makeApiRequest`, while the local-backup download (binary stream, >10 s) and restore-file upload (multipart) intentionally keep raw `fetch`. The legacy duplicate `POST /api/settings/backup` route was deleted from `backend/src/handlers/settings.ts` — the database-only download now uses the identical `POST /api/backup/local`.
8. **ESLint note:** this repo's flat config does not load the react-hooks plugin, so `// eslint-disable-next-line react-hooks/exhaustive-deps` comments are themselves errors — the `?new=1` effects in User/ProductManagement carry no disable comment.
9. `ErrorMessage` is a default export; `ui/DataTable.tsx` imports it accordingly (a named import passes `tsc` but breaks the Rollup build).
