import { cropRgbaRegion, preprocessRgbaImage } from './preprocessing.js';
import { normalizeOcrResult } from './results.js';

export function rgbaToImageDataOrCanvas(rgba, width, height) {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }
  return { data: rgba, width, height };
}

export async function runOcrRecognition({
  rgba,
  width,
  height,
  region = null,
  preprocessing = {},
  languages = ['eng'],
  psm = 'auto',
  workerManager,
  onProgress,
  encodeInput = rgbaToImageDataOrCanvas,
}) {
  if (!(rgba instanceof Uint8ClampedArray) || width < 1 || height < 1) {
    return { ok: false, error: 'Invalid RGBA image buffer for OCR.' };
  }
  if (!workerManager) {
    return { ok: false, error: 'OCR worker manager is not initialized.' };
  }

  const startedAt = Date.now();
  const cropped = cropRgbaRegion(rgba, width, height, region);
  const pre = preprocessRgbaImage(
    cropped.data,
    cropped.width,
    cropped.height,
    preprocessing,
  );
  const input = encodeInput(pre.data, pre.width, pre.height);

  const workerRes = await workerManager.recognize(input, {
    languages,
    psm,
    onProgress,
  });

  // Release temporary canvas if created
  if (
    input &&
    typeof HTMLCanvasElement !== 'undefined' &&
    input instanceof HTMLCanvasElement
  ) {
    input.width = 0;
    input.height = 0;
  }

  if (!workerRes.ok) {
    return workerRes;
  }

  const normalized = normalizeOcrResult(workerRes.raw, {
    languages,
    psm,
    sourceDimensions: { width, height },
    region,
    durationMs: Date.now() - startedAt,
    transform: {
      scale: pre.scale,
      rotateDeg: pre.rotateDeg,
      deskewDeg: pre.deskewDeg || 0,
      preprocessedWidth: pre.width,
      preprocessedHeight: pre.height,
      offsetX: cropped.offsetX,
      offsetY: cropped.offsetY,
    },
  });

  return {
    ok: true,
    result: normalized,
    preprocessed: { width: pre.width, height: pre.height, data: pre.data },
  };
}
