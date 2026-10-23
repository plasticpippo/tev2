import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BackupSettings } from '../../components/settings/backup';
import { getTenantInfo } from '../../services/userService';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../services/userService', () => ({
  getTenantInfo: vi.fn(),
}));

vi.mock('../../services/backupService', () => ({
  backupService: {
    getCloudStatus: vi.fn().mockResolvedValue({ installed: true, loggedIn: false, email: null }),
    getScheduleSettings: vi.fn().mockResolvedValue({ enabled: false, hour: 4, compress: false }),
    getBackupSettings: vi.fn().mockResolvedValue({}),
    listCloudBackups: vi.fn().mockResolvedValue({ backups: [] }),
  },
}));

const mockedGetTenantInfo = getTenantInfo as unknown as ReturnType<typeof vi.fn>;

describe('BackupSettings cloud mode', () => {
  beforeEach(() => {
    mockedGetTenantInfo.mockReset();
  });

  it('renders ONLY the tenant manual export in cloud mode', async () => {
    mockedGetTenantInfo.mockResolvedValue({ slug: 'x', cloudMode: true });
    render(<BackupSettings />);
    expect(await screen.findByText('settings.backup.tenantExport.download')).toBeInTheDocument();
    // legacy-only sections must be absent
    expect(screen.queryByText('settings.backup.createBackup')).toBeNull();
    expect(screen.queryByText('settings.backup.cloud.setupTitle')).toBeNull();
    expect(screen.queryByText('settings.backup.restoreFile.title')).toBeNull();
  });

  it('falls back to the legacy full UI when cloudMode is undefined', async () => {
    mockedGetTenantInfo.mockResolvedValue({ slug: 'x' });
    render(<BackupSettings />);
    expect(await screen.findAllByText('settings.backup.createBackup')).not.toHaveLength(0);
    expect(screen.queryByText('settings.backup.tenantExport.download')).toBeNull();
  });

  it('falls back to the legacy full UI when tenant-info fails', async () => {
    mockedGetTenantInfo.mockRejectedValue(new Error('offline'));
    render(<BackupSettings />);
    expect(await screen.findAllByText('settings.backup.createBackup')).not.toHaveLength(0);
    expect(screen.queryByText('settings.backup.tenantExport.download')).toBeNull();
  });
});
