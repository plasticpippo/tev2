import React from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router-dom';
import type { BusinessSettings, Settings } from '@shared/types';
import { LanguageSettings } from '../../LanguageSettings';
import { BusinessInfoSettings } from '../../BusinessInfoSettings';
import { useToast } from '../../../contexts/ToastContext';
import type { SettingsOutletContext } from './SettingsView';

interface GeneralSettingsViewProps {
  business?: BusinessSettings;
  onBusinessInfoUpdate: (settings: BusinessSettings) => void | Promise<void>;
  features?: Settings['features'];
  onFeaturesUpdate: (features: NonNullable<Settings['features']>) => void | Promise<void>;
}

// Admin-set feature toggles. UI-gating only: a disabled feature hides its
// entry points; existing open tabs/checks stay reachable so nothing with an
// open balance is orphaned. Backend routes are unaffected by design.
const FeatureToggles: React.FC<{
  features: NonNullable<Settings['features']>;
  onUpdate: (features: NonNullable<Settings['features']>) => void | Promise<void>;
}> = ({ features, onUpdate }) => {
  const { t } = useTranslation('admin');
  const { addToast } = useToast();

  const toggles = [
    { key: 'tabs' as const, label: t('settings.features.tabs') },
    { key: 'tables' as const, label: t('settings.features.tables') },
    { key: 'invoices' as const, label: t('settings.features.invoices') },
    { key: 'customers' as const, label: t('settings.features.customers') },
    { key: 'inventory' as const, label: t('settings.features.inventory') },
  ];

  return (
    <div className="space-y-4">
      {toggles.map(({ key, label }) => (
        <div key={key} className="flex items-center justify-between gap-4 py-2" role="group" aria-label={label}>
          <span className="text-white font-medium">{label}</span>
          <button
            type="button"
            role="switch"
            aria-checked={features[key]}
            onClick={async () => {
              try {
                // Await the real PUT so the success toast only shows on 2xx; a rejected save shows the error toast below.
                await onUpdate({ ...features, [key]: !features[key] });
                addToast(t('settings.autoSaveSuccess'), 'success');
              } catch {
                addToast(t('settings.unknownError'), 'error');
              }
            }}
            className={`relative inline-flex h-7 w-14 items-center rounded-full transition min-h-11 md:min-h-0 ${
              features[key] ? 'bg-green-600' : 'bg-slate-600'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                features[key] ? 'translate-x-8' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      ))}
    </div>
  );
};

export const GeneralSettingsView: React.FC<GeneralSettingsViewProps> = ({ business, onBusinessInfoUpdate, features, onFeaturesUpdate }) => {
  const { t } = useTranslation('admin');
  const { setBusinessDirty } = useOutletContext<SettingsOutletContext>();

  return (
    <div className="space-y-10">
      <section>
        <LanguageSettings />
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.tabs.businessInfo')}</h3>
        <BusinessInfoSettings settings={business} onUpdate={onBusinessInfoUpdate} onDirtyChange={setBusinessDirty} />
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.features.title')}</h3>
        {features ? (
          <FeatureToggles features={features} onUpdate={onFeaturesUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.features.unavailable')}</p>
        )}
      </section>
    </div>
  );
};
