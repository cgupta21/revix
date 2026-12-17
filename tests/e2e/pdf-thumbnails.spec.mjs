import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

async function buildDistinctPdf(pageCount, labelPrefix = 'PAGE') {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= pageCount; i += 1) {
    const page = doc.addPage([360, 480]);
    const r = ((i * 37) % 200) / 255;
    const g = ((i * 73) % 200) / 255;
    const b = ((i * 113) % 200) / 255;
    page.drawRectangle({ x: 30, y: 180, width: 300, height: 180, color: rgb(r, g, b) });
    page.drawText(`${labelPrefix} ${i}`, {
      x: 60,
      y: 255,
      size: 36,
      font,
      color: rgb(1, 1, 1),
    });
  }
  return Buffer.from(await doc.save());
}

async function getThumbVisualStats(page, pageNum) {
  return page.evaluate((num) => {
    const btn = document.querySelector(`#pdf-thumbnails .pdf-thumb[data-page="${num}"]`);
    if (!btn) return null;
    const c = btn.querySelector('canvas');
    if (!c || c.width === 0 || c.height === 0) {
      return {
        state: btn.dataset.thumbState || '',
        width: c?.width || 0,
        height: c?.height || 0,
        nonWhite: 0,
        hash: 0,
      };
    }
    const ctx = c.getContext('2d');
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0;
    let hash = 2166136261;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r < 245 || g < 245 || b < 245) {
        nonWhite += 1;
      }
      if ((i & 63) === 0) {
        hash = Math.imul(hash ^ ((r << 16) | (g << 8) | b), 16777619) >>> 0;
      }
    }
    return {
      state: btn.dataset.thumbState || '',
      width: c.width,
      height: c.height,
      nonWhite,
      hash,
    };
  }, pageNum);
}

test.describe('REVIX PDF Thumbnail Rendering E2E', () => {
  test('45-page PDF renders distinct non-white thumbnails, preserves them across modes, scrolls, rotates, and replaces cleanly', async ({
    page,
  }) => {
    const pdf45 = await buildDistinctPdf(45, 'P45');
    await page.goto('/');
    await page.locator('#file-input').setInputFiles({
      name: 'fortyfive.pdf',
      mimeType: 'application/pdf',
      buffer: pdf45,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'true',
    );
    await expect(page.locator('#pdf-thumbnails .pdf-thumb')).toHaveCount(45);

    // Wait for first visible thumbnails to finish rendering with actual non-white pixels
    for (const p of [1, 2, 3]) {
      await expect(
        page.locator(`#pdf-thumbnails .pdf-thumb[data-page="${p}"]`),
      ).toHaveAttribute('data-thumb-state', 'rendered', { timeout: 15_000 });
    }
    const s1 = await getThumbVisualStats(page, 1);
    const s2 = await getThumbVisualStats(page, 2);
    expect(s1.nonWhite).toBeGreaterThan(500);
    expect(s2.nonWhite).toBeGreaterThan(500);
    expect(s1.hash).not.toBe(s2.hash);

    // Mode switching must preserve rendered thumbnails (regression for blank white thumbnails)
    for (const modeSelector of [
      '#pdf-mode-edit',
      '#pdf-mode-annotate',
      '#pdf-mode-crop',
      '#pdf-mode-customize',
      '#pdf-mode-sign',
    ]) {
      await page.locator(modeSelector).click();
      await expect(
        page.locator('#pdf-thumbnails .pdf-thumb[data-page="1"]'),
      ).toHaveAttribute('data-thumb-state', 'rendered');
      const modeStats = await getThumbVisualStats(page, 1);
      expect(modeStats.nonWhite).toBeGreaterThan(500);
    }

    // Return to viewer mode by toggling Sign & Fill off
    await page.locator('#pdf-mode-sign').click();

    // Scroll to distant thumbnail (page 40), prioritize/render it, and click to navigate
    const thumb40 = page.locator('#pdf-thumbnails .pdf-thumb[data-page="40"]');
    await thumb40.scrollIntoViewIfNeeded();
    await expect(thumb40).toHaveAttribute('data-thumb-state', 'rendered', {
      timeout: 20_000,
    });
    const s40 = await getThumbVisualStats(page, 40);
    expect(s40.nonWhite).toBeGreaterThan(500);
    expect(s40.hash).not.toBe(s1.hash);

    await thumb40.click();
    await expect(thumb40).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#pdf-page-input')).toHaveValue('40');

    // Permanent rotation updates thumbnail pixels
    await page.locator('#pdf-rotate-page').click();
    await expect
      .poll(async () => (await getThumbVisualStats(page, 40)).hash)
      .not.toBe(s40.hash);

    // Document replacement clears stale 45 thumbnails and renders new 2-page PDF
    const pdf2 = await buildDistinctPdf(2, 'NEW');
    await page.locator('#file-input').setInputFiles({
      name: 'two.pdf',
      mimeType: 'application/pdf',
      buffer: pdf2,
    });
    await expect(page.locator('#dialog-confirm')).toBeVisible();
    await page.locator('#confirm-ok').click();
    await expect(page.locator('#pdf-thumbnails .pdf-thumb')).toHaveCount(2);
    await expect(
      page.locator('#pdf-thumbnails .pdf-thumb[data-page="1"]'),
    ).toHaveAttribute('data-thumb-state', 'rendered', { timeout: 15_000 });
    const new1 = await getThumbVisualStats(page, 1);
    expect(new1.nonWhite).toBeGreaterThan(500);
    expect(new1.hash).not.toBe(s1.hash);
  });
});
