import React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

export const QuickActions: React.FC = () => {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();

  const actions = [
    { label: t('dashboard.actions.reports'), to: '/analytics' },
    { label: t('dashboard.actions.newProduct'), to: '/products?new=1' },
    { label: t('dashboard.actions.newUser'), to: '/users?new=1' },
    { label: t('dashboard.actions.backup'), to: '/settings/backup' },
  ];

  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((action) => (
        <button key={action.to} onClick={() => navigate(action.to)} className="btn btn-secondary min-h-11 px-4">
          {action.label}
        </button>
      ))}
    </div>
  );
};
