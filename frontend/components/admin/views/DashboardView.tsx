import React from 'react';
import type { Transaction, Tab, User, Till, Settings, StockItem } from '@shared/types';
import { ManagerDashboard } from '../../ManagerDashboard';
import { KpiCards } from '../../dashboard/KpiCards';
import { QuickActions } from '../../dashboard/QuickActions';

interface DashboardViewProps {
  transactions: Transaction[];
  tabs: Tab[];
  users: User[];
  tills: Till[];
  settings: Settings;
  currentUser: User;
  stockItems: StockItem[];
}

export const DashboardView: React.FC<DashboardViewProps> = (props) => {
  const { stockItems, ...managerDashboardProps } = props;

  return (
    <div className="flex flex-col gap-6 h-full">
      <KpiCards
        transactions={props.transactions}
        tabs={props.tabs}
        stockItems={stockItems}
        settings={props.settings}
      />
      <QuickActions />
      <div className="flex-grow min-h-0">
        <ManagerDashboard {...managerDashboardProps} />
      </div>
    </div>
  );
};
