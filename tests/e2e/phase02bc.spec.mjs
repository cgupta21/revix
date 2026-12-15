import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import { unzipSync } from 'fflate';

async function buildPdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (const spec of pages) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label, {
      x: 32,
      y: spec.height - 48,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return Buffer.from(await doc.save());
}

async function uploadPdf(page, name, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
}

test.describe('PaperForge Phase 02B & 02C E2E', () => {
  test('organizer selection, reorder, reverse, duplicate, delete, blank, extract, and split ZIP', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildPdfBuffer([
      { width: 400, height: 600, label: 'P1' },
      { width: 500, height: 700, label: 'P2' },
      { width: 600, height: 800, label: 'P3' },
    ]);
    await uploadPdf(page, 'org.pdf', pdf);
    await expect(page.locator('#pdf-canvas')).toBeVisible();

    await page.locator('#pdf-organize-toggle').click();
    await expect(page.locator('#pdf-organizer')).toBeVisible();
    await expect(page.locator('.org-card')).toHaveCount(3);

    const firstId = await page.locator('.org-card').nth(0).getAttribute('data-page-id');

    // Keyboard-accessible move later on card 0
    await page
      .locator('.org-card')
      .nth(0)
      .getByRole('button', { name: /Move page 1 later/i })
      .click();
    expect(await page.locator('.org-card').nth(1).getAttribute('data-page-id')).toBe(
      firstId,
    );

    // Select all and deselect
    await page.locator('#org-select-all').click();
    await expect(page.locator('#org-selection-count')).toHaveText('3 / 3 selected');
    await expect(page.locator('#org-delete')).toBeDisabled();

    await page.locator('#org-deselect-all').click();
    await expect(page.locator('#org-selection-count')).toHaveText('0 / 3 selected');

    // Select card 1 and duplicate
    await page.locator('.org-card').nth(0).locator('.org-checkbox').click();
    await page.locator('#org-duplicate').click();
    await expect(page.locator('.org-card')).toHaveCount(4);

    // Delete duplicated page with confirmation
    await page.locator('#org-delete').click();
    await expect(page.locator('#dialog-confirm')).toBeVisible();
    await page.locator('#confirm-ok').click();
    await expect(page.locator('.org-card')).toHaveCount(3);

    // Insert blank page (A4 landscape)
    await page.locator('#org-insert-blank').click();
    await expect(page.locator('#dialog-blank')).toBeVisible();
    await page.locator('#blank-preset').selectOption('a4');
    await page.locator('#blank-orientation').selectOption('landscape');
    await page.locator('#blank-form button[type="submit"]').click();
    await expect(page.locator('.org-card')).toHaveCount(4);

    // Extract selected page without modifying active document
    await page.locator('.org-card').nth(0).locator('.org-checkbox').click();
    const [extractDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#org-extract').click(),
    ]);
    const extractedBytes = await readFile(await extractDownload.path());
    const extractedDoc = await PDFDocument.load(extractedBytes);
    expect(extractedDoc.getPageCount()).toBe(1);
    await expect(page.locator('.org-card')).toHaveCount(4);

    // Split by custom ranges and download ZIP
    await page.locator('#org-split').click();
    await expect(page.locator('#dialog-split')).toBeVisible();
    await page.locator('#split-mode').selectOption('ranges');
    await page.locator('#split-ranges').fill('1-2, 3-4');
    await page.locator('#split-generate').click();
    await expect(page.locator('#split-results')).toBeVisible();
    await expect(page.locator('.split-item')).toHaveCount(2);

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#split-download-zip').click(),
    ]);
    const zipBytes = new Uint8Array(await readFile(await zipDownload.path()));
    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped).length).toBe(2);
    await page.locator('#split-close').click();
  });

  test('merge PDFs, history undo/redo, shortcuts, reset, and export baseline', async ({
    page,
  }) => {
    await page.goto('/');
    const pdfA = await buildPdfBuffer([{ width: 400, height: 600, label: 'A1' }]);
    const pdfB = await buildPdfBuffer([
      { width: 500, height: 700, label: 'B1' },
      { width: 500, height: 700, label: 'B2' },
    ]);

    await uploadPdf(page, 'base.pdf', pdfA);
    await expect(page.locator('#pdf-canvas')).toBeVisible();

    await page.locator('#pdf-organize-toggle').click();
    await page.locator('#org-merge').click();
    await expect(page.locator('#dialog-merge')).toBeVisible();
    await page.locator('#pdf-merge-input').setInputFiles({
      name: 'extra.pdf',
      mimeType: 'application/pdf',
      buffer: pdfB,
    });
    await expect(page.locator('.merge-item')).toHaveCount(2);
    await page.locator('#merge-apply').click();
    await expect(page.locator('.org-card')).toHaveCount(3);

    // History panel & Undo/Redo
    await page.locator('#pdf-history-toggle').click();
    await expect(page.locator('#pdf-history-panel')).toBeVisible();
    await expect(page.locator('.history-entry')).toHaveCount(2);

    await page.locator('#pdf-undo').click();
    await expect(page.locator('.org-card')).toHaveCount(1);
    await expect(page.locator('#file-info')).not.toContainText('Unsaved changes');

    await page.locator('#pdf-redo').click();
    await expect(page.locator('.org-card')).toHaveCount(3);
    await expect(page.locator('#file-info')).toContainText('Unsaved changes');

    // Export updates baseline without clearing history
    const [exportDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    const exportedBytes = await readFile(await exportDownload.path());
    const exportedDoc = await PDFDocument.load(exportedBytes);
    expect(exportedDoc.getPageCount()).toBe(3);
    await expect(page.locator('#file-info')).not.toContainText('Unsaved changes');
    await expect(page.locator('.history-entry')).toHaveCount(2);

    // Reset to original is undoable
    await page.locator('#pdf-reset-original').click();
    await expect(page.locator('#dialog-confirm')).toBeVisible();
    await page.locator('#confirm-ok').click();
    await expect(page.locator('.org-card')).toHaveCount(1);

    // Undo via keyboard shortcut restores 3 pages
    await page.keyboard.press('Control+z');
    await expect(page.locator('.org-card')).toHaveCount(3);
  });

  test('responsive layout check on mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.locator('.brand')).toBeVisible();
    await expect(page.locator('#laser svg')).toBeVisible();
    await expect(page.locator('.workspace')).toBeVisible();
  });
});
