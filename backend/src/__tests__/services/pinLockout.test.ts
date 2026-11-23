import {
  isPinLocked,
  recordPinFailure,
  resetPinFailures,
} from '../../services/pinLockout';

describe('pinLockout', () => {
  let nowSpy: jest.SpyInstance;

  beforeEach(() => {
    nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000_000);
    resetPinFailures(10, 2);
  });

  afterEach(() => {
    nowSpy.mockRestore();
    resetPinFailures(10, 2);
  });

  test('4 failures within window → not locked; 5th → locked', () => {
    for (let i = 0; i < 4; i++) recordPinFailure(10, 2);
    expect(isPinLocked(10, 2)).toBe(false);
    recordPinFailure(10, 2);
    expect(isPinLocked(10, 2)).toBe(true);
    // Lock is per account, not global.
    expect(isPinLocked(11, 2)).toBe(false);
    expect(isPinLocked(10, 3)).toBe(false);
  });

  test('success resets the failure counter', () => {
    for (let i = 0; i < 4; i++) recordPinFailure(10, 2);
    resetPinFailures(10, 2);
    // 4 more failures after a reset still don't lock.
    for (let i = 0; i < 4; i++) recordPinFailure(10, 2);
    expect(isPinLocked(10, 2)).toBe(false);
  });

  test('failures outside the 15 min window don\'t accumulate; lock expires', () => {
    for (let i = 0; i < 4; i++) recordPinFailure(10, 2);
    // > 15 min since the first failure: counter restarts.
    nowSpy.mockReturnValue(1_000_000 + 16 * 60 * 1000);
    expect(isPinLocked(10, 2)).toBe(false);
    for (let i = 0; i < 4; i++) recordPinFailure(10, 2);
    expect(isPinLocked(10, 2)).toBe(false);
    // 5th failure locks for 5 min.
    recordPinFailure(10, 2);
    expect(isPinLocked(10, 2)).toBe(true);
    // 6 min later the lock has expired.
    nowSpy.mockReturnValue(1_000_000 + 16 * 60 * 1000 + 6 * 60 * 1000);
    expect(isPinLocked(10, 2)).toBe(false);
  });
});
