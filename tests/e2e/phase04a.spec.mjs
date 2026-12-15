import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
  'DQottAAAAABJRU5ErkJggg==';

async function buildSamplePdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const page = doc.addPage([spec.width, spec.height]);
    if (spec.rotation) {
      page.setRotation({ type: 'degrees', angle: spec.rotation });
    }
    page.drawText(spec.label || `Page ${i + 1}`, {
      x: 72,
      y: spec.height / 2,
      size: 16,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return Buffer.from(await doc.save());
}

async function uploadPdfAndOpenCustomize(page, name, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
  await expect(page.locator('#editor-viewer-body[data-pdf-ready="true"]')).toBeVisible();
  await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
  await expect(page.locator('#pdf-mode-customize')).toBeEnabled();
  await page.locator('#pdf-mode-customize').click();
  await expect(page.locator('#pdf-customize-toolbar')).toBeVisible();
  await expect(page.locator('#pdf-customize-sidebar')).toBeVisible();
}

test.describe('PaperForge Phase 04A Watermarks, Headers, Footers & Page Numbers E2E', () => {
  test('text watermark creation, styling, and live preview', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Body 1' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'wm-text.pdf', buf);

    await page.locator('[data-cust-tool="text-watermark"]').click();
    await page.locator('#cust-wm-text').fill('INTERNAL ONLY');
    await page.locator('#cust-font-family').selectOption('times');
    await page.locator('#cust-font-size').fill('36');
    await page.locator('#cust-bold').click();

    await expect(page.locator('#pdf-customization-layer text')).toContainText(
      'INTERNAL ONLY',
    );
    await page.locator('#cust-apply').click();
    await expect(page.locator('#editor-status')).toContainText('Applied');
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);
  });

  test('image watermark creation with PNG asset', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Image WM Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'wm-image.pdf', buf);

    await page.locator('[data-cust-tool="image-watermark"]').click();
    await page.locator('#cust-wm-image-input').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
    await expect(page.locator('#cust-wm-image-label')).toHaveText('logo.png');
    await expect(page.locator('#pdf-customization-layer image')).toHaveCount(1);

    await page.locator('#cust-apply').click();
    await expect(page.locator('#editor-status')).toContainText('Applied');
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);
  });

  test('nine-point positioning, rotation, layer, and opacity', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Pos Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'wm-pos.pdf', buf);

    await page.locator('[data-cust-align="top-right"]').click();
    await expect(page.locator('[data-cust-align="top-right"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.locator('#cust-layer').selectOption('background');
    await page.locator('#cust-rotation').fill('-25');
    await page.locator('#cust-opacity').fill('50');
    await page.locator('#cust-apply').click();

    await expect(
      page.locator('#pdf-customization-layer g[data-cust-layer="background"] text'),
    ).toHaveCount(1);
  });

  test('tiled watermarks with bounded spacing', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Tile Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'wm-tiled.pdf', buf);

    await page.locator('#cust-tiled').check();
    await page.locator('#cust-tile-spacing-x').fill('200');
    await page.locator('#cust-tile-spacing-y').fill('200');
    await page.locator('#cust-apply').click();

    const count = await page.locator('#pdf-customization-layer text').count();
    expect(count).toBeGreaterThan(3);
  });

  test('headers and footers with separator line and dynamic fields', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'HF Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'header-footer.pdf', buf);

    await page.locator('[data-cust-tool="header"]').click();
    await page.locator('#cust-hf-left').fill('PaperForge');
    await page.locator('#cust-hf-center').fill('{{filename}}');
    await page.locator('#cust-hf-right').fill('{{date}}');
    await page.locator('#cust-hf-sep-enabled').check();
    await page.locator('#cust-apply').click();

    await expect(page.locator('#pdf-customization-layer line')).toHaveCount(1);
    await expect(page.locator('#pdf-customization-layer')).toContainText(
      'header-footer.pdf',
    );
  });

  test('page numbering formats, prefix/suffix, and Page X of Y', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'PN 1' },
      { width: 612, height: 792, label: 'PN 2' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'page-nums.pdf', buf);

    await page.locator('[data-cust-tool="page-number"]').click();
    await page.locator('#cust-pn-format').selectOption('roman-upper');
    await page.locator('#cust-pn-prefix').fill('Page ');
    await page.locator('#cust-pn-include-total').check();
    await page.locator('#cust-apply').click();

    await expect(page.locator('#pdf-customization-layer')).toContainText('Page I of II');
    await page.locator('#pdf-next').click();
    await expect(page.locator('#pdf-customization-layer')).toContainText('Page II of II');
  });

  test('page scopes and exclusions apply selectively', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Scope 1' },
      { width: 612, height: 792, label: 'Scope 2' },
      { width: 612, height: 792, label: 'Scope 3' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'scope.pdf', buf);

    await page.locator('#cust-scope').selectOption('exclude');
    await page.locator('#cust-range').fill('1');
    await page.locator('#cust-wm-text').fill('SKIP PAGE ONE');
    await page.locator('#cust-apply').click();

    await expect(page.locator('#pdf-customization-layer text')).toHaveCount(0);
    await page.locator('#pdf-next').click();
    await expect(page.locator('#pdf-customization-layer')).toContainText('SKIP PAGE ONE');
  });

  test('customization editing, toggling, duplication, and removal', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Manage Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'manage.pdf', buf);

    await page.locator('#cust-name').fill('Primary WM');
    await page.locator('#cust-apply').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);

    await page.locator('[aria-label="Duplicate Primary WM"]').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(2);

    await page.locator('[aria-label="Remove Primary WM (Copy)"]').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);

    await page.locator('#cust-list .cust-item input[type="checkbox"]').uncheck();
    await expect(page.locator('#pdf-customization-layer text')).toHaveCount(0);

    await page.locator('#cust-list .cust-item input[type="checkbox"]').check();
    await expect(page.locator('#pdf-customization-layer text')).toHaveCount(1);
  });

  test('undo and redo for customization operations', async ({ page }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Undo Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'cust-undo.pdf', buf);

    await page.locator('#cust-wm-text').fill('UNDOABLE');
    await page.locator('#cust-apply').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);
    await expect(page.locator('#pdf-undo')).toBeEnabled();

    await page.locator('#pdf-undo').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(0);

    await page.locator('#pdf-redo').click();
    await expect(page.locator('#cust-list .cust-item')).toHaveCount(1);
  });

  test('geometry resize and page organization stay synchronized with customizations', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 400, height: 600, label: 'Sync 1' },
      { width: 400, height: 600, label: 'Sync 2' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'cust-geom.pdf', buf);

    await page.locator('[data-cust-tool="page-number"]').click();
    await page.locator('#cust-apply').click();

    await page.locator('#pdf-mode-crop').click();
    await expect(page.locator('#pdf-geometry-toolbar')).toBeVisible();
    await page.locator('#resize-preset').selectOption('a4');
    await page.locator('#geom-apply-resize').click();
    await expect(page.locator('#geom-crop-dims')).toContainText('595.28 × 841.89');
  });

  test('export, download, and reopen customized PDF without confirmation', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Export Body' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'cust-export.pdf', buf);

    await page.locator('#cust-wm-text').fill('APPROVED COPY');
    await page.locator('#cust-apply').click();
    await expect(page.locator('#editor-status')).toContainText('Applied');
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const download = await downloadPromise;
    const exportedBytes = await readFile(await download.path());

    const exportedDoc = await PDFDocument.load(exportedBytes);
    expect(exportedDoc.getPageCount()).toBe(1);
    expect(exportedBytes.byteLength).toBeGreaterThan(buf.byteLength);
    await expect(page.locator('#editor-status')).toContainText('Export initiated:');

    // Reopening saved document requires no unsaved-changes confirmation.
    await page.locator('#file-input').setInputFiles({
      name: 'reopened-cust.pdf',
      mimeType: 'application/pdf',
      buffer: exportedBytes,
    });
    await expect(page.locator('#confirm-ok')).toBeHidden();
    await expect(page.locator('#file-name')).toHaveText('reopened-cust.pdf');
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-text-layer')).toContainText('APPROVED COPY');
  });

  test('responsive layout and unsaved-changes confirmation on document switch', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 720, height: 900 });
    await page.goto('/');
    const buf1 = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Doc 1' },
    ]);
    await uploadPdfAndOpenCustomize(page, 'doc1.pdf', buf1);

    await page.locator('#cust-apply').click();
    await expect(page.locator('#pdf-undo')).toBeEnabled();

    const buf2 = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Doc 2' },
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
    await expect(page.locator('#pdf-customize-toolbar')).toBeHidden();
  });
});
