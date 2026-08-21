import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTableContext, type LayoutMode } from './TableContext';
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
        await addRoom({ name: sanitizedName, description: description || undefined, tables: [] });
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

interface TableModalProps {
  table?: Table;
  rooms: Room[];
  onClose: () => void;
  onSave: () => void;
}

const TableModal: React.FC<TableModalProps> = ({ table, rooms, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(table?.name || '');
  const [roomId, setRoomId] = useState(table?.roomId || '');
  const [x, setX] = useState(table?.x.toString() || '50');
  const [y, setY] = useState(table?.y.toString() || '50');
  const [width, setWidth] = useState(table?.width.toString() || '80');
  const [height, setHeight] = useState(table?.height.toString() || '80');
  const [status, setStatus] = useState<Table['status']>(table?.status || 'available');
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { addTable, updateTable, tables } = useTableContext();
  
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
    
    // Validate table data
    const tableData = {
      name: sanitizedName,
      roomId,
      x: parseFloat(x),
      y: parseFloat(y),
      width: parseFloat(width),
      height: parseFloat(height),
      status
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
        await addTable({ ...tableData, room: {} as Room, tabs: [] });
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

      <FormField label={t('tables.rooms')} htmlFor="table-room" error={getFieldError('roomId')}>
        <div className="relative">
          <select
            id="table-room"
            value={roomId}
            onChange={(e) => {
              setRoomId(e.target.value);
              // Clear field error when user selects a new value
              if (getFieldError('roomId')) {
                setErrors(errors.filter(error => error.field !== 'roomId'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('roomId') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
            required
          >
            <option value="">{t('tables.selectRoom')}</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>{room.name}</option>
            ))}
          </select>
          <div className="absolute -right-5 top-3 w-4 h-4 bg-amber-500 rounded-full flex items-center justify-center text-xs text-slate-900 font-bold" title={t('tables.requiredField')}>
            !
          </div>
        </div>
      </FormField>

      <div className="grid grid-cols-2 gap-4">
        <FormField label={t('tables.xPosition')} htmlFor="table-x" error={getFieldError('position')}>
          <VKeyboardInput
            id="table-x"
            k-type="numeric"
            type="number"
            value={x}
            onChange={(e) => {
              setX(e.target.value);
              // Clear field error when user starts typing
              if (getFieldError('position')) {
                setErrors(errors.filter(error => error.field !== 'position'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('position') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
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
              // Clear field error when user starts typing
              if (getFieldError('position')) {
                setErrors(errors.filter(error => error.field !== 'position'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('position') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
            required
          />
        </FormField>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <FormField label={t('tables.width')} htmlFor="table-width" error={getFieldError('size')}>
          <VKeyboardInput
            id="table-width"
            k-type="numeric"
            type="number"
            value={width}
            onChange={(e) => {
              setWidth(e.target.value);
              // Clear field error when user starts typing
              if (getFieldError('size')) {
                setErrors(errors.filter(error => error.field !== 'size'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('size') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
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
              // Clear field error when user starts typing
              if (getFieldError('size')) {
                setErrors(errors.filter(error => error.field !== 'size'));
              }
            }}
            className={`w-full p-3 bg-slate-800 border ${
              getFieldError('size') ? 'border-red-500' : 'border-slate-700'
            } rounded-md`}
            required
          />
        </FormField>
      </div>

      <FormField label={t('tables.status')} htmlFor="table-status" error={getFieldError('status')}>
        <select
          id="table-status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as Table['status']);
            // Clear field error when user selects a new value
            if (getFieldError('status')) {
              setErrors(errors.filter(error => error.field !== 'status'));
            }
          }}
          className={`w-full p-3 bg-slate-800 border ${
            getFieldError('status') ? 'border-red-500' : 'border-slate-700'
          } rounded-md`}
        >
          <option value="available">{t('tables.statusAvailable')}</option>
          <option value="occupied">{t('tables.statusOccupied')}</option>
          <option value="reserved">{t('tables.statusReserved')}</option>
          <option value="unavailable">{t('tables.statusUnavailable')}</option>
        </select>
      </FormField>
    </FormModal>
  );
};

interface TableManagementProps {}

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
    deleteRoom,
    deleteTable,
    refreshData
  } = useTableContext();
  
  const [activeTab, setActiveTab] = useState<'rooms' | 'tables' | 'layout'>('layout');
  const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | undefined>(undefined);
  const [deletingRoom, setDeletingRoom] = useState<Room | null>(null);
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<Table | undefined>(undefined);
  const [deletingTable, setDeletingTable] = useState<Table | null>(null);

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
          setEditingTable(undefined);
          setIsTableModalOpen(true);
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
        // Ctrl+D: Toggle layout mode (view/edit/drag)
        const modes: LayoutMode[] = ['view', 'edit', 'drag'];
        const currentIndex = modes.indexOf(layoutMode);
        const nextIndex = (currentIndex + 1) % modes.length;
        setLayoutMode(modes[nextIndex]);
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
    refreshData();
  };

 const confirmDeleteRoom = async () => {
    if (deletingRoom) {
      await deleteRoom(deletingRoom.id);
      setDeletingRoom(null);
      if (selectedRoomId === deletingRoom.id) {
        setSelectedRoomId(null);
      }
    }
 };

  const confirmDeleteTable = async () => {
    if (deletingTable) {
      await deleteTable(deletingTable.id);
      setDeletingTable(null);
    }
 };

  // Filter tables to show only those in the selected room when in tables tab
  const roomTables = selectedRoomId
    ? tables.filter(table => table.roomId === selectedRoomId)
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
        return status;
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
className={`btn min-h-11 ${activeTab === 'layout' ? 'btn-primary' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('layout')}
title={t('tables.manageTableLayouts')}
>
{t('tables.layout')}
<span className="text-xs bg-slate-700 rounded-full w-5 h-5 flex items-center justify-center">L</span>
</button>
<button
className={`btn min-h-11 ${activeTab === 'rooms' ? 'btn-primary' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('rooms')}
title={t('tables.manageRoomOrganization')}
>
{t('tables.rooms')}
<span className="text-xs bg-slate-700 rounded-full w-5 h-5 flex items-center justify-center">M</span>
</button>
<button
className={`btn min-h-11 ${activeTab === 'tables' ? 'btn-primary' : 'btn-secondary'} text-sm`}
onClick={() => setActiveTab('tables')}
title={t('tables.manageIndividualTables')}
>
{t('tables.tables')}
<span className="text-xs bg-slate-700 rounded-full w-5 h-5 flex items-center justify-center">T</span>
</button>
        </div>
      </div>

      {/* Quick Tips Section */}
      <div className="mb-4 p-3 bg-slate-800 rounded-md border border-slate-700">
        <h4 className="text-sm font-bold text-amber-400 mb-2 flex items-center gap-2">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
          </svg>
          {t('tables.quickTips')}: {activeTab.charAt(0).toUpperCase() + activeTab.slice(1)}
        </h4>
        <ul className="text-xs text-slate-300 space-y-1">
          {quickTips.map((tip, index) => (
            <li key={index} className="flex items-start">
              <span className="mr-2 text-amber-400">•</span>
              {tip}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex-grow overflow-y-auto">
        {activeTab === 'layout' && (
          <div className="h-full">
            <PageHeader
              title={t('tables.layoutEditor')}
              actions={
                <>
                  <select
                    value={selectedRoomId || ''}
                    onChange={(e) => setSelectedRoomId(e.target.value || null)}
                    className="bg-slate-800 border border-slate-700 rounded-md p-2 text-sm"
                    title={t('tables.selectRoomFocus')}
                  >
                    <option value="">{t('tables.selectRoom')}</option>
                    {rooms.map(room => (
                      <option key={room.id} value={room.id}>{room.name}</option>
                    ))}
                  </select>
                  <select
                    value={layoutMode}
                    onChange={(e) => setLayoutMode(e.target.value as any)}
                    className="bg-slate-800 border border-slate-700 rounded-md p-2 text-sm"
                    title={t('tables.changeLayoutMode')}
                  >
                    <option value="view">{t('tables.viewMode')}</option>
                    <option value="edit">{t('tables.editMode')}</option>
                    <option value="drag">{t('tables.dragMode')}</option>
                  </select>
                </>
              }
            />
            <TableLayoutEditor selectedRoomId={selectedRoomId} />
            <div className="mt-4 text-xs text-slate-500">
              <p className="mb-1">{t('tables.viewModeDescription')}</p>
              <p className="mb-1">{t('tables.editModeDescription')}</p>
              <p>{t('tables.dragModeDescription')}</p>
            </div>
          </div>
        )}

        {activeTab === 'rooms' && (
          <div>
            <PageHeader
              title={t('tables.title')}
              actions={
                <button
                  onClick={() => { setEditingRoom(undefined); setIsRoomModalOpen(true); }}
                  className="btn btn-primary text-sm flex items-center gap-1"
                  title={t('tables.addNewRoom')}
                >
                  {t('tables.addRoom')}
                  <span className="text-xs bg-slate-900 rounded-full w-4 h-4 flex items-center justify-center">+</span>
                </button>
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
                        onClick={() => setDeletingRoom(room)}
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
                <button
                  onClick={() => { setEditingTable(undefined); setIsTableModalOpen(true); }}
                  className="btn btn-primary text-sm flex items-center gap-1"
                  title={t('tables.addNewTable')}
                >
                  {t('tables.addTable')}
                  <span className="text-xs bg-slate-900 rounded-full w-4 h-4 flex items-center justify-center">+</span>
                </button>
              }
            />
            
            <div className="mb-4 p-3 bg-slate-800 rounded-md border border-slate-700 text-sm text-slate-300">
              <p className="mb-1">{t('tables.tablesMustBeAssigned')}</p>
              <p>{t('tables.setStatusTracking')}</p>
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
                          onClick={() => { setEditingTable(table); setIsTableModalOpen(true); }}
                          className="btn btn-info text-sm flex items-center gap-1"
                          title={t('tables.editTableDetails')}
                        >
                          {t('tables.edit')}
                          <span className="text-xs">✎</span>
                        </button>
                        <button
                          onClick={() => setDeletingTable(table)}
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
                      {selectedRoomId ? t('tables.noTablesInRoom') : t('tables.noTables')}
                    </h3>
                    <p className="text-slate-500 mb-4 max-w-xs sm:max-w-md mx-auto">
                      {selectedRoomId
                        ? t('tables.addFirstTableToRoom')
                        : t('tables.createFirstTable')}
                    </p>
                    <button
                      onClick={() => { setEditingTable(undefined); setIsTableModalOpen(true); }}
                      className="btn btn-primary inline-flex items-center gap-2"
                      title={t('tables.addFirstTableTitle')}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M10 5a1 1 0 011 1v3h3a1 1 0 110 2h-3v3a1 1 0 11-2 0v-3H6a1 1 0 110-2h3V6a1 1 0 011-1z" clipRule="evenodd" />
                      </svg>
                      {selectedRoomId ? t('tables.addTableToRoom') : t('tables.addYourFirstTable')}
                    </button>
                    <div className="mt-6 text-left max-w-xs sm:max-w-md mx-auto">
                      <h4 className="text-sm font-bold text-slate-400 mb-2">{t('tables.proTips')}</h4>
                      <ul className="text-xs text-slate-500 space-y-1">
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.assignTablesToRooms')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.useDescriptiveNames')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.setAppropriateStatus')}
                        </li>
                        <li className="flex items-start">
                          <span className="mr-2 text-amber-400">•</span>
                          {t('tables.updatePositionsLayout')}
                        </li>
                      </ul>
                    </div>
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
          onClose={() => { setIsTableModalOpen(false); setEditingTable(undefined); }}
          onSave={handleTableSave}
        />
      )}
      
      <ConfirmationModal
        show={!!deletingRoom}
        title={t('confirmation.confirmDelete', { ns: 'common' })}
        message={t('tables.confirmDeleteRoom', { name: deletingRoom?.name })}
        onConfirm={confirmDeleteRoom}
        onCancel={() => setDeletingRoom(null)}
      />
      
      <ConfirmationModal
        show={!!deletingTable}
        title={t('confirmation.confirmDelete', { ns: 'common' })}
        message={t('tables.confirmDeleteTable', { name: deletingTable?.name })}
        onConfirm={confirmDeleteTable}
        onCancel={() => setDeletingTable(null)}
      />
      
      {/* Loading overlay */}
      {isFetching && <LoadingOverlay message={t('tables.loadingTablesRooms')} />}
    </div>
 );
};