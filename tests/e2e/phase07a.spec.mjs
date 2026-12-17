import { expect, test } from '@playwright/test';

async function createTextImageBuffer(page, text = 'REVIX OCR 2026') {
  const dataUrl = await page.evaluate((label) => {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 140;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 42px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 28, 70);
    return c.toDataURL('image/png');
  }, text);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('Phase 07A: OCR workspace readiness, genuine local English recognition, text editing, and exports', async ({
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
  const imgBytes = await createTextImageBuffer(page, 'REVIX OCR TEST');

  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );
  await expect(page.locator('#ocr-workspace')).toBeVisible();

  await page.locator('#ocr-image-input').setInputFiles({
    name: 'ocr-sample.png',
    mimeType: 'image/png',
    buffer: imgBytes,
  });
  await expect(page.locator('#ocr-run-btn')).toBeEnabled();

  await page.locator('#ocr-run-btn').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-processing',
    'false',
    {
      timeout: 30_000,
    },
  );
  await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
    'data-ocr-error',
    /.+/,
  );

  const textArea = page.locator('#ocr-text-editor');
  await expect(textArea).not.toHaveValue('');
  const recognized = await textArea.inputValue();
  expect(recognized.toUpperCase()).toContain('REVIX');

  // Text correction & undo/redo
  await textArea.fill(`${recognized}\nVerified line`);
  await page.locator('#ocr-text-undo').click();
  await expect(textArea).toHaveValue(recognized);

  // Export TXT & JSON
  await page.locator('#ocr-export-format').selectOption('txt');
  await page.locator('#ocr-export-prepare').click();
  await expect(page.locator('#ocr-export-ready-panel')).toBeVisible();
  const [txtDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#ocr-export-download-link').click(),
  ]);
  expect(txtDl.suggestedFilename()).toBe('ocr-sample-ocr.txt');

  await page.locator('#ocr-export-format').selectOption('json');
  await page.locator('#ocr-export-prepare').click();
  const [jsonDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#ocr-export-download-link').click(),
  ]);
  expect(jsonDl.suggestedFilename()).toBe('ocr-sample-ocr.json');

  // Transfer to Document Editor
  await page.locator('#ocr-send-to-doc').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('.revix-doc-prosemirror')).toContainText('REVIX');
  expect(externalRequests).toEqual([]);
});

test('Phase 07A: preprocessing controls, language search, batch queue, and mobile layout', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#ocr-open-tool').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-ocr-ready',
    'true',
  );

  await page.locator('#ocr-lang-search').fill('Kannada');
  await expect(page.locator('#ocr-lang-list')).toContainText('Kannada (kan)');
  await expect(page.locator('#ocr-lang-list')).not.toContainText('English (eng)');

  await page.locator('#ocr-pre-gray').check();
  await page.locator('#ocr-pre-invert').check();
  await page.locator('#ocr-pre-reset').click();
  await expect(page.locator('#ocr-pre-gray')).not.toBeChecked();

  const img1 = await createTextImageBuffer(page, 'BATCH ONE');
  await page
    .locator('#ocr-batch-input')
    .setInputFiles([{ name: 'batch-1.png', mimeType: 'image/png', buffer: img1 }]);
  await expect(page.locator('#ocr-batch-list li')).toHaveCount(1);
});
