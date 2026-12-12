import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loadPersistedState } from '../utils/persistState';

interface ExpiryBannerProps {
  /** Current user's role; banner is owner/admin-only, hidden for staff. */
  role?: string | null;
}

// Hardcoded display threshold (days) — deliberately NOT the backend's
// EXPIRY_WARNING_DAYS email schedule; the banner shows for any admin on the
// last 7 days of the access window.
const DISPLAY_THRESHOLD_DAYS = 7;

/**
 * Amber warning shown to ADMIN/OWNER users when the tenant's access window
 * (tenantAccessUntil from the login response, persisted in the state
 * envelope) is closing. Dismissible for the session (React state only —
 * the next session warns again). daysLeft is computed at render time.
 */
export const ExpiryBanner: React.FC<ExpiryBannerProps> = ({ role }) => {
  const { t } = useTranslation('pos');
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || role !== 'Admin') return null;

  const iso = loadPersistedState().tenantAccessUntil;
  if (!iso) return null;
  const daysLeft = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  if (daysLeft <= 0 || daysLeft > DISPLAY_THRESHOLD_DAYS) return null;

  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 bg-amber-500/15 border border-amber-500 text-amber-400 rounded-md px-4 py-2 text-sm font-semibold shrink-0"
    >
      <span>{t('expiryBanner.expiresIn', { count: daysLeft })}</span>
      <button
        onClick={() => setDismissed(true)}
        aria-label={t('expiryBanner.dismiss')}
        className="min-h-8 min-w-8 text-amber-400 hover:text-amber-300 transition font-bold"
      >
        ✕
      </button>
    </div>
  );
};
