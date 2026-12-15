import {
  ALIGNMENT_9,
  CUSTOMIZATION_LIMITS,
  CUSTOMIZATION_TYPES,
  FONT_FAMILIES,
  NUMBERING_FORMATS,
  SCOPE_MODES,
  clampOpacity,
  findUnsupportedWinAnsiChars,
} from './limits.js';
import { CustomizationError } from './dynamic-fields.js';

let nextCustSeq = 1;

function nextId() {
  return `cust-${nextCustSeq++}`;
}

function clampFinite(value, min, max, fallback, code, label) {
  const num = Number(value ?? fallback);
  if (!Number.isFinite(num)) {
    throw new CustomizationError(code, `${label} must be a finite number.`);
  }
  return Math.max(min, Math.min(max, num));
}

function validateTextField(text, allowEmpty = false) {
  const str = String(text ?? '');
  if (!allowEmpty && !str.trim()) {
    throw new CustomizationError('empty_text', 'Text content cannot be empty.');
  }
  if (str.length > CUSTOMIZATION_LIMITS.maxTextLength) {
    throw new CustomizationError(
      'text_too_long',
      `Text exceeds ${CUSTOMIZATION_LIMITS.maxTextLength} characters.`,
    );
  }
  const bad = findUnsupportedWinAnsiChars(str);
  if (bad.length > 0) {
    throw new CustomizationError(
      'unsupported_chars',
      `Unsupported PDF font characters: ${bad.slice(0, 5).join(' ')}`,
    );
  }
  return str;
}

export function normalizeCustomizationSpec(spec, existingId = null) {
  const type = spec?.type;
  if (!CUSTOMIZATION_TYPES.includes(type)) {
    throw new CustomizationError(
      'invalid_type',
      `Unsupported customization type: ${type}`,
    );
  }
  const scope = spec?.scope || 'all';
  if (!SCOPE_MODES.includes(scope)) {
    throw new CustomizationError('invalid_scope', `Unsupported page scope: ${scope}`);
  }
  const fontFamily = FONT_FAMILIES[spec?.fontFamily] ? spec.fontFamily : 'helvetica';
  const alignment = ALIGNMENT_9.includes(spec?.alignment) ? spec.alignment : 'center';
  const layer = spec?.layer === 'background' ? 'background' : 'foreground';

  const base = {
    id: existingId || spec?.id || nextId(),
    type,
    name:
      String(spec?.name || type)
        .trim()
        .slice(0, 80) || type,
    enabled: spec?.enabled !== false,
    layer,
    scope,
    trackedPageIds: Array.isArray(spec?.trackedPageIds) ? [...spec.trackedPageIds] : [],
    rangesText: String(spec?.rangesText || ''),
    excludedRangesText: String(spec?.excludedRangesText || ''),
    fontFamily,
    bold: Boolean(spec?.bold),
    italic: Boolean(spec?.italic),
    color: String(spec?.color || '#2b2d21'),
    opacity: clampOpacity(spec?.opacity ?? 0.35),
    dateString: String(spec?.dateString || new Date().toISOString().slice(0, 10)),
  };

  if (type === 'text-watermark') {
    return {
      ...base,
      text: validateTextField(spec?.text ?? 'CONFIDENTIAL'),
      fontSize: clampFinite(
        spec?.fontSize,
        CUSTOMIZATION_LIMITS.minFontSize,
        CUSTOMIZATION_LIMITS.maxFontSize,
        42,
        'invalid_font_size',
        'Font size',
      ),
      rotation: clampFinite(
        spec?.rotation,
        CUSTOMIZATION_LIMITS.minRotation,
        CUSTOMIZATION_LIMITS.maxRotation,
        -35,
        'invalid_rotation',
        'Rotation',
      ),
      scale: clampFinite(
        spec?.scale,
        CUSTOMIZATION_LIMITS.minScale,
        CUSTOMIZATION_LIMITS.maxScale,
        1,
        'invalid_scale',
        'Scale',
      ),
      proportionalScale: Boolean(spec?.proportionalScale),
      alignment,
      offsetX: clampFinite(
        spec?.offsetX,
        CUSTOMIZATION_LIMITS.minOffsetPt,
        CUSTOMIZATION_LIMITS.maxOffsetPt,
        0,
        'invalid_offset',
        'Horizontal offset',
      ),
      offsetY: clampFinite(
        spec?.offsetY,
        CUSTOMIZATION_LIMITS.minOffsetPt,
        CUSTOMIZATION_LIMITS.maxOffsetPt,
        0,
        'invalid_offset',
        'Vertical offset',
      ),
      tiled: Boolean(spec?.tiled),
      tileSpacingX: clampFinite(
        spec?.tileSpacingX,
        CUSTOMIZATION_LIMITS.minTileSpacingPt,
        CUSTOMIZATION_LIMITS.maxTileSpacingPt,
        180,
        'invalid_spacing',
        'Horizontal tile spacing',
      ),
      tileSpacingY: clampFinite(
        spec?.tileSpacingY,
        CUSTOMIZATION_LIMITS.minTileSpacingPt,
        CUSTOMIZATION_LIMITS.maxTileSpacingPt,
        160,
        'invalid_spacing',
        'Vertical tile spacing',
      ),
    };
  }

  if (type === 'image-watermark') {
    if (!spec?.assetId) {
      throw new CustomizationError(
        'missing_asset',
        'Image watermark requires an image asset.',
      );
    }
    return {
      ...base,
      assetId: String(spec.assetId),
      rotation: clampFinite(
        spec?.rotation,
        CUSTOMIZATION_LIMITS.minRotation,
        CUSTOMIZATION_LIMITS.maxRotation,
        0,
        'invalid_rotation',
        'Rotation',
      ),
      scale: clampFinite(
        spec?.scale,
        CUSTOMIZATION_LIMITS.minScale,
        CUSTOMIZATION_LIMITS.maxScale,
        0.4,
        'invalid_scale',
        'Scale',
      ),
      proportionalScale: spec?.proportionalScale !== false,
      alignment,
      offsetX: clampFinite(
        spec?.offsetX,
        CUSTOMIZATION_LIMITS.minOffsetPt,
        CUSTOMIZATION_LIMITS.maxOffsetPt,
        0,
        'invalid_offset',
        'Horizontal offset',
      ),
      offsetY: clampFinite(
        spec?.offsetY,
        CUSTOMIZATION_LIMITS.minOffsetPt,
        CUSTOMIZATION_LIMITS.maxOffsetPt,
        0,
        'invalid_offset',
        'Vertical offset',
      ),
      tiled: Boolean(spec?.tiled),
      tileSpacingX: clampFinite(
        spec?.tileSpacingX,
        CUSTOMIZATION_LIMITS.minTileSpacingPt,
        CUSTOMIZATION_LIMITS.maxTileSpacingPt,
        220,
        'invalid_spacing',
        'Horizontal tile spacing',
      ),
      tileSpacingY: clampFinite(
        spec?.tileSpacingY,
        CUSTOMIZATION_LIMITS.minTileSpacingPt,
        CUSTOMIZATION_LIMITS.maxTileSpacingPt,
        200,
        'invalid_spacing',
        'Vertical tile spacing',
      ),
    };
  }

  if (type === 'header' || type === 'footer') {
    const leftText = validateTextField(spec?.leftText ?? '', true);
    const centerText = validateTextField(spec?.centerText ?? '', true);
    const rightText = validateTextField(spec?.rightText ?? '', true);
    if (!leftText.trim() && !centerText.trim() && !rightText.trim()) {
      throw new CustomizationError(
        'empty_header_footer',
        `${type === 'header' ? 'Header' : 'Footer'} requires text in at least one slot.`,
      );
    }
    return {
      ...base,
      layer: 'foreground',
      opacity: clampOpacity(spec?.opacity ?? 0.9),
      leftText,
      centerText,
      rightText,
      fontSize: clampFinite(
        spec?.fontSize,
        CUSTOMIZATION_LIMITS.minFontSize,
        72,
        10,
        'invalid_font_size',
        'Font size',
      ),
      marginX: clampFinite(
        spec?.marginX,
        CUSTOMIZATION_LIMITS.minMarginPt,
        CUSTOMIZATION_LIMITS.maxMarginPt,
        36,
        'invalid_margin',
        'Horizontal margin',
      ),
      edgeOffset: clampFinite(
        spec?.edgeOffset,
        12,
        CUSTOMIZATION_LIMITS.maxMarginPt,
        24,
        'invalid_offset',
        'Edge offset',
      ),
      separatorEnabled: Boolean(spec?.separatorEnabled),
      separatorColor: String(spec?.separatorColor || '#9da1a6'),
      separatorThickness: clampFinite(
        spec?.separatorThickness,
        CUSTOMIZATION_LIMITS.minThicknessPt,
        CUSTOMIZATION_LIMITS.maxThicknessPt,
        0.75,
        'invalid_thickness',
        'Separator thickness',
      ),
    };
  }

  // page-number
  const format = NUMBERING_FORMATS.includes(spec?.format) ? spec.format : 'decimal';
  const startNumber = Math.trunc(Number(spec?.startNumber ?? 1));
  if (!Number.isFinite(startNumber) || startNumber < 1) {
    throw new CustomizationError(
      'invalid_start_number',
      'Starting page number must be at least 1.',
    );
  }
  return {
    ...base,
    layer: 'foreground',
    opacity: clampOpacity(spec?.opacity ?? 0.95),
    format,
    startNumber,
    numberingMode: spec?.numberingMode === 'sequential' ? 'sequential' : 'position',
    prefix: validateTextField(spec?.prefix ?? '', true),
    suffix: validateTextField(spec?.suffix ?? '', true),
    includeTotal: Boolean(spec?.includeTotal),
    placement:
      spec?.placement === 'header'
        ? 'header'
        : spec?.placement === 'custom'
          ? 'custom'
          : 'footer',
    alignment: ALIGNMENT_9.includes(spec?.alignment) ? spec.alignment : 'bottom-center',
    fontSize: clampFinite(
      spec?.fontSize,
      CUSTOMIZATION_LIMITS.minFontSize,
      72,
      10,
      'invalid_font_size',
      'Font size',
    ),
    marginX: clampFinite(
      spec?.marginX,
      CUSTOMIZATION_LIMITS.minMarginPt,
      CUSTOMIZATION_LIMITS.maxMarginPt,
      36,
      'invalid_margin',
      'Horizontal margin',
    ),
    edgeOffset: clampFinite(
      spec?.edgeOffset,
      12,
      CUSTOMIZATION_LIMITS.maxMarginPt,
      24,
      'invalid_offset',
      'Edge offset',
    ),
    offsetX: clampFinite(
      spec?.offsetX,
      CUSTOMIZATION_LIMITS.minOffsetPt,
      CUSTOMIZATION_LIMITS.maxOffsetPt,
      0,
      'invalid_offset',
      'Horizontal offset',
    ),
    offsetY: clampFinite(
      spec?.offsetY,
      CUSTOMIZATION_LIMITS.minOffsetPt,
      CUSTOMIZATION_LIMITS.maxOffsetPt,
      0,
      'invalid_offset',
      'Vertical offset',
    ),
  };
}

export class CustomizationStore {
  #items = [];

  getAll() {
    return this.#items.map((item) => ({
      ...item,
      trackedPageIds: [...item.trackedPageIds],
    }));
  }

  getById(id) {
    const found = this.#items.find((item) => item.id === id);
    return found ? { ...found, trackedPageIds: [...found.trackedPageIds] } : null;
  }

  getReferencedAssetIds() {
    const ids = new Set();
    for (const item of this.#items) {
      if (item.type === 'image-watermark' && item.assetId) {
        ids.add(item.assetId);
      }
    }
    return ids;
  }

  createCustomization(spec) {
    if (this.#items.length >= CUSTOMIZATION_LIMITS.maxCustomizations) {
      throw new CustomizationError(
        'limit_exceeded',
        `Document exceeds the ${CUSTOMIZATION_LIMITS.maxCustomizations}-customization limit.`,
      );
    }
    const normalized = normalizeCustomizationSpec(spec);
    this.#items.push(normalized);
    return { ...normalized, trackedPageIds: [...normalized.trackedPageIds] };
  }

  updateCustomization(id, patch) {
    const idx = this.#items.findIndex((item) => item.id === id);
    if (idx === -1) {
      throw new CustomizationError('not_found', 'Customization record not found.');
    }
    const updated = normalizeCustomizationSpec({ ...this.#items[idx], ...patch }, id);
    this.#items[idx] = updated;
    return { ...updated, trackedPageIds: [...updated.trackedPageIds] };
  }

  duplicateCustomization(id) {
    const idx = this.#items.findIndex((item) => item.id === id);
    if (idx === -1) {
      throw new CustomizationError('not_found', 'Customization record not found.');
    }
    if (this.#items.length >= CUSTOMIZATION_LIMITS.maxCustomizations) {
      throw new CustomizationError(
        'limit_exceeded',
        `Document exceeds the ${CUSTOMIZATION_LIMITS.maxCustomizations}-customization limit.`,
      );
    }
    const source = this.#items[idx];
    const copy = normalizeCustomizationSpec(
      { ...source, id: undefined, name: `${source.name} (Copy)` },
      null,
    );
    this.#items.splice(idx + 1, 0, copy);
    return { ...copy, trackedPageIds: [...copy.trackedPageIds] };
  }

  removeCustomization(id) {
    const prevLen = this.#items.length;
    this.#items = this.#items.filter((item) => item.id !== id);
    return this.#items.length < prevLen;
  }

  reorderCustomization(id, direction) {
    const idx = this.#items.findIndex((item) => item.id === id);
    if (idx === -1) {
      return false;
    }
    const target =
      direction === 'up'
        ? Math.max(0, idx - 1)
        : direction === 'down'
          ? Math.min(this.#items.length - 1, idx + 1)
          : idx;
    if (target === idx) {
      return false;
    }
    const [moved] = this.#items.splice(idx, 1);
    this.#items.splice(target, 0, moved);
    return true;
  }

  syncDuplicatedPage(sourcePageId, targetPageId) {
    for (const item of this.#items) {
      if (item.trackedPageIds.includes(sourcePageId)) {
        item.trackedPageIds.push(targetPageId);
      }
    }
  }

  syncRemovedPages(removedIds) {
    const removedSet = new Set(removedIds);
    for (const item of this.#items) {
      if (item.trackedPageIds.length > 0) {
        item.trackedPageIds = item.trackedPageIds.filter((id) => !removedSet.has(id));
      }
    }
  }

  getSnapshot() {
    return this.getAll();
  }

  restoreSnapshot(snapshot) {
    this.#items = (snapshot || []).map((item) =>
      normalizeCustomizationSpec(item, item.id),
    );
  }

  clear() {
    this.#items = [];
  }
}
