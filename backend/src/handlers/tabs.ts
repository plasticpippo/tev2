import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { db } from '../db';
import { logInfo, logError, logWarn } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireRole } from '../middleware/authorization';
import { safeJsonParse } from '../utils/jsonParser';
import { generateNextTabName } from '../utils/tabNaming';

// Shape of a single order item as stored in Tab.items / TableCheck.items JSON.
// Structural subset of shared OrderItem — kept local to avoid a cross-package
// import for an append-merge.
interface OrderItemLike {
  id: string;
  variantId: number;
  productId: number;
  name: string;
  price: number;
  quantity: number;
  [key: string]: unknown;
}

// Append items to a list, merging quantities for the same variant (matches
// the client-side merge semantics: same variantId folds into one line).
function appendItems(current: OrderItemLike[], incoming: OrderItemLike[]): OrderItemLike[] {
  const merged = current.map(item => ({ ...item }));
  for (const item of incoming) {
    const existing = merged.find(i => i.variantId === item.variantId);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

// NOTE: Tabs are now fully independent of tables. Table occupancy lives on the
// TableCheck model (see handlers/tableChecks.ts). This handler intentionally
// performs NO table-status mutations.

export const tabsRouter = express.Router();

// GET /api/tabs - Get all tabs
tabsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const tabs = await db.tab.findMany();
    // Parse the items JSON string back to array
    const tabsWithParsedItems = tabs.map((tab: typeof tabs[number]) => {
      const tabWithItems = tab as unknown as { items: string | null; createdAt: Date };
      return {
        ...tab,
        items: safeJsonParse(tabWithItems.items, [], { id: String(tab.id), field: 'items' }),
        createdAt: tabWithItems.createdAt.toISOString() // Ensure createdAt is in string format
      };
    });
    res.json(tabsWithParsedItems);
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:tabs.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.fetchFailed') });
  }
});

// GET /api/tabs/:id - Get a specific tab
tabsRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const tab = await db.tab.findUnique({
      where: { id: Number(id) },
    });

    if (!tab) {
      return res.status(404).json({ error: t('errors:tabs.notFound') });
    }

    // Parse the items JSON string back to array
    const tabWithParsedItems = {
      ...tab,
      items: safeJsonParse(tab.items, [], { id: String(tab.id), field: 'items' }),
      createdAt: tab.createdAt.toISOString() // Ensure createdAt is in string format
    };

    res.json(tabWithParsedItems);
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:tabs.log.fetchOneError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.fetchOneFailed') });
  }
});

// POST /api/tabs - Create a new tab
tabsRouter.post('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    logInfo(t('errors:tabs.log.createCalled'), {
      correlationId: (req as any).correlationId,
    });
    const { name, items, tillId, tillName } = req.body;

    // Name is optional: when omitted (or blank) the next free "Tab N" is
    // generated server-side, so opening a tab never requires a keyboard.
    const rawName = typeof name === 'string' ? name.trim() : '';

    // Validate items array
    if (items && Array.isArray(items)) {
      for (const item of items) {
        if (!item.name || typeof item.name !== 'string' || item.name.trim() === '') {
          logError(t('errors:tabs.log.itemWithoutName'), {
            correlationId: (req as any).correlationId,
          });
          return res.status(400).json({ error: t('errors:tabs.itemNameRequired') });
        }
        if (!item.id || !item.variantId || !item.productId || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
          logError(t('errors:tabs.log.itemInvalidProperties'), {
            correlationId: (req as any).correlationId,
          });
          return res.status(400).json({ error: t('errors:tabs.itemInvalidProperties') });
        }
      }
    }

    logInfo(t('errors:tabs.log.creating'), {
      correlationId: (req as any).correlationId,
    });

    const tab = await db.$transaction(async (tx) => {
      // Only user-typed names can collide; generated names are free by
      // construction (generateNextTabName skips used numbers).
      if (rawName) {
        const existingTab = await tx.tab.findFirst({
          where: { name: rawName }
        });

        if (existingTab) {
          logInfo(t('errors:tabs.log.duplicateNameDetected'), {
            correlationId: (req as any).correlationId,
          });
          throw new Error(t('errors:tabs.duplicateName'));
        }
      }

      const finalName = rawName || await generateNextTabName(tx);

      // Create the tab
      const newTab = await tx.tab.create({
        data: {
          tenantId: getTenantContext(),
          name: finalName,
          items: items || [],
          tillId,
          tillName,
          createdAt: new Date()
        }
      });

      return newTab;
    });

    logInfo(t('errors:tabs.log.created'), {
      correlationId: (req as any).correlationId,
    });
    res.status(201).json(tab);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === t('errors:tabs.duplicateName')) {
        return res.status(409).json({ error: t('errors:tabs.duplicateName') });
      }
    }

    logError(error instanceof Error ? error : t('errors:tabs.log.createError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.createFailed') });
  }
});

// PUT /api/tabs/transfer - Atomically transfer items between tabs (MUST be before /:id)
// DEPRECATED: superseded by the unified PUT /api/table-checks/transfer, which
// supports every direction (check<->check, check<->tab, tab<->tab). This route
// keeps responding during a release cycle for older frontend builds.
tabsRouter.put('/transfer', (req: Request, res: Response, next) => {
  logWarn('PUT /api/tabs/transfer is deprecated; use PUT /api/table-checks/transfer', {
    correlationId: (req as any).correlationId,
  });
  next();
}, authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { sourceTabId, destination, itemsToMove } = req.body;

    // Validate required fields
    if (!sourceTabId || typeof sourceTabId !== 'number') {
      return res.status(400).json({ error: t('errors:tabs.sourceTabIdRequired') });
    }

    if (!destination || !destination.type) {
      return res.status(400).json({ error: t('errors:tabs.destinationRequired') });
    }

    if (!itemsToMove || !Array.isArray(itemsToMove) || itemsToMove.length === 0) {
      return res.status(400).json({ error: t('errors:tabs.itemsToMoveRequired') });
    }

    // Validate items array
    for (const item of itemsToMove) {
      if (!item.name || typeof item.name !== 'string' || item.name.trim() === '') {
        return res.status(400).json({ error: t('errors:tabs.itemNameRequired') });
      }
      if (!item.id || !item.variantId || !item.productId || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
        return res.status(400).json({ error: t('errors:tabs.itemInvalidProperties') });
      }
    }

    // Validate destination
    if (destination.type === 'existing') {
      if (!destination.id || typeof destination.id !== 'number') {
        return res.status(400).json({ error: t('errors:tabs.destinationIdRequired') });
      }
    } else if (destination.type === 'new') {
      if (!destination.name || typeof destination.name !== 'string' || destination.name.trim() === '') {
        return res.status(400).json({ error: t('errors:tabs.nameRequired') });
      }
      if (!destination.tillId || typeof destination.tillId !== 'number') {
        return res.status(400).json({ error: t('errors:tabs.tillIdRequired') });
      }
      if (!destination.tillName || typeof destination.tillName !== 'string') {
        return res.status(400).json({ error: t('errors:tabs.tillNameRequired') });
      }
    } else {
      return res.status(400).json({ error: t('errors:tabs.invalidDestinationType') });
    }

    // Execute atomic transfer within a transaction
    const result = await db.$transaction(async (tx) => {
      // Fetch source tab
      const sourceTab = await tx.tab.findUnique({
        where: { id: sourceTabId }
      });

      if (!sourceTab) {
        throw new Error(t('errors:tabs.sourceTabNotFound'));
      }

      let destinationTab;
      if (destination.type === 'new') {
        // Check if a tab with the same name already exists
        const existingTab = await tx.tab.findFirst({
          where: { name: destination.name.trim() }
        });

        if (existingTab) {
          throw new Error(t('errors:tabs.duplicateName'));
        }

        // Create new destination tab
        destinationTab = await tx.tab.create({
          data: {
            tenantId: getTenantContext(),
            name: destination.name.trim(),
            items: [],
            tillId: destination.tillId,
            tillName: destination.tillName,
            createdAt: new Date()
          }
        });
      } else {
        // Fetch existing destination tab
        destinationTab = await tx.tab.findUnique({
          where: { id: destination.id }
        });

        if (!destinationTab) {
          throw new Error(t('errors:tabs.destinationTabNotFound'));
        }
      }

      // Parse current items from both tabs
      const sourceItems = safeJsonParse<any[]>(sourceTab.items, [], { id: String(sourceTab.id), field: 'items' });
      const destItems = safeJsonParse<any[]>(destinationTab.items, [], { id: String(destinationTab.id), field: 'items' });

      // Add items to destination (merge by variantId)
      itemsToMove.forEach(movingItem => {
        const existing = destItems.find(i => i.variantId === movingItem.variantId);
        if (existing) {
          existing.quantity += movingItem.quantity;
        } else {
          destItems.push({ ...movingItem, id: movingItem.id });
        }
      });

      // Remove items from source (decrement quantities, remove if quantity becomes 0)
      itemsToMove.forEach(movingItem => {
        const existingIndex = sourceItems.findIndex(i => i.id === movingItem.id);
        if (existingIndex > -1) {
          sourceItems[existingIndex].quantity -= movingItem.quantity;
        }
      });
      const finalSourceItems = sourceItems.filter(i => i.quantity > 0);

      // Update destination tab
      await tx.tab.update({
        where: { id: destinationTab.id },
        data: { items: destItems }
      });

      // Update source tab or delete if empty
      if (finalSourceItems.length === 0) {
        await tx.tab.delete({ where: { id: sourceTabId } });
      } else {
        await tx.tab.update({
          where: { id: sourceTabId },
          data: { items: finalSourceItems }
        });
      }

      return {
        destinationTab,
        sourceTabDeleted: finalSourceItems.length === 0
      };
    });

    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:tabs.log.transferError'), {
      correlationId: (req as any).correlationId,
    });

    if (error instanceof Error) {
      if (error.message === t('errors:tabs.duplicateName')) {
        return res.status(409).json({ error: t('errors:tabs.duplicateName') });
      }
      if (error.message === t('errors:tabs.sourceTabNotFound')) {
        return res.status(404).json({ error: t('errors:tabs.sourceTabNotFound') });
      }
      if (error.message === t('errors:tabs.destinationTabNotFound')) {
        return res.status(404).json({ error: t('errors:tabs.destinationTabNotFound') });
      }
    }

    res.status(500).json({ error: t('errors:tabs.transferFailed') });
  }
});

// PUT /api/tabs/:id - Update a tab
tabsRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, items, tillId, tillName, version } = req.body;

    // Validate version for optimistic locking
    if (version === undefined || typeof version !== 'number' || version < 0) {
      return res.status(400).json({ error: t('errors:validation.invalidFormat') });
    }

    // Validate name if it's provided
    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: t('errors:tabs.nameNonEmpty') });
      }
    }

    // Validate items array if provided
    if (items !== undefined && Array.isArray(items)) {
      for (const item of items) {
        if (!item.name || typeof item.name !== 'string' || item.name.trim() === '') {
          logError(t('errors:tabs.log.itemWithoutName'), {
            correlationId: (req as any).correlationId,
          });
          return res.status(400).json({ error: t('errors:tabs.itemNameRequired') });
        }
        if (!item.id || !item.variantId || !item.productId || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
          logError(t('errors:tabs.log.itemInvalidProperties'), {
            correlationId: (req as any).correlationId,
          });
          return res.status(400).json({ error: t('errors:tabs.itemInvalidProperties') });
        }
      }
    }

    const tab = await db.$transaction(async (tx) => {
      // Check for duplicate name if name is being changed
      if (name !== undefined) {
        const duplicateTab = await tx.tab.findFirst({
          where: {
            name: name.trim(),
            id: { not: Number(id) }
          }
        });

        if (duplicateTab) {
          throw new Error(t('errors:tabs.duplicateName'));
        }
      }

      // Use updateMany with version check for optimistic locking
      const updateResult = await tx.tab.updateMany({
        where: {
          id: Number(id),
          version: version
        },
        data: {
          name: name !== undefined ? name.trim() : undefined,
          items: items !== undefined ? items : undefined,
          tillId,
          tillName,
          version: { increment: 1 }
        }
      });

      // Check if the update succeeded (version matched). A count of 0 means
      // version mismatch OR the row isn't visible in this tenant: check for
      // existence so cross-tenant/missing ids 404 like a missing tab instead
      // of a 409 that confirms the id exists elsewhere (pentest F-08).
      if (updateResult.count === 0) {
        const existingTab = await tx.tab.findFirst({ where: { id: Number(id) } });
        if (!existingTab) {
          throw new Error(t('errors:tabs.notFound'));
        }
        throw new Error(t('errors:tabs.conflict'));
      }

      // Fetch the updated tab
      return await tx.tab.findUnique({
        where: { id: Number(id) }
      });
    });

    if (!tab) {
      throw new Error(t('errors:tabs.notFound'));
    }

    // Normalize items exactly like the GET paths so the client's
    // saved.items.map works even on legacy double-encoded rows.
    res.json({
      ...tab,
      items: safeJsonParse(tab.items, [], { id: String(tab.id), field: 'items' }),
      createdAt: tab.createdAt.toISOString(),
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === t('errors:tabs.duplicateName')) {
        return res.status(409).json({ error: t('errors:tabs.duplicateName') });
      }
      if (error.message === t('errors:tabs.notFound')) {
        return res.status(404).json({ error: t('errors:tabs.notFound') });
      }
      if (error.message === t('errors:tabs.conflict')) {
        return res.status(409).json({ error: t('errors:tabs.conflict') });
      }
    }

    logError(error instanceof Error ? error : t('errors:tabs.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.updateFailed') });
  }
});

// POST /api/tabs/:id/items - Append items server-side.
// Blind full-items PUT replaces race between terminals (both read v0, both
// write v1 → double-merge). Appending inside one DB transaction is immune:
// each append is applied to whatever the latest committed state is.
tabsRouter.post('/:id/items', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { items } = req.body as { items?: OrderItemLike[] };

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: t('errors:tabs.itemInvalidProperties') });
    }
    for (const item of items) {
      if (!item.name || typeof item.name !== 'string' || item.name.trim() === '' ||
          !item.variantId || !item.productId || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
        return res.status(400).json({ error: t('errors:tabs.itemInvalidProperties') });
      }
    }

    const tab = await db.$transaction(async (tx) => {
      // Lost-update lock (audit 5): two terminals appending to the same tab
      // must not both read pre-merge state — the FOR UPDATE serializes them.
      await tx.$queryRaw`SELECT id FROM tabs WHERE id = ${Number(id)} AND "tenantId" = ${getTenantContext()} FOR UPDATE`;
      const existing = await tx.tab.findUnique({ where: { id: Number(id) } });
      if (!existing) {
        throw new Error(t('errors:tabs.notFound'));
      }

      const currentItems: OrderItemLike[] = safeJsonParse(existing.items, [], { id: String(existing.id), field: 'items' });
      const merged = appendItems(currentItems, items);

      return await tx.tab.update({
        where: { id: Number(id) },
        data: { items: merged as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
      });
    });

    res.json({
      ...tab,
      items: safeJsonParse(tab.items, [], { id: String(tab.id), field: 'items' }),
      createdAt: tab.createdAt.toISOString(),
    });
  } catch (error) {
    if (error instanceof Error && error.message === t('errors:tabs.notFound')) {
      return res.status(404).json({ error: t('errors:tabs.notFound') });
    }
    logError(error instanceof Error ? error : t('errors:tabs.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.updateFailed') });
  }
});

// DELETE /api/tabs/:id - Delete a tab
tabsRouter.delete('/:id', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    await db.$transaction(async (tx) => {
      const tab = await tx.tab.findUnique({
        where: { id: Number(id) }
      });

      if (!tab) {
        throw new Error(t('errors:tabs.notFound'));
      }

      await tx.tab.delete({
        where: { id: Number(id) }
      });
    });

    res.status(204).send();
  } catch (error) {
    if (error instanceof Error && error.message === t('errors:tabs.notFound')) {
      return res.status(404).json({ error: t('errors:tabs.notFound') });
    }

    logError(error instanceof Error ? error : t('errors:tabs.log.deleteError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tabs.deleteFailed') });
  }
});

export default tabsRouter;
