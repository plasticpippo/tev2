import React from 'react';
import { useTranslation } from 'react-i18next';
import { useBackup } from './useBackup';
import { LocalBackupSection } from './LocalBackupSection';
import { CloudSetupSection } from './CloudSetupSection';
import { CloudBackupSection } from './CloudBackupSection';
import { RestoreFileSection, CloudRestoreSection } from './RestoreSection';

// Backup settings page. Composition root for the five sections; cross-section
// state (cloud status, schedule, retention) lives in the useBackup() hook.
export const BackupSettings: React.FC = () => {
    const { t } = useTranslation('admin');
    const {
        cloudStatus,
        cloudStatusLoading,
        refreshCloudStatus,
        scheduleSettings,
        setScheduleSettings,
        retention,
        setRetention,
    } = useBackup();

    return (
        <div className="space-y-6">
            <h3 className="text-xl font-bold text-slate-300">{t('settings.backup.title')}</h3>

            <LocalBackupSection />

            <RestoreFileSection />

            <CloudSetupSection
                cloudStatus={cloudStatus}
                cloudStatusLoading={cloudStatusLoading}
                onStatusRefresh={refreshCloudStatus}
            />

            <CloudBackupSection
                cloudStatus={cloudStatus}
                scheduleSettings={scheduleSettings}
                onScheduleChange={setScheduleSettings}
                retention={retention}
                onRetentionChange={setRetention}
            />

            <CloudRestoreSection cloudStatus={cloudStatus} />
        </div>
    );
};
