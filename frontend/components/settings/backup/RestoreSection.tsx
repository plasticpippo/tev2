import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import type { BackupJob, CloudBackup, CloudStatus } from './useBackup';
import { useJobPoller } from './useBackup';
import { JobProgress, Spinner } from './JobProgress';

const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
};

// Section 1.5: restore the database from a previously downloaded .sql,
// .sql.gz or full .tar.gz backup file.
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

// Section 4: list backups stored in the MEGA cloud account and restore one
// (full archive or database only).
export const CloudRestoreSection: React.FC<{ cloudStatus: CloudStatus | null }> = ({ cloudStatus }) => {
    const { t } = useTranslation('admin');
    const { poll } = useJobPoller();

    const [cloudBackups, setCloudBackups] = useState<CloudBackup[]>([]);
    const [loadingBackups, setLoadingBackups] = useState(false);
    const [restoreBackup, setRestoreBackup] = useState<CloudBackup | null>(null);
    const [restoreConfirm, setRestoreConfirm] = useState('');
    const [restoreDbOnly, setRestoreDbOnly] = useState(false);
    const [restoreJob, setRestoreJob] = useState<BackupJob | null>(null);
    const [restoreLoading, setRestoreLoading] = useState(false);
    const [restoreError, setRestoreError] = useState<string | null>(null);
    const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null);

    const handleLoadCloudBackups = async () => {
        if (!cloudStatus?.loggedIn) {
            setRestoreError(t('settings.backup.cloud.backup.notLoggedIn'));
            return;
        }

        setLoadingBackups(true);
        setRestoreError(null);

        try {
            const data = await backupService.listCloudBackups();
            setCloudBackups(data.backups);
        } catch (err) {
            setRestoreError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.errors.loadBackupsFailed'));
        } finally {
            setLoadingBackups(false);
        }
    };

    const handleRestoreBackup = async () => {
        if (!restoreBackup) return;

        if (restoreConfirm !== 'CONFIRM') {
            setRestoreError(t('settings.backup.cloud.restore.restore.confirmLabel'));
            return;
        }

        setRestoreLoading(true);
        setRestoreError(null);
        setRestoreSuccess(null);
        setRestoreJob(null);

        try {
            const data = await backupService.startCloudRestore(restoreBackup.filename, restoreDbOnly);
            setRestoreJob({ id: data.jobId, type: 'restore', status: 'pending', output: [], startedAt: new Date().toISOString() });

            poll(data.jobId, {
                onJob: (job) => setRestoreJob(job),
                onSuccess: () => {
                    setRestoreSuccess(t('settings.backup.cloud.restore.restore.success'));
                    setRestoreBackup(null);
                    setRestoreConfirm('');
                    setRestoreDbOnly(false);
                },
                onFailed: (job) => setRestoreError(job.error || t('settings.backup.cloud.restore.restore.failed')),
                onTimeout: () => setRestoreError(t('settings.backup.cloud.restore.restore.failed')),
            });
        } catch (err) {
            setRestoreError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.restore.restore.failed'));
        } finally {
            setRestoreLoading(false);
        }
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.cloud.restore.title')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.cloud.restore.description')}</p>

            {restoreError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mb-3">
                    {restoreError}
                </div>
            )}

            {restoreSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mb-3">
                    {restoreSuccess}
                </div>
            )}

            <button
                onClick={handleLoadCloudBackups}
                disabled={!cloudStatus?.loggedIn || loadingBackups}
                className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
                {loadingBackups ? (
                    <>
                        <Spinner />
                        {t('settings.backup.cloud.restore.loading')}
                    </>
                ) : (
                    t('settings.backup.cloud.restore.loadButton')
                )}
            </button>

            {cloudBackups.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead>
                            <tr className="border-b border-slate-700">
                                <th className="py-2 px-3 text-slate-300">{t('settings.backup.cloud.restore.table.filename')}</th>
                                <th className="py-2 px-3 text-slate-300">{t('settings.backup.cloud.restore.table.date')}</th>
                                <th className="py-2 px-3 text-slate-300">{t('settings.backup.cloud.restore.table.size')}</th>
                                <th className="py-2 px-3 text-slate-300">{t('settings.backup.cloud.restore.table.actions')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {cloudBackups.map((backup) => (
                                <tr key={backup.filename} className="border-b border-slate-700/50">
                                    <td className="py-2 px-3 text-slate-300">{backup.filename}</td>
                                    <td className="py-2 px-3 text-slate-400">{backup.date}</td>
                                    <td className="py-2 px-3 text-slate-400">{backup.size}</td>
                                    <td className="py-2 px-3">
                                        <button
                                            onClick={() => setRestoreBackup(backup)}
                                            disabled={restoreLoading || restoreJob?.status === 'running'}
                                            className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-1 px-3 rounded-md text-sm transition disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {t('settings.backup.cloud.restore.restore.button')}
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {cloudBackups.length === 0 && !loadingBackups && (
                <p className="text-slate-400 mt-4">{t('settings.backup.cloud.restore.noBackups')}</p>
            )}

            {restoreBackup && (
                <div className="mt-4 p-4 bg-slate-700/50 rounded-md border border-slate-600">
                    <h5 className="text-md font-semibold text-slate-300 mb-2">{t('settings.backup.cloud.restore.restore.dialogTitle')}</h5>
                    <p className="text-sm text-slate-400 mb-4 whitespace-pre-line">
                        {t('settings.backup.cloud.restore.restore.dialogDescription', {
                            filename: restoreBackup.filename,
                            date: restoreBackup.date,
                            size: restoreBackup.size,
                        })}
                    </p>

                    <div className="mb-4">
                        <label className="block text-sm text-slate-300 mb-2">
                            {t('settings.backup.cloud.restore.restore.full')}
                        </label>
                        <div className="flex gap-4">
                            <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                    type="radio"
                                    name="restore-type"
                                    checked={!restoreDbOnly}
                                    onChange={() => setRestoreDbOnly(false)}
                                    className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600"
                                />
                                <span className="text-slate-300">{t('settings.backup.cloud.restore.restore.full')}</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                    type="radio"
                                    name="restore-type"
                                    checked={restoreDbOnly}
                                    onChange={() => setRestoreDbOnly(true)}
                                    className="w-4 h-4 text-amber-600 bg-slate-700 border-slate-600"
                                />
                                <span className="text-slate-300">{t('settings.backup.cloud.restore.restore.dbOnly')}</span>
                            </label>
                        </div>
                    </div>

                    <div className="mb-4">
                        <label className="block text-sm text-slate-300 mb-1">
                            {t('settings.backup.cloud.restore.restore.confirmLabel')}
                        </label>
                        <input
                            type="text"
                            value={restoreConfirm}
                            onChange={(e) => setRestoreConfirm(e.target.value)}
                            placeholder={t('settings.backup.cloud.restore.restore.confirmPlaceholder')}
                            className="w-full bg-slate-700 text-slate-200 px-3 py-2 rounded-md border border-slate-600 focus:border-amber-500 focus:outline-none"
                        />
                    </div>

                    <div className="flex gap-2">
                        <button
                            onClick={handleRestoreBackup}
                            disabled={restoreLoading || restoreJob?.status === 'running' || restoreConfirm !== 'CONFIRM'}
                            className="flex-1 bg-red-600 hover:bg-red-500 text-white font-bold py-2 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {restoreLoading || restoreJob?.status === 'running' ? (
                                <>
                                    <Spinner />
                                    {t('settings.backup.cloud.restore.restore.restoring')}
                                </>
                            ) : (
                                t('settings.backup.cloud.restore.restore.confirmButton')
                            )}
                        </button>
                        <button
                            onClick={() => {
                                setRestoreBackup(null);
                                setRestoreConfirm('');
                                setRestoreDbOnly(false);
                            }}
                            disabled={restoreLoading || restoreJob?.status === 'running'}
                            className="flex-1 bg-slate-600 hover:bg-slate-500 text-white font-bold py-2 rounded-md transition disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {t('settings.backup.cloud.restore.restore.cancelButton')}
                        </button>
                    </div>

                    <JobProgress job={restoreJob} />
                </div>
            )}
        </div>
    );
};
