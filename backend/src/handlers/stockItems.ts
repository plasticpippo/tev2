import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { db } from '../db';
import type { StockItem } from '../types';
import { Prisma, StockItem as PrismaStockItem, StockConsumption, ProductVariant, Product } from '@prisma/client';
import { validateStockItem, validateStockItemName, validateStockItemQuantity, validateStockItemBaseUnit, validatePurchasingUnit } from '../utils/validation';
import { logError, logWarn } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin, requireRole } from '../middleware/authorization';
import { safeJsonParse } from '../utils/jsonParser';

export const stockItemsRouter = express.Router();

// GET /api/stock-items - Get all stock items
stockItemsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const stockItems = await db.stockItem.findMany();
    // Parse the purchasingUnits JSON string back to array
    const stockItemsWithParsedUnits = stockItems.map((item: PrismaStockItem) => ({
      ...item,
      purchasingUnits: safeJsonParse(item.purchasingUnits, [], { id: item.id, field: 'purchasingUnits' })
    }));
    res.json(stockItemsWithParsedUnits);
  } catch (error) {
    logError('Error fetching stock items:', { error });
    res.status(500).json({ error: t('errors:stockItems.fetchFailed') });
  }
});

// GET /api/stock-items/:id - Get a specific stock item
stockItemsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    
    // Validate UUID format (standard UUID format: 8-4-4-4-12 hex characters)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({ error: t('errors:stockItems.invalidIdFormat') });
    }
    
    const stockItem = await db.stockItem.findUnique({
      where: { id }
    });
    
    if (!stockItem) {
      return res.status(404).json({ error: t('errors:stockItems.notFound') });
    }
    
    // Parse the purchasingUnits JSON string back to array
    const stockItemWithParsedUnits = {
      ...stockItem,
      purchasingUnits: safeJsonParse(stockItem.purchasingUnits, [], { id: stockItem.id, field: 'purchasingUnits' })
    };
    
    res.json(stockItemWithParsedUnits);
  } catch (error) {
    logError('Error fetching stock item:', { error });
    res.status(500).json({ error: t('errors:stockItems.fetchOneFailed') });
  }
});

// POST /api/stock-items - Create a new stock item
stockItemsRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, quantity, type, baseUnit, purchasingUnits } = req.body as Omit<StockItem, 'id'>;
    
    // Validate stock item data
    const validation = validateStockItem({ name, quantity, baseUnit, purchasingUnits: purchasingUnits || [] });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:stockItems.validationFailed'), details: validation.errors });
    }
    
    const stockItem = await db.stockItem.create({
      data: {
        tenantId: getTenantContext(),
        name,
        quantity,
        type,
        baseUnit: baseUnit || 'unit',
        ...(purchasingUnits !== undefined && purchasingUnits !== null && { purchasingUnits: purchasingUnits as unknown as Prisma.InputJsonValue })
      }
    });
    
    res.status(201).json(stockItem);
  } catch (error) {
    logError('Error creating stock item:', { error });
    res.status(500).json({ error: t('errors:stockItems.createFailed') });
  }
});

// PUT /api/stock-items/update-levels - Update stock levels based on consumption
stockItemsRouter.put('/update-levels', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { consumptions, reason } = req.body as { consumptions: { stockItemId: string, quantity: number }[]; reason: string };

    if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
      return res.status(400).json({ error: t('errors:stockItems.adjustmentReasonRequired') });
    }
    
    if (!consumptions || !Array.isArray(consumptions)) {
      return res.status(400).json({ error: t('errors:stockItems.invalidConsumptionsData') });
    }

    // Filter out invalid consumptions and get all stock item IDs to check
    const validConsumptions = consumptions.filter(c => {
      // Validate UUID format for each stockItemId
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      return c.stockItemId && c.quantity > 0 && uuidRegex.test(c.stockItemId);
    });
    const stockItemIds = validConsumptions.map(c => c.stockItemId);
    
    if (stockItemIds.length === 0) {
      return res.status(200).json({ message: t('errors:stockItems.noValidItemsToUpdate') });
    }

    // Get all existing stock items in a single query
    const existingStockItems = await db.stockItem.findMany({
      where: { id: { in: stockItemIds } }
    });
    
    // Create a map of existing stock items for quick lookup and quantity validation
    const existingStockMap = new Map<string, number>();
    for (const item of existingStockItems) {
      existingStockMap.set(item.id, item.quantity);
    }
    
    // Identify invalid stock item IDs (orphaned references)
    const invalidStockItemIds = validConsumptions
      .filter(c => !existingStockMap.has(c.stockItemId))
      .map(c => c.stockItemId);
    
    // First, validate ALL consumptions for sufficiency BEFORE any updates
    // This ensures we either update all or update none
    const validationErrors: { stockItemId: string; name: string; required: number; available: number }[] = [];
    
    for (const { stockItemId, quantity } of validConsumptions) {
      const currentQuantity = existingStockMap.get(stockItemId);
      
      if (currentQuantity === undefined) {
        // Already identified as invalid, skip
        continue;
      }
      
      if (currentQuantity < quantity) {
      	const stockItem = existingStockItems.find((i: PrismaStockItem) => i.id === stockItemId);
        validationErrors.push({
          stockItemId,
          name: stockItem?.name || `ID ${stockItemId}`,
          required: quantity,
          available: currentQuantity
        });
      }
    }
    
    // If there are validation errors, return them without making any changes
    if (validationErrors.length > 0) {
      const firstError = validationErrors[0];
      return res.status(400).json({
        error: t('errors:stockItems.insufficientStockDetailed', { 
          name: firstError.name, 
          id: firstError.stockItemId, 
          required: firstError.required, 
          available: firstError.available 
        }),
        validationErrors
      });
    }
    
    // Use a transaction to ensure ALL stock updates succeed or ALL rollback
    await db.$transaction(async (tx: Prisma.TransactionClient) => {
      for (const { stockItemId, quantity } of validConsumptions) {
        // Atomic guarded decrement: the row only moves when it currently
        // holds >= quantity, so a concurrent writer can't slip in between
        // a read and a write (race → negative stock / lost updates).
        const updateResult = await tx.stockItem.updateMany({
          where: {
            id: stockItemId,
            quantity: { gte: quantity }
          },
          data: {
            quantity: { decrement: quantity }
          }
        });

        if (updateResult.count === 0) {
          // Either the item vanished or stock dropped below the request
          // since the pre-validation above — name the item either way.
          // Stable sentinel prefix so the catch works in any locale.
          const currentItem = await tx.stockItem.findUnique({ where: { id: stockItemId } });
          if (!currentItem) {
            throw new Error(`INSUFFICIENT_STOCK ${t('errors:stockItems.insufficientStockForItem', { stockItemId })}`);
          }
          throw new Error(`INSUFFICIENT_STOCK ${t('errors:stockItems.insufficientStockDetailed', {
            name: currentItem.name,
            id: stockItemId,
            required: quantity,
            available: currentItem.quantity
          })}`);
        }

        const currentItem = await tx.stockItem.findUnique({
          where: { id: stockItemId },
          select: { name: true }
        });

        await tx.stockAdjustment.create({
          data: {
            tenantId: getTenantContext(),
            stockItemId,
            itemName: currentItem!.name,
            quantity: -quantity,
            reason: `Bulk stock update: ${reason.trim()}`,
            userId: req.user!.id,
            userName: req.user!.username,
          }
        });
      }
    });
    
    // If there were invalid stock items, return a warning
    if (invalidStockItemIds.length > 0) {
      logWarn(`Invalid stock item references found: ${invalidStockItemIds.join(', ')}`);
      return res.status(200).json({
        message: t('api:success.stockLevelsUpdatedWithWarnings'),
        warnings: [`Found and skipped ${invalidStockItemIds.length} invalid stock item references: ${invalidStockItemIds.join(', ')}`],
        invalidStockItemIds
      });
    }
    
    res.status(200).json({ message: t('api:success.stockLevelsUpdated') });
  } catch (error) {
    // If the error is about insufficient stock (race: stock dropped between
    // pre-validation and the guarded decrement), surface it with the item name.
    if (error instanceof Error && error.message.startsWith('INSUFFICIENT_STOCK')) {
      logWarn(`Insufficient stock during transaction: ${(error as Error).message}`);
      return res.status(409).json({ error: (error as Error).message.replace('INSUFFICIENT_STOCK ', '') });
    }
    logError('Error updating stock levels:', { error });
    res.status(500).json({ error: t('errors:stockItems.updateLevelsFailed') });
  }
});

// PUT /api/stock-items/:id - Update a stock item
stockItemsRouter.put('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    
    // Validate UUID format (standard format: 8-4-4-4-12 hex characters with optional dashes)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({ error: t('errors:stockItems.invalidIdFormat') });
    }
    
    const { name, quantity, type, baseUnit, purchasingUnits } = req.body as Omit<StockItem, 'id'>;
    
    // Validate stock item data if any field is provided
    if (name !== undefined || quantity !== undefined || baseUnit !== undefined || purchasingUnits !== undefined) {
      // Only validate the fields that are being updated
      const errors: string[] = [];
      
      if (name !== undefined) {
        const nameError = validateStockItemName(name);
        if (nameError) errors.push(nameError);
      }
      
      if (quantity !== undefined) {
        const quantityError = validateStockItemQuantity(quantity);
        if (quantityError) errors.push(quantityError);
      }
      
      if (baseUnit !== undefined) {
        const baseUnitError = validateStockItemBaseUnit(baseUnit);
        if (baseUnitError) errors.push(baseUnitError);
      }
      
      if (purchasingUnits !== undefined && Array.isArray(purchasingUnits)) {
        for (let i = 0; i < purchasingUnits.length; i++) {
          const unit = purchasingUnits[i];
          const unitError = validatePurchasingUnit(unit);
          if (unitError) {
            errors.push(t('errors:stockItems.purchasingUnitError', { index: i + 1, error: unitError }));
          }
        }
      }
      
      if (errors.length > 0) {
        return res.status(400).json({ error: t('errors:stockItems.validationFailed'), details: errors });
      }
    }
    
    // Build update data object with only defined values
    const updateData: any = {};
    if (name !== undefined) updateData.name = name;
    if (quantity !== undefined) updateData.quantity = quantity;
    if (type !== undefined) updateData.type = type;
    if (baseUnit !== undefined) updateData.baseUnit = baseUnit || 'unit';
    if (purchasingUnits !== undefined && purchasingUnits !== null) {
      updateData.purchasingUnits = purchasingUnits as unknown as Prisma.InputJsonValue;
    }
    
    // If updateData is empty, return early to avoid Prisma error
    if (Object.keys(updateData).length === 0) {
      const stockItem = await db.stockItem.findUnique({
        where: { id }
      });
      
      if (!stockItem) {
        return res.status(404).json({ error: t('errors:stockItems.notFound') });
      }
      
      return res.json(stockItem);
    }
    
    const stockItem = await db.stockItem.update({
      where: { id },
      data: updateData
    });
    
    res.json(stockItem);
  } catch (error) {
    logError('Error updating stock item:', { error });
    res.status(500).json({ error: t('errors:stockItems.updateFailed') });
  }
});

// DELETE /api/stock-items/:id - Delete a stock item
stockItemsRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      return res.status(400).json({ error: t('errors:stockItems.invalidIdFormat') });
    }

    await db.$transaction(async (tx: Prisma.TransactionClient) => {
      // Check ALL referencing models in parallel
      const [stockConsumptions, stockAdjustments, costHistory, inventoryCountItems, varianceReportItems, ledgerRows] = await Promise.all([
        tx.stockConsumption.count({ where: { stockItemId: id } }),
        tx.stockAdjustment.count({ where: { stockItemId: id } }),
        tx.costHistory.count({ where: { stockItemId: id } }),
        tx.inventoryCountItem.count({ where: { stockItemId: id } }),
        tx.varianceReportItem.count({ where: { stockItemId: id } }),
        tx.stockConsumptionLedger.count({ where: { stockItemId: id } }),
      ]);

      // Check each constraint and throw specific error
      if (stockConsumptions > 0) {
        throw new Error('STOCK_IN_USE_CONSUMPTION');
      }
      if (stockAdjustments > 0) {
        throw new Error('STOCK_IN_USE_ADJUSTMENTS');
      }
      if (costHistory > 0) {
        throw new Error('STOCK_IN_USE_COST_HISTORY');
      }
      if (inventoryCountItems > 0) {
        throw new Error('STOCK_IN_USE_INVENTORY');
      }
      if (varianceReportItems > 0) {
        throw new Error('STOCK_IN_USE_VARIANCE');
      }
      if (ledgerRows > 0) {
        throw new Error('STOCK_IN_USE_LEDGER');
      }

      // All checks passed, delete the stock item
      await tx.stockItem.delete({ where: { id } });
    });

    res.status(204).send();
  } catch (error) {
    logError('Error deleting stock item:', { error });

    // Map specific errors to user-friendly messages
    if (error instanceof Error) {
      switch (error.message) {
        case 'STOCK_IN_USE_CONSUMPTION':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteInUse') });
        case 'STOCK_IN_USE_ADJUSTMENTS':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteHasAdjustments') });
        case 'STOCK_IN_USE_COST_HISTORY':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteHasCostHistory') });
        case 'STOCK_IN_USE_INVENTORY':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteHasInventoryCounts') });
        case 'STOCK_IN_USE_VARIANCE':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteHasVarianceReports') });
        case 'STOCK_IN_USE_LEDGER':
          return res.status(400).json({ error: t('errors:stockItems.cannotDeleteHasConsumptionLedger') });
      }
    }

    res.status(500).json({ error: t('errors:stockItems.deleteFailed') });
  }
});

// GET /api/stock-items/orphaned-references - Get stock consumption records that reference non-existent stock items
stockItemsRouter.get('/orphaned-references', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Find stock consumption records that reference stock items that don't exist
    // First get all stock consumption records
    const allStockConsumptions = await db.stockConsumption.findMany({
      include: {
        variant: {
          include: {
            product: true
          }
        }
      }
    });
    
    // Then check which stock items exist
    const stockItemIds = [...new Set(allStockConsumptions.map((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => sc.stockItemId))];
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: stockItemIds }
      },
      select: {
        id: true
      }
    });
    
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
   
    // Filter to only include orphaned references
    const orphanedConsumptions = allStockConsumptions.filter((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => !existingStockItemIds.has(sc.stockItemId));
   
    // Format the response to match the original structure
    const formattedOrphanedConsumptions = orphanedConsumptions.map((consumption: StockConsumption & { variant: ProductVariant & { product: Product } }) => ({
      id: consumption.id,
      variantId: consumption.variantId,
      stockItemId: consumption.stockItemId,
      quantity: consumption.quantity,
      variantName: consumption.variant.name,
      productName: consumption.variant.product.name
    }));
    
    res.json(formattedOrphanedConsumptions);
  } catch (error) {
    logError('Error fetching orphaned stock consumption references:', { error });
    res.status(500).json({ error: t('errors:stockItems.fetchOrphanedFailed') });
  }
});

// DELETE /api/stock-items/cleanup-orphaned - Remove invalid stock consumption references
stockItemsRouter.delete('/cleanup-orphaned', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Find orphaned stock consumption records
    // Get all stock consumption records with related data
    const allStockConsumptions = await db.stockConsumption.findMany({
      include: {
        variant: {
          include: {
            product: true
          }
        }
      }
    });
    
    // Then check which stock items exist
    const stockItemIds = [...new Set(allStockConsumptions.map((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => sc.stockItemId))];
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: stockItemIds }
      },
      select: {
        id: true
      }
    });
    
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
   
    // Filter to only include orphaned references
    const orphanedConsumptions = allStockConsumptions.filter((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => !existingStockItemIds.has(sc.stockItemId));
   
    // Format the response to match the original structure
    const formattedOrphanedConsumptions = orphanedConsumptions.map((consumption: StockConsumption & { variant: ProductVariant & { product: Product } }) => ({
      id: consumption.id,
      variantId: consumption.variantId,
      stockItemId: consumption.stockItemId,
      quantity: consumption.quantity,
      variantName: consumption.variant.name,
      productName: consumption.variant.product.name
    }));
    
    if (formattedOrphanedConsumptions.length === 0) {
      return res.status(200).json({
        message: t('api:success.noOrphanedReferences'),
        deletedCount: 0
      });
    }
    
    // Extract the IDs of orphaned consumption records
    const orphanedIds = formattedOrphanedConsumptions.map((oc: { id: number; variantId: number; stockItemId: string; quantity: number; variantName: string; productName: string }) => oc.id);

    // Snapshot before delete: orphaned rows still describe what a variant
    // consumed; keep an auditable copy in the version history
    await db.stockConsumptionVersion.createMany({
      data: orphanedConsumptions.map((oc: StockConsumption & { variant: ProductVariant & { product: Product } }) => ({
        tenantId: getTenantContext(),
        variantId: oc.variantId,
        variantName: oc.variant.name,
        productId: oc.variant.productId,
        productName: oc.variant.product.name,
        stockItemId: oc.stockItemId,
        stockItemName: 'orphaned (deleted)',
        quantity: oc.quantity,
        changeReason: 'orphaned_reference_cleanup',
      })),
    });

    // Delete the orphaned consumption records
    await db.stockConsumption.deleteMany({
      where: {
        id: { in: orphanedIds }
      }
    });
    
    res.status(200).json({
      message: t('api:success.orphanedReferencesCleaned', { count: orphanedIds.length }),
      deletedCount: orphanedIds.length,
      removedRecords: formattedOrphanedConsumptions
    });
  } catch (error) {
      logError('Error cleaning up orphaned stock consumption references:', { error });
      res.status(500).json({ error: t('errors:stockItems.cleanupOrphanedFailed') });
  }
});

// POST /api/stock-items/validate-integrity - Detect and fix data integrity issues
stockItemsRouter.post('/validate-integrity', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // --- Detection phase (same as GET endpoint) ---

    // Check for orphaned stock consumption references
    const allStockConsumptions = await db.stockConsumption.findMany({
      include: {
        variant: {
          include: {
            product: true
          }
        }
      }
    });

    const stockItemIds = [...new Set(allStockConsumptions.map((sc) => sc.stockItemId))];
    const existingStockItems = await db.stockItem.findMany({
      where: { id: { in: stockItemIds } },
      select: { id: true }
    });

    const existingStockItemIds = new Set(existingStockItems.map((item) => item.id));

    const orphanedConsumptions = allStockConsumptions.filter((sc) => !existingStockItemIds.has(sc.stockItemId));

    const formattedOrphanedConsumptions = orphanedConsumptions.map((consumption) => ({
      id: consumption.id,
      variantId: consumption.variantId,
      stockItemId: consumption.stockItemId,
      quantity: consumption.quantity,
      variantName: consumption.variant.name,
      productName: consumption.variant.product.name
    }));

    // Check for stock items with negative quantities
    const negativeStockItems = await db.stockItem.findMany({
      where: { quantity: { lt: 0 } }
    });

    // Variants without consumption (informational only, not fixed)
    const variantsWithoutConsumption = await db.productVariant.findMany({
      where: { stockConsumption: { none: {} } },
      include: { product: true }
    });

    const hasFixableIssues = formattedOrphanedConsumptions.length > 0 || negativeStockItems.length > 0;

    if (!hasFixableIssues) {
      return res.status(200).json({
        message: t('api:success.dataIntegrityValidationPassed'),
        fixesApplied: {
          orphanedConsumptionsDeleted: 0,
          negativeQuantitiesReset: 0
        },
        report: {
          orphanedConsumptions: formattedOrphanedConsumptions.length,
          negativeStockItems: negativeStockItems.length,
          variantsWithoutConsumption: variantsWithoutConsumption.length,
          details: {
            orphanedConsumptions: formattedOrphanedConsumptions,
            negativeStockItems,
            variantsWithoutConsumption: variantsWithoutConsumption.map((v) => ({
              id: v.id,
              name: v.name,
              productName: v.product.name
            }))
          }
        }
      });
    }

    // --- Correction phase ---
    const fixResults = await db.$transaction(async (tx: Prisma.TransactionClient) => {
      // Fix 1: Delete orphaned stock consumption records
      let orphanedDeletedCount = 0;
      const deletedOrphanedRecords: typeof formattedOrphanedConsumptions = [];

      if (formattedOrphanedConsumptions.length > 0) {
        const orphanedIds = formattedOrphanedConsumptions.map((oc) => oc.id);

        // Snapshot before delete (auditable copy of what was consumed)
        await tx.stockConsumptionVersion.createMany({
          data: orphanedConsumptions.map((oc) => ({
            tenantId: getTenantContext(),
            variantId: oc.variantId,
            variantName: oc.variant.name,
            productId: oc.variant.productId,
            productName: oc.variant.product.name,
            stockItemId: oc.stockItemId,
            stockItemName: 'orphaned (deleted)',
            quantity: oc.quantity,
            changeReason: 'integrity_validation_cleanup',
          })),
        });

        orphanedDeletedCount = (await tx.stockConsumption.deleteMany({
          where: { id: { in: orphanedIds } }
        })).count;
        deletedOrphanedRecords.push(...formattedOrphanedConsumptions);
      }

      // Fix 2: Reset negative stock quantities to 0 with audit trail
      const resetStockItems: { id: string; name: string; previousQuantity: number; newQuantity: number }[] = [];

      for (const item of negativeStockItems) {
        const previousQuantity = item.quantity;
        const adjustment = Math.abs(previousQuantity);

        await tx.stockItem.update({
          where: { id: item.id },
          data: { quantity: 0 }
        });

        await tx.stockAdjustment.create({
          data: {
            tenantId: getTenantContext(),
            stockItemId: item.id,
            itemName: item.name,
            quantity: adjustment,
            reason: `Integrity fix: reset negative quantity from ${previousQuantity} to 0`,
            userId: req.user!.id,
            userName: req.user!.username,
          }
        });

        resetStockItems.push({
          id: item.id,
          name: item.name,
          previousQuantity,
          newQuantity: 0
        });
      }

      return {
        orphanedDeletedCount,
        deletedOrphanedRecords,
        resetStockItems
      };
    });

    res.status(200).json({
      message: t('api:success.dataIntegrityIssuesFixed'),
      fixesApplied: {
        orphanedConsumptionsDeleted: fixResults.orphanedDeletedCount,
        negativeQuantitiesReset: fixResults.resetStockItems.length
      },
      details: {
        deletedOrphanedConsumptions: fixResults.deletedOrphanedRecords,
        resetStockItems: fixResults.resetStockItems
      },
      report: {
        orphanedConsumptions: formattedOrphanedConsumptions.length,
        negativeStockItems: negativeStockItems.length,
        variantsWithoutConsumption: variantsWithoutConsumption.length
      }
    });
  } catch (error) {
    logError('Error fixing data integrity issues:', { error });
    res.status(500).json({ error: t('errors:stockItems.validateIntegrityFailed') });
  }
});

// GET /api/stock-items/validate-integrity - Validate data integrity between products and stock items
stockItemsRouter.get('/validate-integrity', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Check for orphaned stock consumption references
    // Get all stock consumption records with related data
    const allStockConsumptions = await db.stockConsumption.findMany({
      include: {
        variant: {
          include: {
            product: true
          }
        }
      }
    });
    
    // Then check which stock items exist
    const stockItemIds = [...new Set(allStockConsumptions.map((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => sc.stockItemId))];
    const existingStockItems = await db.stockItem.findMany({
      where: {
        id: { in: stockItemIds }
      },
      select: {
        id: true
      }
    });
    
    const existingStockItemIds = new Set(existingStockItems.map((item: { id: string }) => item.id));
   
    // Filter to only include orphaned references
    const orphanedConsumptions = allStockConsumptions.filter((sc: StockConsumption & { variant: ProductVariant & { product: Product } }) => !existingStockItemIds.has(sc.stockItemId));
   
    // Format the response to match the original structure
    const formattedOrphanedConsumptions = orphanedConsumptions.map((consumption: StockConsumption & { variant: ProductVariant & { product: Product } }) => ({
      id: consumption.id,
      variantId: consumption.variantId,
      stockItemId: consumption.stockItemId,
      quantity: consumption.quantity,
      variantName: consumption.variant.name,
      productName: consumption.variant.product.name
    }));
    
    // Check for stock items with negative quantities
    const negativeStockItems = await db.stockItem.findMany({
      where: {
        quantity: {
          lt: 0
        }
      }
    });
    
    // Check for product variants that have no stock consumption records (might be valid, but worth noting)
    const variantsWithoutConsumption = await db.productVariant.findMany({
      where: {
        stockConsumption: {
          none: {}
        }
      },
      include: {
        product: true
      }
    });
    
    const integrityReport = {
      orphanedConsumptions: formattedOrphanedConsumptions.length,
      negativeStockItems: negativeStockItems.length,
      variantsWithoutConsumption: variantsWithoutConsumption.length,
      details: {
        orphanedConsumptions: formattedOrphanedConsumptions,
        negativeStockItems,
        variantsWithoutConsumption: variantsWithoutConsumption.map((v: ProductVariant & { product: Product }) => ({
        	id: v.id,
        	name: v.name,
        	productName: v.product.name
        }))
      }
    };
    
    const hasIssues = integrityReport.orphanedConsumptions > 0 ||
                     integrityReport.negativeStockItems > 0;
    
    res.status(200).json({
      message: hasIssues ? t('api:success.dataIntegrityIssuesFound') : t('api:success.dataIntegrityValidationPassed'),
      hasIssues,
      report: integrityReport
    });
  } catch (error) {
    logError('Error validating data integrity:', { error });
    res.status(500).json({ error: t('errors:stockItems.validateIntegrityFailed') });
  }
});

export default stockItemsRouter;
