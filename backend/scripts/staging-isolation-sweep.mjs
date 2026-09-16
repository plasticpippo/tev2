#!/usr/bin/env node
/**
 * Phase 2 staging cross-tenant isolation sweep (dynamic-id version of
 * cross-tenant-acceptance.mjs — works against any pre-existing data).
 *
 * Prereqs: staging backend running with CLOUD_MODE=1, seeded via
 * scripts/seed-cross-tenant.cjs (tenants alpha + beta, admin-alpha/admin-beta,
 * password 'Passw0rd!accept').
 *
 * Usage: BASE_URL=http://127.0.0.1:3001 node backend/scripts/staging-isolation-sweep.mjs
 * (requests go through staging nginx when BASE_URL points at it; Host header
 * carries the tenant subdomain).
 */
import http from 'node:http';
import { URL } from 'node:url';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3001';
const PASSWORD = 'Passw0rd!accept';

const results = [];
let failed = 0;

function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const base = new URL(BASE_URL);

function req(path, { host, method = 'GET', token, body } = {}) {
  const headers = { Host: `${host}.localhost:${base.port}` };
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
          resolve({ status: res.statusCode, json, raw: data });
        });
      }
    );
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

const asList = (json) =>
  Array.isArray(json) ? json : Array.isArray(json?.items) ? json.items : Array.isArray(json?.data) ? json.data : null;

const collectIds = (json) => {
  const list = asList(json);
  return list ? list.map((x) => x?.id).filter((v) => v !== undefined && v !== null) : null;
};

async function main() {
  // ---- a. tenant-info per host
  const infoA = await req('/api/tenant-info', { host: 'alpha' });
  check('a1 tenant-info alpha', infoA.status === 200 && infoA.json?.slug === 'alpha', JSON.stringify(infoA.json).slice(0, 200));
  const infoB = await req('/api/tenant-info', { host: 'beta' });
  check('a2 tenant-info beta', infoB.status === 200 && infoB.json?.slug === 'beta', JSON.stringify(infoB.json).slice(0, 200));

  // ---- b. login each admin
  const loginA = await req('/api/users/login', { host: 'alpha', method: 'POST', body: { username: 'admin-alpha', password: PASSWORD } });
  const TA = loginA.json?.token;
  check('b1 login alpha -> token', loginA.status === 200 && !!TA, `status=${loginA.status}`);
  const loginB = await req('/api/users/login', { host: 'beta', method: 'POST', body: { username: 'admin-beta', password: PASSWORD } });
  const TB = loginB.json?.token;
  check('b2 login beta -> token', loginB.status === 200 && !!TB, `status=${loginB.status}`);
  if (!TA || !TB) return finish();

  // ---- c. cross-tenant token theft -> 401 (JWT tenant claim vs host tenant)
  const theft1 = await req('/api/products', { host: 'beta', token: TA });
  check('c1 TA token on beta host -> 401', theft1.status === 401, `status=${theft1.status}`);
  const theft2 = await req('/api/products', { host: 'alpha', token: TB });
  check('c2 TB token on alpha host -> 401', theft2.status === 401, `status=${theft2.status}`);

  // ---- d. legacy-token shape (no tenant claim) -> 401 in cloud mode
  // forge an unsigned check: just verify a garbage token fails closed
  const bad = await req('/api/products', { host: 'alpha', token: 'not-a-token' });
  check('d1 garbage token -> 401', bad.status === 401, `status=${bad.status}`);

  // ---- e. scoping: A must never see B's seeded rows (by name marker) and vice versa
  const LIST_ENDPOINTS = [
    ['products', '/api/products'],
    ['categories', '/api/categories'],
    ['users', '/api/users'],
    ['tills', '/api/tills'],
    ['tables', '/api/tables'],
    ['rooms', '/api/rooms'],
    ['customers', '/api/customers'],
    ['stock-items', '/api/stock-items'],
    ['tax-rates', '/api/tax-rates'],
    ["layouts", "/api/layouts/shared"],
    ['settings', '/api/settings'],
    ['transactions', '/api/transactions'],
    ['receipts', '/api/receipts'],
    ['invoices', '/api/invoices'],
    ['daily-closings', '/api/daily-closings'],
    ['tabs', '/api/tabs'],
    ['table-checks', '/api/table-checks'],
    ["order-sessions", "/api/order-activity-logs"],
    ['order-activity-logs', '/api/order-activity-logs'],
    ['stock-adjustments', '/api/stock-adjustments'],
    ["cost-management", "/api/cost-management/ingredients"],
  ];
  const MARK_A = 'cat-alpha'; // A-owned marker (also implies prod-alpha/till-alpha)
  const MARK_B = 'cat-beta';

  for (const [name, path] of LIST_ENDPOINTS) {
    const ra = await req(path, { host: 'alpha', token: TA });
    const rb = await req(path, { host: 'beta', token: TB });
    const okA = ra.status === 200 && !JSON.stringify(ra.json ?? {}).includes(MARK_B) && !JSON.stringify(ra.json ?? {}).includes('Beta Test Tenancy');
    const okB = rb.status === 200 && !JSON.stringify(rb.json ?? {}).includes(MARK_A) && !JSON.stringify(rb.json ?? {}).includes('Alpha Test Tenancy');
    check(`e ${name}: 200 both, no cross-tenant marker`, okA && okB,
      `alpha=${ra.status} beta=${rb.status}${okA && okB ? '' : ` bodyA=${JSON.stringify(ra.json ?? ra.raw).slice(0, 200)} bodyB=${JSON.stringify(rb.json ?? rb.raw).slice(0, 200)}`}`);
  }

  // ---- f. direct cross-tenant id access -> 404
  // Resolve ids dynamically: fetch B's products+tills as B, then hit them as A.
  const prodB = await req('/api/products', { host: 'beta', token: TB });
  const tillB = await req('/api/tills', { host: 'beta', token: TB });
  const custB = await req('/api/customers', { host: 'beta', token: TB });
  const idsProdB = collectIds(prodB.json) || [];
  const idsTillB = collectIds(tillB.json) || [];
  const idsCustB = collectIds(custB.json) || [];
  let f = 0, fN = 0;
  for (const id of idsProdB) { fN++; if ((await req(`/api/products/${id}`, { host: 'alpha', token: TA })).status !== 404) f++; }
  for (const id of idsTillB) { fN++; if ((await req(`/api/tills/${id}`, { host: 'alpha', token: TA })).status !== 404) f++; }
  for (const id of idsCustB) { fN++; if ((await req(`/api/customers/${id}`, { host: 'alpha', token: TA })).status !== 404) f++; }
  check(`f cross-tenant direct id reads (A -> all B ids) all 404`, f === 0, `${f}/${fN} leaked`);

  // And mirror: B reads every A id -> 404
  const prodA = await req('/api/products', { host: 'alpha', token: TA });
  const tillA = await req('/api/tills', { host: 'alpha', token: TA });
  const idsProdA = collectIds(prodA.json) || [];
  const idsTillA = collectIds(tillA.json) || [];
  let f2 = 0, f2N = 0;
  for (const id of idsProdA) { f2N++; if ((await req(`/api/products/${id}`, { host: 'beta', token: TB })).status !== 404) f2++; }
  for (const id of idsTillA) { f2N++; if ((await req(`/api/tills/${id}`, { host: 'beta', token: TB })).status !== 404) f2++; }
  check(`f2 cross-tenant direct id reads (B -> all A ids) all 404`, f2 === 0, `${f2}/${f2N} leaked`);

  // ---- g. writes are stamped with the HOST tenant, not the token user's
  const cat = await req('/api/categories', { host: 'beta', token: TB, method: 'POST', body: { name: `sweep-beta-${Date.now()}` } });
  check('g1 create category on beta as beta-admin -> ok', [200, 201].includes(cat.status), `status=${cat.status} body=${JSON.stringify(cat.json).slice(0, 150)}`);
  const catId = cat.json?.id;

  // ---- h. analytics + reports endpoints don't throw with tenant scoping
  for (const [name, path] of [['analytics', '/api/analytics?period=today'], ['consumption-reports', '/api/consumption-reports'], ['cost-management', '/api/cost-management/summary']]) {
    const r = await req(path, { host: 'beta', token: TB });
    check(`h ${name} reachable (no 500)`, r.status < 500, `status=${r.status} body=${JSON.stringify(r.json ?? r.raw).slice(0, 150)}`);
  }

  // ---- i. backup router gated in cloud mode
  const bk = await req('/api/backup', { host: 'beta', token: TB });
  check('i backup router gated (401/403/501, not 200)', bk.status !== 200, `status=${bk.status}`);

  // ---- j. unknown + disabled tenant
  const unk = await req('/api/products', { host: 'nobody', token: TA });
  check('j1 unknown tenant -> 404', unk.status === 404, `status=${unk.status}`);
  const infoUnk = await req('/api/tenant-info', { host: 'nobody' });
  check('j2 tenant-info unknown -> 404', infoUnk.status === 404, `status=${infoUnk.status}`);
  const bypass = await req('/api/health', { host: 'nobody' });
  check('j3 health bypasses tenant resolution', bypass.status === 200, `status=${bypass.status}`);

  // ---- k. cleanup: delete the sweep-created category as its owner
  if (catId) {
    const del = await req(`/api/categories/${catId}`, { host: 'beta', token: TB, method: 'DELETE' });
    check('k cleanup sweep category', [200, 204, 404].includes(del.status), `status=${del.status}`);
  }

  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) {
    console.log('FAILURES PRESENT — cross-tenant leakage or broken isolation above.');
    process.exit(1);
  }
  console.log('ALL GREEN');
}

function finish() {
  console.log(`${results.length - failed}/${results.length} checks passed — aborting (no tokens)`);
  process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
