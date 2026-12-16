function createSwHandlers({
  cachesApi,
  fetchApi,
  selfLocation,
  embeddedManifest = null,
  claimClientsFn = null,
  hasActivePredecessor = () => true,
  verifyAsset = typeof verifyOfflineAsset === 'function' ? verifyOfflineAsset : null,
}) {
  const manifest = embeddedManifest;
  const cacheName = manifest ? getCacheName(manifest) : null;
  const assets = new Map(
    Object.values(manifest?.groups || {}).flatMap((group) =>
      group.assets.map((asset) => [asset.path, asset]),
    ),
  );
  const diagnostics = [];
  let firstInstall = false;

  function getCacheName(value) {
    return 'revix-offline-' + value.releaseHash;
  }

  function record(request, path, response, hit = false) {
    if (diagnostics.length >= 120) diagnostics.shift();
    diagnostics.push({
      url: path || '[unapproved]',
      mode: request.mode || '',
      destination: request.destination || '',
      cacheMode: request.cache || '',
      releaseHash: manifest.releaseHash,
      cacheName,
      approved: Boolean(path),
      hit,
      status: response?.status ?? null,
      mime: response?.headers.get('content-type') || '',
      networkFallback: Boolean(path) && !hit,
      error: response?.status === 503 ? 'Release asset unavailable.' : null,
      intercepted: Boolean(path),
    });
  }

  function manifestResponse() {
    return new Response(JSON.stringify(manifest), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  async function fetchAsset(asset) {
    // Pages redirects /index.html to /. Verify the canonical response bytes.
    const path = asset.path === '/index.html' ? '/' : asset.path;
    const response = await fetchApi(path, {
      cache: 'no-store',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
    });
    if (!response?.ok || response.status !== 200 || response.redirected) {
      throw new Error('Unexpected release asset response.');
    }
    if (verifyAsset) await verifyAsset(asset, response);
    else if (asset.sha256) throw new Error('Offline asset verifier unavailable.');
    return response;
  }

  function onInstall(event) {
    if (!manifest) return;
    firstInstall = !hasActivePredecessor();
    event.waitUntil(
      (async () => {
        const existed = await cachesApi.has(cacheName);
        const cache = await cachesApi.open(cacheName);
        try {
          const shell = manifest.groups.essential.assets;
          if (!shell.some((asset) => asset.path === '/index.html')) {
            throw new Error(
              'Essential asset failed during install: missing application shell.',
            );
          }
          for (const asset of shell) {
            if (asset.path === '/offline-manifest.json') continue;
            try {
              const response = await fetchAsset(asset);
              await cache.put(asset.path, response);
            } catch (error) {
              throw new Error('Essential asset failed during install: ' + asset.path, {
                cause: error,
              });
            }
          }
          await cache.put('/offline-manifest.json', manifestResponse());
        } catch (error) {
          if (!existed) await cachesApi.delete(cacheName).catch(() => {});
          throw error;
        }
      })(),
    );
  }

  function onActivate(event) {
    // Replacement waits for the browser to retire every client of the old worker.
    // Never use a client count to infer that another release's cache is disposable.
    if (firstInstall && claimClientsFn) event.waitUntil(claimClientsFn());
  }

  function onMessage(event) {
    if (!manifest) return;
    const reply = event.ports?.[0];
    if (!reply) return;
    const type = event.data?.type;
    if (type === 'REVIX_GET_MANIFEST') {
      reply.postMessage({
        type: 'REVIX_MANIFEST',
        releaseHash: manifest.releaseHash,
        cacheName,
        manifest,
      });
    } else if (type === 'REVIX_GET_DIAGNOSTICS') {
      reply.postMessage({
        type: 'REVIX_DIAGNOSTICS',
        releaseHash: manifest.releaseHash,
        cacheName,
        count: diagnostics.length,
        entries: diagnostics.slice(),
      });
    } else if (type === 'REVIX_CLEAR_DIAGNOSTICS') {
      diagnostics.length = 0;
      reply.postMessage({ type: 'REVIX_DIAGNOSTICS_CLEARED', cleared: true });
    }
  }

  function onFetch(event) {
    const request = event.request;
    if (!manifest || request?.method !== 'GET' || request.headers?.has('range')) return;
    const url = new URL(request.url, selfLocation.origin);
    if (url.origin !== selfLocation.origin || !/^https?:$/.test(url.protocol)) return;
    const isShell = url.pathname === '/' || url.pathname === '/index.html';
    const path = isShell ? '/index.html' : url.pathname;
    const asset = assets.get(path);
    if (
      !asset ||
      (url.search && !(isShell && request.mode === 'navigate')) ||
      (request.mode === 'navigate' && !isShell)
    ) {
      record(request, null);
      return;
    }
    if (path === '/offline-manifest.json') {
      event.respondWith(manifestResponse());
      return;
    }
    event.respondWith(
      (async () => {
        // A cache failure must not prevent recovery from available verified network assets.
        const cache = await cachesApi.open(cacheName).catch(() => null);
        const cached = await cache?.match(path).catch(() => null);
        if (cached) {
          record(request, path, cached, true);
          return cached;
        }
        try {
          const response = await fetchAsset(asset);
          if (cache && (isShell || request.cache !== 'no-store')) {
            await cache.put(path, response.clone()).catch(() => {});
          }
          record(request, path, response);
          return response;
        } catch {
          const response = new Response(
            'This REVIX release asset is unavailable. Save or export open work, then close all REVIX windows and reopen while online.',
            { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
          );
          record(request, path, response);
          return response;
        }
      })(),
    );
  }

  return { onInstall, onActivate, onMessage, onFetch };
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  const handlers = createSwHandlers({
    cachesApi: self.caches,
    fetchApi: self.fetch.bind(self),
    selfLocation: self.location,
    embeddedManifest:
      typeof __REVIX_OFFLINE_MANIFEST__ !== 'undefined'
        ? __REVIX_OFFLINE_MANIFEST__
        : null,
    claimClientsFn: () => self.clients.claim(),
    hasActivePredecessor: () => Boolean(self.registration.active),
  });
  self.addEventListener('install', handlers.onInstall);
  self.addEventListener('activate', handlers.onActivate);
  self.addEventListener('message', handlers.onMessage);
  self.addEventListener('fetch', handlers.onFetch);
}
