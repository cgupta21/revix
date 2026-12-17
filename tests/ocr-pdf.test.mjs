import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfWorkspaceSession } from '../src/pdf/workspace-session.js';
import {
  OCR_LIMITS,
  PdfOcrQueue,
  classifyPageTextLayer,
  computePdfRenderConfig,
  computeViewportMatrix,
  exportPdfOcrJson,
  exportPdfOcrZip,
  extractNativePageText,
  generateSearchablePdf,
  invertAffineMatrix,
  loadPdfDocumentForOcr,
  mapImageBoxToPdfSpace,
  mapPdfBoxToImageSpace,
  mapPreprocessedBoxToSource,
  recognizePdfPage,
  resolvePdfPageSelection,
  resolveSearchablePdfFilename,
} from '../src/ocr/engine.js';

async function createSamplePdfBytes() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Native searchable text with Unicode-safe Latin & multi-line content
  const p1 = doc.addPage([612, 792]);
  p1.drawText('REVIX Native Document Header', { x: 72, y: 700, size: 18, font });
  p1.drawText('This page contains an existing searchable native text layer.', {
    x: 72,
    y: 660,
    size: 12,
    font,
  });

  // Page 2: Empty scanned-like page (vector rectangle only, no text)
  const p2 = doc.addPage([612, 792]);
  p2.drawRectangle({ x: 60, y: 600, width: 220, height: 60, color: rgb(0.9, 0.9, 0.9) });

  // Page 3: Minimal text (only page number "3" — should NOT be treated as usable searchable text)
  const p3 = doc.addPage([612, 792]);
  p3.drawText('3', { x: 300, y: 40, size: 10, font });

  // Page 4: Rotated 90 deg page with vector mark
  const p4 = doc.addPage([612, 792]);
  p4.setRotation(degrees(90));
  p4.drawRectangle({ x: 100, y: 100, width: 120, height: 40, color: rgb(0.2, 0.2, 0.2) });

  return new Uint8Array(await doc.save());
}

test('resolvePdfPageSelection handles scopes, custom ranges, and maxPagesPerJob limit', () => {
  assert.deepEqual(
    resolvePdfPageSelection({ pageCount: 10, scope: 'current', currentPage: 4 }).pages,
    [4],
  );
  assert.deepEqual(
    resolvePdfPageSelection({
      pageCount: 10,
      scope: 'selected',
      selectedPages: [7, 2, 7],
    }).pages,
    [2, 7],
  );
  assert.deepEqual(
    resolvePdfPageSelection({
      pageCount: 10,
      scope: 'range',
      customRangeText: '1-3, 8',
    }).pages,
    [1, 2, 3, 8],
  );
  const overLimit = resolvePdfPageSelection({
    pageCount: 100,
    scope: 'all',
    maxPagesPerJob: OCR_LIMITS.maxPdfPagesPerJob,
  });
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.exceedsJobLimit, true);
});

test('loadPdfDocumentForOcr rejects invalid, empty, and oversized PDFs', async () => {
  const emptyRes = await loadPdfDocumentForOcr(new Uint8Array(0), {
    pdfjsLib: pdfjsLegacy,
  });
  assert.equal(emptyRes.ok, false);

  const badHeader = await loadPdfDocumentForOcr(new TextEncoder().encode('NOT-A-PDF'), {
    pdfjsLib: pdfjsLegacy,
  });
  assert.equal(badHeader.ok, false);

  const tinyOver = await loadPdfDocumentForOcr(
    new TextEncoder().encode('%PDF-1.7\n123456'),
    {
      maxBytes: 8,
      pdfjsLib: pdfjsLegacy,
    },
  );
  assert.equal(tinyOver.ok, false);
});

test('native PDF text extraction classifies usable, empty, and page-number-only pages', async () => {
  const bytes = await createSamplePdfBytes();
  const loaded = await loadPdfDocumentForOcr(bytes, {
    fileName: 'sample.pdf',
    pdfjsLib: pdfjsLegacy,
  });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.pageCount, 4);

  try {
    const p1 = await extractNativePageText(await loaded.pdfDoc.getPage(1), {
      pageNumber: 1,
    });
    assert.equal(p1.method, 'native');
    assert.equal(p1.confidence, null);
    assert.equal(p1.classification.hasUsableText, true);
    assert.ok(p1.text.includes('REVIX Native Document Header'));

    const p2 = await extractNativePageText(await loaded.pdfDoc.getPage(2), {
      pageNumber: 2,
    });
    assert.equal(p2.classification.hasUsableText, false);
    assert.equal(p2.classification.isEmpty, true);

    const p3 = await extractNativePageText(await loaded.pdfDoc.getPage(3), {
      pageNumber: 3,
    });
    assert.equal(p3.classification.hasUsableText, false);
    assert.equal(p3.classification.isMinimal, true);

    const emptyClassify = classifyPageTextLayer({ items: [{ str: 'Page 12 of 20' }] });
    assert.equal(emptyClassify.hasUsableText, false);
  } finally {
    await loaded.destroy();
  }
});

test('PDF coordinate pipeline accurately maps rotated, cropped, scaled, and preprocessed boxes', () => {
  const rotations = [0, 90, 180, 270];
  const viewBox = [50, 100, 550, 700]; // Non-zero CropBox/MediaBox origin (500 x 600 pt)
  const scale = 200 / 72;

  for (const rot of rotations) {
    const vp = computeViewportMatrix({ viewBox, scale, rotation: rot });
    const inv = invertAffineMatrix(vp.transform);
    assert.equal(inv.length, 6);

    const pdfBox = { minX: 120, minY: 220, maxX: 260, maxY: 250 };
    const imgBox = mapPdfBoxToImageSpace(pdfBox, vp);
    const roundTrip = mapImageBoxToPdfSpace(imgBox, vp);

    assert.ok(Math.abs(roundTrip.minX - pdfBox.minX) < 0.05);
    assert.ok(Math.abs(roundTrip.maxX - pdfBox.maxX) < 0.05);
    assert.ok(Math.abs(roundTrip.minY - pdfBox.minY) < 0.05);
    assert.ok(Math.abs(roundTrip.maxY - pdfBox.maxY) < 0.05);
    assert.ok(roundTrip.boxWidthPt > 0 && roundTrip.boxHeightPt > 0);
  }

  // Verify preprocessing + region un-mapping chain
  const preBox = { x0: 20, y0: 40, x1: 120, y1: 80 };
  const mappedSource = mapPreprocessedBoxToSource(preBox, {
    scale: 2,
    rotateDeg: 0,
    preprocessedWidth: 400,
    preprocessedHeight: 400,
    offsetX: 100,
    offsetY: 50,
  });
  assert.deepEqual(mappedSource, { x0: 110, y0: 70, x1: 160, y1: 90 });

  // Verify bounded DPI render config clamps huge pages
  const cfg = computePdfRenderConfig({
    pageWidthPt: 5000,
    pageHeightPt: 5000,
    dpi: 300,
    maxPixels: OCR_LIMITS.maxPdfRenderPixels,
  });
  assert.equal(cfg.clamped, true);
  assert.ok(cfg.width * cfg.height <= OCR_LIMITS.maxPdfRenderPixels);
});

test('PdfOcrQueue handles automatic/force-OCR strategies, cancellation, retry, and text editing', async () => {
  const bytes = await createSamplePdfBytes();
  const loaded = await loadPdfDocumentForOcr(bytes, { pdfjsLib: pdfjsLegacy });
  try {
    const mockWorker = {
      recognize: async () => ({
        ok: true,
        raw: {
          text: 'Scanned OCR Text',
          confidence: 91.5,
          words: [
            {
              text: 'Scanned',
              confidence: 94,
              bbox: { x0: 40, y0: 50, x1: 140, y1: 80 },
            },
            { text: 'OCR', confidence: 88, bbox: { x0: 150, y0: 50, x1: 210, y1: 80 } },
          ],
          lines: [
            {
              text: 'Scanned OCR Text',
              confidence: 91.5,
              bbox: { x0: 40, y0: 50, x1: 260, y1: 80 },
            },
          ],
          paragraphs: [],
        },
      }),
      cancel: async () => {},
    };
    const mockRender = async (pageProxy) => {
      const vp = pageProxy.getViewport({
        scale: 200 / 72,
        rotation: pageProxy.rotate || 0,
      });
      const w = Math.floor(vp.width);
      const h = Math.floor(vp.height);
      return {
        rgba: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
        dpi: 200,
        effectiveScale: vp.scale,
        clamped: false,
        viewportMeta: {
          width: w,
          height: h,
          transform: Array.from(vp.transform),
          viewBox: vp.viewBox,
          scale: vp.scale,
          rotation: vp.rotation,
        },
        byteLength: w * h * 4,
      };
    };

    const queue = new PdfOcrQueue();
    queue.initPages([1, 2], { mode: 'auto' });
    const runRes = await queue.run({
      pdfDoc: loaded.pdfDoc,
      workerManager: mockWorker,
      renderPageFn: mockRender,
    });
    assert.equal(runRes.ok, true);
    assert.equal(queue.getItem(1).selectedMethod, 'native');
    assert.equal(queue.getItem(2).selectedMethod, 'ocr');
    assert.ok(queue.getItem(2).result.words[0].pdfBox.boxWidthPt > 0);

    // Edit, undo, redo, reset
    assert.equal(queue.updatePageText(2, 'Edited OCR Line'), true);
    assert.equal(queue.getItem(2).correctedText, 'Edited OCR Line');
    assert.equal(queue.undoPageText(2), true);
    assert.equal(queue.getItem(2).correctedText, 'Scanned OCR Text');
    assert.equal(queue.redoPageText(2), true);
    assert.equal(queue.resetPageText(2), true);
    assert.equal(queue.getItem(2).correctedText, 'Scanned OCR Text');

    // Cancellation & retry retain completed pages
    const cancelQueue = new PdfOcrQueue();
    cancelQueue.initPages([1, 2, 3], { mode: 'auto' });
    let callIdx = 0;
    await cancelQueue.run({
      pdfDoc: loaded.pdfDoc,
      recognizePageFn: async ({ pageNumber }) => {
        callIdx++;
        if (callIdx === 2) {
          await cancelQueue.cancelAll();
          return { ok: false, cancelled: true };
        }
        return recognizePdfPage({
          pageProxy: await loaded.pdfDoc.getPage(pageNumber),
          pageNumber,
          mode: 'auto',
          workerManager: mockWorker,
          renderPageFn: mockRender,
        });
      },
    });
    assert.equal(cancelQueue.getItem(1).status, 'complete');
    assert.equal(cancelQueue.getItem(2).status, 'cancelled');
    assert.equal(cancelQueue.getItem(3).status, 'cancelled');
    assert.equal(cancelQueue.prepareRetryFailed(), 2);
  } finally {
    await loaded.destroy();
  }
});

test('generateSearchablePdf embeds invisible text on OCR pages without duplicating native pages and blocks unsupported scripts', async () => {
  const bytes = await createSamplePdfBytes();
  const pageResults = [
    {
      pageNumber: 1,
      method: 'native',
      text: 'REVIX Native Document Header',
      words: [],
    },
    {
      pageNumber: 2,
      method: 'ocr',
      text: 'Scanned Invoice Total',
      hasTextCorrections: true,
      words: [
        {
          text: 'Scanned',
          confidence: 95,
          pdfBox: {
            baselineX: 72,
            baselineY: 700,
            boxWidthPt: 60,
            boxHeightPt: 14,
            angleDeg: 0,
          },
        },
        {
          text: 'Invoice',
          confidence: 96,
          pdfBox: {
            baselineX: 140,
            baselineY: 700,
            boxWidthPt: 55,
            boxHeightPt: 14,
            angleDeg: 0,
          },
        },
      ],
    },
    {
      pageNumber: 4,
      method: 'ocr',
      text: 'RotatedLabel',
      words: [
        {
          text: 'RotatedLabel',
          confidence: 92,
          pdfBox: {
            baselineX: 120,
            baselineY: 200,
            boxWidthPt: 80,
            boxHeightPt: 14,
            angleDeg: 90,
          },
        },
      ],
    },
  ];

  const exp = await generateSearchablePdf({
    pdfBytes: bytes,
    pageResults,
    fileName: 'report.pdf',
  });
  assert.equal(exp.ok, true);
  assert.equal(exp.fileName, 'report-searchable.pdf');
  assert.equal(exp.stats.nativePagesPreserved, 1);
  assert.equal(exp.stats.ocrPagesCount, 2);
  assert.equal(exp.stats.embeddedWordCount, 3);
  assert.ok(exp.warnings.some((w) => w.toLowerCase().includes('digital signature')));

  // Verify genuine invisible text rendering mode (`3 Tr`) in PDF content stream of page 2
  const outDoc = await PDFDocument.load(exp.bytes);
  const p2 = outDoc.getPage(1);
  const contentsRef = p2.node.Contents();
  const refs = contentsRef.asArray ? contentsRef.asArray() : [contentsRef];
  let streamText = '';
  for (const ref of refs) {
    const obj = outDoc.context.lookup(ref);
    if (obj instanceof PDFRawStream) {
      const filter = obj.dict.lookup(PDFName.of('Filter'));
      const raw =
        filter?.toString() === '/FlateDecode'
          ? zlib.inflateSync(obj.contents)
          : obj.contents;
      streamText += Buffer.from(raw).toString('latin1') + '\n';
    }
  }
  assert.ok(
    streamText.includes('3 Tr'),
    'Expected PDF invisible text rendering operator 3 Tr',
  );
  assert.equal(outDoc.getPage(3).getRotation().angle, 90);

  // Verify independently via PDF.js text extraction
  const verifyLoaded = await loadPdfDocumentForOcr(exp.bytes, { pdfjsLib: pdfjsLegacy });
  try {
    const p1Text = await extractNativePageText(await verifyLoaded.pdfDoc.getPage(1), {
      pageNumber: 1,
    });
    const p2Text = await extractNativePageText(await verifyLoaded.pdfDoc.getPage(2), {
      pageNumber: 2,
    });
    const p4Text = await extractNativePageText(await verifyLoaded.pdfDoc.getPage(4), {
      pageNumber: 4,
    });
    // Native page 1 must not be duplicated
    assert.equal(p1Text.text.match(/REVIX Native Document Header/g)?.length || 0, 1);
    assert.ok(p2Text.text.includes('Scanned'));
    assert.ok(p2Text.text.includes('Invoice'));
    assert.ok(p4Text.text.includes('RotatedLabel'));
  } finally {
    await verifyLoaded.destroy();
  }

  // Unsupported complex script (Devanagari / CJK) must block lossy searchable PDF export by default
  const blocked = await generateSearchablePdf({
    pdfBytes: bytes,
    pageResults: [
      {
        pageNumber: 2,
        method: 'ocr',
        text: 'नमस्ते Hello',
        words: [
          {
            text: 'नमस्ते',
            confidence: 90,
            pdfBox: {
              baselineX: 72,
              baselineY: 700,
              boxWidthPt: 50,
              boxHeightPt: 14,
              angleDeg: 0,
            },
          },
          {
            text: 'Hello',
            confidence: 95,
            pdfBox: {
              baselineX: 130,
              baselineY: 700,
              boxWidthPt: 40,
              boxHeightPt: 14,
              angleDeg: 0,
            },
          },
        ],
      },
    ],
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blockedByScript, true);

  // Filename idempotency & PDF OCR JSON/ZIP exports
  assert.equal(resolveSearchablePdfFilename('report.pdf'), 'report-searchable.pdf');
  assert.equal(
    resolveSearchablePdfFilename('report-searchable.pdf'),
    'report-searchable.pdf',
  );
  assert.equal(
    resolveSearchablePdfFilename('my-custom.pdf', { customFileName: true }),
    'my-custom.pdf',
  );
  const jsonExp = exportPdfOcrJson({ pageResults, fileName: 'report.pdf' });
  assert.equal(jsonExp.ok, true);
  assert.equal(jsonExp.fileName, 'report-ocr.json');
  const zipExp = exportPdfOcrZip({ pageResults, fileName: 'report.pdf' });
  assert.equal(zipExp.ok, true);
  assert.equal(zipExp.fileName, 'report-ocr.zip');
});

test('PdfWorkspaceSession.getOcrSourceSummary returns selectedPageNumbers without ReferenceError/TypeError', async () => {
  const bytes = await createSamplePdfBytes();
  const session = new PdfWorkspaceSession();
  await session.open(bytes, { fileName: 'multi.pdf', fileSize: bytes.length });
  try {
    const pages = session.getPages();
    assert.equal(pages.length, 4);
    session.toggleSelect(pages[1].id);
    session.toggleSelect(pages[3].id);
    session.setPage(2);

    const summary = session.getOcrSourceSummary();
    assert.equal(summary.loaded, true);
    assert.equal(summary.currentPage, 2);
    assert.deepEqual(summary.selectedPageNumbers, [2, 4]);
    assert.equal(typeof summary.hasEdits, 'boolean');
    assert.equal(Array.isArray(summary.editReasons), true);
  } finally {
    await session.close();
  }
});
