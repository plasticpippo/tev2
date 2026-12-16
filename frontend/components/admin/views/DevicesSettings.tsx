import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmationModal from '../../ConfirmationModal';
import { useToast } from '../../../contexts/ToastContext';
import { getDevices, renameDevice, setDeviceStatus, type DeviceInfo } from '../../../services/deviceService';
import { loadPersistedState } from '../../../utils/persistState';
import { formatDate } from '../../../utils/formatting';

// Admin-only Devices panel (Settings → Devices): inventory of till terminals
// that have authenticated against this tenant. Rename inline; Ban/Restore with
// an explicit confirm because the copy states real semantics: banning blocks
// the device's NEXT request — an active session keeps working until token
// expiry/password reset (the device id is not a credential).
export const DevicesSettings: React.FC<{ currentUserRole?: string }> = ({ currentUserRole }) => {
  const { t } = useTranslation('admin');
  const { addToast } = useToast();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [editingPublicId, setEditingPublicId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [pendingStatusChange, setPendingStatusChange] = useState<DeviceInfo | null>(null);
  // The persisted envelope's deviceId is what this terminal registers as
  // (X-Device-Id) — the devices list keys rows by the same publicId.
  const [currentDeviceId] = useState(() => loadPersistedState().deviceId);
  const isCurrentDevice = (device: DeviceInfo): boolean => device.publicId === currentDeviceId;

  const isAdmin = !currentUserRole || currentUserRole === 'Admin';
  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setDevices(await getDevices());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  // Rendered only inside the admin panel; the explicit role guard keeps the
  // panel hidden even if a non-admin ever reaches this route (and skips the
  // fetch — no device-list request for a non-admin).
  useEffect(() => { if (isAdmin) void load(); }, [load, isAdmin]);

  if (!isAdmin) return null;

  const handleRenameSave = async (device: DeviceInfo) => {
    try {
      const updated = await renameDevice(device.publicId, editName.trim());
      setDevices((ds) => ds.map((d) => (d.publicId === updated.publicId ? updated : d)));
      addToast(t('settings.devices.renameSuccess'), 'success');
    } catch {
      addToast(t('settings.devices.updateFailed'), 'error');
    }
    setEditingPublicId(null);
  };

  const handleStatusConfirm = async () => {
    if (!pendingStatusChange) return;
    const target = pendingStatusChange;
    const nextStatus = target.status === 'ACTIVE' ? 'BANNED' : 'ACTIVE';
    setPendingStatusChange(null);
    try {
      const updated = await setDeviceStatus(target.publicId, nextStatus);
      setDevices((ds) => ds.map((d) => (d.publicId === updated.publicId ? updated : d)));
      addToast(nextStatus === 'BANNED' ? t('settings.devices.banSuccess') : t('settings.devices.restoreSuccess'), 'success');
    } catch {
      addToast(t('settings.devices.updateFailed'), 'error');
    }
  };

  const formatLastSeen = (iso: string | null) =>
    iso ? formatDate(iso) : t('settings.devices.never');

  return (
    <div className="space-y-4">
      <h3 className="text-xl font-bold text-slate-300">{t('settings.devices.title')}</h3>
      <p className="text-sm text-slate-400">{t('settings.devices.description')}</p>

      {loading ? (
        <p className="text-slate-400">{t('buttons.loading', { ns: 'common' })}</p>
      ) : error ? (
        <div className="space-y-2">
          <p className="text-red-400">{t('settings.devices.loadFailed')}</p>
          <button type="button" onClick={() => void load()} className="px-4 py-2 min-h-11 rounded-md bg-sky-600 hover:bg-sky-500 font-semibold">
            {t('settings.devices.retry')}
          </button>
        </div>
      ) : devices.length === 0 ? (
        <p className="text-slate-400">{t('settings.devices.empty')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-slate-400 border-b border-slate-700">
              <th className="py-2 pr-4">{t('settings.devices.name')}</th>
              <th className="py-2 pr-4">{t('settings.devices.status')}</th>
              <th className="py-2 pr-4">{t('settings.devices.lastSeen')}</th>
              <th className="py-2 pr-4">{t('settings.devices.lastUser')}</th>
              <th className="py-2 pr-4">{t('settings.devices.lastIp')}</th>
              <th className="py-2">{t('settings.devices.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((device) => (
              <tr key={device.publicId} className="border-b border-slate-800">
                <td className="py-2 pr-4">
                  {editingPublicId === device.publicId ? (
                    <span className="flex items-center gap-2">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        aria-label={t('settings.devices.name')}
                        className="bg-slate-800 border border-slate-600 rounded px-2 py-1 text-white"
                      />
                      <button type="button" onClick={() => void handleRenameSave(device)} className="px-2 py-1 rounded bg-green-600 hover:bg-green-500">
                        {t('buttons.save', { ns: 'common' })}
                      </button>
                      <button type="button" onClick={() => setEditingPublicId(null)} className="px-2 py-1 rounded bg-slate-600 hover:bg-slate-500">
                        {t('buttons.cancel', { ns: 'common' })}
                      </button>
                    </span>
                  ) : (
                    <span className="text-white">
                      {device.name}
                      {isCurrentDevice(device) && (
                        <span className="ml-2 text-xs font-semibold text-amber-400">
                          {t('settings.devices.thisDevice')}
                        </span>
                      )}
                    </span>
                  )}
                </td>
                <td className="py-2 pr-4">
                  <span className={device.status === 'BANNED' ? 'text-red-400 font-semibold' : 'text-green-400'}>
                    {t(device.status === 'BANNED' ? 'settings.devices.banned' : 'settings.devices.active')}
                  </span>
                </td>
                <td className="py-2 pr-4 text-slate-300">{formatLastSeen(device.lastSeenAt)}</td>
                <td className="py-2 pr-4 text-slate-300">{device.lastUserName ?? '—'}</td>
                <td className="py-2 pr-4 text-slate-300">{device.lastIp ?? '—'}</td>
                <td className="py-2">
                  <span className="flex flex-wrap gap-2">
                    {editingPublicId !== device.publicId && (
                      <button
                        type="button"
                        onClick={() => { setEditingPublicId(device.publicId); setEditName(device.name); }}
                        className="px-3 py-1.5 min-h-11 md:min-h-0 rounded bg-slate-700 hover:bg-slate-600 font-semibold"
                      >
                        {t('settings.devices.rename')}
                      </button>
                    )}
                    {device.status === 'ACTIVE' ? (
                      !isCurrentDevice(device) && (
                        <button
                          type="button"
                          onClick={() => setPendingStatusChange(device)}
                          className="px-3 py-1.5 min-h-11 md:min-h-0 rounded bg-red-700 hover:bg-red-600 font-semibold"
                        >
                          {t('settings.devices.ban')}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPendingStatusChange(device)}
                        className="px-3 py-1.5 min-h-11 md:min-h-0 rounded bg-sky-700 hover:bg-sky-600 font-semibold"
                      >
                        {t('settings.devices.restore')}
                      </button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <ConfirmationModal
        show={pendingStatusChange !== null}
        title={pendingStatusChange?.status === 'ACTIVE' ? t('settings.devices.ban') : t('settings.devices.restore')}
        message={
          pendingStatusChange?.status === 'ACTIVE'
            ? t('settings.devices.banConfirm', { name: pendingStatusChange.name })
            : t('settings.devices.restoreConfirm', { name: pendingStatusChange?.name ?? '' })
        }
        onConfirm={handleStatusConfirm}
        onCancel={() => setPendingStatusChange(null)}
      />
    </div>
  );
};
