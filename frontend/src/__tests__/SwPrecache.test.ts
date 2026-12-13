import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// public/sw.js is a plain service worker (no module exports) — assert on source.
// vitest always runs from frontend/, so cwd-relative is deterministic here.
const swSource = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf-8');

describe('sw.js precache list', () => {
  it('does not reference admin paths (masked on tenant host, install would fail)', () => {
    expect(swSource).not.toMatch(/admin/i);
  });
});
