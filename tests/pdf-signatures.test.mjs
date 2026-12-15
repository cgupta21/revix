import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ContentObjectStore } from '../src/pdf/editor/objects.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';
import { SIGNATURE_LIMITS } from '../src/pdf/signatures/limits.js';
import {
  SignatureError,
  SignatureStore,
  trimTransparentImageBounds,
} from '../src/pdf/signatures/store.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
    'DQottAAAAABJRU5ErkJggg==',
  'base64',
);

async function createSamplePdf(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || `Page ${i + 1}`, {
      x: 50,
      y: spec.height - 60,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return doc.save();
}

test('signature stroke validation, bounds, and typed/drawn/image definitions', () => {
  const store = new SignatureStore();

  assert.throws(
    () => store.createDefinition({ kind: 'drawn', strokes: [] }),
    SignatureError,
  );
  assert.throws(
    () =>
      store.createDefinition({
        kind: 'drawn',
        strokes: [{ points: [{ x: Number.NaN, y: 10 }] }],
      }),
    SignatureError,
  );
  assert.throws(
    () => store.createDefinition({ kind: 'typed', text: '   ' }),
    SignatureError,
  );
  assert.throws(
    () => store.createDefinition({ kind: 'typed', text: 'Signed 😀' }),
    SignatureError,
  );

  const drawn = store.createDefinition({
    kind: 'drawn',
    category: 'signature',
    name: 'Ink Sig',
    strokes: [
      {
        color: '#1f2328',
        strokeWidth: 3,
        points: [
          { x: 10, y: 20 },
          { x: 90, y: 50 },
        ],
      },
    ],
  });
  assert.ok(drawn.id.startsWith('sigdef-'));
  assert.ok(drawn.width >= SIGNATURE_LIMITS.minWidthPt);

  const typed = store.createDefinition({
    kind: 'typed',
    category: 'initials',
    text: 'JD',
    fontFamily: 'times',
    fontSize: 24,
  });
  assert.equal(typed.category, 'initials');
  assert.equal(typed.text, 'JD');

  const renamed = store.renameDefinition(typed.id, 'Jane Initials');
  assert.equal(renamed.name, 'Jane Initials');
  const dup = store.duplicateDefinition(typed.id);
  assert.equal(dup.name, 'Jane Initials (Copy)');
});

test('transparent image trimming, asset reuse, and definition/placement separation', () => {
  // 4x4 RGBA buffer with opaque pixel only at (1,1)..(2,2)
  const rgba = new Uint8ClampedArray(4 * 4 * 4);
  for (const [x, y] of [
    [1, 1],
    [2, 2],
  ]) {
    const idx = (y * 4 + x) * 4;
    rgba[idx + 3] = 255;
  }
  const trimmed = trimTransparentImageBounds(rgba, 4, 4);
  assert.deepEqual(trimmed, { x: 1, y: 1, width: 2, height: 2 });

  const contentStore = new ContentObjectStore();
  const asset = contentStore.registerImageAsset({
    name: 'sig.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });

  const sigStore = new SignatureStore();
  const def = sigStore.createDefinition({
    kind: 'image',
    assetId: asset.assetId,
    width: 120,
    height: 40,
  });
  const p1 = sigStore.placeFromDefinition('page-1', def.id, { x: 50, y: 80 });
  const p2 = sigStore.placeFromDefinition('page-2', def.id, { x: 60, y: 90 });
  assert.equal(p1.assetId, p2.assetId);

  // Removing reusable definition must NOT delete already-placed instances
  assert.equal(sigStore.removeDefinition(def.id), true);
  assert.equal(sigStore.getPagePlacements('page-1').length, 1);
  assert.equal(sigStore.getPagePlacements('page-2').length, 1);
  assert.ok(sigStore.getActiveAssetIds().has(asset.assetId));

  contentStore.destroy();
  sigStore.clear();
});

test('drawn, typed, and image signatures export into PDF and preserve text/history', async () => {
  const bytes = await createSamplePdf([
    { width: 612, height: 792, label: 'Contract Body' },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'contract.pdf');
  const [page1] = processor.getPages();

  const contentStore = new ContentObjectStore();
  const sigStore = new SignatureStore();
  const history = new DocumentHistory();

  const capture = () => ({
    ...processor.getStateSnapshot(),
    selectedIds: [],
    currentPage: 1,
    contentObjects: contentStore.getSnapshot(),
    selectedObjectId: null,
    annotations: [],
    selectedAnnotationId: null,
    customizations: [],
    selectedCustomizationId: null,
    signatures: sigStore.getSnapshot(),
    selectedSignatureId: null,
    forms: { hasXFA: false, signatureFields: [], unsupportedFields: [], fields: [] },
    selectedFieldId: null,
  });
  history.initialize(capture(), 'Loaded');

  const drawnDef = sigStore.createDefinition({
    kind: 'drawn',
    strokes: [
      {
        color: '#2b2d21',
        strokeWidth: 2.5,
        points: [
          { x: 5, y: 5 },
          { x: 60, y: 25 },
        ],
      },
    ],
  });
  const typedDef = sigStore.createDefinition({
    kind: 'typed',
    text: 'Alex Mercer',
    fontFamily: 'times',
    fontSize: 22,
  });
  const asset = contentStore.registerImageAsset({
    name: 'stamp.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });
  const imgDef = sigStore.createDefinition({
    kind: 'image',
    assetId: asset.assetId,
    width: 90,
    height: 40,
  });

  sigStore.placeFromDefinition(page1.id, drawnDef.id, { x: 80, y: 120 });
  sigStore.placeFromDefinition(page1.id, typedDef.id, { x: 220, y: 120 });
  const imgPlaced = sigStore.placeFromDefinition(page1.id, imgDef.id, { x: 400, y: 120 });
  sigStore.updatePlacement(page1.id, imgPlaced.id, { rotation: 15, opacity: 0.8 });

  history.record(
    capture(),
    'Placed signatures',
    (id) => processor.getSourceByteLength(id),
    (id) => contentStore.getAssetByteLength(id),
  );
  assert.equal(history.isModifiedFromExportBaseline(), true);

  const exported = await processor.exportBytes(contentStore, null, 'native', null, null, {
    signatureStore: sigStore,
  });

  const standardFontDataUrl = fileURLToPath(
    new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url),
  ).replace(/\\/g, '/');
  const task = pdfjsLegacy.getDocument({
    data: exported,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const pdfDoc = await task.promise;
    const text = (await (await pdfDoc.getPage(1)).getTextContent()).items
      .map((i) => i.str)
      .join(' ');
    assert.match(text, /Contract Body/);
    assert.match(text, /Alex Mercer/);
  } finally {
    await task.destroy();
  }

  // Undo clears placed signatures; redo restores them
  const undone = history.undo();
  sigStore.restoreSnapshot(undone.signatures);
  assert.equal(sigStore.getPagePlacements(page1.id).length, 0);

  const redone = history.redo();
  sigStore.restoreSnapshot(redone.signatures);
  assert.equal(sigStore.getPagePlacements(page1.id).length, 3);

  processor.destroy();
  contentStore.destroy();
  sigStore.clear();
  history.clear();
});
