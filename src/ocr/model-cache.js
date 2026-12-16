import { Gunzip } from 'fflate';
import {
  getApprovedModelUrl,
  getLanguageByCode,
  isApprovedModelUrl,
} from './languages.js';
import { OCR_LIMITS } from './limits.js';

export const OCR_MODEL_CACHE_DB = 'revix-ocr-models';
export const OCR_MODEL_CACHE_VERSION = 2;
export const OCR_MODEL_STORE = 'models';

export function isValidGzipModelBytes(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.length >= 128 &&
    bytes[0] === 0x1f &&
    bytes[1] === 0x8b
  );
}

export async function computeSha256Hex(bytes) {
  if (!(bytes instanceof Uint8Array)) return '';
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const copy = new Uint8Array(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(bytes).digest('hex');
}

export async function verifyGzipModelBytes(
  bytes,
  {
    maxDecompressedBytes = OCR_LIMITS.maxDecompressedModelBytes,
    expectedSha256 = null,
  } = {},
) {
  if (!isValidGzipModelBytes(bytes)) {
    return {
      valid: false,
      error: 'OCR model failed gzip header and minimum-size validation.',
    };
  }
  if (bytes.length > OCR_LIMITS.maxModelDownloadBytes) {
    return { valid: false, error: 'OCR model exceeds maximum download size limit.' };
  }
  const sha256 = await computeSha256Hex(bytes);
  if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) {
    return { valid: false, error: 'OCR model SHA-256 mismatch.' };
  }
  let decompressedBytes = 0;
  try {
    const decompressor = new Gunzip((chunk) => {
      decompressedBytes += chunk.length;
      if (decompressedBytes > maxDecompressedBytes) {
        throw new Error(
          `Decompressed OCR model exceeds ${maxDecompressedBytes} byte limit.`,
        );
      }
    });
    const SLICE_SIZE = 4096;
    for (let offset = 0; offset < bytes.length; offset += SLICE_SIZE) {
      const end = Math.min(bytes.length, offset + SLICE_SIZE);
      const isFinal = end >= bytes.length;
      decompressor.push(bytes.subarray(offset, end), isFinal);
    }
  } catch (err) {
    if (decompressedBytes > maxDecompressedBytes) {
      return {
        valid: false,
        error: err.message,
      };
    }
    return { valid: false, error: 'OCR model gzip stream is corrupted.' };
  }
  if (decompressedBytes === 0) {
    return { valid: false, error: 'Decompressed OCR model is empty.' };
  }
  return {
    valid: true,
    format: 'gzip',
    sha256,
    decompressedBytes,
  };
}

export async function verifyLanguageModelBytes(
  bytes,
  {
    maxDecompressedBytes = OCR_LIMITS.maxDecompressedModelBytes,
    expectedSha256 = null,
    expectedRawSha256 = null,
    expectedRawBytes = null,
  } = {},
) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 128) {
    return {
      valid: false,
      error: 'OCR model failed minimum-size validation.',
    };
  }
  if (isValidGzipModelBytes(bytes)) {
    return verifyGzipModelBytes(bytes, {
      maxDecompressedBytes,
      expectedSha256,
    });
  }
  if (!expectedRawSha256) {
    return {
      valid: false,
      error: 'OCR model failed gzip header and minimum-size validation.',
    };
  }
  if (bytes.length > maxDecompressedBytes) {
    return {
      valid: false,
      error: `Decompressed OCR model exceeds ${maxDecompressedBytes} byte limit.`,
    };
  }
  if (expectedRawBytes && bytes.length !== expectedRawBytes) {
    return {
      valid: false,
      error: `OCR model raw size mismatch (expected ${expectedRawBytes}, got ${bytes.length}).`,
    };
  }
  const sha256 = await computeSha256Hex(bytes);
  if (sha256 !== expectedRawSha256.toLowerCase()) {
    return {
      valid: false,
      error: `OCR model raw SHA-256 mismatch (expected ${expectedRawSha256}, got ${sha256}).`,
    };
  }
  return {
    valid: true,
    format: 'raw',
    sha256,
    decompressedBytes: bytes.length,
  };
}

function isValidStoredModelRecord(rec, entry) {
  if (!rec || !(rec.bytes instanceof Uint8Array)) return false;
  if (isValidGzipModelBytes(rec.bytes)) return true;
  return Boolean(
    rec.format === 'raw' &&
    entry?.expectedRawSha256 &&
    (!entry.rawBytes || rec.bytes.length === entry.rawBytes),
  );
}

function openModelDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(OCR_MODEL_CACHE_DB, OCR_MODEL_CACHE_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OCR_MODEL_STORE)) {
          db.createObjectStore(OCR_MODEL_STORE, { keyPath: 'code' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export class OcrModelCache {
  constructor({ fetcher = null } = {}) {
    this.memory = new Map();
    this.fetcher = fetcher;
    this.version = OCR_MODEL_CACHE_VERSION;
    this._inFlightDownloads = new Map();
  }

  async _dbOp(mode, fn) {
    const db = await openModelDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OCR_MODEL_STORE, mode);
        const store = tx.objectStore(OCR_MODEL_STORE);
        const req = fn(store);
        let result = null;
        req.onsuccess = () => {
          result = req.result;
        };
        tx.oncomplete = () => {
          db.close();
          resolve(result);
        };
        tx.onabort = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    });
  }

  async getModel(code) {
    const entry = getLanguageByCode(code);
    if (!entry) return null;

    const mem = this.memory.get(entry.code);
    if (mem && mem.version === this.version && isValidStoredModelRecord(mem, entry)) {
      const expectedPin =
        mem.format === 'raw' ? entry.expectedRawSha256 : entry.expectedSha256;
      if (expectedPin && mem.sha256 !== expectedPin.toLowerCase()) {
        await this.removeModel(entry.code);
        return null;
      }
      return mem;
    }

    const stored = await this._dbOp('readonly', (s) => s.get(entry.code));
    if (stored) {
      const check = await verifyLanguageModelBytes(stored.bytes, {
        expectedSha256: entry.expectedSha256 || null,
        expectedRawSha256: entry.expectedRawSha256 || null,
        expectedRawBytes: entry.rawBytes || null,
      });
      if (stored.version !== this.version || !check.valid) {
        // Recover gracefully from stale/corrupted cache entries or version migration
        await this.removeModel(entry.code);
        return null;
      }
      this.memory.set(entry.code, stored);
      return stored;
    }
    return null;
  }

  async putModel(code, bytes, sourceUrl = '') {
    const entry = getLanguageByCode(code);
    if (!entry?.expectedSha256) {
      return { ok: false, error: `Unsupported OCR language: ${code}` };
    }
    const check = await verifyLanguageModelBytes(bytes, {
      expectedSha256: entry.expectedSha256 || null,
      expectedRawSha256: entry.expectedRawSha256 || null,
      expectedRawBytes: entry.rawBytes || null,
    });
    if (!check.valid) {
      return { ok: false, error: check.error };
    }

    const usage = await this.getStorageUsage();
    const existing = await this.getModel(entry.code);
    const delta = bytes.length - (existing?.byteLength || 0);
    if (usage.totalBytes + delta > OCR_LIMITS.maxModelCacheBytes) {
      return {
        ok: false,
        error: 'OCR model cache quota exceeded. Remove unused language models first.',
      };
    }

    const record = {
      code: entry.code,
      version: this.version,
      format: check.format,
      bytes: new Uint8Array(bytes),
      byteLength: bytes.length,
      decompressedBytes: check.decompressedBytes,
      sha256: check.sha256,
      sha256Pinned: Boolean(
        check.format === 'raw' ? entry.expectedRawSha256 : entry.expectedSha256,
      ),
      sourceUrl,
      cachedAt: Date.now(),
    };
    this.memory.set(entry.code, record);
    await this._dbOp('readwrite', (s) => s.put(record));
    return { ok: true, record };
  }

  async removeModel(code) {
    this.memory.delete(code);
    await this._dbOp('readwrite', (s) => s.delete(code));
    return true;
  }

  async clearCache() {
    this.memory.clear();
    await this._dbOp('readwrite', (s) => s.clear());
    return true;
  }

  async getInstalledModels() {
    const allDb = await this._dbOp('readonly', (s) => s.getAll());
    const map = new Map();
    if (Array.isArray(allDb)) {
      for (const rec of allDb) {
        const entry = getLanguageByCode(rec?.code);
        if (rec?.version === this.version && isValidStoredModelRecord(rec, entry)) {
          map.set(rec.code, {
            code: rec.code,
            byteLength: rec.byteLength,
            cachedAt: rec.cachedAt,
            bundled: Boolean(entry?.bundled),
          });
        }
      }
    }
    for (const [code, rec] of this.memory.entries()) {
      const entry = getLanguageByCode(code);
      if (rec?.version === this.version && isValidStoredModelRecord(rec, entry)) {
        map.set(code, {
          code,
          byteLength: rec.byteLength,
          cachedAt: rec.cachedAt,
          bundled: Boolean(entry?.bundled),
        });
      }
    }
    return Array.from(map.values());
  }

  async getStorageUsage() {
    const installed = await this.getInstalledModels();
    const totalBytes = installed.reduce((sum, item) => sum + (item.byteLength || 0), 0);
    return {
      count: installed.length,
      totalBytes,
      limitBytes: OCR_LIMITS.maxModelCacheBytes,
    };
  }

  async ensureModel(code, { onProgress, signal } = {}) {
    const cached = await this.getModel(code);
    if (cached) {
      onProgress?.({
        code,
        loaded: cached.byteLength,
        total: cached.byteLength,
        cached: true,
      });
      return { ok: true, bytes: cached.bytes, cached: true };
    }

    const entry = getLanguageByCode(code);
    const url = getApprovedModelUrl(code);
    if (!entry || !url || !isApprovedModelUrl(url, code)) {
      return { ok: false, error: `No approved model URL for language: ${code}` };
    }

    if (
      !entry.bundled &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      return {
        ok: false,
        offline: true,
        error: `Offline: ${entry.name} model is not cached locally. Connect to download it or use a cached/bundled language.`,
      };
    }

    if (this._inFlightDownloads.has(entry.code)) {
      return this._inFlightDownloads.get(entry.code);
    }

    const downloadPromise = this._downloadAndCacheModel(entry, url, {
      onProgress,
      signal,
    }).finally(() => {
      this._inFlightDownloads.delete(entry.code);
    });
    this._inFlightDownloads.set(entry.code, downloadPromise);
    return downloadPromise;
  }

  async _downloadAndCacheModel(entry, url, { onProgress, signal } = {}) {
    const fetchImpl = this.fetcher || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) {
      return {
        ok: false,
        error: 'Fetch API unavailable to download OCR language model.',
      };
    }

    try {
      const timeout = AbortSignal.timeout(45_000);
      const downloadSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const response = await fetchImpl(url, {
        signal: downloadSignal,
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (response.redirected) {
        return {
          ok: false,
          error: 'OCR model download blocked due to unapproved HTTP redirect.',
        };
      }
      if (!response.ok) {
        return { ok: false, error: `Model download failed (HTTP ${response.status}).` };
      }
      if (response.url && !isApprovedModelUrl(response.url, entry.code)) {
        return {
          ok: false,
          error: 'OCR model response URL did not match approved source.',
        };
      }
      const total =
        Number(response.headers?.get?.('content-length')) || entry.approxBytes || 0;
      if (total > OCR_LIMITS.maxModelDownloadBytes) {
        return {
          ok: false,
          error: 'Remote OCR model exceeds maximum allowed download size.',
        };
      }

      let bytes;
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks = [];
        let loaded = 0;
        while (true) {
          if (signal?.aborted) {
            reader.cancel().catch(() => {});
            return { ok: false, cancelled: true, error: 'Model download cancelled.' };
          }
          const { done, value } = await reader.read();
          if (done) break;
          loaded += value.length;
          if (loaded > OCR_LIMITS.maxModelDownloadBytes) {
            reader.cancel().catch(() => {});
            return {
              ok: false,
              error: 'OCR model download exceeded maximum size limit.',
            };
          }
          chunks.push(value);
          onProgress?.({
            code: entry.code,
            loaded,
            total: Math.max(total, loaded),
            cached: false,
          });
        }
        bytes = new Uint8Array(loaded);
        let offset = 0;
        for (const ch of chunks) {
          bytes.set(ch, offset);
          offset += ch.length;
        }
      } else {
        const buf = await response.arrayBuffer();
        bytes = new Uint8Array(buf);
        onProgress?.({
          code: entry.code,
          loaded: bytes.length,
          total: bytes.length,
          cached: false,
        });
      }

      if (signal?.aborted) {
        return { ok: false, cancelled: true, error: 'Model download cancelled.' };
      }

      const saved = await this.putModel(entry.code, bytes, url);
      if (!saved.ok) return saved;
      return { ok: true, bytes, cached: false };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, cancelled: true, error: 'Model download cancelled.' };
      }
      if (err?.name === 'TimeoutError') {
        return { ok: false, error: 'OCR model download timed out. Retry when online.' };
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return {
          ok: false,
          offline: true,
          error: `Offline: ${entry.name} OCR model is not cached locally. Connect to the network once before running offline.`,
        };
      }
      return {
        ok: false,
        error: err?.message || 'Unable to download OCR language model.',
      };
    }
  }
}
