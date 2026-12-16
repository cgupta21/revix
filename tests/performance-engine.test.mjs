import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
// The PDF workspace uses the modern browser build. Initialize PDF.js's own
// Node compatibility polyfills before exercising that build in Node 22.
import 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { ImageDocumentSession } from '../src/image/document.js';
import { prepareFeatureGroup } from '../src/offline/cache-manager.js';
import { buildOfflineManifest } from '../src/offline/manifest.js';
import { PdfWorkspaceSession } from '../src/pdf/workspace-session.js';

test('app.js lazy-loads PDF, image, document, and OCR engines instead of eager top-level imports', async () => {
  const appSrc = await fs.readFile(new URL('../src/app.js', import.meta.url), 'utf8');
  const topLines = appSrc.split('\n').slice(0, 15).join('\n');
  assert.equal(topLines.includes('./pdf/workspace-session.js'), false);
  assert.equal(topLines.includes('./image/document.js'), false);
  assert.equal(topLines.includes('./document/session.js'), false);
  assert.equal(topLines.includes('./ocr/session.js'), false);
  assert.match(appSrc, /async function ensurePdfEngine\(\)/);
  assert.match(appSrc, /async function ensureImageEngine\(\)/);
  assert.match(appSrc, /async function ensureDocumentEngine\(\)/);
  assert.match(appSrc, /async function ensureOcrEngine\(\)/);
});

test('PdfWorkspaceSession prioritizes current page thumbnails, cancels superseded batches, and zeroes canvas memory on close', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i++) doc.addPage([200, 300]);
  const bytes = new Uint8Array(await doc.save());

  const session = new PdfWorkspaceSession();
  await session.open(bytes, { fileName: 'multi.pdf', fileSize: bytes.length });
  session.setPage(3);

  const mockCanvases = new Map();
  for (const p of session.getPages()) {
    const canvas = { width: 120, height: 180 };
    mockCanvases.set(p.id, canvas);
    session.registerThumbnailCanvas(p.id, canvas);
  }

  const order = [];
  session.renderThumbnail = async (descriptor) => {
    order.push(descriptor.pageNumber);
    await new Promise((r) => setTimeout(r, 5));
    return true;
  };

  // Start first batch then supersede immediately with a second batch
  const firstBatch = session.renderAllThumbnails(session.generation);
  const secondBatch = session.renderAllThumbnails(session.generation);
  await Promise.all([firstBatch, secondBatch]);

  // Second batch starts at currentPage (3), then 2, 4, 1, 5
  const secondStart = order.lastIndexOf(3);
  assert.deepEqual(order.slice(secondStart), [3, 2, 4, 1, 5]);

  await session.close();
  for (const c of mockCanvases.values()) {
    assert.equal(c.width, 0);
    assert.equal(c.height, 0);
  }
});

test('ImageDocumentSession.close bumps generations and releases state cleanly', () => {
  const session = new ImageDocumentSession();
  const genBefore = session.generation;
  const renderBefore = session.renderGeneration;
  session.close();
  assert.equal(session.generation, genBefore + 1);
  assert.equal(session.renderGeneration, renderBefore + 1);
  assert.equal(session.isLoaded, false);
});

test('prepareFeatureGroup uses bounded concurrency and stops cleanly on cancellation', async () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({
    path: `assets/chunk-${i}.js`,
    bytes: 100,
    group: 'editors',
  }));
  const manifest = buildOfflineManifest({
    version: '0.7.0',
    releaseHash: 'perf08b',
    entries,
  });

  const stores = new Map();
  const cacheStorage = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      return {
        async match(p) {
          return map.get(p) || undefined;
        },
        async put(p, r) {
          map.set(p, r);
        },
      };
    },
  };

  let inFlight = 0;
  let maxInFlight = 0;
  const res = await prepareFeatureGroup({
    manifest,
    group: 'editors',
    cacheStorage,
    concurrency: 3,
    fetcher: async (p) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return new Response(`// ${p}`, { status: 200 });
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.loadedCount, 10);
  assert.ok(maxInFlight <= 3 && maxInFlight >= 2, `Observed maxInFlight=${maxInFlight}`);

  const ac = new AbortController();
  let fetched = 0;
  const cancelled = await prepareFeatureGroup({
    manifest,
    group: 'editors',
    cacheStorage: {
      async open() {
        return {
          async match() {
            return undefined;
          },
          async put() {},
        };
      },
    },
    concurrency: 2,
    signal: ac.signal,
    fetcher: async () => {
      fetched++;
      if (fetched >= 2) ac.abort();
      return new Response('// ok', { status: 200 });
    },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
});

test('app.js guards pre-init controller calls, awaits ensurePdfEngine before buildPdfStage, and resets failed lazy init promises', async () => {
  const appSrc = await fs.readFile(new URL('../src/app.js', import.meta.url), 'utf8');

  // Initial drawTextOrImage() and buildPdfStage() must guard null controllers
  assert.match(
    appSrc,
    /function drawTextOrImage\(\)[\s\S]*?imageController\?\.unmountStage\(\)/,
  );
  assert.match(
    appSrc,
    /function buildPdfStage\([\s\S]*?contentEditor\?\.detachOverlay\(\)/,
  );
  assert.match(
    appSrc,
    /function buildPdfStage\([\s\S]*?contentEditor\?\.attachOverlay\(/,
  );
  assert.match(appSrc, /function buildPdfStage\([\s\S]*?annotationUi\?\.attachLayers\(/);
  assert.match(appSrc, /function buildPdfStage\([\s\S]*?geometryUi\?\.attachOverlay\(/);
  assert.match(appSrc, /function buildPdfStage\([\s\S]*?customizeUi\?\.attachLayer\(/);
  assert.match(appSrc, /function buildPdfStage\([\s\S]*?signFillUi\?\.attachLayer\(/);

  // ensurePdfEngine() and ensureImageEngine() must clear cached promise on failure for retry
  assert.match(
    appSrc,
    /pdfEnginePromise = Promise\.all\([\s\S]*?\.catch\(\(err\) => \{\s*pdfEnginePromise = null;/,
  );
  assert.match(
    appSrc,
    /imageEnginePromise = Promise\.all\([\s\S]*?\.catch\(\(err\) => \{\s*imageEnginePromise = null;/,
  );

  // openPdfFile() must await ensurePdfEngine() before calling buildPdfStage()
  const openPdfFn = appSrc.slice(
    appSrc.indexOf('async function openPdfFile('),
    appSrc.indexOf('let openQueue ='),
  );
  const ensureIdx = openPdfFn.indexOf('ensurePdfEngine()');
  const stageIdx = openPdfFn.indexOf('buildPdfStage(');
  assert.ok(ensureIdx > 0 && stageIdx > ensureIdx);

  // Verify concurrent promise reuse + retry-after-failure semantics
  let attempts = 0;
  let cached = null;
  async function loadWithRetry() {
    if (!cached) {
      cached = (async () => {
        attempts++;
        if (attempts === 1) throw new Error('Transient load error');
        return { ready: true };
      })().catch((err) => {
        cached = null;
        throw err;
      });
    }
    return cached;
  }
  await assert.rejects(Promise.all([loadWithRetry(), loadWithRetry()]), /Transient/);
  assert.equal(attempts, 1);
  const recovered = await Promise.all([loadWithRetry(), loadWithRetry()]);
  assert.equal(attempts, 2);
  assert.deepEqual(recovered, [{ ready: true }, { ready: true }]);

  // Verify clearPdfStageDom() releases canvas and thumbnails when switching to doc/OCR modes
  assert.match(
    appSrc,
    /function clearPdfStageDom\(\)\s*\{\s*clearPdfCanvas\(\);\s*content\.replaceChildren\(\);\s*thumbnailsEl\.replaceChildren\(\);\s*\}/,
  );
  const clearCalls = (appSrc.match(/clearPdfStageDom\(\)/g) || []).length;
  assert.ok(
    clearCalls >= 3,
    `Expected clearPdfStageDom() in doc-new, doc-open, and OCR; got ${clearCalls}`,
  );
});
