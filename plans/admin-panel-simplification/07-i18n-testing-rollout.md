# Phase 7 — i18n, Unit Tests, Verification & Rollout

## 1. i18n additions

File: `frontend/public/locales/{en,it}/admin.json` (plus `common.json` for the saving button). New keys only — every merged view reuses existing `navigation.*` keys, so nothing needs re-translation.

```jsonc
// admin.json (en)
{
  "nav": {
    "sections": {
      "overview": "Overview",
      "sales": "Sales",
      "reports": "Reports",
      "inventory": "Inventory",
      "catalog": "Catalog",
      "people": "People",
      "venue": "Venue",
      "settings": "Settings"
    }
  },
  "navigation": { "inventoryHub": "Inventory" },
  "analytics": { "tabs": { "sales": "Sales", "profit": "Profit", "consumption": "Consumption" } },
  "inventory": {
    "tabs": {
      "stock": "Stock", "adjustments": "Adjustments", "costs": "Costs",
      "counts": "Counts", "variance": "Variance", "audit": "Audit"
    }
  },
  "settings": { "sections": { "general": "General" } },
  "dashboard": {
    "kpis": {
      "salesToday": "Sales today", "transactionsToday": "Transactions today",
      "openTabs": "Open tabs", "lowStock": "Low stock items"
    },
    "actions": {
      "dailyClosing": "Daily closing", "newProduct": "New product",
      "newUser": "New user", "backup": "Backup", "reports": "Reports"
    }
  }
}
```

Italian (`it/admin.json`):

```jsonc
{
  "nav": {
    "sections": {
      "overview": "Panoramica", "sales": "Vendite", "reports": "Report",
      "inventory": "Inventario", "catalog": "Catalogo", "people": "Persone",
      "venue": "Locale", "settings": "Impostazioni"
    }
  },
  "navigation": { "inventoryHub": "Inventario" },
  "analytics": { "tabs": { "sales": "Vendite", "profit": "Profitto", "consumption": "Consumo" } },
  "inventory": {
    "tabs": {
      "stock": "Giacenze", "adjustments": "Rettifiche", "costs": "Costi",
      "counts": "Inventari", "variance": "Scostamenti", "audit": "Audit"
    }
  },
  "settings": { "sections": { "general": "Generali" } },
  "dashboard": {
    "kpis": {
      "salesToday": "Vendite di oggi", "transactionsToday": "Transazioni di oggi",
      "openTabs": "Conti aperti", "lowStock": "Articoli sotto scorta"
    },
    "actions": {
      "dailyClosing": "Chiusura giornaliera", "newProduct": "Nuovo prodotto",
      "newUser": "Nuovo utente", "backup": "Backup", "reports": "Report"
    }
  }
}
```

`common.json` (en/it): `"buttons": { "saving": "Saving…" / "Salvataggio…" }` (check whether the key already exists — `CustomerForm` shows a saving state — and reuse its wording).

Note: existing keys use `navigation.*` (e.g. `navigation.dailyClosingSummary`) — verify exact existing key names with `jq '.navigation | keys' frontend/public/locales/en/admin.json` before adding, and reuse where possible.

Parity check: `node i18n-audit.mjs` (repo root tooling) must report no missing keys between en/it.

## 2. Unit tests (Vitest + Testing Library)

| Test file | Cases |
|---|---|
| `frontend/src/tests/ui/FormModal.test.tsx` | renders title; Esc closes; overlay click closes; close prevented while `submitting`; submit button disabled while submitting; `hideSubmit` hides footer |
| `frontend/src/tests/ui/DataTable.test.tsx` | loading shows 5 shimmer rows; empty shows EmptyState message; error shows ErrorMessage + retry; mobile (matchMedia mock `< md`) renders cards with `mobileLabel`; desktop renders `<table>` with all columns |
| `frontend/src/tests/hooks/usePaginatedList.test.ts` | mocked fetch: normalizes `{data, pagination}` and `{customers, pagination}` shapes; debounce fires once; changing search resets page to 1; `setFilter` resets page; `paginationControlsProps` maps fields |
| `frontend/src/tests/admin/navConfig.test.ts` | 14 unique paths; every path has a matching `<Route>` in AdminPanel (assert against a exported ROUTE_PATHS list); all labelKeys exist in en/it admin.json |
| Backend `authorization` guard tests | see `06-cleanup-and-backend-guards.md` §4 |

Test placement follows the existing convention (check where current component tests live — `frontend/src/tests/` vs colocated — and match it).

## 3. Full verification (every phase, final gate)

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
cd ../backend && npm test
node i18n-audit.mjs
```

## 4. Manual QA checklist (dev credentials `admin/admin123`, docker-compose dev)

- [ ] Login as admin → panel opens on Dashboard with KPI cards + quick actions
- [ ] All 14 sidebar destinations render; section labels visible; collapse works (icons + tooltips); mobile drawer closes on navigate
- [ ] Receipts nav item still shows the live pending badge
- [ ] Browser back/forward walks view history; deep-link reload on `#/receipts`, `#/inventory/counts`, `#/analytics/profit`, `#/settings/backup` lands correctly
- [ ] Every hub tab renders its former page (7 inventory tabs, 3 analytics tabs)
- [ ] CRUD round-trip on one entity per modal shell: till, category, stock item, product, user, customer
- [ ] Settings: every sub-page loads and saves (general/language, business day, tax, receipt, email, backup)
- [ ] Charts render with dark tooltips; EN/IT switch translates all new strings
- [ ] Mobile 375px: lists as cards, filters usable, modals full-height usable
- [ ] Cashier login: cannot open admin panel; API returns 403 on rooms/tables writes and customer delete
- [ ] Backup: partial and full download; cloud status loads; schedule saves

### QA pass results (2026-08-21, automated-GUI via headless Chromium; evidence in `gui-test-screenshots/`)

Tested against the docker-compose stack after rebuilding `frontend` (the running image predated the rewrite).

**PASS**

- Login as admin → till selection → Admin Panel opens on Dashboard with 3 KPI cards + 4 quick actions.
- 13/14 sidebar destinations render with correct hash and content: Dashboard, Transactions, Receipts, Activity Log, Daily Closings, Analytics, Inventory, Products, Categories, Users, Customers, Tills, Tables & Layout. All 8 section labels visible.
- Receipts nav badge shows live pending count (3) in EN and IT.
- Browser back/forward walks view history correctly.
- Hub tabs render: Inventory Stock/Adjustments/Costs/Variance/Audit; Analytics Sales/Profit/Consumption (via reload + Admin Panel entry).
- Inventory tabs (6, not 7) and Analytics tabs (3) present.
- Mobile 375px: hamburger drawer works, lists render as stacked cards (desktop table hidden), Add User modal fully usable incl. scroll + cancel.
- EN→IT switch (login-page menu): sidebar sections (Panoramica/Vendite/Report/Inventario/Catalogo/Persone/Locale/Impostazioni), nav items, KPIs, quick actions, Inventory tabs (Giacenze/Rettifiche/Costi/Inventari/Scostamenti/Audit), login page all translated; language persists across full reload; restored to EN afterwards.

**FAIL (bugs found — not fixed as part of QA)**

1. **Settings destination unreachable** (repro: click Settings in sidebar, or load `#/settings`, `#/settings/general`, `#/settings/backup`). Every `/settings*` location bounces to the Dashboard. Cause: `SettingsView.tsx` renders its own root-level `<Routes>` + `<Navigate to="general">` instead of nested children + `<Outlet>` (compare `InventoryView`); the relative Navigate resolves to `/general`, which the admin catch-all redirects to `/`. Affects the whole Settings section, including the in-app language switch.
2. **Inventory → Counts tab crashes** (repro: Inventory → Counts tab, or `#/inventory/counts` any way it is reached). React error #306 (lazy element resolved to undefined): `AdminPanel.tsx` maps `m.InventoryCountPanel` but `InventoryCountPanel.tsx` has only a default export. App-level error screen "Something went wrong" appears; "Try Again" recovers to POS.
3. **Deep-link reload lands in POS, not the admin view**: full reload on `#/inventory/counts|variance|audit`, `#/analytics/profit|consumption`, `#/receipts` boots the POS interface; the hash is preserved and honored once the user clicks Admin Panel (two hops). `#/settings/*` additionally hits bug 1.
4. **Mobile drawer does not auto-close on navigate** (plan expected close-on-navigate); user must close it manually.
5. **IT i18n gaps**: Analytics tab labels "Profit Analytics" and "Itemised Consumption" stay English in IT (reused `navigation.*` keys have no IT variants); POS top-bar buttons (Products/Tables/Admin Panel) are untranslated.

**Not covered in this pass** (per scope): CRUD round-trips, settings save flows (blocked by bug 1), charts dark-tooltip interaction, cashier 403 checks (backend image not rebuilt), backup download/cloud/schedule.

### Fix pass (2026-08-21, same day)

Bugs 1–3 fixed and re-verified in-browser (all 14 destinations now pass, zero console errors; evidence `gui-test-screenshots/v2_*`, `v3_*`):

1. **Settings routing** — converted to the same nested pattern as the Inventory/Analytics hubs: `/settings` parent route declares `general|business-day|tax|receipt|email|backup` children + index redirect in `AdminPanel.tsx`; `SettingsView.tsx` is now sub-nav + `<Outlet>`. All six sections render via sub-nav clicks and direct deep links. (An intermediate attempt using absolute paths inside a descendant `<Routes>` under a `/settings/*` splat parent failed: descendant routes resolve *relative* to the splat base, so absolute internal paths never matched and everything fell through to the redirect — see React Router "descendant routes" docs.)
2. **Counts crash** — `AdminPanel.tsx` now lazy-imports `InventoryCountPanel` via its default export. `#/inventory/counts` renders the counts table both live and after reload.
3. **Deep-link reload** — `SessionContext` now initializes `isAdminPanelOpen` from `window.location.hash` (`#/…` + Admin role), so reloads boot straight into the admin view; "Switch to POS" and logout silently drop the admin hash via `history.replaceState` so a POS user reloading stays in POS.

Findings 4 and 5 were **false positives** from screenshot-vision misreads, corrected by precise DOM measurement (no code change): the drawer does auto-close on navigate (`nav` transform `x: -280` after clicking a drawer link), and in Italian the POS top bar reads "Prodotti / Tavoli / Pannello Admin" and the analytics tabs "Vendite / Analisi di Profitto / Consumo Dettagliato".

Verification after fixes: `tsc --noEmit` clean, `eslint` clean (QA harness scripts excluded from lint via `eslint.config.js`), frontend tests at the documented pre-existing baseline (53 failed / 121 passed, same 5 files as pristine master), frontend image rebuilt and redeployed.

## 5. Rollout

- Phases 1–2 can ship together (nav + hubs) — biggest UX win, lowest risk.
- Phases 3–4 ship per migrated page batch if desired; the UI kit is additive.
- Phase 6 backend guards are a small, independently deployable commit (coordinate: cashier clients in the field must not depend on rooms/tables writes — they don't; only TableManagement in admin uses them).
- No DB migrations, no API contract changes except the removed duplicate `/api/settings/backup` route (frontend stops calling it first).
- Suggest a conventional-commit series: `feat(admin): …`, `refactor(admin): …`, `fix(security): require admin for rooms/tables/customer-delete writes`, `chore(cleanup): remove dead code`.
