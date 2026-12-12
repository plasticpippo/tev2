import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getRooms,
  saveRoom,
  deleteRoom,
  getTables,
  saveTable,
  deleteTable,
  updateTablePosition
} from '../../services/apiService';
import { Room, Table } from '../../../shared/types';

const fetchMock = vi.fn();

const mockRoom: Room = {
  id: 'room1',
  name: 'Main Dining',
  description: 'Main dining area',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2023-01-01T00:00:00Z',
  tables: []
};

const mockTable: Table = {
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
  room: mockRoom,
  checks: []
};

// GET requests go through makeApiRequest: fetch is always called with an
// init object carrying credentials and merged auth/JSON headers (plus an
// AbortSignal for the request timeout).
const expectGetCall = (endpoint: string) =>
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining(endpoint),
    expect.objectContaining({
      credentials: 'include',
      headers: expect.objectContaining({ 'Content-Type': 'application/json' })
    })
  );

// Mutations are sent directly by tableService with method/headers/body.
const expectMutationCall = (endpoint: string, init: Record<string, unknown>) =>
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining(endpoint),
    expect.objectContaining({
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      ...init
    })
  );

describe('API Service Functions', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('Room API Functions', () => {
    it('should fetch all rooms', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [mockRoom]
      });

      const rooms = await getRooms();

      expect(rooms).toEqual([mockRoom]);
      expectGetCall('/api/rooms');
    });

    it('should propagate the server error when fetching rooms fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Failed to fetch rooms' })
      });

      await expect(getRooms()).rejects.toThrow('Failed to fetch rooms');
      expectGetCall('/api/rooms');
    });

    it('should create a new room', async () => {
      const newRoomData = { name: 'New Room', description: 'New room description' };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockRoom
      });

      const room = await saveRoom(newRoomData);

      expect(room).toEqual(mockRoom);
      expectMutationCall('/api/rooms', {
        method: 'POST',
        body: JSON.stringify(newRoomData)
      });
    });

    it('should handle error when creating a room fails', async () => {
      const newRoomData = { name: 'New Room', description: 'New room description' };

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Name is required' })
      });

      await expect(saveRoom(newRoomData)).rejects.toThrow('Name is required');
    });

    it('should update a room', async () => {
      const updatedRoomData = { name: 'Updated Room', description: 'Updated description' };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockRoom
      });

      const room = await saveRoom({ ...updatedRoomData, id: 'room1' });

      expect(room).toEqual(mockRoom);
      expectMutationCall('/api/rooms/room1', {
        method: 'PUT',
        body: JSON.stringify({ ...updatedRoomData, id: 'room1' })
      });
    });

    it('should handle error when updating a room fails', async () => {
      const updatedRoomData = { name: 'Updated Room', description: 'Updated description' };

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Room not found' })
      });

      await expect(saveRoom({ ...updatedRoomData, id: 'nonexistent' })).rejects.toThrow('Room not found');
    });

    it('should delete a room', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 204
      });

      const result = await deleteRoom('room1');

      expect(result).toEqual({ success: true });
      expectMutationCall('/api/rooms/room1', {
        method: 'DELETE'
      });
    });

    it('should handle error when deleting a room fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Cannot delete room with assigned tables' })
      });

      const result = await deleteRoom('room1');
      expect(result).toEqual({ success: false, message: 'Cannot delete room with assigned tables' });
    });
  });

  describe('Table API Functions', () => {
    it('should fetch all tables', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [mockTable]
      });

      const tables = await getTables();

      expect(tables).toEqual([mockTable]);
      expectGetCall('/api/tables');
    });

    it('should propagate the server error when fetching tables fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Failed to fetch tables' })
      });

      await expect(getTables()).rejects.toThrow('Failed to fetch tables');
      expectGetCall('/api/tables');
    });

    it('should create a new table', async () => {
      const newTableData = {
        name: 'New Table',
        roomId: 'room1',
        x: 100,
        y: 50,
        width: 80,
        height: 80,
        status: 'available' as const
      };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockTable
      });

      const table = await saveTable(newTableData);

      expect(table).toEqual(mockTable);
      expectMutationCall('/api/tables', {
        method: 'POST',
        body: JSON.stringify(newTableData)
      });
    });

    it('should handle error when creating a table fails', async () => {
      const newTableData = {
        name: 'New Table',
        roomId: 'room1',
        x: 100,
        y: 50,
        width: 80,
        height: 80,
        status: 'available' as const
      };

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Name and roomId are required' })
      });

      await expect(saveTable(newTableData)).rejects.toThrow('Name and roomId are required');
    });

    it('should update a table', async () => {
      const updatedTableData = {
        name: 'Updated Table',
        roomId: 'room1',
        x: 150,
        y: 100,
        width: 90,
        height: 90,
        status: 'occupied' as const
      };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockTable
      });

      const table = await saveTable({ ...updatedTableData, id: 'table1' });

      expect(table).toEqual(mockTable);
      expectMutationCall('/api/tables/table1', {
        method: 'PUT',
        body: JSON.stringify({ ...updatedTableData, id: 'table1' })
      });
    });

    it('should handle error when updating a table fails', async () => {
      const updatedTableData = {
        name: 'Updated Table',
        roomId: 'room1',
        x: 150,
        y: 100,
        width: 90,
        height: 90,
        status: 'occupied' as const
      };

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Table not found' })
      });

      await expect(saveTable({ ...updatedTableData, id: 'nonexistent' })).rejects.toThrow('Table not found');
    });

    it('should delete a table', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 204
      });

      const result = await deleteTable('table1');

      expect(result).toEqual({ success: true });
      expectMutationCall('/api/tables/table1', {
        method: 'DELETE'
      });
    });

    it('should handle error when deleting a table fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Cannot delete table with open tabs' })
      });

      const result = await deleteTable('table1');
      expect(result).toEqual({ success: false, message: 'Cannot delete table with open tabs' });
    });

    it('should update table position', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockTable
      });

      const table = await updateTablePosition('table1', 20, 150, 3);

      expect(table).toEqual(mockTable);
      expectMutationCall('/api/tables/table1/position', {
        method: 'PUT',
        body: JSON.stringify({ x: 20, y: 150, version: 3 })
      });
    });

    it('should handle error when updating table position fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'x and y are required' })
      });

      await expect(updateTablePosition('table1', 200, 150, 1)).rejects.toThrow('x and y are required');
    });
  });
});
