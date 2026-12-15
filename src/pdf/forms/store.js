import {
  FIELD_TYPES,
  FONT_FAMILIES,
  FORM_LIMITS,
  VALIDATION_RULES,
  findUnsupportedWinAnsiChars,
} from './limits.js';

export class FormError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'FormError';
    this.code = code;
  }
}

let nextFormSeq = 1;

function nextId(prefix) {
  return `${prefix}-${nextFormSeq++}`;
}

function normalizeWidget(w) {
  const x = Number(w?.x ?? 72);
  const y = Number(w?.y ?? 72);
  const width = Number(w?.width ?? 160);
  const height = Number(w?.height ?? 24);
  if (
    !w?.pageId ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < FORM_LIMITS.minWidgetWidthPt ||
    height < FORM_LIMITS.minWidgetHeightPt
  ) {
    throw new FormError(
      'invalid_widget',
      'Form widget requires valid page and dimensions.',
    );
  }
  return {
    id: w.id || nextId('wgt'),
    pageId: String(w.pageId),
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
    optionValue: w.optionValue ? String(w.optionValue) : undefined,
  };
}

export function normalizeFieldRecord(spec, existingId = null) {
  const type = spec?.type;
  if (!FIELD_TYPES.includes(type)) {
    throw new FormError('invalid_type', `Unsupported form field type: ${type}`);
  }
  const name = String(spec?.name || '').trim();
  if (!name) {
    throw new FormError('invalid_name', 'Field name cannot be empty.');
  }
  if (name.length > FORM_LIMITS.maxFieldNameLength) {
    throw new FormError(
      'name_too_long',
      `Field name exceeds ${FORM_LIMITS.maxFieldNameLength} characters.`,
    );
  }
  const options = Array.isArray(spec?.options)
    ? spec.options
        .map((o) => String(o).trim())
        .filter(Boolean)
        .slice(0, FORM_LIMITS.maxOptionsPerField)
    : [];

  let value = spec?.value;
  let defaultValue = spec?.defaultValue;
  if (type === 'checkbox') {
    value = Boolean(value);
    defaultValue = Boolean(defaultValue);
  } else if (type === 'listbox' && spec?.multiselect) {
    value = Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
    defaultValue = Array.isArray(defaultValue) ? defaultValue.map(String) : [];
  } else {
    value = value !== undefined && value !== null ? String(value) : '';
    defaultValue =
      defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : '';
    if (value.length > FORM_LIMITS.maxTextValueLength) {
      throw new FormError(
        'value_too_long',
        `Field value exceeds ${FORM_LIMITS.maxTextValueLength} characters.`,
      );
    }
  }

  const maxLength =
    spec?.maxLength !== undefined && spec?.maxLength !== null && spec?.maxLength !== ''
      ? Math.max(1, Math.trunc(Number(spec.maxLength)))
      : null;

  const widgets = (spec?.widgets || []).map(normalizeWidget);
  if (widgets.length === 0) {
    throw new FormError('missing_widget', 'Form field requires at least one widget.');
  }

  return {
    id: existingId || spec?.id || nextId('fld'),
    name,
    type,
    source: spec?.source === 'imported' ? 'imported' : 'created',
    value,
    defaultValue,
    required: Boolean(spec?.required),
    readOnly: Boolean(spec?.readOnly),
    maxLength: Number.isFinite(maxLength) ? maxLength : null,
    options,
    multiselect: Boolean(spec?.multiselect),
    validationRule: VALIDATION_RULES.includes(spec?.validationRule)
      ? spec.validationRule
      : 'none',
    fontFamily: FONT_FAMILIES[spec?.fontFamily] ? spec.fontFamily : 'helvetica',
    fontSize: Math.max(
      FORM_LIMITS.minFontSize,
      Math.min(FORM_LIMITS.maxFontSize, Number(spec?.fontSize) || 12),
    ),
    textColor: String(spec?.textColor || '#1f2328'),
    borderColor: String(spec?.borderColor || '#6f7378'),
    borderWidth: Math.max(0, Math.min(4, Number(spec?.borderWidth ?? 1))),
    backgroundColor: String(spec?.backgroundColor || '#ffffff'),
    widgets,
  };
}

export class FormStore {
  #fields = [];
  #hasXFA = false;
  #signatureFields = [];
  #unsupportedFields = [];

  loadImported(report) {
    this.#hasXFA = Boolean(report?.hasXFA);
    this.#signatureFields = (report?.signatureFields || []).map((s) => ({ ...s }));
    this.#unsupportedFields = (report?.unsupportedFields || []).map((u) => ({ ...u }));
    this.#fields = (report?.fields || [])
      .filter((f) => f.widgets && f.widgets.length > 0)
      .map((f) => normalizeFieldRecord(f));
  }

  get hasXFA() {
    return this.#hasXFA;
  }

  get signatureFields() {
    return this.#signatureFields.map((s) => ({ ...s }));
  }

  get unsupportedFields() {
    return this.#unsupportedFields.map((u) => ({ ...u }));
  }

  get hasSignedSignatures() {
    return this.#signatureFields.some((s) => s.hasSignedValue);
  }

  getFields() {
    return this.#fields.map((f) => ({
      ...f,
      options: [...f.options],
      widgets: f.widgets.map((w) => ({ ...w })),
    }));
  }

  getField(id) {
    const found = this.#fields.find((f) => f.id === id);
    return found
      ? {
          ...found,
          options: [...found.options],
          widgets: found.widgets.map((w) => ({ ...w })),
        }
      : null;
  }

  getFieldByName(name) {
    const found = this.#fields.find((f) => f.name === name);
    return found ? this.getField(found.id) : null;
  }

  getWidgetsForPage(pageId) {
    const out = [];
    for (const f of this.#fields) {
      for (const w of f.widgets) {
        if (w.pageId === pageId) {
          out.push({ field: this.getField(f.id), widget: { ...w } });
        }
      }
    }
    return out;
  }

  getTotalWidgetCount() {
    return this.#fields.reduce((sum, f) => sum + f.widgets.length, 0);
  }

  generateUniqueName(baseName) {
    const clean = String(baseName || 'field')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 80);
    const existing = new Set(this.#fields.map((f) => f.name));
    if (!existing.has(clean)) {
      return clean;
    }
    let idx = 1;
    while (existing.has(`${clean}_${idx}`)) {
      idx += 1;
    }
    return `${clean}_${idx}`;
  }

  createField(spec) {
    if (this.#fields.length >= FORM_LIMITS.maxFields) {
      throw new FormError(
        'field_limit',
        `Document exceeds ${FORM_LIMITS.maxFields} fields.`,
      );
    }
    if (this.getTotalWidgetCount() >= FORM_LIMITS.maxWidgetsPerDocument) {
      throw new FormError(
        'widget_limit',
        `Document exceeds ${FORM_LIMITS.maxWidgetsPerDocument} widgets.`,
      );
    }
    const field = normalizeFieldRecord({ ...spec, source: 'created' });
    if (this.#fields.some((f) => f.name === field.name)) {
      throw new FormError('duplicate_name', `Field name "${field.name}" already exists.`);
    }
    this.#fields.push(field);
    return this.getField(field.id);
  }

  addRadioOptionWidget(fieldId, widgetSpec) {
    const idx = this.#fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      throw new FormError('not_found', 'Radio group field not found.');
    }
    const field = this.#fields[idx];
    if (field.type !== 'radio') {
      throw new FormError('incompatible_type', 'Target field is not a radio group.');
    }
    const widget = normalizeWidget(widgetSpec);
    const optVal = widget.optionValue || `Option ${field.widgets.length + 1}`;
    const nextOptions = field.options.includes(optVal)
      ? field.options
      : [...field.options, optVal];
    const updated = normalizeFieldRecord(
      {
        ...field,
        options: nextOptions,
        widgets: [...field.widgets, { ...widget, optionValue: optVal }],
      },
      field.id,
    );
    this.#fields[idx] = updated;
    return this.getField(field.id);
  }

  setFieldValue(fieldId, value) {
    const idx = this.#fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      throw new FormError('not_found', 'Field not found.');
    }
    const field = this.#fields[idx];
    if (field.readOnly) {
      throw new FormError('read_only', `Field "${field.name}" is read-only.`);
    }
    if (
      (field.type === 'text' || field.type === 'multiline') &&
      field.maxLength &&
      String(value ?? '').length > field.maxLength
    ) {
      throw new FormError(
        'max_length',
        `Field "${field.name}" exceeds maximum length of ${field.maxLength}.`,
      );
    }
    if (
      (field.type === 'dropdown' || field.type === 'radio') &&
      value &&
      field.options.length > 0 &&
      !field.options.includes(String(value))
    ) {
      throw new FormError(
        'invalid_option',
        `Invalid option "${value}" for "${field.name}".`,
      );
    }
    const updated = normalizeFieldRecord({ ...field, value }, field.id);
    this.#fields[idx] = updated;
    return this.getField(field.id);
  }

  updateFieldProperties(fieldId, patch) {
    const idx = this.#fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      throw new FormError('not_found', 'Field not found.');
    }
    const current = this.#fields[idx];
    if (patch.name && patch.name !== current.name) {
      if (this.#fields.some((f) => f.id !== fieldId && f.name === patch.name)) {
        throw new FormError(
          'duplicate_name',
          `Field name "${patch.name}" already exists.`,
        );
      }
    }
    const updated = normalizeFieldRecord({ ...current, ...patch }, fieldId);
    this.#fields[idx] = updated;
    return this.getField(fieldId);
  }

  updateWidgetRect(fieldId, widgetId, rectPatch) {
    const idx = this.#fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      return null;
    }
    const field = this.#fields[idx];
    const nextWidgets = field.widgets.map((w) =>
      w.id === widgetId ? normalizeWidget({ ...w, ...rectPatch }) : w,
    );
    const updated = normalizeFieldRecord({ ...field, widgets: nextWidgets }, fieldId);
    this.#fields[idx] = updated;
    return this.getField(fieldId);
  }

  deleteField(fieldId) {
    const field = this.getField(fieldId);
    if (!field) {
      return false;
    }
    if (field.source === 'imported') {
      throw new FormError(
        'imported_protected',
        'Imported PDF fields are preserved; only PaperForge-created fields can be deleted.',
      );
    }
    this.#fields = this.#fields.filter((f) => f.id !== fieldId);
    return true;
  }

  deleteWidget(fieldId, widgetId) {
    const idx = this.#fields.findIndex((f) => f.id === fieldId);
    if (idx === -1) {
      return false;
    }
    const field = this.#fields[idx];
    if (field.source === 'imported') {
      throw new FormError('imported_protected', 'Imported PDF widgets are preserved.');
    }
    const nextWidgets = field.widgets.filter((w) => w.id !== widgetId);
    if (nextWidgets.length === 0) {
      this.#fields = this.#fields.filter((f) => f.id !== fieldId);
      return true;
    }
    this.#fields[idx] = normalizeFieldRecord({ ...field, widgets: nextWidgets }, fieldId);
    return true;
  }

  resetValues() {
    this.#fields = this.#fields.map((f) =>
      f.readOnly ? f : normalizeFieldRecord({ ...f, value: f.defaultValue }, f.id),
    );
  }

  validateAll() {
    const errors = [];
    const seenNames = new Set();

    for (const f of this.#fields) {
      if (seenNames.has(f.name)) {
        errors.push({ fieldId: f.id, name: f.name, message: 'Duplicate field name.' });
      }
      seenNames.add(f.name);

      if (f.required) {
        const empty =
          f.type === 'checkbox'
            ? f.value !== true
            : Array.isArray(f.value)
              ? f.value.length === 0
              : !String(f.value || '').trim();
        if (empty) {
          errors.push({
            fieldId: f.id,
            name: f.name,
            message: `${f.name} is required.`,
          });
        }
      }

      if (typeof f.value === 'string' && f.value.length > 0) {
        if (f.maxLength && f.value.length > f.maxLength) {
          errors.push({
            fieldId: f.id,
            name: f.name,
            message: `${f.name} exceeds max length (${f.maxLength}).`,
          });
        }
        const badChars = findUnsupportedWinAnsiChars(f.value);
        if (badChars.length > 0) {
          errors.push({
            fieldId: f.id,
            name: f.name,
            message: `${f.name} contains unsupported characters: ${badChars.slice(0, 3).join(' ')}`,
          });
        }
        if (f.validationRule === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.value)) {
          errors.push({
            fieldId: f.id,
            name: f.name,
            message: `${f.name} must be a valid email address.`,
          });
        }
        if (f.validationRule === 'number' && !Number.isFinite(Number(f.value))) {
          errors.push({
            fieldId: f.id,
            name: f.name,
            message: `${f.name} must be a valid number.`,
          });
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }

  duplicatePageWidgets(sourcePageId, targetPageId) {
    const pageWidgets = this.getWidgetsForPage(sourcePageId);
    for (const { field, widget } of pageWidgets) {
      if (field.source === 'imported') {
        continue;
      }
      const uniqueName = this.generateUniqueName(`${field.name}_copy`);
      this.createField({
        ...field,
        id: undefined,
        name: uniqueName,
        widgets: [{ ...widget, id: undefined, pageId: targetPageId }],
      });
    }
  }

  removePageWidgets(pageId) {
    const next = [];
    for (const field of this.#fields) {
      const remaining = field.widgets.filter((w) => w.pageId !== pageId);
      if (remaining.length > 0) {
        next.push(normalizeFieldRecord({ ...field, widgets: remaining }, field.id));
      }
    }
    this.#fields = next;
  }

  transformPageWidgets(pageId, m) {
    if (!m) {
      return;
    }
    this.#fields = this.#fields.map((field) => {
      if (field.source === 'imported') {
        return field;
      }
      const nextWidgets = field.widgets.map((w) => {
        if (w.pageId !== pageId) {
          return w;
        }
        return normalizeWidget({
          ...w,
          x: w.x * m.scaleX + m.translateX,
          y: w.y * m.scaleY + m.translateY,
          width: w.width * Math.abs(m.scaleX),
          height: w.height * Math.abs(m.scaleY),
        });
      });
      return normalizeFieldRecord({ ...field, widgets: nextWidgets }, field.id);
    });
  }

  getSnapshot() {
    return {
      hasXFA: this.#hasXFA,
      signatureFields: this.signatureFields,
      unsupportedFields: this.unsupportedFields,
      fields: this.getFields(),
    };
  }

  restoreSnapshot(snapshot) {
    this.#hasXFA = Boolean(snapshot?.hasXFA);
    this.#signatureFields = (snapshot?.signatureFields || []).map((s) => ({ ...s }));
    this.#unsupportedFields = (snapshot?.unsupportedFields || []).map((u) => ({ ...u }));
    this.#fields = (snapshot?.fields || []).map((f) => normalizeFieldRecord(f, f.id));
  }

  clear() {
    this.#fields = [];
    this.#hasXFA = false;
    this.#signatureFields = [];
    this.#unsupportedFields = [];
  }
}
