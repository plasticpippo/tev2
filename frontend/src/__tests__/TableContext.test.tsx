import React from 'react';
import { render, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { updatePersistedState } from '../../utils/persistState';
import { TableProvider, useTableContext } from '../../components/TableContext';
import { Room, Table } from '../../../shared/types';

// TableProvider depends on the Toast and Session contexts. Mock them so the
// provider can be exercised in isolation: toasts become no-ops and a signed-in
// user is always present. The returned identities must stay stable across
// renders, otherwise the provider's data-loading effect re-runs on every
// state update.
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

type TableContextValue = ReturnType<typeof useTableContext>;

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

// Test component to access context values
const StateProbe = () => {
  const context = useTableContext();
  return (
    <div>
      <div data-testid="rooms-count">{context.rooms.length}</div>
      <div data-testid="tables-count">{context.tables.length}</div>
      <div data-testid="loading">{context.isFetching.toString()}</div>
      <div data-testid="layout-mode">{context.layoutMode}</div>
      <div data-testid="selected-room-id">{context.selectedRoomId || 'null'}</div>
      <div data-testid="error">{context.error || 'null'}</div>
    </div>
  );
};

// Renders the provider with the state probe plus a button that invokes an
// arbitrary context action when clicked.
const ActionButton = ({ testId, action }: { testId: string; action: (context: TableContextValue) => void }) => {
  const context = useTableContext();
  return (
    <button data-testid={testId} onClick={() => action(context)}>
      Run action
    </button>
  );
};

const renderWithContext = () => {
  return render(
    <TableProvider>
      <StateProbe />
    </TableProvider>
  );
};

const renderWithAction = (testId: string, action: (context: TableContextValue) => void) => {
  return render(
    <TableProvider>
      <StateProbe />
      <ActionButton testId={testId} action={action} />
    </TableProvider>
  );
};

// Queues the room + table responses consumed by the provider's initial load
// (both requests fire together shortly after mount).
const mockSuccessfulInitialLoad = () => {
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
};

const waitForInitialLoad = (getByTestId: (id: string) => HTMLElement) =>
  waitFor(() => {
    expect(getByTestId('rooms-count')).toHaveTextContent('2');
    expect(getByTestId('tables-count')).toHaveTextContent('2');
    expect(getByTestId('loading')).toHaveTextContent('false');
  });

describe('TableContext', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    updatePersistedState({ authToken: validAuthToken });
    // Pin the language so translated strings (e.g. the context error below)
    // are deterministic.
    localStorage.setItem('i18nextLng', 'en');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('should initialize with default values', () => {
    const { getByTestId } = renderWithContext();

    expect(getByTestId('rooms-count')).toHaveTextContent('0');
    expect(getByTestId('tables-count')).toHaveTextContent('0');
    expect(getByTestId('loading')).toHaveTextContent('false');
    expect(getByTestId('layout-mode')).toHaveTextContent('view');
    expect(getByTestId('selected-room-id')).toHaveTextContent('null');
    expect(getByTestId('error')).toHaveTextContent('null');
  });

  it('should fetch rooms and tables on mount', async () => {
    mockSuccessfulInitialLoad();

    const { getByTestId } = renderWithContext();

    // Wait for data to load
    await waitForInitialLoad(getByTestId);

    // Check that fetch was called for both endpoints. GETs go through
    // makeApiRequest, so an init object with credentials/headers is always
    // passed alongside the URL.
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/rooms'),
      expect.objectContaining({
        credentials: 'include',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' })
      })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/tables'),
      expect.objectContaining({
        credentials: 'include',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' })
      })
    );
  });

  it('should handle error when fetching rooms fails', async () => {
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

    const { getByTestId } = renderWithContext();

    await waitFor(() => {
      expect(getByTestId('error')).toHaveTextContent('Failed to fetch rooms');
    });
  });

  it('should handle error when fetching tables fails', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockRooms
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Failed to fetch tables' })
      });

    const { getByTestId } = renderWithContext();

    await waitFor(() => {
      expect(getByTestId('error')).toHaveTextContent('Failed to fetch tables');
    });
  });

  it('should add a new room', async () => {
    mockSuccessfulInitialLoad();

    const newRoom: Room = {
      id: 'room3',
      name: 'New Room',
      description: 'New room description',
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-01T00:00:00Z',
      tables: []
    };

    const { getByTestId } = renderWithAction('add-room-btn', (context) => {
      context.addRoom({ name: 'New Room', description: 'New room description' });
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => newRoom
    });

    act(() => {
      getByTestId('add-room-btn').click();
    });

    await waitFor(() => {
      expect(getByTestId('rooms-count')).toHaveTextContent('3');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/rooms'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: 'New Room', description: 'New room description' })
      })
    );
  });

  it('should update a room', async () => {
    mockSuccessfulInitialLoad();

    const updatedRoom: Room = {
      id: 'room1',
      name: 'Updated Room',
      description: 'Updated description',
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-02T00:00:00Z',
      tables: []
    };

    const { getByTestId } = renderWithAction('update-room-btn', (context) => {
      context.updateRoom('room1', { name: 'Updated Room', description: 'Updated description' });
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => updatedRoom
    });

    act(() => {
      getByTestId('update-room-btn').click();
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/rooms/room1'),
        expect.objectContaining({
          method: 'PUT',
          credentials: 'include',
          headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
          // updateRoom merges the id into the payload sent to saveRoom
          body: JSON.stringify({ name: 'Updated Room', description: 'Updated description', id: 'room1' })
        })
      );
    });

    // The room is replaced in place, not appended
    await waitFor(() => {
      expect(getByTestId('rooms-count')).toHaveTextContent('2');
    });
  });

  it('should delete a room', async () => {
    mockSuccessfulInitialLoad();

    const { getByTestId } = renderWithAction('delete-room-btn', (context) => {
      context.deleteRoom('room1');
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 204
    });

    act(() => {
      getByTestId('delete-room-btn').click();
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/rooms/room1'),
        expect.objectContaining({
          method: 'DELETE',
          credentials: 'include'
        })
      );
    });

    // The room is removed, and so are the tables that belonged to it
    await waitFor(() => {
      expect(getByTestId('rooms-count')).toHaveTextContent('1');
      expect(getByTestId('tables-count')).toHaveTextContent('0');
    });
  });

  it('should add a new table', async () => {
    mockSuccessfulInitialLoad();

    const newTable: Table = {
      id: 'table3',
      name: 'Table 3',
      x: 300,
      y: 200,
      width: 80,
      height: 80,
      status: 'available',
      roomId: 'room1',
      version: 1,
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-01T00:00:00Z',
      room: mockRooms[0],
      checks: []
    };

    const { getByTestId } = renderWithAction('add-table-btn', (context) => {
      context.addTable({
        name: 'Table 3',
        roomId: 'room1',
        x: 300,
        y: 200,
        width: 80,
        height: 80,
        status: 'available'
      });
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => newTable
    });

    act(() => {
      getByTestId('add-table-btn').click();
    });

    await waitFor(() => {
      expect(getByTestId('tables-count')).toHaveTextContent('3');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/tables'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: 'Table 3',
          roomId: 'room1',
          x: 300,
          y: 200,
          width: 80,
          height: 80,
          status: 'available'
        })
      })
    );
  });

  it('should update a table', async () => {
    mockSuccessfulInitialLoad();

    const updatedTable: Table = {
      id: 'table1',
      name: 'Updated Table',
      x: 150,
      y: 100,
      width: 90,
      height: 90,
      status: 'occupied',
      roomId: 'room1',
      version: 1,
      createdAt: '2023-01-01T00:00:00Z',
      updatedAt: '2023-01-02T00:00:00Z',
      room: mockRooms[0],
      checks: []
    };

    const { getByTestId } = renderWithAction('update-table-btn', (context) => {
      context.updateTable('table1', {
        name: 'Updated Table',
        x: 150,
        y: 100,
        width: 90,
        height: 90,
        status: 'occupied'
      });
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => updatedTable
    });

    act(() => {
      getByTestId('update-table-btn').click();
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/tables/table1'),
        expect.objectContaining({
          method: 'PUT',
          credentials: 'include',
          headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
          // updateTable merges the id into the payload sent to saveTable
          body: JSON.stringify({
            name: 'Updated Table',
            x: 150,
            y: 100,
            width: 90,
            height: 90,
            status: 'occupied',
            id: 'table1'
          })
        })
      );
    });

    // The table is replaced in place, not appended
    await waitFor(() => {
      expect(getByTestId('tables-count')).toHaveTextContent('2');
    });
  });

  it('should delete a table', async () => {
    mockSuccessfulInitialLoad();

    const { getByTestId } = renderWithAction('delete-table-btn', (context) => {
      context.deleteTable('table1');
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 204
    });

    act(() => {
      getByTestId('delete-table-btn').click();
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/tables/table1'),
        expect.objectContaining({
          method: 'DELETE',
          credentials: 'include'
        })
      );
    });

    await waitFor(() => {
      expect(getByTestId('tables-count')).toHaveTextContent('1');
    });
  });

  it('should update table position', async () => {
    mockSuccessfulInitialLoad();

    const { getByTestId } = renderWithAction('update-position-btn', (context) => {
      context.updateTablePosition('table1', 250, 180);
    });

    await waitForInitialLoad(getByTestId);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockTables[0]
    });

    act(() => {
      getByTestId('update-position-btn').click();
    });

    // Position updates are persisted to the backend (optimistic local update
    // first, then a versioned PUT to the position endpoint). The version is
    // captured from local state, so only assert its presence/type here rather
    // than an exact value (React may not have flushed the state update that
    // records it before the request is dispatched).
    await waitFor(() => {
      const positionCall = fetchMock.mock.calls.find(
        ([url]) => typeof url === 'string' && url.includes('/api/tables/table1/position')
      );
      expect(positionCall).toBeDefined();
      const [, init] = positionCall as [string, { method?: string; body?: string; credentials?: string }];
      expect(init.method).toBe('PUT');
      expect(init.credentials).toBe('include');
      const payload = JSON.parse(init.body as string);
      expect(payload).toMatchObject({ x: 250, y: 180 });
      expect(typeof payload.version).toBe('number');
    });
  });

  it('should set layout mode', async () => {
    const { getByTestId } = renderWithAction('set-layout-mode-btn', (context) => {
      context.setLayoutMode('edit');
    });

    act(() => {
      getByTestId('set-layout-mode-btn').click();
    });

    expect(getByTestId('layout-mode')).toHaveTextContent('edit');
  });

  it('should set selected room ID', async () => {
    const { getByTestId } = renderWithAction('set-selected-room-btn', (context) => {
      context.setSelectedRoomId('room2');
    });

    act(() => {
      getByTestId('set-selected-room-btn').click();
    });

    expect(getByTestId('selected-room-id')).toHaveTextContent('room2');
  });

  it('should throw error when useTableContext is used outside TableProvider', () => {
    const TestComponentOutsideProvider = () => {
      useTableContext(); // This should throw an error
      return <div>Test</div>;
    };

    // The message comes from i18n; match both the English translation and the
    // raw key (in case resources have not resolved yet).
    expect(() => {
      render(<TestComponentOutsideProvider />);
    }).toThrow(/useTableContext must be used within a TableProvider|tableContext\.contextError/);
  });
});
