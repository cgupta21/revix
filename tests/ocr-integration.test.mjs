import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import zlib from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  OCR_LIMITS,
  OcrModelCache,
  OcrWorkerManager,
  exportOcrDocx,
  exportOcrHtml,
  exportOcrJson,
  exportOcrTxt,
  generateSearchablePdf,
  getLanguageByCode,
  isApprovedModelUrl,
  mapPreprocessedBoxToSource,
  preprocessRgbaImage,
} from '../src/ocr/engine.js';
import { verifyGzipModelBytes } from '../src/ocr/model-cache.js';

test('model integrity verifies pinned eng SHA-256 and rejects tampered, corrupt, or oversized gzip streams', async () => {
  const engPath = new URL(
    '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    import.meta.url,
  );
  const engBytes = new Uint8Array(await fs.readFile(engPath));
  const engMeta = getLanguageByCode('eng');

  const ok = await verifyGzipModelBytes(engBytes, {
    expectedSha256: engMeta.expectedSha256,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.sha256, engMeta.expectedSha256);
  assert.equal(ok.decompressedBytes, engMeta.rawBytes);

  // Tamper 1 byte -> SHA-256 mismatch must fail
  const tampered = new Uint8Array(engBytes);
  tampered[tampered.length - 10] ^= 0xff;
  const badHash = await verifyGzipModelBytes(tampered, {
    expectedSha256: engMeta.expectedSha256,
  });
  assert.equal(badHash.valid, false);

  // Gzip header magic only with corrupt body -> must fail
  const fakeGz = new Uint8Array(256);
  fakeGz[0] = 0x1f;
  fakeGz[1] = 0x8b;
  const badStream = await verifyGzipModelBytes(fakeGz);
  assert.equal(badStream.valid, false);

  // Decompressed size limit enforcement (gzip bomb protection)
  const payload = new Uint8Array(4096).fill(65);
  const gzSmall = new Uint8Array(zlib.gzipSync(payload));
  const bombCheck = await verifyGzipModelBytes(gzSmall, {
    maxDecompressedBytes: 1024,
  });
  assert.equal(bombCheck.valid, false);
});

test('OcrModelCache deduplicates concurrent downloads, blocks redirects, and handles offline cached reuse', async () => {
  const raw = new Uint8Array(256);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73 + (i >> 2) * 37 + 19) & 0xff;
  }
  const validGz = new Uint8Array(zlib.gzipSync(raw));
  let fetchCalls = 0;

  const cache = new OcrModelCache({
    fetcher: async () => {
      fetchCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return {
        ok: true,
        redirected: false,
        headers: { get: () => String(validGz.length) },
        arrayBuffer: async () => validGz.buffer.slice(0),
      };
    },
  });

  // Concurrent ensureModel calls for 'fra' must trigger only 1 fetch
  const [r1, r2] = await Promise.all([
    cache.ensureModel('fra'),
    cache.ensureModel('fra'),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(fetchCalls, 1);

  // Cached model remains reusable even when offline
  const cachedRes = await cache.ensureModel('fra');
  assert.equal(cachedRes.ok, true);
  assert.equal(cachedRes.cached, true);
  assert.equal(fetchCalls, 1);

  // Redirected download must be rejected
  const redirectCache = new OcrModelCache({
    fetcher: async () => ({
      ok: true,
      redirected: true,
      url: 'https://evil.example/fra.traineddata.gz',
      headers: { get: () => '512' },
      arrayBuffer: async () => validGz.buffer.slice(0),
    }),
  });
  const redRes = await redirectCache.ensureModel('deu');
  assert.equal(redRes.ok, false);

  // Stale cache version record is evicted cleanly
  cache.memory.set('spa', {
    code: 'spa',
    version: 1,
    bytes: validGz,
    byteLength: validGz.length,
  });
  assert.equal(await cache.getModel('spa'), null);
});

test('deskew preprocessing and inverse coordinate mapping preserve alignment', () => {
  const w = 100;
  const h = 80;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const pre = preprocessRgbaImage(rgba, w, h, { deskewDeg: 6 });
  assert.equal(pre.width, w);
  assert.equal(pre.height, h);
  assert.equal(pre.deskewDeg, 6);

  const mapped = mapPreprocessedBoxToSource(
    { x0: 40, y0: 30, x1: 60, y1: 50 },
    {
      scale: 1,
      rotateDeg: 0,
      deskewDeg: 6,
      preprocessedWidth: w,
      preprocessedHeight: h,
      offsetX: 0,
      offsetY: 0,
    },
  );
  assert.ok(mapped.x0 >= 35 && mapped.x1 <= 65);
  assert.ok(mapped.y0 >= 25 && mapped.y1 <= 55);
});

test('OcrWorkerManager cancels cleanly, prevents orphan workers, and recovers after failure', async () => {
  let terminateCount = 0;
  let attempt = 0;
  const mgr = new OcrWorkerManager({
    createWorkerImpl: async () => {
      attempt++;
      if (attempt === 1) {
        throw new Error('Transient worker init failure');
      }
      return {
        setParameters: async () => {},
        recognize: async () => ({
          data: { text: 'Recovered', confidence: 90, words: [] },
        }),
        terminate: async () => {
          terminateCount++;
        },
      };
    },
  });

  const failed = await mgr.recognize({
    data: new Uint8ClampedArray(4),
    width: 1,
    height: 1,
  });
  assert.equal(failed.ok, false);

  const recovered = await mgr.recognize({
    data: new Uint8ClampedArray(4),
    width: 1,
    height: 1,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.raw.data.text, 'Recovered');

  await mgr.cancel();
  assert.equal(terminateCount, 1);
  assert.equal(mgr.worker, null);
});

test('generateSearchablePdf prevents duplicate text on native pages and repeated searchable exports', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  p1.drawText('Existing Searchable Text Layer', { x: 72, y: 700, size: 16, font });
  const p2 = doc.addPage([612, 792]);
  p2.drawText('', { x: 72, y: 700, size: 12, font });
  const pdfBytes = new Uint8Array(await doc.save());

  // Force OCR on page 1 (which already has usable native text) must skip duplicate overlay
  const first = await generateSearchablePdf({
    pdfBytes,
    fileName: 'dup-check.pdf',
    pageResults: [
      {
        pageNumber: 1,
        method: 'ocr',
        classification: { hasUsableText: true },
        text: 'Existing Searchable Text Layer',
        words: [
          {
            text: 'Existing',
            pdfBox: {
              baselineX: 72,
              baselineY: 700,
              boxWidthPt: 60,
              boxHeightPt: 14,
              angleDeg: 0,
            },
          },
        ],
      },
      {
        pageNumber: 2,
        method: 'ocr',
        classification: { hasUsableText: false },
        text: 'ScannedWord',
        words: [
          {
            text: 'ScannedWord',
            pdfBox: {
              baselineX: 72,
              baselineY: 650,
              boxWidthPt: 80,
              boxHeightPt: 14,
              angleDeg: 0,
            },
          },
        ],
      },
    ],
  });
  assert.equal(first.ok, true);
  assert.equal(first.stats.ocrPagesCount, 1);
  assert.equal(first.stats.embeddedWordCount, 1);
  assert.ok(
    first.warnings.some((w) => w.includes('already contain usable native PDF text')),
  );

  // Re-exporting the already-marked searchable PDF must be blocked by default
  const second = await generateSearchablePdf({
    pdfBytes: first.bytes,
    fileName: 'dup-check-searchable.pdf',
    pageResults: [
      {
        pageNumber: 2,
        method: 'ocr',
        text: 'ScannedWord',
        words: [
          {
            text: 'ScannedWord',
            pdfBox: {
              baselineX: 72,
              baselineY: 650,
              boxWidthPt: 80,
              boxHeightPt: 14,
              angleDeg: 0,
            },
          },
        ],
      },
    ],
  });
  assert.equal(second.ok, false);
  assert.equal(second.duplicatePrevented, true);
});

test('Unicode OCR text is preserved across TXT, JSON, HTML (escaped), and DOCX exports', async () => {
  const unicodeText = 'Café résumé — हिंदी — 日本語 <script>alert(1)</script>';
  const txt = exportOcrTxt({ text: unicodeText, fileName: 'uni.png' });
  assert.equal(txt.ok, true);
  assert.equal(txt.text, unicodeText);

  const json = exportOcrJson({
    result: {
      text: unicodeText,
      languages: ['eng'],
      psm: 'auto',
      confidence: 88,
      lowConfidenceThreshold: OCR_LIMITS.lowConfidenceThreshold,
      lowConfidenceCount: 0,
      sourceDimensions: { width: 100, height: 100 },
      region: null,
      durationMs: 10,
      paragraphs: [],
      lines: [],
      words: [],
      warnings: [],
    },
    correctedText: unicodeText,
    fileName: 'uni.png',
  });
  assert.equal(json.ok, true);
  assert.equal(JSON.parse(json.json).correctedText, unicodeText);

  const html = exportOcrHtml({ text: unicodeText, fileName: 'uni.png' });
  assert.equal(html.ok, true);
  assert.ok(html.html.includes('Café résumé — हिंदी — 日本語'));
  assert.ok(!html.html.includes('<script>alert(1)</script>'));

  const docx = await exportOcrDocx({ text: unicodeText, fileName: 'uni.png' });
  assert.equal(docx.ok, true);
  assert.equal(docx.fileName, 'uni-ocr.docx');
});

test('bundled eng model accepts same-origin resolved fetch response.url and rejects cross-origin/query URLs', async () => {
  assert.equal(
    isApprovedModelUrl(
      'http://127.0.0.1:4179/ocr/lang/eng.traineddata.gz',
      'eng',
      'http://127.0.0.1:4179',
    ),
    true,
  );
  assert.equal(
    isApprovedModelUrl(
      'https://revix-app.pages.dev/ocr/lang/eng.traineddata.gz',
      'eng',
      'https://revix-app.pages.dev',
    ),
    true,
  );
  assert.equal(
    isApprovedModelUrl(
      'https://evil.example/ocr/lang/eng.traineddata.gz',
      'eng',
      'http://127.0.0.1:4179',
    ),
    false,
  );
  assert.equal(
    isApprovedModelUrl(
      'http://127.0.0.1:4179/ocr/lang/eng.traineddata.gz?tamper=1',
      'eng',
      'http://127.0.0.1:4179',
    ),
    false,
  );

  // Simulate browser fetch returning full resolved same-origin response.url
  const engUrl = new URL(
    '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    import.meta.url,
  );
  const engBytes = new Uint8Array(await fs.readFile(engUrl));
  const prevWindow = globalThis.window;
  globalThis.window = { location: { origin: 'http://127.0.0.1:4179' } };
  try {
    const cache = new OcrModelCache({
      fetcher: async () => ({
        ok: true,
        redirected: false,
        url: 'http://127.0.0.1:4179/ocr/lang/eng.traineddata.gz',
        headers: { get: () => String(engBytes.length) },
        arrayBuffer: async () => engBytes.buffer.slice(0),
      }),
    });
    const res = await cache.ensureModel('eng');
    assert.equal(res.ok, true);
    assert.equal(res.bytes.length, engBytes.length);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('genuine local Tesseract.js English worker recognizes deterministic bitmap text', async () => {
  const { createWorker } = await import('tesseract.js');
  // Render crisp 5x7 bitmap letters "HI" scaled 6x onto white background as 24-bit BMP
  const glyphs = {
    H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  };
  const scale = 6;
  const width = 140;
  const height = 72;
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelDataSize = rowStride * height;
  const bmp = Buffer.alloc(54 + pixelDataSize, 255);
  bmp.write('BM', 0);
  bmp.writeUInt32LE(54 + pixelDataSize, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22); // top-down
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);

  const drawChar = (ch, ox, oy) => {
    const rows = glyphs[ch];
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < rows[r].length; c++) {
        if (rows[r][c] !== '1') continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = ox + c * scale + dx;
            const py = oy + r * scale + dy;
            const off = 54 + py * rowStride + px * 3;
            bmp[off] = 0;
            bmp[off + 1] = 0;
            bmp[off + 2] = 0;
          }
        }
      }
    }
  };
  drawChar('H', 24, 15);
  drawChar('I', 68, 15);

  const engUrl = new URL(
    '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    import.meta.url,
  );
  const engBytes = new Uint8Array(await fs.readFile(engUrl));
  const cache = new OcrModelCache();
  await cache.putModel('eng', engBytes);

  const wm = new OcrWorkerManager({
    modelCache: cache,
    createWorkerImpl: async (langSpec) =>
      createWorker(langSpec, 1, {
        langPath: 'node_modules/@tesseract.js-data/eng/4.0.0_best_int',
        cacheMethod: 'none',
      }),
  });
  try {
    const rec = await wm.recognize(bmp, { languages: ['eng'], psm: 'single_word' });
    assert.equal(rec.ok, true);
    assert.ok(rec.raw?.data?.text?.toUpperCase().includes('HI'));
    assert.equal(wm.isWorkerReady(['eng']), true);

    // Subsequent recognition reuses initialized worker & cached model even if network fails
    cache.fetcher = async () => {
      throw new Error('Network disconnected');
    };
    const rec2 = await wm.recognize(bmp, { languages: ['eng'], psm: 'single_word' });
    assert.equal(rec2.ok, true);
    assert.ok(rec2.raw?.data?.text?.toUpperCase().includes('HI'));
  } finally {
    await wm.terminate();
    assert.equal(wm.isWorkerReady(['eng']), false);
  }
});

test('OcrModelCache returns explicit offline message when uncached model cannot be fetched offline', async () => {
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
  });
  try {
    const offlineCache = new OcrModelCache({
      fetcher: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const engRes = await offlineCache.ensureModel('eng');
    assert.equal(engRes.ok, false);
    assert.equal(engRes.offline, true);
    assert.match(engRes.error, /Offline:/i);
  } finally {
    if (prevNav === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNav,
        configurable: true,
      });
    }
  }
});
