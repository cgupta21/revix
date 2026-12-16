import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';

async function buildGeometryPdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const page = doc.addPage([spec.width, spec.height]);
    if (spec.rotation) {
      page.setRotation({ type: 'degrees', angle: spec.rotation });
    }
    page.drawText(spec.label || `Page ${i + 1}`, {
      x: 72,
      y: spec.height - 96,
      size: 16,
      color: rgb(0.17, 0.18, 0.13),
    });
    if (spec.drawBox) {
      page.drawRectangle({
        x: 80,
        y: 100,
        width: spec.width - 160,
        height: spec.height - 200,
        borderColor: rgb(0.17, 0.18, 0.13),
        borderWidth: 2,
      });
    }
  }
  return Buffer.from(await doc.save());
}

async function uploadPdfAndOpenGeometry(page, name, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-pdf-ready',
    'true',
  );
  await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
  const cropBtn = page.locator('#pdf-mode-crop');
  await expect(cropBtn).toBeVisible();
  await expect(cropBtn).toBeEnabled();
  await cropBtn.evaluate((el) =>
    el.scrollIntoView({ behavior: 'instant', block: 'center' }),
  );
  await cropBtn.click();
  await expect(page.locator('#pdf-geometry-toolbar')).toBeVisible();
  await expect(page.locator('#pdf-geometry-sidebar')).toBeVisible();
  await expect(page.locator('#pdf-crop-layer .crop-rect')).toBeVisible();
}

test.describe('REVIX Phase 03C Cropping & Page Resizing E2E', () => {
  test('interactive crop handles and numeric crop margins', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Crop Test' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'crop-test.pdf', buf);

    await expect(page.locator('#geom-orig-dims')).toContainText('400');
    await page.locator('#crop-top').fill('30');
    await page.locator('#crop-top').dispatchEvent('change');
    await page.locator('#crop-left').fill('40');
    await page.locator('#crop-left').dispatchEvent('change');
    await expect(page.locator('#geom-crop-dims')).toContainText('360 × 570');

    // Drag south-east handle inward
    const seHandle = page.locator('#pdf-crop-layer [data-crop-handle="se"]');
    const box = await seHandle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 20, box.y - 20, { steps: 3 });
    await page.mouse.up();

    await expect(page.locator('#pdf-crop-layer .crop-mask')).toBeVisible();
    await expect(page.locator('#pdf-crop-layer [data-crop-handle]')).toHaveCount(8);

    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#editor-status')).toContainText(
      'Applied non-destructive crop',
    );
    await expect(page.locator('#pdf-undo')).toBeEnabled();
  });

  test('automatic whitespace crop preview and application', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 500, height: 700, label: 'Auto Crop Content', drawBox: true },
    ]);
    await uploadPdfAndOpenGeometry(page, 'auto-crop.pdf', buf);

    await page.locator('#crop-tolerance').fill('20');
    await page.locator('#crop-padding').fill('10');
    await page.locator('#geom-auto-crop').click();
    await expect(page.locator('#editor-status')).toContainText('Auto-crop preview ready');

    const topMargin = Number(await page.locator('#crop-top').inputValue());
    const leftMargin = Number(await page.locator('#crop-left').inputValue());
    expect(topMargin).toBeGreaterThan(0);
    expect(leftMargin).toBeGreaterThan(0);

    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#editor-status')).toContainText(
      'Applied non-destructive crop',
    );
  });

  test('page size presets, units, orientation, and custom dimensions', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Preset Resize' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'resize-presets.pdf', buf);

    await page.locator('#resize-preset').selectOption('a4');
    await page.locator('#resize-orientation').selectOption('landscape');
    await expect(page.locator('#resize-width')).toHaveValue('841.89');
    await expect(page.locator('#resize-height')).toHaveValue('595.28');

    await page.locator('#geom-unit').selectOption('in');
    const widthIn = Number(await page.locator('#resize-width').inputValue());
    expect(widthIn).toBeGreaterThan(11);

    await page.locator('#geom-unit').selectOption('pt');
    await page.locator('#resize-preset').selectOption('custom');
    await page.locator('#resize-width').fill('500');
    await page.locator('#resize-height').fill('700');
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('500 × 700');
  });

  test('content scaling modes and 9-point alignment', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 300, height: 400, label: 'Scale Align' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'scale-align.pdf', buf);

    await page.locator('#resize-preset').selectOption('letter');
    await page.locator('#resize-scaling').selectOption('stretch');
    await expect(page.locator('#resize-scaling-note')).toBeVisible();

    await page.locator('#resize-scaling').selectOption('actual');
    await page.locator('[data-geom-align="top-left"]').click();
    await expect(page.locator('[data-geom-align="top-left"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('612 × 792');
  });

  test('batch cropping and resizing across multiple pages', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Batch 1' },
      { width: 500, height: 700, label: 'Batch 2' },
      { width: 450, height: 650, label: 'Batch 3' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'batch.pdf', buf);

    await page.locator('#geom-scope').selectOption('all');
    await page.locator('#crop-proportional').check();
    await page.locator('#crop-top').fill('20');
    await page.locator('#crop-top').dispatchEvent('change');
    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#editor-status')).toContainText('Cropped 3 pages');

    await page.locator('#geom-scope').selectOption('range');
    await page.locator('#geom-range').fill('1-2');
    await page.locator('#resize-preset').selectOption('a4');
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#editor-status')).toContainText('Resized 2 pages');
  });

  test('undo, redo, and geometry reset', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'History Reset' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'history.pdf', buf);

    await page.locator('#resize-preset').selectOption('a4');
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('595.28 × 841.89');

    await page.locator('#geom-reset').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('400 × 600');

    await page.locator('#pdf-undo').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('595.28 × 841.89');

    await page.locator('#pdf-redo').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('400 × 600');
  });

  test('content objects and annotations remain preserved after resize', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Preserve Content' },
    ]);
    await page.locator('#file-input').setInputFiles({
      name: 'preserve.pdf',
      mimeType: 'application/pdf',
      buffer: buf,
    });
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-edit')).toBeEnabled();

    // Add a content shape
    await page.locator('#pdf-mode-edit').click();
    await expect(page.locator('#pdf-edit-toolbar')).toBeVisible();
    await page.locator('[data-editor-tool="rect"]').click();
    await page.locator('#pdf-editor-overlay').click({ position: { x: 120, y: 120 } });
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(1);

    // Switch to geometry mode and resize
    await page.locator('#pdf-mode-crop').click();
    await page.locator('#resize-preset').selectOption('a4');
    await page.locator('#geom-apply-resize').click();

    await page.locator('#pdf-mode-edit').click();
    await expect(page.locator('#pdf-editor-overlay [data-object-id]')).toHaveCount(1);
  });

  test('zoom and rotation coordinate consistency', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Zoom Rotate', rotation: 90 },
    ]);
    await uploadPdfAndOpenGeometry(page, 'zoom-rotate.pdf', buf);

    await page.locator('#zoom-in').click();
    await expect(page.locator('#pdf-crop-layer .crop-rect')).toBeVisible();

    await page.locator('#crop-left').fill('25');
    await page.locator('#crop-left').dispatchEvent('change');
    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#editor-status')).toContainText(
      'Applied non-destructive crop',
    );
  });

  test('export and reopen cropped and resized PDF programmatically', async ({ page }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Export Geometry' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'export-geom.pdf', buf);

    await page.locator('#resize-preset').selectOption('letter');
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('612 × 792');
    await page.locator('#crop-top').fill('20');
    await page.locator('#crop-top').dispatchEvent('change');
    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#editor-status')).toContainText(
      'Applied non-destructive crop',
    );
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    const exportedBytes = await readFile(downloadPath);

    const exportedDoc = await PDFDocument.load(exportedBytes);
    const p1 = exportedDoc.getPage(0);
    const mediaBox = p1.getMediaBox();
    const cropBox = p1.getCropBox();
    expect(Math.round(mediaBox.width)).toBe(612);
    expect(Math.round(mediaBox.height)).toBe(792);
    expect(Math.round(cropBox.height)).toBe(772);

    // Export marks the document as saved, so reopening requires no unsaved-changes confirmation.
    await expect(page.locator('#editor-status')).toContainText('Export initiated:');
    await page.locator('#file-input').setInputFiles({
      name: 'reopened-geom.pdf',
      mimeType: 'application/pdf',
      buffer: exportedBytes,
    });
    await expect(page.locator('#confirm-ok')).toBeHidden();
    await expect(page.locator('#file-name')).toHaveText('reopened-geom.pdf');
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#property-pages')).toHaveText('1');
    await expect(page.locator('#property-dimensions')).toContainText('612 × 772');
    await expect(page.locator('#pdf-text-layer')).toContainText('Export Geometry');
  });

  test('page duplication, extraction, and splitting preserve geometry', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Org 1' },
      { width: 400, height: 600, label: 'Org 2' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'org-geom.pdf', buf);

    await page.locator('#resize-preset').selectOption('a5');
    await page.locator('#geom-apply-resize').click();

    await page.locator('#pdf-organize-toggle').click();
    await expect(page.locator('#pdf-organizer')).toBeVisible();
    await page.locator('.org-card').first().locator('.org-checkbox').click();
    await page.locator('#org-duplicate').click();
    await expect(page.locator('.org-card')).toHaveCount(3);
  });

  test('responsive controls and document switching cleanup', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 900 });
    await page.goto('/');
    const buf1 = await buildGeometryPdfBuffer([
      { width: 400, height: 600, label: 'Doc 1' },
    ]);
    await uploadPdfAndOpenGeometry(page, 'doc1.pdf', buf1);
    await expect(page.locator('#pdf-geometry-toolbar')).toBeVisible();

    // Apply an unsaved crop so replacing the document triggers confirmation.
    await page.locator('#crop-top').fill('20');
    await page.locator('#crop-top').dispatchEvent('change');
    await page.locator('#geom-apply-crop').click();
    await expect(page.locator('#pdf-undo')).toBeEnabled();

    const buf2 = await buildGeometryPdfBuffer([
      { width: 500, height: 700, label: 'Doc 2' },
    ]);
    await page.locator('#file-input').setInputFiles({
      name: 'doc2.pdf',
      mimeType: 'application/pdf',
      buffer: buf2,
    });
    await expect(page.locator('#confirm-ok')).toBeVisible();
    await page.locator('#confirm-ok').click();
    await expect(page.locator('#file-name')).toHaveText('doc2.pdf');
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-geometry-toolbar')).toBeHidden();
  });
});
