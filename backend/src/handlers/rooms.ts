import { getTenantContext } from '../services/tenantContext';
import { Router, Request, Response, NextFunction } from 'express';
import { db } from '../db';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { validateRoomName } from '../utils/validation';
import { sanitizeName, sanitizeDescription, SanitizationError } from '../utils/sanitization';
import { logInfo, logError, redactSensitiveData } from '../utils/logger';
import multer from 'multer';
import { roomBackgroundUpload, processBackground, deleteBackground } from '../services/roomBackgroundService';

const router = Router();

// Middleware to log all room requests
router.use((req, res, next) => {
  logInfo(`[Rooms API] ${req.method} ${req.path}`, {
    correlationId: (req as any).correlationId,
    body: redactSensitiveData(req.body),
    params: req.params,
  });
  next();
});

// GET /api/rooms - Retrieve all rooms
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const rooms = await db.room.findMany({
      include: {
        tables: true, // Include associated tables
      },
      orderBy: {
        id: 'asc',
      },
    });

    res.json(rooms);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching rooms', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.fetchFailed') });
  }
});

// GET /api/rooms/:id - Retrieve specific room
router.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const room = await db.room.findUnique({
      where: { id },
      include: {
        tables: true, // Include associated tables
      },
    });

    if (!room) {
      return res.status(404).json({ error: t('errors:rooms.notFound') });
    }

    res.json(room);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching room', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.fetchOneFailed') });
  }
});

// POST /api/rooms - Create new room
router.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, description } = req.body;

    // Validate required fields
    if (!name) {
      return res.status(400).json({ error: t('errors:rooms.nameRequired') });
    }

    // Sanitize name and description
    let sanitizedName: string;
    let sanitizedDescription: string | undefined;
    try {
      sanitizedName = sanitizeName(name);
      if (description !== undefined) {
        sanitizedDescription = sanitizeDescription(description);
      }
    } catch (error) {
      if (error instanceof SanitizationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }

    // Validate room name
    const nameValidationError = validateRoomName(sanitizedName);
    if (nameValidationError) {
      return res.status(400).json({ error: nameValidationError });
    }

    // Check for duplicate room names
    const existingRoomWithSameName = await db.room.findFirst({
      where: {
        name: {
          equals: sanitizedName, mode: 'insensitive' // Case insensitive comparison
        }
      }
    });

    if (existingRoomWithSameName) {
      return res.status(400).json({ error: t('errors:rooms.duplicateName') });
    }

    // Validate description length
    if (description && description.length > 500) {
      return res.status(400).json({ error: t('errors:rooms.descriptionTooLong') });
    }

    const newRoom = await db.room.create({
      data: {
        tenantId: getTenantContext(),
        name: sanitizedName,
        description: sanitizedDescription,
      },
      include: {
        tables: true, // Include associated tables in response
      },
    });

    res.status(201).json(newRoom);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error creating room', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.createFailed') });
  }
});

// PUT /api/rooms/:id - Update room
router.put('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, description } = req.body;

    // Find the room to update
    const room = await db.room.findUnique({
      where: { id },
    });

    if (!room) {
      return res.status(404).json({ error: t('errors:rooms.notFound') });
    }

    // Sanitize name and description if provided
    let sanitizedName: string | undefined;
    let sanitizedDescription: string | undefined;
    if (name !== undefined || description !== undefined) {
      try {
        if (name !== undefined) {
          sanitizedName = sanitizeName(name);
        }
        if (description !== undefined) {
          sanitizedDescription = sanitizeDescription(description);
        }
      } catch (error) {
        if (error instanceof SanitizationError) {
          res.status(400).json({ error: error.message });
          return;
        }
        throw error;
      }
    }

    // If name is provided, validate it
    if (sanitizedName !== undefined) {
      const nameValidationError = validateRoomName(sanitizedName);
      if (nameValidationError) {
        return res.status(400).json({ error: nameValidationError });
      }

      // Check for duplicate room names (excluding the current room)
      const existingRoomWithSameName = await db.room.findFirst({
        where: {
          name: {
            equals: sanitizedName, mode: 'insensitive' // Case insensitive comparison
          },
          id: {
            not: id // Exclude current room from duplicate check
          }
        }
      });

      if (existingRoomWithSameName) {
        return res.status(400).json({ error: t('errors:rooms.duplicateName') });
      }
    }

    // If description is provided and too long, return error
    if (description !== undefined && description.length > 500) {
      return res.status(400).json({ error: t('errors:rooms.descriptionTooLong') });
    }

    const updatedRoom = await db.room.update({
      where: { id },
      data: {
        ...(sanitizedName !== undefined && { name: sanitizedName }),
        ...(sanitizedDescription !== undefined && { description: sanitizedDescription }),
      },
      include: {
        tables: true, // Include associated tables in response
      },
    });

    res.json(updatedRoom);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating room', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.updateFailed') });
  }
});

// DELETE /api/rooms/:id - Delete room (with validation to prevent deletion of rooms with assigned tables)
router.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const room = await db.room.findUnique({
      where: { id },
    });

    if (!room) {
      return res.status(404).json({ error: t('errors:rooms.notFound') });
    }

    // Check if room has any tables assigned to it
    const tables = await db.table.count({
      where: {
        roomId: id,
      },
    });

    if (tables > 0) {
      return res.status(400).json({
        error: t('errors:rooms.cannotDeleteWithTables', { count: tables }),
        tableCount: tables
      });
    }

    await db.room.delete({
      where: { id },
    });

    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting room', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.deleteFailed') });
  }
});

// Multer accepts the file in memory; the service enforces PNG/JPEG ≤5MB so the
// client always gets a rooms.* error key (multer's own LIMIT_FILE_SIZE maps here too).
router.post('/:id/background', authenticateToken, requireAdmin, (req: Request, res: Response, next: NextFunction) => {
  roomBackgroundUpload.single('image')(req, res, (err) => {
    const t = req.t?.bind(req) || ((key: string) => key);
    if (!err) {
      next();
      return;
    }
    res.status(400).json({
      error: err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
        ? t('errors:rooms.backgroundTooLarge')
        : t('errors:rooms.invalidBackgroundType'),
    });
  });
}, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const room = await db.room.findUnique({ where: { id } });
    if (!room) {
      return res.status(404).json({ error: t('errors:rooms.notFound') });
    }

    if (!req.file) {
      return res.status(400).json({ error: t('errors:rooms.backgroundFileRequired') });
    }

    const file = req.file as Express.Multer.File;
    const result = await processBackground(
      { mimetype: file.mimetype, buffer: file.buffer, size: file.size },
      getTenantContext()
    );

    if (!result.success || !result.path) {
      if (result.error === 'STORAGE_ERROR') {
        return res.status(500).json({ error: t('errors:rooms.backgroundUploadFailed') });
      }
      return res.status(400).json({
        error: t(result.error === 'FILE_TOO_LARGE'
          ? 'errors:rooms.backgroundTooLarge'
          : 'errors:rooms.invalidBackgroundType'),
      });
    }

    const updatedRoom = await db.room.update({
      where: { id },
      data: { backgroundImage: result.path },
      include: {
        tables: true, // Same shape as GET /api/rooms
      },
    });

    res.json(updatedRoom);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error uploading room background', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.backgroundUploadFailed') });
  }
});

// DELETE /api/rooms/:id/background — best-effort file unlink, DB row is the truth
router.delete('/:id/background', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const room = await db.room.findUnique({ where: { id } });
    if (!room) {
      return res.status(404).json({ error: t('errors:rooms.notFound') });
    }

    if (room.backgroundImage) {
      await deleteBackground(room.backgroundImage, getTenantContext());
    }

    const updatedRoom = await db.room.update({
      where: { id },
      data: { backgroundImage: null },
      include: {
        tables: true, // Same shape as GET /api/rooms
      },
    });

    res.json(updatedRoom);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting room background', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:rooms.deleteFailed') });
  }
});

export default router;
