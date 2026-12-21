// Fixed virtual plane for table layouts. Tables are stored in plane px; every
// screen renders the whole plane scaled to fit its available box, so placement
// is identical on every device and a background image lines up with the grid.
export const PLANE_WIDTH = 1600;
export const PLANE_HEIGHT_DEFAULT = 900;

// Plane height that matches an image's natural aspect ratio at PLANE_WIDTH.
export const planeHeightForImage = (naturalWidth: number, naturalHeight: number): number => {
  if (naturalWidth > 0 && naturalHeight > 0) {
    return Math.round((PLANE_WIDTH * naturalHeight) / naturalWidth);
  }
  return PLANE_HEIGHT_DEFAULT;
};

// Uniform fit scale: the largest size that fits the available box in both
// dimensions (letterboxed, never cropped). Unmeasured box (0px, e.g. jsdom or
// first paint) yields 1 so math stays finite until real sizes arrive.
export const planeFitScale = (availWidth: number, availHeight: number, planeHeight: number): number => {
  if (availWidth <= 0 || availHeight <= 0 || planeHeight <= 0) return 1;
  return Math.min(availWidth / PLANE_WIDTH, availHeight / planeHeight);
};

// Plane rects (x/y/width/height) used by both the layout editor and the
// table form. Width/height are the stored plane extents.
export interface PlaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Bug 038: axis-aligned overlap test. Touching edges share no area, so only a
// strictly positive intersection counts (>= would flag tables that merely abut).
export const rectsOverlap = (a: PlaneRect, b: PlaneRect): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x &&
  a.y < b.y + b.height && a.y + a.height > b.y;

// Pointer deltas happen on the scaled plane; storage is unscaled plane px.
export const screenToPlane = (screenDelta: number, scale: number): number => screenDelta / scale;

// Counter-scale helper (bug 035): plane-sized UI chrome — tile labels, resize
// handles — needs a minimum effective size on screen at any fit scale, while
// plane content (tiles) stays scaled. Returns plane px.
export const planeChromeSize = (basePlanePx: number, minScreenPx: number, scale: number): number =>
  Math.max(basePlanePx, Math.ceil(minScreenPx / (scale > 0 ? scale : 1)));
