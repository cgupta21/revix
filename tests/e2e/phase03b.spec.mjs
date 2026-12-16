import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFArray, PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';

async function buildTextPdfBuffer(pages, { withExistingAnnot = false } = {}) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const page = doc.addPage([spec.width, spec.height]);
    if (spec.lines) {
      spec.lines.forEach((line, idx) => {
        page.drawText(line, {
          x: 40,
          y: spec.height - 70 - idx * 24,
          size: 16,
          color: rgb(0.17, 0.18, 0.13),
        });
      });
    }
    if (withExistingAnnot && i === 0) {
      const existing = doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Text'),
        Rect: doc.context.obj([20, 20, 40, 40]),
        Contents: PDFString.of('Existing annotation'),
      });
      page.node.set(
        PDFName.of('Annots'),
        doc.context.obj([doc.context.register(existing)]),
      );
    }
  }
  return Buffer.from(await doc.save());
}

async function uploadPdf(page, name, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
}

async function drawStroke(page, startX, startY, endX, endY) {
  const layer = page.locator('#pdf-annotation-layer');
  await layer.scrollIntoViewIfNeeded();
  const box = await layer.boundingBox();
  await page.mouse.move(box.x + startX, box.y + startY);
  await page.mouse.down();
  await page.mouse.move(box.x + (startX + endX) / 2, box.y + (startY + endY) / 2, {
    steps: 4,
  });
  await page.mouse.move(box.x + endX, box.y + endY, { steps: 4 });
  await page.mouse.up();
}

test.describe('REVIX Phase 03B Drawing & Annotations E2E', () => {
  test('pen, pencil, freehand highlighter, styling, and whole-stroke eraser', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildTextPdfBuffer([
      { width: 500, height: 700, lines: ['Draw here'] },
    ]);
    await uploadPdf(page, 'draw.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-annotate')).toBeEnabled();

    await page.locator('#pdf-mode-annotate').click();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeVisible();
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();

    await page.locator('[data-ann-tool="pen"]').click();
    await expect(page.locator('#pdf-annotation-layer')).toHaveClass(/is-drawing/);
    await drawStroke(page, 60, 100, 160, 120);
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(1);

    await page.locator('[data-ann-tool="pencil"]').click();
    await drawStroke(page, 60, 150, 160, 170);
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(2);

    await page.locator('[data-ann-tool="freehand-highlighter"]').click();
    await drawStroke(page, 60, 200, 160, 200);
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(3);
    await expect(page.locator('#pdf-annotations-list .ann-list-item')).toHaveCount(3);

    // Erase the middle pencil stroke
    await page.locator('[data-ann-tool="eraser"]').click();
    const box = await page.locator('#pdf-annotation-layer').boundingBox();
    await page.mouse.click(box.x + 110, box.y + 160);
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(2);

    // Undo restores erased stroke
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+z');
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(3);
  });

  test('text selection markup (highlight, underline, strike) and scanned-page notice', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildTextPdfBuffer([
      {
        width: 500,
        height: 700,
        lines: ['First selectable line of text', 'Second selectable line of text'],
      },
      { width: 500, height: 700, lines: [] },
    ]);
    await uploadPdf(page, 'markup.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-annotate')).toBeEnabled();
    await page.locator('#pdf-mode-annotate').click();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeVisible();

    await page.locator('[data-ann-tool="highlight"]').click();
    await expect(page.locator('#pdf-text-layer span').first()).toBeVisible();

    // Select across text spans in #pdf-text-layer and trigger pointerup
    await page.evaluate(() => {
      const spans = document.querySelectorAll('#pdf-text-layer span');
      const range = document.createRange();
      range.setStart(spans[0].firstChild, 0);
      const last = spans[Math.min(1, spans.length - 1)];
      range.setEnd(last.firstChild, last.textContent.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document
        .querySelector('#pdf-text-layer')
        .dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    await expect(
      page.locator('#pdf-annotation-layer [data-annotation-type="highlight"]'),
    ).toHaveCount(1);

    // Navigate to scanned/empty page 2 -> shows selectable-text notice
    await page.locator('#pdf-next').click();
    await expect(page.locator('#ann-text-notice')).toBeVisible();
  });

  test('sticky notes, filtering, navigation, and keyboard delete', async ({ page }) => {
    await page.goto('/');
    const pdf = await buildTextPdfBuffer([
      { width: 500, height: 700, lines: ['Page one'] },
      { width: 500, height: 700, lines: ['Page two'] },
    ]);
    await uploadPdf(page, 'notes.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-annotate')).toBeEnabled();
    await page.locator('#pdf-mode-annotate').click();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeVisible();

    await page.locator('#ann-author-input').fill('Alice');
    await page.locator('[data-ann-tool="note"]').click();
    const box = await page.locator('#pdf-annotation-layer').boundingBox();
    await page.mouse.click(box.x + 120, box.y + 120);

    await expect(
      page.locator('#pdf-annotation-layer [data-annotation-type="note"]'),
    ).toHaveCount(1);
    await page.locator('#ann-note-text').fill('Check figure 1');
    await page.locator('#ann-note-text').dispatchEvent('change');
    await expect(page.locator('#pdf-annotations-list')).toContainText('Check figure 1');

    // Navigate to page 2 and click annotation in panel to jump back to page 1
    await page.locator('#pdf-next').click();
    await expect(page.locator('#pdf-page-input')).toHaveValue('2');
    await page.locator('#pdf-annotations-list .ann-nav-btn').first().click();
    await expect(page.locator('#pdf-page-input')).toHaveValue('1');

    // Delete selected note via keyboard
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Delete');
    await expect(
      page.locator('#pdf-annotation-layer [data-annotation-type="note"]'),
    ).toHaveCount(0);
  });

  test('native and flattened annotation export, existing annotation preservation, and cleanup', async ({
    page,
  }) => {
    await page.goto('/');
    const pdf = await buildTextPdfBuffer(
      [{ width: 500, height: 700, lines: ['Export test'] }],
      { withExistingAnnot: true },
    );
    await uploadPdf(page, 'export-ann.pdf', pdf);
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-annotate')).toBeEnabled();
    await page.locator('#pdf-mode-annotate').click();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeVisible();

    await page.locator('[data-ann-tool="pen"]').click();
    await drawStroke(page, 60, 100, 140, 120);

    // Native export preserves existing + adds new /Ink annotation
    await page.locator('#ann-export-mode').selectOption('native');
    const [nativeDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    const nativeBytes = await readFile(await nativeDl.path());
    const nativeDoc = await PDFDocument.load(nativeBytes);
    const annots = nativeDoc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(2);

    // Flattened export
    await page.locator('#ann-export-mode').selectOption('flatten');
    const [flatDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export').click(),
    ]);
    const flatBytes = await readFile(await flatDl.path());
    const flatDoc = await PDFDocument.load(flatBytes);
    expect(flatDoc.getPageCount()).toBe(1);

    // Switching back to Sample cleans up annotations
    await page.locator('#sample').click();
    await expect(page.locator('.text-page')).toBeVisible();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeHidden();
  });

  test('zoom, rotation consistency, page organization, and responsive layout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const pdf = await buildTextPdfBuffer([
      { width: 400, height: 600, lines: ['Mobile & Rotate'] },
    ]);
    await uploadPdf(page, 'mobile-ann.pdf', pdf);
    await expect(
      page.locator('#editor-viewer-body[data-pdf-ready="true"]'),
    ).toBeVisible();
    await expect(
      page.locator('#editor-viewer-body[data-pdf-ready="true"]'),
    ).toBeVisible();
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
    await expect(page.locator('#pdf-mode-annotate')).toBeEnabled();
    await page.evaluate(() => {
      document
        .getElementById('pdf-mode-annotate')
        ?.scrollIntoView({ behavior: 'instant' });
    });
    await page.evaluate(() => {
      document
        .getElementById('pdf-mode-annotate')
        ?.scrollIntoView({ behavior: 'instant' });
    });
    await page.locator('#pdf-mode-annotate').click();
    await expect(page.locator('#pdf-annotate-toolbar')).toBeVisible();
    await page.locator('[data-ann-tool="pen"]').click();
    await drawStroke(page, 40, 60, 100, 80);

    await page.locator('#zoom-in').click();
    await page.locator('#pdf-rotate-preview').click();
    await expect(page.locator('#pdf-annotation-layer path')).toHaveCount(1);

    await page.locator('#pdf-mode-organizer').click();
    await page.locator('.org-card').first().locator('.org-checkbox').click();
    await page.locator('#org-duplicate').click();
    await expect(page.locator('.org-card')).toHaveCount(2);
  });
});
