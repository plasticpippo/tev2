import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import type { ScheduleSettings } from './useBackup';
import { Spinner } from './JobProgress';

// Schedule + retention settings, rendered inside the cloud backup card.
// The schedule/retention values are owned by the page-level useBackup() hook
// so the compress flag is shared with the backup run itself.
export const BackupScheduleSection: React.FC<{
    scheduleSettings: ScheduleSettings;
    onScheduleChange: (settings: ScheduleSettings) => void;
    retention: number;
    onRetentionChange: (days: number) => void;
}> = ({ scheduleSettings, onScheduleChange, retention, onRetentionChange }) => {
    const { t } = useTranslation('admin');

    const [scheduleSaving, setScheduleSaving] = useState(false);
    const [scheduleError, setScheduleError] = useState<string | null>(null);
    const [scheduleSuccess, setScheduleSuccess] = useState<string | null>(null);

    const handleSaveSchedule = async () => {
        setScheduleSaving(true);
        setScheduleError(null);
        setScheduleSuccess(null);

        try {
            await backupService.saveBackupSettings(scheduleSettings, retention);
            setScheduleSuccess(t('settings.backup.cloud.schedule.success'));
        } catch (err) {
            setScheduleError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.schedule.failed'));
        } finally {
            setScheduleSaving(false);
        }
    };

    return (
        <div className="mt-6 pt-4 border-t border-slate-700">
            <h5 className="text-md font-semibold text-slate-300 mb-3">{t('settings.backup.cloud.schedule.title')}</h5>
            <p className="text-slate-400 mb-4">{t('settings.backup.cloud.schedule.description')}</p>

            {scheduleError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {scheduleError}
                </div>
            )}

            {scheduleSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {scheduleSuccess}
                </div>
            )}

            <div className="space-y-3">
                <div className="flex items-center gap-3">
                    <input
                        type="checkbox"
                        id="schedule-enabled"
                        checked={scheduleSettings.enabled}
                        onChange={(e) => onScheduleChange({ ...scheduleSettings, enabled: e.target.checked })}
                        className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600 rounded focus:ring-amber-500 focus:ring-2"
                    />
                    <label htmlFor="schedule-enabled" className="text-slate-300">
                        {t('settings.backup.cloud.schedule.enabled')}
                    </label>
                </div>

                <div>
                    <label htmlFor="schedule-hour" className="block text-sm text-slate-300 mb-1">
                        {t('settings.backup.cloud.schedule.hour')}
                    </label>
                    <select
                        id="schedule-hour"
                        value={scheduleSettings.hour}
                        onChange={(e) => onScheduleChange({ ...scheduleSettings, hour: parseInt(e.target.value) })}
                        className="w-full bg-slate-700 text-slate-200 px-3 py-2 rounded-md border border-slate-600 focus:border-amber-500 focus:outline-none"
                    >
                        {Array.from({ length: 24 }, (_, i) => (
                            <option key={i} value={i}>{i}:00</option>
                        ))}
                    </select>
                </div>

                <div className="flex items-center gap-3">
                    <input
                        type="checkbox"
                        id="schedule-compress"
                        checked={scheduleSettings.compress}
                        onChange={(e) => onScheduleChange({ ...scheduleSettings, compress: e.target.checked })}
                        className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600 rounded focus:ring-amber-500 focus:ring-2"
                    />
                    <label htmlFor="schedule-compress" className="text-slate-300">
                        {t('settings.backup.cloud.schedule.compress')}
                    </label>
                </div>

                <div>
                    <label htmlFor="retention" className="block text-sm text-slate-300 mb-1">
                        {t('settings.backup.cloud.retention.label')}
                    </label>
                    <input
                        type="number"
                        id="retention"
                        min={1}
                        max={365}
                        value={retention}
                        onChange={(e) => onRetentionChange(Math.max(1, parseInt(e.target.value) || 1))}
                        className="w-full bg-slate-700 text-slate-200 px-3 py-2 rounded-md border border-slate-600 focus:border-amber-500 focus:outline-none"
                    />
                    <p className="text-xs text-slate-500 mt-1">
                        {t('settings.backup.cloud.retention.description')}
                    </p>
                </div>

                <button
                    onClick={handleSaveSchedule}
                    disabled={scheduleSaving}
                    className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {scheduleSaving ? (
                        <>
                            <Spinner />
                            {t('settings.backup.cloud.schedule.saving')}
                        </>
                    ) : (
                        t('settings.backup.cloud.schedule.save')
                    )}
                </button>
            </div>
        </div>
    );
};
