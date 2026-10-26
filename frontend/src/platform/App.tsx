import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '../../components/ui/FormField';
import {
  getToken,
  setToken as storeToken,
  clearToken,
  platformLogin,
  setUnauthorizedHandler,
} from './platformService';
import TenantConsole from './TenantConsole';

const LoginGate = ({ onLogin }: { onLogin: (token: string) => void }) => {
  const { t } = useTranslation('platform');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const token = await platformLogin(email, password);
      storeToken(token);
      onLogin(token);
    } catch (_err) {
      setError(t('login.error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-900 p-4">
      <form
        onSubmit={handleSubmit}
        className="bg-slate-800 rounded-lg shadow-xl w-full max-w-sm p-6 space-y-4 border border-slate-700"
      >
        <h1 className="text-xl font-bold text-amber-400 text-center">{t('login.title')}</h1>
        <FormField label={t('login.email')} htmlFor="platform-email">
          <input
            id="platform-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-slate-100"
            autoComplete="username"
          />
        </FormField>
        <FormField label={t('login.password')} htmlFor="platform-password">
          <input
            id="platform-password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-slate-100"
            autoComplete="current-password"
          />
        </FormField>
        {error && (
          <p className="text-red-400 text-sm" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="w-full btn btn-primary disabled:opacity-50"
        >
          {submitting ? t('common:buttons.loading') : t('login.submit')}
        </button>
      </form>
    </div>
  );
};

export default function App() {
  const [token, setToken] = useState<string | null>(getToken());

  useEffect(() => {
    // platformService calls this on any 401: drop the token and the gate reappears.
    setUnauthorizedHandler(() => {
      clearToken();
      setToken(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  if (!token) {
    return <LoginGate onLogin={setToken} />;
  }
  return <TenantConsole />;
}
