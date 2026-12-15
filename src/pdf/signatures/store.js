import {
  FONT_FAMILIES,
  SIGNATURE_CATEGORIES,
  SIGNATURE_KINDS,
  SIGNATURE_LIMITS,
  clampOpacity,
  findUnsupportedWinAnsiChars,
} from './limits.js';

export class SignatureError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'SignatureError';
    this.code = code;
  }
}

let nextSigSeq = 1;

function nextId(prefix) {
  return `${prefix}-${nextSigSeq++}`;
}

function normalizeStrokes(rawStrokes) {
  if (!Array.isArray(rawStrokes) || rawStrokes.length === 0) {
    throw new SignatureError('empty_signature', 'Draw at least one stroke.');
  }
  if (rawStrokes.length > SIGNATURE_LIMITS.maxStrokesPerSignature) {
    throw new SignatureError(
      'stroke_limit',
      `Signature exceeds ${SIGNATURE_LIMITS.maxStrokesPerSignature} strokes.`,
    );
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let totalPoints = 0;

  const parsed = rawStrokes.map((stroke) => {
    const pts = stroke?.points;
    if (!Array.isArray(pts) || pts.length === 0) {
      throw new SignatureError(
        'invalid_stroke',
        'Stroke must contain at least one point.',
      );
    }
    if (pts.length > SIGNATURE_LIMITS.maxPointsPerStroke) {
      throw new SignatureError(
        'point_limit',
        `Stroke exceeds ${SIGNATURE_LIMITS.maxPointsPerStroke} points.`,
      );
    }
    totalPoints += pts.length;
    if (totalPoints > SIGNATURE_LIMITS.maxTotalPointsPerSignature) {
      throw new SignatureError(
        'total_point_limit',
        `Signature exceeds ${SIGNATURE_LIMITS.maxTotalPointsPerSignature} total points.`,
      );
    }
    const cleanPts = pts.map((p) => {
      const x = Number(p?.x);
      const y = Number(p?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new SignatureError('invalid_point', 'Stroke coordinates must be finite.');
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      return { x, y };
    });
    const strokeWidth = Math.max(
      SIGNATURE_LIMITS.minStrokeWidth,
      Math.min(SIGNATURE_LIMITS.maxStrokeWidth, Number(stroke?.strokeWidth) || 2.5),
    );
    return {
      color: String(stroke?.color || '#1f2328'),
      strokeWidth,
      points: cleanPts,
    };
  });

  const pad = 4;
  const rawW = Math.max(12, maxX - minX);
  const rawH = Math.max(12, maxY - minY);
  const width = Math.max(SIGNATURE_LIMITS.minWidthPt, rawW + pad * 2);
  const height = Math.max(SIGNATURE_LIMITS.minHeightPt, rawH + pad * 2);

  // Normalize points into [0..width, 0..height] top-down local coordinates.
  const normalized = parsed.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((p) => ({
      x: Math.round((p.x - minX + pad) * 100) / 100,
      y: Math.round((p.y - minY + pad) * 100) / 100,
    })),
  }));

  return { strokes: normalized, width, height };
}

export function trimTransparentImageBounds(rgbaData, width, height) {
  if (!rgbaData || width < 1 || height < 1) {
    return null;
  }
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgbaData[row + x * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return null;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export function normalizeSignatureDefinition(spec, existingId = null) {
  const kind = spec?.kind;
  if (!SIGNATURE_KINDS.includes(kind)) {
    throw new SignatureError('invalid_kind', `Unsupported signature kind: ${kind}`);
  }
  const category = SIGNATURE_CATEGORIES.includes(spec?.category)
    ? spec.category
    : 'signature';
  const id = existingId || spec?.id || nextId('sigdef');
  const name = String(spec?.name || (category === 'initials' ? 'Initials' : 'Signature'))
    .trim()
    .slice(0, 60);

  if (kind === 'drawn') {
    const { strokes, width, height } = normalizeStrokes(spec?.strokes);
    return {
      id,
      kind,
      category,
      name: name || 'Drawn signature',
      strokes,
      width,
      height,
    };
  }

  if (kind === 'typed') {
    const text = String(spec?.text ?? '').trim();
    if (!text) {
      throw new SignatureError('empty_text', 'Typed signature cannot be empty.');
    }
    if (text.length > SIGNATURE_LIMITS.maxTypedLength) {
      throw new SignatureError(
        'text_too_long',
        `Signature exceeds ${SIGNATURE_LIMITS.maxTypedLength} characters.`,
      );
    }
    const bad = findUnsupportedWinAnsiChars(text);
    if (bad.length > 0) {
      throw new SignatureError(
        'unsupported_chars',
        `Unsupported PDF font characters: ${bad.slice(0, 5).join(' ')}`,
      );
    }
    const fontFamily = FONT_FAMILIES[spec?.fontFamily] ? spec.fontFamily : 'times';
    const fontSize = Math.max(
      SIGNATURE_LIMITS.minFontSize,
      Math.min(SIGNATURE_LIMITS.maxFontSize, Number(spec?.fontSize) || 28),
    );
    const factor = fontFamily === 'courier' ? 0.6 : fontFamily === 'times' ? 0.5 : 0.52;
    const width = Math.max(
      SIGNATURE_LIMITS.minWidthPt,
      text.length * fontSize * factor + 16,
    );
    const height = Math.max(SIGNATURE_LIMITS.minHeightPt, fontSize * 1.4);
    return {
      id,
      kind,
      category,
      name: name || text.slice(0, 24),
      text,
      fontFamily,
      bold: Boolean(spec?.bold),
      italic: spec?.italic !== false,
      fontSize,
      color: String(spec?.color || '#1f2328'),
      width,
      height,
    };
  }

  if (!spec?.assetId) {
    throw new SignatureError('missing_asset', 'Image signature requires an image asset.');
  }
  const width = Math.max(SIGNATURE_LIMITS.minWidthPt, Number(spec?.width) || 140);
  const height = Math.max(SIGNATURE_LIMITS.minHeightPt, Number(spec?.height) || 50);
  return {
    id,
    kind,
    category,
    name: name || 'Uploaded signature',
    assetId: String(spec.assetId),
    width,
    height,
  };
}

export function normalizeSignaturePlacement(pageId, spec, existingId = null) {
  if (!pageId) {
    throw new SignatureError('invalid_page', 'Target page ID is required.');
  }
  const kind = spec?.kind;
  if (!SIGNATURE_KINDS.includes(kind)) {
    throw new SignatureError('invalid_kind', `Unsupported signature kind: ${kind}`);
  }
  const x = Number(spec?.x ?? 72);
  const y = Number(spec?.y ?? 72);
  const width = Number(spec?.width ?? 140);
  const height = Number(spec?.height ?? 48);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < SIGNATURE_LIMITS.minWidthPt ||
    height < SIGNATURE_LIMITS.minHeightPt
  ) {
    throw new SignatureError('invalid_geometry', 'Invalid signature placement geometry.');
  }

  const base = {
    id: existingId || spec?.id || nextId('sig'),
    pageId,
    definitionId: spec?.definitionId || null,
    kind,
    category: SIGNATURE_CATEGORIES.includes(spec?.category) ? spec.category : 'signature',
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
    rotation: Number.isFinite(Number(spec?.rotation)) ? Number(spec.rotation) % 360 : 0,
    opacity: clampOpacity(spec?.opacity ?? 1),
  };

  if (kind === 'drawn') {
    return {
      ...base,
      sourceWidth: Number(spec?.sourceWidth) || width,
      sourceHeight: Number(spec?.sourceHeight) || height,
      strokes: (spec?.strokes || []).map((s) => ({
        color: String(s.color || '#1f2328'),
        strokeWidth: Number(s.strokeWidth) || 2.5,
        points: (s.points || []).map((p) => ({ x: Number(p.x), y: Number(p.y) })),
      })),
    };
  }
  if (kind === 'typed') {
    return {
      ...base,
      text: String(spec?.text || ''),
      fontFamily: FONT_FAMILIES[spec?.fontFamily] ? spec.fontFamily : 'times',
      bold: Boolean(spec?.bold),
      italic: spec?.italic !== false,
      fontSize: Number(spec?.fontSize) || 24,
      color: String(spec?.color || '#1f2328'),
    };
  }
  return {
    ...base,
    assetId: String(spec.assetId),
  };
}

export class SignatureStore {
  #definitions = [];
  #placementsByPage = new Map();

  getDefinitions() {
    return this.#definitions.map((d) => ({ ...d }));
  }

  getDefinition(id) {
    const found = this.#definitions.find((d) => d.id === id);
    return found ? { ...found } : null;
  }

  createDefinition(spec) {
    if (this.#definitions.length >= SIGNATURE_LIMITS.maxDefinitions) {
      throw new SignatureError(
        'definition_limit',
        `Session exceeds ${SIGNATURE_LIMITS.maxDefinitions} signature definitions.`,
      );
    }
    const def = normalizeSignatureDefinition(spec);
    this.#definitions.push(def);
    return { ...def };
  }

  renameDefinition(id, name) {
    const idx = this.#definitions.findIndex((d) => d.id === id);
    if (idx === -1) {
      return null;
    }
    const clean = String(name || '')
      .trim()
      .slice(0, 60);
    if (!clean) {
      throw new SignatureError('invalid_name', 'Signature name cannot be empty.');
    }
    this.#definitions[idx] = { ...this.#definitions[idx], name: clean };
    return { ...this.#definitions[idx] };
  }

  duplicateDefinition(id) {
    const src = this.getDefinition(id);
    if (!src) {
      return null;
    }
    return this.createDefinition({ ...src, id: undefined, name: `${src.name} (Copy)` });
  }

  removeDefinition(id) {
    const prev = this.#definitions.length;
    this.#definitions = this.#definitions.filter((d) => d.id !== id);
    return this.#definitions.length < prev;
  }

  getPagePlacements(pageId) {
    return (this.#placementsByPage.get(pageId) || []).map((p) => ({ ...p }));
  }

  getPlacement(pageId, id) {
    const list = this.#placementsByPage.get(pageId) || [];
    const found = list.find((p) => p.id === id);
    return found ? { ...found } : null;
  }

  getTotalPlacementCount() {
    let total = 0;
    for (const list of this.#placementsByPage.values()) {
      total += list.length;
    }
    return total;
  }

  getActiveAssetIds() {
    const ids = new Set();
    for (const def of this.#definitions) {
      if (def.kind === 'image' && def.assetId) {
        ids.add(def.assetId);
      }
    }
    for (const list of this.#placementsByPage.values()) {
      for (const p of list) {
        if (p.kind === 'image' && p.assetId) {
          ids.add(p.assetId);
        }
      }
    }
    return ids;
  }

  placeFromDefinition(pageId, definitionId, { x = 72, y = 72, scale = 1 } = {}) {
    const def = this.getDefinition(definitionId);
    if (!def) {
      throw new SignatureError('not_found', 'Signature definition not found.');
    }
    const list = this.#placementsByPage.get(pageId) || [];
    if (list.length >= SIGNATURE_LIMITS.maxPlacementsPerPage) {
      throw new SignatureError(
        'page_limit',
        `Page exceeds ${SIGNATURE_LIMITS.maxPlacementsPerPage} signatures.`,
      );
    }
    if (this.getTotalPlacementCount() >= SIGNATURE_LIMITS.maxPlacementsPerDocument) {
      throw new SignatureError(
        'doc_limit',
        `Document exceeds ${SIGNATURE_LIMITS.maxPlacementsPerDocument} signatures.`,
      );
    }
    const placement = normalizeSignaturePlacement(pageId, {
      ...def,
      id: undefined,
      definitionId: def.id,
      x,
      y,
      width: def.width * scale,
      height: def.height * scale,
      sourceWidth: def.width,
      sourceHeight: def.height,
    });
    this.#placementsByPage.set(pageId, [...list, placement]);
    return { ...placement };
  }

  updatePlacement(pageId, id, patch) {
    const list = this.#placementsByPage.get(pageId) || [];
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) {
      return null;
    }
    const updated = normalizeSignaturePlacement(pageId, { ...list[idx], ...patch }, id);
    const next = list.slice();
    next[idx] = updated;
    this.#placementsByPage.set(pageId, next);
    return { ...updated };
  }

  deletePlacement(pageId, id) {
    const list = this.#placementsByPage.get(pageId) || [];
    const next = list.filter((p) => p.id !== id);
    if (next.length === list.length) {
      return false;
    }
    if (next.length) {
      this.#placementsByPage.set(pageId, next);
    } else {
      this.#placementsByPage.delete(pageId);
    }
    return true;
  }

  duplicatePagePlacements(sourcePageId, targetPageId) {
    const list = this.#placementsByPage.get(sourcePageId) || [];
    if (!list.length) {
      return;
    }
    const cloned = list.map((p) =>
      normalizeSignaturePlacement(targetPageId, { ...p, id: undefined }, null),
    );
    this.#placementsByPage.set(targetPageId, cloned);
  }

  removePagePlacements(pageId) {
    this.#placementsByPage.delete(pageId);
  }

  transformPagePlacements(pageId, m) {
    const list = this.#placementsByPage.get(pageId);
    if (!list || !list.length || !m) {
      return;
    }
    const next = list.map((p) =>
      normalizeSignaturePlacement(
        pageId,
        {
          ...p,
          x: p.x * m.scaleX + m.translateX,
          y: p.y * m.scaleY + m.translateY,
          width: p.width * Math.abs(m.scaleX),
          height: p.height * Math.abs(m.scaleY),
          fontSize: p.fontSize
            ? p.fontSize * ((Math.abs(m.scaleX) + Math.abs(m.scaleY)) / 2)
            : undefined,
        },
        p.id,
      ),
    );
    this.#placementsByPage.set(pageId, next);
  }

  getSnapshot() {
    const placements = [];
    for (const [pageId, list] of this.#placementsByPage.entries()) {
      placements.push([pageId, list.map((p) => ({ ...p }))]);
    }
    return {
      definitions: this.getDefinitions(),
      placements,
    };
  }

  restoreSnapshot(snapshot) {
    this.#definitions = (snapshot?.definitions || []).map((d) =>
      normalizeSignatureDefinition(d, d.id),
    );
    this.#placementsByPage.clear();
    for (const [pageId, list] of snapshot?.placements || []) {
      this.#placementsByPage.set(
        pageId,
        list.map((p) => normalizeSignaturePlacement(pageId, p, p.id)),
      );
    }
  }

  clear() {
    this.#definitions = [];
    this.#placementsByPage.clear();
  }
}
