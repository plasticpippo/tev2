import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// public/sw.js is a plain service worker (no module exports) — assert on source.
// vitest always runs from frontend/, so cwd-relative is deterministic here.
const swSource = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf-8');

describe('sw.js precache list', () => {
  it('filters admin-host paths out of the precache list (masked on tenant host, install would fail)', () => {
    // comments may legitimately mention admin masking — assert the actual
    // runtime guards, not the absence of the word in the source.
    expect(swSource).toContain("u !== '/admin.html'");
    expect(swSource).toContain("!u.startsWith('/assets/admin-')");
  });
});
