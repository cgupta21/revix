import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  fetchOfflineManifest,
  getGroupReadiness,
  getOfflineCacheName,
  prepareFeatureGroup,
} from '../src/offline/cache-manager.js';
import { buildOfflineManifest } from '../src/offline/manifest.js';
import { registerOfflineServiceWorker } from '../src/offline/registration.js';

function createMultiCacheStorage() {
  const stores = new Map();
  return {
    stores,
    async has(name) {
      return stores.has(name);
    },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      return {
        async match(path) {
          return map.get(path) || undefined;
        },
        async put(path, res) {
          map.set(path, res);
        },
        async delete(path) {
          return map.delete(path);
        },
        async keys() {
          return Array.from(map.keys()).map((p) => ({
            url: `https://revix-app.pages.dev${p}`,
          }));
        },
      };
    },
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
  };
}

test('active-release manifest selection prefers active SW controller and never mixes multiple release caches', async () => {
  const oldManifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'old0001',
    entries: [{ path: 'index.html', bytes: 100, group: 'essential' }],
  });
  const newManifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'new0002',
    entries: [
      { path: 'index.html', bytes: 120, group: 'essential' },
      { path: 'assets/index-NEW.js', bytes: 200, group: 'essential' },
    ],
  });

  const cachesApi = createMultiCacheStorage();
  const oldCache = await cachesApi.open(getOfflineCacheName(oldManifest));
  await oldCache.put('/index.html', new Response('old', { status: 200 }));
  await oldCache.put(
    '/offline-manifest.json',
    new Response(JSON.stringify(oldManifest), { status: 200 }),
  );
  const newCache = await cachesApi.open(getOfflineCacheName(newManifest));
  await newCache.put('/index.html', new Response('new', { status: 200 }));
  await newCache.put(
    '/offline-manifest.json',
    new Response(JSON.stringify(newManifest), { status: 200 }),
  );

  // Without controller and with 2 ambiguous caches, must NOT pick the older manifest
  const ambiguous = await fetchOfflineManifest({
    fetcher: async () => {
      throw new TypeError('NS_ERROR_OFFLINE');
    },
    cacheStorage: cachesApi,
  });
  assert.equal(ambiguous.ok, false);

  // With active SW controller messaging, REVIX_GET_MANIFEST returns exact active release
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);
  const handlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async () => {
      throw new Error('offline');
    },
    selfLocation: { origin: 'https://revix-app.pages.dev' },
    embeddedManifest: newManifest,
  });

  const mockSwContainer = {
    controller: {
      postMessage(msg, ports) {
        handlers.onMessage({ data: msg, ports });
      },
    },
  };
  const activeRes = await fetchOfflineManifest({
    fetcher: async () => {
      throw new TypeError('NS_ERROR_OFFLINE');
    },
    cacheStorage: cachesApi,
    serviceWorkerContainer: mockSwContainer,
  });
  assert.equal(activeRes.ok, true);
  assert.equal(activeRes.manifest.releaseHash, 'new0002');

  // Readiness for newManifest must NOT treat oldCache's entries as ready
  const readiness = await getGroupReadiness({
    manifest: newManifest,
    cacheStorage: cachesApi,
  });
  assert.equal(readiness.essential.ready, false);
  assert.equal(readiness.essential.cachedCount, 1);
  assert.equal(readiness.essential.totalCount, 2);
});

test('failed SW install preserves previous working release cache', async () => {
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);

  const v1 = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'relv1',
    entries: [{ path: 'index.html', bytes: 100, group: 'essential' }],
  });
  const v2 = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'relv2',
    entries: [
      { path: 'index.html', bytes: 100, group: 'essential' },
      { path: 'assets/missing.js', bytes: 200, group: 'essential' },
    ],
  });

  const cachesApi = createMultiCacheStorage();
  const v1Cache = await cachesApi.open(getOfflineCacheName(v1));
  await v1Cache.put('/index.html', new Response('v1-ok', { status: 200 }));

  // Failing v2 install rejects and leaves v1 cache intact
  const v2Handlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async (p) =>
      p === '/'
        ? new Response('v2', { status: 200 })
        : new Response('err', { status: 500 }),
    selfLocation: { origin: 'https://revix-app.pages.dev' },
    embeddedManifest: v2,
  });
  let installPromise;
  v2Handlers.onInstall({ waitUntil: (p) => (installPromise = p) });
  await assert.rejects(installPromise, /Essential asset failed/);
  assert.equal(await cachesApi.has('revix-offline-relv1'), true);
  assert.equal(await cachesApi.has('revix-offline-relv2'), false);
});

test('prepareFeatureGroup aborts before cache.put when cancelled mid-flight and excludes private URLs', async () => {
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'cancel08c',
    entries: [{ path: 'assets/a.js', bytes: 100, group: 'editors' }],
  });
  const cachesApi = createMultiCacheStorage();
  const ac = new AbortController();
  const res = await prepareFeatureGroup({
    manifest,
    group: 'editors',
    cacheStorage: cachesApi,
    signal: ac.signal,
    fetcher: async () => {
      ac.abort();
      return new Response('// delayed', { status: 200 });
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.cancelled, true);
  const cache = await cachesApi.open(getOfflineCacheName(manifest));
  assert.equal(await cache.match('/assets/a.js'), undefined);

  // Private document exclusion in SW
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);
  const handlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async () => new Response('user-private', { status: 200 }),
    selfLocation: { origin: 'https://revix-app.pages.dev' },
    embeddedManifest: manifest,
  });
  let p;
  handlers.onFetch({
    request: {
      method: 'GET',
      mode: 'cors',
      url: 'https://revix-app.pages.dev/private-tax-return.pdf',
    },
    respondWith: (x) => (p = x),
  });
  await p;
  assert.equal(await cache.match('/private-tax-return.pdf'), undefined);
  let diag;
  handlers.onMessage({
    data: { type: 'REVIX_GET_DIAGNOSTICS' },
    ports: [{ postMessage: (d) => (diag = d) }],
  });
  assert.equal(diag.entries[0].url, '[unapproved]');
});

test('production build manifest, SW releaseHash, 20 OCR assets, PDF/WASM/fonts, and _headers CSP are consistent', async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL('../dist/offline-manifest.json', import.meta.url), 'utf8'),
  );
  const swText = await fs.readFile(new URL('../dist/sw.js', import.meta.url), 'utf8');
  const headersText = await fs.readFile(
    new URL('../dist/_headers', import.meta.url),
    'utf8',
  );

  assert.notEqual(manifest.releaseHash, 'dev');
  assert.ok(swText.includes(`"releaseHash":"${manifest.releaseHash}"`));
  assert.equal(manifest.groups.ocr.count, 20);
  assert.ok(
    manifest.groups.editors.assets.some((a) => a.path === '/pdfjs/pdf.worker.min.mjs'),
  );
  assert.ok(
    manifest.groups.editors.assets.some((a) => a.path === '/webp/webp_enc_simd.wasm'),
  );
  assert.ok(
    manifest.groups.editors.assets.some((a) => a.path.includes('LiberationSans-Regular')),
  );
  assert.ok(
    manifest.groups.essential.assets.some((a) => a.path === '/assets/brand/icon-192.png'),
  );
  assert.match(headersText, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(headersText, /worker-src 'self';/);
  assert.match(headersText, /Service-Worker-Allowed: \//);
});

test('SW never claims an earlier release or deletes its caches during activation', async () => {
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);

  const cachesApi = createMultiCacheStorage();
  await cachesApi.open('revix-offline-oldrel');
  await cachesApi.open('revix-offline-newrel');
  const manifestNew = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'newrel',
    entries: [{ path: 'index.html', bytes: 10, group: 'essential' }],
  });

  let claims = 0;
  const handlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async () => new Response('ok', { status: 200 }),
    selfLocation: { origin: 'https://revix-app.pages.dev' },
    embeddedManifest: manifestNew,
    claimClientsFn: async () => {
      claims++;
    },
  });

  let p1;
  handlers.onActivate({ waitUntil: (p) => (p1 = p) });
  await p1;
  assert.equal(await cachesApi.has('revix-offline-oldrel'), true);
  assert.equal(await cachesApi.has('revix-offline-newrel'), true);

  assert.equal(claims, 0);
});

test('prepareFeatureGroup cancellation preserves a verified immutable entry committed by an in-flight write', async () => {
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'asyncput08c',
    entries: [{ path: 'assets/slow.js', bytes: 100, group: 'editors' }],
  });
  const baseStorage = createMultiCacheStorage();
  const ac = new AbortController();
  const wrappedStorage = {
    has: (n) => baseStorage.has(n),
    keys: () => baseStorage.keys(),
    delete: (n) => baseStorage.delete(n),
    open: async (name) => {
      const c = await baseStorage.open(name);
      return {
        keys: () => c.keys(),
        match: (r, o) => c.match(r, o),
        delete: (r) => c.delete(r),
        put: async (req, res) => {
          ac.abort();
          await new Promise((r) => setTimeout(r, 10));
          return c.put(req, res);
        },
      };
    },
  };

  const res = await prepareFeatureGroup({
    manifest,
    group: 'editors',
    cacheStorage: wrappedStorage,
    signal: ac.signal,
    fetcher: async () => new Response('// slow', { status: 200 }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.cancelled, true);
  const cache = await baseStorage.open(getOfflineCacheName(manifest));
  assert.equal(await (await cache.match('/assets/slow.js')).text(), '// slow');
});

test('registerOfflineServiceWorker disables HTTP cache for sw.js updates and CSS hides .doc-find-actions[hidden]', async () => {
  const calls = [];
  const origNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        register: async (url, opts) => {
          calls.push({ url, opts });
          return {};
        },
      },
    },
  });
  try {
    const res = await registerOfflineServiceWorker();
    assert.equal(res.supported, true);
    assert.equal(calls[0].opts.updateViaCache, 'none');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: origNav,
    });
  }

  const css = await fs.readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.doc-find-actions\[hidden\]\s*\{\s*display:\s*none;/);
});
