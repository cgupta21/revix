import {
  PDFCheckBox,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFTextField,
} from 'pdf-lib';

function readDefaultValue(acroField, fallback) {
  try {
    const dv = acroField?.getDefaultValue?.();
    if (dv !== undefined && dv !== null) {
      if (typeof dv.decodeText === 'function') {
        return dv.decodeText();
      }
      if (typeof dv.asString === 'function') {
        return dv.asString();
      }
    }
  } catch {
    // Ignore malformed default value entry.
  }
  return fallback;
}

export function inspectPdfFormStructures(pdfDoc, basePages) {
  const form = pdfDoc.getForm();
  const hasXFA = form.hasXFA();
  const pdfPages = pdfDoc.getPages();
  const pageRefToIndex = new Map();
  pdfPages.forEach((p, idx) => {
    if (p.ref) {
      pageRefToIndex.set(p.ref.toString(), idx);
    }
  });

  const fields = [];
  const signatureFields = [];
  const unsupportedFields = [];
  const seenNames = new Set();

  for (const pdfField of form.getFields()) {
    const name = pdfField.getName();
    if (!name || seenNames.has(name)) {
      continue;
    }
    seenNames.add(name);

    const acro = pdfField.acroField;
    const widgets = (acro?.getWidgets?.() || []).map((widget, wIdx) => {
      const pRef = widget.P();
      const pageIndex = pRef ? (pageRefToIndex.get(pRef.toString()) ?? 0) : 0;
      const pageMeta = basePages[pageIndex] || basePages[0];
      const origX = pageMeta?.originalMediaBox?.x || 0;
      const origY = pageMeta?.originalMediaBox?.y || 0;
      const rect = widget.getRectangle();
      const onValue = widget.getOnValue?.()?.decodeName?.() || `Option ${wIdx + 1}`;
      return {
        id: `w-${name}-${wIdx}`,
        pageIndex,
        pageId: pageMeta?.id || null,
        x: rect.x - origX,
        y: rect.y - origY,
        width: Math.max(14, rect.width),
        height: Math.max(12, rect.height),
        optionValue: onValue,
      };
    });

    if (pdfField instanceof PDFSignature || acro?.FT?.()?.toString() === '/Sig') {
      const hasSignedValue = Boolean(acro?.dict?.get(PDFName.of('V')));
      signatureFields.push({
        name,
        hasSignedValue,
        widgets,
      });
      continue;
    }

    const common = {
      name,
      source: 'imported',
      required: pdfField.isRequired(),
      readOnly: pdfField.isReadOnly(),
      fontFamily: 'helvetica',
      fontSize: 12,
      textColor: '#1f2328',
      borderColor: '#6f7378',
      borderWidth: 1,
      backgroundColor: '#ffffff',
      validationRule: 'none',
      widgets,
    };

    if (pdfField instanceof PDFTextField) {
      const val = pdfField.getText() || '';
      const def = readDefaultValue(acro, '');
      fields.push({
        ...common,
        type: pdfField.isMultiline() ? 'multiline' : 'text',
        value: val,
        defaultValue: typeof def === 'string' ? def : '',
        maxLength: pdfField.getMaxLength() ?? null,
        options: [],
      });
      continue;
    }

    if (pdfField instanceof PDFCheckBox) {
      const checked = pdfField.isChecked();
      fields.push({
        ...common,
        type: 'checkbox',
        value: checked,
        defaultValue: false,
        maxLength: null,
        options: [],
      });
      continue;
    }

    if (pdfField instanceof PDFRadioGroup) {
      const options = pdfField.getOptions();
      const selected = pdfField.getSelected() || '';
      fields.push({
        ...common,
        type: 'radio',
        value: selected,
        defaultValue: '',
        maxLength: null,
        options,
      });
      continue;
    }

    if (pdfField instanceof PDFDropdown) {
      const options = pdfField.getOptions();
      const selected = pdfField.getSelected();
      const val = selected[0] || '';
      fields.push({
        ...common,
        type: 'dropdown',
        value: val,
        defaultValue: '',
        maxLength: null,
        options,
      });
      continue;
    }

    if (pdfField instanceof PDFOptionList) {
      const options = pdfField.getOptions();
      const selected = pdfField.getSelected();
      fields.push({
        ...common,
        type: 'listbox',
        value: pdfField.isMultiselect() ? selected : selected[0] || '',
        defaultValue: pdfField.isMultiselect() ? [] : '',
        multiselect: pdfField.isMultiselect(),
        maxLength: null,
        options,
      });
      continue;
    }

    unsupportedFields.push({
      name,
      ft: acro?.FT?.()?.toString() || 'unknown',
    });
  }

  return {
    hasXFA,
    fields,
    signatureFields,
    unsupportedFields,
    hasSignedSignatures: signatureFields.some((s) => s.hasSignedValue),
  };
}
