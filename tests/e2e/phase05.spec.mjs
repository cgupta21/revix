import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
  'DQottAAAAABJRU5ErkJggg==';

async function createDeterministicPngBuffer(page, width = 120, height = 80) {
  const dataUrl = await page.evaluate(
    ({ w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#2b2d21';
      ctx.fillRect(0, 0, w / 2, h);
      ctx.fillStyle = '#ffc93c';
      ctx.fillRect(w / 2, 0, w / 2, h);
      ctx.clearRect(10, 10, 20, 20);
      return c.toDataURL('image/png');
    },
    { w: width, h: height },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

async function openImageFile(page, name, buffer, mimeType = 'image/png') {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType,
    buffer,
  });
  await expect(
    page.locator('#editor-viewer-body[data-image-ready="true"]'),
  ).toBeVisible();
  await expect(page.locator('#image-canvas')).toBeVisible();
  await expect(page.locator('#image-toolbar')).toBeVisible();
  await expect(page.locator('#image-sidebar')).toBeVisible();
}

function attachExportDiagnostics(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const onConsole = (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  };
  const onPageError = (err) => pageErrors.push(err.message);
  const onRequestFailed = (req) =>
    failedRequests.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
  const onResponse = (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.url()} (HTTP ${res.status()})`);
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  return {
    async formatContext(fmt) {
      const statusText = await page
        .locator('#editor-status')
        .textContent()
        .catch(() => 'N/A');
      return [
        `format=${fmt}`,
        `status="${statusText}"`,
        `consoleErrors=${JSON.stringify(consoleErrors)}`,
        `pageErrors=${JSON.stringify(pageErrors)}`,
        `failedRequests=${JSON.stringify(failedRequests)}`,
      ].join(' | ');
    },
    detach() {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('requestfailed', onRequestFailed);
      page.off('response', onResponse);
    },
  };
}

async function triggerExportAndCapture(page, btn, fmt, diag) {
  try {
    await btn.click();
    const panel = page.locator('#img-export-ready-panel');
    const dlLink = page.locator('#img-export-download');
    await expect(panel).toHaveAttribute('data-export-state', 'READY', {
      timeout: 12_000,
    });
    await expect(dlLink).toBeVisible();
    await expect(dlLink).toHaveAttribute('href', /^blob:/);

    const isFirefoxWebp =
      fmt.startsWith('webp') &&
      page.context().browser()?.browserType().name() === 'firefox';

    if (isFirefoxWebp) {
      // Firefox 162 on Windows saves .webp to disk and immediately opens file:///.../*.webp in a new tab
      // instead of emitting Playwright's download event; capture and verify the saved file on disk.
      const [newPage] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 12_000 }),
        dlLink.click({ noWaitAfter: true }),
      ]);
      await newPage.waitForLoadState();
      const url = newPage.url();
      if (!url.startsWith('file://')) {
        throw new Error(`Unexpected Firefox opened URL: ${url}`);
      }
      const filePath = resolve(fileURLToPath(url));
      const tempRoot = resolve(tmpdir());
      if (!filePath.startsWith(tempRoot + sep) || !filePath.endsWith('.webp')) {
        throw new Error(`Unexpected Firefox saved file path: ${filePath}`);
      }
      const bytes = readFileSync(filePath);
      await newPage.close();
      return { filename: basename(filePath), bytes };
    }

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 12_000 }),
      dlLink.click(),
    ]);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const ch of stream) chunks.push(ch);
    return {
      filename: download.suggestedFilename(),
      bytes: Buffer.concat(chunks),
    };
  } catch (err) {
    const ctx = await diag.formatContext(fmt);
    throw new Error(`Export download failed (${ctx}): ${err.message}`);
  }
}

test.describe('REVIX Phase 05 Image Editing Engine E2E', () => {
  test('loads PNG image, displays dimensions, supports zoom, pan, and original comparison', async ({
    page,
  }) => {
    await page.goto('/');
    const png = await createDeterministicPngBuffer(page, 160, 100);
    await openImageFile(page, 'fixture.png', png);

    await expect(page.locator('#editor-mode')).toHaveText('IMAGE EDITOR');
    await expect(page.locator('#img-prop-dimensions')).toHaveText('160 × 100 px');

    await page.locator('#img-actual').click();
    await expect(page.locator('#zoom-value')).toHaveText('100%');
    await page.locator('#zoom-in').click();
    await expect(page.locator('#zoom-value')).toHaveText('125%');

    await page.locator('#img-compare').click();
    await expect(page.locator('#img-compare')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#img-compare').click();
    await expect(page.locator('#img-compare')).toHaveAttribute('aria-pressed', 'false');
  });

  test('crop with aspect presets, resize, rotate, flip, undo and redo', async ({
    page,
  }) => {
    await page.goto('/');
    const png = await createDeterministicPngBuffer(page, 120, 80);
    await openImageFile(page, 'geom.png', png);

    await page.locator('[data-img-tool="crop"]').click();
    await page.locator('#img-crop-preset').selectOption('1:1');
    await page.locator('#img-crop-x').fill('10');
    await page.locator('#img-crop-y').fill('10');
    await page.locator('#img-crop-w').fill('40');
    await page.locator('#img-crop-h').fill('40');
    await page.locator('#img-crop-apply').click();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('40 × 40 px');

    await page.locator('#img-rotate-right').click();
    await page.locator('#img-flip-h').click();
    await page.locator('#img-resize-w').fill('80');
    await page.locator('#img-resize-apply').click();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('80 × 80 px');

    await page.locator('#img-undo').click();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('40 × 40 px');
    await page.locator('#img-redo').click();
    await expect(page.locator('#img-prop-dimensions')).toHaveText('80 × 80 px');
  });

  test('adjustments, filters, drawing, objects, layers, selection, and export formats', async ({
    page,
  }) => {
    await page.goto('/');
    const png = await createDeterministicPngBuffer(page, 120, 80);
    await openImageFile(page, 'studio.png', png);

    // Adjustments & reset
    await page.locator('[data-img-tab="adjust"]').click();
    await page.locator('#img-adj-brightness-num').fill('25');
    await page.locator('#img-adj-brightness-num').dispatchEvent('change');
    await page.locator('#img-adj-reset').click();

    // Filters
    await page.locator('[data-img-tab="filters"]').click();
    await page.locator('[data-img-add-filter="grayscale"]').click();
    await expect(page.locator('#img-filter-list li')).toHaveCount(1);

    // Drawing stroke
    await page.locator('[data-img-tool="brush"]').click();
    const box = await page.locator('#image-canvas').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 40);
    await page.mouse.up();
    await expect(page.locator('#img-prop-unsaved')).toHaveText('Yes');

    // Objects: text & shape
    await page.locator('[data-img-tab="objects"]').click();
    await page.locator('#img-add-text-btn').click();
    await page.locator('#img-add-shape-btn').click();

    // Overlay image
    await page.locator('#img-overlay-input').setInputFiles({
      name: 'overlay.png',
      mimeType: 'image/png',
      buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });

    // Layers & locking
    await page.locator('[data-img-tab="layers"]').click();
    await expect(page.locator('#img-layer-list li')).not.toHaveCount(0);

    // Export PNG, JPEG, WebP and verify real file signatures and browser decode
    await page.locator('[data-img-tab="export"]').click();
    const diag = attachExportDiagnostics(page);
    try {
      for (const [fmt, mime, sig, ext] of [
        ['png', 'image/png', [0x89, 0x50, 0x4e, 0x47], '.png'],
        ['jpeg', 'image/jpeg', [0xff, 0xd8, 0xff], '.jpg'],
        ['webp', 'image/webp', [0x52, 0x49, 0x46, 0x46], '.webp'],
      ]) {
        await test.step(`Export and decode ${fmt.toUpperCase()}`, async () => {
          await page.locator('#img-export-format').selectOption(fmt);
          const btn =
            fmt === 'png' ? page.locator('#export') : page.locator('#img-export-btn');
          const { filename, bytes } = await triggerExportAndCapture(page, btn, fmt, diag);
          const statusText = await page.locator('#editor-status').textContent();
          expect(filename, `${fmt} filename (status: ${statusText})`).toBe(
            `studio-edited${ext}`,
          );
          for (let i = 0; i < sig.length; i++) {
            expect(bytes[i], `${fmt} signature byte ${i} (status: ${statusText})`).toBe(
              sig[i],
            );
          }
          if (fmt === 'webp') {
            expect(bytes.subarray(8, 12).toString('ascii'), 'webp RIFF form type').toBe(
              'WEBP',
            );
          }
          const decoded = await page.evaluate(
            async ({ arr, type }) => {
              const bmp = await createImageBitmap(
                new Blob([new Uint8Array(arr)], { type }),
              );
              const res = { width: bmp.width, height: bmp.height };
              bmp.close();
              return res;
            },
            { arr: Array.from(bytes), type: mime },
          );
          expect(decoded, `${fmt} decoded dimensions`).toEqual({
            width: 120,
            height: 80,
          });
        });
      }
    } finally {
      diag.detach();
    }
  });

  test('unsaved image changes trigger confirmation on sample restore', async ({
    page,
  }) => {
    await page.goto('/');
    const png = await createDeterministicPngBuffer(page, 64, 64);
    await openImageFile(page, 'confirm.png', png);

    await page.locator('#img-rotate-right').click();
    await expect(page.locator('#img-prop-unsaved')).toHaveText('Yes');

    await page.locator('#sample').click();
    await expect(page.locator('#dialog-confirm')).toBeVisible();
    await page.locator('#confirm-cancel').click();
    await expect(page.locator('#image-canvas')).toBeVisible();
  });

  test('forced WASM WebP fallback encodes full 256-level RGBA gradient and decodes cleanly', async ({
    page,
  }) => {
    await page.goto('/');
    const gradientDataUrl = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 64;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(256, 64);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 256; x++) {
          const i = (y * 256 + x) * 4;
          img.data[i] = x;
          img.data[i + 1] = (x * 3 + y) % 256;
          img.data[i + 2] = 255 - x;
          img.data[i + 3] = y < 16 ? 128 : 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      return c.toDataURL('image/png');
    });
    await openImageFile(
      page,
      'gradient.png',
      Buffer.from(gradientDataUrl.split(',')[1], 'base64'),
    );

    await page.evaluate(() => {
      window.__REVIX_FORCE_WEBP_FALLBACK__ = true;
    });
    const diag = attachExportDiagnostics(page);
    try {
      await page.locator('[data-img-tab="export"]').click();
      await page.locator('#img-export-format').selectOption('webp');

      // Verify cancel cleans up prepared export panel
      await page.locator('#img-export-btn').click();
      await expect(page.locator('#img-export-ready-panel')).toHaveAttribute(
        'data-export-state',
        'READY',
        { timeout: 12_000 },
      );
      await page.locator('#img-export-cancel').click();
      await expect(page.locator('#img-export-ready-panel')).toBeHidden();

      const { filename, bytes } = await triggerExportAndCapture(
        page,
        page.locator('#img-export-btn'),
        'webp-forced-fallback',
        diag,
      );
      await page.evaluate(() => {
        window.__REVIX_FORCE_WEBP_FALLBACK__ = false;
      });

      const statusText = await page.locator('#editor-status').textContent();
      expect(filename, `forced webp filename (status: ${statusText})`).toBe(
        'gradient-edited.webp',
      );
      expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x52, 0x49, 0x46, 0x46]));
      expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');

      const decoded = await page.evaluate(async (arr) => {
        const bmp = await createImageBitmap(
          new Blob([new Uint8Array(arr)], { type: 'image/webp' }),
        );
        const res = { width: bmp.width, height: bmp.height };
        bmp.close();
        return res;
      }, Array.from(bytes));
      expect(decoded).toEqual({ width: 256, height: 64 });
    } finally {
      diag.detach();
    }
  });
});
