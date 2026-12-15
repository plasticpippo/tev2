import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../src/i18n';
import * as userApi from '../services/userService';
import { loadPersistedState, updatePersistedState } from '../utils/persistState';
import type { User } from '@shared/types';
import { VKeyboardInput } from './VKeyboardInput';
import { useVirtualKeyboard } from './VirtualKeyboardContext';
import LanguageSwitcher from './LanguageSwitcher';

// 429 rate-limit message: show the actual wait when the backend sent a
// Retry-After (seconds), rounded up to whole minutes (min 1); the generic
// message otherwise. Shared by every login-family catch in this file.
export const rateLimitMessage = (t: (key: string, opts?: Record<string, unknown>) => string, retryAfter?: number): string =>
  retryAfter && retryAfter > 0
    ? t('errors.tooManyAttemptsWait', { minutes: Math.max(1, Math.ceil(retryAfter / 60)) })
    : t('errors.tooManyAttempts');

interface LoginScreenProps {
  onLogin: (user: User) => Promise<void> | void;
  assignedTillId: number | null;
  currentTillName: string;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin, assignedTillId, currentTillName }) => {
  const { t } = useTranslation('auth');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  // Self-service password reset views: forgot (request email) and reset
  // (spend the emailed token). The reset view is reached via the email link
  // `#reset=<token>` or from the forgot confirmation.
  const [resetView, setResetView] = useState<'login' | 'forgot' | 'reset'>('login');
  const [resetToken, setResetToken] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // Unbound machines: the company slug the user typed on the forgot form to
  // bind the device before the tenant-scoped reset request can go out.
  const [companySlug, setCompanySlug] = useState('');
  const [notice, setNotice] = useState('');
  const [staffList, setStaffList] = useState<Array<{ id: string; name: string; role: string }>>([]);
  // Tenant's staff login mode. Defaults to the classic form while tenant-info
  // is loading or unreachable.
  const [staffMode, setStaffMode] = useState<'PASSWORD' | 'PIN' | 'USER_LIST' | 'USER_LIST_PIN'>('PASSWORD');
  // Manager unlock (design option A): the OWNER/ADMIN session token that
  // authorizes staff-list + listLogin. React state ONLY — never persisted;
  // discarded on unmount.
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  // In USER_LIST_PIN mode: the tapped staff member awaiting their PIN.
  const [pinTarget, setPinTarget] = useState<{ id: string; name: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  // Stale-message guard: errors are stored as resolved (already-translated)
  // strings, so a language switch would leave them in the old language —
  // drop them and let the next submit regenerate in the current one.
  useEffect(() => {
    const clear = () => { setError(''); };
    i18n.on('languageChanged', clear);
    return () => { i18n.off('languageChanged', clear); };
  }, []);
  const [isLoading, setIsLoading] = useState(false);
  // Machine binding: which company this device belongs to (apex-domain cloud).
  // Re-read on each render so a completed owner login (which sets it) shows
  // the badge without a remount. Null on self-hosted / unbound machines.
  const [binding, setBinding] = useState(() => {
    const { tenantSlug, tenantName } = loadPersistedState();
    return tenantSlug ? { slug: tenantSlug, name: tenantName } : null;
  });
  const { closeKeyboard } = useVirtualKeyboard();

  useEffect(() => {
    // Email link `<spa-origin>/#reset=<token>` opens the reset form with the
    // token prefilled; the hash is consumed so a re-render never re-triggers.
    const m = window.location.hash.match(/^#reset=(.*)$/);
    if (m) {
      setResetToken(decodeURIComponent(m[1] || ''));
      setResetView('reset');
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    userApi.getTenantInfo().then((info) => {
      if (cancelled) return;
      const mode = info.staffLoginMode;
      if (mode === 'PIN' || mode === 'USER_LIST' || mode === 'USER_LIST_PIN' || mode === 'PASSWORD') {
        setStaffMode(mode);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // Tap-to-login staff list: fetched only after a manager unlock, WITH the
  // unlock token (the endpoint 401s without it). Re-fetched if the token
  // changes; the token itself is dropped on unmount.
  useEffect(() => {
    if (!unlockToken || (staffMode !== 'USER_LIST' && staffMode !== 'USER_LIST_PIN')) return;
    let cancelled = false;
    userApi.getStaffList(unlockToken).then(l => { if (!cancelled) setStaffList(l); }).catch(() => {});
    return () => { cancelled = true; };
  }, [unlockToken, staffMode]);
  useEffect(() => () => { setUnlockToken(null); setStaffList([]); }, []);
  const switchCompany = () => {
    // Unbind the machine: next login must be an owner email login.
    updatePersistedState({ tenantSlug: null, tenantName: null });
    setBinding(null);
    setUsername(''); setPassword(''); setError('');
  };

  const finishLogin = async (user: User) => {
    if (!assignedTillId) {
      if (user.role === 'Admin') {
        closeKeyboard();
        await onLogin(user);
      } else {
        setError(t('errors.tillNotConfigured'));
      }
    } else {
      closeKeyboard();
      await onLogin(user);
    }
  };

  const handleTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setIsLoading(true);
    try {
      const user = await userApi.loginTotp(pendingToken!, totpCode);
      setPendingToken(null); setTotpCode('');
      await finishLogin(user);
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidCredentials')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      const result = await userApi.login(username, password);

      // Second factor required — swap the form for the code prompt.
      if ((result as any).pending2fa) {
        setPendingToken((result as any).pendingToken);
        return;
      }
      // Owner email login may have (re)bound this machine — refresh the badge.
      const { tenantSlug, tenantName } = loadPersistedState();
      setBinding(tenantSlug ? { slug: tenantSlug, name: tenantName } : null);
      await finishLogin(result);
    } catch (err: any) {
      // Branch on the stable HTTP status set by userService.login
      // (backend returns { error } with 400/401/429/500), never on message text.
      if (err.status === 401) {
        setError(t('errors.invalidCredentials'));
      } else if (err.status === 400) {
        setError(t('errors.missingCredentials'));
      } else if (err.status === 429) {
        setError(rateLimitMessage(t, err.retryAfter));
      } else if (err.status && err.status >= 500) {
        setError(t('errors.serverError'));
      } else if (err.message && !err.message.includes('Failed to fetch')) {
        setError(t('errors.loginFailed'));
      } else {
        setError(t('errors.networkError'));
      }
    } finally {
        setIsLoading(false);
    }
  };

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      const result = await userApi.login(username, '', { mode: 'PIN', pin });
      if ((result as any).pending2fa) {
        setPendingToken((result as any).pendingToken);
        return;
      }
      const { tenantSlug, tenantName } = loadPersistedState();
      setBinding(tenantSlug ? { slug: tenantSlug, name: tenantName } : null);
      await finishLogin(result);
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidCredentials')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  // Self-service password reset: step 1 asks for the email; the response is
  // ALWAYS the same confirmation (the backend gives no account oracle).
  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setNotice(''); setIsLoading(true);
    try {
      if (!binding) {
        // Unbound machine (apex-domain company login): the reset endpoints are
        // tenant-scoped and 404 without the slug header, so bind the device
        // from the slug the user typed on the form first — no fetch without one.
        if (!companySlug) return;
        updatePersistedState({ tenantSlug: companySlug, tenantName: companySlug });
        setBinding({ slug: companySlug, name: companySlug });
      }
      await userApi.requestPasswordReset(username);
      setNotice(t('password.resetEmailSent'));
    } catch (err: any) {
      setError(err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  // Step 2: spend the emailed token. Success → message + back to login.
  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setNotice('');
    if (password !== confirmPassword) {
      setError(t('password.mismatch'));
      return;
    }
    setIsLoading(true);
    try {
      await userApi.resetPassword(username, resetToken, password);
      setResetView('login');
      setResetToken(''); setPassword(''); setConfirmPassword(''); setUsername('');
      setNotice(t('password.resetSuccess'));
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidResetToken')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  const backToLogin = () => {
    setResetView('login'); setResetToken(''); setPassword(''); setConfirmPassword('');
    setCompanySlug('');
    setError(''); setNotice('');
  };

  // STAGE 1 (unlock): OWNER/ADMIN password login. The token goes into React
  // state only; the password field is cleared immediately.
  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setIsLoading(true);
    try {
      const token = await userApi.unlock(username, password);
      setUnlockToken(token);
      setPassword('');
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidCredentials')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  // STAGE 2 (tap): USER_LIST — no secret, the unlock token authorizes it.
  const handleUserListLogin = async (u: { id: string; name: string }) => {
    if (!unlockToken) return;
    setError('');
    setIsLoading(true);
    try {
      const result = await userApi.login('', '', { mode: 'USER_LIST', listLogin: true, userId: u.id, token: unlockToken });
      const { tenantSlug, tenantName } = loadPersistedState();
      setBinding(tenantSlug ? { slug: tenantSlug, name: tenantName } : null);
      await finishLogin(result);
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidCredentials')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  // USER_LIST_PIN: staff taps their name, then enters their PIN.
  const handleListPinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTarget || !unlockToken) return;
    setError(''); setIsLoading(true);
    try {
      const result = await userApi.login('', '', { mode: 'USER_LIST_PIN', pin, listLogin: true, userId: pinTarget.id, token: unlockToken });
      const { tenantSlug, tenantName } = loadPersistedState();
      setBinding(tenantSlug ? { slug: tenantSlug, name: tenantName } : null);
      await finishLogin(result);
    } catch (err: any) {
      setError(err.status === 401 ? t('errors.invalidCredentials')
        : err.status === 429 ? rateLimitMessage(t, err.retryAfter)
        : err.status >= 500 ? t('errors.serverError') : t('errors.loginFailed'));
    } finally { setIsLoading(false); }
  };

  // Unbound machine = the company (owner email) login on the apex domain.
  // Give it its own look so owners can tell it apart from the staff login.
  const isCompanyLogin = !binding;

  // Shared-form styling: only the class strings branch on the variant, so the
  // staff login keeps its amber look verbatim while the company login goes sky/indigo.
  const fieldFocus = isCompanyLogin ? 'focus:ring-sky-500' : 'focus:ring-amber-500';
  const submitCls = isCompanyLogin
    ? 'w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 text-lg rounded-md transition disabled:bg-slate-600 disabled:cursor-wait'
    : 'w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 text-lg rounded-md transition disabled:bg-slate-600 disabled:cursor-wait';

  const forgotForm = (
    <form onSubmit={handleForgot} className="space-y-4">
      <p className="text-center text-slate-300 text-sm">{t('password.resetInstructions')}</p>
      <div>
        <label className="block text-slate-400 mb-1">{t('login.username')}</label>
        <VKeyboardInput
          autoOpenOnMount
          k-type="full"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      {!binding && (
        // Unbound: the slug is required to scope the reset request — the
        // inline company-bind step for the apex-domain owner-email login.
        <div>
          <label className="block text-slate-400 mb-1">{t('company.bound')}</label>
          <VKeyboardInput
            k-type="full"
            type="text"
            autoComplete="organization"
            value={companySlug}
            onChange={(e) => setCompanySlug(e.target.value)}
            className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
          />
          <p className="text-slate-500 text-xs mt-1">{t('company.slugPrompt')}</p>
        </div>
      )}
      <button
        type="submit"
        disabled={isLoading || !username || (!binding && !companySlug)}
        className={submitCls}
      >
        {isLoading ? t('login.loggingIn') : t('password.sendResetLink')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      <button
        type="button"
        onClick={backToLogin}
        className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
      >
        ← {t('login.title')}
      </button>
    </form>
  );

  const resetForm = (
    <form onSubmit={handleReset} className="space-y-4">
      <p className="text-center text-slate-300 text-sm">{t('password.reset')}</p>
      <div>
        <label className="block text-slate-400 mb-1">{t('login.username')}</label>
        <VKeyboardInput
          autoOpenOnMount
          k-type="full"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('password.resetToken')}</label>
        <VKeyboardInput
          k-type="full"
          type="text"
          autoComplete="off"
          value={resetToken}
          onChange={(e) => setResetToken(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('password.new')}</label>
        <VKeyboardInput
          k-type="full"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('password.confirm')}</label>
        <VKeyboardInput
          k-type="full"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <button
        type="submit"
        disabled={isLoading || !username || !resetToken || !password}
        className={submitCls}
      >
        {isLoading ? t('login.loggingIn') : t('password.reset')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      <button
        type="button"
        onClick={backToLogin}
        className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
      >
        ← {t('login.title')}
      </button>
    </form>
  );

  const cloudSvg = (
    <svg fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden>
      {/* Cloud (was an emoji) */}
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15a4.5 4.5 0 0 0 4.5 4.5h9.75a3.75 3.75 0 0 0 1.26-7.287 5.25 5.25 0 0 0-10.233-2.33A4.502 4.502 0 0 0 2.25 15Z" />
    </svg>
  );

  const totpForm = (
    <form onSubmit={handleTotp} className="space-y-4">
      <p className="text-center text-slate-300 text-sm">{t('totp.prompt')}</p>
      <div>
        <label className="block text-slate-400 mb-1">{t('totp.codePlaceholder')}</label>
        <VKeyboardInput
          autoFocus
          k-type="numeric"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={totpCode}
          onChange={(e) => setTotpCode(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition text-center text-2xl tracking-[0.3em]`}
        />
      </div>
      <button
        type="submit"
        disabled={isLoading || totpCode.length < 6}
        className={submitCls}
      >
        {isLoading ? t('login.loggingIn') : t('totp.confirm')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      <button
        type="button"
        onClick={() => { setPendingToken(null); setTotpCode(''); setError(''); }}
        className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
      >
        ← {t('login.title')}
      </button>
    </form>
  );

  const passwordForm = (
    <form onSubmit={handleLogin} className="space-y-4">
      <div>
        <label className="block text-slate-400 mb-1">{t('login.usernameOrEmail')}</label>
        <VKeyboardInput
          autoOpenOnMount
          k-type="full"
          type={isCompanyLogin ? 'email' : 'text'}
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('login.password')}</label>
        <VKeyboardInput
          k-type="full"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <button
        type="submit"
        disabled={isLoading}
        className={submitCls}
      >
        {isLoading ? t('login.loggingIn') : t('login.loginButton')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      {/* Forgot is reachable from both the bound staff login and the unbound
          company (owner-email) login; unbound users bind via the slug field
          on the forgot form itself. */}
      <button
        type="button"
        onClick={() => { setError(''); setNotice(''); setResetView('forgot'); }}
        className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
      >
        {t('login.forgotPassword')}
      </button>
      {binding && (
        <button
          type="button"
          onClick={switchCompany}
          className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
        >
          {t('company.switch')}
        </button>
      )}
    </form>
  );

  // Manager unlock form (stage 1): shown before the tap grid in list modes.
  // Same fields as the password form; the token stays in state, the password
  // is wiped from the field on success.
  const unlockForm = (
    <form onSubmit={handleUnlock} className="space-y-4">
      <p className="text-center text-slate-300 text-sm">{t('staff.unlockTitle')}</p>
      <div>
        <label className="block text-slate-400 mb-1">{t('login.username')}</label>
        <VKeyboardInput
          autoOpenOnMount
          k-type="full"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('login.password')}</label>
        <VKeyboardInput
          k-type="full"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={`w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 ${fieldFocus} focus:outline-none transition`}
        />
      </div>
      <button
        type="submit"
        disabled={isLoading || !username || !password}
        className={submitCls}
      >
        {isLoading ? t('login.loggingIn') : t('login.loginButton')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      {binding && (
        <button
          type="button"
          onClick={switchCompany}
          className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
        >
          {t('company.switch')}
        </button>
      )}
    </form>
  );

  const tapGrid = (
    <>
      <p className="text-center text-slate-300 font-medium">{t('staff.userListTitle')}</p>
      <div className="grid grid-cols-2 gap-3 max-h-72 overflow-y-auto">
        {staffList.map(u => (
          <button
            key={u.id}
            type="button"
            disabled={isLoading}
            onClick={() => {
              if (staffMode === 'USER_LIST') handleUserListLogin(u);
              else { setPinTarget({ id: u.id, name: u.name }); setPin(''); setError(''); }
            }}
            className="p-4 bg-slate-900 hover:bg-slate-700 border border-slate-700 rounded-md text-white font-semibold transition disabled:opacity-50"
          >
            {u.name}
          </button>
        ))}
      </div>
      {staffList.length === 0 && <p className="text-center text-slate-400 text-sm">{t('staff.userListEmpty')}</p>}
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
    </>
  );

  const pinPadForm = (
    <form onSubmit={handleListPinLogin} className="space-y-4">
      <p className="text-center text-slate-300 font-medium">{t('staff.pinFor', { name: pinTarget?.name })}</p>
      <VKeyboardInput
        autoFocus
        k-type="numeric"
        type="password"
        inputMode="numeric"
        maxLength={6}
        autoComplete="off"
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        placeholder={t('staff.pinPlaceholder')}
        className="w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none transition text-center text-2xl tracking-[0.3em]"
      />
      <button
        type="submit"
        disabled={isLoading || pin.length < 4}
        className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 text-lg rounded-md transition disabled:bg-slate-600 disabled:cursor-wait"
      >
        {isLoading ? t('login.loggingIn') : t('login.loginButton')}
      </button>
      <button
        type="button"
        onClick={() => { setPinTarget(null); setPin(''); setError(''); }}
        className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
      >
        ← {t('login.title')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
    </form>
  );

  const staffForms = staffMode === 'USER_LIST' || staffMode === 'USER_LIST_PIN' ? (
    // Tap-to-login: locked behind the manager unlock (stage 1), tap grid
    // after (stage 2). USER_LIST_PIN swaps the grid for a PIN pad on tap.
    <div className="space-y-4">
      {!unlockToken
        ? unlockForm
        : staffMode === 'USER_LIST_PIN' && pinTarget
          ? pinPadForm
          : tapGrid}
      {unlockToken && binding && (
        <button
          type="button"
          onClick={() => { setUnlockToken(null); setStaffList([]); setPinTarget(null); }}
          className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
        >
          ← {t('login.title')}
        </button>
      )}
    </div>
  ) : staffMode === 'PIN' ? (
    <form onSubmit={handlePinLogin} className="space-y-4">
      <div>
        <label className="block text-slate-400 mb-1">{t('login.username')}</label>
        <VKeyboardInput
          autoOpenOnMount
          k-type="full"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none transition"
        />
      </div>
      <div>
        <label className="block text-slate-400 mb-1">{t('staff.pin')}</label>
        <VKeyboardInput
          k-type="numeric"
          type="password"
          inputMode="numeric"
          maxLength={6}
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder={t('staff.pinPlaceholder')}
          className="w-full p-3 bg-slate-900 text-white border border-slate-700 rounded-md focus:ring-2 focus:ring-amber-500 focus:outline-none transition text-center text-2xl tracking-[0.3em]"
        />
      </div>
      <button
        type="submit"
        disabled={isLoading || pin.length < 4}
        className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 text-lg rounded-md transition disabled:bg-slate-600 disabled:cursor-wait"
      >
        {isLoading ? t('login.loggingIn') : t('login.loginButton')}
      </button>
      {error && <p className="text-red-500 text-center mt-2">{error}</p>}
      {binding && (
        <button
          type="button"
          onClick={switchCompany}
          className="w-full text-slate-400 hover:text-slate-200 text-sm underline"
        >
          {t('company.switch')}
        </button>
      )}
    </form>
  ) : passwordForm;

  const loginBody = (
    <>
      {notice && <p className="text-emerald-500 text-center mb-2">{notice}</p>}
      {pendingToken ? totpForm : resetView === 'forgot' ? forgotForm : resetView === 'reset' ? resetForm : staffForms}
    </>
  );

  const companyLayout = (
    <div className="fixed inset-0 flex z-50 bg-gradient-to-br from-indigo-950 via-slate-900 to-indigo-900">
      {/* Left branding panel */}
      <div className="hidden md:flex flex-col justify-center items-center flex-1 p-10">
        {React.cloneElement(cloudSvg, { className: 'w-24 h-24 text-sky-400' })}
        <h1 className="text-5xl font-bold text-white mt-6">{t('login.title')}</h1>
        <p className="text-indigo-200/70 text-lg text-center max-w-md mt-4">{t('company.heroTagline')}</p>
      </div>
      {/* Right form panel */}
      <div className="relative w-full md:w-[440px] flex flex-col justify-center items-center p-6 md:p-10 bg-slate-950/60 md:bg-slate-950/40">
        <div className="absolute top-4 right-4">
          <LanguageSwitcher />
        </div>
        <div className="w-full max-w-sm">
          <div className="flex justify-center mb-2">
            {React.cloneElement(cloudSvg, { className: 'w-8 h-8 text-sky-400' })}
          </div>
          {/* Neutral copy: this layout also serves non-cloud (unbound) machines
              where the owner-email claim is wrong. Mode-conditional copy needs a
              cloud/local signal the frontend does not have (see report). */}
          <h2 className="text-center text-2xl font-bold text-white mb-6">{t('login.title')}</h2>
          {loginBody}
        </div>
      </div>
    </div>
  );

  const staffLayout = (
    <div className="fixed inset-0 flex items-center justify-center z-50 p-4 bg-slate-900">
      <div className="w-full max-w-sm p-8 rounded-2xl shadow-2xl relative bg-slate-800 border border-slate-700">
        {/* Language Switcher in top right corner */}
        <div className="absolute top-4 right-4">
          <LanguageSwitcher />
        </div>
        <h2 className="text-center text-3xl font-bold text-amber-400 mb-2">{t('login.title')}</h2>
        <p className="text-center text-slate-400 mb-1">
          {t('company.bound')}: <span className="font-bold text-amber-300">{binding?.name || binding?.slug}</span>
        </p>
        <p className="text-center text-slate-400 mb-6">
          {t('login.till')}: <span className={`font-bold ${assignedTillId ? 'text-white' : 'text-red-400'}`}>{currentTillName}</span>
        </p>
        {loginBody}
      </div>
    </div>
  );

  return isCompanyLogin ? companyLayout : staffLayout;
};