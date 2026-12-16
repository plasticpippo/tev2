import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { db } from '../db';
import type { Category } from '../types';
import { validateCategory, validateCategoryName, validateCategorySortOrder } from '../utils/validation';
import { unwrapJsonColumn } from '../utils/jsonParser';
import { logError } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';

export const categoriesRouter = express.Router();

// GET /api/categories - Get all categories
// Query params:
// - includeSystem: boolean - If true, includes system categories (id <= 0) for POS view
categoriesRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const includeSystem = req.query.includeSystem === 'true';
    
    // Filter out system categories (id <= 0) from admin panel by default
    // Use ?includeSystem=true to include them for POS view
    const where = includeSystem ? {} : { id: { gt: 0 } };
    
    const categories = await db.category.findMany({
      where,
      orderBy: [
        { sortOrder: 'asc' },
        { name: 'asc' }
      ],
      select: {
        id: true,
        name: true,
        visibleTillIds: true,
        sortOrder: true
      }
    });
    res.json(categories.map((c) => ({ ...c, visibleTillIds: unwrapJsonColumn(c.visibleTillIds) })));
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:categories.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:categories.fetchFailed') });
  }
});

// GET /api/categories/:id - Get a specific category
categoriesRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const category = await db.category.findUnique({
      where: { id: Number(id) },
      select: {
        id: true,
        name: true,
        visibleTillIds: true,
        sortOrder: true
      }
    });
    
    if (!category) {
      return res.status(404).json({ error: t('errors:categories.notFound') });
    }

    res.json({ ...category, visibleTillIds: unwrapJsonColumn(category.visibleTillIds) });
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:categories.log.fetchOneError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:categories.fetchOneFailed') });
  }
});

// POST /api/categories - Create a new category
categoriesRouter.post('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, visibleTillIds, sortOrder } = req.body as Omit<Category, 'id'>;
    
    // Validate category data
    const validation = validateCategory({ name });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:categories.validationFailed'), details: validation.errors });
    }
    
    // Validate sortOrder if provided
    if (sortOrder !== undefined) {
      const sortOrderError = validateCategorySortOrder(sortOrder);
      if (sortOrderError) {
        return res.status(400).json({ error: t('errors:categories.validationFailed'), details: [sortOrderError] });
      }
    }

    // Legacy clients/rows may send the array JSON-encoded; accept the encoding, not junk
    const unwrappedVisibleTillIds = visibleTillIds === undefined
      ? undefined
      : unwrapJsonColumn<number[]>(visibleTillIds as any);
    if (unwrappedVisibleTillIds !== undefined && !Array.isArray(unwrappedVisibleTillIds)) {
      return res.status(400).json({ error: t('errors:categories.validationFailed'), details: [t('errors:categories.invalidData')] });
    }

    // If sortOrder is not provided, compute max(sortOrder) + 1 over existing categories
    let newSortOrder = sortOrder;
    if (newSortOrder === undefined) {
      const maxCategory = await db.category.findFirst({
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true }
      });
      newSortOrder = (maxCategory?.sortOrder ?? -1) + 1;
    }

    const duplicate = await db.category.findFirst({
      where: { tenantId: getTenantContext(), name: name.trim() },
      select: { id: true }
    });
    if (duplicate) {
      return res.status(409).json({ error: t('errors:categories.duplicateName') });
    }

    const category = await db.category.create({
      data: {
        tenantId: getTenantContext(),
        name,
        visibleTillIds: unwrappedVisibleTillIds || [],
        sortOrder: newSortOrder
      },
      select: {
        id: true,
        name: true,
        visibleTillIds: true,
        sortOrder: true
      }
    });

    res.status(201).json({ ...category, visibleTillIds: unwrapJsonColumn(category.visibleTillIds) });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ error: t('errors:categories.duplicateName') });
    }
    logError(error instanceof Error ? error : t('errors:categories.log.createError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:categories.createFailed') });
  }
});

// PUT /api/categories/:id - Update a category
categoriesRouter.put('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, visibleTillIds, sortOrder } = req.body as Omit<Category, 'id'>;
    
    // System categories (id <= 0) cannot be modified
    if (Number(id) <= 0) {
      return res.status(400).json({ 
        error: t('errors:categories.cannotModifySystemCategory')
      });
    }
    
    // Validate category data if name is provided
    if (name !== undefined) {
      const nameError = validateCategoryName(name);
      if (nameError) {
        return res.status(400).json({ error: t('errors:categories.validationFailed'), details: [nameError] });
      }

      const duplicate = await db.category.findFirst({
        where: { tenantId: getTenantContext(), name: name.trim(), id: { not: Number(id) } },
        select: { id: true }
      });
      if (duplicate) {
        return res.status(409).json({ error: t('errors:categories.duplicateName') });
      }
    }
    
    // Validate sortOrder if provided
    if (sortOrder !== undefined) {
      const sortOrderError = validateCategorySortOrder(sortOrder);
      if (sortOrderError) {
        return res.status(400).json({ error: t('errors:categories.validationFailed'), details: [sortOrderError] });
      }
    }

    const unwrappedVisibleTillIds = visibleTillIds === undefined
      ? undefined
      : unwrapJsonColumn<number[]>(visibleTillIds as any);
    if (unwrappedVisibleTillIds !== undefined && !Array.isArray(unwrappedVisibleTillIds)) {
      return res.status(400).json({ error: t('errors:categories.validationFailed'), details: [t('errors:categories.invalidData')] });
    }

    const data: any = {};
    if (name !== undefined) {
      data.name = name;
    }
    if (unwrappedVisibleTillIds !== undefined) {
      data.visibleTillIds = unwrappedVisibleTillIds;
    }
    if (sortOrder !== undefined) {
      data.sortOrder = sortOrder;
    }

    const category = await db.category.update({
      where: { id: Number(id) },
      data,
      select: {
        id: true,
        name: true,
        visibleTillIds: true,
        sortOrder: true
      }
    });

    res.json({ ...category, visibleTillIds: unwrapJsonColumn(category.visibleTillIds) });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ error: t('errors:categories.duplicateName') });
    }
    logError(error instanceof Error ? error : t('errors:categories.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:categories.updateFailed') });
  }
});

// DELETE /api/categories/:id - Delete a category
categoriesRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    
    // System categories (id <= 0) cannot be deleted
    if (Number(id) <= 0) {
      return res.status(400).json({ 
        error: t('errors:categories.cannotDeleteSystemCategory')
      });
    }
    
    // Check if category has associated products
    const products = await db.product.count({
      where: { categoryId: Number(id) }
    });
    
    if (products > 0) {
      return res.status(400).json({ 
        error: t('errors:categories.cannotDeleteWithProducts')
      });
    }
    
    // Check if category has associated shared layouts
    const sharedLayouts = await db.sharedLayout.count({
      where: { categoryId: Number(id) }
    });
    
    if (sharedLayouts > 0) {
      return res.status(400).json({ 
        error: t('errors:categories.cannotDeleteWithSharedLayouts')
      });
    }
    
    await db.category.delete({
      where: { id: Number(id) }
    });
    
    res.status(204).send();
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:categories.log.deleteError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:categories.deleteFailedInUse') });
  }
});

export default categoriesRouter;
