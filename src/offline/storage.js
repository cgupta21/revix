import { OcrModelCache } from '../ocr/model-cache.js';
import { getGroupReadiness } from './cache-manager.js';

export async function getOfflineStorageOverview({
  manifest = null,
  cacheStorage = null,
  ocrModelCache = null,
  navigatorStorage = null,
} = {}) {
  const readiness = manifest ? await getGroupReadiness({ manifest, cacheStorage }) : {};
  const appCachedBytes = Object.values(readiness).reduce(
    (sum, g) => sum + (g.cachedBytes || 0),
    0,
  );
  const appTotalBytes = manifest?.totalBytes || 0;

  let ocrUsage = { count: 0, totalBytes: 0, limitBytes: 0 };
  try {
    const cache = ocrModelCache || new OcrModelCache();
    ocrUsage = await cache.getStorageUsage();
  } catch {
    // Ignore if IndexedDB unavailable
  }

  const storageApi =
    navigatorStorage || (typeof navigator !== 'undefined' ? navigator.storage : null);
  let browserEstimate = null;
  let persisted = null;
  if (storageApi && typeof storageApi.estimate === 'function') {
    try {
      const est = await storageApi.estimate();
      browserEstimate = {
        usageBytes: Number(est.usage) || 0,
        quotaBytes: Number(est.quota) || 0,
      };
    } catch {
      browserEstimate = null;
    }
  }
  if (storageApi && typeof storageApi.persisted === 'function') {
    try {
      persisted = await storageApi.persisted();
    } catch {
      persisted = null;
    }
  }

  return {
    appCachedBytes,
    appTotalBytes,
    ocrModelsCount: ocrUsage.count,
    ocrModelsBytes: ocrUsage.totalBytes,
    browserEstimate,
    persisted,
    readiness,
  };
}

export async function requestPersistentOfflineStorage(navigatorStorage = null) {
  const storageApi =
    navigatorStorage || (typeof navigator !== 'undefined' ? navigator.storage : null);
  if (!storageApi || typeof storageApi.persist !== 'function') {
    return { supported: false, persisted: false };
  }
  try {
    const persisted = await storageApi.persist();
    return { supported: true, persisted: Boolean(persisted) };
  } catch {
    return { supported: true, persisted: false };
  }
}
