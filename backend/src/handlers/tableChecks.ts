import { randomUUID } from 'crypto';
import { Prisma, Transaction as PrismaTransaction } from '@prisma/client';
import { getTenantContext } from '../services/tenantContext';
import express, { Request, Response } from 'express';
import { db } from '../db';
import type { OrderItem, TableCheckPayment } from '../types';
import { logInfo, logError, logPaymentEvent } from '../utils/logger';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin, requireRole } from '../middleware/authorization';
import { safeJsonParse } from '../utils/jsonParser';
import { recomputeTableStatus, CHECK_STATUS } from '../utils/tableStatus';
import { generateNextTabName } from '../utils/tabNaming';
import { validateTableCheck } from '../utils/validation';
import { addMoney, subtractMoney, roundMoney, isMoneyValid } from '../utils/money';
import { createTransactionCore, issueTransactionDocuments, TransactionError, IdempotentRaceError, validateIdempotencyKey } from './transactions';

// Error carrying an HTTP status + machine code out of the pay $transaction.
class PayCheckError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const tableChecksRouter = express.Router();

// Idempotent replay result for the pay endpoint: same shape a fresh core run
// returns, with isDuplicate=true so the post-transaction code re-issues
// documents via issueTransactionDocuments' isDuplicate branch. Shared by the
// PAID-probe path and the P2002 race catch below the $transaction.
function replayPayResult(
  transaction: PrismaTransaction,
  updated: Prisma.TableCheckGetPayload<{ include: { table: true } }> | null
) {
  return {
    core: { transaction, isDuplicate: true, receipt: undefined, invoice: undefined, documentError: undefined },
    updated,
  };
}

// Parse a raw check row (items/payments JSON -> arrays, dates -> ISO strings) for responses.
function formatCheck(check: any) {
  const c = check as { items: string | null; payments: unknown; createdAt: Date; updatedAt: Date };
  return {
    ...check,
    items: safeJsonParse(c.items, [], { id: String(check.id), field: 'items' }),
    payments: c.payments ?? null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

// Merge a set of moving items into a destination item list by variantId,
// and decrement them on the source list. Mirrors the tab transfer logic.
function mergeItems(dest: OrderItem[], moving: OrderItem[]): void {
  moving.forEach(item => {
    const existing = dest.find(i => i.variantId === item.variantId);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      dest.push({ ...item });
    }
  });
}

function decrementItems(source: OrderItem[], moving: OrderItem[]): OrderItem[] {
  moving.forEach(item => {
    const idx = source.findIndex(i => i.id === item.id);
    if (idx > -1) {
      source[idx].quantity -= item.quantity;
    }
  });
  return source.filter(i => i.quantity > 0);
}

// GET /api/table-checks - List checks (optionally ?tableId=)
tableChecksRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { tableId } = req.query;
    const where = tableId ? { tableId: String(tableId) } : {};
    const checks = await db.tableCheck.findMany({
      where,
      include: { table: true },
      orderBy: { createdAt: 'asc' },
    });
    res.json(checks.map(formatCheck));
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:tableChecks.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.fetchFailed') });
  }
});

// GET /api/table-checks/:id - Get one check
tableChecksRouter.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const check = await db.tableCheck.findUnique({
      where: { id },
      include: { table: true },
    });

    if (!check) {
      return res.status(404).json({ error: t('errors:tableChecks.notFound') });
    }

    res.json(formatCheck(check));
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:tableChecks.log.fetchOneError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.fetchOneFailed') });
  }
});

// POST /api/table-checks - Create a check on a table.
// The table becomes occupied (its aggregate status is recomputed).
tableChecksRouter.post('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { name, items, tableId, tillId, tillName } = req.body;

    if (!tableId || typeof tableId !== 'string') {
      return res.status(400).json({ error: t('errors:tableChecks.tableIdRequired') });
    }

    const validation = validateTableCheck({ name, items, tableId });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed'), details: validation.errors });
    }

    const check = await db.$transaction(async (tx) => {
      const table = await tx.table.findUnique({
        where: { id: tableId },
        select: { id: true, status: true, name: true },
      });

      if (!table) {
        throw new Error('errors:tableChecks.tableNotFound');
      }

      // ONE open order per table: an existing non-paid check is returned
      // as-is (get-or-create) instead of creating a second one.
      const existingOpen = await tx.tableCheck.findFirst({
        where: { tableId, status: { not: CHECK_STATUS.PAID } },
        include: { table: true },
        orderBy: { createdAt: 'asc' },
      });
      if (existingOpen) {
        return { check: existingOpen, created: false };
      }

      // Default name is the TABLE's name; user-supplied name wins.
      let finalName = (typeof name === 'string' ? name.trim() : '');
      if (!finalName) {
        finalName = table.name;
      }

      const created = await tx.tableCheck.create({
        data: {
          tenantId: getTenantContext(),
          name: finalName,
          items: (Array.isArray(items) ? items : []) as unknown as Prisma.InputJsonValue,
          status: CHECK_STATUS.OPEN,
          tableId,
          tillId: tillId ?? null,
          tillName: tillName ?? null,
        },
        include: { table: true },
      });

      // Occupancy is derived from checks; recompute to set occupied/bill_requested.
      await recomputeTableStatus(tx, tableId);

      return { check: created, created: true };
    });

    logInfo(t('errors:tableChecks.log.created'), {
      correlationId: (req as any).correlationId,
      checkId: check.check.id,
      tableId,
    });

    // 200 = existing open order returned, 201 = newly created
    res.status(check.created ? 201 : 200).json(formatCheck(check.check));
  } catch (error) {
    if (error instanceof Error && error.message === 'errors:tableChecks.tableNotFound') {
      return res.status(404).json({ error: t('errors:tableChecks.tableNotFound') });
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.createError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.createFailed') });
  }
});

// PUT /api/table-checks/transfer - Atomically move items between a source and a
// destination, where EITHER can be a TableCheck or a Tab. This is the explicit,
// first-class bridge between the independent table feature and tabs.
// MUST be declared before /:id so the static '/transfer' segment is matched.
//
// Body:
//   { source: { kind: 'check' | 'tab', id }, destination: { kind: 'check' | 'tab', id }, itemsToMove: OrderItem[] }
// destination.id may be omitted for kind:'tab' with destination.newName + tillId/tillName
// to create a fresh tab (table checks always have a concrete id since they are
// created on a table first).
tableChecksRouter.put('/transfer', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { source, destination, itemsToMove } = req.body;

    if (!source || !source.kind || !source.id) {
      return res.status(400).json({ error: t('errors:tableChecks.sourceRequired') });
    }
    if (source.kind !== 'check' && source.kind !== 'tab') {
      return res.status(400).json({ error: t('errors:tableChecks.invalidKind') });
    }
    if (!destination || !destination.kind) {
      return res.status(400).json({ error: t('errors:tableChecks.destinationRequired') });
    }
    if (destination.kind !== 'check' && destination.kind !== 'tab') {
      return res.status(400).json({ error: t('errors:tableChecks.invalidKind') });
    }
    if (!Array.isArray(itemsToMove) || itemsToMove.length === 0) {
      return res.status(400).json({ error: t('errors:tableChecks.itemsToMoveRequired') });
    }

    const validation = validateTableCheck({ items: itemsToMove });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed'), details: validation.errors });
    }

    const result = await db.$transaction(async (tx) => {
      // ---- Load source ----
      const sourceRow = source.kind === 'check'
        ? await tx.tableCheck.findUnique({ where: { id: source.id }, select: { id: true, tableId: true, items: true, version: true } })
        : await tx.tab.findUnique({ where: { id: Number(source.id) }, select: { id: true, items: true, version: true } });

      if (!sourceRow) {
        throw new Error('errors:tableChecks.sourceNotFound');
      }
      const sourceItems = safeJsonParse<OrderItem[]>(sourceRow.items, [], { id: String(sourceRow.id), field: 'items' });
      const sourceTableId = source.kind === 'check' ? (sourceRow as any).tableId : null;
      const sourceVersion = (sourceRow as any).version as number | undefined;

      // ---- Load or create destination ----
      let destId: string | number;
      let destTableId: string | null = null;
      const destIsCheck = destination.kind === 'check';

      if (destination.kind === 'tab' && !destination.id) {
        // Create a new tab as the destination. The name is either user-typed
        // (must be unique) or auto-generated ("Tab N").
        const rawName = destination.newName !== undefined ? String(destination.newName).trim() : '';
        if (rawName) {
          const existing = await tx.tab.findFirst({ where: { name: rawName } });
          if (existing) {
            throw new Error('errors:tableChecks.duplicateTabName');
          }
        }
        const created = await tx.tab.create({
          data: {
            tenantId: getTenantContext(),
            name: rawName || await generateNextTabName(tx),
            items: [] as unknown as Prisma.InputJsonValue,
            tillId: destination.tillId,
            tillName: destination.tillName ?? '',
            createdAt: new Date(),
          },
        });
        destId = created.id;
      } else if (!destination.id) {
        throw new Error('errors:tableChecks.destinationIdRequired');
      } else {
        destId = destination.id;
      }

      let destItems: OrderItem[];
      let destVersion: number | undefined;
      if (destIsCheck) {
        const destRow = await tx.tableCheck.findUnique({ where: { id: String(destId) }, select: { id: true, tableId: true, items: true, version: true } });
        if (!destRow) {
          throw new Error('errors:tableChecks.destinationNotFound');
        }
        destItems = safeJsonParse<OrderItem[]>(destRow.items, [], { id: String(destRow.id), field: 'items' });
        destTableId = destRow.tableId;
        destVersion = destRow.version;
      } else {
        const destRow = await tx.tab.findUnique({ where: { id: Number(destId) }, select: { id: true, items: true, version: true } });
        if (!destRow) {
          throw new Error('errors:tableChecks.destinationNotFound');
        }
        destItems = safeJsonParse<OrderItem[]>(destRow.items, [], { id: String(destRow.id), field: 'items' });
        destVersion = destRow.version;
      }

      // ---- Apply the move ----
      mergeItems(destItems, itemsToMove);
      const finalSourceItems = decrementItems(sourceItems, itemsToMove);

      // Guarded write helper: updateMany with a version check so a concurrent
      // edit to the same row surfaces as a conflict instead of a silent lost
      // update. `expectedVersion` is undefined for a freshly-created destination
      // (no stale-version risk in that case).
      const guardedWrite = async (
        kind: 'check' | 'tab',
        id: string | number,
        items: OrderItem[],
        expectedVersion?: number
      ): Promise<void> => {
        if (expectedVersion === undefined) {
          // New row created in this transaction — plain update is safe.
          if (kind === 'check') {
            await tx.tableCheck.update({ where: { id: String(id) }, data: { items: items as unknown as Prisma.InputJsonValue } });
          } else {
            await tx.tab.update({ where: { id: Number(id) }, data: { items: items as unknown as Prisma.InputJsonValue } });
          }
          return;
        }
        const result = kind === 'check'
          ? await tx.tableCheck.updateMany({
              where: { id: String(id), version: expectedVersion },
              data: { items: items as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
            })
          : await tx.tab.updateMany({
              where: { id: Number(id), version: expectedVersion },
              data: { items: items as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
            });
        if (result.count === 0) {
          throw new Error('errors:tableChecks.conflict');
        }
      };

      // Write destination
      await guardedWrite(destination.kind, destId, destItems, destVersion);

      // Write source (delete if emptied). A plain delete is used when the source
      // is emptied; otherwise a guarded update.
      const sourceDeleted = finalSourceItems.length === 0;
      if (sourceDeleted) {
        if (source.kind === 'check') {
          await tx.tableCheck.delete({ where: { id: source.id } });
        } else {
          await tx.tab.delete({ where: { id: Number(source.id) } });
        }
      } else {
        await guardedWrite(source.kind, source.id, finalSourceItems, sourceVersion);
      }

      // Recompute table status for any table touched (source and/or destination check).
      const tablesToRecompute = new Set<string>();
      if (sourceTableId) tablesToRecompute.add(sourceTableId);
      if (destIsCheck && destTableId) tablesToRecompute.add(destTableId);
      for (const tid of tablesToRecompute) {
        await recomputeTableStatus(tx, tid);
      }

      return { destinationId: destId, destinationKind: destination.kind, sourceDeleted };
    });

    res.json(result);
  } catch (error) {
    if (error instanceof Error) {
      const m = error.message;
      if (m === 'errors:tableChecks.sourceNotFound') return res.status(404).json({ error: t('errors:tableChecks.sourceNotFound') });
      if (m === 'errors:tableChecks.destinationNotFound') return res.status(404).json({ error: t('errors:tableChecks.destinationNotFound') });
      if (m === 'errors:tableChecks.duplicateTabName') return res.status(409).json({ error: t('errors:tableChecks.duplicateTabName') });
      if (m === 'errors:tableChecks.destinationIdRequired') return res.status(400).json({ error: t('errors:tableChecks.destinationIdRequired') });
      if (m === 'errors:tableChecks.conflict') return res.status(409).json({ error: t('errors:tableChecks.conflict') });
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.transferError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.transferFailed') });
  }
});

// PUT /api/table-checks/:id - Update a check's items/name (optimistic locking via version)
tableChecksRouter.put('/:id', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { name, items, version } = req.body;

    if (version === undefined || typeof version !== 'number' || version < 0) {
      return res.status(400).json({ error: t('errors:validation.invalidFormat') });
    }

    const validation = validateTableCheck({ name, items });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed'), details: validation.errors });
    }

    const updated = await db.$transaction(async (tx) => {
      const updateResult = await tx.tableCheck.updateMany({
        where: { id, version },
        data: {
          ...(name !== undefined && { name: name.trim() }),
          ...(items !== undefined && { items: items as unknown as Prisma.InputJsonValue }),
          version: { increment: 1 },
        },
      });

      if (updateResult.count === 0) {
        throw new Error('errors:tableChecks.conflict');
      }

      return await tx.tableCheck.findUnique({
        where: { id },
        include: { table: true },
      });
    });

    res.json(formatCheck(updated));
  } catch (error) {
    if (error instanceof Error && error.message === 'errors:tableChecks.conflict') {
      return res.status(409).json({ error: t('errors:tableChecks.conflict') });
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.updateFailed') });
  }
});

// PUT /api/table-checks/:id/request-bill - Mark a single check bill_requested;
// recomputes aggregate table status (table becomes bill_requested only when
// all its open checks have requested the bill).
tableChecksRouter.put('/:id/request-bill', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    const tableId = await db.$transaction(async (tx) => {
      const check = await tx.tableCheck.findUnique({
        where: { id },
        select: { id: true, tableId: true, status: true },
      });

      if (!check) {
        throw new Error('errors:tableChecks.notFound');
      }

      if (check.status !== CHECK_STATUS.OPEN) {
        throw new Error('errors:tableChecks.checkNotOpen');
      }

      await tx.tableCheck.update({
        where: { id },
        data: { status: CHECK_STATUS.BILL_REQUESTED },
      });

      await recomputeTableStatus(tx, check.tableId);

      return check.tableId;
    });

    logInfo(t('errors:tableChecks.log.billRequested'), {
      correlationId: (req as any).correlationId,
      checkId: id,
      tableId,
    });

    res.json({ message: t('errors:tableChecks.billRequested'), tableId });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'errors:tableChecks.notFound') {
        return res.status(404).json({ error: t('errors:tableChecks.notFound') });
      }
      if (error.message === 'errors:tableChecks.checkNotOpen') {
        return res.status(409).json({ error: t('errors:tableChecks.checkNotOpen') });
      }
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.billRequestError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.billRequestFailed') });
  }
});

// POST /api/table-checks/:id/items - Append items server-side.
// Same rationale as POST /api/tabs/:id/items: blind PUT /:id replaces race
// between terminals; append-inside-transaction is immune.
tableChecksRouter.post('/:id/items', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;
    const { items } = req.body as { items?: OrderItem[] };

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed') });
    }

    const validation = validateTableCheck({ items });
    if (!validation.isValid) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed'), details: validation.errors });
    }

    const updated = await db.$transaction(async (tx) => {
      // Same lost-update lock as /:id/pay (audit 4): an append racing a
      // concurrent pay/append must read post-lock state, not pre-lock.
      await tx.$queryRaw`SELECT id FROM table_checks WHERE id = ${id} AND "tenantId" = ${getTenantContext()} FOR UPDATE`;
      const check = await tx.tableCheck.findUnique({ where: { id } });
      if (!check) {
        throw new Error('errors:tableChecks.notFound');
      }

      const currentItems: OrderItem[] = safeJsonParse(check.items, [], { id: check.id, field: 'items' });
      mergeItems(currentItems, items);

      // A new round of drinks clears the bill_requested flag: appending to a
      // bill_requested check re-opens it.
      const status = check.status === CHECK_STATUS.BILL_REQUESTED ? CHECK_STATUS.OPEN : check.status;

      const updateResult = await tx.tableCheck.updateMany({
        where: { id },
        data: {
          items: currentItems as unknown as Prisma.InputJsonValue,
          ...(status !== check.status && { status }),
          version: { increment: 1 },
        },
      });
      if (updateResult.count === 0) {
        throw new Error('errors:tableChecks.conflict');
      }

      return await tx.tableCheck.findUnique({ where: { id }, include: { table: true } });
    });

    res.json(formatCheck(updated));
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'errors:tableChecks.notFound') {
        return res.status(404).json({ error: t('errors:tableChecks.notFound') });
      }
      if (error.message === 'errors:tableChecks.conflict') {
        return res.status(409).json({ error: t('errors:tableChecks.conflict') });
      }
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.updateFailed') });
  }
});

// POST /api/table-checks/:id/pay - Pay part (or all) of a table check.
// Mode A: items — pay exactly these items (quantities <= current).
// Mode B: amount — must equal the cent-exact total of the covered items;
//         the POST carries BOTH amount and the derived items; the server
//         validates sum(items) === amount and rejects otherwise (422).
// Everything (transaction, item decrement, payments append, status flip,
// recompute, version bump) runs in ONE db.$transaction.
tableChecksRouter.post('/:id/pay', authenticateToken, requireRole(['ADMIN', 'CASHIER']), async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const correlationId = (req as any).correlationId;

  try {
    const { id } = req.params;
    const { items, amount, method, idempotencyKey: rawIdempotencyKey, tip, issueReceipt } = req.body;

    // Same admin on/off switch process-payment enforces (audit 9): when the
    // payment modal may not issue documents, the pay route must not issue one
    // either — force 'none' whatever the client asked for.
    let allowReceiptFromPaymentModal = true;
    try {
      const settings = await db.settings.findFirst();
      allowReceiptFromPaymentModal = settings?.allowReceiptFromPaymentModal ?? true;
    } catch (_settingsError) {
      logError('Failed to fetch settings', { correlationId });
    }

    const idempotencyKey = validateIdempotencyKey(rawIdempotencyKey);
    if (!idempotencyKey) {
      return res.status(400).json({ error: 'idempotencyKey is required and must be a valid string (8-128 alphanumeric characters, hyphens, or underscores)' });
    }

    if (!method || typeof method !== 'string') {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed') });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed') });
    }

    const itemValidation = validateTableCheck({ items });
    if (!itemValidation.isValid) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed'), details: itemValidation.errors });
    }

    if (amount !== undefined && !isMoneyValid(amount)) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed') });
    }

    if (tip !== undefined && (!isMoneyValid(tip) || tip < 0)) {
      return res.status(400).json({ error: t('errors:tableChecks.validationFailed') });
    }

    const authenticatedUserId = req.user?.id;
    const authenticatedUserName = req.user?.username;
    if (!authenticatedUserId || !authenticatedUserName) {
      return res.status(401).json({ error: t('errors:transactions.userNotAuthenticated') });
    }

    // A P2002 inside the core (concurrent payment with the same
    // idempotencyKey) aborts THIS transaction, so the race is caught OUTSIDE
    // it: the core rethrows a typed IdempotentRaceError (only after
    // confirming a committed winner exists via the root client) and we replay
    // the winner here — same response shape as the PAID probe, no expiration
    // filter (an expired key still replays its original transaction, so a
    // partial-payment retry can never 500-loop the client into paying twice).
    let result;
    try {
      result = await db.$transaction(async (tx) => {
      // Serialize concurrent pays (audit 4): take the row lock FIRST so two
      // terminals paying the same check cannot both read the same open items;
      // everything below then sees the committed winner's state.
      await tx.$queryRaw`SELECT id FROM table_checks WHERE id = ${id} AND "tenantId" = ${getTenantContext()} FOR UPDATE`;
      const check = await tx.tableCheck.findUnique({ where: { id } });
      if (!check) {
        throw new PayCheckError(t('errors:tableChecks.notFound'), 404, 'NOT_FOUND');
      }
      if (check.status === CHECK_STATUS.PAID) {
        // Retry after a successful full payment (lost network response):
        // replay idempotently like process-payment instead of 409-ing the
        // client while the money was taken. Same lookup the core uses
        // (idempotencyKey + userId) minus the expiration window — an expired
        // key still replays its original transaction.
        const replay = await tx.transaction.findFirst({
          where: { idempotencyKey, userId: authenticatedUserId },
        });
        if (replay) {
          const updated = await tx.tableCheck.findUnique({ where: { id }, include: { table: true } });
          return replayPayResult(replay, updated);
        }
        throw new PayCheckError(t('errors:tableChecks.checkNotOpen'), 409, 'CHECK_NOT_OPEN');
      }

      const currentItems: OrderItem[] = safeJsonParse<OrderItem[]>(check.items, [], { id: check.id, field: 'items' });

      // Validate every requested item exists with sufficient quantity
      // (merge-by-id quantities). Requested quantities must be <= current.
      for (const requested of items as OrderItem[]) {
        const current = currentItems.find(i => i.id === requested.id);
        if (!current || requested.quantity > current.quantity) {
          throw new PayCheckError(
            `Insufficient quantity for item ${requested.name}`,
            409,
            'ITEM_QUANTITY'
          );
        }
      }

      // Cent-exact money validation: sum(items) must equal amount exactly.
      // Amount mode MUST carry its derived items; items mode gets amount from
      // the items' prices themselves.
      let itemsTotal = 0;
      for (const item of items as OrderItem[]) {
        itemsTotal = addMoney(itemsTotal, roundMoney(item.price * item.quantity));
      }
      const declaredAmount = amount !== undefined ? roundMoney(amount) : itemsTotal;
      if (itemsTotal !== declaredAmount) {
        throw new PayCheckError(
          `Amount mismatch: items total ${itemsTotal}, declared ${declaredAmount}`,
          422,
          'AMOUNT_MISMATCH'
        );
      }

      // Fiscal transaction via the shared core (same math as process-payment).
      // externalTx: the core runs on THIS transaction so the fiscal
      // transaction + stock decrement commit atomically with the check
      // update — otherwise a failure after the core's own commit would leave
      // stock deducted with the check still listing the paid items.
      // Document issuance is deferred: issueTransactionDocuments runs below,
      // after this transaction commits.
      const core = await createTransactionCore({
        externalTx: tx,
        items: items as OrderItem[],
        subtotal: declaredAmount,
        tax: 0,
        // The declared amounts are NOT an independent client tax computation —
        // they are the gross line sums of the same stored check items the core
        // recomputes from — so the client ±0.01 subtotal/tax comparisons are
        // skipped (they 422 every taxed payment in exclusive/inclusive mode).
        // All other validations (rate units, quantity, stock) still run and the
        // core's canonical computed totals remain authoritative for storage.
        // Exclusive mode note: the stored total = net + VAT = declaredAmount +
        // VAT, which legitimately exceeds the amount the customer hands over
        // for these gross-priced lines (inclusive/none converge to
        // declaredAmount). The frontend (TableCheckContext) uses only
        // result.order — it never echoes transaction.total — so the split
        // payment UI keeps charging the gross sum.
        skipTotalsValidation: true,
        tip: tip || 0,
        paymentMethod: method,
        tillId: check.tillId ?? 0,
        tillName: check.tillName ?? '',
        idempotencyKey,
        userId: authenticatedUserId,
        userName: authenticatedUserName,
        documentChoice: issueReceipt === false || !allowReceiptFromPaymentModal ? 'none' : 'receipt',
        ipAddress: req.ip || null,
        userAgent: (req.headers['user-agent'] as string) || null,
        correlationId,
      });

      if (!core.isDuplicate) {
        // Decrement covered quantities from the order.
        const remaining = decrementItems(currentItems, items as OrderItem[]);

        // Append TableCheckPayment.
        const payment: TableCheckPayment = {
          id: randomUUID(),
          amount: declaredAmount,
          method,
          items: items as OrderItem[],
          createdAt: new Date().toISOString(),
          transactionId: core.transaction.id,
        };
        const priorPayments: TableCheckPayment[] = Array.isArray(check.payments) ? (check.payments as unknown as TableCheckPayment[]) : [];

        const fullyPaid = remaining.length === 0;
        await tx.tableCheck.update({
          where: { id },
          data: {
            items: remaining as unknown as Prisma.InputJsonValue,
            payments: [...priorPayments, payment] as unknown as Prisma.InputJsonValue,
            status: fullyPaid ? CHECK_STATUS.PAID : check.status,
            version: { increment: 1 },
          },
        });

        await recomputeTableStatus(tx, check.tableId);
      }

      const updated = await tx.tableCheck.findUnique({ where: { id }, include: { table: true } });
      return { core, updated };
      });
    } catch (error) {
      if (error instanceof IdempotentRaceError) {
        // Winner is committed; replay it outside the aborted transaction.
        const replay = await db.transaction.findFirst({
          where: { idempotencyKey: error.idempotencyKey, userId: error.userId },
        });
        if (!replay) throw error; // core only rethrows after confirming a winner
        logInfo('Idempotent race replay after P2002 in pay transaction', {
          correlationId,
          idempotencyKey: error.idempotencyKey,
          transactionId: replay.id,
          userId: error.userId,
        });
        const updated = await db.tableCheck.findUnique({ where: { id }, include: { table: true } });
        result = replayPayResult(replay, updated);
      } else {
        throw error;
      }
    }

    const { core, updated } = result;
    if (!updated) {
      return res.status(404).json({ error: t('errors:tableChecks.notFound') });
    }

    // PAYMENT_PROCESSED audit fires AFTER this $transaction resolves: the
    // core skipped it (externalTx) precisely because its writes were still
    // uncommitted — logging inside would claim a payment a rollback erases.
    // Covers both the new-payment path and the IdempotentRaceError replay.
    logPaymentEvent('PROCESSED', Number(core.transaction.total), 'EUR', true, {
      orderId: core.transaction.id,
      paymentMethod: method,
      itemCount: (items as OrderItem[]).length,
      correlationId,
      idempotentReplay: core.isDuplicate || undefined,
    });

    // The core ran on our transaction, so it deferred document issuance until
    // after the atomic commit — issue now (best-effort, same contract as
    // process-payment: failures surface as documentError, payment stands).
    const documentChoice: 'receipt' | 'none' = issueReceipt === false ? 'none' : 'receipt';
    let receipt = core.receipt;
    let invoice = core.invoice;
    let documentError = core.documentError;
    if (documentChoice !== 'none') {
      ({ receipt, invoice, documentError } = await issueTransactionDocuments({
        transaction: core.transaction,
        isDuplicate: core.isDuplicate,
        documentChoice,
        userId: authenticatedUserId,
        correlationId,
      }));
    }

    res.status(200).json({
      transaction: {
        ...core.transaction,
        subtotal: Number(core.transaction.subtotal),
        tax: Number(core.transaction.tax),
        tip: Number(core.transaction.tip),
        total: Number(core.transaction.total),
        discount: Number(core.transaction.discount),
      },
      order: formatCheck(updated),
      receipt,
      invoice,
      documentError,
      _meta: core.isDuplicate ? { idempotent: true } : undefined,
    });
  } catch (error) {
    if (error instanceof PayCheckError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    if (error instanceof TransactionError) {
      // Propagate the core's money/stock validation failures as client errors
      if (error.code === 'SUBTOTAL_MISMATCH' || error.code === 'TAX_MISMATCH') {
        return res.status(422).json({ error: error.message, code: 'AMOUNT_MISMATCH' });
      }
      if (error.code === 'PRICE_MISMATCH' || error.code === 'INVALID_QUANTITY' ||
          error.code === 'INSUFFICIENT_STOCK' || error.code === 'STOCK_NOT_FOUND' ||
          error.code === 'INVALID_TAX_RATE' || error.code === 'NEGATIVE_TIP') {
        return res.status(400).json({ error: error.message, code: error.code });
      }
      if (error.code === 'CONFLICT') {
        return res.status(409).json({ error: error.message, code: error.code });
      }
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.payFailed'), {
      correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.payFailed') });
  }
});

// DELETE /api/table-checks/:id - Close/delete a check (admin only for safety,
// since a check may still hold items). Recomputes aggregate table status:
// removing the last open check frees the table.
tableChecksRouter.delete('/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { id } = req.params;

    await db.$transaction(async (tx) => {
      const check = await tx.tableCheck.findUnique({
        where: { id },
        select: { id: true, tableId: true },
      });

      if (!check) {
        throw new Error('errors:tableChecks.notFound');
      }

      await tx.tableCheck.delete({ where: { id } });

      await recomputeTableStatus(tx, check.tableId);
    });

    res.status(204).send();
  } catch (error) {
    if (error instanceof Error && error.message === 'errors:tableChecks.notFound') {
      return res.status(404).json({ error: t('errors:tableChecks.notFound') });
    }
    logError(error instanceof Error ? error : t('errors:tableChecks.log.deleteError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:tableChecks.deleteFailed') });
  }
});

export default tableChecksRouter;
