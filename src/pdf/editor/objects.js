import { normalizeRotation } from '../limits.js';
import { EDITOR_LIMITS, clampOpacity, findUnsupportedWinAnsiChars } from './limits.js';

export class ContentEditorError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ContentEditorError';
    this.code = code;
  }
}

function createId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function freezeObject(obj) {
  return Object.freeze({ ...obj });
}

function normalizeObjectSpec(pageId, spec, existingId = null) {
  const type = spec.type;
  const x = Number.isFinite(Number(spec.x)) ? Number(spec.x) : 72;
  const y = Number.isFinite(Number(spec.y)) ? Number(spec.y) : 500;
  const width = Math.max(EDITOR_LIMITS.minObjectSizePt, Number(spec.width) || 140);
  const height = Math.max(EDITOR_LIMITS.minObjectSizePt, Number(spec.height) || 48);
  const rotation = normalizeRotation(spec.rotation || 0);
  const opacity = clampOpacity(spec.opacity ?? 1);

  const base = {
    id: existingId || createId('obj'),
    pageId,
    type,
    x,
    y,
    width,
    height,
    rotation,
    opacity,
    lockAspect: Boolean(spec.lockAspect),
  };

  if (type === 'text') {
    const text = String(spec.text ?? 'New text');
    if (text.length > EDITOR_LIMITS.maxTextLength) {
      throw new ContentEditorError(
        'text_limit',
        `Text exceeds ${EDITOR_LIMITS.maxTextLength} characters.`,
      );
    }
    const unsupported = findUnsupportedWinAnsiChars(text);
    if (unsupported.length > 0) {
      throw new ContentEditorError(
        'unsupported_chars',
        `Unsupported character(s) for built-in PDF fonts: ${unsupported.join(' ')}`,
      );
    }
    return freezeObject({
      ...base,
      text,
      fontFamily: ['helvetica', 'times', 'courier'].includes(spec.fontFamily)
        ? spec.fontFamily
        : 'helvetica',
      fontSize: Math.max(6, Math.min(144, Number(spec.fontSize) || 16)),
      bold: Boolean(spec.bold),
      italic: Boolean(spec.italic),
      color: String(spec.color || '#2b2d21'),
      align: ['left', 'center', 'right'].includes(spec.align) ? spec.align : 'left',
      lineHeight: Math.max(1, Math.min(3, Number(spec.lineHeight) || 1.25)),
    });
  }

  if (type === 'image') {
    if (!spec.assetId) {
      throw new ContentEditorError('missing_asset', 'Image object requires an assetId.');
    }
    return freezeObject({
      ...base,
      lockAspect: spec.lockAspect !== undefined ? Boolean(spec.lockAspect) : true,
      assetId: spec.assetId,
    });
  }

  if (
    type === 'rect' ||
    type === 'rounded-rect' ||
    type === 'ellipse' ||
    type === 'line' ||
    type === 'arrow'
  ) {
    return freezeObject({
      ...base,
      fillColor: String(spec.fillColor || '#ffc93c'),
      transparentFill:
        spec.transparentFill !== undefined
          ? Boolean(spec.transparentFill)
          : type === 'line' || type === 'arrow',
      strokeColor: String(spec.strokeColor || '#2b2d21'),
      strokeWidth: Math.max(0, Math.min(32, Number(spec.strokeWidth ?? 2))),
      cornerRadius:
        type === 'rounded-rect'
          ? Math.max(2, Math.min(64, Number(spec.cornerRadius || 10)))
          : 0,
    });
  }

  throw new ContentEditorError('invalid_type', `Unsupported object type: ${type}`);
}

export class ContentObjectStore {
  #objectsByPage = new Map();
  #assets = new Map();

  getTotalObjectCount() {
    let total = 0;
    for (const list of this.#objectsByPage.values()) {
      total += list.length;
    }
    return total;
  }

  getPageObjects(pageId) {
    return (this.#objectsByPage.get(pageId) || []).map((obj, idx) => ({
      ...obj,
      layerIndex: idx,
    }));
  }

  getObject(pageId, objectId) {
    const list = this.#objectsByPage.get(pageId) || [];
    const idx = list.findIndex((item) => item.id === objectId);
    if (idx === -1) {
      return null;
    }
    return { ...list[idx], layerIndex: idx };
  }

  registerImageAsset({ name, mimeType, bytes, width, height }, limits = EDITOR_LIMITS) {
    const raw =
      bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes || 0);
    if (raw.byteLength === 0) {
      throw new ContentEditorError('invalid_image', 'Image file is empty.');
    }
    if (raw.byteLength > limits.maxImageFileBytes) {
      throw new ContentEditorError(
        'oversized_image',
        `Image exceeds the ${Math.round(limits.maxImageFileBytes / (1024 * 1024))} MiB limit.`,
      );
    }
    if (!['image/png', 'image/jpeg'].includes(mimeType)) {
      throw new ContentEditorError(
        'unsupported_image',
        `Unsupported image format: ${mimeType}.`,
      );
    }
    const w = Math.trunc(Number(width) || 0);
    const h = Math.trunc(Number(height) || 0);
    if (w < 1 || h < 1 || w > limits.maxImageDimension || h > limits.maxImageDimension) {
      throw new ContentEditorError(
        'image_dimensions',
        `Image dimensions must be between 1 and ${limits.maxImageDimension} px.`,
      );
    }
    if (w * h > limits.maxImagePixels) {
      throw new ContentEditorError(
        'image_pixels',
        `Image exceeds ${limits.maxImagePixels} pixel limit.`,
      );
    }
    const currentBytes = this.getAggregateAssetBytes();
    if (currentBytes + raw.byteLength > limits.maxAssetsAggregateBytes) {
      throw new ContentEditorError(
        'asset_budget',
        'Inserted image assets exceed the 64 MiB aggregate limit.',
      );
    }

    const assetId = createId('asset');
    this.#assets.set(assetId, {
      assetId,
      name: String(name || 'image'),
      mimeType,
      bytes: raw,
      width: w,
      height: h,
    });
    return this.getAsset(assetId);
  }

  getAsset(assetId) {
    return this.#assets.get(assetId) || null;
  }

  getAssetByteLength(assetId) {
    return this.#assets.get(assetId)?.bytes.byteLength || 0;
  }

  getAggregateAssetBytes() {
    let total = 0;
    for (const asset of this.#assets.values()) {
      total += asset.bytes.byteLength;
    }
    return total;
  }

  getActiveAssetIds() {
    const ids = new Set();
    for (const list of this.#objectsByPage.values()) {
      for (const obj of list) {
        if (obj.type === 'image' && obj.assetId) {
          ids.add(obj.assetId);
        }
      }
    }
    return ids;
  }

  retainAssets(allowedAssetIds) {
    const released = [];
    for (const assetId of [...this.#assets.keys()]) {
      if (!allowedAssetIds.has(assetId)) {
        this.#assets.delete(assetId);
        released.push(assetId);
      }
    }
    return released;
  }

  createObject(pageId, spec, limits = EDITOR_LIMITS) {
    if (!pageId) {
      throw new ContentEditorError('invalid_page', 'Target page ID is required.');
    }
    const list = this.#objectsByPage.get(pageId) || [];
    if (list.length >= limits.maxObjectsPerPage) {
      throw new ContentEditorError(
        'page_object_limit',
        `Page exceeds the ${limits.maxObjectsPerPage}-object limit.`,
      );
    }
    if (this.getTotalObjectCount() >= limits.maxObjectsPerDocument) {
      throw new ContentEditorError(
        'doc_object_limit',
        `Document exceeds the ${limits.maxObjectsPerDocument}-object limit.`,
      );
    }
    const obj = normalizeObjectSpec(pageId, spec);
    this.#objectsByPage.set(pageId, [...list, obj]);
    return { ...obj, layerIndex: list.length };
  }

  updateObject(pageId, objectId, patch) {
    const list = this.#objectsByPage.get(pageId) || [];
    const idx = list.findIndex((item) => item.id === objectId);
    if (idx === -1) {
      throw new ContentEditorError('not_found', 'Object not found on page.');
    }
    const updated = normalizeObjectSpec(pageId, { ...list[idx], ...patch }, objectId);
    const next = list.slice();
    next[idx] = updated;
    this.#objectsByPage.set(pageId, next);
    return { ...updated, layerIndex: idx };
  }

  deleteObjects(pageId, objectIds) {
    const idSet = new Set(objectIds);
    const list = this.#objectsByPage.get(pageId) || [];
    const remaining = list.filter((item) => !idSet.has(item.id));
    if (remaining.length) {
      this.#objectsByPage.set(pageId, remaining);
    } else {
      this.#objectsByPage.delete(pageId);
    }
    return list.length - remaining.length;
  }

  duplicateObjects(pageId, objectIds, limits = EDITOR_LIMITS) {
    const idSet = new Set(objectIds);
    const list = this.#objectsByPage.get(pageId) || [];
    const toDup = list.filter((item) => idSet.has(item.id));
    if (!toDup.length) {
      return [];
    }
    if (list.length + toDup.length > limits.maxObjectsPerPage) {
      throw new ContentEditorError(
        'page_object_limit',
        `Page exceeds the ${limits.maxObjectsPerPage}-object limit.`,
      );
    }
    if (this.getTotalObjectCount() + toDup.length > limits.maxObjectsPerDocument) {
      throw new ContentEditorError(
        'doc_object_limit',
        `Document exceeds the ${limits.maxObjectsPerDocument}-object limit.`,
      );
    }

    const created = toDup.map((item) =>
      normalizeObjectSpec(pageId, {
        ...item,
        x: item.x + 16,
        y: Math.max(0, item.y - 16),
      }),
    );
    this.#objectsByPage.set(pageId, [...list, ...created]);
    return created.map((item) => ({ ...item }));
  }

  reorderLayer(pageId, objectId, direction) {
    const list = (this.#objectsByPage.get(pageId) || []).slice();
    const idx = list.findIndex((item) => item.id === objectId);
    if (idx === -1) {
      return list;
    }
    let target = idx;
    if (direction === 'forward') {
      target = Math.min(list.length - 1, idx + 1);
    } else if (direction === 'backward') {
      target = Math.max(0, idx - 1);
    } else if (direction === 'front') {
      target = list.length - 1;
    } else if (direction === 'back') {
      target = 0;
    }
    if (target === idx) {
      return list;
    }
    const [moved] = list.splice(idx, 1);
    list.splice(target, 0, moved);
    this.#objectsByPage.set(pageId, list);
    return list;
  }

  alignObjects(pageId, objectIds, alignment, { pageWidth, pageHeight }) {
    const idSet = new Set(objectIds);
    const list = (this.#objectsByPage.get(pageId) || []).slice();
    let changed = false;

    const next = list.map((obj) => {
      if (!idSet.has(obj.id)) {
        return obj;
      }
      changed = true;
      let nextX = obj.x;
      let nextY = obj.y;
      if (alignment === 'left') {
        nextX = 0;
      } else if (alignment === 'center-h') {
        nextX = (pageWidth - obj.width) / 2;
      } else if (alignment === 'right') {
        nextX = pageWidth - obj.width;
      } else if (alignment === 'bottom') {
        nextY = 0;
      } else if (alignment === 'center-v') {
        nextY = (pageHeight - obj.height) / 2;
      } else if (alignment === 'top') {
        nextY = pageHeight - obj.height;
      }
      return normalizeObjectSpec(pageId, { ...obj, x: nextX, y: nextY }, obj.id);
    });

    if (changed) {
      this.#objectsByPage.set(pageId, next);
    }
    return changed;
  }

  duplicatePageObjects(sourcePageId, targetPageId) {
    const sourceList = this.#objectsByPage.get(sourcePageId) || [];
    if (!sourceList.length) {
      return [];
    }
    const cloned = sourceList.map((obj) => normalizeObjectSpec(targetPageId, obj));
    this.#objectsByPage.set(targetPageId, cloned);
    return cloned.map((item) => ({ ...item }));
  }

  removePageObjects(pageId) {
    this.#objectsByPage.delete(pageId);
  }

  transformPageObjects(pageId, m) {
    const list = this.#objectsByPage.get(pageId);
    if (!list || !list.length || !m) {
      return;
    }
    const uniformScale = (Math.abs(m.scaleX) + Math.abs(m.scaleY)) / 2;
    const next = list.map((obj) => {
      const patch = {
        x: Math.round((obj.x * m.scaleX + m.translateX) * 100) / 100,
        y: Math.round((obj.y * m.scaleY + m.translateY) * 100) / 100,
        width: Math.max(
          EDITOR_LIMITS.minObjectSizePt,
          Math.round(obj.width * Math.abs(m.scaleX) * 100) / 100,
        ),
        height: Math.max(
          EDITOR_LIMITS.minObjectSizePt,
          Math.round(obj.height * Math.abs(m.scaleY) * 100) / 100,
        ),
      };
      if (obj.type === 'text') {
        patch.fontSize = Math.max(
          6,
          Math.min(144, Math.round(obj.fontSize * uniformScale * 10) / 10),
        );
      } else if (obj.strokeWidth !== undefined) {
        patch.strokeWidth = Math.max(
          0,
          Math.min(32, Math.round(obj.strokeWidth * uniformScale * 100) / 100),
        );
        if (obj.cornerRadius) {
          patch.cornerRadius = Math.max(
            2,
            Math.min(64, Math.round(obj.cornerRadius * uniformScale * 10) / 10),
          );
        }
      }
      return normalizeObjectSpec(pageId, { ...obj, ...patch }, obj.id);
    });
    this.#objectsByPage.set(pageId, next);
  }

  getSnapshot() {
    const entries = [];
    for (const [pageId, list] of this.#objectsByPage.entries()) {
      entries.push([pageId, list.map((obj) => freezeObject(obj))]);
    }
    return entries;
  }

  restoreSnapshot(entries) {
    this.#objectsByPage.clear();
    if (!Array.isArray(entries)) {
      return;
    }
    for (const [pageId, list] of entries) {
      if (Array.isArray(list) && list.length > 0) {
        this.#objectsByPage.set(
          pageId,
          list.map((obj) => freezeObject(obj)),
        );
      }
    }
  }

  destroy() {
    this.#objectsByPage.clear();
    this.#assets.clear();
  }
}
