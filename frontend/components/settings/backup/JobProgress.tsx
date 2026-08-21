import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupJob } from './useBackup';

export const Spinner: React.FC = () => (
    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
    </svg>
);

// Inline progress panel for an async backup/restore job (status line, output
// log tail, error). Shared by every section that starts a job.
export const JobProgress: React.FC<{ job: BackupJob | null }> = ({ job }) => {
    const { t } = useTranslation('admin');

    if (!job) return null;

    const isRunning = job.status === 'running' || job.status === 'pending';
    const isError = job.status === 'failed';
    const isSuccess = job.status === 'success';

    return (
        <div className={`mt-4 p-3 rounded-md ${isError ? 'bg-red-900/30' : isSuccess ? 'bg-green-900/30' : 'bg-slate-700/50'}`}>
            <div className="flex items-center gap-2 mb-2">
                {isRunning && <Spinner />}
                <span className={`text-sm ${isError ? 'text-red-400' : isSuccess ? 'text-green-400' : 'text-slate-300'}`}>
                    {t(`settings.backup.cloud.job.status${job.status.charAt(0).toUpperCase() + job.status.slice(1)}`)}
                </span>
            </div>
            {job.output.length > 0 && (
                <div className="mt-2 p-2 bg-slate-900/50 rounded max-h-32 overflow-y-auto">
                    <pre className="text-xs text-slate-400 font-mono whitespace-pre-wrap">{job.output.join('')}</pre>
                </div>
            )}
            {job.error && (
                <p className="text-sm text-red-400 mt-2">{job.error}</p>
            )}
        </div>
    );
};
