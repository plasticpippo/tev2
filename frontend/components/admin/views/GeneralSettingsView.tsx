import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BusinessSettings, Settings } from '@shared/types';
import { LanguageSettings } from '../../LanguageSettings';
import { BusinessInfoSettings } from '../../BusinessInfoSettings';

interface GeneralSettingsViewProps {
  business?: BusinessSettings;
  onBusinessInfoUpdate: (settings: BusinessSettings) => void;
  features?: Settings['features'];
  onFeaturesUpdate: (features: NonNullable<Settings['features']>) => void;
  login?: Settings['login'];
  onLoginUpdate: (login: NonNullable<Settings['login']>) => void;
  passwordPolicy?: Settings['passwordPolicy'];
  onPasswordPolicyUpdate: (policy: NonNullable<Settings['passwordPolicy']>) => void;
}

// Admin-set feature toggles. UI-gating only: a disabled feature hides its
// entry points; existing open tabs/checks stay reachable so nothing with an
// open balance is orphaned. Backend routes are unaffected by design.
const FeatureToggles: React.FC<{
  features: NonNullable<Settings['features']>;
  onUpdate: (features: NonNullable<Settings['features']>) => void;
}> = ({ features, onUpdate }) => {
  const { t } = useTranslation('admin');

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
            onClick={() => onUpdate({ ...features, [key]: !features[key] })}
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

const modes = ['PASSWORD', 'PIN', 'USER_LIST'] as const;

// Staff login mode + owner session length (per-tenant, backend-enforced).
const LoginSecuritySettings: React.FC<{
  login: NonNullable<Settings['login']>;
  onUpdate: (login: NonNullable<Settings['login']>) => void;
}> = ({ login, onUpdate }) => {
  const { t } = useTranslation('admin');

  return (
    <div className="space-y-6">
      <div>
        <label htmlFor="staff-login-mode" className="block text-white font-medium mb-1">{t('settings.login.staffLoginMode')}</label>
        <p className="text-slate-400 text-sm mb-2">{t('settings.login.staffLoginModeDescription')}</p>
        <select
          id="staff-login-mode"
          value={login.staffLoginMode}
          onChange={(e) => onUpdate({ ...login, staffLoginMode: e.target.value as 'PASSWORD' | 'PIN' | 'USER_LIST' })}
          className="w-full max-w-md p-3 bg-slate-800 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none"
        >
          {modes.map(m => (
            <option key={m} value={m}>{t(`settings.login.modes.${m}`)}</option>
          ))}
        </select>
        <p className="text-slate-400 text-sm mt-2">{t(`settings.login.modeDescriptions.${login.staffLoginMode}`)}</p>
        {login.staffLoginMode !== 'PASSWORD' && (
          <div className="bg-amber-900/30 border border-amber-600 text-amber-200 px-4 py-2 rounded-md mt-2 text-sm">
            {t('settings.login.nonPasswordWarning')}
          </div>
        )}
        {login.staffLoginMode === 'PIN' && (
          <p className="text-amber-400 text-sm mt-1">{t('settings.login.pinNote')}</p>
        )}
      </div>
      <div>
        <label htmlFor="owner-token-days" className="block text-white font-medium mb-1">{t('settings.login.ownerTokenDays')}</label>
        <p className="text-slate-400 text-sm mb-2">{t('settings.login.ownerTokenDaysDescription')}</p>
        <select
          id="owner-token-days"
          value={login.ownerTokenDays}
          onChange={(e) => onUpdate({ ...login, ownerTokenDays: Number(e.target.value) })}
          className="w-full max-w-md p-3 bg-slate-800 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none"
        >
          {[1,2,3,4,5,6,7].map(d => (
            <option key={d} value={d}>{t(d === 1 ? 'settings.login.days' : 'settings.login.days_other', { count: d })}</option>
          ))}
        </select>
      </div>
    </div>
  );
};

// Password policy (per-tenant, backend-enforced on new/changed passwords).
const PasswordPolicySettings: React.FC<{
  policy: NonNullable<Settings['passwordPolicy']>;
  onUpdate: (policy: NonNullable<Settings['passwordPolicy']>) => void;
}> = ({ policy, onUpdate }) => {
  const { t } = useTranslation('admin');

  const toggles = [
    { key: 'passwordRequireDigit' as const, label: t('settings.security.passwordRequireDigit') },
    { key: 'passwordRequireUppercase' as const, label: t('settings.security.passwordRequireUppercase') },
    { key: 'passwordRequireSymbol' as const, label: t('settings.security.passwordRequireSymbol') },
  ];

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="password-min-length" className="block text-white font-medium mb-1">{t('settings.security.passwordMinLength')}</label>
        <p className="text-slate-400 text-sm mb-2">{t('settings.security.passwordPolicyDescription')}</p>
        <input
          id="password-min-length"
          type="number"
          min={4}
          max={16}
          value={policy.passwordMinLength}
          onChange={(e) => onUpdate({ ...policy, passwordMinLength: Number(e.target.value) })}
          className="w-24 p-3 bg-slate-800 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none"
        />
      </div>
      {toggles.map(({ key, label }) => (
        <label key={key} className="flex items-center gap-3 text-white font-medium">
          <input
            type="checkbox"
            checked={policy[key]}
            onChange={(e) => onUpdate({ ...policy, [key]: e.target.checked })}
            className="w-5 h-5 accent-amber-600"
          />
          {label}
        </label>
      ))}
      <p className="text-slate-400 text-sm">{t('settings.security.passwordPolicyScopeNote')}</p>
    </div>
  );
};

export const GeneralSettingsView: React.FC<GeneralSettingsViewProps> = ({ business, onBusinessInfoUpdate, features, onFeaturesUpdate, login, onLoginUpdate, passwordPolicy, onPasswordPolicyUpdate }) => {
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
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.features.title')}</h3>
        {features ? (
          <FeatureToggles features={features} onUpdate={onFeaturesUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.features.unavailable')}</p>
        )}
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.login.title')}</h3>
        {login ? (
          <LoginSecuritySettings login={login} onUpdate={onLoginUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.unknownError')}</p>
        )}
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.security.passwordPolicy')}</h3>
        {passwordPolicy ? (
          <PasswordPolicySettings policy={passwordPolicy} onUpdate={onPasswordPolicyUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.unknownError')}</p>
        )}
      </section>
    </div>
  );
};
