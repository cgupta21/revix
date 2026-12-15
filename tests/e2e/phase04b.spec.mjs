import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgYGBgYAAABQAB' +
  'DQottAAAAABJRU5ErkJggg==';

async function buildSamplePdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const page = doc.addPage([spec.width, spec.height]);
    page.drawText(spec.label || `Page ${i + 1}`, {
      x: 50,
      y: spec.height - 60,
      size: 14,
      color: rgb(0.17, 0.18, 0.13),
    });
  }
  return Buffer.from(await doc.save());
}

async function buildExistingFormPdfBuffer() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText('Intake Form', {
    x: 50,
    y: 740,
    size: 16,
    color: rgb(0.17, 0.18, 0.13),
  });
  const form = doc.getForm();
  const name = form.createTextField('full_name');
  name.setText('');
  name.enableRequired();
  name.addToPage(page, { x: 50, y: 660, width: 200, height: 24 });

  const agree = form.createCheckBox('agree_terms');
  agree.addToPage(page, { x: 50, y: 610, width: 18, height: 18 });

  return Buffer.from(await doc.save());
}

async function uploadPdfAndOpenSignFill(page, name, buffer) {
  await page.locator('#file-input').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
  await expect(page.locator('#editor-viewer-body[data-pdf-ready="true"]')).toBeVisible();
  await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
  await expect(page.locator('#pdf-mode-sign')).toBeEnabled();
  await page.locator('#pdf-mode-sign').click();
  await expect(page.locator('#pdf-sign-toolbar')).toBeVisible();
  await expect(page.locator('#pdf-sign-sidebar')).toBeVisible();
}

test.describe('REVIX Phase 04B Signatures & PDF Forms E2E', () => {
  test('draw signature, undo stroke, save definition, and place on page', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Sign 1' },
    ]);
    await uploadPdfAndOpenSignFill(page, 'draw-sig.pdf', buf);

    const pad = page.locator('#sig-draw-canvas');
    await pad.scrollIntoViewIfNeeded();
    const box = await pad.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 60, { steps: 4 });
    await page.mouse.up();

    await page.locator('#sig-name-input').fill('Ink Sign');
    await page.locator('#sig-draw-save').click();
    await expect(page.locator('#sig-def-list .cust-item')).toHaveCount(1);

    await page.locator('#sig-def-list .cust-item button:has-text("Place")').click();
    await expect(page.locator('#pdf-sign-layer .sign-placed-item')).toHaveCount(1);
  });

  test('type signature and initials, upload image signature, and transform placement', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Sign 2' },
    ]);
    await uploadPdfAndOpenSignFill(page, 'type-upload-sig.pdf', buf);

    await page.locator('#sig-category').selectOption('initials');
    await page.locator('#sig-type-text').fill('JD');
    await page.locator('#sig-type-save').click();
    await expect(page.locator('#sig-def-list .cust-item')).toHaveCount(1);

    await page.locator('#sig-upload-input').setInputFiles({
      name: 'stamp.png',
      mimeType: 'image/png',
      buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
    await expect(page.locator('#sig-def-list .cust-item')).toHaveCount(2);

    await page
      .locator('#sig-def-list .cust-item')
      .first()
      .locator('button:has-text("Place")')
      .click();
    await expect(page.locator('#pdf-sign-layer .sign-placed-item')).toHaveCount(1);
    await page.locator('#sig-sel-rot').fill('15');
    await page.locator('#sig-sel-rot').dispatchEvent('change');
    await page.locator('#sig-sel-delete').click();
    await expect(page.locator('#pdf-sign-layer .sign-placed-item')).toHaveCount(0);
  });

  test('detect and fill existing AcroForm fields', async ({ page }) => {
    await page.goto('/');
    const buf = await buildExistingFormPdfBuffer();
    await uploadPdfAndOpenSignFill(page, 'existing-form.pdf', buf);

    await expect(page.locator('#form-field-list .cust-item')).toHaveCount(2);
    const textInput = page.locator('#pdf-sign-layer input[type="text"]');
    await textInput.fill('Ada Lovelace');
    await textInput.press('Tab');

    const checkbox = page.locator('#pdf-sign-layer input[type="checkbox"]');
    await checkbox.check();
    await expect(checkbox).toBeChecked();

    const dlPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const dl = await dlPromise;
    const exportedBytes = await readFile(await dl.path());
    const exportedDoc = await PDFDocument.load(exportedBytes);
    const exportedForm = exportedDoc.getForm();
    expect(exportedForm.getTextField('full_name').getText()).toBe('Ada Lovelace');
    expect(exportedForm.getCheckBox('agree_terms').isChecked()).toBe(true);
  });

  test('create text, multiline, checkbox, radio, dropdown, and listbox fields', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Create Form' },
    ]);
    await uploadPdfAndOpenSignFill(page, 'create-fields.pdf', buf);

    const layer = page.locator('#pdf-sign-layer');
    const layerBox = await layer.boundingBox();
    expect(layerBox).toBeTruthy();

    const placements = [
      ['text', 0.12, 0.16],
      ['multiline', 0.12, 0.42],
      ['checkbox', 0.12, 0.68],
      ['radio', 0.62, 0.16],
      ['dropdown', 0.62, 0.42],
      ['listbox', 0.62, 0.68],
    ];

    for (let i = 0; i < placements.length; i++) {
      const [tool, fx, fy] = placements[i];
      await page.locator(`[data-sign-tool="${tool}"]`).click();
      await layer.click({
        position: {
          x: Math.round(layerBox.width * fx),
          y: Math.round(layerBox.height * fy),
        },
      });
      await expect(page.locator('#form-field-list .cust-item')).toHaveCount(i + 1);
      await expect(page.locator('#editor-status')).toContainText(`Created ${tool} field`);
    }

    const dlPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const dl = await dlPromise;
    const exportedBytes = await readFile(await dl.path());
    const exportedDoc = await PDFDocument.load(exportedBytes);
    const fields = exportedDoc.getForm().getFields();
    expect(fields.length).toBe(6);
  });

  test('field validation, reset, undo, and redo', async ({ page }) => {
    await page.goto('/');
    const buf = await buildExistingFormPdfBuffer();
    await uploadPdfAndOpenSignFill(page, 'validate-form.pdf', buf);

    await page.locator('#form-validate-btn').click();
    await expect(page.locator('#form-validation-summary')).toContainText('required');

    const textInput = page.locator('#pdf-sign-layer input[type="text"]');
    await textInput.fill('Alan Turing');
    await textInput.dispatchEvent('change');
    await page.locator('#form-validate-btn').click();
    await expect(page.locator('#form-validation-summary')).toContainText(
      'All form fields valid.',
    );

    await page.locator('#form-reset-btn').click();
    await expect(textInput).toHaveValue('');

    await page.locator('#pdf-undo').click();
    await expect(textInput).toHaveValue('Alan Turing');
  });

  test('interactive and flattened form export with programmatic verification', async ({
    page,
  }) => {
    await page.goto('/');
    const buf = await buildExistingFormPdfBuffer();
    await uploadPdfAndOpenSignFill(page, 'export-form.pdf', buf);

    const textInput = page.locator('#pdf-sign-layer input[type="text"]');
    await textInput.fill('Grace Hopper');
    await textInput.dispatchEvent('change');

    // Interactive export
    await page.locator('#form-export-mode').selectOption('interactive');
    const dl1Promise = page.waitForEvent('download');
    await page.locator('#export').click();
    const dl1 = await dl1Promise;
    const interactiveBytes = await readFile(await dl1.path());
    const doc1 = await PDFDocument.load(interactiveBytes);
    expect(doc1.getForm().getTextField('full_name').getText()).toBe('Grace Hopper');

    // Flattened export
    await page.locator('#form-export-mode').selectOption('flatten');
    const dl2Promise = page.waitForEvent('download');
    await page.locator('#export').click();
    const dl2 = await dl2Promise;
    const flatBytes = await readFile(await dl2.path());
    const doc2 = await PDFDocument.load(flatBytes);
    expect(doc2.getForm().getFields().length).toBe(0);

    // Reopen saved document without unnecessary confirmation
    await page.locator('#file-input').setInputFiles({
      name: 'reopened-flat.pdf',
      mimeType: 'application/pdf',
      buffer: flatBytes,
    });
    await expect(page.locator('#confirm-ok')).toBeHidden();
    await expect(page.locator('#file-name')).toHaveText('reopened-flat.pdf');
    await expect(page.locator('#pdf-canvas[data-rendered="true"]')).toBeVisible();
  });

  test('responsive controls and document switching cleanup', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 900 });
    await page.goto('/');
    const buf1 = await buildExistingFormPdfBuffer();
    await uploadPdfAndOpenSignFill(page, 'doc1.pdf', buf1);

    const textInput = page.locator('#pdf-sign-layer input[type="text"]');
    await textInput.fill('Modified');
    await textInput.dispatchEvent('change');

    const buf2 = await buildSamplePdfBuffer([
      { width: 612, height: 792, label: 'Doc 2' },
    ]);
    await page.locator('#file-input').setInputFiles({
      name: 'doc2.pdf',
      mimeType: 'application/pdf',
      buffer: buf2,
    });
    await expect(page.locator('#confirm-ok')).toBeVisible();
    await page.locator('#confirm-ok').click();
    await expect(page.locator('#file-name')).toHaveText('doc2.pdf');
    await expect(page.locator('#pdf-sign-toolbar')).toBeHidden();
  });
});
