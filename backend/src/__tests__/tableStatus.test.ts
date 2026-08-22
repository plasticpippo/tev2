import {
  TABLE_STATUS,
  CHECK_STATUS,
  TABLE_STATUS_TRANSITIONS,
  aggregateTableStatus,
  recomputeTableStatus,
} from '../utils/tableStatus';

// Minimal in-memory stand-in for a prisma transaction client. It backs
// recomputeTableStatus with just the three model calls it makes.
function makeFakeTx(opts: {
  tableStatus: string;
  checks: { status: string }[];
}) {
  const state = { tableStatus: opts.tableStatus };
  const updates: { id: string; status: string }[] = [];

  return {
    state,
    updates,
    tableCheck: {
      findMany: async ({ where }: { where: { tableId: string } }) => opts.checks,
    },
    table: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        state.tableStatus ? { status: state.tableStatus } : null,
      update: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        updates.push({ id: where.id, status: data.status });
        state.tableStatus = data.status;
      },
    },
  };
}

describe('aggregateTableStatus', () => {
  it('returns available when there are no occupying checks', () => {
    expect(aggregateTableStatus([])).toBe(TABLE_STATUS.AVAILABLE);
    expect(aggregateTableStatus([CHECK_STATUS.PAID, CHECK_STATUS.PAID])).toBe(TABLE_STATUS.AVAILABLE);
  });

  it('returns occupied when at least one check is open', () => {
    expect(aggregateTableStatus([CHECK_STATUS.OPEN])).toBe(TABLE_STATUS.OCCUPIED);
    expect(aggregateTableStatus([CHECK_STATUS.OPEN, CHECK_STATUS.BILL_REQUESTED])).toBe(TABLE_STATUS.OCCUPIED);
    expect(aggregateTableStatus([CHECK_STATUS.OPEN, CHECK_STATUS.PAID])).toBe(TABLE_STATUS.OCCUPIED);
  });

  it('returns bill_requested only when ALL occupying checks requested the bill', () => {
    expect(aggregateTableStatus([CHECK_STATUS.BILL_REQUESTED])).toBe(TABLE_STATUS.BILL_REQUESTED);
    expect(aggregateTableStatus([CHECK_STATUS.BILL_REQUESTED, CHECK_STATUS.BILL_REQUESTED]))
      .toBe(TABLE_STATUS.BILL_REQUESTED);
    expect(aggregateTableStatus([CHECK_STATUS.BILL_REQUESTED, CHECK_STATUS.OPEN]))
      .toBe(TABLE_STATUS.OCCUPIED);
  });
});

describe('recomputeTableStatus stickiness', () => {
  const tableId = 'table-1';

  it('occupying checks always win over manual statuses', async () => {
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.RESERVED, checks: [{ status: CHECK_STATUS.OPEN }] });
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.OCCUPIED);

    const tx2 = makeFakeTx({ tableStatus: TABLE_STATUS.UNAVAILABLE, checks: [{ status: CHECK_STATUS.BILL_REQUESTED }] });
    await recomputeTableStatus(tx2, tableId);
    expect(tx2.state.tableStatus).toBe(TABLE_STATUS.BILL_REQUESTED);
  });

  it('reserved is consumed by seating: paying the last check frees the table', async () => {
    // reserved + open a check -> occupied
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.RESERVED, checks: [{ status: CHECK_STATUS.OPEN }] });
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.OCCUPIED);

    // pay it -> available (NOT back to reserved)
    tx.tableCheck.findMany = async () => [{ status: CHECK_STATUS.PAID }];
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.AVAILABLE);
  });

  it('unavailable is sticky: it survives the table emptying', async () => {
    // Out of service + nothing seated: recompute (e.g. triggered by some
    // other event) must not silently free the table.
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.UNAVAILABLE, checks: [] });
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.UNAVAILABLE);

    // Even paid (closed) checks left over on it don't free it.
    tx.tableCheck.findMany = async () => [{ status: CHECK_STATUS.PAID }];
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.UNAVAILABLE);
  });

  it('a check force-opened on an unavailable table consumes the flag when paid', async () => {
    // Unreachable via the UI (the floor plan offers no "Start order" on
    // out-of-service tables and the manual-status endpoint refuses changes
    // while checks exist), but documents the behavior for direct API calls:
    // checks win while seated, and the last payment frees the table.
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.UNAVAILABLE, checks: [{ status: CHECK_STATUS.OPEN }] });
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.OCCUPIED);

    tx.tableCheck.findMany = async () => [{ status: CHECK_STATUS.PAID }];
    await recomputeTableStatus(tx, tableId);
    expect(tx.state.tableStatus).toBe(TABLE_STATUS.AVAILABLE);
  });

  it('two checks, one bill_requested -> occupied; both bill_requested -> bill_requested', async () => {
    const mixed = makeFakeTx({
      tableStatus: TABLE_STATUS.OCCUPIED,
      checks: [{ status: CHECK_STATUS.OPEN }, { status: CHECK_STATUS.BILL_REQUESTED }],
    });
    await recomputeTableStatus(mixed, tableId);
    expect(mixed.state.tableStatus).toBe(TABLE_STATUS.OCCUPIED);

    const allBilled = makeFakeTx({
      tableStatus: TABLE_STATUS.OCCUPIED,
      checks: [{ status: CHECK_STATUS.BILL_REQUESTED }, { status: CHECK_STATUS.BILL_REQUESTED }],
    });
    await recomputeTableStatus(allBilled, tableId);
    expect(allBilled.state.tableStatus).toBe(TABLE_STATUS.BILL_REQUESTED);
  });

  it('does not write when the desired status equals the current one', async () => {
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.AVAILABLE, checks: [] });
    await recomputeTableStatus(tx, tableId);
    expect(tx.updates).toHaveLength(0);
  });

  it('throws when the table does not exist', async () => {
    const tx = makeFakeTx({ tableStatus: TABLE_STATUS.AVAILABLE, checks: [] });
    tx.table.findUnique = async () => null;
    await expect(recomputeTableStatus(tx, tableId)).rejects.toThrow('Table not found');
  });
});

describe('manual status transitions', () => {
  it('allows taking a reserved table out of service and back', () => {
    expect(TABLE_STATUS_TRANSITIONS[TABLE_STATUS.RESERVED]).toContain(TABLE_STATUS.UNAVAILABLE);
    expect(TABLE_STATUS_TRANSITIONS[TABLE_STATUS.UNAVAILABLE]).toContain(TABLE_STATUS.AVAILABLE);
  });
});
