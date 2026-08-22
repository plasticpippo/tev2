# Tables Feature UX Simplification Plan

**Date:** 2026-08-21
**Status:** Proposed (decisions confirmed with owner)
**Scope:** Frontend (POS + admin) with supporting backend changes. **No DB migration.**

---

## Decisions (confirmed)

| Question | Decision |
|---|---|
| Tabs vs table checks | **One surface** — keep both backend entities, merge into a single "open orders" UI. No migration. |
| `reserved` / `unavailable` statuses | **Make them work** — sticky manual statuses, quick toggle on the floor plan, recompute respects them. |
| Target devices | **Touch tablets + phone-size screens first.** Desktop works but is not the design driver. |
| Admin layout editor | **Canvas-first with an "advanced" toggle** for numeric X/Y/W/H. |

## Goals

1. A waiter can answer "which table needs attention, and for how much?" from across the room — without clicking anything.
2. Every table-service action is ≤ 2 taps from the floor plan: start order, add items, request bill, pay, move.
3. The cart is **always visible** next to the floor plan.
4. Creating/moving/resizing a table never requires typing a number (unless the user opts into "advanced").
5. Tab (bar bill) and table check are presented as the same concept — an "open order" — in one surface.

## Non-goals

- No `tabs` → `table_checks` entity migration (revisit later if the unified UI settles well).
- No WebSocket realtime (a light polling/summary endpoint is an optional Phase 5).
- No change to the payment engine; we reuse the existing atomic `process-payment` with `activeTabId` / `activeTableCheckId`.

---

## Phase 1 — POS floor plan becomes the table-service home

### 1.1 Keep the cart visible next to the floor plan

**File:** `frontend/components/MainPOSInterface.tsx`

Today the `posView === 'tables'` branch replaces the whole `<main>` including `OrderPanel` (`MainPOSInterface.tsx:161-176`). Restructure so the tables view mirrors the grid view: floor plan on the left, cart on the right on ≥md screens; on phones, reuse the existing bottom tab bar (Tables | Cart).

```tsx
posView === 'tables' ? (
  <>
    {/* Tablet/desktop: floor plan + persistent cart */}
    <div className="hidden md:flex flex-row h-full w-full gap-4 min-h-0">
      <div className="flex-1 min-w-0 h-full overflow-hidden">
        <FloorPlanView
          tables={appData.tables}
          rooms={appData.rooms}
          tableChecks={appData.tableChecks}
          tabs={appData.tabs}
          activeTableCheck={activeTableCheck}
          currentUserRole={currentUser.role}
          onPayCheck={handlePayCheck}
          /* ...existing handlers unchanged... */
        />
      </div>
      <div className="w-80 lg:w-96 h-full flex-shrink-0">
        <OrderPanel
          orderItems={orderItems}
          user={currentUser}
          onUpdateQuantity={handleUpdateQuantity}
          onClearOrder={() => clearOrder(true)}
          onPayment={() => setIsPaymentModalOpen(true)}
          onOpenTabs={() => openBarSection()}
          onLogout={handleLogout}
          activeTab={activeTab}
          onSaveTab={handleSaveTab}
          activeTableCheck={activeTableCheck}
          onSaveCheck={handleSaveCheck}
        />
      </div>
    </div>

    {/* Phone: bottom tabs switch between floor plan and cart */}
    <div className="flex md:hidden flex-col h-full min-h-0">
      {activeMobileTab === 'cart' ? (
        <div className="flex-1 min-h-0"><OrderPanel /* same props as above */ /></div>
      ) : (
        <div className="flex-1 min-h-0 overflow-hidden"><FloorPlanView /* same props */ /></div>
      )}
      {/* reuse the existing bottom tab bar; first button label switches with posView */}
    </div>
  </>
) : ( /* existing grid branch unchanged */ )
```

The existing `activeMobileTab` state already implements Grid|Cart for the grid view; reuse it here with the first button labelled by `posView` ("Products" vs "Tables").

### 1.2 Glanceable chips: money, time, state

**File:** `frontend/components/floorplan/FloorPlanView.tsx`

`TableCheck.createdAt` is already returned by `GET /api/table-checks` and present in `shared/types.ts`, so totals and seating time are pure client-side computation. Replace the current "name + count" chip:

```tsx
const tableInfo = useMemo(() => {
  const map = new Map<string, {
    checks: TableCheck[]; total: number; seatedMin: number | null; billRequested: boolean;
  }>();
  tableChecks.forEach(c => {
    if (c.status === 'paid') return;
    const info = map.get(c.tableId) ?? { checks: [], total: 0, seatedMin: null, billRequested: false };
    info.checks.push(c);
    info.total += c.items.reduce((s, i) => s + i.price * i.quantity, 0);
    info.seatedMin = Math.min(
      info.seatedMin ?? Infinity,
      Math.floor((Date.now() - new Date(c.createdAt).getTime()) / 60000)
    );
    info.billRequested ||= c.status === 'bill_requested';
    map.set(c.tableId, info);
  });
  return map;
}, [tableChecks]);
```

Chip render (inside the canvas map):

```tsx
const info = tableInfo.get(table.id);
const needsAttention = !!info?.billRequested;

<button
  onClick={() => setSelectedTableId(table.id)}
  style={{ left: table.x, top: table.y, width: table.width || 100, height: table.height || 100 }}
  className={`absolute rounded-2xl flex flex-col items-center justify-center gap-0.5
    text-white font-bold border-4 touch-manipulation select-none transition z-10
    ${STATUS_COLOR[table.status]}
    ${isSelected ? 'ring-4 ring-amber-400 ring-offset-2 ring-offset-slate-800' : ''}
    ${needsAttention ? 'animate-pulse' : ''}`}
>
  <span className="text-sm leading-none px-1 truncate max-w-full">{table.name}</span>
  {info && info.checks.length > 0 && (
    <>
      <span className="text-xs font-extrabold">€{info.total.toFixed(0)}</span>
      <span className="text-[10px] opacity-90">
        {info.checks.length > 1 && `${info.checks.length}·`}{info.seatedMin}′
      </span>
    </>
  )}
</button>
```

Note: chips now honor `table.width/height` (default 100 from the schema), so the admin editor's sizes become meaningful. Minimum render size clamp: `Math.max(table.width || 100, 56)`.

Refresh seated time once a minute:

```tsx
const [, forceTick] = useState(0);
useEffect(() => {
  const id = setInterval(() => forceTick(n => n + 1), 60_000);
  return () => clearInterval(id);
}, []);
```

**Phone behavior:** `FloorPlanView` is currently `lg:flex-row` with the panel stacked below a 420px-min canvas — on a phone the detail panel lands off-screen. Change the panel container to a bottom sheet on small screens:

```tsx
{/* Detail panel: side column on lg, bottom sheet on phones */}
<div className="lg:w-96 lg:flex-shrink-0 lg:h-auto fixed inset-x-0 bottom-0 z-20 max-h-[70vh]
                rounded-t-2xl lg:rounded-lg shadow-2xl lg:static lg:max-h-none
                ${selectedTable ? '' : 'hidden'}">
  <TableDetailPanel /* ... */ />
</div>
```

### 1.3 Smart detail panel + inline Pay

**File:** `frontend/components/floorplan/TableDetailPanel.tsx`

Rework so a free table offers one huge primary action, and each check card exposes **Pay** directly. Paying = load check into cart + open the existing payment modal — `PaymentContext` already sends `activeTableCheckId`, and `process-payment` already deletes the check and frees the table atomically.

New handler, wired in `MainPOSInterface` (it already has access to everything needed; avoids new cross-context dependencies):

```tsx
// MainPOSInterface.tsx (or the AppContext composition file)
const handlePayCheck = async (checkId: string) => {
  await handleLoadCheck(checkId);
  setIsPaymentModalOpen(true);
};

const handlePayTab = async (tabId: number) => {
  await handleLoadTab(tabId);
  setIsPaymentModalOpen(true);
};
```

Free table state in the panel:

```tsx
{openChecks.length === 0 && table.status !== 'unavailable' ? (
  <button
    onClick={() => onCreateCheck(table.id)}   // server already auto-names "Check N+1"
    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold
               text-lg py-5 rounded-xl transition min-h-14"
  >
    {t('pos:floorPanel.startOrder')}
  </button>
) : openChecks.length === 0 ? (
  <p className="text-slate-400 text-sm py-4 text-center">
    {t('pos:floorPanel.outOfServiceHint')}
  </p>
) : (
  /* "Open another check" as a small secondary button, not the hero */
  <button onClick={() => onCreateCheck(table.id)} className="...secondary styles...">
    + {t('pos:floorPanel.openAnotherCheck')}
  </button>
)}
```

Check card actions — one primary + three secondary, always the same shape (no conditional mystery buttons):

```tsx
<div className="flex flex-wrap gap-2 mt-2">
  <button onClick={() => onPayCheck(check.id)}
    className="bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold px-4 py-2 rounded-lg text-sm min-h-11">
    {t('pos:floorPanel.pay')}  €{checkTotal(check.items).toFixed(2)}
  </button>
  <button onClick={() => onAddToCheck(check.id)}
    className="bg-emerald-700 hover:bg-emerald-600 text-white px-3 py-2 rounded-lg text-sm min-h-11">
    {t('pos:floorPanel.addCart')}
  </button>
  {check.status === 'open' && (
    <button onClick={() => onRequestBill(check.id)}
      className="bg-yellow-600 hover:bg-yellow-500 text-black px-3 py-2 rounded-lg text-sm min-h-11">
      {t('pos:floorPanel.requestBill')}
    </button>
  )}
  {check.items.length > 0 && (
    <button onClick={() => setTransferSourceCheck(check)}
      className="bg-purple-700 hover:bg-purple-600 text-white px-3 py-2 rounded-lg text-sm min-h-11">
      {t('pos:floorPanel.move')}
    </button>
  )}
</div>
```

Card header gains seating time (same `createdAt` math as the chip) and keeps Load as a small text link ("Edit items" → loads into cart; the cart is now visible right beside the panel).

---

## Phase 2 — One surface: bar tabs join the floor plan

### 2.1 "Bar" section in the floor plan

**File:** `frontend/components/floorplan/FloorPlanView.tsx` (+ new `BarTabsView.tsx`)

Add a trailing pseudo-room button to the room tab row. When active, the canvas area shows open tab cards instead of positioned tables:

```tsx
type Section = { kind: 'room'; id: string } | { kind: 'bar' };
const [section, setSection] = useState<Section>(
  rooms[0] ? { kind: 'room', id: rooms[0].id } : { kind: 'bar' }
);

<div className="flex flex-wrap gap-2 mb-3">
  {rooms.map(room => (
    <button key={room.id} onClick={() => setSection({ kind: 'room', id: room.id })} className={...}>
      {room.name}
    </button>
  ))}
  {tabs.length > 0 && (
    <button onClick={() => setSection({ kind: 'bar' })} className={...}>
      {t('pos:floorPlan.barTabs')} · {tabs.length}
    </button>
  )}
</div>
```

`BarTabsView` renders one card per open tab with the exact same card anatomy as a check (name, € total, minutes since `createdAt`) and the same four actions: **Pay / Add items / Move / Close** — wired to `handlePayTab`, `handleAddToTab`, the unified move modal, and `handleCloseTab`. A single "Open new tab" button at the top needs **zero typing** (see 2.2).

### 2.2 Auto-numbered tabs (backend)

**File:** `backend/src/handlers/tabs.ts` (POST)

Today `name` is required and hand-typed against a UNIQUE constraint — collision errors on a touch keyboard. Make `name` optional and generate the next free number server-side (same UX checks already enjoy):

```ts
// POST /api/rooms... in handlers/tabs.ts
async function generateNextTabName(): Promise<string> {
  const existing = await prisma.tab.findMany({ select: { name: true } });
  const used = new Set(existing.map(t => t.name.trim().toLowerCase()));
  let n = existing.length + 1;
  while (used.has(`tab ${n}`)) n++;
  return `Tab ${n}`;
}

// in the POST handler, replace the required-name check:
const rawName = typeof req.body.name === 'string' ? req.body.name.trim() : '';
const name = rawName.length > 0 ? rawName : await generateNextTabName();
// existing case-insensitive duplicate check stays (it now only fires for user-typed names)
```

The UI still allows renaming inline later (rename = `PUT /api/tabs/:id` with the new name; duplicate-name error surfaces as a toast).

### 2.3 One shared "Move items" modal

**Files:** new `frontend/components/floorplan/MoveItemsModal.tsx`; delete `CheckTransferModal.tsx` and `TransferItemsModal.tsx` after migration.

Both current modals are near-duplicates with different confirm steps (one has a redundant "Confirm name" button). Replace with a single component:

```tsx
interface MoveItemsModalProps {
  isOpen: boolean;
  onClose: () => void;
  source: { kind: 'check' | 'tab'; id: string | number; name: string; items: OrderItem[] };
  tabs: Tab[];
  tableChecks: TableCheck[];   // non-paid, excluding source
  tables: Table[];
  onConfirm: (
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
}
```

Body, top to bottom:
1. Quantity steppers (`- qty +`) per line — reuse the existing stepper markup from `CheckTransferModal.tsx:126-167`.
2. Destination picker grouped into two labelled sections: **Open tabs** (tiles: name + €) and **Tables** (one tile per open check: `Table 5 · Check 2 · €23`).
3. A "+ New tab" tile that **auto-names via the server** (no input shown). Optional inline "rename" input appears only after selecting it, empty by default.
4. One confirm button: `Move 3 items → Tab 7`. When disabled, show the reason as helper text under the button (e.g. "Select a destination" / "Choose at least one item") instead of a silently disabled button.

All destinations route through the existing version-guarded `PUT /api/table-checks/transfer`, which already supports check↔tab in every direction and auto-names new tabs (`newName` optional after 2.2). **Mark `PUT /api/tabs/transfer` as deprecated** (keep responding during a release cycle):

```ts
// backend/src/handlers/tabs.ts
router.put('/transfer', (req, res, next) => {
  logWarn('PUT /api/tabs/transfer is deprecated; use PUT /api/table-checks/transfer');
  next(); // existing handler unchanged for now
});
```

### 2.4 Retire the TabManager modal flow

**Files:** `frontend/components/OrderPanel.tsx`, `frontend/components/MainPOSInterface.tsx`

- The "Tabs" button in `OrderPanel` no longer opens `TabManager`; it switches `posView` to `'tables'` and selects the Bar section (expose a tiny setter through `UIStateContext`, e.g. `floorPlanSection` + `setFloorPlanSection`, so `OrderPanel` doesn't need new prop drilling).
- Delete `TabManager.tsx` and `TransferItemsModal.tsx` and their now-dead i18n keys once the Bar section covers: create (1 tap), add cart, load, pay, move, close.

---

## Phase 3 — Statuses that stick (reserved / unavailable)

### 3.1 Backend: recompute respects manual statuses

**File:** `backend/src/utils/tableStatus.ts` — `recomputeTableStatus`

Current behavior writes the aggregate unconditionally, so any manual `reserved`/`unavailable` is silently reset. New semantics:

- **Occupying checks always win** (`occupied` / `bill_requested`).
- **`unavailable` (out of service) is sticky** — it survives the table emptying.
- **`reserved` holds only a check-free table** — seating guests consumes it (when the last check closes the table returns to `available`, not `reserved`).

```ts
export async function recomputeTableStatus(tx: any, tableId: string): Promise<void> {
  const checks = await tx.tableCheck.findMany({
    where: { tableId },
    select: { status: true },
  });

  const table = await tx.table.findUnique({
    where: { id: tableId },
    select: { status: true },
  });
  if (!table) throw new Error('Table not found');

  const aggregate = aggregateTableStatus(checks.map(c => c.status as CheckStatus));
  if (!aggregate) return;

  let desired: TableStatus;
  if (aggregate !== TABLE_STATUS.AVAILABLE) {
    desired = aggregate;                                  // occupied / bill_requested win
  } else if (table.status === TABLE_STATUS.UNAVAILABLE) {
    desired = TABLE_STATUS.UNAVAILABLE;                   // out of service is sticky
  } else {
    desired = TABLE_STATUS.AVAILABLE;                     // frees reserved tables too
  }

  if (table.status !== desired) {
    await tx.table.update({ where: { id: tableId }, data: { status: desired } });
  }
}
```

Also extend the manual transition matrix so a reserved table can be taken out of service and back:

```ts
[TABLE_STATUS.RESERVED]: [TABLE_STATUS.OCCUPIED, TABLE_STATUS.AVAILABLE, TABLE_STATUS.UNAVAILABLE],
```

### 3.2 Backend: guard the manual status endpoint

**File:** `backend/src/handlers/tables.ts` — `PUT /api/tables/:id/status`

Manual changes are only meaningful on tables without active checks:

```ts
const occupyingChecks = await prisma.tableCheck.count({
  where: { tableId: id, status: { in: [CHECK_STATUS.OPEN, CHECK_STATUS.BILL_REQUESTED] } },
});
if (occupyingChecks > 0) {
  return res.status(409).json({ error: 'TABLE_HAS_ACTIVE_CHECKS' });
}
```

(`updateTableStatus` already exists in `frontend/services/tableService.ts:148` and already participates in the notify/refetch cycle — it has just never been called. This wires it.)

### 3.3 Frontend: long-press status toggle on chips

**File:** `frontend/components/floorplan/FloorPlanView.tsx`

Long-press (500 ms, pointer events → works for touch and mouse) or right-click on a **check-free** table opens a small status sheet:

```tsx
const [statusSheetTable, setStatusSheetTable] = useState<Table | null>(null);
const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

const startPress = (table: Table, checks: TableCheck[]) => (e: React.PointerEvent) => {
  if (checks.length > 0) return;                 // only check-free tables
  pressTimer.current = setTimeout(() => setStatusSheetTable(table), 500);
};
const cancelPress = () => {
  if (pressTimer.current) clearTimeout(pressTimer.current);
  pressTimer.current = null;
};

// on each chip:
<button
  onPointerDown={startPress(table, info?.checks ?? [])}
  onPointerUp={cancelPress}
  onPointerLeave={cancelPress}
  onPointerCancel={cancelPress}
  onContextMenu={e => { e.preventDefault(); if (!info?.checks.length) setStatusSheetTable(table); }}
  /* onClick stays: quick tap selects, long-press opens sheet */
/>
```

Status sheet — three big touch buttons wired to `updateTableStatus`:

```tsx
{statusSheetTable && (
  <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-4"
       onClick={() => setStatusSheetTable(null)}>
    <div className="bg-slate-800 rounded-2xl p-5 w-full max-w-sm space-y-2" onClick={e => e.stopPropagation()}>
      <p className="text-slate-300 text-sm mb-1">{statusSheetTable.name}</p>
      <button onClick={() => setTableStatus('reserved')}
        className="w-full bg-sky-600 hover:bg-sky-500 text-white font-bold py-4 rounded-xl min-h-14">
        {t('pos:floorPlan.reserve')}
      </button>
      <button onClick={() => setTableStatus('unavailable')}
        className="w-full bg-slate-600 hover:bg-slate-500 text-white font-bold py-4 rounded-xl min-h-14">
        {t('pos:floorPlan.markUnavailable')}
      </button>
      <button onClick={() => setTableStatus('available')}
        className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-4 rounded-xl min-h-14">
        {t('pos:floorPlan.markAvailable')}
      </button>
    </div>
  </div>
)}
```

Visual cues so glanceability survives: reserved chips get a dashed border + "⏰" glyph; unavailable chips render at 40% opacity with a strike-through name. Update the legend accordingly, and add a one-line hint under the canvas: "Long-press a free table to reserve it or mark it out of service."

---

## Phase 4 — Admin editor: canvas-first with advanced toggle

### 4.1 One shared status palette

**File:** new `frontend/components/floorplan/tableStatusStyles.ts`

The admin editor and POS currently disagree on colors for the same status (editor renders `reserved` yellow; POS renders it blue). Single source of truth:

```ts
import type { TableStatus } from '../../shared/types';

export const STATUS_COLOR: Record<TableStatus, string> = {
  available: 'bg-emerald-500 border-emerald-600',
  occupied: 'bg-red-500 border-red-600',
  bill_requested: 'bg-amber-400 border-amber-500 text-slate-900',
  reserved: 'bg-sky-500 border-sky-600 border-dashed',
  unavailable: 'bg-slate-500 border-slate-600 opacity-50',
};
```

Imported by both `FloorPlanView` and `TableLayoutEditor`; delete the two local copies.

### 4.2 Kill the mode dropdown; edit toggle + tap-to-create + touch drag + snap

**File:** `frontend/components/TableLayoutEditor.tsx`

- Replace the `view → edit → drag` mode `<select>` (in `TableManagement.tsx:626-647`) with a single "Edit layout" / "Done" toggle button rendered in the canvas header.
- In edit mode, tapping empty canvas space opens the (simplified, see 4.3) table form with `x`/`y` prefilled from the tap point and the name prefilled to the room's next free number.
- Replace the mouse-only drag handlers with pointer events so it works on tablets, add 10 px snap:

```tsx
const GRID = 10;
const snap = (v: number) => Math.round(v / GRID) * GRID;

const handlePointerDown = (e: React.PointerEvent, table: Table) => {
  if (layoutMode !== 'edit') return;
  (e.target as HTMLElement).setPointerCapture(e.pointerId);
  dragRef.current = { id: table.id, startX: e.clientX, startY: e.clientY, origX: table.x, origY: table.y, moved: false };
};

const handlePointerMove = (e: React.PointerEvent) => {
  const d = dragRef.current;
  if (!d) return;
  const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
  if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
  updateTablePositionLocal(d.id, snap(d.origX + dx), snap(d.origY + dy));  // optimistic
};

const handlePointerUp = () => {
  const d = dragRef.current;
  if (d?.moved) void updateTablePosition(d.id);  // persist (existing optimistic+rollback path)
  dragRef.current = null;
};
```

- Resize: in edit mode the selected table gets a bottom-right handle; dragging it adjusts `width`/`height` (clamped ≥ 56 px, snapped to grid), persisted via the existing `PUT /api/tables/:id`.

```tsx
{layoutMode === 'edit' && selectedTableId === table.id && (
  <div
    onPointerDown={e => { e.stopPropagation(); resizeRef.current = { id: table.id, startX: e.clientX, startY: e.clientY, origW: table.width, origH: table.height }; }}
    className="absolute -bottom-1.5 -right-1.5 w-5 h-5 bg-amber-400 rounded-full
               border-2 border-slate-900 cursor-nwse-resize touch-none" />
)}
```

- Canvas click-to-create (edit mode only):

```tsx
const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
  if (layoutMode !== 'edit') return;
  if (e.target !== e.currentTarget) return;               // ignore clicks on chips/handles
  const rect = e.currentTarget.getBoundingClientRect();
  const x = snap(e.clientX - rect.left), y = snap(e.clientY - rect.top);
  openCreateModal({ x, y, name: nextTableName(selectedRoomId) });  // "Table N+1" prefill
};
```

### 4.3 Simplified table form, numbers behind "Advanced"

**File:** `frontend/components/TableManagement.tsx` (TableModal, lines 146-389)

Visible by default: **Name** (prefilled `Table N+1`), **Room** as tappable segmented buttons (defaults to the room being edited, not a dropdown), **Capacity** (optional number).
Behind a collapsed `<details>` labelled "Advanced position & size": X, Y, Width, Height (kept for precision placement — per the confirmed decision).

**Removed entirely:**
- the Status dropdown (lines 366-386) — status is operational state, set from the POS floor plan (Phase 3), never from a creation form;
- the `room: {} as Room, tabs: []` type hack (line 197-202) — change `TableContext.addTable` to accept the flat payload `{ name, roomId, x, y, width, height, capacity? }` and build the full `Table` object inside the context after the POST response.

```tsx
<details className="rounded-md border border-slate-700">
  <summary className="p-3 text-sm text-slate-300 cursor-pointer select-none">
    {t('tables.advancedPosition')}
  </summary>
  <div className="grid grid-cols-2 gap-3 p-3 pt-0">
    {/* X / Y / Width / Height numeric inputs — existing markup, just relocated */}
  </div>
</details>
```

### 4.4 De-clutter the page

**File:** `frontend/components/TableManagement.tsx`

- The permanent 5-bullet "Quick Tips" box (lines 601-617) becomes a "?" button in the page header toggling a dismissible hint popover.
- The Layout tab's room `<select>` disappears (the room is chosen by the existing room tab bar rendered inside the editor); the Tables tab's implicit room filter becomes an explicit chip row ("All rooms | Room A | Room B") so filtering is visible rather than a side effect.
- The editor canvas and POS chips now share sizes (`table.width/height` honored in both), colors (4.1) and the grid background, so what admins arrange is what staff see.

---

## Phase 5 — Optional follow-ups (separate PRs)

1. **Floor-plan summary endpoint + light polling.** `GET /api/floor-plan` returning rooms, tables and open-check aggregates (count, total, oldest `createdAt`, bill-requested flag) in one round-trip; poll every 20–30 s from the POS so multiple tills see each other's state without the full 14-collection refetch. Straightforward addition to `backend/src/router.ts` + handler; no schema change.
2. **Same-retry-for-409 on tab saves.** Checks already have `saveCheckWithRetry`; port the pattern to tab saves in `TabManagementContext`.
3. **Cleanup:** delete deprecated `PUT /api/tabs/transfer` once no frontend version calls it; remove the no-op `assign-tab` alias; fix `prisma/seed.ts` which still writes the dropped `ownerId` column (would throw on a fresh seed).
4. **Bug worth fixing while in here:** in `process-payment`, tab/check cleanup failures are swallowed (`.catch` → debug log) — a mistyped id leaves a paid tab open. At minimum log at error level and surface a toast.

---

## Implementation order & test impact

| Phase | Touches | Risk | Tests to update |
|---|---|---|---|
| 1 | `MainPOSInterface`, `FloorPlanView`, `TableDetailPanel` | Low | `__tests__` floor-plan suites (new renders), manual tablet pass |
| 2 | `tabs.ts` handler, new `BarTabsView`, `MoveItemsModal`, `OrderPanel` | Medium | tabs handler tests (optional name), transfer modal tests replace the two old modal suites |
| 3 | `tableStatus.ts`, `tables.ts` handler, `FloorPlanView` | Medium | **new backend unit tests for recompute stickiness** (reserved cleared by seating; unavailable survives emptying; aggregate wins while occupied) |
| 4 | `TableLayoutEditor`, `TableManagement`, `TableContext` | Low | `TableContext.test`, `TableManagement.test`, `TableLayoutEditor.test` |
| 5 | misc | Low | — |

Backend recompute tests (the critical new behavior):

```ts
// reserved + open a check  -> occupied; pay it -> available (reserved consumed)
// unavailable + open a check -> occupied; pay it -> unavailable (sticky)
// two checks, one bill_requested -> occupied; both bill_requested -> bill_requested
```

i18n keys to add (`frontend/public/locales/{en,it}/pos.json` under `floorPlan`/`floorPanel`, `admin.json` under `tables`): `startOrder`, `openAnotherCheck`, `outOfServiceHint`, `pay`, `move`, `barTabs`, `openNewTab`, `reserve`, `markUnavailable`, `markAvailable`, `longPressHint`, `advancedPosition`, `editLayout`, `done`, plus move-modal strings (`moveNItems`, `selectDestination`, `chooseAtLeastOne`). Remove `tabs.*` modal keys when `TabManager` is deleted. Provide English + Italian.

Each phase ships independently and is reversible; Phases 1 and 3 deliver the biggest "usable at a glance" win and should land first.
