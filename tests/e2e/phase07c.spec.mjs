import { expect, test } from '@playwright/test';

async function createSamplePngBuffer(page, label = 'OFFLINE REVIX OCR') {
  const dataUrl = await page.evaluate((txt) => {
    const c = document.createElement('canvas');
    c.width = 500;
    c.height = 140;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 38px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, 24, 70);
    return c.toDataURL('image/png');
  }, label);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('Phase 07C: Local English OCR with external origins blocked, resource-limit errors, and workspace transitions', async ({
  page,
}) => {
  const blockedExternal = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (
      url.startsWith('http://127.0.0.1') ||
      url.startsWith('http://localhost') ||
      url.startsWith('data:') ||
      url.startsWith('blob:')
    ) {
      return route.continue();
    }
    blockedExternal.push(url);
    return route.abort();
  });

  await page.goto('/');
  const pngBytes = await createSamplePngBuffer(page, 'LOCAL REVIX OCR');

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );

  // Reject corrupted PDF cleanly without crashing OCR workspace
  await page.locator('#ocr-pdf-input').setInputFiles({
    name: 'corrupted.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('NOT-A-VALID-PDF'),
  });
  await expect(page.locator('#editor-status')).toContainText(/Invalid PDF/i);

  // Load valid PNG and run local English OCR with all external origins blocked
  await page.locator('#ocr-image-input').setInputFiles({
    name: 'local-sample.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });

  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 30_000 },
  );
  await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
    'data-ocr-error',
    /.+/,
  );
  const recognized = await page.locator('#ocr-text-editor').inputValue();
  expect(recognized.toUpperCase()).toContain('REVIX');
  expect(blockedExternal).toEqual([]);

  // Verify TXT export download & transfer to Document Editor
  await page.locator('#ocr-export-format').selectOption('txt');
  await page.locator('#ocr-export-prepare').click();
  await expect(page.locator('#ocr-export-ready-panel')).toBeVisible();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#ocr-export-download-link').click(),
  ]);
  expect(dl.suggestedFilename()).toBe('local-sample-ocr.txt');

  await page.locator('#ocr-send-to-doc').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('#ocr-workspace')).toBeHidden();
});

test('Phase 07C: Warm-offline recognition using initialized OCR worker and cached English model', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const warmupPng = await createSamplePngBuffer(page, 'WARMUP READY');
  const offlinePng = await createSamplePngBuffer(page, 'OFFLINE GENUINE');

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );

  // 1. Initialize worker and validate/cache bundled English model while online
  await page.locator('#ocr-image-input').setInputFiles({
    name: 'warmup.png',
    mimeType: 'image/png',
    buffer: warmupPng,
  });
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 30_000 },
  );
  await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
    'data-ocr-error',
    /.+/,
  );
  const warmupText = await page.locator('#ocr-text-editor').inputValue();
  expect(warmupText.toUpperCase()).toContain('WARMUP');

  // 2. Disconnect network completely and recognize a brand-new image
  await context.setOffline(true);
  try {
    await page.locator('#ocr-image-input').setInputFiles({
      name: 'offline-sample.png',
      mimeType: 'image/png',
      buffer: offlinePng,
    });
    await page.locator('#ocr-run-btn').click();
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-ocr-processing',
      'false',
      { timeout: 30_000 },
    );
    await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
      'data-ocr-error',
      /.+/,
    );
    const offlineText = await page.locator('#ocr-text-editor').inputValue();
    expect(offlineText.toUpperCase()).toContain('OFFLINE');
  } finally {
    await context.setOffline(false);
  }
});

test('Phase 07C: Mobile viewport and theme compatibility for OCR workspace', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  const mobilePng = await createSamplePngBuffer(page, 'MOBILE OCR');

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );
  await expect(page.locator('#ocr-toolbar')).toBeVisible();
  await expect(page.locator('#ocr-workspace')).toBeVisible();

  await page.locator('#ocr-image-input').setInputFiles({
    name: 'mobile-sample.png',
    mimeType: 'image/png',
    buffer: mobilePng,
  });
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    { timeout: 30_000 },
  );
  await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
    'data-ocr-error',
    /.+/,
  );
  const beforeThemeText = await page.locator('#ocr-text-editor').inputValue();
  expect(beforeThemeText.toUpperCase()).toContain('MOBILE');

  // Verify actual theme change via #theme and preservation of OCR workspace state
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#ocr-run-btn')).toBeVisible();
  await expect(page.locator('#ocr-text-editor')).toBeVisible();
  await expect(page.locator('#ocr-text-editor')).toHaveValue(beforeThemeText);

  // Confirm no horizontal overflow at 375x812
  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(noOverflow).toBe(true);
});

test('Phase 07C: Reopening OCR after transferring to document editor creates a fresh active session', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#ocr-workspace')).toBeVisible();

  const img1 = await createSamplePngBuffer(page, 'FIRST OCR PASS');
  await page.locator('#ocr-image-input').setInputFiles({
    name: 'first.png',
    mimeType: 'image/png',
    buffer: img1,
  });
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#ocr-text-editor')).toHaveValue(/FIRST/i, {
    timeout: 30_000,
  });

  await page.locator('#ocr-send-to-doc').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );

  // Reopen OCR workspace after closing it via document transfer
  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#ocr-workspace')).toBeVisible();

  const img2 = await createSamplePngBuffer(page, 'SECOND OCR PASS');
  await page.locator('#ocr-image-input').setInputFiles({
    name: 'second.png',
    mimeType: 'image/png',
    buffer: img2,
  });
  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#ocr-text-editor')).toHaveValue(/SECOND/i, {
    timeout: 30_000,
  });
});
