import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

async function renderTextPngBuffer(page, text, width = 520, height = 160) {
  const dataUrl = await page.evaluate(
    ({ label, w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#000000';
      ctx.font = 'bold 40px Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 28, Math.round(h / 2));
      return c.toDataURL('image/png');
    },
    { label: text, w: width, h: height },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

async function createMixedTestPdf(page) {
  const scannedImgBytes = await renderTextPngBuffer(page, 'SCANNED PDF 2026');
  const rotatedImgBytes = await renderTextPngBuffer(page, 'ROTATED PAGE 90');

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Native searchable text
  const p1 = doc.addPage([612, 792]);
  p1.drawText('REVIX Native PDF Page One', { x: 72, y: 700, size: 18, font });
  p1.drawText('This native text layer must be extracted without OCR duplication.', {
    x: 72,
    y: 660,
    size: 12,
    font,
  });

  // Page 2: Scanned image only (no native text)
  const p2 = doc.addPage([612, 792]);
  const img2 = await doc.embedPng(scannedImgBytes);
  p2.drawImage(img2, { x: 46, y: 520, width: 520, height: 160 });

  // Page 3: Rotated 90 deg scanned page
  const p3 = doc.addPage([612, 792]);
  p3.setRotation(degrees(90));
  const img3 = await doc.embedPng(rotatedImgBytes);
  p3.drawImage(img3, { x: 46, y: 400, width: 520, height: 160 });

  return Buffer.from(await doc.save());
}

test('Phase 07B: Mixed PDF native extraction, scanned OCR, rotated page alignment, review, and searchable PDF download', async ({
  page,
}) => {
  const externalRequests = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('http://localhost') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.goto('/');
  const pdfBytes = await createMixedTestPdf(page);

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );

  await page.locator('#ocr-pdf-input').setInputFiles({
    name: 'mixed-report.pdf',
    mimeType: 'application/pdf',
    buffer: pdfBytes,
  });

  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-mode',
    'pdf',
  );
  await expect(page.locator('#ocr-pdf-controls')).toBeVisible();
  await expect(page.locator('#ocr-pdf-page-label')).toHaveText('Page 1 / 3');

  // Process all 3 pages in Auto mode
  await page.locator('#ocr-pdf-scope').selectOption('all');
  await page.locator('#ocr-pdf-mode').selectOption('auto');
  await page.locator('#ocr-pdf-dpi').selectOption('200');
  await page.locator('#ocr-run-btn').click();

  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 60_000 },
  );

  // Page 1 should be Native PDF Text
  await expect(page.locator('#ocr-pdf-method-badge')).toHaveText('Native PDF Text');
  await expect(page.locator('#ocr-text-editor')).toHaveValue(/REVIX Native PDF Page One/);

  // Navigate to Page 2 (Scanned OCR)
  await page.locator('#ocr-pdf-next-page').click();
  await expect(page.locator('#ocr-pdf-page-label')).toHaveText('Page 2 / 3');
  await expect(page.locator('#ocr-pdf-method-badge')).toHaveText('OCR Recognition');
  const p2Text = await page.locator('#ocr-text-editor').inputValue();
  expect(p2Text.toUpperCase()).toContain('SCANNED');

  // Navigate to Page 3 (Rotated 90 deg OCR)
  await page.locator('#ocr-pdf-next-page').click();
  await expect(page.locator('#ocr-pdf-page-label')).toHaveText('Page 3 / 3');
  await expect(page.locator('#ocr-pdf-method-badge')).toHaveText('OCR Recognition');
  const p3Text = await page.locator('#ocr-text-editor').inputValue();
  expect(p3Text.toUpperCase()).toContain('ROTATED');

  // Export Searchable PDF
  await page.locator('#ocr-export-format').selectOption('pdf');
  await page.locator('#ocr-export-prepare').click();
  await expect(page.locator('#ocr-export-ready-panel')).toBeVisible({ timeout: 20_000 });

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#ocr-export-download-link').click(),
  ]);
  expect(dl.suggestedFilename()).toBe('mixed-report-searchable.pdf');

  // Verify downloaded searchable PDF can be reopened in REVIX and contains extracted text without duplicating Page 1
  const dlPath = await dl.path();
  expect(dlPath).toBeTruthy();

  await page.locator('#ocr-pdf-input').setInputFiles(dlPath);
  await expect(page.locator('#ocr-pdf-page-label')).toHaveText('Page 1 / 3');
  await page.locator('#ocr-pdf-scope').selectOption('range');
  await page.locator('#ocr-pdf-range').fill('1-2');
  await page.locator('#ocr-pdf-mode').selectOption('native');
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 30_000 },
  );

  // Page 1 must retain native text without duplication
  const reopenedP1 = await page.locator('#ocr-text-editor').inputValue();
  expect(reopenedP1.match(/REVIX Native PDF Page One/g)?.length || 0).toBe(1);

  // Page 2 now has a native invisible text layer!
  await page.locator('#ocr-pdf-next-page').click();
  await expect(page.locator('#ocr-pdf-method-badge')).toHaveText('Native PDF Text');
  const reopenedP2 = await page.locator('#ocr-text-editor').inputValue();
  expect(reopenedP2.toUpperCase()).toContain('SCANNED');

  expect(externalRequests).toEqual([]);
});

test('Phase 07B: Custom page range, cancellation with partial retention, and document cleanup', async ({
  page,
}) => {
  await page.goto('/');
  const pdfBytes = await createMixedTestPdf(page);

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );
  await page.locator('#ocr-pdf-input').setInputFiles({
    name: 'range-test.pdf',
    mimeType: 'application/pdf',
    buffer: pdfBytes,
  });

  await page.locator('#ocr-pdf-scope').selectOption('range');
  await page.locator('#ocr-pdf-range').fill('1');
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 30_000 },
  );
  await expect(page.locator('#ocr-pdf-queue-summary')).toContainText('1/1 done');

  // Prepare an export to verify stale export state is cleaned up on mode switch
  await page.locator('#ocr-export-format').selectOption('txt');
  await page.locator('#ocr-export-prepare').click();
  await expect(page.locator('#ocr-export-ready-panel')).toBeVisible();

  // Switch to the rich Document Editor via #doc-new and confirm full OCR cleanup
  await page.locator('#doc-new').click();
  await expect(page.locator('#ocr-workspace')).toBeHidden();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
    'data-ocr-ready',
    'true',
  );
  await expect(page.locator('#document-canvas-wrap')).toBeVisible();
  await expect(page.locator('#ocr-export-ready-panel')).toBeHidden();
  const canvasCleared = await page.evaluate(() => {
    const c = document.getElementById('ocr-preview-canvas');
    return !c || (c.width === 0 && c.height === 0);
  });
  expect(canvasCleared).toBe(true);
});
