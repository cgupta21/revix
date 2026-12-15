import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, rgb } from 'pdf-lib';
import { PdfDocumentProcessor, PdfProcessorError } from '../src/pdf/processor.js';
import {
  PDF_LIMITS,
  classifyDimensions,
  computeFitScale,
  hasPdfHeader,
  normalizeRotation,
} from '../src/pdf/limits.js';

async function createSamplePdfBytes(pageSpecs) {
  const doc = await PDFDocument.create();
  for (const spec of pageSpecs) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || 'PaperForge Test', {
      x: 36,
      y: spec.height - 48,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return doc.save();
}

function createMinimalEncryptedPdfBytes() {
  const raw = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
    '4 0 obj << /Filter /Standard /V 1 /R 2 /O (abc) /U (def) /P -4 >> endobj',
    'trailer << /Root 1 0 R /Encrypt 4 0 R >>',
    '%%EOF',
  ].join('\n');
  return new TextEncoder().encode(raw);
}

test('single-page and multi-page PDF inspection and mixed dimensions', async () => {
  const singleBytes = await createSamplePdfBytes([{ width: 612, height: 792 }]);
  const processor = new PdfDocumentProcessor();
  const singleInfo = await processor.load(singleBytes);
  assert.equal(singleInfo.pageCount, 1);
  assert.equal(singleInfo.hasUnsavedChanges, false);
  assert.equal(classifyDimensions(singleInfo.pages).mixed, false);

  const mixedBytes = await createSamplePdfBytes([
    { width: 612, height: 792 },
    { width: 792, height: 612 },
  ]);
  const mixedInfo = await processor.load(mixedBytes);
  assert.equal(mixedInfo.pageCount, 2);
  assert.equal(classifyDimensions(mixedInfo.pages).mixed, true);
  assert.match(classifyDimensions(mixedInfo.pages).label, /Mixed/);
  processor.destroy();
});

test('permanent page rotation preserves original bytes and exports valid PDF', async () => {
  const original = await createSamplePdfBytes([
    { width: 400, height: 600 },
    { width: 500, height: 700 },
  ]);
  const snapshot = new Uint8Array(original);
  const processor = new PdfDocumentProcessor();
  await processor.load(original);

  assert.equal(processor.hasUnsavedChanges, false);
  const rotated = processor.rotatePage(1, 90);
  assert.equal(rotated.totalRotation, 90);
  assert.equal(rotated.width, 600);
  assert.equal(rotated.height, 400);
  assert.equal(processor.hasUnsavedChanges, true);

  const exported = await processor.exportBytes();
  assert.deepEqual(processor.getOriginalBytes(), snapshot);

  const reloaded = new PdfDocumentProcessor();
  const reloadedInfo = await reloaded.load(exported);
  assert.equal(reloadedInfo.pageCount, 2);
  assert.equal(reloadedInfo.pages[0].baseRotation, 90);
  assert.equal(reloadedInfo.pages[1].baseRotation, 0);

  processor.destroy();
  reloaded.destroy();
});

test('encrypted PDF is rejected without bypassing encryption', async () => {
  const processor = new PdfDocumentProcessor();
  const encryptedBytes = createMinimalEncryptedPdfBytes();
  await assert.rejects(
    () => processor.load(encryptedBytes),
    (error) => error instanceof PdfProcessorError && error.code === 'encrypted',
  );
  processor.destroy();
});

test('corrupted PDF and invalid header are rejected', async () => {
  const processor = new PdfDocumentProcessor();
  await assert.rejects(
    () => processor.load(new TextEncoder().encode('not a pdf')),
    (error) => error instanceof PdfProcessorError && error.code === 'invalid_header',
  );

  await assert.rejects(
    () => processor.load(new TextEncoder().encode('%PDF-1.7\ncorrupted-body')),
    (error) => error instanceof PdfProcessorError && error.code === 'corrupted',
  );
  processor.destroy();
});

test('oversized PDF is rejected by configurable limits', async () => {
  const processor = new PdfDocumentProcessor();
  const bytes = await createSamplePdfBytes([{ width: 300, height: 400 }]);
  await assert.rejects(
    () =>
      processor.load(bytes, {
        ...PDF_LIMITS,
        maxFileSizeBytes: 100,
      }),
    (error) => error instanceof PdfProcessorError && error.code === 'oversized',
  );
  processor.destroy();
});

test('fit scale and rotation normalization helpers', () => {
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(hasPdfHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), true);
  assert.equal(hasPdfHeader(new Uint8Array([1, 2, 3])), false);

  const widthScale = computeFitScale({
    pageWidth: 600,
    pageHeight: 800,
    rotationDelta: 0,
    containerWidth: 300,
    containerHeight: 400,
    mode: 'width',
  });
  assert.equal(widthScale, 0.5);

  const rotatedPageScale = computeFitScale({
    pageWidth: 600,
    pageHeight: 800,
    rotationDelta: 90,
    containerWidth: 400,
    containerHeight: 300,
    mode: 'page',
  });
  assert.equal(rotatedPageScale, 0.5);
});
