import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BusinessSettings } from '@shared/types';
import { LanguageSettings } from '../../LanguageSettings';
import { BusinessInfoSettings } from '../../BusinessInfoSettings';

interface GeneralSettingsViewProps {
  business?: BusinessSettings;
  onBusinessInfoUpdate: (settings: BusinessSettings) => void;
}

export const GeneralSettingsView: React.FC<GeneralSettingsViewProps> = ({ business, onBusinessInfoUpdate }) => {
  const { t } = useTranslation('admin');

  return (
    <div className="space-y-10">
      <section>
        <LanguageSettings />
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.tabs.businessInfo')}</h3>
        <BusinessInfoSettings settings={business} onUpdate={onBusinessInfoUpdate} />
      </section>
    </div>
  );
};
