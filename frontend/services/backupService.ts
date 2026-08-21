import { apiUrl, getAuthHeaders, makeApiRequest } from './apiBase';
import type {
  BackupJob,
  CloudBackup,
  CloudStatus,
  ScheduleSettings,
} from '../components/settings/backup/useBackup';

// All JSON endpoints go through makeApiRequest (shared auth-header handling,
// 401 redirect, timeout, deduplication). Two endpoints deliberately bypass it:
//  - downloadLocalBackup streams a binary attachment and can exceed
//    makeApiRequest's 10s timeout (pg_dump of a large database takes longer);
//  - uploadRestoreFile is multipart/form-data, which makeApiRequest would
//    send with JSON content-type headers.
// For those raw calls the caller falls back to its translated default message
// whenever the server did not provide one (services have no i18n access).

export interface LocalBackupDownload {
  blob: Blob;
  filename: string;
}

export const backupService = {
  getCloudStatus(): Promise<CloudStatus> {
    return makeApiRequest(apiUrl('/api/backup/cloud/status'));
  },

  installMega(): Promise<{ jobId: string }> {
    return makeApiRequest(apiUrl('/api/backup/cloud/install'), { method: 'POST' });
  },

  megaLogin(email: string, password: string): Promise<{ jobId: string }> {
    return makeApiRequest(apiUrl('/api/backup/cloud/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  },

  megaLogout(): Promise<void> {
    return makeApiRequest(apiUrl('/api/backup/cloud/logout'), { method: 'POST' });
  },

  startCloudBackup(compress: boolean): Promise<{ jobId: string }> {
    return makeApiRequest(apiUrl('/api/backup/cloud'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ compress }),
    });
  },

  getJobStatus(jobId: string): Promise<BackupJob> {
    return makeApiRequest(apiUrl(`/api/backup/cloud/jobs/${jobId}`));
  },

  listCloudBackups(): Promise<{ backups: CloudBackup[] }> {
    return makeApiRequest(apiUrl('/api/backup/cloud/list'));
  },

  startCloudRestore(filename: string, dbOnly: boolean): Promise<{ jobId: string }> {
    return makeApiRequest(apiUrl('/api/backup/cloud/restore'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, dbOnly }),
    });
  },

  getScheduleSettings(): Promise<ScheduleSettings> {
    return makeApiRequest(apiUrl('/api/backup/schedule'));
  },

  getBackupSettings(): Promise<{ cloud?: { retention?: number } }> {
    return makeApiRequest(apiUrl('/api/backup/settings'));
  },

  saveBackupSettings(schedule: ScheduleSettings, retention: number): Promise<void> {
    return makeApiRequest(apiUrl('/api/backup/settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule, retention }),
    });
  },

  async uploadRestoreFile(file: File): Promise<{ jobId: string }> {
    const formData = new FormData();
    formData.append('backup', file);

    const response = await fetch(apiUrl('/api/backup/restore/upload'), {
      method: 'POST',
      headers: getAuthHeaders(false),
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || '');
    }

    return response.json();
  },

  async downloadLocalBackup(kind: 'database' | 'full'): Promise<LocalBackupDownload> {
    const endpoint = kind === 'full' ? '/api/backup/local/full' : '/api/backup/local';
    const response = await fetch(apiUrl(endpoint), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || '');
    }

    const blob = await response.blob();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename =
      kind === 'full' ? `assopos_full_${timestamp}.tar.gz` : `database_backup_${timestamp}.sql`;

    return { blob, filename };
  },
};
