import React from 'react';
import type {
  User, Product, Category, OrderItem, ProductVariant, Settings,
  Transaction, Tab, Till, StockItem, StockAdjustment, OrderActivityLog,
  Room, Table, TableCheck, TaxRate
} from '@shared/types';
import type { FloorPlanSection } from './UIStateContext';
import type { PayTableOrderPayload } from '../services/tableCheckService';
import { useSessionContext } from './SessionContext';
import { useGlobalDataContext } from './GlobalDataContext';
import { useOrderContext } from './OrderContext';
import { useUIStateContext } from './UIStateContext';
import { usePaymentContext } from './PaymentContext';
import { useTabManagementContext } from './TabManagementContext';
import { useTableCheckContext } from './TableCheckContext';

// Combined AppContext interface that brings together all the separate contexts
interface AppContextType {
  // Global App Data
  appData: {
    products: Product[];
    categories: Category[];
    users: User[];
    tills: Till[];
    settings: Settings | null;
    transactions: Transaction[];
    tabs: Tab[];
    stockItems: StockItem[];
    stockAdjustments: StockAdjustment[];
    orderActivityLogs: OrderActivityLog[];
    rooms: Room[];
    tables: Table[];
    tableChecks: TableCheck[];
    taxRates: TaxRate[];
  };
  isLoading: boolean;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;

  // Session State
  currentUser: User | null;
  setCurrentUser: React.Dispatch<React.SetStateAction<User | null>>;
  assignedTillId: number | null;
  setAssignedTillId: React.Dispatch<React.SetStateAction<number | null>>;
  isAdminPanelOpen: boolean;
  setIsAdminPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;

  // Order State
  orderItems: OrderItem[];
  setOrderItems: React.Dispatch<React.SetStateAction<OrderItem[]>>;
  isLoadingOrderSession: boolean;
  setIsLoadingOrderSession: React.Dispatch<React.SetStateAction<boolean>>;
  activeTab: Tab | null;
  setActiveTab: React.Dispatch<React.SetStateAction<Tab | null>>;

 // Modal & surface State
 isPaymentModalOpen: boolean;
  setIsPaymentModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  floorPlanSection: FloorPlanSection;
  setFloorPlanSection: React.Dispatch<React.SetStateAction<FloorPlanSection>>;

  // Computed Values
  makableVariantIds: Set<number>;
  currentTillName: string;

  // Handlers
  handleLogin: (user: User) => void;
  handleLogout: () => void;
  handleTillSelect: (tillId: number) => void;
 handleAssignDevice: (tillId: number) => void;
  handleAddToCart: (variant: ProductVariant, product: Product) => void;
  handleUpdateQuantity: (orderItemId: string, newQuantity: number) => void;
  clearOrder: (logActivity?: boolean) => void;
  handleConfirmPayment: (paymentMethod: string, tip: number, discount: number, discountReason: string, idempotencyKey: string, issueReceipt?: boolean) => Promise<void>;
  handleConfirmPartialPayment: (paymentMethod: string, items: OrderItem[], tip: number, idempotencyKey: string, issueReceipt?: boolean) => Promise<boolean>;
  handleCreateTab: (name?: string, items?: OrderItem[]) => Promise<boolean>;
  handleAddToTab: (tabId: number) => Promise<void>;
  handleLoadTab: (tabId: number) => Promise<boolean>;
  handleSaveTab: () => Promise<void>;
  handleCloseTab: (tabId: number) => Promise<void>;
  handleUpdateTab: (tabId: number, changes: { name: string; items: OrderItem[] }) => Promise<Tab | null>;
  // Table check (table-service) handlers — parallel to the tab handlers above.
  handleCreateCheck: (tableId: string, name?: string) => Promise<void>;
  handleLoadCheck: (checkId: string) => Promise<boolean>;
  handleSaveCheck: () => Promise<void>;
  handleAddToCheck: (checkId: string) => Promise<void>;
  handleCloseCheck: (checkId: string) => Promise<void>;
  handleRequestBill: (checkId: string) => Promise<void>;
  handleUpdateCheck: (checkId: string, changes: { name: string; items: OrderItem[] }) => Promise<TableCheck | null>;
  handlePayOrderItems: (checkId: string, payload: PayTableOrderPayload) => Promise<TableCheck | null>;
  handleTransfer: (
    source: { kind: 'check' | 'tab'; id: string | number },
    destination: { kind: 'check' | 'tab'; id?: string | number; newName?: string },
    itemsToMove: OrderItem[]
  ) => Promise<void>;
  activeTableCheck: TableCheck | null;
  fetchData: () => Promise<void>;
  debouncedFetchData: () => void;
}

// Combined hook that provides access to all contexts
export const useAppContext = () => {
  const sessionContext = useSessionContext();
  const globalDataContext = useGlobalDataContext();
  const orderContext = useOrderContext();
  const uiStateContext = useUIStateContext();
  const paymentContext = usePaymentContext();
  const tabManagementContext = useTabManagementContext();
  const tableCheckContext = useTableCheckContext();

  const contextValue: AppContextType = {
    // Global App Data
    appData: globalDataContext.appData,
    isLoading: globalDataContext.isLoading,
    setIsLoading: globalDataContext.setIsLoading,

    // Session State
    currentUser: sessionContext.currentUser,
    setCurrentUser: sessionContext.setCurrentUser,
    assignedTillId: sessionContext.assignedTillId,
    setAssignedTillId: sessionContext.setAssignedTillId,
    isAdminPanelOpen: sessionContext.isAdminPanelOpen,
    setIsAdminPanelOpen: sessionContext.setIsAdminPanelOpen,

    // Order State
    orderItems: orderContext.orderItems,
    setOrderItems: orderContext.setOrderItems,
    isLoadingOrderSession: orderContext.isLoadingOrderSession,
    setIsLoadingOrderSession: orderContext.setIsLoadingOrderSession,
    activeTab: orderContext.activeTab,
    setActiveTab: orderContext.setActiveTab,
    activeTableCheck: orderContext.activeTableCheck,

    // Modal & surface State
    isPaymentModalOpen: uiStateContext.isPaymentModalOpen,
    setIsPaymentModalOpen: uiStateContext.setIsPaymentModalOpen,
    floorPlanSection: uiStateContext.floorPlanSection,
    setFloorPlanSection: uiStateContext.setFloorPlanSection,

    // Computed Values
    makableVariantIds: globalDataContext.makableVariantIds,
    currentTillName: globalDataContext.currentTillName,

    // Handlers
    handleLogin: sessionContext.handleLogin,
    handleLogout: sessionContext.handleLogout,
    handleTillSelect: sessionContext.handleTillSelect,
    handleAssignDevice: sessionContext.handleAssignDevice,
    handleAddToCart: orderContext.handleAddToCart,
    handleUpdateQuantity: orderContext.handleUpdateQuantity,
    clearOrder: orderContext.clearOrder,
    handleConfirmPayment: paymentContext.handleConfirmPayment,
    handleConfirmPartialPayment: paymentContext.handleConfirmPartialPayment,
    handleCreateTab: tabManagementContext.handleCreateTab,
    handleAddToTab: tabManagementContext.handleAddToTab,
    handleLoadTab: tabManagementContext.handleLoadTab,
    handleSaveTab: tabManagementContext.handleSaveTab,
    handleCloseTab: tabManagementContext.handleCloseTab,
    handleUpdateTab: tabManagementContext.handleUpdateTab,
    handleCreateCheck: tableCheckContext.handleCreateCheck,
    handleLoadCheck: tableCheckContext.handleLoadCheck,
    handleSaveCheck: tableCheckContext.handleSaveCheck,
    handleAddToCheck: tableCheckContext.handleAddToCheck,
    handleCloseCheck: tableCheckContext.handleCloseCheck,
    handleRequestBill: tableCheckContext.handleRequestBill,
    handleTransfer: tableCheckContext.handleTransfer,
    handleUpdateCheck: tableCheckContext.handleUpdateCheck,
    handlePayOrderItems: tableCheckContext.handlePayOrderItems,
    fetchData: globalDataContext.fetchData,
    debouncedFetchData: globalDataContext.debouncedFetchData
  };

  return contextValue;
};