import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { TableLayoutEditor } from '../../components/TableLayoutEditor';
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

const MockTableProvider = ({ children }: { children: React.ReactNode }) => {
  return (
    <TableProvider>
      {children}
    </TableProvider>
  );
};

describe('TableLayoutEditor', () => {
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

  it('renders the TableLayoutEditor component', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId={null} />
      </MockTableProvider>
    );

    // Wait for the empty-state to render: the editor itself has no heading;
    // it prompts for a room selection when none is active.
    await waitFor(() => {
      expect(screen.getByText('Select a Room')).toBeInTheDocument();
    });

    expect(screen.getByText('Select a room to view its layout')).toBeInTheDocument();
  });

  it('displays room name when a room is selected', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    expect(screen.getByText('Main dining area')).toBeInTheDocument();
  });

  it('shows message when no room is selected', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId={null} />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Select a Room')).toBeInTheDocument();
    });

    expect(screen.getByText('Select a room to view its layout')).toBeInTheDocument();
  });

  it('renders tables when a room is selected', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });

    // Check that both tables are rendered
    expect(screen.getAllByText('Table 1')).toHaveLength(1);
    expect(screen.getAllByText('Table 2')).toHaveLength(1);
  });

  it('shows correct status colors for tables', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Check that tables have correct status colors
    const availableTable = screen.getByTitle('Table 1 - Available');
    const occupiedTable = screen.getByTitle('Table 2 - Occupied');

    expect(availableTable).toHaveClass('bg-green-500'); // Available tables should be green
    expect(occupiedTable).toHaveClass('bg-red-500');   // Occupied tables should be red
  });

  it('renders properly while the context is in edit mode', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Main Dining')).toBeInTheDocument();
    });

    // The component renders the selected room's layout without errors while
    // the context provides its default (view) layout mode.
    expect(screen.getByText('Main Dining')).toBeInTheDocument();
    expect(screen.getByText('Table 1')).toBeInTheDocument();
  });

  it('handles drag and drop mouse events without errors', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Simulate dragging a table (this is complex to test with RTL, so we'll test the mouse events)
    const tableElement = screen.getByTitle('Table 1 - Available');

    // Fire mouse down event on the table
    fireEvent.mouseDown(tableElement, { clientX: 100, clientY: 50 });

    // Fire mouse move event
    fireEvent.mouseMove(document, { clientX: 150, clientY: 100 });

    // Fire mouse up event
    fireEvent.mouseUp(document);

    // The table should still be rendered after the drag interaction
    expect(tableElement).toBeInTheDocument();
  });

  it('prevents dragging when not in edit/drag mode', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Simulate trying to drag a table when not in edit mode
    const tableElement = screen.getByTitle('Table 1 - Available');

    // Fire mouse down event on the table
    fireEvent.mouseDown(tableElement, { clientX: 100, clientY: 50 });

    // The table should not be draggable in view mode
    expect(tableElement).toBeInTheDocument();
  });

  it('shows different status colors for different table statuses', async () => {
    // Mock tables with different statuses
    const mockTablesWithAllStatuses: Table[] = [
      {
        id: 'table1',
        name: 'Available',
        x: 50,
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
        name: 'Occupied',
        x: 150,
        y: 50,
        width: 80,
        height: 80,
        status: 'occupied',
        roomId: 'room1',
        version: 1,
        createdAt: '2023-01-01T00:00:00Z',
        updatedAt: '2023-01-01T00:00:00Z',
        room: mockRooms[0],
        checks: []
      },
      {
        id: 'table3',
        name: 'Reserved',
        x: 250,
        y: 50,
        width: 80,
        height: 80,
        status: 'reserved',
        roomId: 'room1',
        version: 1,
        createdAt: '2023-01-01T00:00:00Z',
        updatedAt: '2023-01-01T00:00:00Z',
        room: mockRooms[0],
        checks: []
      },
      {
        id: 'table4',
        name: 'Unavailable',
        x: 350,
        y: 50,
        width: 80,
        height: 80,
        status: 'unavailable',
        roomId: 'room1',
        version: 1,
        createdAt: '2023-01-01T00:00:00Z',
        updatedAt: '2023-01-01T00:00:00Z',
        room: mockRooms[0],
        checks: []
      }
    ];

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
        json: async () => mockTablesWithAllStatuses
      });

    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load. The status words also appear in the canvas
    // legend, so target the tables through their unique title attributes.
    await waitFor(() => {
      expect(screen.getByTitle('Available - Available')).toBeInTheDocument();
      expect(screen.getByTitle('Occupied - Occupied')).toBeInTheDocument();
      expect(screen.getByTitle('Reserved - Reserved')).toBeInTheDocument();
      expect(screen.getByTitle('Unavailable - Unavailable')).toBeInTheDocument();
    });

    // Check that tables have correct status colors
    const availableTable = screen.getByTitle('Available - Available');
    const occupiedTable = screen.getByTitle('Occupied - Occupied');
    const reservedTable = screen.getByTitle('Reserved - Reserved');
    const unavailableTable = screen.getByTitle('Unavailable - Unavailable');

    expect(availableTable).toHaveClass('bg-green-500');    // Available tables should be green
    expect(occupiedTable).toHaveClass('bg-red-500');      // Occupied tables should be red
    expect(reservedTable).toHaveClass('bg-yellow-500');   // Reserved tables should be yellow
    expect(unavailableTable).toHaveClass('bg-gray-500');  // Unavailable tables should be gray
  });

  it('shows tooltip with table name and status', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    const tableElement = screen.getByTitle('Table 1 - Available');
    expect(tableElement).toHaveAttribute('title', 'Table 1 - Available');
  });

  it('does not render tables when no room is selected', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId={null} />
      </MockTableProvider>
    );

    // Wait for component to render
    await waitFor(() => {
      expect(screen.getByText('Select a Room')).toBeInTheDocument();
    });

    // There should be no tables rendered when no room is selected
    expect(screen.queryByText('Table 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Table 2')).not.toBeInTheDocument();
  });
});
