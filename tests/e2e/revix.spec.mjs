import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
  'DQottAAAAABJRU5ErkJggg==';

async function buildPdfBuffer(pages) {
  const doc = await PDFDocument.create();
  doc.setTitle('REVIX Test');
  doc.setAuthor('REVIX QA');
  for (const spec of pages) {
    const page = doc.addPage([spec.width, spec.height]);
    page.drawRectangle({
      x: 20,
      y: 20,
      width: spec.width - 40,
      height: spec.height - 40,
      color: rgb(0.92, 0.92, 0.9),
    });
    page.drawText(spec.label, {
      x: 36,
      y: spec.height - 60,
      size: 16,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return Buffer.from(await doc.save());
}

function buildEncryptedPdfBuffer() {
  const raw = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
    '4 0 obj << /Filter /Standard /V 1 /R 2 /O (abc) /U (def) /P -4 >> endobj',
    'trailer << /Root 1 0 R /Encrypt 4 0 R >>',
    '%%EOF',
  ].join('\n');
  return Buffer.from(raw, 'utf8');
}

async function uploadBuffer(page, name, mimeType, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType,
    buffer,
  });
}

test.describe('REVIX Phase 02A E2E', () => {
  test('preserves branding, theme toggle, laser animation, and zero external requests', async ({
    page,
    baseURL,
  }) => {
    const externalRequests = [];
    page.on('request', (req) => {
      const url = req.url();
      if (
        new URL(url).origin !== new URL(baseURL).origin &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto('/');
    await expect(page).toHaveTitle(/REVIX/);
    await expect(page.locator('.brand')).toContainText('REVIX');
    await expect(page.locator('[data-brand]')).toHaveAttribute(
      'src',
      /logo-dark\.svg|data:image\/svg\+xml/,
    );
    await expect(page.locator('#laser svg')).toBeVisible();
    await expect(page.locator('#laser-sequence button')).toHaveCount(4);

    await page.locator('#laser-sequence button').nth(2).click();
    await expect(page.locator('#laser-phase')).toContainText('Resume');

    await page.locator('#laser-toggle').click();
    await expect(page.locator('#laser-toggle')).toHaveText(/Play|Pause/);

    await page.locator('#theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('[data-brand]')).toHaveAttribute(
      'src',
      'assets/brand/logo-light.svg',
    );

    expect(externalRequests).toEqual([]);
  });

  test('More Tools dropdown UI, keyboard navigation, themes, and mobile bounds', async ({
    page,
  }) => {
    await page.goto('/');
    const trigger = page.locator('#more-tools-btn');
    const menu = page.locator('#more-tools-menu');

    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeHidden();

    // Open via click
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toBeVisible();
    await expect(menu).toContainText('FILE UTILITIES');
    await expect(menu).toContainText('GRAVIPRESS');
    await expect(menu).toContainText('Compress your files.');
    await expect(menu).toContainText('PRISMEX');
    await expect(menu).toContainText('Convert file formats.');
    await expect(menu).not.toContainText('VaultForge');

    const gravipress = menu.locator('a[href="https://gravipress.pages.dev/"]');
    const prismex = menu.locator('a[href="https://prismex.pages.dev/"]');
    await expect(gravipress).toBeVisible();
    await expect(prismex).toBeVisible();
    await expect(gravipress.locator('svg')).toHaveCount(2);
    await expect(prismex.locator('svg')).toHaveCount(2);

    // Opaque surface background
    const bgAlpha = await menu.evaluate((el) => {
      const bg = getComputedStyle(el).backgroundColor;
      return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
    });
    expect(bgAlpha).toBe(true);

    // Outside click closes dropdown
    await page.locator('h1').click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeHidden();

    // Keyboard navigation: ArrowDown opens & focuses first item, ArrowUp wraps, Escape closes & restores focus
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(gravipress).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(prismex).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(gravipress).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();

    // Light theme check
    await page.locator('#theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await trigger.click();
    await expect(menu).toBeVisible();

    // Mobile viewport overflow check
    await page.setViewportSize({ width: 375, height: 812 });
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  });

  test('text and image editing regression checks', async ({ page }) => {
    await page.goto('/');

    const textarea = page.locator('.text-page');
    await expect(textarea).toBeVisible();
    await textarea.fill('Updated local text');
    await expect(page.locator('#editor-status')).toHaveText('Unsaved changes');

    const [txtDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    expect(txtDownload.suggestedFilename()).toBe('Sample report.txt');

    await page.locator('#sample').click();
    await expect(page.locator('#editor-status')).toHaveText('Sample restored');

    const rectPng = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 8;
      c.height = 4;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffc93c';
      ctx.fillRect(0, 0, 8, 4);
      return c.toDataURL('image/png');
    });
    await uploadBuffer(
      page,
      'tiny.png',
      'image/png',
      Buffer.from(rectPng.split(',')[1], 'base64'),
    );
    await expect(
      page.locator('#editor-viewer-body[data-image-ready="true"]'),
    ).toBeVisible();
    await expect(page.locator('#image-canvas')).toBeVisible();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('8 × 4 px');

    await page.locator('#rotate').click();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('4 × 8 px');

    await page.locator('#export').click();
    const dlLink = page.locator('#img-export-download');
    await expect(page.locator('#img-export-ready-panel')).toHaveAttribute(
      'data-export-state',
      'READY',
    );
    await expect(dlLink).toBeVisible();
    await expect(dlLink).toHaveAttribute('href', /^blob:/);

    const [imgDownload] = await Promise.all([
      page.waitForEvent('download'),
      dlLink.click(),
    ]);
    expect(imgDownload.suggestedFilename()).toBe('tiny-edited.png');
    const stream = await imgDownload.createReadStream();
    const chunks = [];
    for await (const ch of stream) chunks.push(ch);
    const outBytes = Buffer.concat(chunks);
    expect(outBytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(outBytes.readUInt32BE(16)).toBe(4);
    expect(outBytes.readUInt32BE(20)).toBe(8);
  });

  test('single-page, multi-page, navigation, thumbnails, zoom, fit, and mixed sizes', async ({
    page,
  }) => {
    await page.goto('/');

    const singlePdf = await buildPdfBuffer([
      { width: 612, height: 792, label: 'Single Page' },
    ]);
    await uploadBuffer(page, 'single.pdf', 'application/pdf', singlePdf);
    await expect(page.locator('#pdf-canvas')).toBeVisible();
    await expect(page.locator('#pdf-page-total')).toHaveText('1');
    await expect(page.locator('#property-pages')).toHaveText('1');
    await expect(page.locator('#property-metadata')).toContainText('REVIX Test');

    const mixedPdf = await buildPdfBuffer([
      { width: 400, height: 600, label: 'Page 1 Portrait' },
      { width: 700, height: 400, label: 'Page 2 Landscape' },
      { width: 400, height: 600, label: 'Page 3 Portrait' },
    ]);
    await uploadBuffer(page, 'mixed.pdf', 'application/pdf', mixedPdf);

    await expect(page.locator('#pdf-page-total')).toHaveText('3');
    await expect(page.locator('#property-dimensions')).toContainText('Mixed');
    await expect(page.locator('.pdf-thumb')).toHaveCount(3);

    const p1Box = await page.locator('#pdf-canvas').boundingBox();
    expect(p1Box.height).toBeGreaterThan(p1Box.width);

    await page.locator('#pdf-next').click();
    await expect(page.locator('#pdf-page-input')).toHaveValue('2');
    const p2Box = await page.locator('#pdf-canvas').boundingBox();
    expect(p2Box.width).toBeGreaterThan(p2Box.height);

    await page.locator('#pdf-page-input').fill('3');
    await page.locator('#pdf-page-input').dispatchEvent('change');
    await expect(page.locator('#pdf-page-input')).toHaveValue('3');

    await page.locator('.pdf-thumb').first().click();
    await expect(page.locator('#pdf-page-input')).toHaveValue('1');

    await page.locator('#pdf-fit-width').click();
    await expect(page.locator('#pdf-fit-width')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#pdf-fit-page').click();
    await expect(page.locator('#pdf-fit-page')).toHaveAttribute('aria-pressed', 'true');

    const beforeZoom = await page.locator('#zoom-value').textContent();
    await page.locator('#zoom-in').click();
    await expect(page.locator('#zoom-value')).not.toHaveText(beforeZoom);
  });

  test('preview rotation vs permanent rotation, export, and reopen', async ({ page }) => {
    await page.goto('/');

    const pdf = await buildPdfBuffer([{ width: 400, height: 600, label: 'Rotate Me' }]);
    await uploadBuffer(page, 'rotate.pdf', 'application/pdf', pdf);
    await expect(page.locator('#pdf-canvas')).toBeVisible();

    await page.locator('#pdf-rotate-preview').click();
    await expect(page.locator('#property-preview-rotation')).toHaveText('90°');
    await expect(page.locator('#file-info')).not.toContainText('Unsaved changes');

    await page.locator('#pdf-rotate-page').click();
    await expect(page.locator('#property-page-rotation')).toHaveText('90°');
    await expect(page.locator('#file-info')).toContainText('Unsaved changes');

    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    expect(pdfDownload.suggestedFilename()).toBe('rotate-edited.pdf');

    const downloadPath = await pdfDownload.path();
    const exportedBytes = await readFile(downloadPath);

    await uploadBuffer(page, 'reopened.pdf', 'application/pdf', exportedBytes);
    await expect(page.locator('#pdf-canvas')).toBeVisible();
    await expect(page.locator('#property-page-rotation')).toHaveText('0°');
    const reopenedBox = await page.locator('#pdf-canvas').boundingBox();
    expect(reopenedBox.width).toBeGreaterThan(reopenedBox.height);
  });

  test('handles encrypted, corrupted, and oversized PDFs gracefully', async ({
    page,
  }, testInfo) => {
    await page.goto('/');

    await uploadBuffer(
      page,
      'encrypted.pdf',
      'application/pdf',
      buildEncryptedPdfBuffer(),
    );
    await expect(page.locator('#pdf-state-overlay')).toBeVisible();
    await expect(page.locator('#pdf-state-overlay')).toContainText(/encrypted|password/i);

    await uploadBuffer(
      page,
      'corrupted.pdf',
      'application/pdf',
      Buffer.from('%PDF-1.7\ncorrupted', 'utf8'),
    );
    await expect(page.locator('#pdf-state-overlay')).toBeVisible();
    await expect(page.locator('#pdf-state-overlay')).toContainText(
      /corrupted|unable to parse/i,
    );

    const hugePath = testInfo.outputPath('huge.pdf');
    const oversized = Buffer.alloc(51 * 1024 * 1024, 0x20);
    oversized.write('%PDF-1.7\n', 0, 'ascii');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(hugePath, oversized);
    await page.locator('#file-input').setInputFiles(hugePath);
    await expect(page.locator('#pdf-state-overlay')).toBeVisible();
    await expect(page.locator('#pdf-state-overlay')).toContainText(/50 MiB limit/i);
  });

  test('rapid document switching and cleanup when returning to sample', async ({
    page,
  }) => {
    await page.goto('/');

    const pdfA = await buildPdfBuffer([
      { width: 400, height: 600, label: 'Doc A1' },
      { width: 400, height: 600, label: 'Doc A2' },
    ]);
    const pdfB = await buildPdfBuffer([{ width: 600, height: 400, label: 'Doc B1' }]);

    await page.locator('#file-input').setInputFiles({
      name: 'doc-a.pdf',
      mimeType: 'application/pdf',
      buffer: pdfA,
    });
    await page.locator('#file-input').setInputFiles({
      name: 'doc-b.pdf',
      mimeType: 'application/pdf',
      buffer: pdfB,
    });

    await expect(page.locator('#file-name')).toHaveText('doc-b.pdf');
    await expect(page.locator('#pdf-page-total')).toHaveText('1');
    await expect(page.locator('.pdf-thumb')).toHaveCount(1);

    await page.locator('#sample').click();
    await expect(page.locator('.text-page')).toBeVisible();
    await expect(page.locator('#pdf-thumbnails')).toBeHidden();
    await expect(page.locator('#pdf-nav')).toBeHidden();
    await expect(page.locator('#inspector-pdf')).toBeHidden();
  });
});
