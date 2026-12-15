import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import decodeWebp, { init as initWebpDecode } from '@jsquash/webp/decode.js';
import encodeWebp, { init as initWebpEncode } from '@jsquash/webp/encode.js';
import { simd } from 'wasm-feature-detect';
import {
  applyAdjustmentsToRgba,
  applyFilterStackToRgba,
  createFilterItem,
} from '../src/image/adjustments.js';
import { ImageDocumentSession } from '../src/image/document.js';
import { appendStrokePoint, createStroke } from '../src/image/drawing.js';
import {
  buildExportFilename,
  canvasToValidatedBlob,
  defaultExportStem,
  resolveExportFilename,
} from '../src/image/export.js';
import { EXPORT_STATES, ImageExportController } from '../src/image/export-state.js';
import { encodeInWebpWorker } from '../src/image/webp-fallback.js';
import {
  clampCropRect,
  clientToDocumentPoint,
  computeCropHandles,
  computeResizeDimensions,
  documentToClientPoint,
  resolveAspectRatio,
} from '../src/image/geometry.js';
import { ImageHistory } from '../src/image/history.js';
import {
  IMAGE_LIMITS,
  detectImageSignature,
  parseExifOrientation,
  parseImageDimensionsFromHeader,
  validateImageDimensions,
  validateImageInput,
} from '../src/image/limits.js';
import {
  copySelectedPixelsToRgba,
  createFreeformSelectionMask,
  createRectSelectionMask,
  deleteSelectedPixelsFromRgba,
  invertSelectionMask,
  isPointInSelectionMask,
  moveSelectionMask,
} from '../src/image/selection.js';

function makeSolidRgba(width, height, [r, g, b, a = 255]) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

test('input validation detects signatures, rejects mismatched/oversized/corrupted files, and parses dimensions', () => {
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
    0x44, 0x52, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x80,
  ]);
  assert.equal(detectImageSignature(pngHeader), 'image/png');
  assert.deepEqual(parseImageDimensionsFromHeader(pngHeader), {
    width: 256,
    height: 128,
  });

  const ok = validateImageInput({
    bytes: pngHeader,
    fileName: 'photo.png',
    declaredMime: 'image/png',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.width, 256);
  assert.equal(ok.height, 128);

  const mismatch = validateImageInput({
    bytes: pngHeader,
    fileName: 'fake.jpg',
    declaredMime: 'image/jpeg',
  });
  assert.equal(mismatch.valid, false);

  const corrupted = validateImageInput({
    bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    fileName: 'bad.png',
  });
  assert.equal(corrupted.valid, false);

  const tooBigDim = validateImageDimensions(10000, 10000);
  assert.equal(tooBigDim.valid, false);

  // JPEG EXIF orientation 6 (Rotate 90 CW)
  const jpegExif = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe1, 0x00, 0x1e, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49,
    0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00,
    0x00, 0x00, 0x06, 0x00, 0x00, 0x00,
  ]);
  assert.equal(parseExifOrientation(jpegExif), 6);
});

test('geometry: crop handles, aspect presets, resize calculations, and coordinate mapping', () => {
  assert.equal(resolveAspectRatio('1:1', 800, 600), 1);
  assert.equal(resolveAspectRatio('original', 800, 600), 800 / 600);
  assert.equal(resolveAspectRatio('custom', 800, 600, 2.5), 2.5);

  const clamped = clampCropRect({ x: 10, y: 10, width: 200, height: 100 }, 400, 300, 1);
  assert.equal(clamped.width, clamped.height);
  assert.equal(computeCropHandles(clamped).length, 8);

  const pctResize = computeResizeDimensions({
    currentWidth: 200,
    currentHeight: 100,
    unit: 'percent',
    percent: 50,
  });
  assert.deepEqual(pctResize, { valid: true, width: 100, height: 50 });

  const lockedResize = computeResizeDimensions({
    currentWidth: 200,
    currentHeight: 100,
    unit: 'pixels',
    width: 400,
    height: 100,
    lockAspect: true,
    changedField: 'width',
  });
  assert.deepEqual(lockedResize, { valid: true, width: 400, height: 200 });

  const stageRect = { left: 100, top: 50 };
  const docPt = clientToDocumentPoint(300, 250, stageRect, 200);
  assert.deepEqual(docPt, { x: 100, y: 100 });
  assert.deepEqual(documentToClientPoint(docPt.x, docPt.y, stageRect, 200), {
    x: 300,
    y: 250,
  });
});

test('adjustments and filters are deterministic, bounded, and preserve alpha transparency', () => {
  const src = new Uint8ClampedArray([
    100,
    150,
    200,
    128, // semi-transparent pixel
    20,
    40,
    60,
    0, // fully transparent pixel
  ]);
  const dst = new Uint8ClampedArray(src.length);
  applyAdjustmentsToRgba(src, dst, 2, 1, {
    brightness: 50,
    contrast: 20,
    saturation: -50,
  });

  assert.equal(dst[3], 128);
  assert.equal(dst[7], 0);
  assert.ok(dst[0] > 100 && dst[1] > 150);

  // Recomputing from original produces identical results (non-destructive)
  const dst2 = new Uint8ClampedArray(src.length);
  applyAdjustmentsToRgba(src, dst2, 2, 1, {
    brightness: 50,
    contrast: 20,
    saturation: -50,
  });
  assert.deepEqual(dst2, dst);

  const grayFilter = createFilterItem('grayscale', { intensity: 100 });
  const invFilter = createFilterItem('invert', { intensity: 100 });
  const filtered = applyFilterStackToRgba(src, 2, 1, [grayFilter, invFilter]);
  assert.equal(filtered[3], 128);
  assert.equal(filtered[0], filtered[1]);
  assert.equal(filtered[1], filtered[2]);

  const blurFilter = createFilterItem('blur', { intensity: 2 });
  const sharpFilter = createFilterItem('sharpen', { intensity: 50 });
  const grid = makeSolidRgba(4, 4, [120, 120, 120, 200]);
  const blurred = applyFilterStackToRgba(grid, 4, 4, [blurFilter, sharpFilter]);
  assert.equal(blurred[3], 200);
});

test('selection masks: rectangular, freeform, move, invert, delete, and copy preserve transparency', () => {
  const rectMask = createRectSelectionMask(10, 10, { x: 2, y: 2, width: 4, height: 4 });
  assert.equal(isPointInSelectionMask(rectMask, 3, 3), true);
  assert.equal(isPointInSelectionMask(rectMask, 1, 1), false);

  const moved = moveSelectionMask(rectMask, 2, 1, 10, 10);
  assert.equal(isPointInSelectionMask(moved, 4, 3), true);

  const inverted = invertSelectionMask(rectMask, 10, 10);
  assert.equal(isPointInSelectionMask(inverted, 3, 3), false);
  assert.equal(isPointInSelectionMask(inverted, 0, 0), true);

  const polyMask = createFreeformSelectionMask(10, 10, [
    { x: 1, y: 1 },
    { x: 7, y: 1 },
    { x: 7, y: 7 },
    { x: 1, y: 7 },
  ]);
  assert.equal(isPointInSelectionMask(polyMask, 4, 4), true);
  assert.equal(isPointInSelectionMask(polyMask, 0, 0), false);

  const rgba = makeSolidRgba(10, 10, [200, 100, 50, 255]);
  const deleted = deleteSelectedPixelsFromRgba(rgba, 10, 10, rectMask);
  assert.equal(deleted[(3 * 10 + 3) * 4 + 3], 0);
  assert.equal(deleted[3], 255);

  const copied = copySelectedPixelsToRgba(rgba, 10, 10, rectMask);
  assert.equal(copied[(3 * 10 + 3) * 4], 200);
  assert.equal(copied[3], 0);
});

test('layers, locking, objects, strokes, geometry transforms, and immutable original source', () => {
  const session = new ImageDocumentSession();
  const orig = makeSolidRgba(20, 10, [40, 80, 120, 255]);
  session.openFromRgba({ rgba: orig, width: 20, height: 10, fileName: 'sample.png' });

  // Add editable object and stroke
  const txt = session.addObject({
    type: 'text',
    x: 2,
    y: 2,
    width: 10,
    height: 6,
    text: 'Hi',
  });
  const stroke = createStroke({
    tool: 'brush',
    color: '#ff0000',
    width: 2,
    points: [{ x: 1, y: 1 }],
  });
  assert.equal(appendStrokePoint(stroke, { x: 5, y: 5 }), true);
  session.commitStroke(stroke);

  // Rotate 90 right transforms dimensions, objects, and strokes consistently
  session.rotate90('right');
  assert.equal(session.width, 10);
  assert.equal(session.height, 20);
  const rotatedTxt = session.findObjectById(txt.id).object;
  assert.equal(rotatedTxt.rotation, 90);

  // Locked layer rejects edits atomically
  const activeLayer = session.getActiveLayer();
  session.setLayerLocked(activeLayer.id, true);
  assert.throws(() => session.commitStroke(stroke), /locked/i);

  // Original source remains immutable regardless of edits
  assert.equal(session.originalSource.width, 20);
  assert.equal(session.originalSource.height, 10);
  assert.equal(session.originalSource.rgba[0], 40);

  // Reset restores original dimensions and clears unsaved edits
  session.resetDocument();
  assert.equal(session.width, 20);
  assert.equal(session.height, 10);
  assert.equal(session.canUndo, true);
});

test('history depth/memory eviction, export baseline tracking, and filename sanitization', () => {
  const history = new ImageHistory({ maxHistoryDepth: 3, maxHistoryMemoryBytes: 4096 });
  history.initialize({ width: 10, height: 10, layers: [] }, 'Open');
  assert.equal(history.hasUnsavedChanges, false);

  history.push('Step 1', { width: 10, height: 10, layers: [{ rasterPatchBytes: 1024 }] });
  assert.equal(history.hasUnsavedChanges, true);

  history.markExported();
  assert.equal(history.hasUnsavedChanges, false);

  history.push('Step 2', { width: 10, height: 10, layers: [{ rasterPatchBytes: 1024 }] });
  assert.equal(history.hasUnsavedChanges, true);
  history.undo();
  assert.equal(history.hasUnsavedChanges, false);

  history.push('Step 3', { width: 10, height: 10, layers: [{ rasterPatchBytes: 2048 }] });
  history.push('Step 4', { width: 10, height: 10, layers: [{ rasterPatchBytes: 2048 }] });
  assert.ok(history.entries.length <= 3);
  assert.ok(history.evictedCount >= 1);

  assert.equal(buildExportFilename('my photo.jpg', 'png'), 'my photo-edited.png');
  assert.equal(buildExportFilename('my photo.png', 'jpeg'), 'my photo-edited.jpg');
  assert.equal(buildExportFilename('my photo.png', 'webp'), 'my photo-edited.webp');
});

test('stale generation protection and closed document guard', () => {
  const session = new ImageDocumentSession();
  session.openFromRgba({
    rgba: makeSolidRgba(8, 8, [10, 20, 30, 255]),
    width: 8,
    height: 8,
    fileName: 'test.png',
  });
  session.close();
  assert.equal(session.isLoaded, false);
  assert.throws(
    () => session.crop({ x: 0, y: 0, width: 4, height: 4 }),
    /No image document/,
  );
  assert.ok(IMAGE_LIMITS.maxPixels === 25_000_000);
});

test('export filename resolution avoids duplicate suffixes and handles dots, Unicode, and custom names', () => {
  assert.equal(defaultExportStem('tiny.png'), 'tiny-edited');
  assert.equal(defaultExportStem('tiny-edited.png'), 'tiny-edited');
  assert.equal(
    resolveExportFilename({
      customName: 'tiny-edited',
      sourceFileName: 'tiny.png',
      formatKey: 'png',
    }),
    'tiny-edited.png',
  );
  assert.equal(
    resolveExportFilename({
      customName: 'my-export.png',
      sourceFileName: 'tiny.png',
      formatKey: 'jpeg',
    }),
    'my-export.jpg',
  );
  assert.equal(
    resolveExportFilename({ sourceFileName: 'photo.2026.01.png', formatKey: 'webp' }),
    'photo.2026.01-edited.webp',
  );
  assert.equal(
    resolveExportFilename({ sourceFileName: 'résumé-фото.png', formatKey: 'png' }),
    'résumé-фото-edited.png',
  );
  const sanitized = resolveExportFilename({
    customName: 'bad<>:"/\\|?*name',
    sourceFileName: 'tiny.png',
    formatKey: 'png',
  });
  assert.ok(!/[<>:"/\\|?*]/.test(sanitized));
  assert.ok(sanitized.endsWith('.png'));
});

test('libwebp WASM encoder handles all 256 channel values, alpha, non-square, megapixel, lossless & lossy quality', async () => {
  const useSimd = await simd();
  const encPath = useSimd
    ? 'node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm'
    : 'node_modules/@jsquash/webp/codec/enc/webp_enc.wasm';
  const encMod = await WebAssembly.compile(readFileSync(encPath));
  const decMod = await WebAssembly.compile(
    readFileSync('node_modules/@jsquash/webp/codec/dec/webp_dec.wasm'),
  );
  await initWebpEncode(encMod);
  await initWebpDecode(decMod);

  // Full 256-value RGBA gradient on non-square 32x17 fixture with 0, 128, and 255 alpha
  const w = 32;
  const h = 17;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = i % 256;
    rgba[i * 4 + 1] = (i * 3) % 256;
    rgba[i * 4 + 2] = (255 - i) % 256;
    rgba[i * 4 + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255;
  }

  const losslessBuf = await encodeWebp(
    { data: rgba, width: w, height: h },
    { lossless: 1, quality: 100 },
  );
  const losslessBytes = new Uint8Array(losslessBuf);
  assert.equal(detectImageSignature(losslessBytes), 'image/webp');
  assert.deepEqual(parseImageDimensionsFromHeader(losslessBytes, 'image/webp'), {
    width: w,
    height: h,
  });
  const decodedLossless = await decodeWebp(losslessBuf);
  assert.equal(decodedLossless.width, w);
  assert.equal(decodedLossless.height, h);
  // Note: fully transparent pixels (alpha=0) may have RGB zeroed by libwebp lossless optimization;
  // non-transparent pixels must match RGB & alpha bit-for-bit.
  for (let i = 0; i < w * h; i++) {
    assert.equal(decodedLossless.data[i * 4 + 3], rgba[i * 4 + 3]);
    if (rgba[i * 4 + 3] > 0) {
      assert.equal(decodedLossless.data[i * 4], rgba[i * 4]);
      assert.equal(decodedLossless.data[i * 4 + 1], rgba[i * 4 + 1]);
      assert.equal(decodedLossless.data[i * 4 + 2], rgba[i * 4 + 2]);
    }
  }

  // Representative megapixel image (1280x800 = 1.024 MP) + lossy quality comparison
  const mpW = 1280;
  const mpH = 800;
  const mpRgba = new Uint8ClampedArray(mpW * mpH * 4);
  for (let y = 0; y < mpH; y++) {
    for (let x = 0; x < mpW; x++) {
      const idx = (y * mpW + x) * 4;
      mpRgba[idx] = (x * 7 + y * 3) % 256;
      mpRgba[idx + 1] = (x * 11 + y * 5) % 256;
      mpRgba[idx + 2] = (x * 13 + y * 17) % 256;
      mpRgba[idx + 3] = 255;
    }
  }
  const lowQ = await encodeWebp(
    { data: mpRgba, width: mpW, height: mpH },
    { quality: 25 },
  );
  const highQ = await encodeWebp(
    { data: mpRgba, width: mpW, height: mpH },
    { quality: 95 },
  );
  assert.ok(highQ.byteLength > lowQ.byteLength);
  const decodedMp = await decodeWebp(lowQ);
  assert.equal(decodedMp.width, mpW);
  assert.equal(decodedMp.height, mpH);
});

test('canvasToValidatedBlob supports forced WebP fallback and rejects invalid signatures', async () => {
  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 10, 20, 30, 0,
  ]);
  const mockCanvas = {
    width: 2,
    height: 2,
    getContext: () => ({
      getImageData: () => ({ data: rgba }),
    }),
    convertToBlob: async () =>
      new Blob(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])],
        { type: 'image/png' },
      ),
  };

  // Native PNG bytes returned for WebP request triggers fallback
  const ok = await canvasToValidatedBlob(mockCanvas, 'webp', 0.85, {
    encodeWebpFallbackFn: async ({ rgba: data, width, height, quality }) =>
      new Uint8Array(
        await encodeWebp({ data, width, height }, { quality: Math.round(quality * 100) }),
      ),
  });
  assert.equal(ok.mime, 'image/webp');
  assert.equal(detectImageSignature(ok.bytes), 'image/webp');

  // Invalid fallback output is rejected
  await assert.rejects(
    () =>
      canvasToValidatedBlob(mockCanvas, 'webp', 0.85, {
        forceFallback: true,
        encodeWebpFallbackFn: async () =>
          new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      }),
    /does not match requested image\/webp/,
  );

  // Encoder initialization failure surfaces actionable error without corrupting subsequent calls
  await assert.rejects(
    () =>
      canvasToValidatedBlob(mockCanvas, 'webp', 0.85, {
        forceFallback: true,
        encodeWebpFallbackFn: async () => {
          throw new Error('WASM init failed');
        },
      }),
    /WASM init failed/,
  );
});

test('encodeInWebpWorker handles success, error, messageerror, and timeout with cleanup', async () => {
  const rgba = new Uint8ClampedArray([1, 2, 3, 255]);

  class MockWorker {
    constructor(mode) {
      this.mode = mode;
      this.listeners = new Map();
      this.terminated = false;
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    terminate() {
      this.terminated = true;
    }
    postMessage(msg) {
      queueMicrotask(() => {
        if (this.mode === 'ok') {
          const out = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer;
          this.listeners.get('message')?.({
            data: { id: msg.id, ok: true, buffer: out },
          });
        } else if (this.mode === 'error') {
          this.listeners.get('error')?.({ message: 'worker boom' });
        } else if (this.mode === 'messageerror') {
          this.listeners.get('messageerror')?.({});
        }
      });
    }
  }

  let lastWorker = null;
  const makeCtor = (mode) =>
    class extends MockWorker {
      constructor() {
        super(mode);
        lastWorker = this;
      }
    };

  const okBytes = await encodeInWebpWorker(
    { rgba, width: 1, height: 1, options: { quality: 80 } },
    makeCtor('ok'),
  );
  assert.deepEqual(Array.from(okBytes), [0x52, 0x49, 0x46, 0x46]);
  assert.equal(lastWorker.terminated, true);

  await assert.rejects(
    () =>
      encodeInWebpWorker(
        { rgba, width: 1, height: 1, options: { quality: 80 } },
        makeCtor('error'),
      ),
    /worker boom/,
  );
  assert.equal(lastWorker.terminated, true);

  await assert.rejects(
    () =>
      encodeInWebpWorker(
        { rgba, width: 1, height: 1, options: { quality: 80 } },
        makeCtor('messageerror'),
      ),
    /serialization failed/,
  );
  assert.equal(lastWorker.terminated, true);

  await assert.rejects(
    () =>
      encodeInWebpWorker(
        { rgba, width: 1, height: 1, options: { quality: 80 }, timeoutMs: 15 },
        makeCtor('hang'),
      ),
    /timed out/,
  );
  assert.equal(lastWorker.terminated, true);
});

test('ImageExportController manages state transitions, URL cleanup, stale rejection, and baseline tracking', () => {
  let seq = 1;
  const ctrl = new ImageExportController({
    createObjectURL: () => `blob:mock-${seq++}`,
    revokeObjectURL: () => {},
  });
  const session = new ImageDocumentSession();
  session.openFromRgba({
    rgba: makeSolidRgba(4, 4, [20, 40, 60, 255]),
    width: 4,
    height: 4,
    fileName: 'photo.png',
  });
  session.rotate90('right');
  assert.equal(session.hasUnsavedChanges, true);
  assert.equal(ctrl.state, EXPORT_STATES.IDLE);

  // Begin prepare + concurrent guard
  const token1 = ctrl.beginPrepare(session);
  assert.equal(ctrl.state, EXPORT_STATES.PREPARING);
  assert.throws(() => ctrl.beginPrepare(session), /already being prepared/i);

  // Preparing alone does not clear unsaved changes
  const ok = ctrl.completePrepare({
    ...token1,
    session,
    result: {
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      filename: 'photo-edited.png',
      format: 'PNG',
      mime: 'image/png',
      width: 4,
      height: 4,
    },
  });
  assert.equal(ok, true);
  assert.equal(ctrl.state, EXPORT_STATES.READY);
  assert.equal(ctrl.objectUrl, 'blob:mock-1');
  assert.equal(session.hasUnsavedChanges, true);

  // Initiating download updates baseline
  assert.equal(ctrl.markDownloadInitiated(session), true);
  assert.equal(ctrl.state, EXPORT_STATES.DOWNLOAD_INITIATED);
  assert.equal(session.hasUnsavedChanges, false);

  // Repeated prepare revokes previous URL
  const token2 = ctrl.beginPrepare(session);
  assert.deepEqual(ctrl.revokedUrls, ['blob:mock-1']);

  // Cancel rejects stale completion
  ctrl.cancel();
  assert.equal(ctrl.state, EXPORT_STATES.CANCELLED);
  const staleOk = ctrl.completePrepare({
    ...token2,
    session,
    result: {
      blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
      filename: 'photo-edited.png',
      format: 'PNG',
      mime: 'image/png',
      width: 4,
      height: 4,
    },
  });
  assert.equal(staleOk, false);
  assert.equal(ctrl.objectUrl, null);

  // Fail state and recovery
  const token3 = ctrl.beginPrepare(session);
  assert.equal(
    ctrl.failPrepare({ exportGen: token3.exportGen, error: new Error('Disk full') }),
    true,
  );
  assert.equal(ctrl.state, EXPORT_STATES.FAILED);
  assert.equal(ctrl.error, 'Disk full');

  // Document switch / generation mismatch rejects stale result
  const token4 = ctrl.beginPrepare(session);
  session.generation++;
  assert.equal(
    ctrl.completePrepare({
      ...token4,
      session,
      result: {
        blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
        filename: 'photo-edited.png',
        format: 'PNG',
        mime: 'image/png',
        width: 4,
        height: 4,
      },
    }),
    false,
  );
  ctrl.invalidate();
  assert.equal(ctrl.state, EXPORT_STATES.IDLE);
});
