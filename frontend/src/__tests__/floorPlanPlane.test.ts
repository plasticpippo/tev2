import { describe, it, expect } from 'vitest';
import {
  PLANE_WIDTH,
  PLANE_HEIGHT_DEFAULT,
  planeHeightForImage,
  planeFitScale,
  screenToPlane,
  rectsOverlap,
  PlaneRect,
} from '../../utils/floorPlanPlane';

describe('floorPlanPlane', () => {
  it('exposes the fixed plane dimensions', () => {
    expect(PLANE_WIDTH).toBe(1600);
    expect(PLANE_HEIGHT_DEFAULT).toBe(900);
  });

  it('derives the plane height from the image aspect ratio', () => {
    expect(planeHeightForImage(3200, 1800)).toBe(900);
    expect(planeHeightForImage(800, 600)).toBe(1200); // 1600 * 600 / 800
  });

  it('falls back to the default height for a degenerate image', () => {
    expect(planeHeightForImage(0, 0)).toBe(PLANE_HEIGHT_DEFAULT);
  });

  it('computes the fit scale as the smaller ratio (letterboxed, never cropped)', () => {
    expect(planeFitScale(800, 450, 900)).toBe(0.5);   // both axes constrain equally
    expect(planeFitScale(1600, 450, 900)).toBe(0.5);  // height constrains
    expect(planeFitScale(320, 900, 900)).toBe(0.2);   // width constrains
  });

  it('returns a safe scale before the box is measured (jsdom/first paint)', () => {
    expect(planeFitScale(0, 0, 900)).toBe(1);
  });

  it('converts screen px to plane px by dividing by the scale', () => {
    expect(screenToPlane(100, 0.5)).toBe(200); // 100 screen px at s=0.5 = 200 plane px
    expect(screenToPlane(47, 1)).toBe(47);
  });

  describe('rectsOverlap (bug 038)', () => {
    const rect = (x: number, y: number, width: number, height: number): PlaneRect => ({ x, y, width, height });

    it('reports a strictly positive intersection as overlap', () => {
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(40, 0, 80, 80))).toBe(true);      // 50% x-overlap
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(0, 0, 80, 80))).toBe(true);       // identical
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(40, 40, 80, 80))).toBe(true);     // corner overlap
      expect(rectsOverlap(rect(0, 0, 100, 100), rect(10, 10, 20, 20))).toBe(true);   // containment
    });

    it('does not count touching edges as overlap (zero shared area)', () => {
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(80, 0, 80, 80))).toBe(false);     // side by side
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(0, 80, 80, 80))).toBe(false);     // stacked
    });

    it('is false when separated on a single axis', () => {
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(200, 0, 80, 80))).toBe(false);    // x only
      expect(rectsOverlap(rect(0, 0, 80, 80), rect(0, 200, 80, 80))).toBe(false);    // y only
    });

    it('is symmetric', () => {
      const a = rect(0, 0, 80, 80);
      const b = rect(40, 40, 80, 80);
      expect(rectsOverlap(a, b)).toBe(rectsOverlap(b, a));
    });
  });
});
