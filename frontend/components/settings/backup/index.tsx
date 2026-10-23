import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getTenantInfo } from '../../../services/userService';
import { useBackup } from './useBackup';
import { LocalBackupSection } from './LocalBackupSection';
import { CloudSetupSection } from './CloudSetupSection';
import { CloudBackupSection } from './CloudBackupSection';
import { RestoreFileSection, CloudRestoreSection } from './RestoreSection';
import { TenantManualBackupSection } from './TenantManualBackupSection';

// Legacy (self-hosted) backup page: all five sections; cross-section state
// (cloud status, schedule, retention) lives in the useBackup() hook.
const LegacyBackupPage: React.FC = () => {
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

// Backup settings page. In cloud mode the whole-DB local dumps, restore and
// cloud sections are 501-gated server-side: render only the tenant-scoped
// manual export. cloudMode is read from /api/tenant-info (added by the backend
// slice); undefined/fetch failure = legacy self-hosted, so fail open to the
// full UI.
export const BackupSettings: React.FC = () => {
    const { t } = useTranslation('admin');
    const [cloudMode, setCloudMode] = useState<boolean | null>(null); // null = resolving

    useEffect(() => {
        let alive = true;
        getTenantInfo()
            .then((info) => {
                if (alive) setCloudMode((info as { cloudMode?: boolean }).cloudMode === true);
            })
            .catch(() => {
                if (alive) setCloudMode(false);
            });
        return () => {
            alive = false;
        };
    }, []);

    if (cloudMode === null) {
        return (
            <div className="space-y-6">
                <h3 className="text-xl font-bold text-slate-300">{t('settings.backup.title')}</h3>
            </div>
        );
    }

    if (cloudMode) {
        return (
            <div className="space-y-6">
                <h3 className="text-xl font-bold text-slate-300">{t('settings.backup.title')}</h3>
                <TenantManualBackupSection />
            </div>
        );
    }

    return <LegacyBackupPage />;
};
