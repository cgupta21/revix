import encode, { init } from '@jsquash/webp/encode.js';

let initPromise = null;

self.addEventListener('message', async (event) => {
  const { id, rgbaBuffer, width, height, options, webpBaseUrl } = event.data || {};
  try {
    if (!initPromise) {
      initPromise = init({
        locateFile: (file) => new URL(file, webpBaseUrl).href,
      }).catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    await initPromise;
    const data = new Uint8ClampedArray(rgbaBuffer);
    const encodedBuffer = await encode({ data, width, height }, options);
    self.postMessage({ id, ok: true, buffer: encodedBuffer }, [encodedBuffer]);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err?.message || 'WebP worker encoding failed.',
    });
  }
});
