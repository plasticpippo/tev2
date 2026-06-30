import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Table, Room, TableCheck, Tab } from '../../shared/types';
import { TableDetailPanel } from './TableDetailPanel';

// FloorPlanView is the live table-service surface for the POS.
//
// Unlike the admin TableLayoutEditor (which only edits physical placement),
// this view shows each table's LIVE aggregate status and the checks on it.
// Clicking a table opens the TableDetailPanel where the cashier can open/load/
// close checks, request the bill, or transfer items to a tab.

interface FloorPlanViewProps {
  tables: Table[];
  rooms: Room[];
  tableChecks: TableCheck[];
  tabs: Tab[];
  activeTableCheck: TableCheck | null;
  currentUserRole: string;
  // Table-check operations, passed straight through from TableCheckContext.
  onCreateCheck: (tableId: string, name?: string) => Promise<void>;
  onLoadCheck: (checkId: string) => Promise<void>;
  onSaveCheck: () => Promise<void>;
  onAddToCheck: (checkId: string) => Promise<void>;
  onCloseCheck: (checkId: string) => Promise<void>;
  onRequestBill: (checkId: string) => Promise<void>;
  onTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: any[]
  ) => Promise<void>;
}

const STATUS_COLOR: Record<Table['status'], string> = {
  available: 'bg-green-500 border-green-600',
  occupied: 'bg-red-500 border-red-600',
  bill_requested: 'bg-yellow-500 border-yellow-600',
  reserved: 'bg-blue-500 border-blue-600',
  unavailable: 'bg-gray-500 border-gray-600',
};

export const FloorPlanView: React.FC<FloorPlanViewProps> = ({
  tables, rooms, tableChecks, tabs, activeTableCheck, currentUserRole,
  onCreateCheck, onLoadCheck, onSaveCheck, onAddToCheck, onCloseCheck, onRequestBill, onTransfer,
}) => {
  const { t } = useTranslation();
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(
    rooms[0]?.id ?? null
  );

  // If rooms load asynchronously after first render (the useState initializer
  // only runs once), fall back to the first room once they're available.
  useEffect(() => {
    if (!selectedRoomId && rooms.length > 0) {
      setSelectedRoomId(rooms[0].id);
    }
  }, [rooms, selectedRoomId]);

  const selectedTable = useMemo(
    () => tables.find(tb => tb.id === selectedTableId) ?? null,
    [tables, selectedTableId]
  );

  const checksByTable = useMemo(() => {
    const map = new Map<string, TableCheck[]>();
    tableChecks.forEach(c => {
      const arr = map.get(c.tableId) ?? [];
      arr.push(c);
      map.set(c.tableId, arr);
    });
    return map;
  }, [tableChecks]);

  const roomTables = useMemo(
    () => (selectedRoomId ? tables.filter(tb => tb.roomId === selectedRoomId) : []),
    [tables, selectedRoomId]
  );

  return (
    <div className="flex flex-col lg:flex-row h-full w-full gap-4 min-h-0">
      {/* Floor plan canvas + room selector */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Room tabs */}
        <div className="flex flex-wrap gap-2 mb-3">
          {rooms.length === 0 && (
            <p className="text-slate-400 text-sm">{t('pos:floorPlan.noRooms')}</p>
          )}
          {rooms.map(room => (
            <button
              key={room.id}
              onClick={() => setSelectedRoomId(room.id)}
              className={`px-4 py-2 rounded-md text-sm font-semibold transition ${
                selectedRoomId === room.id
                  ? 'bg-amber-600 text-white'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {room.name}
            </button>
          ))}
        </div>

        {/* Canvas */}
        <div
          className="relative flex-grow bg-slate-800 rounded-lg border-2 border-slate-700 overflow-auto"
          style={{ minHeight: '420px' }}
        >
          {selectedRoomId ? (
            roomTables.length === 0 ? (
              <div className="flex items-center justify-center h-full">
                <p className="text-slate-400 text-lg">{t('pos:floorPlan.noTables')}</p>
              </div>
            ) : (
              <>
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
                  const checks = checksByTable.get(table.id) ?? [];
                  const openCount = checks.filter(c => c.status !== 'paid').length;
                  const isSelected = selectedTableId === table.id;
                  return (
                    <button
                      key={table.id}
                      onClick={() => setSelectedTableId(table.id)}
                      title={`${table.name} · ${t('pos:floorPlan.checkCount', { count: openCount })}`}
                      className={`absolute w-20 h-20 rounded-full flex flex-col items-center justify-center
                        text-white font-bold border-4 transition z-10
                        ${STATUS_COLOR[table.status]}
                        ${isSelected ? 'ring-4 ring-amber-400 ring-offset-2 ring-offset-slate-800' : 'hover:shadow-lg hover:shadow-amber-500/40'}`}
                      style={{ left: `${table.x}px`, top: `${table.y}px` }}
                    >
                      <span className="text-sm leading-tight">{table.name}</span>
                      {openCount > 0 && (
                        <span className="text-[10px] font-semibold bg-black/30 rounded-full px-2 mt-0.5">
                          {openCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </>
            )
          ) : (
            <div className="flex items-center justify-center h-full">
              <p className="text-slate-400 text-lg">{t('pos:floorPlan.selectRoom')}</p>
            </div>
          )}
        </div>

        {/* Status legend */}
        <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-400">
          <Legend color="bg-green-500" label={t('pos:table.status.available')} />
          <Legend color="bg-red-500" label={t('pos:table.status.occupied')} />
          <Legend color="bg-yellow-500" label={t('pos:floorPlan.billRequested')} />
          <Legend color="bg-blue-500" label={t('pos:table.status.reserved')} />
          <Legend color="bg-gray-500" label={t('pos:table.status.unavailable')} />
        </div>
      </div>

      {/* Detail panel */}
      <div className="w-full lg:w-96 flex-shrink-0">
        <TableDetailPanel
          table={selectedTable}
          checks={selectedTable ? (checksByTable.get(selectedTable.id) ?? []) : []}
          activeTableCheck={activeTableCheck}
          tabs={tabs}
          currentUserRole={currentUserRole}
          onCreateCheck={onCreateCheck}
          onLoadCheck={onLoadCheck}
          onSaveCheck={onSaveCheck}
          onAddToCheck={onAddToCheck}
          onCloseCheck={onCloseCheck}
          onRequestBill={onRequestBill}
          onTransfer={onTransfer}
          onClose={() => setSelectedTableId(null)}
        />
      </div>
    </div>
  );
};

const Legend: React.FC<{ color: string; label: string }> = ({ color, label }) => (
  <div className="flex items-center gap-2">
    <div className={`w-3 h-3 rounded-full ${color}`} />
    <span>{label}</span>
  </div>
);
