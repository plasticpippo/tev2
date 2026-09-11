import { getTenantContext } from '../services/tenantContext';
import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { db } from '../db';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { validateTableData, validateTableStatusUpdate, TABLE_STATUS } from '../utils/tableValidation';
import { CHECK_STATUS } from '../utils/tableStatus';
import { sanitizeName, SanitizationError } from '../utils/sanitization';
import { logInfo, logError } from '../utils/logger';


const router = Router();

// Middleware to log all table requests with minimal information
router.use((req, res, next) => {
  logInfo(`[Tables API] ${req.method} ${req.path}`, {
    correlationId: (req as any).correlationId,
  });
  next();
});

// GET /api/tables - Retrieve all tables with room information
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const tables = await db.table.findMany({
      include: {
        room: true,
      },
      orderBy: {
        id: 'asc',
      },
    });

    res.json(tables);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching tables', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.fetchFailed') });
  }
});

// GET /api/tables/:id - Retrieve specific table
router.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const table = await db.table.findUnique({
      where: { id },
      include: {
        room: true,
      },
    });

    if (!table) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    res.json(table);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching table', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.fetchOneFailed') });
  }
});

// POST /api/tables - Create new table
router.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, roomId: rawRoomId, x, y, width, height, status, capacity } = req.body;
    // Room.id is a uuid String; coerce so numeric input 404s/400s instead of throwing in Prisma
    const roomId = String(rawRoomId);

    // Validate required fields
    if (!name || !roomId) {
      return res.status(400).json({ error: t('errors:tables.nameAndRoomRequired') });
    }

    // Sanitize name
    let sanitizedName: string;
    try {
      sanitizedName = sanitizeName(name);
    } catch (error) {
      if (error instanceof SanitizationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }

    // Verify room exists
    const room = await db.room.findUnique({
      where: { id: roomId },
    });

    if (!room) {
      return res.status(404).json({ error: t('errors:tables.roomNotFound') });
    }

    // ponytail note: race window remains — a room deleted between this check
    // and db.table.create still surfaces as 500; catch it below via P2003.
    // Validate table data
    const validation = validateTableData({ name, roomId, x, y, width, height, status, capacity });
    if (!validation.isValid) {
      return res.status(400).json({
        error: t('errors:tables.validationFailed'),
        details: validation.errors
      });
    }

    const newTable = await db.table.create({
      data: {
        tenantId: getTenantContext() ?? 1,
        name: sanitizedName,
        roomId,
        x: x !== undefined ? parseFloat(x.toString()) : 50,
        y: y !== undefined ? parseFloat(y.toString()) : 50,
        width: width !== undefined ? parseFloat(width.toString()) : 100,
        height: height !== undefined ? parseFloat(height.toString()) : 100,
        status: status || 'available',
        capacity: capacity !== undefined ? parseInt(capacity.toString(), 10) : undefined,
      },
      include: {
        room: true,
      },
    });

    res.status(201).json(newTable);
  } catch (error) {
    // Unique constraint (name+room) violated — a concurrent create won the race.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ error: t('errors:tables.duplicateName') });
    }
    // FK violation — the room was deleted after the existence check (race).
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return res.status(404).json({ error: t('errors:tables.roomNotFound') });
    }
    logError(error instanceof Error ? error : 'Error creating table', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.createFailed') });
  }
});

// PUT /api/tables/:id - Update table
router.put('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, roomId, x, y, width, height, status, capacity, version } = req.body;

    // Validate version for optimistic locking
    if (version === undefined || typeof version !== 'number' || version < 0) {
      return res.status(400).json({ error: t('errors:validation.invalidFormat') });
    }

    const table = await db.table.findUnique({
      where: { id },
    });

    if (!table) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    // Sanitize name if provided
    let sanitizedName: string | undefined;
    if (name !== undefined) {
      try {
        sanitizedName = sanitizeName(name);
      } catch (error) {
        if (error instanceof SanitizationError) {
          res.status(400).json({ error: error.message });
          return;
        }
        throw error;
      }
    }

    // Check if room exists if roomId is being updated
    if (roomId !== undefined) {
      const room = await db.room.findUnique({
        where: { id: roomId },
      });

      if (!room) {
        return res.status(404).json({ error: t('errors:tables.roomNotFound') });
      }
    }

    // Validate table data if any field is provided
    const validation = validateTableData({ name, roomId, x, y, width, height, status, capacity });
    if (!validation.isValid) {
      return res.status(400).json({
        error: t('errors:tables.validationFailed'),
        details: validation.errors
      });
    }

    // Validate status transition if status is being updated
    if (status !== undefined) {
      const statusValidation = validateTableStatusUpdate(table.status, status);
      if (!statusValidation.isValid) {
        return res.status(400).json({ error: statusValidation.error });
      }
    }

    // Use updateMany with version check for optimistic locking
    const updateResult = await db.table.updateMany({
      where: {
        id,
        version: version
      },
      data: {
        ...(sanitizedName !== undefined && { name: sanitizedName }),
        ...(roomId !== undefined && { roomId }),
        ...(x !== undefined && { x: parseFloat(x.toString()) }),
        ...(y !== undefined && { y: parseFloat(y.toString()) }),
        ...(width !== undefined && { width: parseFloat(width.toString()) }),
        ...(height !== undefined && { height: parseFloat(height.toString()) }),
        ...(status !== undefined && { status }),
        ...(capacity !== undefined && { capacity: parseInt(capacity.toString(), 10) }),
        version: { increment: 1 }
      },
    });

    // Check if the update succeeded (version matched)
    if (updateResult.count === 0) {
      return res.status(409).json({ error: t('errors:tables.conflict') });
    }

    // Fetch the updated table
    const updatedTable = await db.table.findUnique({
      where: { id },
      include: {
        room: true,
      },
    });

    if (!updatedTable) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    res.json(updatedTable);
  } catch (error) {
    // Unique constraint (name+room) violated — a concurrent update won the race.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ error: t('errors:tables.duplicateName') });
    }
    logError(error instanceof Error ? error : 'Error updating table', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.updateFailed') });
  }
});

// DELETE /api/tables/:id - Delete table
router.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const table = await db.table.findUnique({
      where: { id },
    });

    if (!table) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    // Check if table has any open checks (occupancy lives on TableCheck now)
    const openChecks = await db.tableCheck.count({
      where: {
        tableId: id,
        status: { not: 'paid' },
      },
    });

    if (openChecks > 0) {
      return res.status(400).json({
        error: t('errors:tables.cannotDeleteWithChecks'),
        checkCount: openChecks
      });
    }

    await db.table.delete({
      where: { id },
    });

    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting table', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.deleteFailed') });
  }
});

// PUT /api/tables/:id/position - Update only table position (for drag/drop)
router.put('/:id/position', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { x, y, version } = req.body;

    // Validate version for optimistic locking
    if (version === undefined || typeof version !== 'number' || version < 0) {
      return res.status(400).json({ error: t('errors:validation.invalidFormat') });
    }

    if (x === undefined || y === undefined) {
      return res.status(400).json({ error: t('errors:tables.coordinatesRequired') });
    }

    // Use updateMany with version check for optimistic locking
    const updateResult = await db.table.updateMany({
      where: {
        id,
        version: version
      },
      data: {
        x: parseFloat(x.toString()),
        y: parseFloat(y.toString()),
        version: { increment: 1 }
      },
    });

    // Check if the update succeeded (version matched)
    if (updateResult.count === 0) {
      return res.status(409).json({ error: t('errors:tables.conflict') });
    }

    // Fetch the updated table
    const updatedTable = await db.table.findUnique({
      where: { id },
      include: {
        room: true,
      },
    });

    if (!updatedTable) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    res.json(updatedTable);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating table position', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.positionUpdateFailed') });
  }
});

// PUT /api/tables/:id/status - Update only table status
router.put('/:id/status', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ error: t('errors:tables.statusRequired') });
    }

    // Validate status value using consolidated constants
    const validStatuses = Object.values(TABLE_STATUS);
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ 
        error: t('errors:tables.invalidStatus'),
        validValues: validStatuses
      });
    }

    const table = await db.table.findUnique({
      where: { id },
    });

    if (!table) {
      return res.status(404).json({ error: t('errors:tables.notFound') });
    }

    // Manual status changes are only meaningful on tables without active
    // checks: occupancy is derived from checks and would immediately overwrite
    // a manual status on the next recompute.
    const occupyingChecks = await db.tableCheck.count({
      where: {
        tableId: id,
        status: { in: [CHECK_STATUS.OPEN, CHECK_STATUS.BILL_REQUESTED] },
      },
    });
    if (occupyingChecks > 0) {
      return res.status(409).json({
        error: t('errors:tables.hasActiveChecks'),
        code: 'TABLE_HAS_ACTIVE_CHECKS',
        checkCount: occupyingChecks,
      });
    }

    // Validate status transition
    const validation = validateTableStatusUpdate(table.status, status);
    if (!validation.isValid) {
      return res.status(400).json({ error: validation.error });
    }

    const updatedTable = await db.table.update({
      where: { id },
      data: { status },
      include: { room: true },
    });

    res.json(updatedTable);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating table status', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tables.statusUpdateFailed') });
  }
});

export default router;
