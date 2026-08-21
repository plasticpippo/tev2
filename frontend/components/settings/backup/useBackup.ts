import { useCallback, useEffect, useRef, useState } from 'react';
import { backupService } from '../../../services/backupService';

export interface CloudStatus {
    installed: boolean;
    loggedIn: boolean;
    email: string | null;
}

export interface BackupJob {
    id: string;
    type: 'backup' | 'restore';
    status: 'pending' | 'running' | 'success' | 'failed';
    output: string[];
    startedAt: string;
    completedAt?: string;
    error?: string;
}

export interface CloudBackup {
    filename: string;
    size: string;
    date: string;
}

export interface ScheduleSettings {
    enabled: boolean;
    hour: number;
    compress: boolean;
}

// Cross-section shared state for the backup page: MEGA cloud status and the
// schedule/retention settings (the compress flag feeds the cloud backup run).
// Owned once by the page composition so every section sees the same values.
export function useBackup() {
    const [cloudStatus, setCloudStatus] = useState<CloudStatus | null>(null);
    const [cloudStatusLoading, setCloudStatusLoading] = useState(true);
    const [scheduleSettings, setScheduleSettings] = useState<ScheduleSettings>({
        enabled: false,
        hour: 4,
        compress: false
    });
    const [retention, setRetention] = useState(30);

    const fetchCloudStatus = useCallback(async () => {
        setCloudStatusLoading(true);
        try {
            const data = await backupService.getCloudStatus();
            setCloudStatus(data);
        } catch (error) {
            console.error('Failed to fetch cloud status:', error);
        } finally {
            setCloudStatusLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchCloudStatus();

        backupService
            .getScheduleSettings()
            .then((data) => setScheduleSettings(data))
            .catch((error) => console.error('Failed to fetch schedule settings:', error));

        backupService
            .getBackupSettings()
            .then((data) => {
                if (data?.cloud?.retention) {
                    setRetention(data.cloud.retention);
                }
            })
            .catch(() => { /* ignore */ });
    }, [fetchCloudStatus]);

    return {
        cloudStatus,
        cloudStatusLoading,
        refreshCloudStatus: fetchCloudStatus,
        scheduleSettings,
        setScheduleSettings,
        retention,
        setRetention,
    };
}

// Generic poller for the asynchronous backup/restore jobs. Mirrors the
// original BackupSettings semantics: up to 150 polls at 2s intervals, up to
// 10 consecutive failed status fetches (3s backoff) before giving up, and all
// callbacks stop firing after the owning section unmounts.
export interface JobPollHandlers {
    onJob: (job: BackupJob) => void;
    onSuccess?: (job: BackupJob) => void;
    onFailed?: (job: BackupJob) => void;
    onTimeout?: () => void;
}

const MAX_RETRIES = 150;
const MAX_ERRORS = 10;

export function useJobPoller() {
    const isMountedRef = useRef(true);

    useEffect(() => {
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    const poll = useCallback(
        (jobId: string, handlers: JobPollHandlers, retries = 0, errorCount = 0) => {
            if (!isMountedRef.current) return;

            if (retries >= MAX_RETRIES) {
                handlers.onTimeout?.();
                return;
            }

            backupService
                .getJobStatus(jobId)
                .then((job) => {
                    if (!isMountedRef.current) return;

                    handlers.onJob(job);

                    if (job.status === 'success') {
                        handlers.onSuccess?.(job);
                    } else if (job.status === 'failed') {
                        handlers.onFailed?.(job);
                    } else {
                        setTimeout(() => poll(jobId, handlers, retries + 1, 0), 2000);
                    }
                })
                .catch(() => {
                    if (!isMountedRef.current) return;
                    if (errorCount < MAX_ERRORS) {
                        setTimeout(() => poll(jobId, handlers, retries, errorCount + 1), 3000);
                        return;
                    }
                    handlers.onTimeout?.();
                });
        },
        []
    );

    return { poll, isMountedRef };
}
