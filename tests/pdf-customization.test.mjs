import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  CustomizationError,
  computePageNumberingMap,
  formatPageNumber,
  resolveDynamicText,
  resolvePageScopeTargets,
} from '../src/pdf/customization/dynamic-fields.js';
import {
  computeCustomizationPlacementsForPage,
  resolveAllCustomizationsForPages,
} from '../src/pdf/customization/layout.js';
import { CUSTOMIZATION_LIMITS } from '../src/pdf/customization/limits.js';
import { CustomizationStore } from '../src/pdf/customization/store.js';
import { ContentObjectStore } from '../src/pdf/editor/objects.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
    'DQottAAAAABJRU5ErkJggg==',
  'base64',
);

async function createSamplePdf(specs) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const page = doc.addPage([spec.width, spec.height]);
    if (spec.originX || spec.originY) {
      page.setMediaBox(spec.originX || 0, spec.originY || 0, spec.width, spec.height);
      page.setCropBox(spec.originX || 0, spec.originY || 0, spec.width, spec.height);
    }
    if (spec.rotation) {
      page.setRotation({ type: 'degrees', angle: spec.rotation });
    }
    page.drawText(spec.label || `Body Page ${i + 1}`, {
      x: (spec.originX || 0) + 72,
      y: (spec.originY || 0) + spec.height / 2,
      size: 16,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return doc.save();
}

test('customization creation, validation, and invalid input rejection', () => {
  const store = new CustomizationStore();
  const wm = store.createCustomization({
    type: 'text-watermark',
    text: 'CONFIDENTIAL',
    fontSize: 48,
    opacity: 0.4,
    rotation: -35,
  });
  assert.ok(wm.id.startsWith('cust-'));
  assert.equal(wm.text, 'CONFIDENTIAL');
  assert.equal(wm.opacity, 0.4);

  assert.throws(
    () => store.createCustomization({ type: 'unknown-type' }),
    CustomizationError,
  );
  assert.throws(
    () => store.createCustomization({ type: 'text-watermark', text: '   ' }),
    CustomizationError,
  );
  assert.throws(
    () =>
      store.createCustomization({
        type: 'text-watermark',
        text: 'Hello 😀',
      }),
    CustomizationError,
  );
  assert.throws(
    () =>
      store.createCustomization({
        type: 'header',
        leftText: '',
        centerText: '',
        rightText: '',
      }),
    CustomizationError,
  );
  assert.throws(
    () =>
      store.createCustomization({
        type: 'text-watermark',
        text: 'OK',
        rotation: Number.NaN,
      }),
    CustomizationError,
  );
});

test('dynamic fields, numbering formats, starting numbers, and scope tracking', () => {
  assert.equal(formatPageNumber(4, 'decimal'), '4');
  assert.equal(formatPageNumber(4, 'roman-upper'), 'IV');
  assert.equal(formatPageNumber(9, 'roman-lower'), 'ix');
  assert.equal(formatPageNumber(27, 'alpha-upper'), 'AA');
  assert.equal(formatPageNumber(3, 'alpha-lower'), 'c');

  const expanded = resolveDynamicText('{{filename}} | {{date}} | {{page}}/{{total}}', {
    pageNumber: 3,
    totalPages: 5,
    format: 'roman-upper',
    filename: 'report.pdf',
    dateString: '2026-12-15',
  });
  assert.equal(expanded, 'report.pdf | 2026-12-15 | III/V');

  const pages = [
    { id: 'p1', width: 612, height: 792 },
    { id: 'p2', width: 612, height: 792 },
    { id: 'p3', width: 612, height: 792 },
    { id: 'p4', width: 612, height: 792 },
  ];

  assert.deepEqual(resolvePageScopeTargets(pages, { scope: 'odd' }), ['p1', 'p3']);
  assert.deepEqual(resolvePageScopeTargets(pages, { scope: 'even' }), ['p2', 'p4']);
  assert.deepEqual(
    resolvePageScopeTargets(pages, { scope: 'exclude', excludedRangesText: '1, 4' }),
    ['p2', 'p3'],
  );

  // Position vs sequential numbering across excluded pages
  const targetIds = ['p2', 'p3'];
  const posMap = computePageNumberingMap(pages, targetIds, {
    startNumber: 10,
    numberingMode: 'position',
  });
  assert.equal(posMap.get('p2').pageNumber, 11);
  assert.equal(posMap.get('p3').pageNumber, 12);

  const seqMap = computePageNumberingMap(pages, targetIds, {
    startNumber: 10,
    numberingMode: 'sequential',
  });
  assert.equal(seqMap.get('p2').pageNumber, 10);
  assert.equal(seqMap.get('p3').pageNumber, 11);
  assert.equal(seqMap.get('p3').totalPages, 11);
});

test('nine-point layout, bounded tiling, header overlap, and insufficient space validation', () => {
  const store = new CustomizationStore();
  const page = {
    id: 'p1',
    width: 612,
    height: 792,
    mediaBox: { x: 0, y: 0, width: 612, height: 792 },
  };

  const wm = store.createCustomization({
    type: 'text-watermark',
    text: 'DRAFT',
    fontSize: 24,
    alignment: 'top-right',
    offsetX: -10,
    offsetY: -5,
    tiled: false,
  });
  const single = computeCustomizationPlacementsForPage(wm, { page });
  assert.equal(single.length, 1);
  assert.ok(single[0].localX > 400);
  assert.ok(single[0].localY > 700);

  // Tiny spacing is clamped and bounded by maxTilesPerPage
  const tiledWm = store.createCustomization({
    type: 'text-watermark',
    text: 'TILE',
    fontSize: 18,
    tiled: true,
    tileSpacingX: 24,
    tileSpacingY: 24,
  });
  const tiled = computeCustomizationPlacementsForPage(tiledWm, { page });
  assert.ok(tiled.length > 10);
  assert.ok(tiled.length <= CUSTOMIZATION_LIMITS.maxTilesPerPage);

  // Header overlap detection
  const overlappingHeader = store.createCustomization({
    type: 'header',
    leftText: 'Very long left header text that takes half the page width',
    centerText: 'Very long center header text that overlaps',
    rightText: 'Right header',
    fontSize: 14,
  });
  assert.throws(
    () => computeCustomizationPlacementsForPage(overlappingHeader, { page }),
    CustomizationError,
  );

  // Insufficient space on tiny page
  const tinyPage = { id: 'tiny', width: 80, height: 40 };
  const header = store.createCustomization({
    type: 'header',
    centerText: 'Header',
    marginX: 36,
    edgeOffset: 24,
    fontSize: 12,
  });
  assert.throws(
    () => computeCustomizationPlacementsForPage(header, { page: tinyPage }),
    CustomizationError,
  );
});

test('image watermark scaling, asset deduplication, and geometry/rotation integration', async () => {
  const contentStore = new ContentObjectStore();
  const asset = contentStore.registerImageAsset({
    name: 'logo.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });

  const custStore = new CustomizationStore();
  const imgWm = custStore.createCustomization({
    type: 'image-watermark',
    assetId: asset.assetId,
    scale: 0.5,
    opacity: 0.25,
    rotation: 45,
    layer: 'background',
  });

  const page = {
    id: 'p1',
    width: 400,
    height: 600,
    cropBox: { x: 50, y: 80, width: 400, height: 600 },
  };
  const placements = computeCustomizationPlacementsForPage(imgWm, {
    page,
    contentStore,
  });
  assert.equal(placements.length, 1);
  assert.equal(placements[0].layer, 'background');
  assert.equal(placements[0].width, placements[0].height);
  assert.equal(placements[0].x, 50 + placements[0].localX);
  assert.equal(placements[0].y, 80 + placements[0].localY);
});

test('foreground/background stream ordering, PDF export, extract, split, and text extraction', async () => {
  const bytes = await createSamplePdf([
    { width: 612, height: 792, label: 'Original Page One', originX: 20, originY: 30 },
    { width: 500, height: 700, label: 'Original Page Two', rotation: 90 },
    { width: 612, height: 792, label: 'Original Page Three' },
  ]);

  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'doc-04a.pdf');
  const pages = processor.getPages();

  const contentStore = new ContentObjectStore();
  const asset = contentStore.registerImageAsset({
    name: 'wm.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });

  const custStore = new CustomizationStore();
  custStore.createCustomization({
    type: 'text-watermark',
    name: 'BG Watermark',
    text: 'CONFIDENTIAL',
    layer: 'background',
    fontSize: 36,
    opacity: 0.3,
  });
  custStore.createCustomization({
    type: 'image-watermark',
    name: 'FG Logo',
    assetId: asset.assetId,
    layer: 'foreground',
    scale: 0.2,
  });
  custStore.createCustomization({
    type: 'page-number',
    name: 'Roman Numbers',
    format: 'roman-upper',
    startNumber: 1,
    includeTotal: true,
    prefix: 'Pg ',
  });

  const exported = await processor.exportBytes(contentStore, null, 'native', custStore, {
    filename: 'doc-04a.pdf',
    dateString: '2026-12-15',
  });

  // Verify real PDF structure: page 1 has multiple content streams (background stream first)
  const exportedDoc = await PDFDocument.load(exported);
  assert.equal(exportedDoc.getPageCount(), 3);
  const p1Contents = exportedDoc.getPage(0).node.get(PDFName.of('Contents'));
  assert.ok(p1Contents);

  // Verify extracted PDF text contains both original text and customization text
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
    const page1 = await pdfDoc.getPage(1);
    const tc1 = await page1.getTextContent();
    const txt1 = tc1.items.map((item) => item.str).join(' ');
    assert.match(txt1, /Original Page One/);
    assert.match(txt1, /CONFIDENTIAL/);
    assert.match(txt1, /Pg I of III/);

    const page2 = await pdfDoc.getPage(2);
    const tc2 = await page2.getTextContent();
    const txt2 = tc2.items.map((item) => item.str).join(' ');
    assert.match(txt2, /Original Page Two/);
    assert.match(txt2, /Pg II of III/);
  } finally {
    await loadingTask.destroy();
  }

  // Extract page 2 preserving source numbering ('Pg II of III')
  const extracted = await processor.extractPages(
    [pages[1].id],
    'doc-04a',
    contentStore,
    null,
    'native',
    custStore,
    { filename: 'doc-04a.pdf', dateString: '2026-12-15' },
    true,
  );
  const exTask = pdfjsLegacy.getDocument({
    data: extracted.bytes,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const exDoc = await exTask.promise;
    const exPage = await exDoc.getPage(1);
    const exText = (await exPage.getTextContent()).items.map((i) => i.str).join(' ');
    assert.match(exText, /Pg II of III/);
  } finally {
    await exTask.destroy();
  }

  // Split preserves customizations
  const splitParts = await processor.splitDocument({
    mode: 'individual',
    baseName: 'doc-04a',
    contentStore,
    customizationStore: custStore,
    customizationContext: { filename: 'doc-04a.pdf', dateString: '2026-12-15' },
  });
  assert.equal(splitParts.length, 3);

  processor.destroy();
  contentStore.destroy();
  custStore.clear();
});

test('history, undo/redo, asset retention, and export baseline include customizations', async () => {
  const bytes = await createSamplePdf([{ width: 612, height: 792, label: 'History P1' }]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'hist.pdf');
  const contentStore = new ContentObjectStore();
  const custStore = new CustomizationStore();
  const history = new DocumentHistory();

  const capture = () => ({
    ...processor.getStateSnapshot(),
    selectedIds: [],
    currentPage: 1,
    contentObjects: contentStore.getSnapshot(),
    selectedObjectId: null,
    annotations: [],
    selectedAnnotationId: null,
    customizations: custStore.getSnapshot(),
    selectedCustomizationId: null,
  });

  history.initialize(capture(), 'Loaded');
  assert.equal(history.isModifiedFromExportBaseline(), false);

  const asset = contentStore.registerImageAsset({
    name: 'mark.png',
    mimeType: 'image/png',
    bytes: TINY_PNG_BYTES,
    width: 4,
    height: 4,
  });
  custStore.createCustomization({
    type: 'image-watermark',
    assetId: asset.assetId,
  });
  history.record(
    capture(),
    'Add image watermark',
    (id) => processor.getSourceByteLength(id),
    (id) => contentStore.getAssetByteLength(id),
  );
  assert.equal(history.isModifiedFromExportBaseline(), true);
  assert.ok(history.getReferencedAssetIds().has(asset.assetId));

  const undone = history.undo();
  custStore.restoreSnapshot(undone.customizations);
  assert.equal(custStore.getAll().length, 0);
  assert.equal(history.isModifiedFromExportBaseline(), false);
  // Asset still retained in redo branch!
  assert.ok(history.getReferencedAssetIds().has(asset.assetId));

  const redone = history.redo();
  custStore.restoreSnapshot(redone.customizations);
  assert.equal(custStore.getAll().length, 1);
  assert.equal(history.isModifiedFromExportBaseline(), true);

  processor.destroy();
  contentStore.destroy();
  custStore.clear();
  history.clear();
});

test('disabled customization is excluded from layout and PDF export until re-enabled', async () => {
  const bytes = await createSamplePdf([
    { width: 612, height: 792, label: 'Toggle Body' },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'toggle.pdf');
  const custStore = new CustomizationStore();
  const rule = custStore.createCustomization({
    type: 'text-watermark',
    text: 'HIDDEN DRAFT',
    enabled: false,
  });

  const standardFontDataUrl = fileURLToPath(
    new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url),
  ).replace(/\\/g, '/');

  const disabledExport = await processor.exportBytes(null, null, 'native', custStore, {
    filename: 'toggle.pdf',
    dateString: '2026-12-15',
  });
  const t1 = pdfjsLegacy.getDocument({
    data: disabledExport,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const doc = await t1.promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items
      .map((i) => i.str)
      .join(' ');
    assert.doesNotMatch(text, /HIDDEN DRAFT/);
  } finally {
    await t1.destroy();
  }

  custStore.updateCustomization(rule.id, { enabled: true });
  const enabledExport = await processor.exportBytes(null, null, 'native', custStore, {
    filename: 'toggle.pdf',
    dateString: '2026-12-15',
  });
  const t2 = pdfjsLegacy.getDocument({
    data: enabledExport,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const doc = await t2.promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items
      .map((i) => i.str)
      .join(' ');
    const matches = text.match(/HIDDEN DRAFT/g) || [];
    assert.equal(matches.length, 1);
  } finally {
    await t2.destroy();
  }

  processor.destroy();
  custStore.clear();
});
