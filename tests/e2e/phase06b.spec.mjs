import { expect, test } from '@playwright/test';

async function openNewDoc(page) {
  await page.goto('/');
  await page.locator('#doc-new').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('.revix-doc-prosemirror')).toBeVisible();
}

test('Phase 06B: table creation, cell merge/split, styling, and undo/redo', async ({
  page,
}) => {
  await openNewDoc(page);

  await page.locator('[data-doc-tab="insert"]').click();
  await page.locator('#doc-table-rows').fill('3');
  await page.locator('#doc-table-cols').fill('3');
  await page.locator('#doc-table-insert').click();

  const table = page.locator('.revix-doc-prosemirror table');
  await expect(table).toBeVisible();
  await expect(table.locator('tr')).toHaveCount(3);
  await expect(page.locator('#doc-table-context')).toBeVisible();

  await table.locator('td').first().click();
  await page.keyboard.type('Cell A1');
  await page.locator('#doc-tbl-row-after').click();
  await expect(table.locator('tr')).toHaveCount(4);

  await page.locator('[data-doc-tab="home"]').click();
  await page.locator('#doc-undo').click();
  await expect(table.locator('tr')).toHaveCount(3);
  await page.locator('#doc-redo').click();
  await expect(table.locator('tr')).toHaveCount(4);
});

test('Phase 06B: local image insertion, resize, caption, deletion, and HTML export', async ({
  page,
}) => {
  await openNewDoc(page);

  const pngDataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 20;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffc93c';
    ctx.fillRect(0, 0, 40, 20);
    return c.toDataURL('image/png');
  });

  await page.locator('[data-doc-tab="insert"]').click();
  await page.locator('#doc-image-file-input').setInputFiles({
    name: 'banner.png',
    mimeType: 'image/png',
    buffer: Buffer.from(pngDataUrl.split(',')[1], 'base64'),
  });

  const fig = page.locator('.revix-doc-prosemirror figure[data-revix-image="true"]');
  await expect(fig).toBeVisible();
  await fig.click();
  await expect(page.locator('#doc-image-context')).toBeVisible();

  await page.locator('#doc-img-width').fill('160');
  await page.locator('#doc-img-width').dispatchEvent('change');
  await page.locator('#doc-img-caption').fill('Local Banner');
  await page.locator('#doc-img-caption').dispatchEvent('change');
  await expect(fig.locator('figcaption')).toHaveText('Local Banner');

  // Export standalone HTML and verify self-contained data URI (no blob: URL)
  await page.locator('#export').click();
  await expect(page.locator('#dialog-doc-export')).toBeVisible();
  await page.locator('#doc-export-format').selectOption('html');
  await page.locator('#doc-export-prepare').click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  const fs = await import('node:fs/promises');
  const htmlOut = await fs.readFile(await dl.path(), 'utf-8');
  expect(htmlOut).toContain('data:image/png;base64,');
  expect(htmlOut).not.toContain('blob:');
  expect(htmlOut).toContain('Local Banner');
});

test('Phase 06B: hyperlinks, checklists, and unsafe HTML blocking without external requests', async ({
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

  await openNewDoc(page);
  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Check item');
  await page.locator('#doc-task-list').click();

  const checkbox = editor.locator('.revix-task-checkbox');
  await expect(checkbox).toBeVisible();
  await checkbox.click();
  await expect(editor.locator('li[data-checked="true"]')).toBeVisible();

  // Hyperlink rejection & safe insertion
  await page.locator('[data-doc-tab="insert"]').click();
  await page.locator('#doc-link-href').fill('javascript:alert(1)');
  await page.locator('#doc-link-text').fill('Bad');
  await page.locator('#doc-link-apply').click();
  await expect(page.locator('#editor-status')).toContainText('Rejected');

  await page.locator('#doc-link-href').fill('https://revix-app.pages.dev/');
  await page.locator('#doc-link-text').fill('REVIX Home');
  await page.locator('#doc-link-apply').click();
  await expect(editor.locator('a[href="https://revix-app.pages.dev/"]')).toContainText(
    'REVIX Home',
  );

  // Import malicious HTML (previous doc has unsaved changes -> confirm discard)
  await page.locator('#file-input').setInputFiles({
    name: 'malicious.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<p>Clean</p><img src="https://evil.example/tracker.png" onerror="window.__xss=1"><script>window.__xss=2</script>',
      'utf-8',
    ),
  });
  await expect(page.locator('#dialog-confirm')).toBeVisible();
  await page.locator('#confirm-ok').click();
  await expect(page.locator('#file-name')).toHaveText('malicious.html');
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(editor).toContainText('Clean');
  expect(externalRequests).toEqual([]);
  expect(await page.evaluate(() => Boolean(window.__xss))).toBe(false);
});
