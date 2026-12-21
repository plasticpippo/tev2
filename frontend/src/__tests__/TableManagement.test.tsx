import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { updatePersistedState } from '../../utils/persistState';
import { TableManagement } from '../../components/TableManagement';
import { TableProvider } from '../../components/TableContext';
import { Room, Table } from '../../../shared/types';
// Mocked module (see vi.mock below): calling useToast() hands back the shared
// addToast spy so tests can inspect undo-toast calls.
import { useToast } from '../../contexts/ToastContext';

// TableProvider depends on the Toast and Session contexts. Mock them so the
// provider can be exercised in isolation (stable identities across renders so
// the provider's data-loading effect does not re-run on every state update).
vi.mock('../../contexts/ToastContext', () => {
  const addToast = vi.fn();
  return { useToast: () => ({ addToast }) };
});

vi.mock('../../contexts/SessionContext', () => {
  const currentUser = { id: '11111111-1111-4111-8111-111111111111', username: 'tester', name: 'Test User' };
  return { useSessionContext: () => ({ currentUser }) };
});

// The room/table forms use VKeyboardInput, which requires the virtual
// keyboard provider. Replace it with a plain input so the form modals can be
// tested without that provider.
vi.mock('../../components/VKeyboardInput', () => ({
  VKeyboardInput: React.forwardRef<HTMLInputElement, Record<string, unknown>>(
    ({ 'k-type': _kType, ...props }, _ref) => <input {...props} />
  ),
}));

const fetchMock = vi.fn();

// JWT whose exp is far in the future, so isAuthTokenReady() is true and
// getAuthHeaders() keeps the token (no expiry redirect).
const validAuthToken = `h.${btoa(JSON.stringify({ exp: 4102444800 }))}.s`;

// Mock the context values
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
  },
  {
    id: 'table2',
    name: 'Table 2',
    x: 200,
    y: 150,
    width: 80,
    height: 80,
    status: 'occupied',
    roomId: 'room1',
    version: 1,
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
    room: mockRooms[0],
    checks: []
  }
];

// Mock the TableContext data source
const MockTableProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <TableProvider>
      {children}
    </TableProvider>
  );
};

// The tab buttons render a keyboard-shortcut badge next to the label ("L",
// "M", "T"), and the layout editor adds its own "Edit Layout"/"Done" toggle —
// so match the tabs by an anchored prefix to avoid ambiguity.
const layoutTab = () => screen.getByRole('button', { name: /^Layout/ });
const roomsTab = () => screen.getByRole('button', { name: /^Rooms/ });
const tablesTab = () => screen.getByRole('button', { name: /^Tables/ });

describe('TableManagement', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    updatePersistedState({ authToken: validAuthToken });
    localStorage.setItem('i18nextLng', 'en');

    // Mock successful API responses for initial data load
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockRooms
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockTables
      });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('renders the TableManagement component with layout tab as default', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });

    // Check that the layout tab is active (active tabs use explicit WCAG-safe
    // amber-700 classes instead of the global btn-primary)
    expect(layoutTab()).toHaveClass('bg-amber-700');
    expect(layoutTab()).not.toHaveClass('btn-primary');
    expect(roomsTab()).toHaveClass('btn-secondary');
    expect(tablesTab()).toHaveClass('btn-secondary');
  });

  it('switches between tabs correctly', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for initial render
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });

    // Click on Rooms tab
    fireEvent.click(roomsTab());
    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    // Click on Tables tab
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });

    // Click back to Layout tab
    fireEvent.click(layoutTab());
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });
  });

  it('displays rooms in rooms tab', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to rooms tab
    fireEvent.click(roomsTab());

    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
      expect(screen.getByText('Bar Area')).toBeInTheDocument();
    });

    expect(screen.getByText('Main dining area')).toBeInTheDocument();
    expect(screen.getByText('Bar and lounge area')).toBeInTheDocument();
  });

  it('displays tables in tables tab', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to tables tab
    fireEvent.click(tablesTab());

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });

    // Each row shows the room assignment and the translated status (both
    // tables live in the same room, so the room line appears once per row)
    expect(screen.getAllByText(/Room: Main Dining/)).toHaveLength(2);
    expect(screen.getByText(/Status: Available/)).toBeInTheDocument();
    expect(screen.getByText(/Status: Occupied/)).toBeInTheDocument();
  });

  it('shows add room modal when Add Room button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to rooms tab
    fireEvent.click(roomsTab());

    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    // Click Add Room button
    fireEvent.click(screen.getByRole('button', { name: /Add Room/ }));

    // Check that the modal is displayed
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Add Room' })).toBeInTheDocument();
    });
  });

  it('shows add table modal when Add Table button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to tables tab
    fireEvent.click(tablesTab());

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Click Add Table button
    fireEvent.click(screen.getByRole('button', { name: /Add Table/ }));

    // Check that the modal is displayed
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Add Table' })).toBeInTheDocument();
    });
  });

  it('add table form is simplified: name prefilled, room as chips, no status field', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for the admin translations to load before matching by label
    await waitFor(() => {
      expect(tablesTab()).toBeInTheDocument();
    });
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Add Table/ }));
    const dialog = await waitFor(() => {
      const d = screen.getByRole('dialog', { name: 'Add Table' });
      expect(d).toBeInTheDocument();
      return d;
    });

    // Name is prefilled with the room's next free number (Table 1, Table 2 -> Table 3)
    expect(within(dialog).getByLabelText(/Table Name/i)).toHaveValue('Table 3');

    // Room selection is a segmented button group, not a dropdown
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Main Dining' })).toHaveAttribute('aria-pressed', 'true');

    // Status is operational state set from the POS — it is not in the form
    expect(within(dialog).queryByLabelText(/Status/i)).not.toBeInTheDocument();

    // Numeric position/size inputs live collapsed behind the Advanced toggle
    const advanced = within(dialog).getByText('Advanced position & size').closest('details');
    expect(advanced).not.toBeNull();
    expect(advanced).toHaveProperty('open', false);
    fireEvent.click(within(dialog).getByText('Advanced position & size'));
    expect(advanced).toHaveProperty('open', true);
    expect(within(dialog).getByLabelText('X Position')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Width')).toBeInTheDocument();
  });

  it('shows edit room modal when Edit button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to rooms tab
    fireEvent.click(roomsTab());

    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    // Click Edit button for the first room
    fireEvent.click(screen.getAllByRole('button', { name: /Edit/ })[0]);

    // Check that the modal is displayed with Edit title
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Edit Room' })).toBeInTheDocument();
    });
  });

  it('shows edit table modal when Edit button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to tables tab
    fireEvent.click(tablesTab());

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Click Edit button for the first table
    fireEvent.click(screen.getAllByRole('button', { name: /Edit/ })[0]);

    // Check that the modal is displayed with Edit title
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Edit Table' })).toBeInTheDocument();
    });
  });

  it('shows confirmation modal when Delete Room button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to rooms tab
    fireEvent.click(roomsTab());

    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    // Click Delete button for the first room
    fireEvent.click(screen.getAllByRole('button', { name: /Delete/ })[0]);

    // Check that the confirmation modal is displayed
    await waitFor(() => {
      expect(screen.getByText(/Are you sure you want to delete room/)).toBeInTheDocument();
    });
  });

  it('refused room delete keeps the modal open with the reason inline', async () => {
    // The DELETE call is refused (room still has tables): the modal must stay
    // open and show the reason inline instead of failing silently.
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockRooms
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockTables
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Room still has tables' })
      });

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    fireEvent.click(roomsTab());
    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Delete/ })[0]);
    await waitFor(() => {
      expect(screen.getByText(/Are you sure you want to delete room/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // The reason is composed with tables.deleteFailed around the raw server
    // message and rendered inside the modal; the modal stays open and the
    // room is not removed.
    await waitFor(() => {
      expect(screen.getByText('Delete failed: Room still has tables')).toBeInTheDocument();
    });
    expect(screen.getByTestId('confirmation-backdrop')).toBeInTheDocument();
    expect(screen.getByText('Main Dining')).toBeInTheDocument();
  });

  it('shows confirmation modal when Delete Table button is clicked', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Switch to tables tab
    fireEvent.click(tablesTab());

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Click Delete button for the first table
    fireEvent.click(screen.getAllByRole('button', { name: /Delete/ })[0]);

    // Check that the confirmation modal is displayed
    await waitFor(() => {
      expect(screen.getByText(/Are you sure you want to delete the table/)).toBeInTheDocument();
    });
  });

  it('filters tables by room using the explicit chip row', async () => {
    // Include a table belonging to room2 to prove the filtering works
    const patioTable: Table = {
      id: 'table3',
      name: 'Patio Table',
      x: 20,
      y: 20,
      width: 80,
      height: 80,
      status: 'available',
      roomId: 'room2',
      version: 1,
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-01T00:00:00Z',
      room: mockRooms[1],
      checks: []
    };

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockRooms
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [...mockTables, patioTable]
      });

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // On the tables tab, all rooms are listed by default
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
      expect(screen.getByText('Patio Table')).toBeInTheDocument();
    });

    // Filtering is an explicit chip row ("All Rooms" | one room per chip)
    const allRoomsChip = screen.getByRole('button', { name: 'All Rooms' });
    expect(allRoomsChip).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Main Dining' }));
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });
    expect(screen.queryByText('Patio Table')).not.toBeInTheDocument();

    // "All Rooms" brings everything back
    fireEvent.click(allRoomsChip);
    await waitFor(() => {
      expect(screen.getByText('Patio Table')).toBeInTheDocument();
    });
  });

  it('toggles layout edit mode with the Edit Layout button', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for initial render
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });

    // The mode dropdown is gone; a single toggle button in the editor header
    // switches between view and edit
    const toggle = screen.getByRole('button', { name: 'Edit Layout' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Edit Layout' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('selects a room in the layout editor via the room tab bar', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for the rooms to be loaded; the first room is auto-selected
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // The room is chosen with the tab bar rendered inside the editor
    const barAreaChip = screen.getByRole('button', { name: 'Bar Area' });
    expect(barAreaChip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(barAreaChip);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Bar Area' })).toHaveAttribute('aria-pressed', 'true');
    });

    // room1's tables are no longer shown; room2 has none
    await waitFor(() => {
      expect(screen.queryByTitle('Table 1 - Available')).not.toBeInTheDocument();
    });
  });

  it('displays error message when context has error', async () => {
    // Rooms fetch fails with a server error; tables fetch succeeds so the
    // error state comes from the rooms request only.
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Failed to fetch rooms' })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => []
      });

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Check that the error message is displayed
    await waitFor(() => {
      expect(screen.getByText('Failed to fetch rooms')).toBeInTheDocument();
    });
  });

  it('overlap warning renders live in the table modal and save stays enabled (bug 038)', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Add Table/ }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Add Table' }));

    // Defaults (50,50 80x80) already overlap Table 1 (100,50 80x80)
    expect(within(dialog).getByTestId('table-overlap-warning')).toBeInTheDocument();

    // Move clear of every table: the warning disappears live, no save needed
    fireEvent.click(within(dialog).getByText('Advanced position & size'));
    fireEvent.change(within(dialog).getByLabelText('X Position'), { target: { value: '500' } });
    expect(within(dialog).queryByTestId('table-overlap-warning')).not.toBeInTheDocument();

    // Back over Table 1: warning returns — and Save stays enabled (non-blocking)
    fireEvent.change(within(dialog).getByLabelText('X Position'), { target: { value: '110' } });
    expect(within(dialog).getByTestId('table-overlap-warning')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).not.toBeDisabled();
  });

  it('delete offers a 30s undo whose action re-creates the table via the context (bug 039)', async () => {
    const { addToast } = useToast() as unknown as { addToast: ReturnType<typeof vi.fn> };
    addToast.mockClear();

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => mockRooms })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => mockTables })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ...mockTables[0], id: 'table-new' }) });

    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Delete/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // Row is gone...
    await waitFor(() => {
      expect(screen.queryByText('Table 1')).not.toBeInTheDocument();
    });

    // ...and a 30s toast carries the Undo action with the captured row
    const undoCall = await waitFor(() => {
      const call = addToast.mock.calls.find(
        (c) => c[2] === 30000 && c[3] && typeof c[3].onClick === 'function'
      );
      expect(call).toBeDefined();
      return call;
    });
    expect(undoCall![0]).toBe('Table "Table 1" deleted');
    expect(undoCall![1]).toBe('success');
    expect(undoCall![3].label).toBe('Undo');

    undoCall![3].onClick();

    // Undo re-creates the table through the context: POST /api/tables with
    // the captured fields (capacity absent — the row had none)
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/api/tables') && (init as RequestInit).method === 'POST'
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse((postCall![1] as RequestInit).body as string)).toEqual({
      name: 'Table 1',
      roomId: 'room1',
      x: 100,
      y: 50,
      width: 80,
      height: 80
    });
  });

  it('tables-tab room filter persists across a tab re-entry remount (bug 041)', async () => {
    const patioTable: Table = {
      id: 'table3',
      name: 'Patio Table',
      x: 20,
      y: 20,
      width: 80,
      height: 80,
      status: 'available',
      roomId: 'room2',
      version: 1,
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-01T00:00:00Z',
      room: mockRooms[1],
      checks: []
    };

    // Tab re-entry = the whole page remounts (admin nav switch), so the data
    // source must answer on every mount, not just once.
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: unknown) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => (String(url).includes('/api/rooms') ? mockRooms : [...mockTables, patioTable])
      })
    );

    const renderPage = () =>
      render(
        <MockTableProvider>
          <TableManagement />
        </MockTableProvider>
      );

    const first = renderPage();
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Pick the Main Dining chip: Patio Table (room2) filters out
    fireEvent.click(screen.getByRole('button', { name: 'Main Dining' }));
    await waitFor(() => {
      expect(screen.queryByText('Patio Table')).not.toBeInTheDocument();
    });

    // Leave the page (unmount) and re-enter: the chip selection survives
    first.unmount();
    renderPage();
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Main Dining' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Patio Table')).not.toBeInTheDocument();

    // Reset the module-level slot so later runs start unfiltered
    fireEvent.click(screen.getByRole('button', { name: 'All Rooms' }));
  });
});
