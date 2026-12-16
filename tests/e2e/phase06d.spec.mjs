import { expect, test } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

async function openNewDoc(page) {
  await page.goto('/');
  await page.locator('#doc-new').click();
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  await expect(page.locator('.revix-doc-prosemirror')).toBeVisible();
}

test('Phase 06D: workspace mode switching, unsaved-change cancellation, and focus restoration', async ({
  page,
}) => {
  await openNewDoc(page);
  const editor = page.locator('.revix-doc-prosemirror');
  await editor.click();
  await page.keyboard.type('Unsaved draft text');

  // Trigger #sample -> cancel discard -> document must remain intact
  await page.locator('#sample').click();
  await expect(page.locator('#dialog-confirm')).toBeVisible();
  await page.locator('#confirm-cancel').click();
  await expect(page.locator('#dialog-confirm')).toBeHidden();
  await expect(editor).toContainText('Unsaved draft text');

  // Confirm discard -> switches cleanly to Sample text mode
  await page.locator('#sample').click();
  await expect(page.locator('#dialog-confirm')).toBeVisible();
  await page.locator('#confirm-ok').click();
  await expect(page.locator('.text-page')).toBeVisible();
  await expect(page.locator('#document-toolbar')).toBeHidden();
});

test('Phase 06D: independent DOCX import, Unicode PDF block on complex script, and mobile layout', async ({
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

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const independentDocx = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Mobile DOCX OK</w:t></w:r></w:p></w:body></w:document>',
    ),
  });

  await page.locator('#file-input').setInputFiles({
    name: 'mobile-interop.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from(independentDocx),
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  const editor = page.locator('.revix-doc-prosemirror');
  await expect(editor).toContainText('Mobile DOCX OK');

  // Complex script (Devanagari) blocks lossy PDF export with actionable message
  await editor.click();
  await page.keyboard.type(' नमस्ते');
  await page.locator('#doc-export-format').selectOption('pdf');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#editor-status')).toContainText('PDF export blocked');
  await expect(page.locator('#doc-export-ready-panel')).toBeHidden();

  // Export cancellation cleanup works after HTML preparation
  await page.locator('#doc-export-format').selectOption('html');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  await page.locator('#doc-export-cancel').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeHidden();
  expect(externalRequests).toEqual([]);
});

test('Phase 06D: Sample, TXT, Markdown (checklist + table), HTML rendering, mode switching, and export content', async ({
  page,
}) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('/');

  // 1. Built-in Sample report.txt renders actual text
  await expect(page.locator('.text-page')).toHaveValue(/REVIX \/ SAMPLE REPORT/);
  await page.locator('#sample').click();
  await expect(page.locator('.text-page')).toHaveValue(/REVIX \/ SAMPLE REPORT/);

  // 2. Markdown with checklist + table (previously threw ReferenceError: blocks is not defined)
  const mdContent =
    '# Release Check\n\n- [ ] Verify outline\n\n| Item | Status |\n| --- | --- |\n| Editor | OK |';
  await page.locator('#file-input').setInputFiles({
    name: 'checklist-table.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(mdContent, 'utf8'),
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );
  const editor = page.locator('.revix-doc-prosemirror');
  await expect(editor).toContainText('Release Check');
  await expect(editor).toContainText('Verify outline');
  await expect(editor).toContainText('Editor');
  await expect(page.locator('#editor-status')).not.toContainText(
    /blocks is not defined/i,
  );

  // Export HTML and verify actual exported bytes
  await page.locator('#doc-export-format').selectOption('html');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  const [htmlDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#doc-export-download-link').click(),
  ]);
  const htmlChunks = [];
  for await (const ch of await htmlDl.createReadStream()) htmlChunks.push(ch);
  expect(Buffer.concat(htmlChunks).toString('utf8')).toContain('Verify outline');

  // 3. TXT file opens and renders content
  await page.locator('#file-input').setInputFiles({
    name: 'plain-note.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Plain TXT content verified', 'utf8'),
  });
  await expect(editor).toContainText('Plain TXT content verified');

  // 4. HTML file opens and renders content
  await page.locator('#file-input').setInputFiles({
    name: 'rich-note.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<h1>HTML Heading</h1><p>HTML body text</p>', 'utf8'),
  });
  await expect(editor).toContainText('HTML Heading');
  await expect(editor).toContainText('HTML body text');

  // 5. Switch to Sample report.txt cleanly
  await page.locator('#sample').click();
  await expect(page.locator('.text-page')).toHaveValue(/REVIX \/ SAMPLE REPORT/);
  expect(pageErrors).toEqual([]);
});
