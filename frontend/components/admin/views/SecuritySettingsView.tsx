import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, getAuthHeaders } from '../../../services/apiBase';
import { useToast } from '../../../contexts/ToastContext';
import type { Settings } from '@shared/types';

const modes = ['PASSWORD', 'PIN', 'USER_LIST', 'USER_LIST_PIN'] as const;

type StaffLoginMode = (typeof modes)[number];

// Staff login mode + owner session length (per-tenant, backend-enforced).
const LoginSecuritySettings: React.FC<{
  login: NonNullable<Settings['login']>;
  onUpdate: (login: NonNullable<Settings['login']>) => void | Promise<void>;
}> = ({ login, onUpdate }) => {
  const { t } = useTranslation('admin');
  const { addToast } = useToast();

  const autoApply = async (login: NonNullable<Settings['login']>) => {
    try {
      // Await the real PUT so the success toast only shows on 2xx; a rejected save shows the error toast below.
      await onUpdate(login);
      addToast(t('settings.autoSaveSuccess'), 'success');
    } catch {
      addToast(t('settings.unknownError'), 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <label htmlFor="staff-login-mode" className="block text-white font-medium mb-1">{t('settings.login.staffLoginMode')}</label>
        <p className="text-slate-400 text-sm mb-2">{t('settings.login.staffLoginModeDescription')}</p>
        <select
          id="staff-login-mode"
          value={login.staffLoginMode}
          onChange={(e) => autoApply({ ...login, staffLoginMode: e.target.value as StaffLoginMode })}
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
          onChange={(e) => autoApply({ ...login, ownerTokenDays: Number(e.target.value) })}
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
  onUpdate: (policy: NonNullable<Settings['passwordPolicy']>) => void | Promise<void>;
}> = ({ policy, onUpdate }) => {
  const { t } = useTranslation('admin');
  const { addToast } = useToast();

  const autoApply = async (policy: NonNullable<Settings['passwordPolicy']>) => {
    try {
      // Await the real PUT so the success toast only shows on 2xx; a rejected save shows the error toast below.
      await onUpdate(policy);
      addToast(t('settings.autoSaveSuccess'), 'success');
    } catch {
      addToast(t('settings.unknownError'), 'error');
    }
  };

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
          onChange={(e) => autoApply({ ...policy, passwordMinLength: Number(e.target.value) })}
          className="w-24 p-3 bg-slate-800 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none"
        />
      </div>
      {toggles.map(({ key, label }) => (
        <label key={key} className="flex items-center gap-3 text-white font-medium">
          <input
            type="checkbox"
            checked={policy[key]}
            onChange={(e) => autoApply({ ...policy, [key]: e.target.checked })}
            className="w-5 h-5 accent-amber-600"
          />
          {label}
        </label>
      ))}
      <p className="text-slate-400 text-sm">{t('settings.security.passwordPolicyScopeNote')}</p>
    </div>
  );
};

// Security settings tab: 2FA self-service, tenant login policy, password policy.
// Two-factor (Google Authenticator) for the logged-in account.
// Backend: GET /api/users/me/totp (start enroll) → POST .../verify (enable)
//          DELETE /api/users/me/totp with a code (disable).
export const SecuritySettingsView: React.FC<{
  login?: Settings['login'];
  onLoginUpdate: (login: NonNullable<Settings['login']>) => void | Promise<void>;
  passwordPolicy?: Settings['passwordPolicy'];
  onPasswordPolicyUpdate: (policy: NonNullable<Settings['passwordPolicy']>) => void | Promise<void>;
}> = ({ login, onLoginUpdate, passwordPolicy, onPasswordPolicyUpdate }) => {
  const { t } = useTranslation('auth');
  const [enrollment, setEnrollment] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const call = async (method: string, path: string, body?: object) => {
    const r = await fetch(apiUrl(path), {
      method,
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      credentials: 'include',
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };

  const startEnroll = async () => {
    setMsg(''); setBusy(true);
    try {
      const data = await call('GET', '/api/users/me/totp');
      setEnrollment({ qrDataUrl: data.qrDataUrl, secret: data.secret });
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  };

  const confirm = async () => {
    setMsg(''); setBusy(true);
    try {
      await call('POST', '/api/users/me/totp/verify', { code });
      setEnrollment(null); setCode(''); setEnabled(true);
      setMsg(t('totp.enabledOk'));
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  };

  const disable = async () => {
    setMsg(''); setBusy(true);
    try {
      await call('DELETE', '/api/users/me/totp', { code });
      setCode(''); setEnabled(false);
      setMsg(t('totp.disabledOk'));
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-10">
      <section>
        <h3 className="text-xl font-bold text-white">{t('totp.title')}</h3>
        <p className="text-slate-400 text-sm">{t('totp.explain')}</p>

        {!enrollment && (
          enabled !== false && (
            <div className="space-y-2">
              <button
                onClick={startEnroll}
                disabled={busy}
                className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 rounded-md disabled:bg-slate-600"
              >
                {t('totp.start')}
              </button>
              <button
                onClick={disable}
                disabled={busy}
                className="ml-2 bg-slate-700 hover:bg-slate-600 text-white font-bold py-2 px-4 rounded-md disabled:bg-slate-600"
              >
                {t('totp.disable')}
              </button>
            </div>
          )
        )}

        {enrollment && (
          <div className="space-y-3">
            <img src={enrollment.qrDataUrl} alt="TOTP QR" className="w-48 h-48 bg-white p-2 rounded-md" />
            <p className="text-xs text-slate-400 break-all">{t('totp.manualKey')}: {enrollment.secret}</p>
            <input
              type="text"
              inputMode="numeric"
              autoFocus
              placeholder={t('totp.codePlaceholder')}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md"
            />
            <button
              onClick={confirm}
              disabled={busy || code.length < 6}
              className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 rounded-md disabled:bg-slate-600"
            >
              {t('totp.confirm')}
            </button>
          </div>
        )}

        {msg && <p className="text-amber-400 text-sm">{msg}</p>}
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.login.title', { ns: 'admin' })}</h3>
        {login ? (
          <LoginSecuritySettings login={login} onUpdate={onLoginUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.unknownError', { ns: 'admin' })}</p>
        )}
      </section>
      <section>
        <h3 className="text-xl font-bold text-slate-300 border-t border-slate-700 pt-8">{t('settings.security.passwordPolicy', { ns: 'admin' })}</h3>
        {passwordPolicy ? (
          <PasswordPolicySettings policy={passwordPolicy} onUpdate={onPasswordPolicyUpdate} />
        ) : (
          <p className="text-slate-400">{t('settings.unknownError', { ns: 'admin' })}</p>
        )}
      </section>
    </div>
  );
};
