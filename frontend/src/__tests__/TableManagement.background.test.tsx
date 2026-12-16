import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { updatePersistedState } from '../../utils/persistState';
import { TableManagement } from '../../components/TableManagement';
import { TableProvider } from '../../components/TableContext';
import { Room, Table } from '../../../shared/types';
import '../i18n';

// Mocking the service module cuts the import chain that normally initializes
// react-i18next, so initialize it explicitly (same pattern as FloorPlanView tests).

// Hoisted mock identities so tests and the module factory share them.
const { addToastMock, getRoomsMock, getTablesMock, uploadRoomBackgroundMock, removeRoomBackgroundMock } =
  vi.hoisted(() => ({
    addToastMock: vi.fn(),
    getRoomsMock: vi.fn(),
    getTablesMock: vi.fn(),
    uploadRoomBackgroundMock: vi.fn(),
    removeRoomBackgroundMock: vi.fn(),
  }));

vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

vi.mock('../../contexts/SessionContext', () => {
  const currentUser = { id: '11111111-1111-4111-8111-111111111111', username: 'tester', name: 'Test User' };
  return { useSessionContext: () => ({ currentUser }) };
});

vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    ({ 'k-type': _kType, ...props }, _ref) => <input {...props} />
  ),
}));

// Every export the component tree touches must exist on the mocked module.
vi.mock('../../services/tableService', () => ({
  getRooms: (...args: unknown[]) => getRoomsMock(...args),
  saveRoom: vi.fn(),
  deleteRoom: vi.fn(async () => ({ success: true })),
  getTables: (...args: unknown[]) => getTablesMock(...args),
  saveTable: vi.fn(),
  deleteTable: vi.fn(async () => ({ success: true })),
  updateTablePosition: vi.fn(),
  updateTableStatus: vi.fn(),
  uploadRoomBackground: (...args: unknown[]) => uploadRoomBackgroundMock(...args),
  removeRoomBackground: (...args: unknown[]) => removeRoomBackgroundMock(...args),
}));

// JWT whose exp is far in the future, so isAuthTokenReady() is true.
const validAuthToken = `h.${btoa(JSON.stringify({ exp: 4102444800 }))}.s`;

const mockRooms: Room[] = [
  {
    id: 'room1',
    name: 'Main Dining',
    description: 'Main dining area',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
    tables: []
  },
  {
    id: 'room2',
    name: 'Bar Area',
    description: 'Bar and lounge area',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
    tables: []
  }
];

const mockTables: Table[] = [
  {
    id: 'table1',
    name: 'Table 1',
    x: 100,
    y: 50,
    width: 80,
    height: 80,
    status: 'available',
    roomId: 'room1',
    version: 1,
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
    room: mockRooms[0],
    checks: []
  }
];

const MockTableProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <TableProvider>{children}</TableProvider>
);

const openFullscreen = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
  await screen.findByRole('dialog', { name: 'Layout editor (fullscreen)' });
};

describe('TableManagement room background', () => {
  beforeEach(() => {
    updatePersistedState({ authToken: validAuthToken });
    localStorage.setItem('i18nextLng', 'en');
    getRoomsMock.mockReset().mockResolvedValue(mockRooms);
    getTablesMock.mockReset().mockResolvedValue(mockTables);
    uploadRoomBackgroundMock.mockReset();
    removeRoomBackgroundMock.mockReset();
    addToastMock.mockReset();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('opens the fullscreen editor with the same layout editor component and a Close footer', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    await openFullscreen();

    // The editor is mounted inside the dialog (its own edit toggle + room tabs).
    // The inline editor stays mounted under the overlay, so scope the room-chip
    // assertion to the dialog itself.
    expect(screen.getAllByRole('button', { name: 'Edit Layout' }).length).toBeGreaterThan(0);
    const dialog = screen.getByRole('dialog', { name: 'Layout editor (fullscreen)' });
    expect(within(dialog).getByRole('button', { name: 'Main Dining' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload background' })).toBeInTheDocument();
  });

  it('uploads a background via the service and refreshes rooms so the image appears', async () => {
    const file = new File(['x'], 'bg.png', { type: 'image/png' });
    const roomWithImage: Room = { ...mockRooms[0], backgroundImage: '/uploads/room-backgrounds/main.png' };
    // First getRooms (mount) has no image; after upload the refresh returns it.
    getRoomsMock.mockResolvedValueOnce(mockRooms).mockResolvedValue([roomWithImage, mockRooms[1]]);
    uploadRoomBackgroundMock.mockResolvedValue(roomWithImage);

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    await openFullscreen();

    // No background yet: remove button is hidden.
    expect(screen.queryByRole('button', { name: 'Remove background' })).not.toBeInTheDocument();

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toHaveAttribute('accept', 'image/png,image/jpeg');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(uploadRoomBackgroundMock).toHaveBeenCalledWith('room1', file);
    });

    // The success path refreshes app data (getRooms called again).
    await waitFor(() => {
      expect(getRoomsMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Remove background' })).toBeInTheDocument();
    });
    expect(addToastMock).toHaveBeenCalledWith('Background updated', 'success');
  });

  it('removes the background via the service when one is set', async () => {
    const roomWithImage: Room = { ...mockRooms[0], backgroundImage: '/uploads/room-backgrounds/main.png' };
    // First getRooms (mount) carries the image; the post-remove refresh must
    // return the room WITHOUT it, mirroring the real backend.
    getRoomsMock.mockResolvedValueOnce([roomWithImage, mockRooms[1]]).mockResolvedValue(mockRooms);
    removeRoomBackgroundMock.mockResolvedValue({ ...roomWithImage, backgroundImage: null });

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for rooms to load AND one to be auto-selected: the toolbar's Remove
    // action is scoped to the selected room, and the Fullscreen button renders
    // before any data arrives, so it cannot gate this test.
    await screen.findByText('Bar Area');
    await screen.findByText('Main dining area');

    await openFullscreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove background' }));

    await waitFor(() => {
      expect(removeRoomBackgroundMock).toHaveBeenCalledWith('room1');
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Remove background' })).not.toBeInTheDocument();
    });
  });

  it('toasts an error when the background update fails', async () => {
    const file = new File(['x'], 'bg.png', { type: 'image/png' });
    uploadRoomBackgroundMock.mockRejectedValue(new Error('boom'));

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    await openFullscreen();
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledWith('Background update failed: boom', 'error');
    });
  });
});
