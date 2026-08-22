/**
 * Consolidated table status constants and transitions.
 * These definitions should be used throughout the codebase for consistency.
 */

export const TABLE_STATUS = {
  AVAILABLE: 'available',
  OCCUPIED: 'occupied',
  RESERVED: 'reserved',
  UNAVAILABLE: 'unavailable',
  BILL_REQUESTED: 'bill_requested'
} as const;

export type TableStatus = typeof TABLE_STATUS[keyof typeof TABLE_STATUS];

// Per-check lifecycle. A check is "open" while being served; "bill_requested"
// once the guest asks for the bill; "paid" when settled and closed.
export const CHECK_STATUS = {
  OPEN: 'open',
  BILL_REQUESTED: 'bill_requested',
  PAID: 'paid'
} as const;

export type CheckStatus = typeof CHECK_STATUS[keyof typeof CHECK_STATUS];

// Checks that still count as occupying a table (paid checks are closed and
// excluded from the aggregate).
const OCCUPYING_CHECK_STATUSES: CheckStatus[] = [
  CHECK_STATUS.OPEN,
  CHECK_STATUS.BILL_REQUESTED,
];

/**
 * Aggregate a table's status from its checks, given the current set of
 * (non-paid) check statuses on that table. Rules:
 *   - no open/bill_requested checks -> available
 *   - >=1 open check and all open                    -> occupied
 *   - >=1 occupying check and ALL of them bill_requested -> bill_requested
 *
 * Returns null when the table's current status does not need to change.
 */
export function aggregateTableStatus(checkStatuses: CheckStatus[]): TableStatus | null {
  const occupying = checkStatuses.filter(s => OCCUPYING_CHECK_STATUSES.includes(s));

  if (occupying.length === 0) {
    return TABLE_STATUS.AVAILABLE;
  }
  const allBillRequested = occupying.every(s => s === CHECK_STATUS.BILL_REQUESTED);
  return allBillRequested ? TABLE_STATUS.BILL_REQUESTED : TABLE_STATUS.OCCUPIED;
}

/**
 * Recompute and persist a table's aggregate status based on its current checks.
 * Must run inside a prisma $transaction (tx) so the check changes that prompted
 * the recompute are committed atomically with the status update.
 *
 * Semantics (manual statuses are sticky where it makes sense):
 *   - occupying checks always win: the aggregate (occupied / bill_requested)
 *     overwrites any manual status while guests are seated;
 *   - `unavailable` (out of service) survives the table emptying;
 *   - `reserved` holds only a check-free table: seating guests consumes it, so
 *     when the last check closes the table returns to `available`.
 *
 * NOTE: paid checks are closed and intentionally excluded.
 */
export async function recomputeTableStatus(tx: any, tableId: string): Promise<void> {
  const checks = await tx.tableCheck.findMany({
    where: { tableId },
    select: { status: true },
  });

  const aggregate = aggregateTableStatus(checks.map((c: { status: string }) => c.status as CheckStatus));
  if (!aggregate) {
    return; // no aggregate to derive (should not happen today)
  }

  const table = await tx.table.findUnique({
    where: { id: tableId },
    select: { status: true },
  });

  if (!table) {
    throw new Error('Table not found');
  }

  let desired: TableStatus;
  if (aggregate !== TABLE_STATUS.AVAILABLE) {
    desired = aggregate;                      // occupied / bill_requested win
  } else if (table.status === TABLE_STATUS.UNAVAILABLE) {
    desired = TABLE_STATUS.UNAVAILABLE;       // out of service is sticky
  } else {
    desired = TABLE_STATUS.AVAILABLE;         // frees reserved tables too
  }

  if (table.status !== desired) {
    await tx.table.update({
      where: { id: tableId },
      data: { status: desired },
    });
  }
}

// Valid table status transitions (used for manual/admin status changes,
// e.g. reserving or taking a table out of service).
export const TABLE_STATUS_TRANSITIONS: Record<TableStatus, TableStatus[]> = {
  [TABLE_STATUS.AVAILABLE]: [TABLE_STATUS.OCCUPIED, TABLE_STATUS.RESERVED, TABLE_STATUS.UNAVAILABLE],
  [TABLE_STATUS.OCCUPIED]: [TABLE_STATUS.AVAILABLE, TABLE_STATUS.BILL_REQUESTED],
  [TABLE_STATUS.BILL_REQUESTED]: [TABLE_STATUS.AVAILABLE, TABLE_STATUS.OCCUPIED],
  [TABLE_STATUS.RESERVED]: [TABLE_STATUS.OCCUPIED, TABLE_STATUS.AVAILABLE, TABLE_STATUS.UNAVAILABLE],
  [TABLE_STATUS.UNAVAILABLE]: [TABLE_STATUS.AVAILABLE]
};

// Helper function to check if a status transition is valid
export function isValidStatusTransition(
  currentStatus: string,
  newStatus: string
): boolean {
  const allowedTransitions = TABLE_STATUS_TRANSITIONS[currentStatus as TableStatus];
  return allowedTransitions?.includes(newStatus as TableStatus) ?? false;
}
