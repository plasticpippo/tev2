import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { db } from '../db';
import type { Till } from '../types';
import { validateTill, validateTillName } from '../utils/validation';
import { logError } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';

export const tillsRouter = express.Router();

// GET /api/tills - Get all tills
tillsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const tills = await db.till.findMany();
    res.json(tills);
  } catch (error) {
    logError(error instanceof Error ? error : t('tills.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('tills.fetchFailed') });
  }
});

// GET /api/tills/:id - Get a specific till
tillsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const till = await db.till.findUnique({
      where: { id: Number(id) }
    });
    
    if (!till) {
      return res.status(404).json({ error: t('tills.notFound') });
    }
    
    res.json(till);
  } catch (error) {
    logError(error instanceof Error ? error : t('tills.log.fetchOneError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('tills.fetchOneFailed') });
  }
});

// POST /api/tills - Create a new till
tillsRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name } = req.body as Omit<Till, 'id'>;
    
    // Validate till data
    const validation = validateTill({ name });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('tills.validationFailed'), details: validation.errors });
    }

    // Duplicate-name guard: tills are selected by name in the POS UI, so two
    // rows with the same name in one tenant make the wrong till selectable.
    // db is tenant-scoped, so findMany only sees this tenant's rows; MySQL has
    // no Prisma case-insensitive filter, so compare in JS (tenant till count is small).
    const existing = await db.till.findMany({ select: { id: true, name: true } });
    const duplicate = existing.some(
      (till) => till.name.trim().toLowerCase() === name.trim().toLowerCase()
    );
    if (duplicate) {
      return res.status(400).json({ error: t('tills.duplicateName') });
    }

    const till = await db.till.create({
      data: {
        tenantId: getTenantContext(),
        name
      }
    });
    
    res.status(201).json(till);
  } catch (error) {
    logError(error instanceof Error ? error : t('tills.log.createError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('tills.createFailed') });
  }
});

// PUT /api/tills/:id - Update a till
tillsRouter.put('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name } = req.body as Omit<Till, 'id'>;
    
    // Validate till data if name is provided
    if (name !== undefined) {
      const nameError = validateTillName(name);
      if (nameError) {
        return res.status(400).json({ error: t('tills.validationFailed'), details: [nameError] });
      }

      // Same duplicate-name guard as create, excluding the till's own id so a
      // no-op rename to its current name still succeeds.
      const existing = await db.till.findMany({ select: { id: true, name: true } });
      const duplicate = existing.some(
        (till) =>
          till.id !== Number(id) &&
          till.name.trim().toLowerCase() === name.trim().toLowerCase()
      );
      if (duplicate) {
        return res.status(400).json({ error: t('tills.duplicateName') });
      }
    }
    
    const till = await db.till.update({
      where: { id: Number(id) },
      data: {
        name
      }
    });
    
    res.json(till);
  } catch (error) {
    logError(error instanceof Error ? error : t('tills.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('tills.updateFailed') });
  }
});

// DELETE /api/tills/:id - Delete a till
tillsRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const tillId = Number(id);

    const till = await db.till.findUnique({ where: { id: tillId } });
    if (!till) {
      return res.status(404).json({ error: t('tills.notFound') });
    }

    // Guard: refuse to delete a till that still has transactions pointing at
    // it — transactions store tillId without a FK relation, so deleting would
    // orphan them (and break receipts/reports referencing the till).
    const [txCount, checkCount, tabCount, layoutCount] = await Promise.all([
      db.transaction.count({ where: { tillId } }),
      db.tableCheck.count({ where: { tillId } }),
      db.tab.count({ where: { tillId } }),
      db.variantLayout.count({ where: { tillId } }),
    ]);
    if (txCount > 0 || checkCount > 0 || tabCount > 0 || layoutCount > 0) {
      return res.status(409).json({
        error: t('tills.inUse'),
        details: {
          transactions: txCount,
          openChecks: checkCount,
          tabs: tabCount,
          variantLayouts: layoutCount,
        },
      });
    }

    // Remove this till from all category visibleTillIds arrays
    const allCategories = await db.category.findMany({
      select: {
        id: true,
        visibleTillIds: true
      }
    });

    // Update each category to remove the till ID from visibleTillIds
    if (Array.isArray(allCategories)) {
      for (const category of allCategories) {
        if (category.visibleTillIds) {
          let visibleTillIdsArray: number[];
          
          if (Array.isArray(category.visibleTillIds)) {
            visibleTillIdsArray = category.visibleTillIds as number[];
          } else {
            // If it's a JSON string, parse it
            try {
              visibleTillIdsArray = JSON.parse(category.visibleTillIds as unknown as string);
            } catch (_e) {
              // If parsing fails, treat as empty array
              visibleTillIdsArray = [];
            }
          }
          
          const updatedVisibleTillIds = visibleTillIdsArray.filter((tillId: number) => tillId !== Number(id));
          
          await db.category.update({
            where: { id: category.id },
            data: {
              visibleTillIds: JSON.stringify(updatedVisibleTillIds)
            }
          });
        }
      }
    }
    
    await db.till.delete({
      where: { id: tillId }
    });
    
    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : t('tills.log.deleteError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('tills.deleteFailed') });
  }
});

export default tillsRouter;
