import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import { formatDate } from '../../../utils/formatting';
import { Spinner } from './JobProgress';

// Section 1: download a database-only (.sql) or full (.tar.gz) backup to the
// local machine. Uses the /api/backup/local* endpoints; the old duplicate
// /api/settings/backup route has been removed from the backend.
export const LocalBackupSection: React.FC = () => {
    const { t } = useTranslation('admin');

    const [isLocalLoading, setIsLocalLoading] = useState(false);
    const [localBackupType, setLocalBackupType] = useState<'database' | 'full'>('database');
    const [lastLocalBackup, setLastLocalBackup] = useState<string | null>(null);
    const [localError, setLocalError] = useState<string | null>(null);
    const [localSuccess, setLocalSuccess] = useState<string | null>(null);

    const handleLocalBackup = async () => {
        setIsLocalLoading(true);
        setLocalError(null);
        setLocalSuccess(null);

        try {
            const { blob, filename } = await backupService.downloadLocalBackup(localBackupType);

            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;

            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);

            setLastLocalBackup(formatDate(new Date().toISOString()));
            setLocalSuccess(t('settings.backup.backupSuccess'));
        } catch (err) {
            setLocalError(err instanceof Error && err.message ? err.message : t('settings.backup.backupFailed'));
        } finally {
            setIsLocalLoading(false);
        }
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.createBackup')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.createBackupDescription')}</p>

            <div className="space-y-2 mb-4">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="radio"
                        name="backupType"
                        value="database"
                        checked={localBackupType === 'database'}
                        onChange={(e) => setLocalBackupType(e.target.value as 'database' | 'full')}
                        className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600 focus:ring-amber-500"
                    />
                    <div>
                        <span className="text-slate-200">{t('settings.backup.backupType.database')}</span>
                        <p className="text-sm text-slate-400">{t('settings.backup.backupType.databaseDescription')}</p>
                    </div>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="radio"
                        name="backupType"
                        value="full"
                        checked={localBackupType === 'full'}
                        onChange={(e) => setLocalBackupType(e.target.value as 'database' | 'full')}
                        className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600 focus:ring-amber-500"
                    />
                    <div>
                        <span className="text-slate-200">{t('settings.backup.backupType.full')}</span>
                        <p className="text-sm text-slate-400">{t('settings.backup.backupType.fullDescription')}</p>
                    </div>
                </label>
            </div>

            {localError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {localError}
                </div>
            )}

            {localSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {localSuccess}
                </div>
            )}

            <button
                onClick={handleLocalBackup}
                disabled={isLocalLoading}
                className={`w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 rounded-md transition flex items-center justify-center gap-2 ${
                    isLocalLoading ? 'opacity-50 cursor-not-allowed' : ''
                }`}
            >
                {isLocalLoading ? (
                    <>
                        <Spinner />
                        {t('settings.backup.creatingBackup')}
                    </>
                ) : (
                    <>
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        {t('settings.backup.createBackup')}
                    </>
                )}
            </button>

            {lastLocalBackup && (
                <p className="text-sm text-slate-400 mt-3">
                    {t('settings.backup.lastBackup')}: {lastLocalBackup}
                </p>
            )}
        </div>
    );
};
