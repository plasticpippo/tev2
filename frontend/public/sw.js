// AssoPOS service worker — hand-rolled (no workbox, contract §4).
// Precaches the HTML shells plus the hashed Vite assets listed in the build
// manifest (/.vite/manifest.json); admin-console entries are excluded (nginx
// masks /admin.html and /assets/admin-* on the tenant host — they'd 404).
// Each entry is cached individually: a masked/missing asset is logged and
// skipped instead of failing the whole install (addAll is all-or-nothing).
// Runtime-caches immutable /assets/* and /uploads/* (logos). NEVER caches
// /api/* or any authenticated response.
// Contains no secrets — cache logic only. Bump VERSION to evict old caches
// on update (activate deletes every cache not in CURRENT_CACHES).
const VERSION = 'v1';
const SHELL_CACHE = `assopos-shell-${VERSION}`;
const ASSET_CACHE = `assopos-assets-${VERSION}`;
const UPLOAD_CACHE = `assopos-uploads-${VERSION}`;
const CURRENT_CACHES = [SHELL_CACHE, ASSET_CACHE, UPLOAD_CACHE];

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const urls = ['/', '/index.html'];
  try {
    const manifest = await fetch('/.vite/manifest.json', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null));
    if (manifest) {
      for (const entry of Object.values(manifest)) {
        const e = entry;
        if (e.file) urls.push('/' + e.file);
        if (e.css) urls.push(...e.css.map(c => '/' + c));
        if (e.assets) urls.push(...e.assets.map(a => '/' + a));
      }
    }
  } catch { /* manifest missing (old build): shells only */ }
  // Tenant host masks admin-console URLs (admin is a separate host): exclude
  // them so no 404 ever enters the precache.
  const urls2 = urls.filter(u => u !== '/admin.html' && !u.startsWith('/assets/admin-'));
  // Per-URL puts: one masked/missing entry must not kill the whole install.
  await Promise.all(urls2.map(async u => {
    try {
      const r = await fetch(u, { credentials: 'same-origin' });
      if (r.ok) await cache.put(u, r);
      else console.warn('[sw] precache skip', u, r.status);
    } catch (e) {
      console.warn('[sw] precache fail', u, e);
    }
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => !CURRENT_CACHES.includes(n)).map(n => caches.delete(n)));
    await evictStaleAssets();
    await self.clients.claim();
  })());
});

// Delete cached /assets/* entries not in the current build manifest — hashed
// chunks from old deploys otherwise accumulate forever (asset cache shares
// origin quota with the offline IndexedDB; bloat ends as 'offline capture
// failed' on the sales floor). Manifest unavailable → keep everything.
async function evictStaleAssets() {
  try {
    const res = await fetch('/.vite/manifest.json', { credentials: 'same-origin' });
    if (!res.ok) return;
    const manifest = await res.json();
    const keep = new Set();
    for (const entry of Object.values(manifest)) {
      if (entry && entry.file) keep.add(new URL(entry.file, self.location.origin).pathname);
    }
    const cache = await caches.open(ASSET_CACHE);
    const keys = await cache.keys();
    await Promise.all(keys
      .map(req => new URL(req.url).pathname)
      .filter(p => p.startsWith('/assets/') && !keep.has(p))
      .map(p => cache.delete(p)));
  } catch { /* manifest fetch failed: keep everything */ }
}

async function cacheFirst(req, cacheName) {
  const cached = await caches.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(cacheName);
    cache.put(req, res.clone());
  }
  return res;
}

// Navigation: network first (fresh deploy wins), cached shell as fallback.
async function networkFirstShell(req) {
  try {
    return await fetch(req);
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match(req)) || (await cache.match('/index.html')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // authenticated/tenant data — never cached
  if (url.pathname.startsWith('/uploads/')) {
    event.respondWith(cacheFirst(req, UPLOAD_CACHE));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(req, ASSET_CACHE));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(networkFirstShell(req));
  }
});
