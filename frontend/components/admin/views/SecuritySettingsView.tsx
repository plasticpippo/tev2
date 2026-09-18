import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, getAuthHeaders } from '../../../services/apiBase';

// Two-factor (Google Authenticator) self-service for the logged-in account.
// Backend: GET /api/users/me/totp (start enroll) → POST .../verify (enable)
//          DELETE /api/users/me/totp with a code (disable).
export const SecuritySettingsView: React.FC = () => {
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
    <div className="max-w-md space-y-4">
      <h2 className="text-xl font-bold text-white">{t('totp.title')}</h2>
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
    </div>
  );
};
