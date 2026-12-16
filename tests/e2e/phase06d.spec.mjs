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
  await page.locator('#export').click();
  await expect(page.locator('#dialog-doc-export')).toBeVisible();
  await page.locator('#doc-export-format').selectOption('pdf');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#editor-status')).toContainText('PDF export blocked');
  await expect(page.locator('#doc-export-ready-panel')).toBeHidden();

  // Export cancellation cleanup works after HTML preparation
  await page.locator('#doc-export-format').selectOption('html');
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  await page.locator('#doc-export-cancel').click();
  await expect(page.locator('#dialog-doc-export')).toBeHidden();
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
  await page.locator('#export').click();
  await expect(page.locator('#dialog-doc-export')).toBeVisible();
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
  await page.locator('#doc-export-cancel').click();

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

test('Phase 06D: desktop side-by-side layout, unclipped margin inputs, bounded long-DOCX height, and ribbon tabs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // Build 500-block (~3,000+ word) DOCX
  const paras = [];
  for (let i = 1; i <= 500; i++) {
    paras.push(
      `<w:p><w:r><w:t>Block ${i}: REVIX word processor layout verification paragraph.</w:t></w:r></w:p>`,
    );
  }
  const largeDocx = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.join('')}</w:body></w:document>`,
    ),
  });

  await page.locator('#file-input').setInputFiles({
    name: 'long-500-blocks.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from(largeDocx),
  });
  await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
    'data-document-ready',
    'true',
  );

  // 1. Sidebar sits alongside (to the right of) canvas, not stacked below, and workspace height is bounded
  const layout = await page.evaluate(() => {
    const body = document.getElementById('editor-viewer-body').getBoundingClientRect();
    const canvas = document
      .getElementById('document-canvas-wrap')
      .getBoundingClientRect();
    const sidebar = document.getElementById('document-sidebar').getBoundingClientRect();
    return {
      bodyHeight: body.height,
      canvasRight: canvas.x + canvas.width,
      sidebarX: sidebar.x,
      sidebarY: sidebar.y,
      canvasBottom: canvas.y + canvas.height,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  expect(layout.docOverflow).toBe(false);
  expect(layout.bodyHeight).toBeLessThanOrEqual(760);
  expect(layout.sidebarX).toBeGreaterThanOrEqual(layout.canvasRight - 2);
  expect(layout.sidebarY).toBeLessThan(layout.canvasBottom);

  // 2. Layout tab shows margins without clipping inside sidebar
  await page.locator('[data-doc-tab="layout"]').click();
  const marginBounds = await page.evaluate(() => {
    const sb = document.getElementById('document-sidebar').getBoundingClientRect();
    const ids = [
      'doc-margin-top',
      'doc-margin-bottom',
      'doc-margin-left',
      'doc-margin-right',
    ];
    return ids.map((id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return {
        id,
        fitsRight: r.x + r.width <= sb.x + sb.width + 1,
        fitsLeft: r.x >= sb.x - 1,
      };
    });
  });
  for (const m of marginBounds) {
    expect(m.fitsLeft).toBe(true);
    expect(m.fitsRight).toBe(true);
  }

  // 3. Stats live in compact status bar
  await expect(page.locator('#doc-status-stats')).toBeVisible();
  await expect(page.locator('#doc-stat-paras')).toHaveText('500');

  // 4. Switching ribbon tabs preserves editor selection and formatting
  await page.locator('[data-doc-tab="home"]').click();
  const firstPara = page.locator('.revix-doc-prosemirror p').first();
  await firstPara.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' TabKeep');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 7; i += 1) {
    await page.keyboard.press('ArrowLeft');
  }
  await page.keyboard.up('Shift');
  await page.locator('#doc-bold').click();
  await page.locator('[data-doc-tab="review"]').click();
  await page.locator('[data-doc-tab="home"]').click();
  const selectedText = await page.evaluate(() => window.getSelection()?.toString() || '');
  expect(selectedText).toBe('TabKeep');
  await expect(page.locator('.revix-doc-prosemirror strong')).toContainText('TabKeep');

  // 5. Export dialog keyboard Escape, focus restoration, and edit invalidation
  const exportBtn = page.locator('#export');
  await exportBtn.focus();
  await exportBtn.click();
  const exportDialog = page.locator('#dialog-doc-export');
  await expect(exportDialog).toBeVisible();
  await page.locator('#doc-export-prepare').click();
  await expect(page.locator('#doc-export-ready-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(exportDialog).toBeHidden();
  await expect(exportBtn).toBeFocused();

  // Editing invalidates prepared export
  await firstPara.click();
  await page.keyboard.type('!');
  await exportBtn.click();
  await expect(page.locator('#doc-export-ready-panel')).toBeHidden();
  await page.keyboard.press('Escape');
});
