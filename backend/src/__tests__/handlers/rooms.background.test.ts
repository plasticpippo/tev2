import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { mockDeep, DeepMockProxy } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { unlink, writeFile, mkdir } from 'fs/promises';
import roomsRouter from '../../handlers/rooms';
import { db } from '../../db';

// Room background upload: PNG/JPEG ≤5MB only, relative /uploads path stored in
// Room.backgroundImage, DELETE unlinks best-effort and nulls the column.

jest.mock('../../db', () => ({
  db: mockDeep<PrismaClient>(),
}));

jest.mock('../../middleware/auth', () => ({
  authenticateToken: (req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../../middleware/authorization', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../utils/logger', () => ({
  logInfo: jest.fn(),
  logWarn: jest.fn(),
  logError: jest.fn(),
  redactSensitiveData: (body: unknown) => body,
}));

// Keep the real service (validation + relative-path shape) but keep fs off disk.
jest.mock('fs/promises', () => ({
  mkdir: jest.fn(),
  writeFile: jest.fn(),
  unlink: jest.fn(),
}));

const mockedDb = db as unknown as DeepMockProxy<PrismaClient>;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  (req as any).correlationId = 'test';
  next();
});
app.use('/api/rooms', roomsRouter);

const room = { id: 'room-1', name: 'Main Hall', description: null, backgroundImage: null, tables: [] };

const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('POST /api/rooms/:id/background', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (writeFile as jest.Mock).mockResolvedValue(undefined);
    (mkdir as jest.Mock).mockResolvedValue(undefined);
  });

  it('stores a PNG and returns the updated room with a relative /uploads path', async () => {
    mockedDb.room.findUnique.mockResolvedValue({ ...room } as any);
    mockedDb.room.update.mockResolvedValue({
      ...room,
      backgroundImage: '/uploads/logos/1/room-backgrounds/uuid.png',
    } as any);

    const res = await request(app)
      .post('/api/rooms/room-1/background')
      .attach('image', pngBuffer, { filename: 'bg.png', contentType: 'image/png' });

    expect(res.status).toBe(200);
    expect(res.body.backgroundImage).toBe('/uploads/logos/1/room-backgrounds/uuid.png');
    expect(mockedDb.room.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'room-1' },
        data: { backgroundImage: expect.stringMatching(/^\/uploads\/logos\/1\/room-backgrounds\/[0-9a-f-]+\.png$/) },
        include: { tables: true },
      })
    );
  });

  it('rejects SVG with errors:rooms.invalidBackgroundType', async () => {
    mockedDb.room.findUnique.mockResolvedValue({ ...room } as any);

    const res = await request(app)
      .post('/api/rooms/room-1/background')
      .attach('image', Buffer.from('<svg/>'), { filename: 'bg.svg', contentType: 'image/svg+xml' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:rooms.invalidBackgroundType');
    expect(mockedDb.room.update).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('rejects files over 5MB with errors:rooms.backgroundTooLarge', async () => {
    const res = await request(app)
      .post('/api/rooms/room-1/background')
      .attach('image', Buffer.alloc(6 * 1024 * 1024), { filename: 'big.png', contentType: 'image/png' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:rooms.backgroundTooLarge');
    expect(mockedDb.room.update).not.toHaveBeenCalled();
  });

  it('404s when the room does not exist', async () => {
    mockedDb.room.findUnique.mockResolvedValue(null);

    const res = await request(app)
      .post('/api/rooms/nope/background')
      .attach('image', pngBuffer, { filename: 'bg.png', contentType: 'image/png' });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('errors:rooms.notFound');
    expect(mockedDb.room.update).not.toHaveBeenCalled();
  });

  it('400s when no file is attached', async () => {
    mockedDb.room.findUnique.mockResolvedValue({ ...room } as any);

    const res = await request(app).post('/api/rooms/room-1/background');

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('errors:rooms.backgroundFileRequired');
  });
});

describe('DELETE /api/rooms/:id/background', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('unlinks the file best-effort and nulls the column', async () => {
    (unlink as jest.Mock).mockResolvedValue(undefined);
    mockedDb.room.findUnique.mockResolvedValue({
      ...room,
      backgroundImage: '/uploads/logos/1/room-backgrounds/old.png',
    } as any);
    mockedDb.room.update.mockResolvedValue({ ...room, backgroundImage: null } as any);

    const res = await request(app).delete('/api/rooms/room-1/background');

    expect(res.status).toBe(200);
    expect(res.body.backgroundImage).toBeNull();
    expect(unlink).toHaveBeenCalledWith(
      expect.stringContaining('room-backgrounds')
    );
    expect((unlink as jest.Mock).mock.calls[0][0]).toContain('old.png');
    expect(mockedDb.room.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { backgroundImage: null } })
    );
  });

  it('still succeeds (200, null column) when the file is already gone', async () => {
    (unlink as jest.Mock).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockedDb.room.findUnique.mockResolvedValue({
      ...room,
      backgroundImage: '/uploads/logos/1/room-backgrounds/gone.png',
    } as any);
    mockedDb.room.update.mockResolvedValue({ ...room, backgroundImage: null } as any);

    const res = await request(app).delete('/api/rooms/room-1/background');

    expect(res.status).toBe(200);
    expect(res.body.backgroundImage).toBeNull();
  });

  it('404s when the room does not exist', async () => {
    mockedDb.room.findUnique.mockResolvedValue(null);

    const res = await request(app).delete('/api/rooms/nope/background');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('errors:rooms.notFound');
    expect(mockedDb.room.update).not.toHaveBeenCalled();
  });
});
