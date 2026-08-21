import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import type { BackupJob, CloudStatus, ScheduleSettings } from './useBackup';
import { useJobPoller } from './useBackup';
import { JobProgress, Spinner } from './JobProgress';
import { BackupScheduleSection } from './BackupScheduleSection';

// Section 3: run an on-demand backup to the MEGA cloud account and configure
// the recurring schedule (rendered as the bottom half of the same card).
export const CloudBackupSection: React.FC<{
    cloudStatus: CloudStatus | null;
    scheduleSettings: ScheduleSettings;
    onScheduleChange: (settings: ScheduleSettings) => void;
    retention: number;
    onRetentionChange: (days: number) => void;
}> = ({ cloudStatus, scheduleSettings, onScheduleChange, retention, onRetentionChange }) => {
    const { t } = useTranslation('admin');
    const { poll } = useJobPoller();

    const [cloudBackupLoading, setCloudBackupLoading] = useState(false);
    const [cloudBackupJob, setCloudBackupJob] = useState<BackupJob | null>(null);
    const [cloudBackupError, setCloudBackupError] = useState<string | null>(null);
    const [cloudBackupSuccess, setCloudBackupSuccess] = useState<string | null>(null);

    const handleCloudBackup = async () => {
        if (!cloudStatus?.loggedIn) {
            setCloudBackupError(t('settings.backup.cloud.backup.notLoggedIn'));
            return;
        }

        setCloudBackupLoading(true);
        setCloudBackupError(null);
        setCloudBackupSuccess(null);
        setCloudBackupJob(null);

        try {
            const data = await backupService.startCloudBackup(scheduleSettings.compress);
            setCloudBackupJob({ id: data.jobId, type: 'backup', status: 'pending', output: [], startedAt: new Date().toISOString() });

            poll(data.jobId, {
                onJob: (job) => setCloudBackupJob(job),
                onSuccess: () => setCloudBackupSuccess(t('settings.backup.cloud.backup.success')),
                onFailed: (job) => setCloudBackupError(job.error || t('settings.backup.cloud.backup.failed')),
                onTimeout: () => setCloudBackupError(t('settings.backup.cloud.backup.failed')),
            });
        } catch (err) {
            setCloudBackupError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.backup.failed'));
        } finally {
            setCloudBackupLoading(false);
        }
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.cloud.backup.title')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.cloud.backup.description')}</p>

            {cloudBackupError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {cloudBackupError}
                </div>
            )}

            {cloudBackupSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {cloudBackupSuccess}
                </div>
            )}

            <button
                onClick={handleCloudBackup}
                disabled={!cloudStatus?.loggedIn || cloudBackupLoading || cloudBackupJob?.status === 'running'}
                className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
                {cloudBackupLoading || cloudBackupJob?.status === 'running' ? (
                    <>
                        <Spinner />
                        {t('settings.backup.cloud.backup.backingUp')}
                    </>
                ) : (
                    t('settings.backup.cloud.backup.button')
                )}
            </button>

            <JobProgress job={cloudBackupJob} />

            <BackupScheduleSection
                scheduleSettings={scheduleSettings}
                onScheduleChange={onScheduleChange}
                retention={retention}
                onRetentionChange={onRetentionChange}
            />
        </div>
    );
};
