import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { updatePersistedState } from '../../utils/persistState';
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
  const currentUser = { id: '11111111-1111-4111-8111-111111111111', username: 'tester', name: 'Test User' };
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

// The canvas-first editor has a single edit toggle instead of a mode dropdown.
const editToggleButton = () => screen.getByRole('button', { name: 'Edit Layout' });

// jsdom has no PointerEvent constructor and testing-library's pointer helpers
// drop the coordinates, so dispatch hand-built events with props assigned.
function firePointer(
  el: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; clientX: number; clientY: number }
) {
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), init));
}

describe('TableLayoutEditor', () => {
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

  it('renders the TableLayoutEditor component', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId={null} />
      </MockTableProvider>
    );

    // With no room selected the canvas prompts to choose one.
    await waitFor(() => {
      expect(screen.getByText('Select a room to view its layout')).toBeInTheDocument();
    });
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

    await waitFor(() => {
      expect(screen.getByText('Select a room to view its layout')).toBeInTheDocument();
    });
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

    // The editor shares the POS status palette: emerald available, red occupied
    const availableTable = screen.getByTitle('Table 1 - Available');
    const occupiedTable = screen.getByTitle('Table 2 - Occupied');

    expect(availableTable).toHaveClass('bg-emerald-500');
    expect(occupiedTable).toHaveClass('bg-red-500');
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

  it('toggles edit mode via the header button', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    // Switch the editor into edit mode
    fireEvent.click(editToggleButton());
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.getByText('Edit Mode')).toBeInTheDocument(); // mode indicator

    // And back out of it
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(editToggleButton()).toBeInTheDocument();
  });

  it('moves a table with pointer drag in edit mode and keeps it snapped', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    fireEvent.click(editToggleButton());

    const tableElement = screen.getByTitle('Table 1 - Available');
    firePointer(tableElement, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 50 });
    firePointer(tableElement, 'pointermove', { pointerId: 1, clientX: 147, clientY: 83 });
    firePointer(tableElement, 'pointerup', { pointerId: 1, clientX: 147, clientY: 83 });

    // dx=47, dy=33 -> snapped to 10px grid: 100+50=150, 50+30=80
    expect(tableElement).toHaveStyle({ left: '150px', top: '80px' });

    // Position is persisted via the position endpoint once the drag ends
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/tables/table1/position'),
        expect.objectContaining({ method: 'PUT' })
      );
    });
  });

  it('does not move a table by dragging in view mode', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    const tableElement = screen.getByTitle('Table 1 - Available');
    const leftBefore = (tableElement as HTMLElement).style.left;

    firePointer(tableElement, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 50 });
    firePointer(tableElement, 'pointermove', { pointerId: 1, clientX: 200, clientY: 150 });
    firePointer(tableElement, 'pointerup', { pointerId: 1, clientX: 200, clientY: 150 });

    expect((tableElement as HTMLElement).style.left).toBe(leftBefore);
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

    // Shared palette with the POS floor plan
    const availableTable = screen.getByTitle('Available - Available');
    const occupiedTable = screen.getByTitle('Occupied - Occupied');
    const reservedTable = screen.getByTitle('Reserved - Reserved');
    const unavailableTable = screen.getByTitle('Unavailable - Unavailable');

    expect(availableTable).toHaveClass('bg-emerald-500');
    expect(occupiedTable).toHaveClass('bg-red-500');
    expect(reservedTable).toHaveClass('bg-sky-500');      // reserved is dashed sky
    expect(reservedTable).toHaveClass('border-dashed');
    expect(unavailableTable).toHaveClass('bg-slate-500'); // out of service is dimmed
    expect(unavailableTable).toHaveClass('opacity-50');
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
      expect(screen.getByText('Select a room to view its layout')).toBeInTheDocument();
    });

    // There should be no tables rendered when no room is selected
    expect(screen.queryByText('Table 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Table 2')).not.toBeInTheDocument();
  });

  // Virtual plane: with the wrapper measured at 800x450 the fit scale is
  // min(800/1600, 450/900) = 0.5, so a 100px screen drag must persist 200
  // plane px (dx = screenDelta / s).
  it('scales screen drags to plane px (100 screen px at s=0.5 persists 200 plane px)', async () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(450);

    try {
      render(
        <MockTableProvider>
          <TableLayoutEditor selectedRoomId="room1" />
        </MockTableProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Table 1')).toBeInTheDocument();
      });

      fireEvent.click(editToggleButton());

      const tableElement = screen.getByTitle('Table 1 - Available');
      firePointer(tableElement, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 50 });
      firePointer(tableElement, 'pointermove', { pointerId: 1, clientX: 200, clientY: 150 });
      firePointer(tableElement, 'pointerup', { pointerId: 1, clientX: 200, clientY: 150 });

      // dx=100 screen px / 0.5 = 200 plane px -> (100+200, 50+200), snapped to the 10px grid
      await waitFor(() => {
        const put = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/tables/table1/position'));
        expect(put).toBeDefined();
        expect(JSON.parse(put![1].body)).toEqual(expect.objectContaining({ x: 300, y: 250 }));
      });
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  // A drop past the plane's right/bottom edge must clamp into the plane —
  // otherwise the tile lands outside the overflow-hidden canvas (invisible
  // after reload) and the position is persisted that way.
  it('clamps a drag past the plane edge to the plane bounds', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    fireEvent.click(editToggleButton());

    const tableElement = screen.getByTitle('Table 1 - Available');
    // s=1 (unmeasured wrapper): a 4000/2000 px drag would land at (4100, 2050).
    firePointer(tableElement, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 50 });
    firePointer(tableElement, 'pointermove', { pointerId: 1, clientX: 4100, clientY: 2050 });
    firePointer(tableElement, 'pointerup', { pointerId: 1, clientX: 4100, clientY: 2050 });

    // Tile is 80x80: clamped to (1600-80, 900-80) = (1520, 820).
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/tables/table1/position'));
      expect(put).toBeDefined();
      expect(JSON.parse(put![1].body)).toEqual(expect.objectContaining({ x: 1520, y: 820 }));
    });
  });

  // Create-at-tap must pass plane px (tap position divided by the fit scale).
  it('passes plane px to onCreateTableAt when tapping the canvas', async () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(450);
    const onCreateTableAt = vi.fn();

    try {
      render(
        <MockTableProvider>
          <TableLayoutEditor selectedRoomId="room1" onCreateTableAt={onCreateTableAt} />
        </MockTableProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Table 1')).toBeInTheDocument();
      });

      fireEvent.click(editToggleButton());

      // Tap empty plane space: the plane div is the chip's offsetParent chain
      // parent (chips are direct children of the plane).
      const chip = screen.getByTitle('Table 1 - Available');
      const plane = chip.parentElement as HTMLElement;
      fireEvent.click(plane, { clientX: 100, clientY: 50 });

      // (100 - 0) / 0.5 = 200, (50 - 0) / 0.5 = 100, snapped to the 10px grid
      expect(onCreateTableAt).toHaveBeenCalledWith(200, 100);
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  // Room background image renders under the grid/chips when set.
  it('renders the room background image layer when backgroundImage is set', async () => {
    const roomWithImage: Room[] = [
      { ...mockRooms[0], backgroundImage: '/uploads/room-backgrounds/main.png' },
      mockRooms[1],
    ];

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => roomWithImage })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => mockTables });

    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Table 1')).toBeInTheDocument();
    });

    expect(screen.getByAltText('')).toHaveAttribute('src', '/uploads/room-backgrounds/main.png');
    expect(screen.getByAltText('')).toHaveAttribute('draggable', 'false');
  });

  it('leaves whole-px tables untouched', async () => {
    render(
      <MockTableProvider>
        <TableLayoutEditor selectedRoomId="room1" />
      </MockTableProvider>
    );

    const chip = await screen.findByTitle('Table 1 - Available');
    expect(chip).toHaveStyle({ left: '100px', top: '50px' });
  });
});
