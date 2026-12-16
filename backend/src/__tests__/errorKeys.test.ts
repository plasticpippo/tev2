// Guard (QA B8): backend error keys must use the `errors:` namespace prefix.
// A dotted t('errors.x.y') is looked up in the default 'common' namespace,
// misses, and the API answers with the raw key string. Every collected key
// must also exist in BOTH locale files.
// Reference walker: scratch/adminqa/check-error-keys.js
import * as fs from 'fs';
import * as path from 'path';

// Repo root: backend/src/__tests__ → up three levels.
const ROOT = path.resolve(__dirname, '../../..');
const SRC = path.join(ROOT, 'backend', 'src');
const BACKEND = path.join(ROOT, 'backend');

// Every handler uses the colon form; add a file here only while it is mid-edit
// by another agent, and remove it again once converted.
const DOTTED_ALLOWLIST: string[] = [];

const DOTTED_RE = /\bt\(\s*'(errors[.])[A-Za-z0-9_.]+'/g;
const COLON_RE = /\bt\(\s*'errors:([A-Za-z0-9_.]+)'/g;
// Bare dotted key (no explicit namespace): looked up in the default 'common' namespace.
const BARE_RE = /\bt\(\s*'([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)'/g;

const get = (o: unknown, p: string): unknown =>
  p.split('.').reduce<any>((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== '__tests__') walk(p, out);
    } else if (p.endsWith('.ts')) {
      out.push(p);
    }
  }
  return out;
}

describe('backend error i18n keys (QA B8)', () => {
  const files = walk(SRC);
  const rel = (f: string) => path.relative(BACKEND, f);

  it("no source file uses the dotted t('errors.x') form", () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (DOTTED_ALLOWLIST.some((a) => rel(f).includes(a))) continue;
      const m = fs.readFileSync(f, 'utf8').match(DOTTED_RE);
      if (m) offenders.push(`${rel(f)}: ${m.join(', ')}`);
    }
    expect(offenders).toEqual([]);
  });

  it.each(['en', 'it'])("every t('errors:...') key resolves in %s/errors.json", (lng) => {
    const errors = JSON.parse(
      fs.readFileSync(path.join(BACKEND, 'locales', lng, 'errors.json'), 'utf8')
    );
    const missing: string[] = [];
    for (const f of files) {
      const txt = fs.readFileSync(f, 'utf8');
      let m: RegExpExecArray | null;
      COLON_RE.lastIndex = 0;
      while ((m = COLON_RE.exec(txt))) {
        if (get(errors, m[1]) === undefined) missing.push(`${m[1]} (${rel(f)})`);
      }
    }
    expect(missing).toEqual([]);
  });

  // Guard (QA B8, bare keys): a dotted t('a.b') without a namespace is looked up in
  // the default 'common' namespace, misses, and the API echoes the raw key to users.
  // Every such key must exist in BOTH common.json locale files.
  it.each(['en', 'it'])("every bare t('a.b') key used in backend/src resolves in %s/common.json", (lng) => {
    const common = JSON.parse(
      fs.readFileSync(path.join(BACKEND, 'locales', lng, 'common.json'), 'utf8')
    );
    const missing: string[] = [];
    for (const f of files) {
      const txt = fs.readFileSync(f, 'utf8');
      let m: RegExpExecArray | null;
      BARE_RE.lastIndex = 0;
      while ((m = BARE_RE.exec(txt))) {
        const key = m[1];
        if (key.includes(':')) continue;
        if (get(common, key) === undefined) missing.push(`${key} (${rel(f)})`);
      }
    }
    expect(missing).toEqual([]);
  });
});
