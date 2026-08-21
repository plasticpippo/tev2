import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { TableManagement } from '../../components/TableManagement';
import { TableProvider } from '../../components/TableContext';
import { Room, Table } from '../../../shared/types';

// TableProvider depends on the Toast and Session contexts. Mock them so the
// provider can be exercised in isolation (stable identities across renders so
// the provider's data-loading effect does not re-run on every state update).
vi.mock('../../contexts/ToastContext', () => {
  const addToast = vi.fn();
  return { useToast: () => ({ addToast }) };
});

vi.mock('../../contexts/SessionContext', () => {
  const currentUser = { id: 1, username: 'tester', name: 'Test User' };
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

// The tab buttons render a keyboard-shortcut badge next to the label, so
// match them by accessible-name substring.
const layoutTab = () => screen.getByRole('button', { name: /Layout/ });
const roomsTab = () => screen.getByRole('button', { name: /Rooms/ });
const tablesTab = () => screen.getByRole('button', { name: /Tables/ });

describe('TableManagement', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    localStorage.setItem('authToken', validAuthToken);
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

    // Check that the layout tab is active
    expect(layoutTab()).toHaveClass('btn-primary');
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
      expect(screen.getByText(/Are you sure you want to delete the room/)).toBeInTheDocument();
    });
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

  it('filters tables by room when a room is selected', async () => {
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

    // On the layout tab, pick room1 in the room dropdown (first combobox;
    // the second one is the layout-mode selector). Wait for the rooms to be
    // loaded first, otherwise the option is not selectable yet.
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Main Dining' })).toBeInTheDocument();
    });
    const roomSelect = screen.getAllByRole('combobox')[0];
    fireEvent.change(roomSelect, { target: { value: 'room1' } });
    expect(roomSelect).toHaveValue('room1');

    // Switch to the tables tab: only tables of the selected room are listed
    fireEvent.click(tablesTab());
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });
    expect(screen.queryByText('Patio Table')).not.toBeInTheDocument();
  });

  it('updates layout mode when mode is changed', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for initial render
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });

    // Change layout mode via the mode dropdown (second combobox)
    const modeSelect = screen.getAllByRole('combobox')[1];
    fireEvent.change(modeSelect, { target: { value: 'edit' } });

    // Check that the mode has changed
    expect(modeSelect).toHaveValue('edit');
  });

  it('selects a room in layout editor', async () => {
    render(
      <MockTableProvider>
        <TableManagement />
      </MockTableProvider>
    );

    // Wait for initial render
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Table Layout Editor' })).toBeInTheDocument();
    });

    // Select a room from the dropdown once the rooms have loaded
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Main Dining' })).toBeInTheDocument();
    });
    const roomSelect = screen.getAllByRole('combobox')[0];
    fireEvent.change(roomSelect, { target: { value: 'room1' } });

    // Check that the room has been selected: the dropdown reflects it and
    // the layout editor shows the room name
    expect(roomSelect).toHaveValue('room1');
    await waitFor(() => {
      expect(screen.getAllByText('Main Dining').length).toBeGreaterThan(0);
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
});
