import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, getAuthHeaders } from '../../../services/apiBase';
import { Spinner } from './JobProgress';

// Manual backup in cloud mode: downloads the calling tenant's own data from
// the tenant-scoped GET /api/backup/local/tenant-export (the whole-DB /local
// dumps stay 501-gated in cloud mode). Header auth means no plain <a href>:
// fetch as blob and save, same pattern as LocalBackupSection.downloadLocalBackup.
export const TenantManualBackupSection: React.FC = () => {
    const { t } = useTranslation('admin');

    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);

    const handleDownload = async () => {
        setIsLoading(true);
        setError(null);
        setSuccess(null);

        try {
            const response = await fetch(apiUrl('/api/backup/local/tenant-export'), {
                method: 'GET',
                headers: getAuthHeaders(),
                credentials: 'include',
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || '');
            }

            const blob = await response.blob();
            const disposition = response.headers.get('Content-Disposition') || '';
            const match = disposition.match(/filename="?([^";]+)"?/);
            const filename = match?.[1] ?? 'assopos-tenant-export.json';

            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;

            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);

            setSuccess(t('settings.backup.tenantExport.success'));
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : t('settings.backup.tenantExport.failed'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.tenantExport.title')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.tenantExport.description')}</p>

            {error && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {error}
                </div>
            )}

            {success && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {success}
                </div>
            )}

            <button
                onClick={handleDownload}
                disabled={isLoading}
                className={`w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 rounded-md transition flex items-center justify-center gap-2 ${
                    isLoading ? 'opacity-50 cursor-not-allowed' : ''
                }`}
            >
                {isLoading ? (
                    <>
                        <Spinner />
                        {t('settings.backup.tenantExport.downloading')}
                    </>
                ) : (
                    <>
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        {t('settings.backup.tenantExport.download')}
                    </>
                )}
            </button>
        </div>
    );
};
