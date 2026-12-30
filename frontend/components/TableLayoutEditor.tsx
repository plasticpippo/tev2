import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useTableContext } from './TableContext';
import { Table } from '@shared/types';
import { STATUS_COLOR } from './floorplan/tableStatusStyles';
import { useToast } from '../contexts/ToastContext';
import {
  PLANE_WIDTH, PLANE_HEIGHT_DEFAULT, planeHeightForImage, planeFitScale, screenToPlane, planeChromeSize,
  rectsOverlap,
} from '../utils/floorPlanPlane';

// Canvas-first layout editor. A single "Edit layout" toggle replaces the old
// view/edit/drag mode dropdown: in edit mode tables can be dragged (pointer
// events, so it works on tablets), resized via a handle, and tapping empty
// canvas space opens the create-table form prefilled with the tap position.
// Chips share sizes, colors and the grid background with the POS floor plan,
// so what admins arrange is what staff see.

const GRID = 10;
const snap = (v: number) => Math.round(v / GRID) * GRID;
const MIN_SIZE = 56;

// Keep a tile inside the virtual plane: a drop past the right/bottom edge
// would park it outside the overflow-hidden canvas (invisible after reload)
// AND the backend would persist it. Tile width/height cap the origin.
const clampToPlane = (
  x: number,
  y: number,
  tile: { width: number; height: number },
  planeHeight: number,
): { x: number; y: number } => ({
  x: Math.min(Math.max(0, x), Math.max(0, PLANE_WIDTH - tile.width)),
  y: Math.min(Math.max(0, y), Math.max(0, planeHeight - tile.height)),
});

// shortcut: legacy fractional rows are repaired by a one-time SQL at deploy;
// no fallback here — after it every row is plain px on the virtual plane.

// Pointer capture keeps drag events flowing to the chip/handle; jsdom (tests)
// does not implement it, so guard the call.
function capturePointer(el: EventTarget | null, pointerId: number): void {
  try {
    (el as HTMLElement | null)?.setPointerCapture?.(pointerId);
  } catch {
    // ignore — environments without pointer capture
  }
}

interface TableLayoutEditorProps {
  selectedRoomId: string | null;
  // Called when the user taps empty canvas space in edit mode; the parent
  // opens the create-table form with x/y prefilled.
  onCreateTableAt?: (x: number, y: number) => void;
}

interface DragState {
  id: string;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  moved: boolean;
}

interface ResizeState {
  id: string;
  startX: number;
  startY: number;
  origW: number;
  origH: number;
}

const TableLayoutEditorComponent: React.FC<TableLayoutEditorProps> = ({ selectedRoomId, onCreateTableAt }) => {
  const { t } = useTranslation(['common', 'admin']);
  const {
    tables, rooms, layoutMode, setLayoutMode, setSelectedRoomId,
    updateTablePosition, updateTable,
  } = useTableContext();
  const { addToast } = useToast();
  const isEditing = layoutMode === 'edit';

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [localPositions, setLocalPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [localSizes, setLocalSizes] = useState<Record<string, { width: number; height: number }>>({});
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);

  // The canvas is a fixed 1600xH virtual plane rendered inside a wrapper that
  // measures its own available box; the plane is CSS-scaled to fit (s), so all
  // pointer math must convert screen px back to plane px by dividing by s.
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [wrapperSize, setWrapperSize] = useState({ width: 0, height: 0 });
  const measureWrapper = useCallback(() => {
    const el = wrapperRef.current;
    if (el) setWrapperSize({ width: el.clientWidth, height: el.clientHeight });
  }, []);
  useEffect(() => {
    measureWrapper();
    window.addEventListener('resize', measureWrapper);
    return () => window.removeEventListener('resize', measureWrapper);
  }, [measureWrapper]);

  // Plane height follows the room background image's aspect ratio once it
  // loads; 900 until then / when there is no image.
  const [planeHeight, setPlaneHeight] = useState(PLANE_HEIGHT_DEFAULT);
  const scale = useMemo(
    () => planeFitScale(wrapperSize.width, wrapperSize.height, planeHeight),
    [wrapperSize, planeHeight]
  );

  const memoizedData = useMemo(() => {
    const roomTables = selectedRoomId
      ? tables.filter(table => table.roomId === selectedRoomId)
      : [];

    const selectedRoom = rooms.find(room => room.id === selectedRoomId);

    return { roomTables, selectedRoom };
  }, [tables, rooms, selectedRoomId]);

  const { roomTables, selectedRoom } = memoizedData;

  useEffect(() => {
    setPlaneHeight(PLANE_HEIGHT_DEFAULT);
  }, [selectedRoom?.backgroundImage]);

  // Re-sync optimistic local state whenever the authoritative data changes.
  // Every row is plain px on the virtual plane (no fractional state exists).
  useEffect(() => {
    const positions: Record<string, { x: number; y: number }> = {};
    roomTables.forEach(table => {
      positions[table.id] = { x: table.x, y: table.y };
    });
    setLocalPositions(positions);
    setLocalSizes({});
  }, [roomTables]);

  // ---- Drag (move) with pointer events + snap ----
  const handleChipPointerDown = useCallback((e: React.PointerEvent, table: Table) => {
    setSelectedTableId(table.id);
    if (!isEditing) return;
    e.preventDefault();
    capturePointer(e.currentTarget, e.pointerId);
    const pos = localPositions[table.id] ?? { x: table.x, y: table.y };
    dragRef.current = {
      id: table.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
  }, [isEditing, localPositions]);

  const handleChipPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    // Screen deltas are on the scaled plane; storage is plane px.
    const dx = screenToPlane(e.clientX - d.startX, scale);
    const dy = screenToPlane(e.clientY - d.startY, scale);
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (!d.moved) return;
    const tile = localSizes[d.id] ?? tables.find(tb => tb.id === d.id) ?? { width: 0, height: 0 };
    const { x, y } = clampToPlane(snap(d.origX + dx), snap(d.origY + dy), tile, planeHeight);
    setLocalPositions(prev => ({ ...prev, [d.id]: { x, y } }));
  }, [scale, tables, localSizes, planeHeight]);

  const handleChipPointerUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.moved) {
      const finalPosition = localPositions[d.id];
      if (finalPosition) {
        // Bug 038: warn (non-blocking) when the drop lands over another table
        // of the same room. The save itself still proceeds.
        const dragged = tables.find(tb => tb.id === d.id);
        // Re-clamp on pointer-up: the persisted position must never escape
        // the plane, even if the last move event was coalesced away.
        const tile = localSizes[d.id] ?? dragged ?? { width: 0, height: 0 };
        const { x, y } = clampToPlane(finalPosition.x, finalPosition.y, tile, planeHeight);
        if (dragged) {
          const rect = { x, y, width: dragged.width, height: dragged.height };
          const overlaps = roomTables.some(other =>
            other.id !== d.id && rectsOverlap(rect, other)
          );
          if (overlaps) addToast(t('admin:tables.overlapWarning'), 'warning');
        }
        updateTablePosition(d.id, x, y).catch(error => {
          console.error('Error updating table position:', error);
        });
      }
    }
  }, [localPositions, localSizes, tables, roomTables, planeHeight, addToast, t, updateTablePosition]);

  // ---- Resize via bottom-right handle ----
  const handleResizePointerDown = useCallback((e: React.PointerEvent, table: Table) => {
    e.preventDefault();
    e.stopPropagation();
    capturePointer(e.currentTarget, e.pointerId);
    const size = localSizes[table.id] ?? { width: table.width, height: table.height };
    resizeRef.current = {
      id: table.id,
      startX: e.clientX,
      startY: e.clientY,
      origW: size.width,
      origH: size.height,
    };
  }, [localSizes]);

  const handleResizePointerMove = useCallback((e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    // Screen deltas are on the scaled plane; storage is plane px.
    const dx = screenToPlane(e.clientX - r.startX, scale);
    const dy = screenToPlane(e.clientY - r.startY, scale);
    // Cap growth so the tile can't extend past the plane's right/bottom edge
    // (same overflow-hidden trap as the drag clamp).
    const pos = localPositions[r.id] ?? { x: 0, y: 0 };
    setLocalSizes(prev => ({
      ...prev,
      [r.id]: {
        width: Math.max(MIN_SIZE, Math.min(snap(r.origW + dx), PLANE_WIDTH - pos.x)),
        height: Math.max(MIN_SIZE, Math.min(snap(r.origH + dy), planeHeight - pos.y)),
      },
    }));
  }, [scale, localPositions, planeHeight]);

  const handleResizePointerUp = useCallback(() => {
    const r = resizeRef.current;
    resizeRef.current = null;
    if (!r) return;
    const finalSize = localSizes[r.id];
    const table = tables.find(tb => tb.id === r.id);
    if (!finalSize || !table) return;
    updateTable(r.id, { width: finalSize.width, height: finalSize.height, version: table.version })
      .catch(() => {
        // Roll back to the authoritative size from the context.
        setLocalSizes(prev => {
          const next = { ...prev };
          delete next[r.id];
          return next;
        });
      });
  }, [localSizes, tables, updateTable]);

  // ---- Tap empty canvas in edit mode = create a table there ----
  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isEditing || !onCreateTableAt) return;
    if (e.target !== e.currentTarget) return; // ignore clicks on chips/handles
    const rect = e.currentTarget.getBoundingClientRect();
    // The plane is CSS-scaled by s; tap position must land in plane px.
    const x = Math.max(0, snap(screenToPlane(e.clientX - rect.left, scale)));
    const y = Math.max(0, snap(screenToPlane(e.clientY - rect.top, scale)));
    onCreateTableAt(x, y);
  };

  // Get table status text
  const getStatusText = (status: Table['status']) => {
    switch (status) {
      case 'available': return t('tableLayoutEditor.statusAvailable');
      case 'occupied': return t('tableLayoutEditor.statusOccupied');
      case 'bill_requested': return t('tableLayoutEditor.statusBillRequested');
      case 'reserved': return t('tableLayoutEditor.statusReserved');
      case 'unavailable': return t('tableLayoutEditor.statusUnavailable');
      default: return status;
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Canvas header: room tab bar + edit toggle */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {rooms.map(room => (
            <button
              key={room.id}
              onClick={() => setSelectedRoomId(room.id)}
              aria-pressed={selectedRoomId === room.id}
              className={`px-3 py-2 rounded-md text-sm font-semibold transition min-h-11 ${
                selectedRoomId === room.id
                  ? 'bg-amber-700 text-white'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {room.name}
            </button>
          ))}
        </div>
        <button
          onClick={() => setLayoutMode(isEditing ? 'view' : 'edit')}
          aria-pressed={isEditing}
          className={`font-bold px-4 min-h-11 rounded-md text-sm transition ${
            isEditing
              ? 'bg-amber-600 hover:bg-amber-500 text-white'
              : 'bg-slate-700 hover:bg-slate-600 text-slate-300'
          }`}
        >
          {isEditing ? t('admin:tables.done') : t('admin:tables.editLayout')}
        </button>
      </div>

      {selectedRoom?.description && (
        <p className="text-sm text-slate-400 mb-2">{selectedRoom.description}</p>
      )}
      {selectedRoomId && (
        <p className="text-xs text-slate-400 mt-1 mb-2">
          {isEditing
            ? t('tableLayoutEditor.editModeHint')
            : t('tableLayoutEditor.viewModeHint')}
        </p>
      )}

      <div
        ref={wrapperRef}
        className="flex-grow bg-slate-800 rounded-lg border-2 border-slate-700 relative overflow-hidden min-h-0"
        style={{ minHeight: '420px' }}
      >
        {selectedRoomId ? (
          <div className="absolute inset-0 flex items-center justify-center">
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
                onClick={handleCanvasClick}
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

                {/* Grid background for better visual reference */}
                <div
                  className="absolute inset-0 opacity-20 pointer-events-none"
                  style={{
                    backgroundImage: `
                      linear-gradient(to right, rgba(148, 163, 184, 0.1) 1px, transparent 1px),
                      linear-gradient(to bottom, rgba(148, 163, 184, 0.1) 1px, transparent 1px)
                    `,
                    backgroundSize: '50px 50px'
                  }}
                />

                {/* Render tables */}
                {roomTables.map(table => {
                  const position = localPositions[table.id] || { x: table.x, y: table.y };
                  const size = localSizes[table.id] || { width: table.width, height: table.height };
                  const isDragging = dragRef.current?.id === table.id;

              return (
                <div
                  key={table.id}
                  className={`
                    absolute rounded-2xl flex flex-col items-center justify-center
                    text-white font-bold border-4 touch-none select-none
                    ${STATUS_COLOR[table.status]}
                    ${isEditing ? 'cursor-grab' : 'cursor-default'}
                    ${isDragging ? 'shadow-2xl shadow-amber-500/70 ring-4 ring-amber-400 z-50 cursor-grabbing' : 'z-10'}
                    ${selectedTableId === table.id && isEditing ? 'ring-2 ring-amber-400/70' : ''}
                  `}
                  style={{
                    left: `${position.x}px`,
                    top: `${position.y}px`,
                    width: `${Math.max(size.width, MIN_SIZE)}px`,
                    height: `${Math.max(size.height, MIN_SIZE)}px`,
                  }}
                  onPointerDown={e => handleChipPointerDown(e, table)}
                  onPointerMove={handleChipPointerMove}
                  onPointerUp={handleChipPointerUp}
                  onPointerCancel={handleChipPointerUp}
                  title={`${table.name} - ${getStatusText(table.status)}`}
                >
                  <span
                    className="text-sm font-bold truncate px-1 max-w-full"
                    style={{ fontSize: `${planeChromeSize(14, 12, scale)}px` }}
                  >
                    {table.name}
                  </span>

                  {/* Resize handle (edit mode, selected table only) */}
                  {isEditing && selectedTableId === table.id && (
                    <div
                      onPointerDown={e => handleResizePointerDown(e, table)}
                      onPointerMove={handleResizePointerMove}
                      onPointerUp={handleResizePointerUp}
                      onPointerCancel={handleResizePointerUp}
                      className="absolute -bottom-1.5 -right-1.5 bg-amber-400 rounded-full
                                 border-2 border-slate-900 cursor-nwse-resize touch-none z-20"
                      style={{
                        width: `${planeChromeSize(20, 28, scale)}px`,
                        height: `${planeChromeSize(20, 28, scale)}px`,
                      }}
                      role="button"
                      aria-label={t('tableLayoutEditor.resize', { name: table.name })}
                    />
                  )}
                </div>
              );
            })}

              </div>

              {/* Chrome overlays (bug 035) render OUTSIDE the scaled plane, as
                  siblings in the unscaled sizing box, so the legend, badges and
                  mode chip stay screen-readable at any fit scale (tall
                  background planes scale to ~0.2). pointer-events-none keeps
                  canvas taps reaching the plane, not the overlays. */}
              {/* Mode indicator */}
              {isEditing && (
                <div className="absolute top-4 left-4 bg-amber-600 text-white px-3 py-2 rounded-md text-sm font-bold shadow-lg flex items-center gap-2 pointer-events-none">
                  <span className="w-2 h-2 bg-white rounded-full animate-pulse"></span>
                  {t('tableLayoutEditor.editMode')}
                </div>
              )}

              {/* Table count indicator */}
              <div className="absolute top-4 right-4 bg-slate-700 text-white px-3 py-2 rounded-md text-xs font-medium shadow-lg pointer-events-none">
                {t('tableLayoutEditor.tableCount', { count: roomTables.length })}
              </div>

              {/* Status legend */}
              <div className="absolute bottom-4 left-4 bg-slate-900/90 backdrop-blur-sm rounded-lg p-3 text-xs space-y-2 pointer-events-none">
                <p className="font-bold text-slate-300 mb-2">{t('tableLayoutEditor.tableStatus')}</p>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-emerald-500"></div>
                  <span className="text-slate-400">{t('tableLayoutEditor.statusAvailable')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-red-500"></div>
                  <span className="text-slate-400">{t('tableLayoutEditor.statusOccupied')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-amber-400"></div>
                  <span className="text-slate-400">{t('tableLayoutEditor.statusBillRequested')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-sky-500 border border-sky-600 border-dashed"></div>
                  <span className="text-slate-400">{t('tableLayoutEditor.statusReserved')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-slate-500 opacity-50"></div>
                  <span className="text-slate-400">{t('tableLayoutEditor.statusUnavailable')}</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center h-full">
            <div className="text-center">
              <div className="text-slate-500 text-6xl mb-4">{t('tableLayoutEditor.building')}</div>
              <p className="text-slate-400 text-lg">{t('tableLayoutEditor.selectRoomToViewLayout')}</p>
              <p className="text-slate-500 text-sm mt-2">{t('tableLayoutEditor.createRoomFirst')}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const TableLayoutEditor = React.memo(TableLayoutEditorComponent);
