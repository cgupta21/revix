import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

async function createMultiPagePdfBuffer(pageCount = 5) {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pageCount; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`REVIX Phase 08B Page ${i}`, { x: 60, y: 760, size: 18 });
  }
  return Buffer.from(await doc.save());
}

async function createLargePngBuffer(page, width = 1600, height = 1200) {
  const dataUrl = await page.evaluate(
    ({ w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#eab308';
      ctx.fillRect(100, 100, w - 200, h - 200);
      return c.toDataURL('image/png');
    },
    { w: width, h: height },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('Phase 08B: Lazy workspace initialization defers heavy editor chunks until opened', async ({
  page,
}, testInfo) => {
  const requestedUrls = [];
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (req) => {
    failedRequests.push({
      url: req.url(),
      failure: req.failure()?.errorText || 'unknown',
    });
  });
  page.on('request', (req) => {
    try {
      requestedUrls.push(new URL(req.url()).pathname);
    } catch {
      // Ignore non-URL requests
    }
  });

  try {
    await page.goto('/');
    await expect(page.locator('#offline-open-btn')).toBeVisible();

    const eagerUrls = requestedUrls.slice();
    expect(
      eagerUrls.some(
        (p) =>
          p.includes('workspace-session-') ||
          p.includes('pdf-export-') ||
          p.includes('docx-export-') ||
          p.startsWith('/ocr/'),
      ),
    ).toBe(false);

    // Opening a PDF triggers lazy loading and initializes the PDF workspace
    const pdfBytes = await createMultiPagePdfBuffer(3);
    await page.locator('#file-input').setInputFiles({
      name: 'lazy-check.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'true',
      { timeout: 30_000 },
    );
    expect(requestedUrls.some((p) => p.includes('workspace-session-'))).toBe(true);
    expect(pageErrors).toEqual([]);
  } catch (err) {
    const diag = await page
      .evaluate(() => {
        const body = document.getElementById('editor-viewer-body');
        return {
          pdfReady: body?.getAttribute('data-pdf-ready') ?? null,
          imageReady: body?.getAttribute('data-image-ready') ?? null,
          docReady: body?.getAttribute('data-document-ready') ?? null,
          statusText: document.getElementById('status')?.textContent?.trim() || '',
        };
      })
      .catch(() => ({}));
    await testInfo.attach('phase08b-diagnostics.json', {
      body: JSON.stringify(
        {
          error: err?.message || String(err),
          ...diag,
          pageErrors,
          consoleErrors,
          failedRequests,
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    throw err;
  }
});

async function runWithDiagnostics(page, testInfo, fn) {
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (req) => {
    failedRequests.push({
      url: req.url(),
      failure: req.failure()?.errorText || 'unknown',
    });
  });

  try {
    await fn({ pageErrors });
  } catch (err) {
    const diag = await page
      .evaluate(() => {
        const body = document.getElementById('editor-viewer-body');
        return {
          pdfReady: body?.getAttribute('data-pdf-ready') ?? null,
          imageReady: body?.getAttribute('data-image-ready') ?? null,
          docReady: body?.getAttribute('data-document-ready') ?? null,
          statusText: document.getElementById('editor-status')?.textContent?.trim() || '',
        };
      })
      .catch(() => ({}));
    await testInfo.attach('phase08b-diagnostics.json', {
      body: JSON.stringify(
        {
          error: err?.message || String(err),
          ...diag,
          pageErrors,
          consoleErrors,
          failedRequests,
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    throw err;
  }
}

test('Phase 08B: Rapid PDF navigation and clean document switching', async ({
  page,
}, testInfo) => {
  await runWithDiagnostics(page, testInfo, async ({ pageErrors }) => {
    await page.goto('/');
    const pdfBytes = await createMultiPagePdfBuffer(5);
    await page.locator('#file-input').setInputFiles({
      name: 'rapid-nav.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'true',
      { timeout: 30_000 },
    );

    await page.locator('#pdf-next').click();
    await page.locator('#pdf-next').click();
    await page.locator('#pdf-next').click();
    await expect(page.locator('#pdf-page-input')).toHaveValue('4');
    await expect(page.locator('#pdf-page-total')).toHaveText('5');
    await expect(page.locator('#pdf-canvas')).toBeVisible();

    // Switch cleanly to a new rich document
    await page.locator('#doc-new').click();
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-document-ready',
      'true',
    );
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'false',
    );
    await expect(page.locator('#pdf-canvas')).toHaveCount(0);
    await expect(page.locator('#pdf-thumbnails canvas')).toHaveCount(0);

    // Reopening a PDF works cleanly after cleanup
    await page.locator('#file-input').setInputFiles({
      name: 'reopened-nav.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-pdf-ready',
      'true',
      { timeout: 30_000 },
    );
    await expect(page.locator('#pdf-page-input')).toHaveValue('1');
    await expect(page.locator('#pdf-page-total')).toHaveText('5');
    await expect(page.locator('#pdf-canvas')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08B: Large image editing, export preparation, and mobile responsiveness', async ({
  page,
}, testInfo) => {
  await runWithDiagnostics(page, testInfo, async ({ pageErrors }) => {
    await page.goto('/');
    const pngBytes = await createLargePngBuffer(page, 1600, 1200);
    await page.locator('#file-input').setInputFiles({
      name: 'large-sample.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    });
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-image-ready',
      'true',
      { timeout: 30_000 },
    );

    await page.locator('#img-rotate-right').click();
    await page.locator('[data-img-tab="export"]').click();
    await page.locator('#img-export-btn').click();
    await expect(page.locator('#img-export-ready-panel')).toHaveAttribute(
      'data-export-state',
      'READY',
      { timeout: 30_000 },
    );
    await expect(page.locator('#img-export-download')).toHaveAttribute(
      'download',
      /large-sample-edited\./,
    );
    await page.locator('#img-export-cancel').click();

    await page.setViewportSize({ width: 375, height: 812 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });
});
