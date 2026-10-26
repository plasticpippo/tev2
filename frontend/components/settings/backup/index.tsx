import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getTenantInfo } from '../../../services/userService';
import { useBackup } from './useBackup';
import { LocalBackupSection } from './LocalBackupSection';
import { RestoreFileSection } from './RestoreSection';
import { BackupScheduleSection } from './BackupScheduleSection';
import { TenantManualBackupSection } from './TenantManualBackupSection';

// Legacy (self-hosted) backup page: local backup, file restore and the
// schedule/retention settings; cross-section state (schedule, retention)
// lives in the useBackup() hook.
const LegacyBackupPage: React.FC = () => {
    const { t } = useTranslation('admin');
    const {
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

            <div className="bg-slate-800 p-4 rounded-md">
                <BackupScheduleSection
                    scheduleSettings={scheduleSettings}
                    onScheduleChange={setScheduleSettings}
                    retention={retention}
                    onRetentionChange={setRetention}
                />
            </div>
        </div>
    );
};

// Backup settings page. In cloud mode the whole-DB local dumps and restore
// sections are 501-gated server-side: render only the tenant-scoped manual
// export. cloudMode is read from /api/tenant-info (added by the backend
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
