import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { gzipSync, unzipSync, strFromU8 } from 'fflate';
import {
  DEFAULT_PREPROCESSING_OPTIONS,
  OCR_LANGUAGES,
  OCR_LIMITS,
  OcrModelCache,
  OcrSession,
  OcrWorkerManager,
  computeTextStats,
  cropRgbaRegion,
  exportBatchTxt,
  exportBatchZip,
  exportOcrDocx,
  exportOcrHtml,
  exportOcrJson,
  exportOcrTxt,
  formatLanguageSpec,
  getApprovedModelUrl,
  isApprovedModelUrl,
  isValidGzipModelBytes,
  mapPreprocessedBoxToSource,
  normalizeLanguageSelection,
  normalizeOcrResult,
  preprocessRgbaImage,
  resolveOcrExportFilename,
  searchLanguages,
  validateOcrImageInput,
} from '../src/ocr/engine.js';

function makePng1x1() {
  return new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  );
}

function makeFakeGzipModel(size = 512) {
  const raw = new Uint8Array(size);
  let seed = 0x12345678;
  for (let i = 0; i < size; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = (seed >>> 24) & 0xff;
  }
  return gzipSync(raw);
}

async function readBundledEngModel() {
  const url = new URL(
    '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    import.meta.url,
  );
  return new Uint8Array(await fs.readFile(url));
}

test('OCR input validation checks signatures, MIME mismatches, and dimension limits', () => {
  const png = makePng1x1();
  const ok = validateOcrImageInput({
    bytes: png,
    fileName: 'scan.png',
    declaredMime: 'image/png',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.width, 1);
  assert.equal(ok.height, 1);

  const mismatch = validateOcrImageInput({
    bytes: png,
    fileName: 'scan.jpg',
    declaredMime: 'image/jpeg',
  });
  assert.equal(mismatch.valid, false);

  const badSig = validateOcrImageInput({
    bytes: new Uint8Array(32),
    fileName: 'bad.png',
  });
  assert.equal(badSig.valid, false);
});

test('OCR language catalogue, search, and approved model URL validation', () => {
  assert.equal(OCR_LANGUAGES.length >= 21, true);
  assert.equal(searchLanguages('kannada')[0].code, 'kan');
  assert.equal(searchLanguages('Devanagari').length >= 2, true);
  assert.equal(getApprovedModelUrl('eng'), '/ocr/lang/eng.traineddata.gz');
  assert.equal(
    isApprovedModelUrl(
      'https://cdn.jsdelivr.net/npm/@tesseract.js-data/hin@1.0.0/4.0.0_best_int/hin.traineddata.gz',
      'hin',
    ),
    true,
  );
  assert.equal(
    isApprovedModelUrl('https://evil.example/hin.traineddata.gz', 'hin'),
    false,
  );
  assert.equal(formatLanguageSpec(['eng', 'hin', 'invalid']), 'eng+hin');
  assert.deepEqual(normalizeLanguageSelection([]), ['eng']);
});

test('OCR model cache validates gzip integrity, handles download cancellation, and reports usage', async () => {
  const cache = new OcrModelCache({
    fetcher: async (_url, { signal }) => {
      if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      const bytes = await readBundledEngModel();
      return {
        ok: true,
        status: 200,
        headers: { get: () => String(bytes.length) },
        async arrayBuffer() {
          return bytes.buffer;
        },
      };
    },
  });

  // Corrupted model rejected
  const badPut = await cache.putModel('eng', new Uint8Array([1, 2, 3, 4]));
  assert.equal(badPut.ok, false);
  assert.equal(isValidGzipModelBytes(makeFakeGzipModel()), true);

  // Download and cache valid model
  const dl = await cache.ensureModel('eng');
  assert.equal(dl.ok, true);
  assert.equal(dl.cached, false);

  const cached = await cache.ensureModel('eng');
  assert.equal(cached.ok, true);
  assert.equal(cached.cached, true);

  const usage = await cache.getStorageUsage();
  assert.equal(usage.count, 1);
  assert.equal(usage.totalBytes, dl.bytes.length);

  // Cancelled download
  const ctrl = new AbortController();
  ctrl.abort();
  const cancelled = await cache.ensureModel('kan', { signal: ctrl.signal });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);

  await cache.removeModel('eng');
  assert.equal((await cache.getStorageUsage()).count, 0);
});

test('OCR preprocessing is deterministic, non-destructive, and maps coordinates accurately', () => {
  const rgba = new Uint8ClampedArray([
    100, 150, 200, 255, 50, 50, 50, 128, 255, 255, 255, 255, 0, 0, 0, 255,
  ]);
  const copy = new Uint8ClampedArray(rgba);

  const cropped = cropRgbaRegion(rgba, 2, 2, { x: 1, y: 0, width: 1, height: 2 });
  assert.equal(cropped.width, 1);
  assert.equal(cropped.height, 2);

  const pre = preprocessRgbaImage(rgba, 2, 2, {
    ...DEFAULT_PREPROCESSING_OPTIONS,
    grayscale: true,
    invert: true,
    upscale: 2,
    rotateDeg: 90,
  });
  assert.equal(pre.width, 4);
  assert.equal(pre.height, 4);
  // Original buffer remains unmutated
  assert.deepEqual(rgba, copy);

  // Coordinate mapping reverses scale + rotation + crop offset
  const mapped = mapPreprocessedBoxToSource(
    { x0: 0, y0: 0, x1: 4, y1: 4 },
    {
      scale: 2,
      rotateDeg: 90,
      preprocessedWidth: 4,
      preprocessedHeight: 4,
      offsetX: 10,
      offsetY: 20,
    },
  );
  assert.equal(mapped.x0, 10);
  assert.equal(mapped.y0, 20);
  assert.equal(mapped.x1, 12);
  assert.equal(mapped.y1, 22);
});

test('OCR result normalization, Unicode preservation, text corrections, and undo/redo', async () => {
  const raw = {
    data: {
      text: 'Café नमस्ते\nSecond line',
      blocks: [
        {
          paragraphs: [
            {
              text: 'Café नमस्ते',
              confidence: 78,
              bbox: { x0: 0, y0: 0, x1: 100, y1: 20 },
              lines: [
                {
                  text: 'Café नमस्ते',
                  confidence: 78,
                  bbox: { x0: 0, y0: 0, x1: 100, y1: 20 },
                  words: [
                    {
                      text: 'Café',
                      confidence: 92,
                      bbox: { x0: 0, y0: 0, x1: 40, y1: 20 },
                    },
                    {
                      text: 'नमस्ते',
                      confidence: 45,
                      bbox: { x0: 45, y0: 0, x1: 100, y1: 20 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };

  const norm = normalizeOcrResult(raw, {
    languages: ['eng', 'hin'],
    sourceDimensions: { width: 200, height: 100 },
  });
  assert.equal(norm.text.includes('नमस्ते'), true);
  assert.equal(norm.words.length, 2);
  assert.equal(norm.lowConfidenceCount, 1);
  assert.equal(norm.confidence, 68.5);

  const cache = new OcrModelCache();
  await cache.putModel('eng', await readBundledEngModel());
  const wm = new OcrWorkerManager({
    modelCache: cache,
    createWorkerImpl: async () => ({
      async setParameters() {},
      async recognize() {
        return raw;
      },
      async terminate() {},
    }),
  });

  const session = new OcrSession({ modelCache: cache, workerManager: wm });
  session.setImagePixels({
    fileName: 'unicode.png',
    width: 2,
    height: 2,
    rgba: new Uint8ClampedArray(16),
  });
  const rec = await session.recognizeCurrent();
  assert.equal(rec.ok, true);
  assert.equal(session.correctedText, 'Café नमस्ते\nSecond line');

  session.updateCorrectedText('Edited text');
  assert.equal(session.hasTextCorrections, true);
  assert.equal(computeTextStats(session.correctedText).words, 2);
  assert.equal(session.undoText(), true);
  assert.equal(session.correctedText, 'Café नमस्ते\nSecond line');
  assert.equal(session.redoText(), true);
  assert.equal(session.correctedText, 'Edited text');
  assert.equal(session.resetCorrections(), true);
  assert.equal(session.hasTextCorrections, false);

  const repCount = session.findAndReplaceText('Second', 'Next');
  assert.equal(repCount, 1);
  assert.equal(session.correctedText.includes('Next line'), true);
  await session.close();
});

test('OCR worker cancellation, stale generation rejection, and batch queue transitions', async () => {
  const cache = new OcrModelCache();
  await cache.putModel('eng', await readBundledEngModel());
  let terminated = 0;

  const wm = new OcrWorkerManager({
    modelCache: cache,
    createWorkerImpl: async () => ({
      async setParameters() {},
      async recognize() {
        await new Promise((r) => setTimeout(r, 25));
        return { data: { text: 'Late output', blocks: [] } };
      },
      async terminate() {
        terminated++;
      },
    }),
  });

  const session = new OcrSession({ modelCache: cache, workerManager: wm });
  session.setImagePixels({
    fileName: 'doc1.png',
    width: 2,
    height: 2,
    rgba: new Uint8ClampedArray(16),
  });

  const pending = session.recognizeCurrent();
  await new Promise((r) => setTimeout(r, 5));
  await session.cancelRecognition();
  const cancelledRes = await pending;
  assert.equal(cancelledRes.ok, false);
  assert.equal(terminated >= 1, true);
  assert.equal(session.result, null);

  // Batch queue sequential execution
  for (let i = 0; i < 2; i++) {
    const add = session.addBatchItem({
      fileName: `page-${i + 1}.png`,
      width: 2,
      height: 2,
      rgba: new Uint8ClampedArray(16),
    });
    assert.equal(add.ok, true);
  }
  const summary = await session.runBatchQueue();
  assert.equal(summary.total, 2);
  assert.equal(summary.completed, 2);

  const batchTxt = exportBatchTxt(session.queue, { fileName: 'pages' });
  assert.equal(batchTxt.ok, true);
  assert.equal(batchTxt.text.includes('page-1.png'), true);

  const batchZip = exportBatchZip(session.queue, { fileName: 'pages' });
  assert.equal(batchZip.ok, true);
  assert.equal(Object.keys(unzipSync(batchZip.bytes)).length, 2);

  await session.close();
  assert.equal(session.closed, true);
});

test('OCR exports sanitize HTML, produce valid JSON/DOCX, and enforce safe filenames', async () => {
  const maliciousText = '<script>alert(1)</script>Hello & "World"';
  const htmlRes = exportOcrHtml({ text: maliciousText, fileName: 'scan.png' });
  assert.equal(htmlRes.ok, true);
  assert.equal(htmlRes.fileName, 'scan-ocr.html');
  assert.equal(htmlRes.html.includes('<script>'), false);
  assert.equal(htmlRes.html.includes('&lt;script&gt;'), true);

  const txtRes = exportOcrTxt({ text: 'Line 1', fileName: 'scan.png' });
  assert.equal(txtRes.fileName, 'scan-ocr.txt');

  const jsonRes = exportOcrJson({
    result: { text: 'Orig', languages: ['eng'], psm: 'auto', confidence: 90, words: [] },
    correctedText: 'Corrected',
    fileName: 'scan.png',
  });
  assert.equal(jsonRes.ok, true);
  assert.equal(JSON.parse(jsonRes.json).correctedText, 'Corrected');

  const docxRes = await exportOcrDocx({
    text: 'Editable OCR paragraph',
    fileName: 'scan.png',
  });
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.fileName, 'scan-ocr.docx');
  const entries = unzipSync(docxRes.bytes);
  assert.equal(
    strFromU8(entries['word/document.xml']).includes('Editable OCR paragraph'),
    true,
  );

  assert.equal(resolveOcrExportFilename('../bad?.png', 'txt'), '_bad_-ocr.txt');
  assert.equal(OCR_LIMITS.maxConcurrentWorkers, 1);
});

test('OCR export filename resolution is idempotent and respects custom and Unicode filenames', () => {
  // Default and existing -ocr suffixes
  assert.equal(resolveOcrExportFilename('sample.png', 'txt'), 'sample-ocr.txt');
  assert.equal(resolveOcrExportFilename('ocr-sample.png', 'txt'), 'ocr-sample-ocr.txt');
  assert.equal(resolveOcrExportFilename('ocr-sample-ocr', 'txt'), 'ocr-sample-ocr.txt');
  assert.equal(
    resolveOcrExportFilename('ocr-sample-ocr.txt', 'json'),
    'ocr-sample-ocr.json',
  );

  // Repeated resolution does not accumulate suffixes
  const once = resolveOcrExportFilename('ocr-sample.png', 'txt');
  const twice = resolveOcrExportFilename(once, 'txt');
  const switched = resolveOcrExportFilename(twice, 'html');
  assert.equal(once, 'ocr-sample-ocr.txt');
  assert.equal(twice, 'ocr-sample-ocr.txt');
  assert.equal(switched, 'ocr-sample-ocr.html');

  // Explicit custom filenames respected without forced -ocr suffix
  const customTxt = exportOcrTxt({
    text: 'Custom',
    fileName: 'my-report.txt',
    customFileName: true,
  });
  assert.equal(customTxt.fileName, 'my-report.txt');
  const customJson = exportOcrJson({
    result: { text: 'A', languages: ['eng'], psm: 'auto', confidence: 90, words: [] },
    correctedText: 'A',
    fileName: 'my-report',
    customFileName: true,
  });
  assert.equal(customJson.fileName, 'my-report.json');

  // Unicode & batch naming
  assert.equal(
    resolveOcrExportFilename('résumé-日本語.png', 'docx'),
    'résumé-日本語-ocr.docx',
  );
  const batchTxt = exportBatchTxt(
    [{ fileName: 'page1.png', status: 'complete', result: { text: 'Hello' } }],
    { fileName: 'ocr-batch' },
  );
  assert.equal(batchTxt.fileName, 'ocr-batch-ocr.txt');
});
