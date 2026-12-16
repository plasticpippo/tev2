import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DevicesSettings } from '../../components/admin/views/DevicesSettings';
import { updatePersistedState } from '../../utils/persistState';
import type { DeviceInfo } from '../../services/deviceService';

// CONTRACT-device-registry §FE3: admin-only Devices panel — list, inline
// rename, ban/restore with confirm copy that states real semantics, hidden
// for non-admin roles.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, vars?: Record<string, string>) =>
    vars && vars.name ? `${key}:${vars.name}` : key }),
  // deviceService → apiBase → src/i18n .use(initReactI18next) needs the export.
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

const renameDevice = vi.fn();
const setDeviceStatus = vi.fn();
vi.mock('../../services/deviceService', () => ({
  getDevices: vi.fn(),
  renameDevice: (...args: unknown[]) => renameDevice(...args),
  setDeviceStatus: (...args: unknown[]) => setDeviceStatus(...args),
}));

import { getDevices } from '../../services/deviceService';
const mockedGetDevices = vi.mocked(getDevices);

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  publicId: 'cccccccc-3333-4ccc-8ccc-333333333333',
  name: 'Bar 1 tablet',
  status: 'ACTIVE',
  lastSeenAt: '2026-12-12T10:00:00.000Z',
  lastUserName: 'Luca',
  lastIp: '10.0.0.5',
  tillName: 'Bar 1',
  ...over,
});

describe('DevicesSettings panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetDevices.mockResolvedValue([
      device(),
      device({ publicId: 'dddddddd-4444-4ddd-8ddd-444444444444', name: 'Bar 2 tablet', status: 'BANNED', lastUserName: null, lastIp: null, lastSeenAt: null }),
    ]);
  });

  it('renders the device list (name, status, last seen, last user, last IP)', async () => {
    render(<DevicesSettings currentUserRole="Admin" />);
    expect(await screen.findByText('Bar 1 tablet')).toBeInTheDocument();
    expect(screen.getByText('Bar 2 tablet')).toBeInTheDocument();
    expect(screen.getByText('settings.devices.active')).toBeInTheDocument();
    expect(screen.getByText('settings.devices.banned')).toBeInTheDocument();
    expect(screen.getByText('Luca')).toBeInTheDocument();
  });

  it('renames inline', async () => {
    renameDevice.mockResolvedValue(device({ name: 'Terrazza' }));
    const user = userEvent.setup();
    render(<DevicesSettings currentUserRole="Admin" />);
    // Two devices → two rename buttons; scope to the first device's row.
    const row = (await screen.findByText('Bar 1 tablet')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'settings.devices.rename' }));
    const input = screen.getByLabelText('settings.devices.name');
    await user.clear(input);
    await user.type(input, 'Terrazza');
    await user.click(screen.getByRole('button', { name: 'buttons.save' }));
    await waitFor(() => expect(renameDevice).toHaveBeenCalledWith('cccccccc-3333-4ccc-8ccc-333333333333', 'Terrazza'));
    expect(await screen.findByText('Terrazza')).toBeInTheDocument();
  });

  it('ban flow: confirm modal states semantics, then calls setDeviceStatus BANNED', async () => {
    setDeviceStatus.mockResolvedValue(device({ status: 'BANNED' }));
    const user = userEvent.setup();
    render(<DevicesSettings currentUserRole="Admin" />);
    await user.click(await screen.findByRole('button', { name: 'settings.devices.ban' }));
    // Semantics copy: next request rejected; active session continues until
    // token expiry/password reset.
    expect(await screen.findByText('settings.devices.banConfirm:Bar 1 tablet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(setDeviceStatus).toHaveBeenCalledWith('cccccccc-3333-4ccc-8ccc-333333333333', 'BANNED'));
  });

  it('restore flow on a banned device', async () => {
    setDeviceStatus.mockResolvedValue(device({ publicId: 'dddddddd-4444-4ddd-8ddd-444444444444', status: 'ACTIVE' }));
    const user = userEvent.setup();
    render(<DevicesSettings currentUserRole="Admin" />);
    await user.click(await screen.findByRole('button', { name: 'settings.devices.restore' }));
    expect(await screen.findByText('settings.devices.restoreConfirm:Bar 2 tablet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(setDeviceStatus).toHaveBeenCalledWith('dddddddd-4444-4ddd-8ddd-444444444444', 'ACTIVE'));
  });

  it('is hidden for a non-admin role', () => {
    const { container } = render(<DevicesSettings currentUserRole="Cashier" />);
    expect(container).toBeEmptyDOMElement();
    expect(mockedGetDevices).not.toHaveBeenCalled();
  });

  // C19: the row matching the persisted envelope's deviceId is the terminal
  // the admin is using — labelled "(this device)" and never offered a Ban.
  it('marks the current device and hides Ban on it', async () => {
    updatePersistedState({ deviceId: 'cccccccc-3333-4ccc-8ccc-333333333333' });
    mockedGetDevices.mockResolvedValue([
      device(),
      // another ACTIVE device: Ban stays available there
      device({ publicId: 'eeeeeeee-5555-4eee-8eee-555555555555', name: 'Terrace tablet' }),
    ]);

    render(<DevicesSettings currentUserRole="Admin" />);

    const ownRow = (await screen.findByText('Bar 1 tablet')).closest('tr')!;
    expect(within(ownRow).getByText('settings.devices.thisDevice')).toBeInTheDocument();
    expect(within(ownRow).queryByRole('button', { name: 'settings.devices.ban' })).not.toBeInTheDocument();

    const otherRow = screen.getByText('Terrace tablet').closest('tr')!;
    expect(within(otherRow).queryByText('settings.devices.thisDevice')).not.toBeInTheDocument();
    expect(within(otherRow).getByRole('button', { name: 'settings.devices.ban' })).toBeInTheDocument();

    // Restore localStorage for the other tests (no device id => no marker).
    updatePersistedState({ deviceId: null });
  });
});
