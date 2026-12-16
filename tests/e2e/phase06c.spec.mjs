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

test('Phase 06C: page layout, pagination preview, headers/footers, and page breaks', async ({
  page,
}) => {
  await openNewDoc(page);

  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('First Page Heading');
  await page.locator('[data-doc-tab="insert"]').click();
  await page.locator('#doc-page-break').click();
  await page.keyboard.type('Second Page Content');

  await page.locator('[data-doc-tab="layout"]').click();
  await page.locator('#doc-page-preset').selectOption('Letter');
  await page.locator('#doc-page-orient').selectOption('landscape');
  await page.locator('#doc-page-apply').click();

  await page.locator('#doc-header-text').fill('REVIX Header');
  await page.locator('#doc-footer-text').fill('REVIX Footer');
  await page.locator('#doc-hf-apply').click();

  await page.locator('[data-doc-tab="view"]').click();
  await page.locator('#doc-preview-toggle').click();
  await expect(page.locator('#doc-paginated-preview')).toBeVisible();
  await expect(page.locator('#doc-page-indicator')).toHaveText('Page 1 of 2');

  await page.locator('#doc-page-next').click();
  await expect(page.locator('#doc-page-indicator')).toHaveText('Page 2 of 2');
  await expect(page.locator('#doc-paginated-preview')).toContainText('REVIX Header');
  await expect(page.locator('#doc-paginated-preview')).toContainText('Page 2 of 2');
});

test('Phase 06C: DOCX export, PDF export, Markdown export, and DOCX re-import', async ({
  page,
}) => {
  await openNewDoc(page);

  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Phase 06C Interop Test');

  // DOCX export
  await page.locator('#export').click();
  await expect(page.locator('#dialog-doc-export')).toBeVisible();
  await page.locator('#doc-export-format').selectOption('docx');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  const [docxDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  expect(docxDl.suggestedFilename()).toBe('Untitled.docx');
  const fs = await import('node:fs/promises');
  const docxBytes = await fs.readFile(await docxDl.path());
  expect(docxBytes[0]).toBe(0x50); // 'P'
  expect(docxBytes[1]).toBe(0x4b); // 'K'

  // PDF export
  await page.locator('#doc-export-format').selectOption('pdf');
  await page.locator('#doc-export-prepare').click();
  const [pdfDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  expect(pdfDl.suggestedFilename()).toBe('Untitled.pdf');
  const pdfBytes = await fs.readFile(await pdfDl.path());
  expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

  // Markdown export
  await page.locator('#doc-export-format').selectOption('md');
  await page.locator('#doc-export-prepare').click();
  const [mdDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  expect(mdDl.suggestedFilename()).toBe('Untitled.md');
  const mdText = await fs.readFile(await mdDl.path(), 'utf-8');
  expect(mdText).toContain('Phase 06C Interop Test');

  // Re-import exported DOCX (no unsaved changes after download!)
  await page.locator('#doc-export-cancel').click();
  await page.locator('#file-input').setInputFiles({
    name: 'roundtrip.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: docxBytes,
  });
  await expect(page.locator('#file-name')).toHaveText('roundtrip.docx');
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(editor).toContainText('Phase 06C Interop Test');
});

test('Phase 06C: rejects legacy .doc/.docm and preserves active document on failed import', async ({
  page,
}) => {
  await openNewDoc(page);
  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Keep intact');

  await page.locator('#file-input').setInputFiles({
    name: 'macro.docm',
    mimeType: 'application/vnd.ms-word.document.macroEnabled.12',
    buffer: Buffer.from('not-a-valid-docx', 'utf-8'),
  });
  await expect(page.locator('#dialog-confirm')).toBeVisible();
  await page.locator('#confirm-ok').click();

  await expect(page.locator('#editor-status')).toContainText('not supported');
  await expect(editor).toContainText('Keep intact');
});
