import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  pdfPointToScreen,
  pdfRectToScreen,
  screenDeltaToPdfDelta,
  screenPointToPdf,
} from '../src/pdf/editor/coordinates.js';
import { EDITOR_LIMITS, wrapTextLines } from '../src/pdf/editor/limits.js';
import { ContentEditorError, ContentObjectStore } from '../src/pdf/editor/objects.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';

const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
      'DQottAAAAABJRU5ErkJggg==',
    'base64',
  ),
);

async function createBasePdf(specs) {
  const doc = await PDFDocument.create();
  for (const spec of specs) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText('Base', {
      x: 24,
      y: spec.height - 36,
      size: 12,
      color: rgb(0.2, 0.2, 0.2),
    });
  }
  return doc.save();
}

test('object creation, validation, and unsupported character rejection', () => {
  const store = new ContentObjectStore();
  const textObj = store.createObject('page-1', {
    type: 'text',
    x: 50,
    y: 400,
    width: 180,
    height: 40,
    text: 'Hello PaperForge',
    fontFamily: 'helvetica',
    fontSize: 16,
    bold: true,
    italic: true,
    align: 'center',
    lineHeight: 1.4,
    opacity: 0.85,
  });
  assert.ok(textObj.id.startsWith('obj-'));
  assert.equal(textObj.pageId, 'page-1');
  assert.equal(textObj.bold, true);
  assert.equal(textObj.align, 'center');

  assert.throws(
    () =>
      store.createObject('page-1', {
        type: 'text',
        text: 'Hello 🚀',
      }),
    (err) => err instanceof ContentEditorError && err.code === 'unsupported_chars',
  );

  assert.throws(
    () =>
      store.createObject('page-1', {
        type: 'text',
        text: 'a'.repeat(EDITOR_LIMITS.maxTextLength + 1),
      }),
    (err) => err instanceof ContentEditorError && err.code === 'text_limit',
  );

  store.destroy();
});

test('coordinate conversion across zoom, rotation, and non-zero MediaBox origin', () => {
  const meta = {
    pageWidth: 600,
    pageHeight: 800,
    originX: 10,
    originY: 20,
    scale: 1.5,
    rotation: 90,
  };
  const screen = pdfPointToScreen(110, 220, meta);
  const roundTrip = screenPointToPdf(screen.x, screen.y, meta);
  assert.ok(Math.abs(roundTrip.x - 110) < 0.001);
  assert.ok(Math.abs(roundTrip.y - 220) < 0.001);

  const rect = pdfRectToScreen({ x: 50, y: 100, width: 120, height: 60 }, meta);
  assert.ok(Math.abs(rect.width - 90) < 0.001);
  assert.ok(Math.abs(rect.height - 180) < 0.001);

  const delta = screenDeltaToPdfDelta(30, -15, { scale: 2, rotation: 0 });
  assert.equal(delta.dx, 15);
  assert.equal(delta.dy, 7.5);
});

test('transformations, shapes, layer ordering, duplication, and alignment', () => {
  const store = new ContentObjectStore();
  const rect = store.createObject('page-1', {
    type: 'rounded-rect',
    x: 20,
    y: 20,
    width: 100,
    height: 60,
    fillColor: '#ffc93c',
    strokeColor: '#2b2d21',
    strokeWidth: 2,
    cornerRadius: 12,
  });
  const arrow = store.createObject('page-1', {
    type: 'arrow',
    x: 40,
    y: 40,
    width: 120,
    height: 24,
    transparentFill: true,
  });

  store.alignObjects('page-1', [rect.id], 'center-h', {
    pageWidth: 400,
    pageHeight: 600,
  });
  assert.equal(store.getObject('page-1', rect.id).x, 150);

  store.reorderLayer('page-1', rect.id, 'front');
  const ordered = store.getPageObjects('page-1');
  assert.deepEqual(
    ordered.map((o) => o.id),
    [arrow.id, rect.id],
  );

  const [dup] = store.duplicateObjects('page-1', [rect.id]);
  assert.notEqual(dup.id, rect.id);
  assert.equal(store.getPageObjects('page-1').length, 3);

  store.deleteObjects('page-1', [dup.id]);
  assert.equal(store.getPageObjects('page-1').length, 2);
  store.destroy();
});

test('image asset management, limits, and memory budget eviction', () => {
  const store = new ContentObjectStore();
  const asset = store.registerImageAsset({
    name: 'tiny.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });
  assert.ok(asset.assetId.startsWith('asset-'));

  assert.throws(
    () =>
      store.registerImageAsset({
        name: 'too-big.png',
        mimeType: 'image/png',
        bytes: TINY_PNG_BYTES,
        width: 5000,
        height: 10,
      }),
    (err) => err instanceof ContentEditorError && err.code === 'image_dimensions',
  );

  const imgObj = store.createObject('page-1', {
    type: 'image',
    assetId: asset.assetId,
    x: 10,
    y: 10,
    width: 40,
    height: 40,
  });

  const history = new DocumentHistory({ maxDepth: 50, maxMemoryBytes: 1200 });
  history.initialize({
    pages: [
      {
        id: 'page-1',
        kind: 'blank',
        width: 400,
        height: 600,
        baseRotation: 0,
        rotationDelta: 0,
      },
    ],
    structuralModified: false,
    selectedIds: [],
    currentPage: 1,
    contentObjects: store.getSnapshot(),
  });

  // Delete image object and add another edit so asset becomes history-only.
  store.deleteObjects('page-1', [imgObj.id]);
  history.record(
    {
      pages: [
        {
          id: 'page-1',
          kind: 'blank',
          width: 400,
          height: 600,
          baseRotation: 0,
          rotationDelta: 0,
        },
      ],
      structuralModified: false,
      selectedIds: [],
      currentPage: 1,
      contentObjects: store.getSnapshot(),
    },
    'Delete image',
    () => 0,
    (id) => store.getAssetByteLength(id),
  );

  // Restore via undo recovers image object and keeps asset alive.
  const restored = history.undo();
  store.restoreSnapshot(restored.contentObjects);
  assert.equal(store.getPageObjects('page-1').length, 1);
  assert.equal(store.getActiveAssetIds().has(asset.assetId), true);
  store.destroy();
});

test('page duplication, deletion, history baseline, and PDF export with objects', async () => {
  const baseBytes = await createBasePdf([{ width: 400, height: 600 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(baseBytes, PDF_LIMITS, 'doc.pdf');

  const store = new ContentObjectStore();
  const asset = store.registerImageAsset({
    name: 'badge.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });

  const [p1] = processor.getPages();
  const txt = store.createObject(p1.id, {
    type: 'text',
    x: 36,
    y: 480,
    width: 200,
    height: 40,
    text: 'Permanent Export Text',
    fontFamily: 'courier',
    fontSize: 14,
  });
  store.createObject(p1.id, {
    type: 'rect',
    x: 36,
    y: 400,
    width: 120,
    height: 50,
    fillColor: '#ffc93c',
  });
  store.createObject(p1.id, {
    type: 'image',
    assetId: asset.assetId,
    x: 200,
    y: 400,
    width: 48,
    height: 48,
  });

  // Duplicate page and its objects with independent IDs.
  const [dupPageId] = processor.duplicatePages([p1.id]);
  const dupObjs = store.duplicatePageObjects(p1.id, dupPageId);
  assert.equal(dupObjs.length, 3);
  assert.notEqual(dupObjs[0].id, txt.id);
  assert.equal(dupObjs[0].pageId, dupPageId);

  const history = new DocumentHistory();
  history.initialize({
    ...processor.getStateSnapshot(),
    selectedIds: [],
    currentPage: 1,
    contentObjects: store.getSnapshot(),
  });
  assert.equal(history.isModifiedFromExportBaseline(), false);

  store.updateObject(p1.id, txt.id, { x: 80 });
  history.record(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      contentObjects: store.getSnapshot(),
    },
    'Move text',
  );
  assert.equal(history.isModifiedFromExportBaseline(), true);

  const exported = await processor.exportBytes(store);
  history.markExported();
  assert.equal(history.isModifiedFromExportBaseline(), false);

  const reloaded = await PDFDocument.load(exported, { ignoreEncryption: false });
  assert.equal(reloaded.getPageCount(), 2);

  processor.destroy();
  store.destroy();
});

test('text integrity: spaces, multiline, wrapping, undo/redo, and exported PDF text', async () => {
  const baseBytes = await createBasePdf([{ width: 400, height: 600 }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(baseBytes, PDF_LIMITS, 'text-integrity.pdf');
  const store = new ContentObjectStore();
  const [p1] = processor.getPages();

  // Single-line text preserves spaces at 16pt in 160pt box
  const obj = store.createObject(p1.id, {
    type: 'text',
    x: 40,
    y: 450,
    width: 160,
    height: 80,
    text: 'Phase 03A Heading',
    fontFamily: 'helvetica',
    fontSize: 16,
  });
  assert.deepEqual(wrapTextLines(obj.text, obj.width, obj.fontSize, obj.fontFamily), [
    'Phase 03A Heading',
  ]);

  // Increasing fontSize triggers word wrapping without corrupting stored text
  const history = new DocumentHistory();
  history.initialize({
    ...processor.getStateSnapshot(),
    selectedIds: [],
    currentPage: 1,
    contentObjects: store.getSnapshot(),
  });

  const wrappedObj = store.updateObject(p1.id, obj.id, { fontSize: 20 });
  assert.equal(wrappedObj.text, 'Phase 03A Heading');
  assert.deepEqual(
    wrapTextLines(
      wrappedObj.text,
      wrappedObj.width,
      wrappedObj.fontSize,
      wrappedObj.fontFamily,
    ),
    ['Phase 03A', 'Heading'],
  );
  history.record(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      contentObjects: store.getSnapshot(),
    },
    'Resize font to 20pt',
  );

  // Multiline explicit newline text
  const multiObj = store.updateObject(p1.id, obj.id, {
    text: 'Line One\nLine Two',
    fontSize: 14,
  });
  assert.deepEqual(
    wrapTextLines(multiObj.text, multiObj.width, multiObj.fontSize, multiObj.fontFamily),
    ['Line One', 'Line Two'],
  );
  history.record(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      contentObjects: store.getSnapshot(),
    },
    'Multiline text',
  );

  // Undo & Redo preserve exact stored text
  store.restoreSnapshot(history.undo().contentObjects);
  assert.equal(store.getObject(p1.id, obj.id).text, 'Phase 03A Heading');
  assert.equal(store.getObject(p1.id, obj.id).fontSize, 20);

  // Export and extract text via PDF.js legacy build to verify words in order
  const exported = await processor.exportBytes(store);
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
    const extractedStrings = textContent.items.map((item) => item.str).join(' ');
    assert.match(extractedStrings, /Phase 03A/);
    assert.match(extractedStrings, /Heading/);
  } finally {
    await loadingTask.destroy();
  }

  store.restoreSnapshot(history.redo().contentObjects);
  assert.equal(store.getObject(p1.id, obj.id).text, 'Line One\nLine Two');

  processor.destroy();
  store.destroy();
});
