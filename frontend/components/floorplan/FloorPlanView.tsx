import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Table, Room, TableCheck, Tab, OrderItem, TableStatus } from '@shared/types';
import { TableDetailPanel } from './TableDetailPanel';
import { BarTabsView } from './BarTabsView';
import { MoveItemsModal, type MoveSource } from './MoveItemsModal';
import { EditItemsModal, type EditOrderSource } from './EditItemsModal';
import { STATUS_COLOR } from './tableStatusStyles';
import { updateTableStatus } from '../../services/tableService';
import { addMoney, multiplyMoney } from '../../utils/money';
import { formatElapsed } from '../../utils/formatting';
import {
  PLANE_WIDTH, PLANE_HEIGHT_DEFAULT, planeHeightForImage, planeFitScale,
  planeChromeSize,
} from '../../utils/floorPlanPlane';
import { useToast } from '../../contexts/ToastContext';
import { useUIStateContext } from '../../contexts/UIStateContext';

// FloorPlanView is the table-service home of the POS: the live floor plan with
// glanceable per-table chips (money, seated time, state), the "Bar" pseudo-room
// listing open bar tabs as the same concept (an open order), a detail panel
// with inline Pay, and a long-press status sheet for reserving tables or
// taking them out of service.

interface FloorPlanViewProps {
  tables: Table[];
  rooms: Room[];
  tableChecks: TableCheck[];
  tabs: Tab[];
  activeTableCheck: TableCheck | null;
  // Loaded (active) bar tab — its row is highlighted in the bar section (bug 006b).
  activeTabId?: number | null;
  currentUserRole: string;
  // Table-check operations, passed straight through from TableCheckContext.
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  // Returns null when the update failed (the context handler already toasted)
  onUpdateCheck: (checkId: string, changes: { name: string; items: OrderItem[] }) => Promise<TableCheck | null>;
  onSaveCheck: () => Promise<void>;
  onCloseCheck: (checkId: string) => Promise<void>;
  onRequestBill: (checkId: string) => Promise<void>;
  onPayCheck: (checkId: string) => Promise<void>;
  onTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
  // Feature toggle: hide the Bar pseudo-room when tabs are disabled. Existing
  // tabs stay listed (readable/payable) through BarTabsView only if reachable;
  // with tabs off the whole surface is hidden, per admin intent.
  tabsEnabled?: boolean;
  // Bar-tab operations (BarTabsView), passed through from TabManagementContext.
  // Returns true on success (used by TablesTabsModal to auto-close).
  onCreateTab: (name?: string, items?: OrderItem[]) => Promise<boolean>;
  // Load a bar tab into the POS cart (BarTabsView's Load button). Returns
  // false on failure (context toasts); callers close on success.
  onLoadTab: (tabId: number) => Promise<boolean>;
  // Returns null when the update failed (the context handler already toasted)
  onUpdateTab: (tabId: number, changes: { name: string; items: OrderItem[] }) => Promise<Tab | null>;
  // Embedded in TablesTabsModal: hide the internal Bar pseudo-room (the
  // modal's own Tabs pane replaces it) and intercept table taps — with a
  // non-empty cart the modal sends the cart instead of opening the detail
  // panel. pressBusyTableId gives the tap-in-flight feedback on the chip.
  // onTableLoadCheck: empty-cart tap on a single-check table loads that check
  // into the POS (returns false + toasts on failure).
  hideBarSection?: boolean;
  onTablePress?: (table: Table) => boolean;
  pressBusyTableId?: string | null;
  onTableLoadCheck?: (checkId: string) => Promise<boolean>;
  // Two-tap send confirm (T5, TablesTabsModal embedding): the modal marks the
  // armed tile and supplies the confirm copy shown on it. Unset elsewhere.
  armedTableId?: string | null;
  armedConfirmLabel?: string | null;
}

interface TableInfo {
  checks: TableCheck[];
  total: number;
  oldestCreatedAt: string | null;
  billRequested: boolean;
}

// shortcut: tiles smaller than MIN_TILE_SCREEN_PX now grow to a 44px touch
// target (bug 005: stray taps were hitting 25–53px chips), which may overlap
// neighbours at very small fit scales; pan/zoom beyond that only if staff
// complain. Chips render at raw stored plane px — same plane as the admin
// editor, so placement matches across devices.

// Minimum effective tile size on screen (bug 005b): at small plane-fit scales
// a stored 40px tile rendered ~8px. 44px matches the app's min-h-11 touch
// buttons; applied via planeChromeSize (the admin editor's counter-scale
// helper) so the clamp is expressed in plane px at the current scale.
const MIN_TILE_SCREEN_PX = 44;

// Chip elapsed label: raw minutes ('242522′') are unreadable, so render
// '52m' / '4h 05m' / '3d 14h'. Minute precision matches the 60s re-render tick.
// (formatElapsed lives in utils/formatting — shared with BarTabsView's tab cards.)

export const FloorPlanView: React.FC<FloorPlanViewProps> = ({
  tables, rooms, tableChecks, tabs, activeTableCheck, activeTabId, currentUserRole,
  onCreateCheck, onUpdateCheck, onSaveCheck, onCloseCheck, onRequestBill,
  onPayCheck, onTransfer,
  onCreateTab, onUpdateTab, onLoadTab, tabsEnabled = true,
  hideBarSection = false, onTablePress, pressBusyTableId = null, onTableLoadCheck,
  armedTableId = null, armedConfirmLabel = null,
}) => {
  const { t } = useTranslation(['pos', 'common']);
  const { addToast } = useToast();
  const { floorPlanSection, setFloorPlanSection } = useUIStateContext();

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  // Re-render once a minute so seated times on the chips stay current.
  const [, setTick] = useState(0);
  const [statusSheetTable, setStatusSheetTable] = useState<Table | null>(null);
  const [moveSource, setMoveSource] = useState<MoveSource | null>(null);
  const [editSource, setEditSource] = useState<EditOrderSource | null>(null);

  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);

  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const section = floorPlanSection;
  const selectedRoomId = section.kind === 'room' ? section.id : null;

  const selectSection = (next: typeof floorPlanSection) => {
    setFloorPlanSection(next);
    setSelectedTableId(null);
  };

  // If rooms load asynchronously after first render (or the selected room was
  // deleted), fall back to the first room once they're available.
  useEffect(() => {
    if (section.kind === 'room' && !section.id && rooms.length > 0) {
      setFloorPlanSection({ kind: 'room', id: rooms[0].id });
    }
    if (section.kind === 'room' && section.id && !rooms.some(r => r.id === section.id)) {
      setFloorPlanSection(rooms[0] ? { kind: 'room', id: rooms[0].id } : { kind: 'bar' });
    }
  }, [rooms, section, setFloorPlanSection]);

  const selectedTable = useMemo(
    () => tables.find(tb => tb.id === selectedTableId) ?? null,
    [tables, selectedTableId]
  );

  // Per-table aggregates for the glanceable chips: open-check count, total
  // money, oldest seating time and whether any check requested the bill.
  // Pure client-side computation over data the POS already holds. The oldest
  // createdAt is stored (not the minutes) so the 1-minute tick re-renders
  // fresh values without recomputing the map.
  const tableInfo = useMemo(() => {
    const map = new Map<string, TableInfo>();
    tableChecks.forEach(c => {
      if (c.status === 'paid') return;
      const info = map.get(c.tableId) ?? { checks: [], total: 0, oldestCreatedAt: null, billRequested: false };
      info.checks.push(c);
      info.total = addMoney(info.total, c.items.reduce((s, i) => addMoney(s, multiplyMoney(i.price, i.quantity)), 0));
      if (!info.oldestCreatedAt || new Date(c.createdAt).getTime() < new Date(info.oldestCreatedAt).getTime()) {
        info.oldestCreatedAt = c.createdAt;
      }
      info.billRequested ||= c.status === 'bill_requested';
      map.set(c.tableId, info);
    });
    return map;
  }, [tableChecks]);

  const roomTables = useMemo(
    () => (selectedRoomId ? tables.filter(tb => tb.roomId === selectedRoomId) : []),
    [tables, selectedRoomId]
  );

  // The floor plan is the same fixed virtual plane as the admin editor: chips
  // render at raw stored plane px and the whole plane is CSS-scaled to fit the
  // available box, so placement is identical on every screen.
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const measureCanvas = useCallback(() => {
    const el = canvasRef.current;
    if (el) setCanvasSize({ width: el.clientWidth, height: el.clientHeight });
  }, []);
  useEffect(() => {
    measureCanvas();
    window.addEventListener('resize', measureCanvas);
    return () => window.removeEventListener('resize', measureCanvas);
  }, [measureCanvas]);

  const selectedRoom = useMemo(
    () => rooms.find(room => room.id === selectedRoomId) ?? null,
    [rooms, selectedRoomId]
  );

  // Plane height follows the room background image's aspect ratio once it
  // loads; 900 until then / when there is no image.
  const [planeHeight, setPlaneHeight] = useState(PLANE_HEIGHT_DEFAULT);
  useEffect(() => {
    setPlaneHeight(PLANE_HEIGHT_DEFAULT);
  }, [selectedRoom?.backgroundImage]);
  const scale = useMemo(
    () => planeFitScale(canvasSize.width, canvasSize.height, planeHeight),
    [canvasSize, planeHeight]
  );

  // ---- Long-press status sheet (check-free tables only) ----
  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const startPress = (table: Table, checks: TableCheck[]) => (_e: React.PointerEvent) => {
    if (checks.length > 0) return; // only check-free tables
    cancelPress();
    pressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      setStatusSheetTable(table);
    }, 500);
  };

  const handleSetTableStatus = async (status: TableStatus) => {
    if (!statusSheetTable) return;
    const tableId = statusSheetTable.id;
    setStatusSheetTable(null);
    try {
      await updateTableStatus(tableId, status);
    } catch (error) {
      const message = error instanceof Error ? error.message : t('pos:floorPlan.statusUpdateFailed');
      addToast(message, 'error', 5000);
    }
  };

  // ---- Move-items modal ----
  const openMove = (source: MoveSource) => setMoveSource(source);

  const handleMoveConfirm = async (
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => {
    if (!moveSource) return;
    const source = { kind: moveSource.kind, id: moveSource.id };
    setMoveSource(null);
    await onTransfer(source, destination, itemsToMove);
  };

  const moveModalTabs = useMemo(
    () => (moveSource?.kind === 'tab' ? tabs.filter(tb => tb.id !== moveSource.id) : tabs),
    [tabs, moveSource]
  );
  const moveModalChecks = useMemo(
    () =>
      tableChecks.filter(
        c => c.status !== 'paid' && !(moveSource?.kind === 'check' && c.id === moveSource.id)
      ),
    [tableChecks, moveSource]
  );

  // ---- Edit-items modal (rename + touch-friendly item editing) ----
  const handleEditSave = async (changes: { name: string; items: OrderItem[] }) => {
    if (!editSource) return;
    const src = editSource;
    if (src.kind === 'tab') {
      const saved = await onUpdateTab(src.id as number, changes);
      // null = the context handler caught a failure (already toasted) —
      // reject so the modal stays open and the user's edits are not lost
      if (!saved) throw new Error('Tab update failed');
    } else {
      const saved = await onUpdateCheck(src.id as string, changes);
      if (!saved) throw new Error('Check update failed');
    }
    setEditSource(null);
  };

  return (
    <div className="flex flex-col lg:flex-row h-full w-full gap-4 min-h-0">
      {/* Floor plan canvas + section selector */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {/* Room tabs + Bar section */}
        <div className="flex flex-wrap gap-2 mb-3">
          {rooms.length === 0 && tabs.length === 0 && (
            <p className="text-slate-400 text-sm">{t('pos:floorPlan.noRooms')}</p>
          )}
          {rooms.map(room => (
            <button
              key={room.id}
              onClick={() => selectSection({ kind: 'room', id: room.id })}
              className={`px-4 py-2 rounded-md text-sm font-semibold transition min-h-11 ${
                selectedRoomId === room.id && section.kind === 'room'
                  ? 'bg-amber-600 text-white'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {room.name}
            </button>
          ))}
          {(tabsEnabled && !hideBarSection) && tabs.length > 0 && (
            <button
              onClick={() => selectSection({ kind: 'bar' })}
              className={`px-4 py-2 rounded-md text-sm font-semibold transition min-h-11 ${
                section.kind === 'bar'
                  ? 'bg-amber-600 text-white'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {t('pos:floorPlan.barTabs')} · {tabs.length}
            </button>
          )}
        </div>

        {/* Canvas */}
        <div
          ref={canvasRef}
          className="relative flex-grow bg-slate-800 rounded-lg border-2 border-slate-700 overflow-auto min-h-0"
          style={{ minHeight: '360px' }}
        >
          {section.kind === 'bar' ? (
            !hideBarSection && (
            <BarTabsView
              tabs={tabs}
              activeTabId={activeTabId}
              onLoadTab={tab => { void onLoadTab(tab.id); }}
              onMoveTab={tab => openMove({ kind: 'tab', id: tab.id, name: tab.name, items: tab.items })}
              onCreateTab={async name => { await onCreateTab(name); }}
            />
            )
          ) : selectedRoomId ? (
            roomTables.length === 0 ? (
              <div className="flex items-center justify-center h-full">
                <p className="text-slate-400 text-lg">{t('pos:floorPlan.noTables')}</p>
              </div>
            ) : (
              <>
                {/* The scaled plane sits centered in an inset box so the bar and
                    empty branches keep their full-canvas behavior untouched. */}
                <div className="absolute inset-0 overflow-hidden flex items-center justify-center">
                  {/* Sizing box keeps the layout flow at the scaled plane size so the
                      plane (scaled from its top-left corner) sits centered in it. */}
                  <div
                    className="relative flex-shrink-0"
                    style={{ width: `${PLANE_WIDTH * scale}px`, height: `${planeHeight * scale}px` }}
                  >
                    <div
                      className="absolute top-0 left-0"
                      style={{
                        width: `${PLANE_WIDTH}px`,
                        height: `${planeHeight}px`,
                        transform: `scale(${scale})`,
                        transformOrigin: 'top left',
                      }}
                    >
                      {/* Room background image, under the grid/chips; stretched to
                          fill the plane so it lines up with the table grid. */}
                      {selectedRoom?.backgroundImage && (
                        <img
                          src={selectedRoom.backgroundImage}
                          alt=""
                          draggable={false}
                          onLoad={e => setPlaneHeight(planeHeightForImage(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))}
                          className="absolute inset-0 w-full h-full object-fill pointer-events-none"
                        />
                      )}
                      <div
                        className="absolute inset-0 opacity-20 pointer-events-none"
                        style={{
                          backgroundImage: `
                            linear-gradient(to right, rgba(148, 163, 184, 0.1) 1px, transparent 1px),
                            linear-gradient(to bottom, rgba(148, 163, 184, 0.1) 1px, transparent 1px)
                          `,
                          backgroundSize: '50px 50px',
                        }}
                      />
                      {roomTables.map(table => {
                  const info = tableInfo.get(table.id);
                  const needsAttention = !!info?.billRequested;
                  // Display consistency (bug 005c): fossil rows can carry a
                  // status that no longer matches the open checks, so the chip
                  // color follows the checks; explicit manual states
                  // (reserved/unavailable/bill_requested) pass through.
                  const chipStatus: TableStatus =
                    info && info.checks.length > 0
                      ? (table.status === 'available' ? 'occupied' : table.status)
                      : (table.status === 'occupied' ? 'available' : table.status);
                  const isSelected = selectedTableId === table.id;
                  const isSending = pressBusyTableId === table.id;
                  // Armed by TablesTabsModal's two-tap send confirm (T5).
                  const isArmed = armedTableId === table.id;
                  const isActiveOrder = activeTableCheck?.tableId === table.id;
                  const seatedMin = info?.oldestCreatedAt
                    ? Math.max(0, Math.floor((Date.now() - new Date(info.oldestCreatedAt).getTime()) / 60000))
                    : null;
                  return (
                    <button
                      key={table.id}
                      onClick={() => {
                        if (longPressFired.current) {
                          longPressFired.current = false;
                          return; // the long-press already acted; don't also act
                        }
                        // Embedded with a non-empty cart: the modal consumes
                        // the tap (auto-send) instead of selecting the table.
                        if (onTablePress?.(table)) return;
                        // Empty cart + exactly one open check: load it into
                        // the POS (F3); 0 or 2+ checks open the detail panel.
                        const checks = info?.checks ?? [];
                        if (checks.length === 1 && onTableLoadCheck) {
                          void onTableLoadCheck(checks[0].id);
                          return;
                        }
                        setSelectedTableId(table.id);
                      }}
                      onPointerDown={startPress(table, info?.checks ?? [])}
                      onPointerUp={cancelPress}
                      onPointerLeave={cancelPress}
                      onPointerCancel={cancelPress}
                      onContextMenu={e => {
                        e.preventDefault();
                        if (!info?.checks.length) setStatusSheetTable(table);
                      }}
                      title={`${table.name} · ${t('pos:floorPlan.checkCount', { count: info?.checks.length ?? 0 })}`}
                      data-armed={isArmed ? 'true' : undefined}
                      className={`absolute rounded-2xl flex flex-col items-center justify-center gap-0.5
                        font-bold border-4 touch-manipulation select-none transition z-10
                        ${STATUS_COLOR[chipStatus]}
                        ${isSelected ? 'ring-4 ring-amber-400 ring-offset-2 ring-offset-slate-800' : ''}
                        ${isSending ? 'ring-4 ring-amber-300 animate-pulse' : ''}
                        ${isArmed ? 'ring-4 ring-orange-400 ring-offset-2 ring-offset-slate-800 animate-pulse' : ''}
                        ${isActiveOrder ? 'ring-4 ring-emerald-400 ring-offset-2 ring-offset-slate-800' : ''}
                        ${needsAttention ? 'animate-pulse' : ''}`}
                      style={{
                        left: `${table.x}px`,
                        top: `${table.y}px`,
                        width: `${planeChromeSize(table.width || 100, MIN_TILE_SCREEN_PX, scale)}px`,
                        height: `${planeChromeSize(table.height || 100, MIN_TILE_SCREEN_PX, scale)}px`,
                      }}
                    >
                      <span className={`text-sm leading-none px-1 truncate max-w-full ${table.status === 'unavailable' ? 'line-through' : ''}`}>
                        {table.status === 'reserved' && (
                          <svg className="w-3.5 h-3.5 inline-block mr-0.5 align-[-2px]" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                            {/* Clock (was an emoji) */}
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                          </svg>
                        )}
                        {table.name}
                      </span>
                      {info && info.checks.length > 0 && (
                        <>
                          <span className="text-xs font-extrabold">€{info.total.toFixed(0)}</span>
                          <span className="text-[10px] opacity-90">
                            {info.checks.length > 1 && `${info.checks.length}·`}{formatElapsed(seatedMin)}
                          </span>
                        </>
                      )}
                      {isArmed && armedConfirmLabel && (
                        <span className="text-[10px] font-semibold leading-tight px-1 break-words text-center">
                          {armedConfirmLabel}
                        </span>
                      )}
                    </button>
                  );
                })}
                    </div>
                  </div>
                </div>
              </>
            )
          ) : (
            <div className="flex items-center justify-center h-full">
              <p className="text-slate-400 text-lg">{t('pos:floorPlan.selectRoom')}</p>
            </div>
          )}
        </div>

        {/* Status legend + long-press hint */}
        <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-400">
          <Legend className="bg-emerald-500" label={t('pos:table.status.available')} />
          <Legend className="bg-red-500" label={t('pos:table.status.occupied')} />
          <Legend className="bg-amber-400" label={t('pos:floorPlan.billRequested')} />
          <Legend className="bg-emerald-400" label={t('pos:floorPlan.orderLoaded')} />
          <Legend className="bg-sky-500 border border-sky-600 border-dashed" label={t('pos:table.status.reserved')} />
          <Legend className="bg-slate-500 opacity-50" label={t('pos:table.status.unavailable')} />
        </div>
        <p className="mt-1 text-[11px] text-slate-500">{t('pos:floorPlan.longPressHint')}</p>
      </div>

      {/* Detail panel: side column on lg, bottom sheet on phones */}
      <div
        className={`lg:w-96 lg:flex-shrink-0 lg:h-auto fixed inset-x-0 bottom-0 z-20 max-h-[70vh]
                    rounded-t-2xl lg:rounded-lg shadow-2xl lg:static lg:max-h-none
                    ${selectedTable ? '' : 'hidden lg:block'}`}
      >
        <TableDetailPanel
          table={selectedTable}
          checks={selectedTable ? (tableInfo.get(selectedTable.id)?.checks ?? []) : []}
          activeTableCheck={activeTableCheck}
          currentUserRole={currentUserRole}
          onCreateCheck={onCreateCheck}
          onEditCheck={check =>
            setEditSource({ kind: 'check', id: check.id, name: check.name, items: check.items })
          }
          onSaveCheck={onSaveCheck}
          onCloseCheck={onCloseCheck}
          onRequestBill={onRequestBill}
          onPayCheck={onPayCheck}
          onRequestMove={check =>
            openMove({ kind: 'check', id: check.id, name: check.name, items: check.items })
          }
          onClose={() => setSelectedTableId(null)}
        />
      </div>

      {/* Manual status sheet (long-press / right-click on a free table) */}
      {statusSheetTable && (
        <div
          className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-4"
          onClick={() => setStatusSheetTable(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={statusSheetTable.name}
            className="bg-slate-800 rounded-2xl p-5 w-full max-w-sm space-y-2"
            onClick={e => e.stopPropagation()}
          >
            <p className="text-slate-300 text-sm mb-1">{statusSheetTable.name}</p>
            <button
              onClick={() => void handleSetTableStatus('reserved')}
              className="w-full bg-sky-600 hover:bg-sky-500 text-white font-bold py-4 rounded-xl min-h-14"
            >
              {t('pos:floorPlan.reserve')}
            </button>
            <button
              onClick={() => void handleSetTableStatus('unavailable')}
              className="w-full bg-slate-600 hover:bg-slate-500 text-white font-bold py-4 rounded-xl min-h-14"
            >
              {t('pos:floorPlan.markUnavailable')}
            </button>
            <button
              onClick={() => void handleSetTableStatus('available')}
              className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-4 rounded-xl min-h-14"
            >
              {t('pos:floorPlan.markAvailable')}
            </button>
          </div>
        </div>
      )}

      {/* Unified move-items modal (checks <-> tabs, every direction) */}
      <MoveItemsModal
        isOpen={moveSource !== null}
        onClose={() => setMoveSource(null)}
        source={moveSource}
        tabs={moveModalTabs}
        tableChecks={moveModalChecks}
        tables={tables}
        onConfirm={handleMoveConfirm}
      />

      {/* Shared edit-items modal (rename + quantity editing, tabs and checks) */}
      <EditItemsModal
        isOpen={editSource !== null}
        onClose={() => setEditSource(null)}
        source={editSource}
        onSave={handleEditSave}
      />
    </div>
  );
};

const Legend: React.FC<{ className: string; label: string }> = ({ className, label }) => (
  <div className="flex items-center gap-2">
    <div className={`w-3 h-3 rounded-full ${className}`} />
    <span>{label}</span>
  </div>
);
