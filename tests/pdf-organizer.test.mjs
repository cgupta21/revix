import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, rgb } from 'pdf-lib';
import { unzipSync } from 'fflate';
import { PdfDocumentProcessor, PdfProcessorError } from '../src/pdf/processor.js';
import { PDF_LIMITS, parsePageRanges, sanitizeFilename } from '../src/pdf/limits.js';
import { createZipArchive } from '../src/pdf/zip-bundle.js';

async function createSamplePdf(specs) {
  const doc = await PDFDocument.create();
  for (const spec of specs) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || 'Page', {
      x: 24,
      y: spec.height - 40,
      size: 12,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return doc.save();
}

test('stable page IDs persist across reorder and reverse', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600, label: 'P1' },
    { width: 500, height: 700, label: 'P2' },
    { width: 600, height: 800, label: 'P3' },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);

  const initial = processor.getPages();
  const [id1, id2, id3] = initial.map((p) => p.id);

  processor.reorderPage(id1, 2);
  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    [id2, id3, id1],
  );

  processor.reversePages();
  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    [id1, id3, id2],
  );
  assert.equal(processor.hasUnsavedChanges, true);
  processor.destroy();
});

test('delete prevents empty document and duplicate creates new IDs', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);

  const [p1, p2] = processor.getPages();
  await assert.rejects(
    async () => processor.deletePages([p1.id, p2.id]),
    (err) => err instanceof PdfProcessorError && err.code === 'empty_document',
  );

  const created = processor.duplicatePages([p1.id]);
  assert.equal(created.length, 1);
  assert.notEqual(created[0], p1.id);
  assert.equal(processor.pageCount, 3);

  processor.deletePages([created[0]]);
  assert.equal(processor.pageCount, 2);
  processor.destroy();
});

test('insert blank page, insert external PDF, and rotate 90/180/270', async () => {
  const baseBytes = await createSamplePdf([{ width: 400, height: 600 }]);
  const extraBytes = await createSamplePdf([
    { width: 595, height: 842 },
    { width: 842, height: 595 },
  ]);

  const processor = new PdfDocumentProcessor();
  await processor.load(baseBytes);

  const blank = processor.insertBlankPage({
    width: 612,
    height: 792,
    orientation: 'landscape',
    positionIndex: 1,
  });
  assert.equal(blank.kind, 'blank');
  assert.equal(blank.width, 792);
  assert.equal(blank.height, 612);

  const inserted = await processor.insertPdfPages(extraBytes, {
    name: 'extra.pdf',
    positionIndex: 1,
  });
  assert.equal(inserted.insertedIds.length, 2);
  assert.equal(processor.pageCount, 4);

  const pages = processor.getPages();
  processor.rotatePages([pages[0].id, pages[1].id], 180);
  processor.rotatePages([pages[2].id], 270);

  const exported = await processor.exportBytes();
  const reloaded = await PDFDocument.load(exported, { ignoreEncryption: false });
  assert.equal(reloaded.getPageCount(), 4);
  assert.equal(reloaded.getPage(0).getRotation().angle, 180);
  assert.equal(reloaded.getPage(2).getRotation().angle, 270);
  processor.destroy();
});

test('merge multiple PDFs atomically rejects invalid input without mutating state', async () => {
  const bytesA = await createSamplePdf([{ width: 400, height: 600 }]);
  const bytesB = await createSamplePdf([
    { width: 500, height: 500 },
    { width: 600, height: 600 },
  ]);

  const processor = new PdfDocumentProcessor();
  await processor.load(bytesA, PDF_LIMITS, 'a.pdf');

  await assert.rejects(
    () =>
      processor.mergeDocuments([
        { useCurrentDocument: true },
        { name: 'bad.pdf', bytes: new TextEncoder().encode('not-a-pdf') },
      ]),
    (err) => err instanceof PdfProcessorError && err.code === 'invalid_header',
  );
  assert.equal(processor.pageCount, 1);

  const merged = await processor.mergeDocuments([
    { useCurrentDocument: true },
    { name: 'b.pdf', bytes: bytesB },
  ]);
  assert.equal(merged.pageCount, 3);
  const exported = await processor.exportBytes();
  const verify = await PDFDocument.load(exported);
  assert.equal(verify.getPageCount(), 3);
  processor.destroy();
});

test('extract selected pages without mutating source and split into ZIP', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600, label: '1' },
    { width: 400, height: 600, label: '2' },
    { width: 400, height: 600, label: '3' },
    { width: 400, height: 600, label: '4' },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'report.pdf');
  const pages = processor.getPages();

  const extracted = await processor.extractPages([pages[1].id, pages[3].id], 'report');
  assert.equal(extracted.pageCount, 2);
  assert.equal(processor.hasUnsavedChanges, false);
  assert.equal(processor.pageCount, 4);

  const rangeSplits = await processor.splitDocument({
    mode: 'ranges',
    rangesText: '1-2, 3-4',
    baseName: 'report.pdf',
  });
  assert.equal(rangeSplits.length, 2);

  const intervalSplits = await processor.splitDocument({
    mode: 'interval',
    interval: 3,
    baseName: 'report.pdf',
  });
  assert.equal(intervalSplits.length, 2);
  assert.equal(intervalSplits[0].pageCount, 3);
  assert.equal(intervalSplits[1].pageCount, 1);

  const zipBytes = createZipArchive(rangeSplits);
  const unzipped = unzipSync(zipBytes);
  assert.equal(Object.keys(unzipped).length, 2);
  processor.destroy();
});

test('state snapshot and restore support Phase 02C undo/redo', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);
  const snap = processor.getStateSnapshot();

  processor.reversePages();
  processor.rotatePage(1, 90);
  assert.equal(processor.hasUnsavedChanges, true);

  processor.restoreStateSnapshot(snap);
  assert.equal(processor.hasUnsavedChanges, false);
  assert.equal(processor.getPageInfo(1).width, 400);
  processor.destroy();
});

test('filename sanitization and page range validation', () => {
  assert.equal(sanitizeFilename('../../evil:name?.pdf', '.pdf'), '_.._evil_name_.pdf');
  assert.equal(sanitizeFilename('   ', '.pdf'), 'document.pdf');
  const ranges = parsePageRanges('1-2, 4', 5);
  assert.deepEqual(
    ranges.map((r) => r.indices),
    [[0, 1], [3]],
  );
  assert.throws(() => parsePageRanges('3-1', 5));
  assert.throws(() => parsePageRanges('1-9', 5));
});
