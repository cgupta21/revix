import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { AnnotationStore } from '../src/pdf/annotations/store.js';
import { ContentObjectStore } from '../src/pdf/editor/objects.js';
import { detectWhitespaceBounds } from '../src/pdf/geometry/auto-crop.js';
import { computeCropOverlayLayout } from '../src/pdf/geometry/crop-overlay.js';
import {
  GeometryError,
  boxesEqual,
  computeCropBoxFromMargins,
  computeMarginsFromCropBox,
  constrainCropBox,
  roundPt,
  validateBox,
} from '../src/pdf/geometry/boxes.js';
import {
  GEOMETRY_LIMITS,
  PAGE_SIZE_PRESETS,
  convertFromPoints,
  convertToPoints,
  resolvePresetDimensions,
} from '../src/pdf/geometry/limits.js';
import { inspectPdfPageBoxes } from '../src/pdf/geometry/pdf-geometry-export.js';
import {
  ALIGNMENT_OPTIONS,
  computeResizeTransform,
  composeTransforms,
  transformPoint,
  transformRect,
} from '../src/pdf/geometry/transforms.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';

async function createSamplePdf(
  specs,
  { withNonZeroOrigin = false, withExistingAnnot = false, withWidget = false } = {},
) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const page = doc.addPage([spec.width, spec.height]);
    const originX = withNonZeroOrigin ? 50 : 0;
    const originY = withNonZeroOrigin ? 80 : 0;
    if (withNonZeroOrigin) {
      page.setMediaBox(originX, originY, spec.width, spec.height);
      page.setCropBox(originX, originY, spec.width, spec.height);
    }
    if (spec.rotation) {
      page.setRotation({ type: 'degrees', angle: spec.rotation });
    }
    page.drawText(spec.label || `Geometry Page ${i + 1}`, {
      x: originX + 40,
      y: originY + spec.height - 60,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
    if (withExistingAnnot && i === 0) {
      const existingDict = doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Text'),
        Rect: doc.context.obj([originX + 20, originY + 20, originX + 44, originY + 44]),
        Contents: PDFString.of('Existing Native Note'),
      });
      page.node.set(
        PDFName.of('Annots'),
        doc.context.obj([doc.context.register(existingDict)]),
      );
    }
    if (withWidget && i === 0) {
      const widgetDict = doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Widget'),
        FT: PDFName.of('Tx'),
        Rect: doc.context.obj([
          originX + 30,
          originY + 100,
          originX + 180,
          originY + 124,
        ]),
      });
      page.node.set(
        PDFName.of('Annots'),
        doc.context.obj([doc.context.register(widgetDict)]),
      );
    }
  }
  return doc.save();
}

test('standard page presets, orientation, and measurement unit conversion', () => {
  assert.ok(PAGE_SIZE_PRESETS.a4);
  assert.ok(PAGE_SIZE_PRESETS.letter);
  assert.ok(PAGE_SIZE_PRESETS.tabloid);

  const a4Portrait = resolvePresetDimensions('a4', 'portrait');
  assert.equal(Math.round(a4Portrait.width), 595);
  assert.equal(Math.round(a4Portrait.height), 842);

  const a4Landscape = resolvePresetDimensions('a4', 'landscape');
  assert.equal(a4Landscape.width, a4Portrait.height);
  assert.equal(a4Landscape.height, a4Portrait.width);

  const original = resolvePresetDimensions('original', 'landscape', {
    width: 400,
    height: 600,
  });
  assert.equal(original.width, 600);
  assert.equal(original.height, 400);

  assert.ok(Math.abs(convertToPoints(1, 'in') - 72) < 0.001);
  assert.ok(Math.abs(convertToPoints(25.4, 'mm') - 72) < 0.05);
  assert.ok(Math.abs(convertToPoints(2.54, 'cm') - 72) < 0.05);
  assert.ok(Math.abs(convertFromPoints(72, 'in') - 1) < 0.001);
  assert.ok(Number.isNaN(convertToPoints(Number.NaN, 'pt')));
  assert.ok(Number.isNaN(convertToPoints(10, 'px')));
  assert.throws(
    () =>
      validateBox({
        x: 0,
        y: 0,
        width: convertToPoints(Number.NaN, 'pt'),
        height: 400,
      }),
    GeometryError,
  );
});

test('page box validation, crop margins, aspect lock, and non-zero origins', () => {
  const box = validateBox({ x: 50, y: 80, width: 400, height: 600 });
  assert.deepEqual(box, { x: 50, y: 80, width: 400, height: 600 });
  assert.ok(boxesEqual(box, { x: 50, y: 80, width: 400, height: 600 }));

  assert.throws(
    () =>
      validateBox({
        x: 0,
        y: 0,
        width: GEOMETRY_LIMITS.minPageSizePt - 1,
        height: 400,
      }),
    GeometryError,
  );
  assert.throws(
    () =>
      validateBox({
        x: 0,
        y: 0,
        width: GEOMETRY_LIMITS.maxPageSizePt + 1,
        height: 400,
      }),
    GeometryError,
  );
  assert.throws(
    () => validateBox({ x: Number.NaN, y: 0, width: 400, height: 400 }),
    GeometryError,
  );

  const cropped = computeCropBoxFromMargins(box, {
    top: 40,
    bottom: 20,
    left: 30,
    right: 10,
  });
  assert.deepEqual(cropped, { x: 80, y: 100, width: 360, height: 540 });

  const margins = computeMarginsFromCropBox(box, cropped);
  assert.deepEqual(margins, { top: 40, bottom: 20, left: 30, right: 10 });

  const locked = constrainCropBox({ x: 50, y: 80, width: 300, height: 150 }, box, {
    lockAspect: true,
    targetRatio: 1,
  });
  assert.ok(Math.abs(locked.width - locked.height) < 0.01);
  assert.ok(locked.x >= box.x && locked.y >= box.y);
});

test('automatic whitespace detection handles content bounds, padding, and blank pages', () => {
  const width = 100;
  const height = 100;
  const whiteBuffer = new Uint8ClampedArray(width * height * 4);
  whiteBuffer.fill(255);

  const blankResult = detectWhitespaceBounds(whiteBuffer, { width, height });
  assert.equal(blankResult.isBlank, true);

  // Draw a dark rectangle in [20..70, 30..80] on a lightly tinted background (245, 245, 240)
  const tinted = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < tinted.length; i += 4) {
    tinted[i] = 245;
    tinted[i + 1] = 245;
    tinted[i + 2] = 240;
    tinted[i + 3] = 255;
  }
  for (let y = 30; y < 80; y++) {
    for (let x = 20; x < 70; x++) {
      const idx = (y * width + x) * 4;
      tinted[idx] = 30;
      tinted[idx + 1] = 30;
      tinted[idx + 2] = 30;
    }
  }

  const detected = detectWhitespaceBounds(tinted, {
    width,
    height,
    tolerance: 15,
    paddingPx: 4,
  });
  assert.equal(detected.isBlank, false);
  assert.equal(detected.pxRect.left, 16);
  assert.equal(detected.pxRect.top, 26);
  assert.equal(detected.pxRect.width, 58);
  assert.equal(detected.pxRect.height, 58);
});

test('resize transformations cover actual, fit, fill, stretch, and 9-point alignment', () => {
  const sourceBox = { x: 0, y: 0, width: 400, height: 800 };
  const targetSize = { width: 800, height: 800 };

  const fitCenter = computeResizeTransform({
    sourceBox,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
    scalingMode: 'fit',
    alignment: 'middle-center',
  });
  assert.equal(fitCenter.scaleX, 1);
  assert.equal(fitCenter.scaleY, 1);
  assert.equal(fitCenter.translateX, 200);
  assert.equal(fitCenter.translateY, 0);

  const fitRight = computeResizeTransform({
    sourceBox,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
    scalingMode: 'fit',
    alignment: 'middle-right',
  });
  assert.equal(fitRight.translateX, 400);

  const fillTopLeft = computeResizeTransform({
    sourceBox,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
    scalingMode: 'fill',
    alignment: 'top-left',
  });
  assert.equal(fillTopLeft.scaleX, 2);
  assert.equal(fillTopLeft.scaleY, 2);
  assert.equal(fillTopLeft.translateX, 0);
  assert.equal(fillTopLeft.translateY, -800);

  const actualBottomRight = computeResizeTransform({
    sourceBox,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
    scalingMode: 'actual',
    alignment: 'bottom-right',
  });
  assert.equal(actualBottomRight.scaleX, 1);
  assert.equal(actualBottomRight.translateX, 400);
  assert.equal(actualBottomRight.translateY, 0);

  const stretch = computeResizeTransform({
    sourceBox,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
    scalingMode: 'stretch',
    alignment: 'middle-center',
  });
  assert.equal(stretch.scaleX, 2);
  assert.equal(stretch.scaleY, 1);

  assert.equal(ALIGNMENT_OPTIONS.length, 9);

  // Repeated composition precision
  const m1 = computeResizeTransform({
    sourceBox: { x: 0, y: 0, width: 200, height: 400 },
    targetWidth: 400,
    targetHeight: 800,
    scalingMode: 'fit',
  });
  const m2 = computeResizeTransform({
    sourceBox: { x: 0, y: 0, width: 400, height: 800 },
    targetWidth: 200,
    targetHeight: 400,
    scalingMode: 'fit',
  });
  const composed = composeTransforms(m1, m2);
  const pt = transformPoint({ x: 50, y: 120 }, composed);
  assert.equal(roundPt(pt.x), 50);
  assert.equal(roundPt(pt.y), 120);
  const rect = transformRect({ x: 10, y: 20, width: 100, height: 50 }, m1);
  assert.deepEqual(rect, { x: 20, y: 40, width: 200, height: 100 });
});

test('content objects and annotations transform consistently with page resize', () => {
  const objects = new ContentObjectStore();
  const annotations = new AnnotationStore();
  const pageId = 'page-1';

  const textObj = objects.createObject(pageId, {
    type: 'text',
    x: 40,
    y: 100,
    width: 120,
    height: 30,
    fontSize: 12,
    text: 'Hello Geometry',
  });
  const ink = annotations.createAnnotation(pageId, {
    type: 'ink',
    subtype: 'pen',
    strokeWidth: 2,
    points: [
      { x: 10, y: 20 },
      { x: 50, y: 60 },
    ],
  });
  const hl = annotations.createAnnotation(pageId, {
    type: 'highlight',
    quads: [{ x: 30, y: 40, width: 80, height: 12 }],
  });
  const note = annotations.createAnnotation(pageId, {
    type: 'note',
    x: 100,
    y: 200,
    content: 'Anchor note',
  });

  const matrix = { scaleX: 2, scaleY: 2, translateX: 10, translateY: 20 };
  objects.transformPageObjects(pageId, matrix);
  annotations.transformPageAnnotations(pageId, matrix);

  const updatedText = objects.getObject(pageId, textObj.id);
  assert.equal(updatedText.x, 90);
  assert.equal(updatedText.y, 220);
  assert.equal(updatedText.width, 240);
  assert.equal(updatedText.fontSize, 24);

  const updatedInk = annotations.getAnnotation(pageId, ink.id);
  assert.deepEqual(updatedInk.points, [
    { x: 30, y: 60 },
    { x: 110, y: 140 },
  ]);
  assert.equal(updatedInk.strokeWidth, 4);

  const updatedHl = annotations.getAnnotation(pageId, hl.id);
  assert.deepEqual(updatedHl.quads, [{ x: 70, y: 100, width: 160, height: 24 }]);

  const updatedNote = annotations.getAnnotation(pageId, note.id);
  assert.equal(updatedNote.x, 210);
  assert.equal(updatedNote.y, 420);
});

test('processor cropping, resizing, rotated pages, non-zero origins, and PDF export', async () => {
  const bytes = await createSamplePdf(
    [
      { width: 400, height: 600, label: 'Origin P1' },
      { width: 500, height: 300, label: 'Rotated P2', rotation: 90 },
    ],
    { withNonZeroOrigin: true, withExistingAnnot: true },
  );
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'geometry-sample.pdf');
  const pages = processor.getPages();
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0].mediaBox, { x: 50, y: 80, width: 400, height: 600 });
  assert.equal(pages[1].totalRotation, 90);

  // Crop page 1 non-destructively (MediaBox stays, CropBox narrows while keeping text inside)
  processor.cropPages([
    {
      pageId: pages[0].id,
      cropBox: { x: 80, y: 110, width: 320, height: 540 },
    },
  ]);
  const afterCrop = processor.getPages();
  assert.deepEqual(afterCrop[0].cropBox, { x: 80, y: 110, width: 320, height: 540 });
  assert.deepEqual(afterCrop[0].mediaBox, { x: 50, y: 80, width: 400, height: 600 });

  // Resize page 1 to A4 portrait (Fit)
  const a4 = resolvePresetDimensions('a4', 'portrait');
  processor.resizePages([
    {
      pageId: pages[0].id,
      targetWidth: a4.width,
      targetHeight: a4.height,
      scalingMode: 'fit',
      alignment: 'middle-center',
    },
  ]);

  const exported = await processor.exportBytes();
  const exportedDoc = await PDFDocument.load(exported);
  const exportedPage1 = exportedDoc.getPage(0);
  const mediaBox1 = exportedPage1.getMediaBox();
  assert.ok(Math.abs(mediaBox1.width - a4.width) < 0.1);
  assert.ok(Math.abs(mediaBox1.height - a4.height) < 0.1);

  // Verify existing native annotation was preserved and transformed
  const annots = exportedPage1.node.lookup(PDFName.of('Annots'), PDFArray);
  assert.equal(annots.size(), 1);
  const annotDict = exportedDoc.context.lookup(annots.get(0), PDFDict);
  assert.equal(
    annotDict.get(PDFName.of('Contents')).decodeText(),
    'Existing Native Note',
  );

  // Verify text extraction via PDF.js legacy + standardFontDataUrl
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
    const p1 = await pdfDoc.getPage(1);
    const textContent = await p1.getTextContent();
    const text = textContent.items.map((item) => item.str).join(' ');
    assert.match(text, /Origin P1/);
  } finally {
    await loadingTask.destroy();
  }

  // Extract single resized page preserves geometry
  const extracted = await processor.extractPages([pages[0].id]);
  const extractedDoc = await PDFDocument.load(extracted.bytes);
  assert.ok(Math.abs(extractedDoc.getPage(0).getMediaBox().width - a4.width) < 0.1);

  // Split pages preserves geometry
  const splitParts = await processor.splitDocument({
    mode: 'ranges',
    rangesText: '1,2',
  });
  assert.equal(splitParts.length, 2);
  const splitDoc1 = await PDFDocument.load(splitParts[0].bytes);
  assert.ok(Math.abs(splitDoc1.getPage(0).getMediaBox().width - a4.width) < 0.1);

  // Reset geometry restores original MediaBox/CropBox
  processor.resetPageGeometry([pages[0].id]);
  const afterReset = processor.getPages();
  assert.deepEqual(afterReset[0].cropBox, { x: 50, y: 80, width: 400, height: 600 });

  processor.destroy();
});

test('unsupported widget structures are detected and blocked from content resize', async () => {
  const widgetBytes = await createSamplePdf(
    [{ width: 400, height: 600, label: 'Form Page' }],
    { withWidget: true },
  );
  const doc = await PDFDocument.load(widgetBytes);
  const inspected = inspectPdfPageBoxes(doc.getPage(0));
  assert.ok(inspected.unsupportedStructures.includes('/Widget'));

  const processor = new PdfDocumentProcessor();
  await processor.load(widgetBytes, PDF_LIMITS, 'form.pdf');
  const [p1] = processor.getPages();
  assert.ok(p1.unsupportedStructures.includes('/Widget'));

  assert.throws(
    () =>
      processor.resizePages([
        {
          pageId: p1.id,
          targetWidth: 595,
          targetHeight: 842,
          scalingMode: 'fit',
          alignment: 'middle-center',
        },
      ]),
    GeometryError,
  );
  processor.destroy();
});

test('mixed-size batch atomicity, duplication independence, history, and export baseline', async () => {
  const bytes = await createSamplePdf([
    { width: 400, height: 600, label: 'Batch P1' },
    { width: 600, height: 400, label: 'Batch P2' },
  ]);
  const processor = new PdfDocumentProcessor();
  await processor.load(bytes, PDF_LIMITS, 'batch.pdf');
  const history = new DocumentHistory();
  history.initialize(processor.getStateSnapshot(), 'Loaded batch.pdf');

  const initialPages = processor.getPages();

  // Proportional batch crop on mixed page sizes
  processor.cropPages([
    {
      pageId: initialPages[0].id,
      cropBox: { x: 20, y: 20, width: 360, height: 560 },
    },
    {
      pageId: initialPages[1].id,
      cropBox: { x: 30, y: 13.333, width: 540, height: 373.333 },
    },
  ]);
  history.record(processor.getStateSnapshot(), 'Batch crop');

  const croppedPages = processor.getPages();
  assert.equal(croppedPages[0].cropBox.width, 360);
  // Page 2 is 600 wide -> 5% left & right -> 30pt each -> 540 wide
  assert.equal(croppedPages[1].cropBox.width, 540);

  // Invalid batch resize (missing page ID) rejects atomically
  assert.throws(
    () =>
      processor.resizePages([
        {
          pageId: croppedPages[0].id,
          targetWidth: 595,
          targetHeight: 842,
          scalingMode: 'fit',
        },
        {
          pageId: 'missing-page-id',
          targetWidth: 595,
          targetHeight: 842,
          scalingMode: 'fit',
        },
      ]),
    /Target page not found/,
  );
  // State unchanged after failed batch
  assert.equal(processor.getPages()[0].cropBox.width, 360);

  // Duplicate page 1 and verify independent geometry
  const dupIds = processor.duplicatePages([croppedPages[0].id]);
  history.record(processor.getStateSnapshot(), 'Duplicate page 1');
  assert.equal(processor.getPages().length, 3);

  processor.resetPageGeometry([dupIds[0]]);
  history.record(processor.getStateSnapshot(), 'Reset duplicate geometry');
  const afterDupReset = processor.getPages();
  assert.equal(afterDupReset[0].cropBox.width, 360);
  assert.equal(afterDupReset[1].cropBox.width, 400);

  // Undo returns to before reset, then before duplicate, then before batch crop
  assert.equal(history.isModifiedFromExportBaseline(), true);
  processor.restoreStateSnapshot(history.undo());
  assert.equal(processor.getPages()[1].cropBox.width, 360);

  processor.restoreStateSnapshot(history.undo());
  assert.equal(processor.getPages().length, 2);

  processor.restoreStateSnapshot(history.undo());
  assert.equal(processor.getPages()[0].cropBox.width, 400);
  assert.equal(history.isModifiedFromExportBaseline(), false);

  processor.destroy();
  history.clear();
});

test('crop overlay layout computes rect, mask path, and 8 resize handles', () => {
  const layout = computeCropOverlayLayout({
    cropBox: { x: 70, y: 100, width: 300, height: 400 },
    pageMeta: {
      originX: 50,
      originY: 80,
      pageWidth: 400,
      pageHeight: 600,
      scale: 1.5,
      rotation: 0,
    },
    cssWidth: 600,
    cssHeight: 900,
  });

  // localCrop = { x: 20, y: 20, width: 300, height: 400 } -> screen left = 30, top = (600 - 420)*1.5 = 270
  assert.equal(layout.rect.left, 30);
  assert.equal(layout.rect.top, 270);
  assert.equal(layout.rect.width, 450);
  assert.equal(layout.rect.height, 600);
  assert.equal(layout.handles.length, 8);
  assert.deepEqual(
    layout.handles.map((h) => h.id),
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'],
  );
  assert.match(layout.maskPath, /^M 0 0 H 600 V 900 H 0 Z/);
});
