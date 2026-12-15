import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { inspectPdfFormStructures } from '../src/pdf/forms/detect.js';
import { FormError, FormStore } from '../src/pdf/forms/store.js';
import { DocumentHistory } from '../src/pdf/history.js';
import { PDF_LIMITS } from '../src/pdf/limits.js';
import { PdfDocumentProcessor } from '../src/pdf/processor.js';

async function createPdfWithExistingForm({ withSignatureField = false } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText('Application Form', {
    x: 50,
    y: 740,
    size: 16,
    color: rgb(0.17, 0.18, 0.13),
  });

  const form = doc.getForm();
  const nameField = form.createTextField('applicant.name');
  nameField.setText('Ada');
  nameField.setMaxLength(40);
  nameField.enableRequired();
  nameField.addToPage(page, { x: 50, y: 660, width: 200, height: 24 });
  // Second widget sharing the same logical field
  nameField.addToPage(page, { x: 300, y: 660, width: 200, height: 24 });

  const agreeBox = form.createCheckBox('applicant.agree');
  agreeBox.addToPage(page, { x: 50, y: 610, width: 18, height: 18 });

  const roField = form.createTextField('applicant.id');
  roField.setText('ID-001');
  roField.enableReadOnly();
  roField.addToPage(page, { x: 50, y: 560, width: 120, height: 22 });

  const roleDropdown = form.createDropdown('applicant.role');
  roleDropdown.setOptions(['Engineer', 'Designer', 'Manager']);
  roleDropdown.select('Engineer');
  roleDropdown.addToPage(page, { x: 50, y: 510, width: 160, height: 24 });

  if (withSignatureField) {
    const sigDict = doc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Widget'),
      FT: PDFName.of('Sig'),
      T: PDFString.of('OfficialSig'),
      Rect: doc.context.obj([50, 420, 220, 460]),
      V: doc.context.obj({ Type: PDFName.of('Sig') }),
    });
    const sigRef = doc.context.register(sigDict);
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([...page.node.Annots().asArray(), sigRef]),
    );
    form.acroForm.dict.set(
      PDFName.of('Fields'),
      doc.context.obj([
        ...form.acroForm.dict.get(PDFName.of('Fields')).asArray(),
        sigRef,
      ]),
    );
  }

  return doc.save();
}

test('detects imported AcroForm fields, multi-widgets, flags, and signature fields', async () => {
  const bytes = await createPdfWithExistingForm({ withSignatureField: true });
  const doc = await PDFDocument.load(bytes);
  const report = inspectPdfFormStructures(doc, [
    { id: 'page-1', originalMediaBox: { x: 0, y: 0, width: 612, height: 792 } },
  ]);

  assert.equal(report.hasXFA, false);
  assert.equal(report.hasSignedSignatures, true);
  assert.equal(report.signatureFields.length, 1);
  assert.equal(report.signatureFields[0].name, 'OfficialSig');

  const nameField = report.fields.find((f) => f.name === 'applicant.name');
  assert.ok(nameField);
  assert.equal(nameField.widgets.length, 2);
  assert.equal(nameField.required, true);
  assert.equal(nameField.maxLength, 40);
  assert.equal(nameField.value, 'Ada');

  const ro = report.fields.find((f) => f.name === 'applicant.id');
  assert.equal(ro.readOnly, true);
});

test('form creation, validation, unique naming, read-only protection, and reset', () => {
  const store = new FormStore();
  const tf = store.createField({
    name: 'email',
    type: 'text',
    required: true,
    validationRule: 'email',
    widgets: [{ pageId: 'p1', x: 50, y: 600, width: 180, height: 24 }],
  });
  const rg = store.createField({
    name: 'choice',
    type: 'radio',
    options: ['Yes', 'No'],
    widgets: [
      { pageId: 'p1', x: 50, y: 550, width: 18, height: 18, optionValue: 'Yes' },
      { pageId: 'p1', x: 90, y: 550, width: 18, height: 18, optionValue: 'No' },
    ],
  });
  const ro = store.createField({
    name: 'locked',
    type: 'text',
    readOnly: true,
    value: 'Fixed',
    defaultValue: 'Fixed',
    widgets: [{ pageId: 'p1', x: 50, y: 500, width: 120, height: 22 }],
  });

  // Duplicate field name rejected
  assert.throws(
    () =>
      store.createField({
        name: 'email',
        type: 'text',
        widgets: [{ pageId: 'p1', x: 50, y: 450, width: 120, height: 22 }],
      }),
    FormError,
  );

  // Read-only mutation rejected
  assert.throws(() => store.setFieldValue(ro.id, 'Changed'), FormError);

  // Validation catches missing required email and invalid email format
  let val = store.validateAll();
  assert.equal(val.valid, false);
  store.setFieldValue(tf.id, 'not-an-email');
  val = store.validateAll();
  assert.equal(val.valid, false);

  store.setFieldValue(tf.id, 'ada@example.com');
  store.setFieldValue(rg.id, 'Yes');
  val = store.validateAll();
  assert.equal(val.valid, true);

  store.resetValues();
  assert.equal(store.getField(tf.id).value, '');
  assert.equal(store.getField(ro.id).value, 'Fixed');
});

test('interactive AcroForm export, appearance generation, flattening, and blocked signed flatten', async () => {
  const bytes = await createPdfWithExistingForm({ withSignatureField: false });
  const processor = new PdfDocumentProcessor();
  const loadInfo = await processor.load(bytes, PDF_LIMITS, 'form-doc.pdf');
  const [page1] = processor.getPages();

  const formStore = new FormStore();
  formStore.loadImported(loadInfo.formReport);

  const nameField = formStore.getFieldByName('applicant.name');
  formStore.setFieldValue(nameField.id, 'Grace Hopper');
  const agreeField = formStore.getFieldByName('applicant.agree');
  formStore.setFieldValue(agreeField.id, true);

  // Create new PaperForge native AcroForm fields
  formStore.createField({
    name: 'notes',
    type: 'multiline',
    value: 'Line 1\nLine 2',
    widgets: [{ pageId: page1.id, x: 50, y: 360, width: 220, height: 60 }],
  });
  formStore.createField({
    name: 'plan',
    type: 'radio',
    options: ['Basic', 'Pro'],
    value: 'Pro',
    widgets: [
      { pageId: page1.id, x: 50, y: 310, width: 18, height: 18, optionValue: 'Basic' },
      { pageId: page1.id, x: 90, y: 310, width: 18, height: 18, optionValue: 'Pro' },
    ],
  });
  formStore.createField({
    name: 'items',
    type: 'listbox',
    options: ['Alpha', 'Beta', 'Gamma'],
    value: 'Beta',
    widgets: [{ pageId: page1.id, x: 50, y: 210, width: 160, height: 64 }],
  });

  // 1. Interactive export preserves fields and values
  const interactiveBytes = await processor.exportBytes(null, null, 'native', null, null, {
    formStore,
    formExportMode: 'interactive',
  });
  const reopenedInteractive = await PDFDocument.load(interactiveBytes);
  const reopenedForm = reopenedInteractive.getForm();
  assert.equal(reopenedForm.getTextField('applicant.name').getText(), 'Grace Hopper');
  assert.equal(reopenedForm.getCheckBox('applicant.agree').isChecked(), true);
  assert.equal(reopenedForm.getTextField('notes').getText(), 'Line 1\nLine 2');
  assert.equal(reopenedForm.getRadioGroup('plan').getSelected(), 'Pro');
  assert.deepEqual(reopenedForm.getOptionList('items').getSelected(), ['Beta']);

  // 2. Flattened export removes interactive fields while preserving visual text/content
  const flattenedBytes = await processor.exportBytes(null, null, 'native', null, null, {
    formStore,
    formExportMode: 'flatten',
  });
  const reopenedFlat = await PDFDocument.load(flattenedBytes);
  assert.equal(reopenedFlat.getForm().getFields().length, 0);

  const standardFontDataUrl = fileURLToPath(
    new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url),
  ).replace(/\\/g, '/');
  const task = pdfjsLegacy.getDocument({
    data: flattenedBytes,
    standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const pdfDoc = await task.promise;
    const text = (await (await pdfDoc.getPage(1)).getTextContent()).items
      .map((i) => i.str)
      .join(' ');
    assert.match(text, /Application Form/);
    assert.match(text, /Grace Hopper/);
  } finally {
    await task.destroy();
  }

  // 3. Flattening a signed PDF is blocked explicitly
  const signedBytes = await createPdfWithExistingForm({ withSignatureField: true });
  const signedProc = new PdfDocumentProcessor();
  const signedLoad = await signedProc.load(signedBytes, PDF_LIMITS, 'signed.pdf');
  const signedStore = new FormStore();
  signedStore.loadImported(signedLoad.formReport);
  await assert.rejects(
    () =>
      signedProc.exportBytes(null, null, 'native', null, null, {
        formStore: signedStore,
        formExportMode: 'flatten',
      }),
    FormError,
  );

  // 4. Duplicating a page creates independent unique field names for created fields
  const dupIds = processor.duplicatePages([page1.id]);
  formStore.duplicatePageWidgets(page1.id, dupIds[0]);
  assert.ok(formStore.getFieldByName('notes_copy'));

  // 5. History tracks form mutations
  const history = new DocumentHistory();
  history.initialize(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      contentObjects: [],
      annotations: [],
      customizations: [],
      signatures: { definitions: [], placements: [] },
      forms: formStore.getSnapshot(),
    },
    'Init',
  );
  formStore.setFieldValue(nameField.id, 'Updated');
  history.record(
    {
      ...processor.getStateSnapshot(),
      selectedIds: [],
      currentPage: 1,
      contentObjects: [],
      annotations: [],
      customizations: [],
      signatures: { definitions: [], placements: [] },
      forms: formStore.getSnapshot(),
    },
    'Edit name',
  );
  assert.equal(history.isModifiedFromExportBaseline(), true);
  formStore.restoreSnapshot(history.undo().forms);
  assert.equal(formStore.getFieldByName('applicant.name').value, 'Grace Hopper');

  processor.destroy();
  signedProc.destroy();
  formStore.clear();
  signedStore.clear();
  history.clear();
});

test('non-zero origin widget detection and checkbox toggle export roundtrip', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 700]);
  page.setMediaBox(40, 60, 500, 700);
  page.setCropBox(40, 60, 500, 700);
  const cb = doc.getForm().createCheckBox('consent_box');
  cb.addToPage(page, { x: 90, y: 120, width: 18, height: 18, borderWidth: 0 });
  const bytes = await doc.save();

  const processor = new PdfDocumentProcessor();
  const loadInfo = await processor.load(bytes, PDF_LIMITS, 'origin-cb.pdf');
  const store = new FormStore();
  store.loadImported(loadInfo.formReport);

  const imported = store.getFieldByName('consent_box');
  assert.equal(imported.widgets[0].x, 50);
  assert.equal(imported.widgets[0].y, 60);
  assert.equal(imported.value, false);

  store.setFieldValue(imported.id, true);
  const exported = await processor.exportBytes(null, null, 'native', null, null, {
    formStore: store,
    formExportMode: 'interactive',
  });
  const reopened = await PDFDocument.load(exported);
  assert.equal(reopened.getForm().getCheckBox('consent_box').isChecked(), true);

  processor.destroy();
  store.clear();
});
