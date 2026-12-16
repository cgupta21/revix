import { getLanguageByCode } from '../ocr/languages.js';
import { verifyLanguageModelBytes } from '../ocr/model-cache.js';
import { OFFLINE_GROUPS } from './manifest.js';
import { verifyOfflineAsset } from './asset-integrity.js';

export const REVIX_CACHE_PREFIX = 'revix-offline-';

export function getOfflineCacheName(manifest) {
  return `${REVIX_CACHE_PREFIX}${manifest?.releaseHash || manifest?.version || 'v1'}`;
}

export function isCacheableOfflineResponse(response, request = null) {
  if (!response || !response.ok || response.status !== 200) return false;
  if (
    response.redirected ||
    response.type === 'opaque' ||
    response.type === 'opaqueredirect'
  )
    return false;
  if (request) {
    if (request.method && request.method !== 'GET') return false;
    if (request.headers?.has?.('range')) return false;
  }
  return true;
}

async function queryActiveControllerManifest(serviceWorkerContainer = null) {
  const swContainer =
    serviceWorkerContainer ||
    (typeof navigator !== 'undefined' ? navigator.serviceWorker : null);
  const controller = swContainer?.controller;
  if (!controller || typeof MessageChannel === 'undefined') return null;
  return new Promise((resolve) => {
    try {
      const channel = new MessageChannel();
      const closePorts = () => {
        try {
          channel.port1.close?.();
        } catch {
          // Ignore already-closed port
        }
        try {
          channel.port2.close?.();
        } catch {
          // Ignore transferred/closed port
        }
      };
      const timer = setTimeout(() => {
        closePorts();
        resolve(null);
      }, 2000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        closePorts();
        const { type, manifest, releaseHash, cacheName } = event.data || {};
        resolve(
          swContainer.controller === controller &&
            type === 'REVIX_MANIFEST' &&
            manifest?.groups &&
            releaseHash === manifest.releaseHash &&
            cacheName === getOfflineCacheName(manifest)
            ? manifest
            : null,
        );
      };
      controller.postMessage({ type: 'REVIX_GET_MANIFEST' }, [channel.port2]);
    } catch {
      resolve(null);
    }
  });
}

async function readCachedOfflineManifest(
  cachesApi,
  { serviceWorkerContainer = null, preferredCacheName = null } = {},
) {
  if (!cachesApi) return null;
  try {
    if (
      !preferredCacheName?.startsWith(REVIX_CACHE_PREFIX) ||
      !(await cachesApi.has(preferredCacheName))
    )
      return null;
    const cache = await cachesApi.open(preferredCacheName);
    const cached = await cache.match('/offline-manifest.json', {
      ignoreVary: true,
    });
    if (cached && cached.ok) {
      const manifest = await cached.json();
      if (manifest?.groups && getOfflineCacheName(manifest) === preferredCacheName) {
        return manifest;
      }
    }
  } catch {
    // Ignore malformed or unavailable cached manifest
  }
  return null;
}

export async function fetchOfflineManifest({
  manifestUrl = './offline-manifest.json',
  fetcher = null,
  cacheStorage = null,
  serviceWorkerContainer = null,
  preferredCacheName = null,
} = {}) {
  const cachesApi = cacheStorage || (typeof caches !== 'undefined' ? caches : null);
  const fetchImpl = fetcher || (typeof fetch === 'function' ? fetch : null);
  const cacheOpts = { serviceWorkerContainer, preferredCacheName };
  const sw = serviceWorkerContainer || globalThis.navigator?.serviceWorker;
  if (sw?.controller) {
    const manifest = await queryActiveControllerManifest(sw);
    return manifest
      ? { ok: true, manifest, fromCache: true }
      : {
          ok: false,
          error: 'Active REVIX release could not be verified. Try again shortly.',
        };
  }

  if (!fetcher && typeof navigator !== 'undefined' && navigator.onLine === false) {
    const cached = await readCachedOfflineManifest(cachesApi, cacheOpts);
    if (cached) {
      return { ok: true, manifest: cached, fromCache: true };
    }
  }

  if (!fetchImpl) {
    const cached = await readCachedOfflineManifest(cachesApi, cacheOpts);
    if (cached) {
      return { ok: true, manifest: cached, fromCache: true };
    }
    return { ok: false, error: 'Fetch API unavailable.' };
  }
  try {
    const res = await fetchImpl(manifestUrl, {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });
    if (!res.ok) {
      const cached = await readCachedOfflineManifest(cachesApi, cacheOpts);
      if (cached) {
        return { ok: true, manifest: cached, fromCache: true };
      }
      return {
        ok: false,
        error: `Unable to load offline asset manifest (HTTP ${res.status}).`,
      };
    }
    const manifest = await res.json();
    if (!manifest || !manifest.groups) {
      return { ok: false, error: 'Offline asset manifest is malformed.' };
    }
    return { ok: true, manifest };
  } catch (err) {
    const cached = await readCachedOfflineManifest(cachesApi, cacheOpts);
    if (cached) {
      return { ok: true, manifest: cached, fromCache: true };
    }
    return {
      ok: false,
      error: err?.message || 'Unable to fetch offline asset manifest.',
    };
  }
}

export async function getGroupReadiness({ manifest, cacheStorage = null } = {}) {
  const cachesApi = cacheStorage || (typeof caches !== 'undefined' ? caches : null);
  const result = {};
  for (const group of OFFLINE_GROUPS) {
    const info = manifest?.groups?.[group];
    const assets = info?.assets || [];
    result[group] = {
      group,
      label: info?.label || group,
      ready: false,
      cachedCount: 0,
      totalCount: assets.length,
      cachedBytes: 0,
      totalBytes: info?.bytes || 0,
      missingCount: assets.length,
    };
  }
  if (!cachesApi || !manifest?.groups) {
    return result;
  }

  const cacheName = getOfflineCacheName(manifest);
  const hasCache = await cachesApi.has(cacheName).catch(() => false);
  if (!hasCache) {
    return result;
  }

  const cache = await cachesApi.open(cacheName);
  const keys = await cache.keys();
  const cachedPaths = new Set(
    keys.map((req) => {
      try {
        return new URL(req.url).pathname;
      } catch {
        return req.url;
      }
    }),
  );

  for (const group of OFFLINE_GROUPS) {
    const assets = manifest.groups[group]?.assets || [];
    let cachedCount = 0;
    let cachedBytes = 0;
    for (const asset of assets) {
      if (cachedPaths.has(asset.path)) {
        cachedCount++;
        cachedBytes += asset.bytes || 0;
      }
    }
    result[group].cachedCount = cachedCount;
    result[group].cachedBytes = cachedBytes;
    result[group].missingCount = Math.max(0, assets.length - cachedCount);
    result[group].ready = assets.length > 0 && cachedCount === assets.length;
  }

  return result;
}

export async function prepareFeatureGroup({
  manifest,
  group,
  cacheStorage = null,
  fetcher = null,
  signal = null,
  onProgress = null,
  concurrency = 4,
} = {}) {
  const cachesApi = cacheStorage || (typeof caches !== 'undefined' ? caches : null);
  const fetchImpl = fetcher || (typeof fetch === 'function' ? fetch : null);
  if (!cachesApi || !fetchImpl) {
    return { ok: false, error: 'Cache Storage or Fetch API is unavailable.' };
  }
  const assets = manifest?.groups?.[group]?.assets;
  if (!Array.isArray(assets) || assets.length === 0) {
    return { ok: false, error: `No assets found for offline group "${group}".` };
  }
  const invalidPath = assets.some(
    ({ path }) =>
      typeof path !== 'string' ||
      !/^\/(?:index\.html$|manifest\.webmanifest$|offline-manifest\.json$|(?:assets|pdfjs|webp|ocr)\/)/.test(
        path,
      ) ||
      path.split('/').some((segment) => segment === '..' || segment === '.') ||
      /[%\\?#\s:]/.test(path),
  );
  if (invalidPath) return { ok: false, error: 'Invalid offline asset path.' };
  let cache;
  try {
    cache = await cachesApi.open(getOfflineCacheName(manifest));
  } catch {
    return { ok: false, error: 'Browser offline storage is unavailable.' };
  }
  const totalBytes = manifest.groups[group].bytes || 0;
  let loadedCount = 0;
  let loadedBytes = 0;
  let nextIndex = 0;
  let fatalResult = null;
  const workerCount = Math.max(1, Math.min(6, Number(concurrency) || 4, assets.length));

  async function processAsset(asset) {
    if (fatalResult) return;
    if (signal?.aborted) {
      fatalResult = {
        ok: false,
        cancelled: true,
        error: 'Offline preparation cancelled.',
      };
      return;
    }
    try {
      const existing = await cache.match(asset.path);
      if (!existing) {
        const path = asset.path === '/index.html' ? '/' : asset.path;
        const res = await fetchImpl(path, {
          signal,
          cache: 'no-store',
          credentials: 'omit',
          mode: 'same-origin',
          redirect: 'error',
        });
        if (fatalResult) return;
        if (!isCacheableOfflineResponse(res)) {
          fatalResult = {
            ok: false,
            error: `Asset ${asset.path} returned invalid response (${res?.status || 'error'}).`,
          };
          return;
        }
        await verifyOfflineAsset(asset, res);
        if (asset.path === '/ocr/lang/eng.traineddata.gz') {
          const engMeta = getLanguageByCode('eng');
          const cloned = res.clone();
          const bytes = new Uint8Array(await cloned.arrayBuffer());
          const check = await verifyLanguageModelBytes(bytes, {
            expectedSha256: engMeta?.expectedSha256 || null,
            expectedRawSha256: engMeta?.expectedRawSha256 || null,
            expectedRawBytes: engMeta?.rawBytes || null,
          });
          if (!check.valid) {
            fatalResult = {
              ok: false,
              error: `Bundled English OCR model SHA-256 mismatch during offline caching.`,
            };
            return;
          }
        }
        if (signal?.aborted || fatalResult) {
          if (!fatalResult && signal?.aborted) {
            fatalResult = {
              ok: false,
              cancelled: true,
              error: 'Offline preparation cancelled.',
            };
          }
          return;
        }
        // A verified entry may also be in use by another tab. Once a put commits,
        // retain its immutable bytes even when this preparation is cancelled.
        await cache.put(asset.path, res);
      }
      if (signal?.aborted || fatalResult) {
        if (!fatalResult && signal?.aborted) {
          fatalResult = {
            ok: false,
            cancelled: true,
            error: 'Offline preparation cancelled.',
          };
        }
        return;
      }
      loadedCount++;
      loadedBytes += asset.bytes || 0;
      onProgress?.({
        group,
        loadedCount,
        totalCount: assets.length,
        loadedBytes,
        totalBytes,
        path: asset.path,
      });
    } catch (err) {
      if (fatalResult) return;
      if (err?.name === 'AbortError' || signal?.aborted) {
        fatalResult = {
          ok: false,
          cancelled: true,
          error: 'Offline preparation cancelled.',
        };
        return;
      }
      const msg = String(err?.message || '');
      if (msg.toLowerCase().includes('quota')) {
        fatalResult = {
          ok: false,
          quotaExceeded: true,
          error: 'Browser storage quota exceeded while caching offline resources.',
        };
        return;
      }
      fatalResult = {
        ok: false,
        error: `Failed to cache ${asset.path}: ${msg || 'network error'}`,
      };
    }
  }

  async function worker() {
    while (!fatalResult) {
      const idx = nextIndex++;
      if (idx >= assets.length) return;
      await processAsset(assets[idx]);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (fatalResult) return fatalResult;

  return { ok: true, group, loadedCount, totalCount: assets.length, loadedBytes };
}

export async function clearOptionalOfflineAssets(manifest, cacheStorage = null) {
  const cachesApi = cacheStorage || (typeof caches !== 'undefined' ? caches : null);
  if (!manifest || !cachesApi) return 0;
  const name = getOfflineCacheName(manifest);
  if (!(await cachesApi.has(name))) return 0;
  const cache = await cachesApi.open(name);
  const assets = ['editors', 'ocr'].flatMap(
    (group) => manifest.groups[group]?.assets || [],
  );
  const deleted = await Promise.all(assets.map((asset) => cache.delete(asset.path)));
  return deleted.filter(Boolean).length;
}
