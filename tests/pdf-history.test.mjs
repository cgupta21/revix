import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, rgb } from 'pdf-lib';
import { DocumentHistory } from '../src/pdf/history.js';
import { PdfDocumentProcessor, PdfProcessorError } from '../src/pdf/processor.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';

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

function captureSnapshot(processor, selectedIds = [], currentPage = 1) {
  return {
    ...processor.getStateSnapshot(),
    selectedIds,
    currentPage,
  };
}

test('basic undo, redo, consecutive operations, and redo branch invalidation', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
    { width: 600, height: 800 },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);
  const history = new DocumentHistory();
  history.initialize(captureSnapshot(processor));

  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);

  const [p1, p2, p3] = processor.getPages();
  processor.rotatePages([p1.id], 90);
  assert.equal(history.record(captureSnapshot(processor, [p1.id], 1), 'Rotate P1'), true);

  processor.reorderPage(p1.id, 2);
  assert.equal(history.record(captureSnapshot(processor, [p1.id], 3), 'Move P1'), true);

  processor.reversePages();
  assert.equal(history.record(captureSnapshot(processor, [], 1), 'Reverse'), true);

  assert.equal(history.entryCount, 4);
  assert.equal(history.canUndo, true);

  // Undo Reverse -> [p2, p3, p1]
  const s1 = history.undo();
  processor.restoreStateSnapshot(s1);
  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    [p2.id, p3.id, p1.id],
  );
  assert.equal(history.canRedo, true);

  // Undo Move -> [p1, p2, p3] with P1 rotated 90°
  const s2 = history.undo();
  processor.restoreStateSnapshot(s2);
  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    [p1.id, p2.id, p3.id],
  );
  assert.equal(processor.getPageInfo(1).rotationDelta, 90);

  // Redo Move -> [p2, p3, p1]
  const r1 = history.redo();
  processor.restoreStateSnapshot(r1);
  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    [p2.id, p3.id, p1.id],
  );

  // New edit after undo clears redo branch
  processor.duplicatePages([p2.id]);
  history.record(captureSnapshot(processor, [p2.id], 1), 'Duplicate P2');
  assert.equal(history.canRedo, false);
  assert.equal(processor.pageCount, 4);

  processor.destroy();
});

test('delete, duplicate, blank page, merge, and insert source restoration', async () => {
  const bytesA = await createSamplePdf([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
  ]);
  const bytesB = await createSamplePdf([{ width: 595, height: 842 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytesA, PDF_LIMITS, 'a.pdf');
  const history = new DocumentHistory();
  history.initialize(captureSnapshot(processor));

  const [p1, p2] = processor.getPages();
  processor.deletePages([p2.id]);
  history.record(captureSnapshot(processor), 'Delete P2');
  assert.equal(processor.pageCount, 1);

  const inserted = await processor.insertPdfPages(bytesB, { name: 'b.pdf' });
  history.record(captureSnapshot(processor), 'Insert b.pdf', (id) =>
    processor.getSourceByteLength(id),
  );
  assert.equal(processor.pageCount, 2);

  processor.insertBlankPage({ width: 612, height: 792, orientation: 'landscape' });
  history.record(captureSnapshot(processor), 'Insert blank');
  assert.equal(processor.pageCount, 3);

  // Undo back to Delete P2 -> 1 page
  history.undo();
  processor.restoreStateSnapshot(history.undo());
  assert.equal(processor.pageCount, 1);
  assert.equal(processor.getPages()[0].id, p1.id);

  // Source B is still retained because Redo entry references it
  assert.equal(history.getReferencedSourceIds().has(inserted.sourceId), true);

  // New edit clears Redo branch; pruning releases unreferenced Source B
  processor.rotatePages([p1.id], 180);
  history.record(captureSnapshot(processor), 'Rotate P1 180°');
  const released = processor.retainSources(history.getReferencedSourceIds());
  assert.deepEqual(released, [inserted.sourceId]);

  processor.destroy();
});

test('reset to original document is undoable and preserves original bytes', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
  ]);
  const snapshotBytes = new Uint8Array(bytes);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);
  const history = new DocumentHistory();
  history.initialize(captureSnapshot(processor));

  const originalIds = processor.getPages().map((p) => p.id);
  processor.reversePages();
  processor.rotatePage(1, 90);
  history.record(captureSnapshot(processor), 'Reverse & rotate');

  const origState = processor.getOriginalStateSnapshot();
  processor.restoreStateSnapshot(origState);
  history.record(captureSnapshot(processor), 'Reset to original document');

  assert.deepEqual(
    processor.getPages().map((p) => p.id),
    originalIds,
  );
  assert.equal(processor.getPageInfo(1).rotationDelta, 0);

  // Undo the reset!
  const beforeReset = history.undo();
  processor.restoreStateSnapshot(beforeReset);
  assert.equal(processor.getPageInfo(1).rotationDelta, 90);
  assert.deepEqual(processor.getOriginalBytes(), snapshotBytes);
  processor.destroy();
});

test('export baseline and unsaved changes tracking without clearing history', async () => {
  const bytes = await createSamplePdf([{ width: 400, height: 600 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes);
  const history = new DocumentHistory();
  history.initialize(captureSnapshot(processor));

  assert.equal(history.isModifiedFromExportBaseline(), false);

  processor.rotatePage(1, 90);
  history.record(captureSnapshot(processor), 'Rotate 90°');
  assert.equal(history.isModifiedFromExportBaseline(), true);

  // Undo back to baseline clears modified state
  processor.restoreStateSnapshot(history.undo());
  assert.equal(history.isModifiedFromExportBaseline(), false);

  // Redo and export -> updates baseline, preserves history
  processor.restoreStateSnapshot(history.redo());
  assert.equal(history.isModifiedFromExportBaseline(), true);
  await processor.exportBytes();
  history.markExported();
  assert.equal(history.isModifiedFromExportBaseline(), false);
  assert.equal(history.canUndo, true);

  // Undoing after export marks document as differing from export baseline
  processor.restoreStateSnapshot(history.undo());
  assert.equal(history.isModifiedFromExportBaseline(), true);

  // Redoing back to exported state clears modified flag again
  processor.restoreStateSnapshot(history.redo());
  assert.equal(history.isModifiedFromExportBaseline(), false);
  processor.destroy();
});

test('history depth limit, memory limit, and source reference cleanup', async () => {
  const bytesA = await createSamplePdf([{ width: 400, height: 600 }]);
  const bytesB = await createSamplePdf([{ width: 500, height: 700 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytesA);

  const history = new DocumentHistory({ maxDepth: 3, maxMemoryBytes: 5000 });
  history.initialize(captureSnapshot(processor));

  const [p1] = processor.getPages();
  for (let i = 0; i < 5; i++) {
    processor.rotatePages([p1.id], 90);
    history.record(captureSnapshot(processor), `Rotate ${i + 1}`);
  }
  assert.equal(history.entryCount, 4); // maxDepth 3 + current
  assert.ok(history.evictedCount >= 2);

  // Memory budget eviction of unreferenced source bytes
  const memHistory = new DocumentHistory({
    maxDepth: 50,
    maxMemoryBytes: 1200,
  });
  memHistory.initialize(captureSnapshot(processor));
  const inserted = await processor.insertPdfPages(bytesB, { name: 'b.pdf' });
  memHistory.record(captureSnapshot(processor), 'Insert B', (id) =>
    processor.getSourceByteLength(id),
  );
  // Delete inserted page so source B becomes history-owned only
  const insertedPage = processor.getPages()[1];
  processor.deletePages([insertedPage.id]);
  memHistory.record(captureSnapshot(processor), 'Delete B page', (id) =>
    processor.getSourceByteLength(id),
  );

  // Since bytesB > 2500 bytes, older entries holding bytesB are evicted
  assert.ok(memHistory.evictedCount >= 1);
  const released = processor.retainSources(memHistory.getReferencedSourceIds());
  assert.deepEqual(released, [inserted.sourceId]);
  processor.destroy();
});

test('no-op operations, failed operation atomicity, and session isolation', async () => {
  const bytes = await createSamplePdf([{ width: 400, height: 600 }]);
  const processor1 = new PdfDocumentProcessor();
  const processor2 = new PdfDocumentProcessor();
  await processor1.load(bytes);
  await processor2.load(bytes);

  const history1 = new DocumentHistory();
  const history2 = new DocumentHistory();
  history1.initialize(captureSnapshot(processor1));
  history2.initialize(captureSnapshot(processor2));

  // No-op reorder does not create duplicate entry
  const [p1] = processor1.getPages();
  processor1.reorderPage(p1.id, 0);
  const recorded = history1.record(captureSnapshot(processor1), 'No-op reorder');
  assert.equal(recorded, false);
  assert.equal(history1.entryCount, 1);

  // Failed operation does not alter state or history
  await assert.rejects(
    async () => processor1.deletePages([p1.id]),
    (err) => err instanceof PdfProcessorError && err.code === 'empty_document',
  );
  assert.equal(processor1.pageCount, 1);
  assert.equal(history1.entryCount, 1);

  // Session isolation: mutating processor1/history1 leaves processor2/history2 untouched
  processor1.duplicatePages([p1.id]);
  history1.record(captureSnapshot(processor1), 'Dup in 1');
  assert.equal(history1.entryCount, 2);
  assert.equal(history2.entryCount, 1);
  assert.equal(processor2.pageCount, 1);

  processor1.destroy();
  processor2.destroy();
});
