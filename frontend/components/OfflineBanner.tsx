import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { loadPersistedState } from '../utils/persistState';
import { countPendingSales, getOfflineCatalog, QUEUE_CHANGED_EVENT } from '../utils/offlineStore';

// Persistent top banner while the device is offline (contract §9):
// "Offline — pending sales: N" + "Last synced HH:mm" (catalog snapshot time).
// Hidden entirely while online; refreshed on connectivity changes, queue
// changes, focus and a 30s poll.
export const OfflineBanner: React.FC = () => {
  const { t } = useTranslation('pos');
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  const [pending, setPending] = useState(0);
  const [lastSynced, setLastSynced] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    const isOfflineNow = navigator.onLine === false;
    setOffline(isOfflineNow);
    if (!isOfflineNow) return;
    const slug = loadPersistedState().tenantSlug;
    try {
      setPending(await countPendingSales(slug));
      setLastSynced((await getOfflineCatalog(slug))?.fetchedAt ?? null);
    } catch { /* IndexedDB unavailable: banner shows zero state */ }
  }, []);

  useEffect(() => {
    void refresh();
    const events = ['online', 'offline', 'focus', QUEUE_CHANGED_EVENT] as const;
    const listener = () => { void refresh(); };
    events.forEach(e => window.addEventListener(e, listener));
    const interval = window.setInterval(() => { void refresh(); }, 30_000);
    return () => {
      events.forEach(e => window.removeEventListener(e, listener));
      window.clearInterval(interval);
    };
  }, [refresh]);

  if (!offline) return null;

  return (
    <div className="bg-amber-600 text-white text-sm font-semibold px-4 py-2 flex items-center justify-between gap-4" role="status">
      <span>{t('offline.banner', { count: pending })}</span>
      {lastSynced !== null && (
        <span className="flex-shrink-0">{t('offline.lastSynced', { time: format(new Date(lastSynced), 'HH:mm') })}</span>
      )}
    </div>
  );
};
