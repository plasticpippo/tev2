import React from 'react';
import { NavLink } from 'react-router-dom';

export interface AdminTabItem {
  to: string;
  label: string;
  end?: boolean;
}

export const AdminTabs: React.FC<{ tabs: AdminTabItem[] }> = ({ tabs }) => (
  <div className="flex border-b border-slate-700 mb-6 overflow-x-auto" role="tablist">
    {tabs.map((tab) => (
      <NavLink
        key={tab.to}
        to={tab.to}
        end={tab.end}
        role="tab"
        className={({ isActive }) =>
          `px-4 py-3 min-h-11 font-semibold whitespace-nowrap border-b-2 transition
           ${isActive ? 'border-amber-500 text-amber-400' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
      >
        {tab.label}
      </NavLink>
    ))}
  </div>
);
