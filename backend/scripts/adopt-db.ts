#!/usr/bin/env node
/**
 * Codemod: rewrite direct prisma imports in backend/src/{services,handlers}
 * to the tenant-scoped `db` client (backend/src/db.ts).
 *
 *   import { prisma } from '../prisma';   ->  import { db } from '../db';
 *   import { prisma } from './prisma';    ->  import { db } from './db';
 *   import { prisma } from '../../prisma' ->  import { db } from '../../db';
 *
 * Then rewrites `prisma.` usage to `db.` within those files. Idempotent.
 * Usage: node scripts/adopt-db.ts
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');
const DIRS = ['services', 'handlers'];
const SKIP = new Set(['prisma.ts', 'db.ts', 'tenantService.ts']);

let changed = 0;
for (const dir of DIRS) {
  const abs = path.join(ROOT, dir);
  for (const f of fs.readdirSync(abs)) {
    if (!f.endsWith('.ts') || SKIP.has(f)) continue;
    const file = path.join(abs, f);
    let src = fs.readFileSync(file, 'utf8');
    const before = src;

    // import line (default + named forms, any relative depth)
    src = src.replace(
      /import \{ prisma \} from '(\.\.\/)+prisma';/g,
      (m, dots) => `import { db } from '${dots}db';`
    );
    // default-form import if any
    src = src.replace(
      /import prisma from '(\.\.\/)+prisma';/g,
      (m, dots) => `import db from '${dots}db';`
    );
    // usage
    src = src.replace(/\bprisma\./g, 'db.');
    // $transaction variable names like `prisma.$transaction` already covered above

    if (src !== before) {
      fs.writeFileSync(file, src);
      changed++;
      console.log('rewrote', path.relative(ROOT, file));
    }
  }
}
console.log(`done: ${changed} file(s) changed`);
