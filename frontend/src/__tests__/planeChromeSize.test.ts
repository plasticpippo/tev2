import { describe, it, expect } from 'vitest';
import { planeChromeSize } from '../../utils/floorPlanPlane';

// bug 035: canvas chrome (labels, resize handle) must stay readable/touchable
// at any plane fit scale — tall background planes scale to ~0.195.
describe('planeChromeSize', () => {
  it('inflates plane px so the effective screen size meets the minimum', () => {
    expect(planeChromeSize(14, 12, 0.195)).toBe(62); // ceil(12 / 0.195)
    expect(planeChromeSize(14, 12, 0.462)).toBe(26); // ceil(12 / 0.462)
    expect(planeChromeSize(20, 28, 0.462)).toBe(61); // ceil(28 / 0.462)
  });

  it('never shrinks below the base plane size', () => {
    expect(planeChromeSize(20, 12, 1)).toBe(20);
    expect(planeChromeSize(14, 12, 2)).toBe(14);
  });

  it('guards against a zero scale (unmeasured wrapper)', () => {
    expect(planeChromeSize(14, 12, 0)).toBe(14);
  });
});
