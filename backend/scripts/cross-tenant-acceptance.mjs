#!/usr/bin/env node
/**
 * Phase 3 cross-tenant HTTP acceptance test (cloud multi-tenancy).
 *
 * Prereqs: backend running with CLOUD_MODE=1 against the mt-schema DB,
 * seeded via scripts/seed-cross-tenant.cjs (tenants alpha + beta,
 * admin-alpha / admin-beta, password 'Passw0rd!accept').
 *
 * Usage: BASE_URL=http://127.0.0.1:3210 node scripts/cross-tenant-acceptance.mjs
 */
import http from 'node:http';
import { URL } from 'node:url';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3210';
const PASSWORD = 'Passw0rd!accept';

const results = [];
let failed = 0;

function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// undici's fetch ignores/overrides the Host header, and cloud-mode tenancy is
// driven by Host — so send requests via node:http with an explicit Host header
// to BASE_URL's ip:port (hosts resolve via header, not DNS).
const base = new URL(BASE_URL);

function req(path, { host, method = 'GET', token, body } = {}) {
  const headers = { Host: `${host}.local.test:${base.port}` };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: base.hostname, port: base.port, path, method, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, json });
        });
      }
    );
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

async function main() {
  // ---- a. tenant-info per host
  const infoA = await req('/api/tenant-info', { host: 'alpha' });
  check(
    'a1 tenant-info alpha',
    infoA.status === 200 && infoA.json?.slug === 'alpha' && infoA.json?.name === 'Alpha Test Tenancy',
    JSON.stringify(infoA.json)
  );
  const infoB = await req('/api/tenant-info', { host: 'beta' });
  check(
    'a2 tenant-info beta',
    infoB.status === 200 && infoB.json?.slug === 'beta' && infoB.json?.name === 'Beta Test Tenancy',
    JSON.stringify(infoB.json)
  );

  // ---- b. login each admin
  const loginA = await req('/api/users/login', {
    host: 'alpha',
    method: 'POST',
    body: { username: 'admin-alpha', password: PASSWORD },
  });
  const TA = loginA.json?.token;
  check('b1 login alpha -> token', loginA.status === 200 && !!TA, `status=${loginA.status}`);
  const loginB = await req('/api/users/login', {
    host: 'beta',
    method: 'POST',
    body: { username: 'admin-beta', password: PASSWORD },
  });
  const TB = loginB.json?.token;
  check('b2 login beta -> token', loginB.status === 200 && !!TB, `status=${loginB.status}`);

  // ---- c. cross-tenant token theft
  const theft1 = await req('/api/products', { host: 'beta', token: TA });
  check('c1 TA token on beta host -> 401', theft1.status === 401, `status=${theft1.status}`);
  const theft2 = await req('/api/products', { host: 'alpha', token: TB });
  check('c2 TB token on alpha host -> 401', theft2.status === 401, `status=${theft2.status}`);

  // ---- d. product list scoping (assert exact ids)
  const prodA = await req('/api/products', { host: 'alpha', token: TA });
  const prodAIds = (prodA.json || []).map((p) => p.id).sort();
  check(
    'd1 alpha product list = A ids [1,2]',
    prodA.status === 200 && JSON.stringify(prodAIds) === JSON.stringify([1, 2]),
    `status=${prodA.status} ids=${JSON.stringify(prodAIds)}`
  );
  const prodB = await req('/api/products', { host: 'beta', token: TB });
  const prodBIds = (prodB.json || []).map((p) => p.id).sort();
  check(
    'd2 beta product list = B ids [3,4]',
    prodB.status === 200 && JSON.stringify(prodBIds) === JSON.stringify([3, 4]),
    `status=${prodB.status} ids=${JSON.stringify(prodBIds)}`
  );

  // ---- e. direct id access across tenants -> 404
  const e1 = await req('/api/products/3', { host: 'alpha', token: TA });
  check('e1 TA reads B product 3 -> 404', e1.status === 404, `status=${e1.status}`);
  const e2 = await req('/api/products/4', { host: 'alpha', token: TA });
  check('e2 TA reads B product 4 -> 404', e2.status === 404, `status=${e2.status}`);
  const e3 = await req('/api/tills/2', { host: 'alpha', token: TA });
  check('e3 TA reads B till 2 -> 404', e3.status === 404, `status=${e3.status}`);
  const e4 = await req('/api/tills/2', { host: 'beta', token: TB });
  check('e4 TB reads own till 2 -> not 404', e4.status !== 404, `status=${e4.status}`);
  const e5 = await req('/api/tills/1', { host: 'beta', token: TB });
  check('e5 TB reads A till 1 -> 404', e5.status === 404, `status=${e5.status}`);
  const e6 = await req('/api/settings', { host: 'alpha', token: TA });
  const e6leak =
    e6.status === 200 &&
    JSON.stringify(e6.json || {}).includes('Beta Test Tenancy');
  check('e6 TA settings contain no B data', !e6leak, `status=${e6.status}`);

  // ---- f. representative endpoint sweep (list endpoints, both tenants)
  const sweep = [
    ['products', '/api/products'],
    ['categories', '/api/categories'],
    ['users', '/api/users'],
    ['tills', '/api/tills'],
    ['settings', '/api/settings'],
    ['transactions', '/api/transactions'],
    ['receipts', '/api/receipts'],
    ['tables', '/api/tables'],
    ['customers', '/api/customers'],
  ];
  for (const [name, path] of sweep) {
    const ra = await req(path, { host: 'alpha', token: TA });
    const rb = await req(path, { host: 'beta', token: TB });
    // Both must be 200 and contain no foreign-tenant marker data.
    const sa = JSON.stringify(ra.json ?? {});
    const sb = JSON.stringify(rb.json ?? {});
    const okA =
      ra.status === 200 && !sa.includes('beta') && !sa.includes('Beta Test Tenancy');
    const okB =
      rb.status === 200 && !sb.includes('alpha') && !sb.includes('Alpha Test Tenancy');
    check(`f ${name}: 200 both, no cross-tenant marker`, okA && okB,
      `alpha=${ra.status} beta=${rb.status}${okA && okB ? '' : ` bodyA=${sa.slice(0, 200)} bodyB=${sb.slice(0, 200)}`}`);
  }
  const health = await req('/api/health', { host: 'nobody' });
  check('f-health health bypasses tenant resolution', health.status === 200, `status=${health.status}`);

  // ---- g. unknown tenant
  const unk = await req('/api/products', { host: 'nobody', token: TA });
  check('g unknown tenant -> 404', unk.status === 404, `status=${unk.status}`);

  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) {
    console.log('FAILURES PRESENT — cross-tenant leakage or broken isolation above.');
    process.exit(1);
  }
  console.log('ALL GREEN');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
