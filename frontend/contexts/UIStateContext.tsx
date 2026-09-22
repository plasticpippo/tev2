import React, { createContext, useContext, useState, useMemo } from 'react';

// Floor-plan section: one of the rooms, or the "Bar" pseudo-room that lists
// open bar tabs next to the tables — one surface for every open order.
export type FloorPlanSection =
  | { kind: 'room'; id: string | null }
  | { kind: 'bar' };

interface UIStateContextType {
  isPaymentModalOpen: boolean;
  setIsPaymentModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  floorPlanSection: FloorPlanSection;
  setFloorPlanSection: React.Dispatch<React.SetStateAction<FloorPlanSection>>;
}

const UIStateContext = createContext<UIStateContextType | undefined>(undefined);

interface UIStateProviderProps {
  children: React.ReactNode;
}

export const UIStateProvider: React.FC<UIStateProviderProps> = ({ children }) => {
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  // null room id = "whichever room comes first" (FloorPlanView falls back).
  const [floorPlanSection, setFloorPlanSection] = useState<FloorPlanSection>({
    kind: 'room',
    id: null,
  });

  const value: UIStateContextType = useMemo(() => ({
    isPaymentModalOpen,
    setIsPaymentModalOpen,
    floorPlanSection,
    setFloorPlanSection
  }), [isPaymentModalOpen, floorPlanSection]);

  return (
    <UIStateContext.Provider value={value}>
      {children}
    </UIStateContext.Provider>
  );
};

export const useUIStateContext = () => {
  const context = useContext(UIStateContext);
  if (context === undefined) {
    throw new Error('useUIStateContext must be used within a UIStateProvider');
  }
  return context;
};
