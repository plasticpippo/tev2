import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useTableContext } from './TableContext';
import { TableLayoutEditor } from './TableLayoutEditor';
import { Room, Table } from '../../shared/types';
import { VKeyboardInput } from './VKeyboardInput';
import ConfirmationModal from './ConfirmationModal';
import { LoadingOverlay } from './LoadingOverlay';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { validateRoom, validateTable, ValidationError } from '../utils/validation';
import { sanitizeName, SanitizationError } from '../utils/sanitization';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { useToast } from '../contexts/ToastContext';
import { uploadRoomBackground, removeRoomBackground } from '../services/tableService';
import { rectsOverlap, PlaneRect } from '../utils/floorPlanPlane';

interface RoomModalProps {
  room?: Room;
  onClose: () => void;
  onSave: () => void;
}

const RoomModal: React.FC<RoomModalProps> = ({ room, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(room?.name || '');
  const [description, setDescription] = useState(room?.description || '');
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { addRoom, updateRoom, rooms } = useTableContext();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrors([]);

    // Sanitize room name
    let sanitizedName: string;
    try {
      sanitizedName = sanitizeName(name);
    } catch (error) {
      if (error instanceof SanitizationError) {
        setErrors([{ field: 'name', message: error.message }]);
        setIsSubmitting(false);
        return;
      }
      throw error;
    }

    // Validate room data
    const roomData = { name: sanitizedName, description };
    const validation = validateRoom(roomData, rooms);

    if (!validation.isValid) {
      setErrors(validation.errors);
      setIsSubmitting(false);
      return;
    }

    try {
      if (room) {
        await updateRoom(room.id, { name: sanitizedName, description: description || undefined });
      } else {
        await addRoom({ name: sanitizedName, description: description || undefined });
      }
      onSave();
    } catch (err) {
      setErrors([{ field: 'general', message: t('tables.failedToSaveRoom', { error: err instanceof Error ? err.message : t('tables.unknownError') }) }]);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Get error message for a specific field
  const getFieldError = (fieldName: string) => {
    return errors.find(error => error.field === fieldName)?.message;
  };

  return (
    <FormModal
      title={room ? t('tables.editRoom') : t('tables.addRoom')}
      onSubmit={handleSubmit}
      onClose={onClose}
      submitting={isSubmitting}
    >
      {/* Display general errors at the top */}
      {errors.some(error => error.field === 'general') && (
        <div className="mb-4 p-3 bg-red-900 text-red-100 rounded-md">
          {errors.find(error => error.field === 'general')?.message}
        </div>
      )}

      <FormField label={t('tables.roomName')} htmlFor="room-name" error={getFieldError('name')}>
        <div className="relative">
          <VKeyboardInput
            id="room-name"
            k-type="full"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              // Clear field error when user starts typing
              if (getFieldError('name')) {
                setErrors(errors.filter(error => error.field !== 'name'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('name') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
            autoFocus
            required
          />
          <div className="absolute -right-5 top-3 w-4 h-4 bg-amber-500 rounded-full flex items-center justify-center text-xs text-slate-900 font-bold" title={t('tables.requiredField')}>
            !
          </div>
        </div>
      </FormField>

      <FormField label={t('tables.roomDescription')} htmlFor="room-description" error={getFieldError('description')}>
        <VKeyboardInput
          id="room-description"
          k-type="full"
          type="text"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            // Clear field error when user starts typing
            if (getFieldError('description')) {
              setErrors(errors.filter(error => error.field !== 'description'));
            }
          }}
          className={`w-full p-3 bg-slate-800 border ${
            getFieldError('description') ? 'border-red-500' : 'border-slate-700'
          } rounded-md`}
        />
      </FormField>
    </FormModal>
  );
};

// Prefill for the create-table form (e.g. the tap position on the editor
// canvas, or which room's "Table N+1" name to suggest).
interface TableModalPrefill {
  x?: string;
  y?: string;
  name?: string;
  roomId?: string;
}

interface TableModalProps {
  table?: Table;
  rooms: Room[];
  prefill?: TableModalPrefill;
  onClose: () => void;
  onSave: () => void;
}

const TableModal: React.FC<TableModalProps> = ({ table, rooms, prefill, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(table?.name || prefill?.name || '');
  const [roomId, setRoomId] = useState(table?.roomId || prefill?.roomId || rooms[0]?.id || '');
  const [capacity, setCapacity] = useState(
    table?.capacity !== undefined && table?.capacity !== null ? String(table.capacity) : ''
  );
  const [x, setX] = useState(table?.x.toString() ?? prefill?.x ?? '50');
  const [y, setY] = useState(table?.y.toString() ?? prefill?.y ?? '50');
  const [width, setWidth] = useState(table?.width.toString() || '80');
  const [height, setHeight] = useState(table?.height.toString() || '80');
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { addTable, updateTable, tables } = useTableContext();

  // Bug 038: non-blocking overlap warning, recomputed live from the form
  // fields against the OTHER tables of the selected room. Save stays allowed.
  const overlapsOtherTable = (() => {
    const rect: PlaneRect = { x: parseFloat(x), y: parseFloat(y), width: parseFloat(width), height: parseFloat(height) };
    if ([rect.x, rect.y, rect.width, rect.height].some(n => isNaN(n))) return false;
    return tables.some(other =>
      other.roomId === roomId && other.id !== table?.id &&
      rectsOverlap(rect, other)
    );
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrors([]);

    // Sanitize table name
    let sanitizedName: string;
    try {
      sanitizedName = sanitizeName(name);
    } catch (error) {
      if (error instanceof SanitizationError) {
        setErrors([{ field: 'name', message: error.message }]);
        setIsSubmitting(false);
        return;
      }
      throw error;
    }

    // Status is intentionally not part of the form: it is operational state
    // set from the POS floor plan, never from a creation/edit form.
    const capacityValue = capacity.trim() !== '' ? parseInt(capacity, 10) : undefined;
    const tableData = {
      name: sanitizedName,
      roomId,
      x: parseFloat(x),
      y: parseFloat(y),
      width: parseFloat(width),
      height: parseFloat(height),
      ...(capacityValue !== undefined && !isNaN(capacityValue) ? { capacity: capacityValue } : {})
    };

    const validation = validateTable(tableData, rooms, tables);

    if (!validation.isValid) {
      setErrors(validation.errors);
      setIsSubmitting(false);
      return;
    }

    try {
      if (table) {
        await updateTable(table.id, { ...tableData, version: table.version });
      } else {
        await addTable(tableData);
      }
      onSave();
    } catch (err) {
      setErrors([{ field: 'general', message: t('tables.failedToSaveTable', { error: err instanceof Error ? err.message : t('tables.unknownError') }) }]);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Get error message for a specific field
  const getFieldError = (fieldName: string) => {
    return errors.find(error => error.field === fieldName)?.message;
  };

  return (
    <FormModal
      title={table ? t('tables.editTable') : t('tables.addTable')}
      onSubmit={handleSubmit}
      onClose={onClose}
      submitting={isSubmitting}
    >
      {/* Display general errors at the top */}
      {errors.some(error => error.field === 'general') && (
        <div className="mb-4 p-3 bg-red-900 text-red-100 rounded-md">
          {errors.find(error => error.field === 'general')?.message}
        </div>
      )}

      {/* Bug 038: amber warning only — overlapping tables still save */}
      {overlapsOtherTable && (
        <div className="mb-4 p-3 bg-amber-900 text-amber-100 rounded-md" data-testid="table-overlap-warning">
          {t('tables.overlapWarning')}
        </div>
      )}

      <FormField label={t('tables.tableName')} htmlFor="table-name" error={getFieldError('name')}>
        <div className="relative">
          <VKeyboardInput
            id="table-name"
            k-type="full"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              // Clear field error when user starts typing
              if (getFieldError('name')) {
                setErrors(errors.filter(error => error.field !== 'name'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('name') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
            autoFocus
            required
          />
          <div className="absolute -right-5 top-3 w-4 h-4 bg-amber-500 rounded-full flex items-center justify-center text-xs text-slate-900 font-bold" title={t('tables.requiredField')}>
            !
          </div>
        </div>
      </FormField>

      {/* Room as tappable segmented buttons, not a dropdown */}
      <FormField label={t('tables.rooms')} htmlFor="table-room" error={getFieldError('roomId')}>
        <div id="table-room" className="flex flex-wrap gap-2" role="group" aria-label={t('tables.rooms')}>
          {rooms.map(room => (
            <button
              key={room.id}
              type="button"
              onClick={() => {
                setRoomId(room.id);
                if (getFieldError('roomId')) {
                  setErrors(errors.filter(error => error.field !== 'roomId'));
                }
              }}
              aria-pressed={roomId === room.id}
              className={`px-4 py-3 rounded-lg text-sm font-semibold transition min-h-11 ${
                roomId === room.id
                  ? 'bg-amber-700 text-white ring-2 ring-amber-400'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {room.name}
            </button>
          ))}
        </div>
      </FormField>

      <FormField label={t('tables.capacityLabel')} htmlFor="table-capacity" error={getFieldError('capacity')}>
        <VKeyboardInput
          id="table-capacity"
          k-type="numeric"
          type="number"
          min="1"
          value={capacity}
          onChange={(e) => {
            setCapacity(e.target.value);
            if (getFieldError('capacity')) {
              setErrors(errors.filter(error => error.field !== 'capacity'));
            }
          }}
          className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md"
        />
      </FormField>

      {/* Numbers behind an "Advanced" toggle: normal creation never requires
          typing coordinates — drag on the canvas instead. */}
      <details className="rounded-md border border-slate-700">
        <summary className="p-3 text-sm text-slate-300 cursor-pointer select-none">
          {t('tables.advancedPosition')}
        </summary>
        <div className="grid grid-cols-2 gap-3 p-3 pt-0">
          <FormField label={t('tables.xPosition')} htmlFor="table-x" error={getFieldError('position')}>
            <VKeyboardInput
              id="table-x"
              k-type="numeric"
              type="number"
              value={x}
              onChange={(e) => {
                setX(e.target.value);
                if (getFieldError('position')) {
                  setErrors(errors.filter(error => error.field !== 'position'));
                }
              }}
              className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md"
              required
            />
          </FormField>
          <FormField label={t('tables.yPosition')} htmlFor="table-y">
            <VKeyboardInput
              id="table-y"
              k-type="numeric"
              type="number"
              value={y}
              onChange={(e) => {
                setY(e.target.value);
                if (getFieldError('position')) {
                  setErrors(errors.filter(error => error.field !== 'position'));
                }
              }}
              className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md"
              required
            />
          </FormField>
          <FormField label={t('tables.width')} htmlFor="table-width" error={getFieldError('size')}>
            <VKeyboardInput
              id="table-width"
              k-type="numeric"
              type="number"
              value={width}
              onChange={(e) => {
                setWidth(e.target.value);
                if (getFieldError('size')) {
                  setErrors(errors.filter(error => error.field !== 'size'));
                }
              }}
              className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md"
              required
            />
          </FormField>
          <FormField label={t('tables.height')} htmlFor="table-height">
            <VKeyboardInput
              id="table-height"
              k-type="numeric"
              type="number"
              value={height}
              onChange={(e) => {
                setHeight(e.target.value);
                if (getFieldError('size')) {
                  setErrors(errors.filter(error => error.field !== 'size'));
                }
              }}
              className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md"
              required
            />
          </FormField>
        </div>
      </details>
    </FormModal>
  );
};

interface TableManagementProps {}

// Upload/remove the selected room's background image from the fullscreen
// editor. Success re-fetches rooms so the image layer appears immediately.
const BackgroundToolbar: React.FC<{ roomId: string | null }> = ({ roomId }) => {
  const { t } = useTranslation('admin');
  const { rooms, refreshData } = useTableContext();
  const { addToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const room = rooms.find(r => r.id === roomId);

  const applyBackground = async (action: (id: string) => Promise<Room>) => {
    if (!roomId) return;
    setIsBusy(true);
    try {
      await action(roomId);
      await refreshData();
      addToast(t('tables.backgroundUpdated'), 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : t('tables.unknownError');
      addToast(t('tables.backgroundUpdateFailed', { error: message }), 'error');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = ''; // allow re-selecting the same file after a failure
          if (file) void applyBackground(id => uploadRoomBackground(id, file));
        }}
      />
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={isBusy || !roomId}
        className="btn btn-secondary text-sm min-h-11"
      >
        {t('tables.uploadBackground')}
      </button>
      {room?.backgroundImage && (
        <button
          type="button"
          onClick={() => void applyBackground(id => removeRoomBackground(id))}
          disabled={isBusy}
          className="btn btn-secondary text-sm min-h-11"
        >
          {t('tables.removeBackground')}
        </button>
      )}
    </div>
  );
};

// Helper function to get quick tips based on active tab
const getQuickTips = (tab: 'layout' | 'rooms' | 'tables', t: (key: string) => string) => {
  switch(tab) {
    case 'layout':
      return [
        t('tables.tips.layout.tip1'),
        t('tables.tips.layout.tip2'),
        t('tables.tips.layout.tip3'),
        t('tables.tips.layout.tip4'),
        t('tables.tips.layout.tip5')
      ];
    case 'rooms':
      return [
        t('tables.tips.rooms.tip1'),
        t('tables.tips.rooms.tip2'),
        t('tables.tips.rooms.tip3'),
        t('tables.tips.rooms.tip4'),
        t('tables.tips.rooms.tip5')
      ];
    case 'tables':
      return [
        t('tables.tips.tables.tip1'),
        t('tables.tips.tables.tip2'),
        t('tables.tips.tables.tip3'),
        t('tables.tips.tables.tip4'),
        t('tables.tips.tables.tip5')
      ];
    default:
      return [];
  }
};

// "?" button in the page header toggling a dismissible hint popover —
// replaces the permanently visible quick-tips box.
const TipsPopover: React.FC<{ tips: string[] }> = ({ tips }) => {
  const { t } = useTranslation('admin');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-label={t('tables.quickTips')}
        title={t('tables.quickTips')}
        className="w-9 h-9 min-h-9 min-w-9 rounded-full bg-slate-700 hover:bg-slate-600 text-slate-200 font-bold flex items-center justify-center"
      >
        ?
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-11 z-30 w-80 max-w-[80vw] p-3 bg-slate-800 rounded-md border border-slate-700 shadow-xl">
            <h4 className="text-sm font-bold text-amber-400 mb-2">{t('tables.quickTips')}</h4>
            <ul className="text-xs text-slate-300 space-y-1">
              {tips.map((tip, index) => (
                <li key={index} className="flex items-start">
                  <span className="mr-2 text-amber-400">•</span>
                  {tip}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
};

// Room filter on the Tables tab must survive the page being unmounted when
// the admin navigates away and back (bug 041): component state resets on
// remount, so the last chip selection is parked here for the next mount.
let lastTableFilterRoomId: string | null = null;

export const TableManagement: React.FC<TableManagementProps> = () => {
  const { t } = useTranslation('admin');
  const {
    rooms,
    tables,
    selectedRoomId,
    setSelectedRoomId,
    layoutMode,
    setLayoutMode,
    isFetching,
    error,
    addRoom,
    addTable,
    deleteRoom,
    deleteTable,
    refreshData
  } = useTableContext();
  const { addToast } = useToast();

  const [activeTab, setActiveTab] = useState<'rooms' | 'tables' | 'layout'>('layout');
  const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | undefined>(undefined);
  const [deletingRoom, setDeletingRoom] = useState<Room | null>(null);
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<Table | undefined>(undefined);
  const [deletingTable, setDeletingTable] = useState<Table | null>(null);
  // Last refused-delete reason, shown inline in the ConfirmationModal (the
  // page-level banner is painted under the modal backdrop, so it is unreadable
  // while the modal is open).
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [tableModalPrefill, setTableModalPrefill] = useState<TableModalPrefill | undefined>(undefined);
  // Fullscreen layout editor (same TableLayoutEditor component as the inline one)
  const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
  // Explicit room filter for the Tables tab ("All rooms" | one room) —
  // visible chips instead of a side effect of the layout room selection.
  // Seeded from the module-level slot so it survives a tab re-entry remount.
  const [tableFilterRoomId, setTableFilterRoomId] = useState<string | null>(lastTableFilterRoomId);
  const changeTableFilterRoomId = (roomId: string | null) => {
    lastTableFilterRoomId = roomId;
    setTableFilterRoomId(roomId);
  };

  // Default the layout editor to the first room instead of an empty state.
  useEffect(() => {
    if (!selectedRoomId && rooms.length > 0) {
      setSelectedRoomId(rooms[0].id);
    }
  }, [selectedRoomId, rooms, setSelectedRoomId]);

  // Suggest the room's next free number ("Table N+1").
  const nextTableName = (roomId: string | null): string => {
    if (!roomId) return '';
    const nums = tables
      .filter(tb => tb.roomId === roomId)
      .map(tb => {
        const match = /(?:^|\s)(\d+)\s*$/.exec(tb.name.trim());
        return match ? parseInt(match[1], 10) : NaN;
      })
      .filter(n => !isNaN(n));
    const next = (nums.length ? Math.max(...nums) : 0) + 1;
    return t('admin:tables.defaultTableName', { n: next });
  };

  const openCreateTableModal = (prefill?: TableModalPrefill) => {
    const roomId = prefill?.roomId ?? selectedRoomId ?? rooms[0]?.id;
    setTableModalPrefill({ name: nextTableName(roomId), ...prefill, roomId });
    setEditingTable(undefined);
    setIsTableModalOpen(true);
  };

  // Define keyboard shortcuts
  useKeyboardShortcuts([
    {
      key: 'r',
      ctrl: true,
      shift: true,
      callback: () => {
        // Ctrl+Shift+R: Refresh data
        refreshData();
      }
    },
    {
      key: 'l',
      ctrl: true,
      callback: () => {
        // Ctrl+L: Switch to layout tab
        setActiveTab('layout');
      }
    },
    {
      key: 'm',
      ctrl: true,
      callback: () => {
        // Ctrl+M: Switch to rooms tab
        setActiveTab('rooms');
      }
    },
    {
      key: 't',
      ctrl: true,
      callback: () => {
        // Ctrl+T: Switch to tables tab
        setActiveTab('tables');
      }
    },
    {
      key: '+',
      ctrl: true,
      callback: () => {
        // Ctrl++: Add new table when on tables tab, or add new room when on rooms tab
        if (activeTab === 'tables') {
          openCreateTableModal();
        } else if (activeTab === 'rooms') {
          setEditingRoom(undefined);
          setIsRoomModalOpen(true);
        }
      }
    },
    {
      key: 'd',
      ctrl: true,
      callback: () => {
        // Ctrl+D: Toggle edit mode on the layout canvas
        setLayoutMode(layoutMode === 'edit' ? 'view' : 'edit');
      }
    }
  ]);

  const handleRoomSave = () => {
    setIsRoomModalOpen(false);
    setEditingRoom(undefined);
    refreshData();
  };

  const handleTableSave = () => {
    setIsTableModalOpen(false);
    setEditingTable(undefined);
    setTableModalPrefill(undefined);
    refreshData();
  };

 const confirmDeleteRoom = async () => {
    if (deletingRoom) {
      try {
        await deleteRoom(deletingRoom.id);
        setDeleteError(null);
        // Capture the row before the state drops it: a 30s toast lets the
        // admin undo the deletion by re-creating the room (bug 039).
        const { name, description } = deletingRoom;
        addToast(t('tables.roomDeletedUndo', { name }), 'success', 30000, {
          label: t('common:buttons.undo'),
          onClick: () => {
            addRoom({ name, description: description || undefined })
              .catch(() => { /* the context already surfaces the error via toast */ });
          },
        });
        setDeletingRoom(null);
        if (selectedRoomId === deletingRoom.id) {
          setSelectedRoomId(null);
        }
      } catch (err) {
        // Server refused (e.g. room still has tables): keep the modal open and
        // show the reason inline. Server messages are localized elsewhere.
        setDeleteError(t('tables.deleteFailed', {
          error: err instanceof Error ? err.message : String(err)
        }));
      }
    }
 };

  const confirmDeleteTable = async () => {
    if (deletingTable) {
      try {
        await deleteTable(deletingTable.id);
        setDeleteError(null);
        // Capture the row before the state drops it: a 30s toast lets the
        // admin undo the deletion by re-creating the table (bug 039).
        const { name, roomId, x, y, width, height, capacity } = deletingTable;
        addToast(t('tables.tableDeletedUndo', { name }), 'success', 30000, {
          label: t('common:buttons.undo'),
          onClick: () => {
            addTable({
              name,
              roomId,
              x,
              y,
              width,
              height,
              ...(capacity != null ? { capacity } : {})
            }).catch(() => { /* the context already surfaces the error via toast */ });
          },
        });
        setDeletingTable(null);
      } catch (err) {
        setDeleteError(t('tables.deleteFailed', {
          error: err instanceof Error ? err.message : String(err)
        }));
      }
    }
  };

  // Tables tab: filter by the explicit chip row selection (null = all rooms)
  const roomTables = tableFilterRoomId
    ? tables.filter(table => table.roomId === tableFilterRoomId)
    : tables;

  // Helper function to get translated status
  const getTranslatedStatus = (status: Table['status']) => {
    switch (status) {
      case 'available':
        return t('tables.statusAvailable');
      case 'occupied':
        return t('tables.statusOccupied');
      case 'reserved':
        return t('tables.statusReserved');
      case 'unavailable':
        return t('tables.statusUnavailable');
      default:
        return t('tables.statusBillRequested');
    }
  };

  // Get quick tips based on active tab
  const quickTips = getQuickTips(activeTab, t);

  return (
    <div className="h-full flex flex-col">
      {error && (
        <div className="mb-4 p-3 bg-red-900 text-red-100 rounded-md">
          {error}
        </div>
      )}

      <div className="flex-shrink-0 mb-4">
        <div className="flex border-b border-slate-700">
<button
className={`btn min-h-11 ${activeTab === 'layout' ? 'bg-amber-700 hover:bg-amber-600 text-white' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('layout')}
title={t('tables.manageTableLayouts')}
>
{t('tables.layout')}
<span className="text-xs bg-slate-700 rounded-full px-1.5 h-5 flex items-center justify-center">{t('tables.shortcuts.layout')}</span>
</button>
<button
className={`btn min-h-11 ${activeTab === 'rooms' ? 'bg-amber-700 hover:bg-amber-600 text-white' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('rooms')}
title={t('tables.manageRoomOrganization')}
>
{t('tables.rooms')}
<span className="text-xs bg-slate-700 rounded-full px-1.5 h-5 flex items-center justify-center">{t('tables.shortcuts.rooms')}</span>
</button>
<button
className={`btn min-h-11 ${activeTab === 'tables' ? 'bg-amber-700 hover:bg-amber-600 text-white' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('tables')}
title={t('tables.manageIndividualTables')}
>
{t('tables.tables')}
<span className="text-xs bg-slate-700 rounded-full px-1.5 h-5 flex items-center justify-center">{t('tables.shortcuts.tables')}</span>
</button>
        </div>
      </div>

      <div className="flex-grow overflow-y-auto">
        {activeTab === 'layout' && (
          <div className="h-full flex flex-col min-h-0">
            <div className="flex-shrink-0">
              <PageHeader
                title={t('tables.layoutEditor')}
                actions={
                  <>
                    <TipsPopover tips={quickTips} />
                    <button
                      onClick={() => setIsFullscreenOpen(true)}
                      className="btn btn-secondary text-sm min-h-11"
                      title={t('tables.fullscreen')}
                    >
                      {t('tables.fullscreen')}
                    </button>
                  </>
                }
              />
            </div>
            <div className="flex-grow min-h-0">
              <TableLayoutEditor
                selectedRoomId={selectedRoomId}
                onCreateTableAt={(x, y) => openCreateTableModal({ x: String(x), y: String(y) })}
              />
            </div>
          </div>
        )}

        {activeTab === 'rooms' && (
          <div>
            <PageHeader
              title={t('tables.title')}
              actions={
                <>
                  <TipsPopover tips={quickTips} />
                  <button
                    onClick={() => { setEditingRoom(undefined); setIsRoomModalOpen(true); }}
                    className="btn btn-primary text-sm flex items-center gap-1"
                    title={t('tables.addNewRoom')}
                  >
                    {t('tables.addRoom')}
                    <span className="text-xs bg-slate-900 rounded-full w-4 h-4 flex items-center justify-center">+</span>
                  </button>
                </>
              }
            />

            <div className="mb-4 p-3 bg-slate-800 rounded-md border border-slate-700 text-sm text-slate-300">
              <p className="mb-1">{t('tables.roomsHelp')}</p>
              <p>{t('tables.roomsExamples')}</p>
            </div>

            {isFetching ? (
              <div className="text-center py-8 text-slate-50">{t('tables.loadingRooms')}</div>
            ) : (
              <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-2">
                {rooms.map(room => (
                  <div key={room.id} className="bg-slate-800 p-4 rounded-md flex justify-between items-center">
                    <div>
                      <p className="font-semibold">{room.name}</p>
                      <p className="text-sm text-slate-400">{room.description || t('tables.noDescription')}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => { setEditingRoom(room); setIsRoomModalOpen(true); }}
                        className="btn btn-info text-sm flex items-center gap-1"
                        title={t('tables.editRoomDetails')}
                      >
                        {t('tables.edit')}
                        <span className="text-xs">✎</span>
                      </button>
                      <button
                        onClick={() => { setDeleteError(null); setDeletingRoom(room); }}
                        className="btn btn-danger text-sm flex items-center gap-1"
                        title={t('tables.deleteRoom')}
                      >
                        {t('tables.delete')}
                        <span className="text-xs">✕</span>
                      </button>
                    </div>
                  </div>
                ))}

                {rooms.length === 0 && (
                  <div className="text-center py-12 bg-slate-800/50 rounded-lg border-2 border-dashed border-slate-700">
                    <div className="flex justify-center mb-4">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                      </svg>
                    </div>
                    <h3 className="text-lg font-bold text-slate-400 mb-2">{t('tables.noRooms')}</h3>
                    <p className="text-slate-500 mb-4 max-w-xs sm:max-w-md mx-auto">{t('tables.createFirstRoom')}</p>
                    <button
                      onClick={() => { setEditingRoom(undefined); setIsRoomModalOpen(true); }}
                      className="btn btn-primary inline-flex items-center gap-2"
                      title={t('tables.addFirstRoomTitle')}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M10 5a1 1 0 011 1v3h3a1 1 0 110 2h-3v3a1 1 0 11-2 0v-3H6a1 1 0 110-2h3V6a1 1 0 011-1z" clipRule="evenodd" />
                      </svg>
                      {t('tables.addYourFirstRoom')}
                    </button>
                    <div className="mt-6 text-left max-w-xs sm:max-w-md mx-auto">
                      <h4 className="text-sm font-bold text-slate-400 mb-2">{t('tables.roomExamples')}</h4>
                      <ul className="text-xs text-slate-500 space-y-1">
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.indoorDining')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.outdoorPatio')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.vipArea')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.privateRooms')}
                        </li>
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'tables' && (
          <div>
            <PageHeader
              title={t('tables.title')}
              actions={
                <>
                  <TipsPopover tips={quickTips} />
                  <button
                    onClick={() => openCreateTableModal()}
                    className="btn btn-primary text-sm flex items-center gap-1"
                    title={t('tables.addNewTable')}
                  >
                    {t('tables.addTable')}
                    <span className="text-xs bg-slate-900 rounded-full w-4 h-4 flex items-center justify-center">+</span>
                  </button>
                </>
              }
            />

            {/* Explicit room filter chips */}
            <div className="mb-4 flex flex-wrap gap-2">
              <button
                onClick={() => changeTableFilterRoomId(null)}
                aria-pressed={tableFilterRoomId === null}
                className={`px-4 py-2 rounded-full text-sm font-semibold transition min-h-11 ${
                  tableFilterRoomId === null
                    ? 'bg-amber-700 text-white'
                    : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                }`}
              >
                {t('tables.allRooms')}
              </button>
              {rooms.map(room => (
                <button
                  key={room.id}
                  onClick={() => changeTableFilterRoomId(room.id)}
                  aria-pressed={tableFilterRoomId === room.id}
                  className={`px-4 py-2 rounded-full text-sm font-semibold transition min-h-11 ${
                    tableFilterRoomId === room.id
                      ? 'bg-amber-700 text-white'
                      : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                  }`}
                >
                  {room.name}
                </button>
              ))}
            </div>

            {isFetching ? (
              <div className="text-center py-8 text-slate-500">{t('tables.loadingTables')}</div>
            ) : (
              <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-2">
                {roomTables.map(table => {
                  const room = rooms.find(r => r.id === table.roomId);
                  return (
                    <div key={table.id} className="bg-slate-800 p-4 rounded-md flex justify-between items-center">
                      <div>
                        <p className="font-semibold">{table.name}</p>
                        <p className="text-sm text-slate-400">
                          {t('tables.roomInfo', { name: room?.name || t('tables.unassigned') })} | {t('tables.statusLabel', { status: getTranslatedStatus(table.status) })}
                        </p>
                        <p className="text-xs text-slate-500">{t('tables.positionLabel', { x: table.x, y: table.y })} | {t('tables.sizeLabel', { width: table.width, height: table.height })}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => { setEditingTable(table); setTableModalPrefill(undefined); setIsTableModalOpen(true); }}
                          className="btn btn-info text-sm flex items-center gap-1"
                          title={t('tables.editTableDetails')}
                        >
                          {t('tables.edit')}
                          <span className="text-xs">✎</span>
                        </button>
                        <button
                          onClick={() => { setDeleteError(null); setDeletingTable(table); }}
                          className="btn btn-danger text-sm flex items-center gap-1"
                          title={t('tables.deleteTable')}
                        >
                          {t('tables.delete')}
                          <span className="text-xs">✕</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

                {roomTables.length === 0 && (
                  <div className="text-center py-12 bg-slate-800/50 rounded-lg border-2 border-dashed border-slate-700">
                    <div className="flex justify-center mb-4">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01" />
                      </svg>
                    </div>
                    <h3 className="text-lg font-bold text-slate-400 mb-2">
                      {tableFilterRoomId ? t('tables.noTablesInRoom') : t('tables.noTables')}
                    </h3>
                    <p className="text-slate-500 mb-4 max-w-xs sm:max-w-md mx-auto">
                      {tableFilterRoomId
                        ? t('tables.addFirstTableToRoom')
                        : t('tables.createFirstTable')}
                    </p>
                    <button
                      onClick={() => openCreateTableModal(tableFilterRoomId ? { roomId: tableFilterRoomId } : undefined)}
                      className="btn btn-primary inline-flex items-center gap-2"
                      title={t('tables.addFirstTableTitle')}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M10 5a1 1 0 011 1v3h3a1 1 0 110 2h-3v3a1 1 0 11-2 0v-3H6a1 1 0 110-2h3V6a1 1 0 011-1z" clipRule="evenodd" />
                      </svg>
                      {tableFilterRoomId ? t('tables.addTableToRoom') : t('tables.addYourFirstTable')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modals */}
      {isRoomModalOpen && (
        <RoomModal
          room={editingRoom}
          onClose={() => { setIsRoomModalOpen(false); setEditingRoom(undefined); }}
          onSave={handleRoomSave}
        />
      )}

      {isTableModalOpen && (
        <TableModal
          table={editingTable}
          rooms={rooms}
          prefill={tableModalPrefill}
          onClose={() => { setIsTableModalOpen(false); setEditingTable(undefined); setTableModalPrefill(undefined); }}
          onSave={handleTableSave}
        />
      )}

      {isFullscreenOpen && (
        <FormModal
          title={t('tables.fullscreenEditor')}
          maxWidth="full"
          hideSubmit
          onClose={() => setIsFullscreenOpen(false)}
          footer={
            <div className="flex items-center justify-between gap-2">
              <BackgroundToolbar roomId={selectedRoomId} />
              <button type="button" onClick={() => setIsFullscreenOpen(false)} className="btn btn-secondary">
                {t('tables.done')}
              </button>
            </div>
          }
        >
          <div className="h-[calc(100vh-14rem)] min-h-96">
            <TableLayoutEditor
              selectedRoomId={selectedRoomId}
              onCreateTableAt={(x, y) => openCreateTableModal({ x: String(x), y: String(y) })}
            />
          </div>
        </FormModal>
      )}

      <ConfirmationModal
        show={!!deletingRoom}
        title={t('confirmation.confirmDelete', { ns: 'common' })}
        message={t('tables.confirmDeleteRoom', { name: deletingRoom?.name })}
        onConfirm={confirmDeleteRoom}
        onCancel={() => setDeletingRoom(null)}
        error={deleteError}
      />

      <ConfirmationModal
        show={!!deletingTable}
        title={t('confirmation.confirmDelete', { ns: 'common' })}
        message={t('tables.confirmDeleteTable', { name: deletingTable?.name })}
        onConfirm={confirmDeleteTable}
        onCancel={() => setDeletingTable(null)}
        error={deleteError}
      />

      {/* Loading overlay */}
      {isFetching && <LoadingOverlay message={t('tables.loadingTablesRooms')} />}
    </div>
 );
};
