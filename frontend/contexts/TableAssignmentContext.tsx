import React, { createContext, useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Table } from '../../shared/types';
import { useGlobalDataContext } from './GlobalDataContext';
import { useUIStateContext } from './UIStateContext';
import { useToast } from './ToastContext';

// TableAssignmentContext is now a pure table-SELECTION state holder.
//
// Previously this was the coupling hub between tables and tabs: assigning a
// table silently created a fake "Table <name>" tab just to carry a tableId.
// That hack is gone. Tables are first-class via TableCheckContext; this context
// only tracks which table the cashier is currently working with so the floor
// plan and assignment modal can highlight it and drive check creation.

interface TableAssignmentContextType {
  assignedTable: Table | null;
  setAssignedTable: React.Dispatch<React.SetStateAction<Table | null>>;
  handleTableAssign: (tableId: string) => void;
  handleOpenTableAssignment: () => void;
  handleTableUnassign: () => void;
  clearTableAssignment: () => void;
}

const TableAssignmentContext = createContext<TableAssignmentContextType | undefined>(undefined);

interface TableAssignmentProviderProps {
  children: React.ReactNode;
}

export const TableAssignmentProvider: React.FC<TableAssignmentProviderProps> = ({ children }) => {
  const [assignedTable, setAssignedTable] = useState<Table | null>(null);
  const { t } = useTranslation();
  const { appData } = useGlobalDataContext();
  const { addToast } = useToast();
  const { setIsTableAssignmentModalOpen } = useUIStateContext();

  const handleTableAssign = (tableId: string) => {
    if (!tableId) {
      setAssignedTable(null);
      return;
    }
    const table = appData.tables.find(t => t.id === tableId);
    if (!table) {
      console.error(`Table with ID ${tableId} not found`);
      addToast(`Table with ID ${tableId} not found`, 'error');
      return;
    }
    // Selection only — no order/tab side effects. The floor-plan view /
    // TableCheckContext drives actual check creation on the selected table.
    setAssignedTable(table);
    setIsTableAssignmentModalOpen(false);
  };

  const handleOpenTableAssignment = () => {
    setIsTableAssignmentModalOpen(true);
  };

  const handleTableUnassign = () => {
    setAssignedTable(null);
  };

  const clearTableAssignment = () => {
    setAssignedTable(null);
  };

  const value: TableAssignmentContextType = {
    assignedTable,
    setAssignedTable,
    handleTableAssign,
    handleOpenTableAssignment,
    handleTableUnassign,
    clearTableAssignment,
  };

  return (
    <TableAssignmentContext.Provider value={value}>
      {children}
    </TableAssignmentContext.Provider>
  );
};

export const useTableAssignmentContext = () => {
  const context = useContext(TableAssignmentContext);
  if (context === undefined) {
    throw new Error('useTableAssignmentContext must be used within a TableAssignmentProvider');
  }
  return context;
};
