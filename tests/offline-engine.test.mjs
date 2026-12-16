import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';
import {
  clearOptionalOfflineAssets,
  fetchOfflineManifest,
  getGroupReadiness,
  getOfflineCacheName,
  isCacheableOfflineResponse,
  prepareFeatureGroup,
} from '../src/offline/cache-manager.js';
import { ConnectivityMonitor } from '../src/offline/connectivity.js';
import {
  buildOfflineManifest,
  classifyOfflineAsset,
  isApprovedOfflineUrl,
} from '../src/offline/manifest.js';
import { getOfflineStorageOverview } from '../src/offline/storage.js';
import { OfflineUpdateManager } from '../src/offline/update-manager.js';

function createMockCacheStorage() {
  const stores = new Map();
  return {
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

test('offline manifest classifies assets, excludes non-cacheables, and enforces approved URLs', () => {
  assert.equal(classifyOfflineAsset('index.html'), 'essential');
  assert.equal(classifyOfflineAsset('assets/index-ABC123.js'), 'essential');
  assert.equal(classifyOfflineAsset('assets/manifest-D0wNl1TV.webmanifest'), 'essential');
  assert.equal(classifyOfflineAsset('assets/brand/icon-192.png'), 'essential');
  assert.equal(classifyOfflineAsset('pdfjs/pdf.worker.min.mjs'), 'editors');
  assert.equal(classifyOfflineAsset('webp/webp_enc.wasm'), 'editors');
  assert.equal(classifyOfflineAsset('ocr/lang/eng.traineddata.gz'), 'ocr');
  assert.equal(classifyOfflineAsset('ocr/worker.min.js.LICENSE.txt'), null);
  assert.equal(classifyOfflineAsset('sw.js'), null);
  assert.equal(classifyOfflineAsset('_headers'), null);

  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'abc123',
    entries: [
      { path: 'index.html', bytes: 1000 },
      { path: 'assets/index-ABC123.js', bytes: 2000 },
      { path: 'pdfjs/pdf.worker.min.mjs', bytes: 3000 },
      { path: 'ocr/lang/eng.traineddata.gz', bytes: 2952873 },
      { path: 'sw.js', bytes: 500 },
    ],
  });

  assert.equal(manifest.groups.essential.count, 2);
  assert.equal(manifest.groups.editors.count, 1);
  assert.equal(manifest.groups.ocr.count, 1);
  assert.equal(manifest.totalBytes, 1000 + 2000 + 3000 + 2952873);

  assert.equal(
    isApprovedOfflineUrl(
      'https://revix-app.pages.dev/',
      'https://revix-app.pages.dev',
      manifest,
    ),
    true,
  );
  assert.equal(
    isApprovedOfflineUrl(
      'https://revix-app.pages.dev/pdfjs/pdf.worker.min.mjs',
      'https://revix-app.pages.dev',
      manifest,
    ),
    true,
  );
  assert.equal(
    isApprovedOfflineUrl(
      'https://gravipress.pages.dev/index.html',
      'https://revix-app.pages.dev',
      manifest,
    ),
    false,
  );
  assert.equal(
    isApprovedOfflineUrl(
      'blob:https://revix-app.pages.dev/123',
      'https://revix-app.pages.dev',
      manifest,
    ),
    false,
  );
});

test('isCacheableOfflineResponse rejects partial 206, opaque, non-GET, and Range requests', () => {
  assert.equal(
    isCacheableOfflineResponse({ ok: true, status: 200, type: 'basic' }),
    true,
  );
  assert.equal(
    isCacheableOfflineResponse({ ok: true, status: 206, type: 'basic' }),
    false,
  );
  assert.equal(
    isCacheableOfflineResponse({ ok: true, status: 200, type: 'opaque' }),
    false,
  );
  assert.equal(
    isCacheableOfflineResponse(
      { ok: true, status: 200, type: 'basic' },
      { method: 'POST', headers: new Headers() },
    ),
    false,
  );
  assert.equal(
    isCacheableOfflineResponse(
      { ok: true, status: 200, type: 'basic' },
      { method: 'GET', headers: new Headers({ range: 'bytes=0-100' }) },
    ),
    false,
  );
});

test('prepareFeatureGroup validates eng SHA-256, tracks readiness, handles cancellation/quota, and cleans old caches', async () => {
  const engBytes = new Uint8Array(
    await fs.readFile(
      new URL(
        '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
        import.meta.url,
      ),
    ),
  );
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'rel08a',
    entries: [
      { path: 'index.html', bytes: 100 },
      { path: 'ocr/lang/eng.traineddata.gz', bytes: engBytes.length },
    ],
  });

  const cachesApi = createMockCacheStorage();
  const fetcher = async (path) => {
    const body = path.endsWith('eng.traineddata.gz')
      ? engBytes
      : new TextEncoder().encode('<html></html>');
    return new Response(body, { status: 200 });
  };

  const resEss = await prepareFeatureGroup({
    manifest,
    group: 'essential',
    cacheStorage: cachesApi,
    fetcher,
  });
  assert.equal(resEss.ok, true);

  const resOcr = await prepareFeatureGroup({
    manifest,
    group: 'ocr',
    cacheStorage: cachesApi,
    fetcher,
  });
  assert.equal(resOcr.ok, true);

  const readiness = await getGroupReadiness({ manifest, cacheStorage: cachesApi });
  assert.equal(readiness.essential.ready, true);
  assert.equal(readiness.ocr.ready, true);

  // Cancellation
  const ctrl = new AbortController();
  ctrl.abort();
  const cancelled = await prepareFeatureGroup({
    manifest,
    group: 'essential',
    cacheStorage: createMockCacheStorage(),
    fetcher,
    signal: ctrl.signal,
  });
  assert.equal(cancelled.cancelled, true);

  // Quota error handling
  const quotaRes = await prepareFeatureGroup({
    manifest,
    group: 'essential',
    cacheStorage: createMockCacheStorage(),
    fetcher: async () => {
      throw new Error('QuotaExceededError: storage quota exceeded');
    },
  });
  assert.equal(quotaRes.ok, false);
  assert.equal(quotaRes.quotaExceeded, true);

  // Clearing optional assets preserves the shell and other releases.
  await cachesApi.open('revix-offline-oldhash');
  const activeName = getOfflineCacheName(manifest);
  assert.equal(await clearOptionalOfflineAssets(manifest, cachesApi), 1);
  assert.equal(await cachesApi.has(activeName), true);
  assert.equal(await cachesApi.has('revix-offline-oldhash'), true);
  const afterClear = await getGroupReadiness({ manifest, cacheStorage: cachesApi });
  assert.equal(afterClear.essential.ready, true);
  assert.equal(afterClear.ocr.ready, false);
});

test('OfflineUpdateManager defers until REVIX windows close and ConnectivityMonitor tracks state', async () => {
  const manager = new OfflineUpdateManager({ hasUnsavedWork: () => true });
  const registration = new EventTarget();
  registration.waiting = Object.assign(new EventTarget(), { state: 'installed' });
  manager.attachRegistration(registration);
  const postponed = await manager.applyUpdate();
  assert.equal(postponed.ok, false);
  assert.equal(postponed.deferred, true);
  assert.equal(postponed.blockedByUnsavedWork, true);
  assert.match(postponed.error, /Close every REVIX tab/);
  registration.waiting.state = 'redundant';
  registration.waiting.dispatchEvent(new Event('statechange'));
  assert.equal(manager.updateAvailable, false);
  manager.destroy();

  const changes = [];
  const conn = new ConnectivityMonitor({ onChange: (v) => changes.push(v) });
  conn._setOnline(false);
  conn._setOnline(true);
  assert.deepEqual(changes, [false, true]);

  const overview = await getOfflineStorageOverview({
    manifest: buildOfflineManifest({ version: '0.7.0', releaseHash: 'x', entries: [] }),
    cacheStorage: createMockCacheStorage(),
    navigatorStorage: {
      estimate: async () => ({ usage: 1024, quota: 1048576 }),
      persisted: async () => false,
    },
  });
  assert.equal(overview.browserEstimate.usageBytes, 1024);
  assert.equal(overview.persisted, false);
});

test('production sw.js handles Vary: Origin, worker restart without network, release isolation, and failed install', async () => {
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);
  assert.equal(typeof ctx.createSwHandlers, 'function');

  // Model canonical Cache Storage keys with the same absent Origin header on writes and reads.
  const stores = new Map();
  const cachesApi = {
    async has(name) {
      return stores.has(name);
    },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      return {
        async put(path, res) {
          map.set(path, res);
        },
        async match(path) {
          return map.get(path)?.clone();
        },
      };
    },
    async match(path, opts = {}) {
      for (const map of stores.values()) {
        const hit = map.get(path);
        if (hit && (!hit.headers?.get?.('vary') || opts.ignoreVary)) {
          return hit.clone();
        }
      }
      return undefined;
    },
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
  };

  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'rel08a2',
    entries: [
      { path: 'index.html', bytes: 50 },
      { path: 'assets/index-XYZ.js', bytes: 40 },
      { path: 'assets/index-XYZ.css', bytes: 30 },
      { path: 'assets/manifest-M1.webmanifest', bytes: 20 },
    ],
  });

  // 1. Install fails safely if an essential asset returns 500
  const failingHandlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async () => new Response('err', { status: 500 }),
    selfLocation: { origin: 'http://127.0.0.1:4179' },
    embeddedManifest: manifest,
  });
  let installPromise;
  failingHandlers.onInstall({ waitUntil: (p) => (installPromise = p) });
  await assert.rejects(installPromise, /Essential asset failed/);

  // 2. Successful install with Vary: Origin headers (simulating vite preview / CDN)
  const onlineHandlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async (path) => {
      if (path === '/') {
        return new Response('<html></html>', { status: 200 });
      }
      return new Response('asset-body', {
        status: 200,
        headers: { Vary: 'Origin', 'Content-Type': 'text/javascript' },
      });
    },
    selfLocation: { origin: 'http://127.0.0.1:4179' },
    embeddedManifest: manifest,
  });
  await cachesApi.open('revix-offline-oldhash');
  onlineHandlers.onInstall({ waitUntil: (p) => (installPromise = p) });
  await installPromise;

  let actPromise;
  onlineHandlers.onActivate({ waitUntil: (p) => (actPromise = p) });
  await actPromise;
  assert.equal((await cachesApi.keys()).includes('revix-offline-oldhash'), true);

  // 3. Simulated SW restart with empty in-memory state + completely offline fetchApi
  const offlineFetch = async () => {
    throw new Error('net::ERR_INTERNET_DISCONNECTED');
  };
  const restartedHandlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: offlineFetch,
    selfLocation: { origin: 'http://127.0.0.1:4179' },
    embeddedManifest: manifest,
  });

  // Offline navigation fallback
  let navResPromise;
  restartedHandlers.onFetch({
    request: { method: 'GET', mode: 'navigate', url: 'http://127.0.0.1:4179/' },
    respondWith: (p) => (navResPromise = p),
  });
  const navRes = await navResPromise;
  assert.equal(navRes.status, 200);
  assert.equal(await navRes.text(), '<html></html>');

  // Offline CORS module JS delivery despite Vary: Origin
  let jsResPromise;
  restartedHandlers.onFetch({
    request: {
      method: 'GET',
      mode: 'cors',
      url: 'http://127.0.0.1:4179/assets/index-XYZ.js',
    },
    respondWith: (p) => (jsResPromise = p),
  });
  const jsRes = await jsResPromise;
  assert.equal(jsRes.status, 200);
  assert.equal(await jsRes.text(), 'asset-body');

  // Unauthorized URL is not cached and passes through to network
  let unauthPromise;
  restartedHandlers.onFetch({
    request: {
      method: 'GET',
      mode: 'cors',
      url: 'http://127.0.0.1:4179/user-secret.pdf',
    },
    respondWith: (p) => (unauthPromise = p),
  });
  assert.equal(unauthPromise, undefined);

  // 4. Privacy-safe Service Worker diagnostics
  let diag = null;
  restartedHandlers.onMessage({
    data: { type: 'REVIX_GET_DIAGNOSTICS' },
    ports: [{ postMessage: (payload) => (diag = payload) }],
  });
  assert.equal(diag.type, 'REVIX_DIAGNOSTICS');
  assert.equal(diag.count, 3);
  assert.equal(diag.entries[0].url, '/index.html');
  assert.equal(diag.entries[0].hit, true);
  assert.equal(diag.entries[0].networkFallback, false);
  assert.equal(diag.entries[0].intercepted, true);
  assert.equal(diag.entries[1].url, '/assets/index-XYZ.js');
  assert.equal(diag.entries[1].hit, true);
  assert.equal(diag.entries[1].approved, true);
  assert.equal(diag.entries[1].networkFallback, false);
  assert.equal(diag.entries[2].url, '[unapproved]');
  assert.equal(diag.entries[2].approved, false);
  assert.equal(diag.entries[2].hit, false);
  assert.equal(diag.entries[2].intercepted, false);
  assert.equal(diag.entries[2].error, null);

  let cleared = null;
  restartedHandlers.onMessage({
    data: { type: 'REVIX_CLEAR_DIAGNOSTICS' },
    ports: [{ postMessage: (payload) => (cleared = payload) }],
  });
  assert.equal(cleared.cleared, true);
  restartedHandlers.onMessage({
    data: { type: 'REVIX_GET_DIAGNOSTICS' },
    ports: [{ postMessage: (payload) => (diag = payload) }],
  });
  assert.equal(diag.count, 0);
});

test('prepareFeatureGroup verifies gunzipped eng.traineddata.gz via expectedRawSha256', async () => {
  const engGz = new Uint8Array(
    await fs.readFile(
      new URL(
        '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
        import.meta.url,
      ),
    ),
  );
  const engRaw = new Uint8Array(zlib.gunzipSync(engGz));
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'rel08a5',
    entries: [{ path: 'ocr/lang/eng.traineddata.gz', bytes: engGz.length }],
  });

  // Simulates browser fetch() after Content-Encoding: gzip transparent decompression
  const cachesApi = createMockCacheStorage();
  const resRaw = await prepareFeatureGroup({
    manifest,
    group: 'ocr',
    cacheStorage: cachesApi,
    fetcher: async () => new Response(engRaw, { status: 200 }),
  });
  assert.equal(resRaw.ok, true);
  assert.equal(resRaw.loadedCount, 1);

  // Tampered decompressed bytes must still be rejected
  const tampered = new Uint8Array(engRaw);
  tampered[0] ^= 0xff;
  const resTampered = await prepareFeatureGroup({
    manifest,
    group: 'ocr',
    cacheStorage: createMockCacheStorage(),
    fetcher: async () => new Response(tampered, { status: 200 }),
  });
  assert.equal(resTampered.ok, false);
  assert.match(resTampered.error, /SHA-256 mismatch/);
});

test('cache-only bootstrap serves essential startup chunks and offline-manifest.json when origin server stops', async () => {
  const swCode = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const ctx = { URL, Response, Request, Headers };
  vm.runInNewContext(swCode, ctx);
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'rel08a7',
    entries: [
      { path: 'index.html', bytes: 100, group: 'essential' },
      { path: 'manifest.webmanifest', bytes: 50, group: 'essential' },
      { path: 'offline-manifest.json', bytes: 100, group: 'essential' },
      { path: 'assets/index-ABC.js', bytes: 200, group: 'essential' },
      { path: 'assets/workspace-ui-XYZ.js', bytes: 150, group: 'essential' },
      { path: 'assets/pdf-export-BIG.js', bytes: 500000, group: 'editors' },
    ],
  });
  const cachesApi = createMockCacheStorage();
  const handlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async (path) => {
      if (path === '/') return new Response('<html></html>', { status: 200 });
      return new Response(`// ${path}`, {
        status: 200,
        headers: { 'Content-Type': 'text/javascript' },
      });
    },
    selfLocation: { origin: 'http://127.0.0.1:4185' },
    embeddedManifest: manifest,
  });

  let installPromise;
  handlers.onInstall({ waitUntil: (p) => (installPromise = p) });
  await installPromise;

  // Simulate origin server stopped (fetchApi rejects)
  const offlineHandlers = ctx.createSwHandlers({
    cachesApi,
    fetchApi: async () => {
      throw new TypeError('Failed to fetch');
    },
    selfLocation: { origin: 'http://127.0.0.1:4185' },
    embeddedManifest: manifest,
  });

  for (const [reqPath, mode] of [
    ['/', 'navigate'],
    ['/offline-manifest.json', 'cors'],
    ['/assets/index-ABC.js', 'cors'],
    ['/assets/workspace-ui-XYZ.js', 'cors'],
  ]) {
    let resPromise;
    offlineHandlers.onFetch({
      request: {
        method: 'GET',
        mode,
        url: `http://127.0.0.1:4185${reqPath}`,
      },
      respondWith: (p) => (resPromise = p),
    });
    const res = await resPromise;
    assert.equal(res.status, 200, `Expected cached 200 for ${reqPath}`);
  }

  // Optional editor chunk not prepared must fail cleanly rather than being forced into essential
  let editorPromise;
  offlineHandlers.onFetch({
    request: {
      method: 'GET',
      mode: 'cors',
      url: 'http://127.0.0.1:4185/assets/pdf-export-BIG.js',
    },
    respondWith: (p) => (editorPromise = p),
  });
  assert.equal((await editorPromise).status, 503);
});

test('fetchOfflineManifest falls back to an explicitly named release cache when fetch rejects', async () => {
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'rel08a9',
    entries: [{ path: 'index.html', bytes: 100, group: 'essential' }],
  });
  const cachesApi = createMockCacheStorage();
  const cache = await cachesApi.open(getOfflineCacheName(manifest));
  await cache.put(
    '/offline-manifest.json',
    new Response(JSON.stringify(manifest), {
      status: 200,
      headers: { 'Content-Type': 'application/json', Vary: 'Origin' },
    }),
  );

  // 1. Network fetch rejects (simulating Firefox NS_ERROR_OFFLINE on cache: 'no-store')
  const res = await fetchOfflineManifest({
    fetcher: async () => {
      throw new TypeError('NetworkError when attempting to fetch resource.');
    },
    cacheStorage: cachesApi,
    preferredCacheName: getOfflineCacheName(manifest),
  });
  assert.equal(res.ok, true);
  assert.equal(res.fromCache, true);
  assert.equal(res.manifest.releaseHash, 'rel08a9');

  // 2. Empty cache + failing fetch still fails cleanly
  const emptyRes = await fetchOfflineManifest({
    fetcher: async () => {
      throw new TypeError('NS_ERROR_OFFLINE');
    },
    cacheStorage: createMockCacheStorage(),
  });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error, /NS_ERROR_OFFLINE/);
});
