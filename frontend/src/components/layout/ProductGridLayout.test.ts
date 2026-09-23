import { describe, it, expect } from 'vitest';
import { computeTempPositions, findFirstFreeCell } from './ProductGridLayout';

describe('computeTempPositions', () => {
  it('empty grid → row-major from (1,1)', () => {
    const result = computeTempPositions([10, 11, 12], [], 4);
    expect(result.get(10)).toEqual({ gridColumn: 1, gridRow: 1 });
    expect(result.get(11)).toEqual({ gridColumn: 2, gridRow: 1 });
    expect(result.get(12)).toEqual({ gridColumn: 3, gridRow: 1 });
  });

  it('hole at (2,1) is refilled, occupied cells skipped', () => {
    const positions = [
      { variantId: 1, gridColumn: 1, gridRow: 1 },
      { variantId: 2, gridColumn: 3, gridRow: 1 },
    ];
    const result = computeTempPositions([10, 11], positions, 4);
    expect(result.get(10)).toEqual({ gridColumn: 2, gridRow: 1 }); // hole
    expect(result.get(11)).toEqual({ gridColumn: 4, gridRow: 1 }); // next free
  });

  it('existing positions preserved (not reassigned)', () => {
    const positions = [
      { variantId: 1, gridColumn: 1, gridRow: 1 },
      { variantId: 2, gridColumn: 2, gridRow: 1 },
    ];
    const result = computeTempPositions([10], positions, 4);
    expect(result.size).toBe(1);
    expect(result.get(10)).toEqual({ gridColumn: 3, gridRow: 1 });
  });
});

describe('findFirstFreeCell', () => {
  it('finds first free cell row-major', () => {
    expect(findFirstFreeCell([], 4)).toEqual({ gridColumn: 1, gridRow: 1 });
    expect(
      findFirstFreeCell(
        [
          { gridColumn: 1, gridRow: 1 },
          { gridColumn: 2, gridRow: 1 },
        ],
        4
      )
    ).toEqual({ gridColumn: 3, gridRow: 1 });
  });
});
