import { checkIntermediateBufferBudget } from './limits.js';

let mainInitPromise = null;
let workerJobSeq = 1;

function getWebpBaseUrl() {
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL('webp/', document.baseURI).href;
  }
  return new URL('./webp/', import.meta.url).href;
}

export async function preloadWebpFallback() {
  const { init } = await import('@jsquash/webp/encode.js');
  if (!mainInitPromise) {
    const base = getWebpBaseUrl();
    mainInitPromise = init({
      locateFile: (file) => new URL(file, base).href,
    }).catch((err) => {
      mainInitPromise = null;
      throw err;
    });
  }
  await mainInitPromise;
}

async function encodeOnMainThread(rgba, width, height, options) {
  const { default: encode } = await import('@jsquash/webp/encode.js');
  await preloadWebpFallback();
  const buffer = await encode({ data: rgba, width, height }, options);
  return new Uint8Array(buffer);
}

export async function encodeInWebpWorker(
  { rgba, width, height, options, timeoutMs = 15_000 },
  WorkerCtor = typeof Worker !== 'undefined' ? Worker : null,
) {
  if (!WorkerCtor) {
    throw new Error('Web Worker is unavailable.');
  }
  const worker = new WorkerCtor(new URL('./webp-worker.js', import.meta.url), {
    type: 'module',
  });
  const id = workerJobSeq++;
  const copy = new Uint8ClampedArray(rgba);

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error('WebP worker encoding timed out.'));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      worker.terminate();
    };

    worker.addEventListener('message', (event) => {
      if (settled) return;
      const { id: msgId, ok, buffer, error } = event.data || {};
      if (msgId !== id) return;
      settled = true;
      cleanup();
      if (ok && buffer) {
        resolve(new Uint8Array(buffer));
      } else {
        reject(new Error(error || 'WebP worker encoding failed.'));
      }
    });

    worker.addEventListener('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(err?.message || 'WebP worker error.'));
    });

    worker.addEventListener('messageerror', () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('WebP worker message serialization failed.'));
    });

    try {
      worker.postMessage(
        {
          id,
          rgbaBuffer: copy.buffer,
          width,
          height,
          options,
          webpBaseUrl: getWebpBaseUrl(),
        },
        [copy.buffer],
      );
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }
  });
}

export async function encodeRgbaToWebpWasm({
  rgba,
  width,
  height,
  quality = 0.92,
  lossless = false,
  useWorker = true,
}) {
  const budget = checkIntermediateBufferBudget(width, height, 2);
  if (!budget.valid) {
    throw new Error(budget.error);
  }
  const q = Math.max(10, Math.min(100, Math.round(Number(quality) * 100) || 92));
  const options = lossless ? { lossless: 1, quality: 100 } : { quality: q };

  // Prefer background Web Worker encoding to keep UI responsive; fall back to main-thread
  // WASM encoding only when Worker is unavailable or fails.
  if (useWorker && typeof Worker !== 'undefined') {
    try {
      return await encodeInWebpWorker({ rgba, width, height, options });
    } catch {
      // Fall back to main-thread WASM encoding if worker fails
    }
  }

  return encodeOnMainThread(rgba, width, height, options);
}
