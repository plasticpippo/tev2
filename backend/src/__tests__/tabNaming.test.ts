import { generateNextTabName } from '../utils/tabNaming';

// In-memory stand-in for the prisma tx used by generateNextTabName.
function makeFakeTx(names: string[]) {
  return {
    tab: {
      findMany: async () => names.map(name => ({ name })),
    },
  };
}

describe('generateNextTabName', () => {
  it('returns Tab 1 when no tabs exist', async () => {
    await expect(generateNextTabName(makeFakeTx([]))).resolves.toBe('Tab 1');
  });

  it('returns the next free number', async () => {
    await expect(generateNextTabName(makeFakeTx(['Tab 1', 'Tab 2']))).resolves.toBe('Tab 3');
  });

  it('skips numbers already taken (case-insensitive, whitespace-tolerant)', async () => {
    await expect(generateNextTabName(makeFakeTx(['Tab 1', 'tab 2', ' Tab 3 ']))).resolves.toBe('Tab 4');
  });

  it('starts from the tab count even when some tabs have custom names', async () => {
    // The scan starts at existing.length + 1 and only skips collisions, so
    // custom-named tabs push the next generated number up.
    await expect(generateNextTabName(makeFakeTx(['Tab 1', 'Tab 2', 'Terrace']))).resolves.toBe('Tab 4');
  });
});
