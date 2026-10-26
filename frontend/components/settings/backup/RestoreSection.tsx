import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import type { BackupJob } from './useBackup';
import { useJobPoller } from './useBackup';
import { JobProgress, Spinner } from './JobProgress';

const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
};

// Restore the database from a previously downloaded .sql, .sql.gz or full
// .tar.gz backup file (POST /api/backup/restore/upload).
export const RestoreFileSection: React.FC = () => {
    const { t } = useTranslation('admin');
    const { poll } = useJobPoller();

    const [restoreFile, setRestoreFile] = useState<File | null>(null);
    const [restoreFileConfirm, setRestoreFileConfirm] = useState('');
    const [restoreFileJob, setRestoreFileJob] = useState<BackupJob | null>(null);
    const [restoreFileLoading, setRestoreFileLoading] = useState(false);
    const [restoreFileError, setRestoreFileError] = useState<string | null>(null);
    const [restoreFileSuccess, setRestoreFileSuccess] = useState<string | null>(null);

    const handleRestoreFile = async () => {
        if (!restoreFile) {
            setRestoreFileError(t('settings.backup.restoreFile.noFile'));
            return;
        }
        if (restoreFileConfirm !== 'CONFIRM') {
            return;
        }

        setRestoreFileLoading(true);
        setRestoreFileError(null);
        setRestoreFileSuccess(null);
        setRestoreFileJob(null);

        try {
            const data = await backupService.uploadRestoreFile(restoreFile);

            setRestoreFileJob({ id: data.jobId, type: 'restore', status: 'pending', output: [], startedAt: new Date().toISOString() });

            poll(data.jobId, {
                onJob: (job) => setRestoreFileJob(job),
                onSuccess: () => {
                    setRestoreFileSuccess(t('settings.backup.restoreFile.success'));
                    setRestoreFileLoading(false);
                },
                onFailed: (job) => {
                    setRestoreFileError(job.error || t('settings.backup.restoreFile.failed'));
                    setRestoreFileLoading(false);
                },
                onTimeout: () => {
                    setRestoreFileError(t('settings.backup.restoreFile.failed'));
                    setRestoreFileLoading(false);
                },
            });
        } catch (err) {
            setRestoreFileError(err instanceof Error && err.message ? err.message : t('settings.backup.restoreFile.failed'));
            setRestoreFileLoading(false);
        }
    };

    const handleRestoreFileCancel = () => {
        setRestoreFile(null);
        setRestoreFileConfirm('');
        setRestoreFileError(null);
        setRestoreFileSuccess(null);
        setRestoreFileJob(null);
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.restoreFile.title')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.restoreFile.description')}</p>

            <div className="bg-amber-900/30 border border-amber-600 text-amber-200 px-4 py-2 rounded-md mb-4">
                <p className="text-sm">{t('settings.backup.restoreFile.tarGzNote')}</p>
            </div>

            <div className="bg-red-900/30 border border-red-600 text-red-200 px-4 py-2 rounded-md mb-4">
                <p className="text-sm">{t('settings.backup.restoreFile.warning')}</p>
            </div>

            {restoreFileError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {restoreFileError}
                </div>
            )}

            {restoreFileSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {restoreFileSuccess}
                </div>
            )}

            <div className="space-y-4">
                <div>
                    <input
                        type="file"
                        accept=".sql,.sql.gz,.tar.gz"
                        onChange={(e) => {
                            const file = e.target.files?.[0] || null;
                            setRestoreFile(file);
                            setRestoreFileConfirm('');
                        }}
                        className="hidden"
                        id="restore-file-input"
                    />
                    <button
                        onClick={() => document.getElementById('restore-file-input')?.click()}
                        className="w-full bg-slate-700 hover:bg-slate-600 text-white font-medium py-2 px-4 rounded-md transition"
                    >
                        {t('settings.backup.restoreFile.selectFile')}
                    </button>
                </div>

                {restoreFile && (
                    <p className="text-sm text-slate-300">
                        {t('settings.backup.restoreFile.selectedFile', {
                            filename: restoreFile.name,
                            size: formatFileSize(restoreFile.size)
                        })}
                    </p>
                )}

                {restoreFile && !restoreFileJob && (
                    <div>
                        <label className="block text-sm text-slate-300 mb-1">{t('settings.backup.restoreFile.confirmLabel')}</label>
                        <input
                            type="text"
                            value={restoreFileConfirm}
                            onChange={(e) => setRestoreFileConfirm(e.target.value)}
                            placeholder={t('settings.backup.restoreFile.confirmPlaceholder')}
                            className="w-full bg-slate-900 border border-slate-600 text-white px-3 py-2 rounded-md focus:outline-none focus:border-blue-500"
                        />
                    </div>
                )}

                <JobProgress job={restoreFileJob} />

                {restoreFile && !restoreFileJob && (
                    <div className="flex gap-3">
                        <button
                            onClick={handleRestoreFile}
                            disabled={restoreFileConfirm !== 'CONFIRM' || restoreFileLoading}
                            className="flex-1 bg-red-600 hover:bg-red-500 disabled:bg-red-800 disabled:cursor-not-allowed text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2"
                        >
                            {restoreFileLoading ? (
                                <>
                                    <Spinner />
                                    {t('settings.backup.restoreFile.restoring')}
                                </>
                            ) : (
                                t('settings.backup.restoreFile.restoreButton')
                            )}
                        </button>
                        <button
                            onClick={handleRestoreFileCancel}
                            className="flex-1 bg-slate-700 hover:bg-slate-600 text-white font-medium py-2 px-4 rounded-md transition"
                        >
                            {t('settings.backup.restoreFile.cancelButton')}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};
