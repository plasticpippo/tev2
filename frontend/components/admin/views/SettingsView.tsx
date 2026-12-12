import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import ConfirmationModal from '../../ConfirmationModal';

// Shared between the settings shell (owns the section nav + guard modal) and
// GeneralSettingsView (reports business-form dirtiness).
export interface SettingsOutletContext {
  setBusinessDirty: (dirty: boolean) => void;
}

// Renders the settings sub-navigation; the section views themselves are declared
// as child <Route>s of "/settings" in AdminPanel and render via <Outlet>
// (same pattern as the Inventory/Analytics hubs).
export const SettingsView: React.FC = () => {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();
  const [businessDirty, setBusinessDirty] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);

  const sections = [
    { key: 'general', label: t('settings.sections.general') },
    { key: 'business-day', label: t('settings.tabs.businessDay') },
    { key: 'tax', label: t('settings.tabs.tax') },
    { key: 'receipt', label: t('settings.tabs.receipt') },
    { key: 'email', label: t('settings.tabs.email') },
    { key: 'security', label: t('settings.tabs.security') },
    { key: 'backup', label: t('settings.tabs.backup') },
    { key: 'devices', label: t('settings.tabs.devices') },
  ];

  return (
    <div className="flex flex-col md:flex-row gap-6 h-full">
      <nav className="md:w-56 shrink-0 flex md:flex-col gap-1 overflow-x-auto" aria-label={t('navigation.settings')}>
        {sections.map((section) => (
          <NavLink
            key={section.key}
            to={`/settings/${section.key}`}
            onClick={(e) => {
              // Guard: business form has unsaved edits -> confirm before the
              // section switch discards them (modal, not native confirm).
              if (businessDirty) {
                e.preventDefault();
                setPendingPath(`/settings/${section.key}`);
              }
            }}
            className={({ isActive }) =>
              `px-4 py-3 min-h-11 rounded-md font-semibold whitespace-nowrap transition
               ${isActive ? 'bg-amber-600 text-white' : 'hover:bg-slate-700 text-slate-300'}`}
          >
            {section.label}
          </NavLink>
        ))}
      </nav>
      <div className="flex-grow overflow-y-auto min-w-0">
        <Outlet context={{ setBusinessDirty } satisfies SettingsOutletContext} />
      </div>

      <ConfirmationModal
        show={pendingPath !== null}
        message={t('settings.unsavedChangesWarning')}
        onConfirm={() => {
          const path = pendingPath;
          setPendingPath(null);
          setBusinessDirty(false);
          if (path) navigate(path);
        }}
        onCancel={() => setPendingPath(null)}
      />
    </div>
  );
};
