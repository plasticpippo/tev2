import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { db } from '../db';
import type { StockAdjustment as StockAdjustmentType } from '../types';
import { logError } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { resolveUserIdByPublicId } from '../services/userLookup';

export const stockAdjustmentsRouter = express.Router();

// GET /api/stock-adjustments - Get all stock adjustments
stockAdjustmentsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const stockAdjustments = await db.stockAdjustment.findMany({
      orderBy: { createdAt: 'desc' }
    });
    res.json(stockAdjustments);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching stock adjustments', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.fetchFailed') });
  }
});

// GET /api/stock-adjustments/:id - Get a specific stock adjustment
stockAdjustmentsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    
    // Stock adjustment ID is integer-based, so convert to number
    const stockAdjustment = await db.stockAdjustment.findUnique({
      where: { id: Number(id) }
    });
    
    if (!stockAdjustment) {
      return res.status(404).json({ error: t('errors:stockAdjustments.notFound') });
    }
    
    res.json(stockAdjustment);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching stock adjustment', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.fetchOneFailed') });
  }
});

// POST /api/stock-adjustments - Create a new stock adjustment
stockAdjustmentsRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const { stockItemId, itemName, quantity, reason, userId, userName } = req.body as Omit<StockAdjustmentType, 'id' | 'createdAt'>;
  
  try {
    // Validate UUID format (standard format: 8-4-4-4-12 hex characters with optional dashes)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (typeof stockItemId === 'string' && !uuidRegex.test(stockItemId)) {
      return res.status(400).json({ error: t('errors:stockAdjustments.invalidStockItemIdFormat') });
    }
    
    // Validate that the stock item exists
    const stockItem = await db.stockItem.findUnique({
      where: { id: stockItemId }
    });
    
    if (!stockItem) {
      return res.status(400).json({ error: t('errors:stockAdjustments.invalidStockItemId', { stockItemId }) });
    }

    // userId arrives as the user's publicId; resolve to the Int id persisted
    // internally (400 on malformed/unknown — body-carried trust boundary).
    const resolvedUserId = await resolveUserIdByPublicId(userId);
    if (!resolvedUserId) {
      return res.status(400).json({ error: t('errors:stockAdjustments.invalidStockItemId', { stockItemId }) });
    }
    
    // Use atomic transaction to ensure both stock update and adjustment record are created together
    // This prevents data inconsistency if the server crashes between operations
    const stockAdjustment = await db.$transaction(async (tx: Prisma.TransactionClient) => {
      // Atomic guarded quantity update: the row is only decremented when it
      // currently holds at least |quantity|. A concurrent adjustment can no
      // longer slip between the read and the write (no negative stock / lost
      // updates). Positive adjustments (restock) update unconditionally.
      if (quantity < 0) {
        const updateResult = await tx.stockItem.updateMany({
          where: {
            id: stockItemId,
            quantity: { gte: Math.abs(quantity) }
          },
          data: {
            quantity: {
              increment: quantity // negative
            }
          }
        });
        if (updateResult.count === 0) {
          throw new Error('INSUFFICIENT_STOCK');
        }
      } else {
        await tx.stockItem.update({
          where: { id: stockItemId },
          data: {
            quantity: { increment: quantity }
          }
        });
      }
  
      // Create the stock adjustment record
      return tx.stockAdjustment.create({
        data: {
          tenantId: getTenantContext(),
          stockItemId,
          itemName,
          quantity,
          reason,
          userId: resolvedUserId,
          userName,
          createdAt: new Date()
        }
      });
    });
    
    res.status(201).json(stockAdjustment);
  } catch (error) {
    if (error instanceof Error && error.message === 'INSUFFICIENT_STOCK') {
      const currentItem = await db.stockItem.findUnique({
        where: { id: stockItemId },
        select: { quantity: true, name: true }
      });
      return res.status(400).json({ error: t('errors:transactions.insufficientStock', { itemName: currentItem?.name ?? '', available: currentItem?.quantity ?? 0, requested: String(Math.abs(quantity)) }) });
    }
    logError(error instanceof Error ? error : 'Error creating stock adjustment', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.createFailed') });
  }
});

// GET /api/stock-adjustments/orphaned-references - Get stock adjustment records that reference non-existent stock items
stockAdjustmentsRouter.get('/orphaned-references', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Find all stock adjustment records
    const allStockAdjustments = await db.stockAdjustment.findMany({
      select: {
        id: true,
        stockItemId: true,
        itemName: true,
        quantity: true,
        reason: true,
        userName: true
      }
    });
    
    // Extract the stock item IDs referenced in stock adjustments
    const referencedStockItemIds = allStockAdjustments.map((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => adjustment.stockItemId);
    
    // Find all stock items that exist in the database
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: referencedStockItemIds }
      },
      select: { id: true }
    });
    
    // Create a set of existing stock item IDs for quick lookup
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
    
    // Filter the stock adjustments to find those that reference non-existent stock items
    const orphanedAdjustments = allStockAdjustments.filter((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => !existingStockItemIds.has(adjustment.stockItemId));
    
    res.json(orphanedAdjustments);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching orphaned stock adjustment references', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.fetchOrphanedFailed') });
  }
});

// DELETE /api/stock-adjustments/cleanup-orphaned - Remove invalid stock adjustment references
stockAdjustmentsRouter.delete('/cleanup-orphaned', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Find all stock adjustment records
    const allStockAdjustments = await db.stockAdjustment.findMany({
      select: {
        id: true,
        stockItemId: true,
        itemName: true,
        quantity: true,
        reason: true,
        userName: true
      }
    });
    
    // Extract the stock item IDs referenced in stock adjustments
    const referencedStockItemIds = allStockAdjustments.map((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => adjustment.stockItemId);
    
    // Find all stock items that exist in the database
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: referencedStockItemIds }
      },
      select: { id: true }
    });
    
    // Create a set of existing stock item IDs for quick lookup
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
    
    // Filter the stock adjustments to find those that reference non-existent stock items
    const orphanedAdjustments = allStockAdjustments.filter((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => !existingStockItemIds.has(adjustment.stockItemId));
    
    if (orphanedAdjustments.length === 0) {
      return res.status(200).json({
        message: t('errors:stockAdjustments.noOrphanedReferences'),
        deletedCount: 0
      });
    }
    
    // Extract the IDs of orphaned adjustment records
    const orphanedIds = orphanedAdjustments.map((oc: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => oc.id);
    
    // Delete the orphaned adjustment records
    await db.stockAdjustment.deleteMany({
      where: {
        id: { in: orphanedIds }
      }
    });
    
    res.status(200).json({
      message: t('errors:stockAdjustments.orphanedReferencesRemoved', { count: orphanedIds.length }),
      deletedCount: orphanedIds.length,
      removedRecords: orphanedAdjustments
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error cleaning up orphaned stock adjustment references', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.cleanupOrphanedFailed') });
  }
});

// GET /api/stock-adjustments/validate-integrity - Validate data integrity for stock adjustments
stockAdjustmentsRouter.get('/validate-integrity', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Find all stock adjustment records
    const allStockAdjustments = await db.stockAdjustment.findMany({
      select: {
        id: true,
        stockItemId: true,
        itemName: true,
        quantity: true,
        reason: true,
        userName: true
      }
    });
    
    // Extract the stock item IDs referenced in stock adjustments
    const referencedStockItemIds = allStockAdjustments.map((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => adjustment.stockItemId);
    
    // Find all stock items that exist in the database
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: referencedStockItemIds }
      },
      select: { id: true }
    });
    
    // Create a set of existing stock item IDs for quick lookup
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
    
    // Filter the stock adjustments to find those that reference non-existent stock items
    const orphanedAdjustments = allStockAdjustments.filter((adjustment: { id: number; stockItemId: string; itemName: string; quantity: number; reason: string; userName: string }) => !existingStockItemIds.has(adjustment.stockItemId));
    
    const integrityReport = {
      orphanedAdjustments: orphanedAdjustments.length,
      details: {
        orphanedAdjustments: orphanedAdjustments
      }
    };
    
    const hasIssues = integrityReport.orphanedAdjustments > 0;
    
    res.status(200).json({
      message: hasIssues ? t('errors:stockAdjustments.dataIntegrityIssues') : t('errors:stockAdjustments.dataIntegrityPassed'),
      hasIssues,
      report: integrityReport
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error validating data integrity', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:stockAdjustments.validateIntegrityFailed') });
  }
});

export default stockAdjustmentsRouter;
