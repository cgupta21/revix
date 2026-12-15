import { PDFArray, PDFDict, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { hexToRgb01 } from './limits.js';
import { FormError } from './store.js';

function applyFlags(pdfField, field) {
  if (field.required) {
    pdfField.enableRequired();
  } else {
    pdfField.disableRequired();
  }
  if (field.readOnly) {
    pdfField.enableReadOnly();
  } else {
    pdfField.disableReadOnly();
  }
}

function getStandardFontKey(family) {
  if (family === 'times') return StandardFonts.TimesRoman;
  if (family === 'courier') return StandardFonts.Courier;
  return StandardFonts.Helvetica;
}

export async function applyFormsToPdfDocument({
  outDoc,
  descriptors,
  formStore,
  flatten = false,
  fontCache,
}) {
  if (!formStore) {
    return;
  }
  const fields = formStore.getFields();
  const hasAny = fields.length > 0;
  if (!hasAny && !flatten) {
    return;
  }

  if (
    flatten &&
    (formStore.hasXFA ||
      formStore.hasSignedSignatures ||
      formStore.unsupportedFields.length > 0)
  ) {
    throw new FormError(
      'flatten_blocked',
      'Cannot flatten forms containing XFA, cryptographic signatures, or unsupported fields.',
    );
  }

  const pdfPages = outDoc.getPages();
  const pageById = new Map();
  descriptors.forEach((desc, idx) => {
    if (pdfPages[idx]) {
      pageById.set(desc.id, pdfPages[idx]);
    }
  });

  const form = outDoc.getForm();
  const existingMap = new Map();
  for (const pf of form.getFields()) {
    existingMap.set(pf.getName(), pf);
  }

  const importedFieldNames = new Set(
    fields.filter((f) => f.source === 'imported').map((f) => f.name),
  );
  if (importedFieldNames.size > 0) {
    // copyPages copies page /Annots widgets without registering them in outDoc's AcroForm /Fields;
    // strip orphaned widgets for managed imported fields so they are cleanly re-registered below.
    for (const page of pdfPages) {
      const annots = page.node.Annots();
      if (!annots) continue;
      const kept = [];
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        const dict = outDoc.context.lookup(ref);
        if (dict instanceof PDFDict) {
          const subtype = dict.get(PDFName.of('Subtype'))?.toString();
          if (subtype === '/Widget') {
            const tObj = dict.get(PDFName.of('T'));
            const parent = dict.lookupMaybe(PDFName.of('Parent'), PDFDict);
            const pTObj = parent?.get(PDFName.of('T'));
            const wName = tObj?.decodeText?.() || pTObj?.decodeText?.() || '';
            if (wName && importedFieldNames.has(wName)) {
              continue;
            }
          }
        }
        kept.push(ref);
      }
      page.node.set(PDFName.of('Annots'), outDoc.context.obj(kept));
    }
  }

  for (const field of fields) {
    let font = fontCache.get(getStandardFontKey(field.fontFamily));
    if (!font) {
      font = await outDoc.embedFont(getStandardFontKey(field.fontFamily));
      fontCache.set(getStandardFontKey(field.fontFamily), font);
    }

    if (field.source === 'imported' && existingMap.has(field.name)) {
      const target = existingMap.get(field.name);
      if (field.type === 'text' || field.type === 'multiline') {
        target.setText(String(field.value || ''));
      } else if (field.type === 'checkbox') {
        if (field.value) target.check();
        else target.uncheck();
      } else if (field.type === 'radio' || field.type === 'dropdown') {
        if (field.value) {
          target.select(String(field.value));
        } else if (typeof target.clear === 'function') {
          target.clear();
        }
      } else if (field.type === 'listbox') {
        if (Array.isArray(field.value) && field.value.length) {
          target.select(field.value);
        } else if (typeof field.value === 'string' && field.value) {
          target.select(field.value);
        } else if (typeof target.clear === 'function') {
          target.clear();
        }
      }
      continue;
    }

    // PaperForge-created native AcroForm fields
    const tc = hexToRgb01(field.textColor);
    const bc = hexToRgb01(field.borderColor);
    const bg = hexToRgb01(field.backgroundColor);

    if (field.type === 'text' || field.type === 'multiline') {
      const tf = form.createTextField(field.name);
      if (field.type === 'multiline') {
        tf.enableMultiline();
      }
      if (field.maxLength) {
        tf.setMaxLength(field.maxLength);
      }
      if (field.value) {
        tf.setText(String(field.value));
      }
      applyFlags(tf, field);
      for (const w of field.widgets) {
        const page = pageById.get(w.pageId);
        if (!page) continue;
        const box = page.getCropBox() || page.getMediaBox();
        tf.addToPage(page, {
          x: (box.x || 0) + w.x,
          y: (box.y || 0) + w.y,
          width: w.width,
          height: w.height,
          textColor: rgb(tc.r, tc.g, tc.b),
          borderColor: rgb(bc.r, bc.g, bc.b),
          backgroundColor: rgb(bg.r, bg.g, bg.b),
          borderWidth: field.borderWidth,
          font,
        });
      }
      if (field.widgets.length > 0) {
        tf.setFontSize(field.fontSize);
      }
      continue;
    }

    if (field.type === 'checkbox') {
      const cb = form.createCheckBox(field.name);
      applyFlags(cb, field);
      for (const w of field.widgets) {
        const page = pageById.get(w.pageId);
        if (!page) continue;
        const box = page.getCropBox() || page.getMediaBox();
        cb.addToPage(page, {
          x: (box.x || 0) + w.x,
          y: (box.y || 0) + w.y,
          width: w.width,
          height: w.height,
          textColor: rgb(tc.r, tc.g, tc.b),
          borderColor: rgb(bc.r, bc.g, bc.b),
          backgroundColor: rgb(bg.r, bg.g, bg.b),
          borderWidth: field.borderWidth,
        });
      }
      if (field.value) cb.check();
      else cb.uncheck();
      continue;
    }

    if (field.type === 'radio') {
      const rg = form.createRadioGroup(field.name);
      applyFlags(rg, field);
      for (let i = 0; i < field.widgets.length; i++) {
        const w = field.widgets[i];
        const page = pageById.get(w.pageId);
        if (!page) continue;
        const box = page.getCropBox() || page.getMediaBox();
        const optName = w.optionValue || field.options[i] || `Option ${i + 1}`;
        rg.addOptionToPage(optName, page, {
          x: (box.x || 0) + w.x,
          y: (box.y || 0) + w.y,
          width: w.width,
          height: w.height,
          textColor: rgb(tc.r, tc.g, tc.b),
          borderColor: rgb(bc.r, bc.g, bc.b),
          backgroundColor: rgb(bg.r, bg.g, bg.b),
          borderWidth: field.borderWidth,
        });
      }
      if (field.value && field.options.includes(String(field.value))) {
        rg.select(String(field.value));
      }
      continue;
    }

    if (field.type === 'dropdown') {
      const dd = form.createDropdown(field.name);
      if (field.options.length) {
        dd.setOptions(field.options);
      }
      applyFlags(dd, field);
      for (const w of field.widgets) {
        const page = pageById.get(w.pageId);
        if (!page) continue;
        const box = page.getCropBox() || page.getMediaBox();
        dd.addToPage(page, {
          x: (box.x || 0) + w.x,
          y: (box.y || 0) + w.y,
          width: w.width,
          height: w.height,
          textColor: rgb(tc.r, tc.g, tc.b),
          borderColor: rgb(bc.r, bc.g, bc.b),
          backgroundColor: rgb(bg.r, bg.g, bg.b),
          borderWidth: field.borderWidth,
          font,
        });
      }
      if (field.widgets.length > 0) {
        dd.setFontSize(field.fontSize);
      }
      if (field.value && field.options.includes(String(field.value))) {
        dd.select(String(field.value));
      }
      continue;
    }

    if (field.type === 'listbox') {
      const ol = form.createOptionList(field.name);
      if (field.multiselect) {
        ol.enableMultiselect();
      }
      if (field.options.length) {
        ol.setOptions(field.options);
      }
      applyFlags(ol, field);
      for (const w of field.widgets) {
        const page = pageById.get(w.pageId);
        if (!page) continue;
        const box = page.getCropBox() || page.getMediaBox();
        ol.addToPage(page, {
          x: (box.x || 0) + w.x,
          y: (box.y || 0) + w.y,
          width: w.width,
          height: w.height,
          textColor: rgb(tc.r, tc.g, tc.b),
          borderColor: rgb(bc.r, bc.g, bc.b),
          backgroundColor: rgb(bg.r, bg.g, bg.b),
          borderWidth: field.borderWidth,
          font,
        });
      }
      if (field.widgets.length > 0) {
        ol.setFontSize(field.fontSize);
      }
      if (Array.isArray(field.value) && field.value.length) {
        ol.select(field.value.filter((v) => field.options.includes(v)));
      } else if (typeof field.value === 'string' && field.options.includes(field.value)) {
        ol.select(field.value);
      }
    }
  }

  let defaultFont = fontCache.get(StandardFonts.Helvetica);
  if (!defaultFont) {
    defaultFont = await outDoc.embedFont(StandardFonts.Helvetica);
    fontCache.set(StandardFonts.Helvetica, defaultFont);
  }
  form.updateFieldAppearances(defaultFont);

  if (flatten) {
    form.flatten({ updateFieldAppearances: true });
  }
}
