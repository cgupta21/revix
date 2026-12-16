import { expect, test } from '@playwright/test';

async function openSampleOrNewDoc(page) {
  await page.goto('/');
  await page.locator('#doc-new').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('#document-toolbar')).toBeVisible();
  await expect(page.locator('.revix-doc-prosemirror')).toBeVisible();
}

test('Phase 06A: new document creation, formatting, lists, and shortcuts', async ({
  page,
}) => {
  await openSampleOrNewDoc(page);

  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Phase Six Alpha');

  await page.locator('#doc-select-all').click();
  await page.locator('#doc-bold').click();
  await expect(page.locator('#doc-bold')).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('strong')).toContainText('Phase Six Alpha');

  await page.locator('#doc-block-type').selectOption('h2');
  await expect(editor.locator('h2')).toContainText('Phase Six Alpha');

  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('List item one');
  await page.locator('#doc-bullet-list').click();
  await expect(editor.locator('ul li')).toContainText('List item one');

  await expect(page.locator('#doc-stat-words')).not.toHaveText('0');
});

test('Phase 06A: TXT, Markdown, and sanitized HTML import', async ({ page }) => {
  await page.goto('/');

  await page.locator('#file-input').setInputFiles({
    name: 'notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Heading One\n\nParagraph with **bold** text.\n', 'utf-8'),
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('.revix-doc-prosemirror h1')).toContainText('Heading One');
  await expect(page.locator('#doc-outline-list')).toContainText('Heading One');

  // Confirm discard when switching after no changes? No changes yet, so switches directly.
  await page.locator('#file-input').setInputFiles({
    name: 'unsafe.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<p onclick="window.__xss=1">Safe text<script>window.__xss=2</script></p>',
      'utf-8',
    ),
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('.revix-doc-prosemirror')).toContainText('Safe text');
  const xssTriggered = await page.evaluate(() => Boolean(window.__xss));
  expect(xssTriggered).toBe(false);
});

test('Phase 06A: find and replace, undo/redo, and TXT/HTML export', async ({ page }) => {
  await openSampleOrNewDoc(page);

  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Alpha beta alpha');

  await page.locator('[data-doc-tab="review"]').click();
  await page.locator('#doc-find-input').fill('alpha');
  await expect(page.locator('#doc-find-count')).toContainText('of 2');
  await page.locator('#doc-replace-input').fill('omega');
  await page.locator('#doc-replace-all').click();
  await expect(editor).toContainText('omega beta omega');

  await page.locator('[data-doc-tab="home"]').click();
  await page.locator('#doc-undo').click();
  await expect(editor).toContainText('Alpha beta alpha');
  await page.locator('#doc-redo').click();
  await expect(editor).toContainText('omega beta omega');

  // Export HTML
  await page.locator('#export').click();
  await expect(page.locator('#dialog-doc-export')).toBeVisible();
  await page.locator('#doc-export-format').selectOption('html');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  const [htmlDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  expect(htmlDl.suggestedFilename()).toBe('Untitled.html');
  const htmlPath = await htmlDl.path();
  const fs = await import('node:fs/promises');
  const htmlContent = await fs.readFile(htmlPath, 'utf-8');
  expect(htmlContent).toContain('omega beta omega');

  // Export TXT
  await page.locator('#doc-export-format').selectOption('txt');
  await expect(page.locator('#doc-export-note')).toContainText('strips rich formatting');
  await page.locator('#doc-export-prepare').click();
  const [txtDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  expect(txtDl.suggestedFilename()).toBe('Untitled.txt');
  const txtContent = await fs.readFile(await txtDl.path(), 'utf-8');
  expect(txtContent).toContain('omega beta omega');
});

test('Phase 06A: mode isolation preserves structured CSV and sample text', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.text-page')).toBeVisible();
  await expect(page.locator('#document-toolbar')).toBeHidden();

  await page.locator('#file-input').setInputFiles({
    name: 'data.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('a,b\n1,2\n', 'utf-8'),
  });
  await expect(page.locator('.text-page')).toBeVisible();
  await expect(page.locator('#document-toolbar')).toBeHidden();
});
