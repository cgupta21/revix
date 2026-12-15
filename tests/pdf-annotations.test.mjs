import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ANNOTATION_LIMITS } from '../src/pdf/annotations/limits.js';
import { AnnotationError, AnnotationStore } from '../src/pdf/annotations/store.js';
import { hitTestStroke, simplifyStrokePoints } from '../src/pdf/annotations/strokes.js';
import {
  clientRectsToPdfQuads,
  isPointInQuads,
  mergeLineRects,
} from '../src/pdf/annotations/text-markup.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';

async function createSamplePdf(specs, { withExistingAnnot = false } = {}) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || `Page ${i + 1}`, {
      x: 36,
      y: spec.height - 48,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
    if (withExistingAnnot && i === 0) {
      const existingDict = doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Text'),
        Rect: doc.context.obj([20, 20, 40, 40]),
        Contents: PDFString.of('Pre-existing PDF note'),
      });
      page.node.set(
        PDFName.of('Annots'),
        doc.context.obj([doc.context.register(existingDict)]),
      );
    }
  }
  return doc.save();
}

test('annotation creation, validation, and invalid rejection', () => {
  const store = new AnnotationStore();
  const ink = store.createAnnotation('page-1', {
    type: 'ink',
    subtype: 'pen',
    color: '#2b2d21',
    strokeWidth: 3,
    opacity: 0.9,
    points: [
      { x: 10, y: 10 },
      { x: 50, y: 50 },
    ],
  });
  assert.ok(ink.id.startsWith('ann-'));
  assert.equal(ink.pageId, 'page-1');
  assert.equal(ink.points.length, 2);

  assert.throws(
    () =>
      store.createAnnotation('page-1', {
        type: 'ink',
        points: [{ x: Number.NaN, y: 10 }],
      }),
    (err) => err instanceof AnnotationError && err.code === 'invalid_stroke',
  );

  assert.throws(
    () =>
      store.createAnnotation('page-1', {
        type: 'highlight',
        quads: [],
      }),
    (err) => err instanceof AnnotationError && err.code === 'invalid_quads',
  );

  assert.throws(
    () =>
      store.createAnnotation('page-1', {
        type: 'note',
        x: 100,
        y: 200,
        text: 'a'.repeat(ANNOTATION_LIMITS.maxCommentLength + 1),
      }),
    (err) => err instanceof AnnotationError && err.code === 'comment_limit',
  );

  store.destroy();
});

test('stroke simplification, point budget, and whole-stroke eraser', () => {
  const collinear = [];
  for (let i = 0; i <= 20; i++) {
    collinear.push({ x: i * 5, y: i * 5 });
  }
  const simplified = simplifyStrokePoints(collinear, 0.5, 100);
  assert.equal(simplified.length, 2);

  const bounded = simplifyStrokePoints(
    Array.from({ length: 120 }, (_, i) => ({
      x: i * 3,
      y: Math.sin(i) * 20,
    })),
    0.01,
    25,
  );
  assert.ok(bounded.length <= 25);

  const store = new AnnotationStore();
  const stroke = store.createAnnotation('page-1', {
    type: 'ink',
    points: [
      { x: 10, y: 20 },
      { x: 100, y: 20 },
    ],
    strokeWidth: 4,
  });
  assert.equal(hitTestStroke(stroke, { x: 55, y: 23 }, 6), true);
  assert.equal(hitTestStroke(stroke, { x: 55, y: 60 }, 6), false);

  const erased = store.eraseStrokeAt('page-1', { x: 55, y: 22 }, 6);
  assert.equal(erased.id, stroke.id);
  assert.equal(store.getPageAnnotations('page-1').length, 0);
  store.destroy();
});

test('text markup quad geometry and sticky note editing', () => {
  const merged = mergeLineRects([
    { left: 10, top: 20, width: 30, height: 12 },
    { left: 41, top: 20, width: 25, height: 12 },
    { left: 10, top: 40, width: 40, height: 12 },
  ]);
  assert.equal(merged.length, 2);

  const quads = clientRectsToPdfQuads(
    [{ left: 110, top: 120, width: 80, height: 16 }],
    { left: 100, top: 100 },
    { pageWidth: 400, pageHeight: 600, originX: 0, originY: 0, scale: 1, rotation: 0 },
  );
  assert.equal(quads.length, 1);
  assert.equal(isPointInQuads(quads, { x: quads[0].x + 5, y: quads[0].y + 5 }), true);

  const store = new AnnotationStore();
  const note = store.createAnnotation('page-1', {
    type: 'note',
    x: 120,
    y: 300,
    text: 'Initial note',
    author: 'Reviewer',
  });
  const updated = store.updateAnnotation('page-1', note.id, {
    text: 'Updated note',
    collapsed: true,
  });
  assert.equal(updated.text, 'Updated note');
  assert.equal(updated.author, 'Reviewer');
  assert.equal(updated.collapsed, true);
  store.destroy();
});

test('annotation resource limits enforcement', () => {
  const store = new AnnotationStore();
  const tightLimits = {
    ...ANNOTATION_LIMITS,
    maxAnnotationsPerPage: 2,
    maxAnnotationsPerDocument: 3,
  };
  store.createAnnotation(
    'page-1',
    { type: 'note', x: 10, y: 10, text: '1' },
    tightLimits,
  );
  store.createAnnotation(
    'page-1',
    { type: 'note', x: 20, y: 20, text: '2' },
    tightLimits,
  );
  assert.throws(
    () =>
      store.createAnnotation(
        'page-1',
        { type: 'note', x: 30, y: 30, text: '3' },
        tightLimits,
      ),
    (err) => err instanceof AnnotationError && err.code === 'page_limit',
  );
  store.destroy();
});

test('history, page duplication/deletion, and export baseline with annotations', async () => {
  const bytes = await createSamplePdf([{ width: 400, height: 600 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'ann.pdf');
  const store = new AnnotationStore();
  const [p1] = processor.getPages();

  const history = new DocumentHistory();
  history.initialize({
    ...processor.getStateSnapshot(),
    selectedIds: [],
    currentPage: 1,
    annotations: store.getSnapshot(),
  });
  assert.equal(history.isModifiedFromExportBaseline(), false);

  const hl = store.createAnnotation(p1.id, {
    type: 'highlight',
    quads: [{ x: 36, y: 540, width: 80, height: 14 }],
    color: '#ffc93c',
    opacity: 0.35,
  });
  history.record(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      annotations: store.getSnapshot(),
    },
    'Highlight text',
  );
  assert.equal(history.isModifiedFromExportBaseline(), true);

  const [dupId] = processor.duplicatePages([p1.id]);
  const dupAnns = store.duplicatePageAnnotations(p1.id, dupId);
  assert.equal(dupAnns.length, 1);
  assert.notEqual(dupAnns[0].id, hl.id);

  // Undo reverts duplication and restores 1 page
  const prev = history.undo();
  processor.restoreStateSnapshot(prev);
  store.restoreSnapshot(prev.annotations);
  assert.equal(processor.pageCount, 1);
  assert.equal(history.isModifiedFromExportBaseline(), false);

  processor.destroy();
  store.destroy();
});

test('native PDF annotation export preserves existing annotations and serializes dictionaries', async () => {
  const bytes = await createSamplePdf(
    [
      { width: 400, height: 600, label: 'Native P1' },
      { width: 400, height: 600, label: 'Native P2' },
    ],
    { withExistingAnnot: true },
  );
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'native.pdf');
  const store = new AnnotationStore();
  const [p1, p2] = processor.getPages();

  store.createAnnotation(p1.id, {
    type: 'ink',
    points: [
      { x: 20, y: 100 },
      { x: 120, y: 140 },
    ],
    color: '#2b2d21',
    strokeWidth: 2,
  });
  store.createAnnotation(p1.id, {
    type: 'highlight',
    quads: [{ x: 36, y: 540, width: 90, height: 14 }],
  });
  store.createAnnotation(p1.id, {
    type: 'underline',
    quads: [{ x: 36, y: 510, width: 90, height: 14 }],
  });
  store.createAnnotation(p1.id, {
    type: 'strikethrough',
    quads: [{ x: 36, y: 480, width: 90, height: 14 }],
  });
  store.createAnnotation(p2.id, {
    type: 'note',
    x: 150,
    y: 300,
    text: 'Native comment body',
    author: 'QA',
  });

  const exported = await processor.exportBytes(null, store, 'native');
  const reloaded = await PDFDocument.load(exported, { ignoreEncryption: false });
  assert.equal(reloaded.getPageCount(), 2);

  const p1Annots = reloaded.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  // 1 pre-existing Text annot + 4 new annots = 5
  assert.equal(p1Annots.size(), 5);

  const subtypes = [];
  for (let i = 0; i < p1Annots.size(); i++) {
    const dict = reloaded.context.lookup(p1Annots.get(i), PDFDict);
    subtypes.push(dict.get(PDFName.of('Subtype')).toString());
  }
  assert.deepEqual(subtypes, ['/Text', '/Ink', '/Highlight', '/Underline', '/StrikeOut']);

  // Verify extract retains page 2 note
  const extracted = await processor.extractPages([p2.id], 'p2', null, store, 'native');
  const extDoc = await PDFDocument.load(extracted.bytes);
  const extAnnots = extDoc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  assert.equal(extAnnots.size(), 1);
  const noteDict = extDoc.context.lookup(extAnnots.get(0), PDFDict);
  assert.equal(noteDict.get(PDFName.of('Subtype')).toString(), '/Text');
  assert.equal(noteDict.get(PDFName.of('Contents')).decodeText(), 'Native comment body');

  processor.destroy();
  store.destroy();
});

test('flattened annotation export draws callout text and does not add PaperForge /Annots', async () => {
  const bytes = await createSamplePdf([{ width: 400, height: 600, label: 'Flat P1' }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'flat.pdf');
  const store = new AnnotationStore();
  const [p1] = processor.getPages();

  store.createAnnotation(p1.id, {
    type: 'ink',
    points: [
      { x: 40, y: 200 },
      { x: 180, y: 220 },
    ],
  });
  store.createAnnotation(p1.id, {
    type: 'note',
    x: 80,
    y: 400,
    text: 'Flattened note visible',
    author: 'Editor',
  });

  const exported = await processor.exportBytes(null, store, 'flatten');
  const reloaded = await PDFDocument.load(exported);
  const annots = reloaded.getPage(0).node.Annots();
  assert.equal(annots?.size() ?? 0, 0);

  const baselineExport = await processor.exportBytes(null, null, 'flatten');
  assert.ok(exported.byteLength > baselineExport.byteLength);

  const standardFontDataUrl = fileURLToPath(
    new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url),
  ).replace(/\\/g, '/');
  const loadingTask = pdfjsLegacy.getDocument({
    data: exported,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const pdfDoc = await loadingTask.promise;
    const page = await pdfDoc.getPage(1);
    const textContent = await page.getTextContent();
    const extracted = textContent.items.map((item) => item.str).join(' ');
    assert.match(extracted, /Flat P1/);
    assert.match(extracted, /\[Note - Editor\]/);
    assert.match(extracted, /Flattened note visible/);
  } finally {
    await loadingTask.destroy();
  }

  // Flattened export preserves pre-existing native annotations without adding PaperForge /Annots
  const withExistingBytes = await createSamplePdf(
    [{ width: 400, height: 600, label: 'Existing P1' }],
    { withExistingAnnot: true },
  );
  await processor.load(withExistingBytes, PDF_LIMITS, 'existing-flat.pdf');
  const [ep1] = processor.getPages();
  store.destroy();
  store.createAnnotation(ep1.id, {
    type: 'highlight',
    quads: [{ x: 36, y: 540, width: 90, height: 14 }],
  });
  const flatExisting = await processor.exportBytes(null, store, 'flatten');
  const flatExistingDoc = await PDFDocument.load(flatExisting);
  const preservedAnnots = flatExistingDoc
    .getPage(0)
    .node.lookup(PDFName.of('Annots'), PDFArray);
  assert.equal(preservedAnnots.size(), 1);
  const existingDict = flatExistingDoc.context.lookup(preservedAnnots.get(0), PDFDict);
  assert.equal(existingDict.get(PDFName.of('Subtype')).toString(), '/Text');
  assert.equal(
    existingDict.get(PDFName.of('Contents')).decodeText(),
    'Pre-existing PDF note',
  );

  processor.destroy();
  store.destroy();
});
