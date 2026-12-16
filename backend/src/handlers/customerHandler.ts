import express, { Request, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import * as customerService from '../services/customerService';
import { db } from '../db';
import { logError, logDataAccess } from '../utils/logger';
import { anonymizeCustomer } from '../services/erasureService';
import { getTenantContext } from '../services/tenantContext';

import {
  CreateCustomerInput,
  UpdateCustomerInput,
  CustomerFilters,
  CustomerPagination,
} from '../types/customer';

const nullableOptional = (schema: z.ZodString) => schema.nullable().optional();
// Light phone format: digits, spaces and +-(). only, 6..20 chars. Mirrors the
// client-side rule in CustomerForm; empty/null stays allowed.
export const isValidPhone = (phone: string | null | undefined): boolean => {
  if (!phone) return true;
  return /^[0-9+\-().\s]{6,20}$/.test(phone);
};
const createCustomerSchema = z.object({
  // columns are varchar(191) — clamp here so overlong input 400s instead of
  // blowing up in Prisma with a 500 (no @db.VarChar decorators in schema.prisma)
  name: z.string().min(1, "Name is required").max(191),
  email: z.string().email("Invalid email format").max(191).nullable().or(z.literal('')).optional(),
  phone: nullableOptional(z.string().max(50)),
  vatNumber: nullableOptional(z.string().max(50)),
  address: nullableOptional(z.string().max(191)),
  city: nullableOptional(z.string().max(100)),
  postalCode: nullableOptional(z.string().max(20)),
  country: nullableOptional(z.string().max(100)),
  notes: nullableOptional(z.string().max(191)),
});

const validateVATNumber = (vat: string | undefined): boolean => {
  if (!vat) return true;
  const itVatRegex = /^IT[0-9]{11}$/;
  const euVatRegex = /^[A-Z]{2}[0-9A-Z]{2,12}$/;
  return itVatRegex.test(vat) || euVatRegex.test(vat);
};

export const customersRouter = express.Router();

customersRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const {
      search,
      name,
      email,
      phone,
      vatNumber,
      city,
      country,
      isActive,
      includeDeleted,
      page = '1',
      limit = '20',
      sortBy = 'name',
      sortOrder = 'asc',
    } = req.query;

    const filters: CustomerFilters = {
      ...(search && { search: String(search) }),
      ...(name && { name: String(name) }),
      ...(email && { email: String(email) }),
      ...(phone && { phone: String(phone) }),
      ...(vatNumber && { vatNumber: String(vatNumber) }),
      ...(city && { city: String(city) }),
      ...(country && { country: String(country) }),
      ...(isActive !== undefined && { isActive: isActive === 'true' }),
      ...(includeDeleted && { includeDeleted: includeDeleted === 'true' }),
    };

    const pagination: CustomerPagination = {
      page: parseInt(String(page), 10) || 1,
      limit: parseInt(String(limit), 10) || 20,
      sortBy: ['name', 'createdAt', 'updatedAt'].includes(String(sortBy))
        ? (String(sortBy) as 'name' | 'createdAt' | 'updatedAt')
        : 'name',
      sortOrder: sortOrder === 'desc' ? 'desc' : 'asc',
    };

    const result = await customerService.listCustomers(filters, pagination);
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error listing customers', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.fetchFailed') });
  }
});

customersRouter.get('/search', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { q, limit } = req.query;

    if (!q || typeof q !== 'string') {
      return res.status(400).json({ error: t('customers.searchQueryRequired') });
    }

    const limitNum = parseInt(String(limit), 10) || 10;
    const customers = await customerService.searchCustomers(q, limitNum);
    res.json(customers);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error searching customers', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.searchFailed') });
  }
});

customersRouter.get('/check-duplicate', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, email } = req.query;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: t('customers.nameRequired') });
    }

    const result = await customerService.checkDuplicateCustomer(
      name,
      email ? String(email) : null
    );
    res.json(result);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error checking duplicate', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.duplicateCheckFailed') });
  }
});

customersRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const customer = await customerService.getCustomerById(Number(id));

    if (!customer) {
      return res.status(404).json({ error: t('customers.notFound') });
    }

    res.json(customer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching customer', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.fetchOneFailed') });
  }
});

customersRouter.post('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const validation = createCustomerSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        error: t('customers.validationFailed'),
        details: validation.error.issues,
      });
    }

    const { name, email, phone, vatNumber, address, city, postalCode, country, notes } = validation.data;

    if (vatNumber && !validateVATNumber(vatNumber)) {
      return res.status(400).json({
        error: t('customers.invalidVatNumber'),
      });
    }

    if (phone && !isValidPhone(phone)) {
      return res.status(400).json({
        error: t('customers.invalidPhone'),
      });
    }

    if (email) {
      const isUnique = await customerService.checkEmailUniqueness(email);
      if (!isUnique) {
        return res.status(409).json({ error: t('customers.duplicateEmail') });
      }
    }

    const input: CreateCustomerInput = {
      name: name.trim(),
      email: email?.trim() || null,
      phone: phone?.trim() || null,
      vatNumber: vatNumber?.trim() || null,
      address: address?.trim() || null,
      city: city?.trim() || null,
      postalCode: postalCode?.trim() || null,
      country: country?.trim() || null,
      notes: notes?.trim() || null,
    };

    const customer = await customerService.createCustomer(input, userId);

    logDataAccess('customer', customer.id, 'CREATE', userId, req.user?.username);

    res.status(201).json(customer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error creating customer', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.createFailed') });
  }
});

customersRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const { name, email, phone, vatNumber, address, city, postalCode, country, notes, isActive } = req.body;

    // PUT has no zod schema; every string column is varchar(191), so reject
    // overlong values here rather than letting Prisma throw a 500
    const stringFields: Record<string, unknown> = { name, email, phone, vatNumber, address, city, postalCode, country, notes };
    const overlong = Object.entries(stringFields).find(
      ([, v]) => typeof v === 'string' && (v as string).length > 191
    );
    if (overlong) {
      return res.status(400).json({
        error: t('customers.validationFailed'),
        details: [{ path: [overlong[0]], message: 'String must contain at most 191 character(s)' }],
      });
    }

    // Validate VAT if provided
    if (vatNumber !== undefined && vatNumber !== null && vatNumber !== '' && !validateVATNumber(vatNumber)) {
      return res.status(400).json({
        error: t('customers.invalidVatNumber'),
      });
    }

    // Validate phone format if provided
    if (phone !== undefined && phone !== null && phone !== '' && !isValidPhone(phone)) {
      return res.status(400).json({
        error: t('customers.invalidPhone'),
      });
    }

    // Validate email format if provided
    if (email !== undefined && email !== null && email !== '') {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ error: t('errors:customers.invalidEmailFormat') });
      }
      // Check uniqueness
      const isUnique = await customerService.checkEmailUniqueness(email, Number(id));
      if (!isUnique) {
        return res.status(409).json({ error: t('customers.duplicateEmail') });
      }
    }

    const input: UpdateCustomerInput = {
      ...(name !== undefined && { name: name.trim() }),
      ...(email !== undefined && { email: email?.trim() || null }),
      ...(phone !== undefined && { phone: phone?.trim() || null }),
      ...(vatNumber !== undefined && { vatNumber: vatNumber?.trim() || null }),
      ...(address !== undefined && { address: address?.trim() || null }),
      ...(city !== undefined && { city: city?.trim() || null }),
      ...(postalCode !== undefined && { postalCode: postalCode?.trim() || null }),
      ...(country !== undefined && { country: country?.trim() || null }),
      ...(notes !== undefined && { notes: notes?.trim() || null }),
      ...(isActive !== undefined && { isActive }),
    };

    const customer = await customerService.updateCustomer(Number(id), input);

    if (!customer) {
      return res.status(404).json({ error: t('customers.notFound') });
    }

    logDataAccess('customer', customer.id, 'UPDATE', userId, req.user?.username);

    res.json(customer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error updating customer', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.updateFailed') });
  }
});

customersRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    const customer = await customerService.softDeleteCustomer(Number(id));

    if (!customer) {
      return res.status(404).json({ error: t('customers.notFound') });
    }

    logDataAccess('customer', customer.id, 'DELETE', userId, req.user?.username);

    res.json(customer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting customer', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('customers.deleteFailed') });
  }
});

// Dedicated endpoint for toggling customer active status
customersRouter.patch('/:id/toggle-status', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: t('errors:auth.userNotFound') });
    }

    // Get current customer
    const currentCustomer = await db.customer.findFirst({
      where: { id: Number(id), deletedAt: null },
    });

    if (!currentCustomer) {
      return res.status(404).json({ error: t('customers.notFound') });
    }

    // Toggle the status
    const customer = await db.customer.update({
      where: { id: Number(id) },
      data: {
        isActive: !currentCustomer.isActive,
        updatedAt: new Date(),
      },
      include: {
        user: {
          select: { id: true, username: true },
        },
      },
    });

    logDataAccess('customer', customer.id, 'UPDATE', userId, req.user?.username);

    res.json(customer);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error toggling customer status', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:customers.updateStatusFailed') });
  }
});

// POST /api/customers/:id/anonymize — explicit GDPR erasure (Art. 17):
// soft-delete only HIDES the customer; this NULLS every PII column (name →
// 'Deleted Customer', contacts/fiscal/notes → null) and writes the erasure
// tombstone. Admin-only, complements the DELETE soft-delete above.
customersRouter.post('/:id/anonymize', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const customerId = Number(id);
    if (!Number.isInteger(customerId)) {
      return res.status(400).json({ error: t('customers.notFound') });
    }

    await anonymizeCustomer(getTenantContext(), customerId, String(req.user?.id ?? 'unknown'));

    logDataAccess('customer', customerId, 'ANONYMIZE', req.user?.id, req.user?.username);

    res.status(204).send();
  } catch (error) {
    const status = typeof (error as { status?: number })?.status === 'number' ? (error as { status: number }).status : 500;
    logError(error instanceof Error ? error : 'Error anonymizing customer', {
      correlationId: (req as any).correlationId,
    });
    res.status(status).json({ error: status === 404 ? t('customers.notFound') : t('customers.anonymizeFailed') });
  }
});

export default customersRouter;
