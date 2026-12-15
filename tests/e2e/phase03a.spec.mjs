import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
  'DQottAAAAABJRU5ErkJggg==';

async function buildPdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (const spec of pages) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || 'Base', {
      x: 24,
      y: spec.height - 36,
      size: 12,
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

test.describe('PaperForge Phase 03A Content Editing E2E', () => {
  test('text, image, and shape insertion, properties, layers, undo/redo, and export', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildPdfBuffer([{ width: 500, height: 700, label: 'Edit Me' }]);
    await uploadPdf(page, 'edit-base.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-edit')).toBeEnabled();

    // Enter Content Edit Mode
    await page.locator('#pdf-mode-edit').click();
    await expect(page.locator('#pdf-edit-toolbar')).toBeVisible();
    await expect(page.locator('#pdf-editor-sidebar')).toBeVisible();

    // Place a text box
    await page.locator('[data-editor-tool="text"]').click();
    await page.locator('#pdf-editor-overlay').click({ position: { x: 120, y: 120 } });
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(1);

    // Edit text and style in properties panel
    await page.locator('#prop-text').fill('Phase 03A Heading');
    await page.locator('#prop-text').dispatchEvent('change');
    await expect(page.locator('#pdf-editor-overlay text tspan')).toHaveText([
      'Phase 03A Heading',
    ]);

    await page.locator('#prop-bold').click();
    await page.locator('#prop-font-size').fill('20');
    await page.locator('#prop-font-size').dispatchEvent('change');

    // Stored text preserves spaces; at 20pt in 160pt box it wraps cleanly across two tspans.
    await expect(page.locator('#prop-text')).toHaveValue('Phase 03A Heading');
    await expect(page.locator('#pdf-editor-overlay text')).toHaveAttribute(
      'aria-label',
      'Phase 03A Heading',
    );
    await expect(page.locator('#pdf-editor-overlay text tspan')).toHaveText([
      'Phase 03A',
      'Heading',
    ]);

    // Native editing inside input fields is not intercepted by workspace shortcuts
    const textXBefore = await page.locator('#prop-x').inputValue();
    await page.locator('#prop-text').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#prop-x')).toHaveValue(textXBefore);

    // Place a rectangle shape
    await page.locator('[data-editor-tool="rect"]').click();
    await page.locator('#pdf-editor-overlay').click({ position: { x: 180, y: 200 } });
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(2);

    // Corrupted image upload fails gracefully without altering existing objects
    await page.locator('#editor-image-input').setInputFiles({
      name: 'corrupt.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not-a-valid-png', 'utf8'),
    });
    await expect(page.locator('#editor-status')).toContainText(/unable to decode/i);
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(2);

    // Insert a valid PNG image
    await page.locator('#editor-image-input').setInputFiles({
      name: 'stamp.png',
      mimeType: 'image/png',
      buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(3);
    await expect(page.locator('#pdf-editor-overlay image')).toHaveCount(1);
    await expect(page.locator('#editor-layers-list .layer-item')).toHaveCount(3);

    // Undo & Redo of inserted image
    await page.keyboard.press('Control+z');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(2);
    await page.keyboard.press('Control+y');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(3);

    // Layer ordering preserves selection
    await page.locator('#editor-layer-back').click();
    await expect(page.locator('#editor-obj-delete')).toBeEnabled();
    await expect(page.locator('#editor-layers-list .layer-item').last()).toHaveClass(
      /is-selected/,
    );

    // Blur button/input so workspace shortcuts operate on the selected object
    await page.locator('#pdf-editor-overlay').evaluate((el) => el.focus?.());
    await page.evaluate(() => document.activeElement?.blur());

    const xBefore = Number(await page.locator('#prop-x').inputValue());
    const yBefore = Number(await page.locator('#prop-y').inputValue());

    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.locator('#prop-x')).toHaveValue(String(xBefore + 10));

    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#prop-x')).toHaveValue(String(xBefore + 11));

    await page.keyboard.press('ArrowUp');
    await expect(page.locator('#prop-y')).toHaveValue(String(yBefore + 1));

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#prop-y')).toHaveValue(String(yBefore));

    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#prop-x')).toHaveValue(String(xBefore + 10));

    // Movement participates in undo and redo
    await page.keyboard.press('Control+z');
    await expect(page.locator('#prop-x')).toHaveValue(String(xBefore + 11));
    await page.keyboard.press('Control+y');
    await expect(page.locator('#prop-x')).toHaveValue(String(xBefore + 10));

    // Duplicate and delete via keyboard shortcuts
    await page.keyboard.press('Control+d');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(4);

    await page.keyboard.press('Delete');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(3);

    await page.keyboard.press('Control+z');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(4);

    await page.keyboard.press('Control+y');
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(3);

    // Export and verify exported PDF programmatically and by reopening
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    const exportedBytes = await readFile(await download.path());
    const exportedDoc = await PDFDocument.load(exportedBytes);
    expect(exportedDoc.getPageCount()).toBe(1);
    expect(exportedBytes.byteLength).toBeGreaterThan(pdf.byteLength);

    await uploadPdf(page, 'reopened-edited.pdf', exportedBytes);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
  });

  test('zoom, rotation coordinate consistency, and page organization with objects', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildPdfBuffer([
      { width: 400, height: 600, label: 'P1' },
      { width: 400, height: 600, label: 'P2' },
    ]);
    await uploadPdf(page, 'coords.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-edit')).toBeEnabled();
    await page.locator('#pdf-mode-edit').click();
    await expect(page.locator('#pdf-edit-toolbar')).toBeVisible();
    await expect(page.locator('#pdf-editor-sidebar')).toBeVisible();

    await page.locator('[data-editor-tool="ellipse"]').click();
    await page.locator('#pdf-editor-overlay').click({ position: { x: 100, y: 100 } });
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(1);

    const origX = await page.locator('#prop-x').inputValue();
    await page.locator('#zoom-in').click();
    await page.locator('#pdf-rotate-preview').click();
    expect(await page.locator('#prop-x').inputValue()).toBe(origX);

    // Duplicate page in Organizer -> objects duplicated independently
    await page.locator('#pdf-mode-organizer').click();
    await page.locator('.org-card').nth(0).locator('.org-checkbox').click();
    await page.locator('#org-duplicate').click();
    await expect(page.locator('.org-card')).toHaveCount(3);
  });
});
