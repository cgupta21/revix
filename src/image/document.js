import {
  DEFAULT_ADJUSTMENTS,
  createFilterItem,
  normalizeAdjustments,
} from './adjustments.js';
import { cloneStroke } from './drawing.js';
import {
  clampCropRect,
  computeRotatedBoundingBox,
  transformObjectsForArbitraryRotate,
  transformObjectsForCrop,
  transformObjectsForFlip,
  transformObjectsForRotate90,
  transformObjectsForScale,
  transformStrokesForArbitraryRotate,
  transformStrokesForCrop,
  transformStrokesForFlip,
  transformStrokesForRotate90,
  transformStrokesForScale,
} from './geometry.js';
import { ImageHistory } from './history.js';
import {
  assertLayerEditable,
  cloneLayer,
  createLayer,
  reorderLayersList,
  validateLayerCount,
} from './layers.js';
import {
  IMAGE_LIMITS,
  checkIntermediateBufferBudget,
  parseExifOrientation,
  validateImageDimensions,
  validateImageInput,
} from './limits.js';
import { cloneImageObject, createImageObject, duplicateImageObject } from './objects.js';
import {
  createOffscreenSurface,
  releaseSurface,
  renderBaseRgbaToCanvas,
} from './renderer.js';
import {
  copySelectedPixelsToRgba,
  createFreeformSelectionMask,
  createRectSelectionMask,
  deleteSelectedPixelsFromRgba,
  invertSelectionMask,
  moveSelectionMask,
} from './selection.js';

function transformRgbaCrop(srcRgba, srcW, srcH, cropRect) {
  const { x, y, width, height } = cropRect;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= srcH) continue;
    const srcStart = (sy * srcW + x) * 4;
    const dstStart = row * width * 4;
    out.set(srcRgba.subarray(srcStart, srcStart + width * 4), dstStart);
  }
  return out;
}

function transformRgbaRotate90(srcRgba, srcW, srcH, direction) {
  const dstW = srcH;
  const dstH = srcW;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const right = direction === 'right';
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const nx = right ? srcH - 1 - y : y;
      const ny = right ? x : srcW - 1 - x;
      const sIdx = (y * srcW + x) * 4;
      const dIdx = (ny * dstW + nx) * 4;
      out[dIdx] = srcRgba[sIdx];
      out[dIdx + 1] = srcRgba[sIdx + 1];
      out[dIdx + 2] = srcRgba[sIdx + 2];
      out[dIdx + 3] = srcRgba[sIdx + 3];
    }
  }
  return out;
}

function transformRgbaFlip(srcRgba, width, height, axis) {
  const out = new Uint8ClampedArray(srcRgba.length);
  const horiz = axis === 'horizontal';
  for (let y = 0; y < height; y++) {
    const ny = horiz ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const nx = horiz ? width - 1 - x : x;
      const sIdx = (y * width + x) * 4;
      const dIdx = (ny * width + nx) * 4;
      out[dIdx] = srcRgba[sIdx];
      out[dIdx + 1] = srcRgba[sIdx + 1];
      out[dIdx + 2] = srcRgba[sIdx + 2];
      out[dIdx + 3] = srcRgba[sIdx + 3];
    }
  }
  return out;
}

function transformRgbaScaleNearestOrBilinear(srcRgba, srcW, srcH, dstW, dstH) {
  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const surface = renderBaseRgbaToCanvas(srcRgba, srcW, srcH, dstW, dstH);
    const ctx = surface.getContext('2d');
    const out = new Uint8ClampedArray(ctx.getImageData(0, 0, dstW, dstH).data);
    releaseSurface(surface);
    return out;
  }
  // Pure JS bilinear fallback for Node.js unit tests
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor(y * yRatio));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor(x * xRatio));
      const sIdx = (sy * srcW + sx) * 4;
      const dIdx = (y * dstW + x) * 4;
      out[dIdx] = srcRgba[sIdx];
      out[dIdx + 1] = srcRgba[sIdx + 1];
      out[dIdx + 2] = srcRgba[sIdx + 2];
      out[dIdx + 3] = srcRgba[sIdx + 3];
    }
  }
  return out;
}

function transformRgbaCanvasResize(srcRgba, srcW, srcH, dstW, dstH, anchor = 'center') {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const offsetX = anchor === 'center' ? Math.round((dstW - srcW) / 2) : 0;
  const offsetY = anchor === 'center' ? Math.round((dstH - srcH) / 2) : 0;
  for (let y = 0; y < srcH; y++) {
    const dy = y + offsetY;
    if (dy < 0 || dy >= dstH) continue;
    for (let x = 0; x < srcW; x++) {
      const dx = x + offsetX;
      if (dx < 0 || dx >= dstW) continue;
      const sIdx = (y * srcW + x) * 4;
      const dIdx = (dy * dstW + dx) * 4;
      out[dIdx] = srcRgba[sIdx];
      out[dIdx + 1] = srcRgba[sIdx + 1];
      out[dIdx + 2] = srcRgba[sIdx + 2];
      out[dIdx + 3] = srcRgba[sIdx + 3];
    }
  }
  return { rgba: out, offsetX, offsetY };
}

function transformRgbaArbitraryRotate(srcRgba, srcW, srcH, angleDeg) {
  const { width: dstW, height: dstH } = computeRotatedBoundingBox(srcW, srcH, angleDeg);
  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const srcSurface = renderBaseRgbaToCanvas(srcRgba, srcW, srcH, srcW, srcH);
    const dstSurface = createOffscreenSurface(dstW, dstH);
    const ctx = dstSurface.getContext('2d');
    ctx.translate(dstW / 2, dstH / 2);
    ctx.rotate((angleDeg * Math.PI) / 180);
    ctx.drawImage(srcSurface, -srcW / 2, -srcH / 2);
    const out = new Uint8ClampedArray(ctx.getImageData(0, 0, dstW, dstH).data);
    releaseSurface(srcSurface);
    releaseSurface(dstSurface);
    return { rgba: out, width: dstW, height: dstH };
  }
  const rad = (-angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scx = srcW / 2;
  const scy = srcH / 2;
  const dcx = dstW / 2;
  const dcy = dstH / 2;
  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const dx = x - dcx;
      const dy = y - dcy;
      const sx = Math.round(dx * cos - dy * sin + scx);
      const sy = Math.round(dx * sin + dy * cos + scy);
      if (sx >= 0 && sx < srcW && sy >= 0 && sy < srcH) {
        const sIdx = (sy * srcW + sx) * 4;
        const dIdx = (y * dstW + x) * 4;
        out[dIdx] = srcRgba[sIdx];
        out[dIdx + 1] = srcRgba[sIdx + 1];
        out[dIdx + 2] = srcRgba[sIdx + 2];
        out[dIdx + 3] = srcRgba[sIdx + 3];
      }
    }
  }
  return { rgba: out, width: dstW, height: dstH };
}

export class ImageDocumentSession {
  constructor() {
    this.isLoaded = false;
    this.generation = 0;
    this.renderGeneration = 0;
    this.fileName = '';
    this.mime = 'image/png';
    this.fileSize = 0;
    this.originalSource = null;
    this.width = 0;
    this.height = 0;
    this.adjustments = { ...DEFAULT_ADJUSTMENTS };
    this.filters = [];
    this.layers = [];
    this.activeLayerId = null;
    this.selectedObjectId = null;
    this.selectionMask = null;
    this.overlayAssets = new Map();
    this.history = new ImageHistory(IMAGE_LIMITS);
    this.objectUrls = new Set();
  }

  get hasUnsavedChanges() {
    return this.isLoaded && this.history.hasUnsavedChanges;
  }

  get canUndo() {
    return this.isLoaded && this.history.canUndo;
  }

  get canRedo() {
    return this.isLoaded && this.history.canRedo;
  }

  getActiveLayer() {
    return this.layers.find((l) => l.id === this.activeLayerId) || null;
  }

  getOverlayAssetElement(assetId) {
    return this.overlayAssets.get(assetId)?.element || null;
  }

  async openFromFile(file) {
    const token = ++this.generation;
    if (file.size > IMAGE_LIMITS.maxFileSizeBytes)
      throw new Error('Image exceeds the file size limit.');
    const buffer = await file.arrayBuffer();
    if (token !== this.generation) {
      return null;
    }
    const bytes = new Uint8Array(buffer);
    const check = validateImageInput({
      bytes,
      fileName: file.name,
      declaredMime: file.type,
    });
    if (!check.valid) {
      throw new Error(check.error);
    }

    const orientation = check.mime === 'image/jpeg' ? parseExifOrientation(bytes) : 1;
    const blob = new Blob([bytes], { type: check.mime });
    const url = URL.createObjectURL(blob);
    this.objectUrls.add(url);

    let decoded;
    try {
      decoded = await this.#decodeImageUrl(url);
      if (token !== this.generation) {
        return null;
      }
      const { rgba, width, height } = this.#extractNormalizedRgba(decoded, orientation);
      const dimCheck = validateImageDimensions(width, height);
      if (!dimCheck.valid) {
        throw new Error(dimCheck.error);
      }
      return this.openFromRgba({
        rgba,
        width,
        height,
        fileName: check.fileName,
        mime: check.mime,
        fileSize: file.size,
      });
    } finally {
      decoded?.close?.();
      URL.revokeObjectURL(url);
      this.objectUrls.delete(url);
    }
  }

  openFromRgba({
    rgba,
    width,
    height,
    fileName = 'image.png',
    mime = 'image/png',
    fileSize = 0,
  }) {
    const dimCheck = validateImageDimensions(width, height);
    if (!dimCheck.valid) {
      throw new Error(dimCheck.error);
    }
    if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== width * height * 4) {
      throw new Error('Invalid RGBA pixel buffer.');
    }

    this.#releaseResources(false);
    this.isLoaded = true;
    this.fileName = fileName;
    this.mime = mime;
    this.fileSize = fileSize || rgba.byteLength;

    // Immutable original source
    const frozenCopy = new Uint8ClampedArray(rgba);
    this.originalSource = Object.freeze({
      width,
      height,
      rgba: frozenCopy,
    });

    this.width = width;
    this.height = height;
    this.adjustments = { ...DEFAULT_ADJUSTMENTS };
    this.filters = [];
    this.selectionMask = null;
    this.selectedObjectId = null;

    const baseLayer = createLayer({
      id: 'layer_base',
      name: 'Background',
      type: 'raster',
      visible: true,
      locked: false,
      opacity: 1,
      isBaseSource: true,
      rasterRgba: new Uint8ClampedArray(frozenCopy),
      rasterWidth: width,
      rasterHeight: height,
    });
    const drawLayer = createLayer({
      id: 'layer_draw_1',
      name: 'Drawing 1',
      type: 'drawing',
      visible: true,
      locked: false,
      opacity: 1,
    });

    this.layers = [baseLayer, drawLayer];
    this.activeLayerId = baseLayer.id;
    this.history.initialize(this.#captureSnapshot(), 'Open image');
    return this.getSummary();
  }

  getSummary() {
    return {
      isLoaded: this.isLoaded,
      fileName: this.fileName,
      mime: this.mime,
      width: this.width,
      height: this.height,
      originalWidth: this.originalSource?.width || 0,
      originalHeight: this.originalSource?.height || 0,
      layerCount: this.layers.length,
      activeLayerId: this.activeLayerId,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      hasUnsavedChanges: this.hasUnsavedChanges,
      hasSelection: Boolean(this.selectionMask),
    };
  }

  // --- Geometry ---

  crop(rect) {
    this.#assertLoaded();
    const clamped = clampCropRect(rect, this.width, this.height);
    if (
      clamped.width === this.width &&
      clamped.height === this.height &&
      clamped.x === 0 &&
      clamped.y === 0
    ) {
      return false;
    }
    const budget = checkIntermediateBufferBudget(clamped.width, clamped.height, 2);
    if (!budget.valid) {
      throw new Error(budget.error);
    }

    for (const layer of this.layers) {
      if (layer.type === 'raster' && layer.rasterRgba) {
        layer.rasterRgba = transformRgbaCrop(
          layer.rasterRgba,
          layer.rasterWidth,
          layer.rasterHeight,
          clamped,
        );
        layer.rasterWidth = clamped.width;
        layer.rasterHeight = clamped.height;
      } else if (layer.type === 'drawing') {
        layer.strokes = transformStrokesForCrop(layer.strokes, clamped);
      } else if (layer.objects?.length) {
        layer.objects = transformObjectsForCrop(layer.objects, clamped);
      }
    }

    this.width = clamped.width;
    this.height = clamped.height;
    this.selectionMask = null;
    this.#commit('Crop image');
    return true;
  }

  resize({ width, height, mode = 'scale', anchor = 'center' }) {
    this.#assertLoaded();
    const dimCheck = validateImageDimensions(width, height);
    if (!dimCheck.valid) {
      throw new Error(dimCheck.error);
    }
    const nextW = dimCheck.width;
    const nextH = dimCheck.height;
    if (nextW === this.width && nextH === this.height) {
      return false;
    }
    const budget = checkIntermediateBufferBudget(nextW, nextH, 2);
    if (!budget.valid) {
      throw new Error(budget.error);
    }

    const oldW = this.width;
    const oldH = this.height;
    const scaleX = nextW / oldW;
    const scaleY = nextH / oldH;

    for (const layer of this.layers) {
      if (layer.type === 'raster' && layer.rasterRgba) {
        if (mode === 'canvas') {
          const res = transformRgbaCanvasResize(
            layer.rasterRgba,
            layer.rasterWidth,
            layer.rasterHeight,
            nextW,
            nextH,
            anchor,
          );
          layer.rasterRgba = res.rgba;
        } else {
          layer.rasterRgba = transformRgbaScaleNearestOrBilinear(
            layer.rasterRgba,
            layer.rasterWidth,
            layer.rasterHeight,
            nextW,
            nextH,
          );
        }
        layer.rasterWidth = nextW;
        layer.rasterHeight = nextH;
      } else if (layer.type === 'drawing' && mode === 'scale') {
        layer.strokes = transformStrokesForScale(layer.strokes, scaleX, scaleY);
      } else if (layer.objects?.length) {
        if (mode === 'scale') {
          layer.objects = transformObjectsForScale(layer.objects, scaleX, scaleY);
        } else if (anchor === 'center') {
          const ox = Math.round((nextW - oldW) / 2);
          const oy = Math.round((nextH - oldH) / 2);
          layer.objects = layer.objects.map((o) => ({ ...o, x: o.x + ox, y: o.y + oy }));
        }
      }
    }

    this.width = nextW;
    this.height = nextH;
    this.selectionMask = null;
    this.#commit(
      mode === 'canvas'
        ? `Resize canvas (${nextW}×${nextH})`
        : `Scale image (${nextW}×${nextH})`,
    );
    return true;
  }

  rotate90(direction = 'right') {
    this.#assertLoaded();
    const oldW = this.width;
    const oldH = this.height;
    const nextW = oldH;
    const nextH = oldW;

    for (const layer of this.layers) {
      if (layer.type === 'raster' && layer.rasterRgba) {
        layer.rasterRgba = transformRgbaRotate90(
          layer.rasterRgba,
          layer.rasterWidth,
          layer.rasterHeight,
          direction,
        );
        layer.rasterWidth = nextW;
        layer.rasterHeight = nextH;
      } else if (layer.type === 'drawing') {
        layer.strokes = transformStrokesForRotate90(layer.strokes, oldW, oldH, direction);
      } else if (layer.objects?.length) {
        layer.objects = transformObjectsForRotate90(layer.objects, oldW, oldH, direction);
      }
    }

    this.width = nextW;
    this.height = nextH;
    this.selectionMask = null;
    this.#commit(direction === 'left' ? 'Rotate 90° left' : 'Rotate 90° right');
    return true;
  }

  rotateArbitrary(angleDeg) {
    this.#assertLoaded();
    const deg = Number(angleDeg);
    if (!Number.isFinite(deg) || deg === 0) {
      return false;
    }
    const oldW = this.width;
    const oldH = this.height;
    const { width: nextW, height: nextH } = computeRotatedBoundingBox(oldW, oldH, deg);
    const dimCheck = validateImageDimensions(nextW, nextH);
    if (!dimCheck.valid) {
      throw new Error(dimCheck.error);
    }

    for (const layer of this.layers) {
      if (layer.type === 'raster' && layer.rasterRgba) {
        const res = transformRgbaArbitraryRotate(
          layer.rasterRgba,
          layer.rasterWidth,
          layer.rasterHeight,
          deg,
        );
        layer.rasterRgba = res.rgba;
        layer.rasterWidth = res.width;
        layer.rasterHeight = res.height;
      } else if (layer.type === 'drawing') {
        layer.strokes = transformStrokesForArbitraryRotate(
          layer.strokes,
          oldW,
          oldH,
          nextW,
          nextH,
          deg,
        );
      } else if (layer.objects?.length) {
        layer.objects = transformObjectsForArbitraryRotate(
          layer.objects,
          oldW,
          oldH,
          nextW,
          nextH,
          deg,
        );
      }
    }

    this.width = nextW;
    this.height = nextH;
    this.selectionMask = null;
    this.#commit(`Rotate ${deg}°`);
    return true;
  }

  flip(axis = 'horizontal') {
    this.#assertLoaded();
    const w = this.width;
    const h = this.height;
    for (const layer of this.layers) {
      if (layer.type === 'raster' && layer.rasterRgba) {
        layer.rasterRgba = transformRgbaFlip(
          layer.rasterRgba,
          layer.rasterWidth,
          layer.rasterHeight,
          axis,
        );
      } else if (layer.type === 'drawing') {
        layer.strokes = transformStrokesForFlip(layer.strokes, w, h, axis);
      } else if (layer.objects?.length) {
        layer.objects = transformObjectsForFlip(layer.objects, w, h, axis);
      }
    }
    this.selectionMask = null;
    this.#commit(axis === 'horizontal' ? 'Flip horizontal' : 'Flip vertical');
    return true;
  }

  // --- Adjustments & Filters ---

  setAdjustments(partial, { commit = true, label = 'Adjust image' } = {}) {
    this.#assertLoaded();
    this.adjustments = normalizeAdjustments({ ...this.adjustments, ...partial });
    if (commit) {
      this.#commit(label);
    }
  }

  resetAdjustments() {
    this.#assertLoaded();
    this.adjustments = { ...DEFAULT_ADJUSTMENTS };
    this.#commit('Reset adjustments');
  }

  addFilter(type, options = {}) {
    this.#assertLoaded();
    const item = createFilterItem(type, options);
    this.filters = [...this.filters, item];
    this.#commit(`Add ${type} filter`);
    return item;
  }

  toggleFilter(filterId) {
    this.#assertLoaded();
    this.filters = this.filters.map((f) =>
      f.id === filterId ? { ...f, enabled: !f.enabled } : f,
    );
    this.#commit('Toggle filter');
  }

  updateFilterIntensity(filterId, intensity, { commit = true } = {}) {
    this.#assertLoaded();
    this.filters = this.filters.map((f) => {
      if (f.id !== filterId) return f;
      const val =
        f.type === 'blur'
          ? Math.max(1, Math.min(12, Number(intensity) || 3))
          : Math.max(0, Math.min(100, Number(intensity) || 0));
      return { ...f, intensity: val };
    });
    if (commit) {
      this.#commit('Update filter intensity');
    }
  }

  removeFilter(filterId) {
    this.#assertLoaded();
    this.filters = this.filters.filter((f) => f.id !== filterId);
    this.#commit('Remove filter');
  }

  reorderFilter(filterId, toIndex) {
    this.#assertLoaded();
    const fromIdx = this.filters.findIndex((f) => f.id === filterId);
    if (fromIdx < 0) return;
    const bounded = Math.max(0, Math.min(this.filters.length - 1, toIndex));
    const next = this.filters.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(bounded, 0, moved);
    this.filters = next;
    this.#commit('Reorder filters');
  }

  // --- Drawing ---

  commitStroke(stroke) {
    this.#assertLoaded();
    let target = this.getActiveLayer();
    if (
      !target ||
      (target.type !== 'drawing' && !(target.type === 'raster' && !target.isBaseSource))
    ) {
      target = this.layers.find((l) => l.type === 'drawing' && !l.locked);
      if (!target) {
        const countCheck = validateLayerCount(this.layers);
        if (!countCheck.valid) {
          throw new Error(countCheck.error);
        }
        target = createLayer({ name: `Drawing ${this.layers.length}`, type: 'drawing' });
        this.layers = [...this.layers, target];
      }
      this.activeLayerId = target.id;
    }
    assertLayerEditable(target);
    if (target.strokes.length >= IMAGE_LIMITS.maxStrokesPerLayer) {
      throw new Error(`Layer stroke limit (${IMAGE_LIMITS.maxStrokesPerLayer}) reached.`);
    }
    target.strokes = [...target.strokes, cloneStroke(stroke)];
    this.#commit(`Draw (${stroke.tool})`);
    return target.id;
  }

  // --- Editable Objects ---

  registerOverlayAsset({ id, bytes, element, width, height }) {
    this.#assertLoaded();
    if (this.overlayAssets.size >= IMAGE_LIMITS.maxOverlayAssets) {
      throw new Error(`Overlay asset limit (${IMAGE_LIMITS.maxOverlayAssets}) reached.`);
    }
    if (bytes && bytes.length > IMAGE_LIMITS.maxOverlayAssetBytes) {
      throw new Error('Overlay image exceeds size limit.');
    }
    const assetId = id || `asset_${this.overlayAssets.size + 1}`;
    this.overlayAssets.set(assetId, { id: assetId, element, width, height });
    return assetId;
  }

  addObject(spec) {
    this.#assertLoaded();
    const totalObjects = this.layers.reduce(
      (sum, l) => sum + (l.objects?.length || 0),
      0,
    );
    if (totalObjects >= IMAGE_LIMITS.maxTotalObjects) {
      throw new Error(`Maximum object limit (${IMAGE_LIMITS.maxTotalObjects}) reached.`);
    }
    const obj = createImageObject(spec);
    const desiredLayerType =
      obj.type === 'text'
        ? 'text'
        : obj.type === 'image-overlay'
          ? 'image-overlay'
          : 'shape';

    let target = this.getActiveLayer();
    if (!target || target.type !== desiredLayerType) {
      target = this.layers.find((l) => l.type === desiredLayerType && !l.locked);
      if (!target) {
        const countCheck = validateLayerCount(this.layers);
        if (!countCheck.valid) {
          throw new Error(countCheck.error);
        }
        const label =
          desiredLayerType === 'text'
            ? 'Text Layer'
            : desiredLayerType === 'image-overlay'
              ? 'Overlay Layer'
              : 'Shapes Layer';
        target = createLayer({ name: label, type: desiredLayerType });
        this.layers = [...this.layers, target];
      }
      this.activeLayerId = target.id;
    }
    assertLayerEditable(target);
    target.objects = [...target.objects, obj];
    this.selectedObjectId = obj.id;
    this.#commit(`Add ${obj.type}`);
    return obj;
  }

  updateObject(objectId, patch, { commit = true } = {}) {
    this.#assertLoaded();
    for (const layer of this.layers) {
      const idx = (layer.objects || []).findIndex((o) => o.id === objectId);
      if (idx >= 0) {
        assertLayerEditable(layer);
        const updated = createImageObject({
          ...layer.objects[idx],
          ...patch,
          id: objectId,
        });
        const nextObjs = layer.objects.slice();
        nextObjs[idx] = updated;
        layer.objects = nextObjs;
        if (commit) {
          this.#commit(`Edit ${updated.type}`);
        }
        return updated;
      }
    }
    throw new Error('Object not found.');
  }

  duplicateObject(objectId) {
    this.#assertLoaded();
    for (const layer of this.layers) {
      const obj = (layer.objects || []).find((o) => o.id === objectId);
      if (obj) {
        assertLayerEditable(layer);
        const copy = duplicateImageObject(obj);
        layer.objects = [...layer.objects, copy];
        this.selectedObjectId = copy.id;
        this.#commit(`Duplicate ${obj.type}`);
        return copy;
      }
    }
    throw new Error('Object not found.');
  }

  deleteObject(objectId) {
    this.#assertLoaded();
    for (const layer of this.layers) {
      const idx = (layer.objects || []).findIndex((o) => o.id === objectId);
      if (idx >= 0) {
        assertLayerEditable(layer);
        layer.objects = layer.objects.filter((o) => o.id !== objectId);
        if (this.selectedObjectId === objectId) {
          this.selectedObjectId = null;
        }
        this.#commit('Delete object');
        return true;
      }
    }
    return false;
  }

  findObjectById(objectId) {
    for (const layer of this.layers) {
      const found = (layer.objects || []).find((o) => o.id === objectId);
      if (found) return { layer, object: found };
    }
    return null;
  }

  // --- Layers ---

  selectLayer(layerId) {
    this.#assertLoaded();
    if (this.layers.some((l) => l.id === layerId)) {
      this.activeLayerId = layerId;
    }
  }

  addLayer({ name, type = 'drawing' } = {}) {
    this.#assertLoaded();
    const check = validateLayerCount(this.layers);
    if (!check.valid) {
      throw new Error(check.error);
    }
    const layer = createLayer({
      name: name || `Layer ${this.layers.length + 1}`,
      type,
      rasterRgba:
        type === 'raster' ? new Uint8ClampedArray(this.width * this.height * 4) : null,
      rasterWidth: type === 'raster' ? this.width : 0,
      rasterHeight: type === 'raster' ? this.height : 0,
    });
    this.layers = [...this.layers, layer];
    this.activeLayerId = layer.id;
    this.#commit(`Add layer "${layer.name}"`);
    return layer;
  }

  renameLayer(layerId, name) {
    this.#assertLoaded();
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error('Layer not found.');
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('Layer name cannot be empty.');
    layer.name = trimmed;
    this.#commit(`Rename layer`);
  }

  duplicateLayer(layerId) {
    this.#assertLoaded();
    const check = validateLayerCount(this.layers);
    if (!check.valid) throw new Error(check.error);
    const idx = this.layers.findIndex((l) => l.id === layerId);
    if (idx < 0) throw new Error('Layer not found.');
    const copy = cloneLayer(this.layers[idx], { newId: true });
    const next = this.layers.slice();
    next.splice(idx + 1, 0, copy);
    this.layers = next;
    this.activeLayerId = copy.id;
    this.#commit(`Duplicate layer`);
    return copy;
  }

  reorderLayer(layerId, toIndex) {
    this.#assertLoaded();
    this.layers = reorderLayersList(this.layers, layerId, toIndex);
    this.#commit('Reorder layers');
  }

  setLayerVisibility(layerId, visible) {
    this.#assertLoaded();
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error('Layer not found.');
    layer.visible = Boolean(visible);
    this.#commit(layer.visible ? 'Show layer' : 'Hide layer');
  }

  setLayerLocked(layerId, locked) {
    this.#assertLoaded();
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error('Layer not found.');
    layer.locked = Boolean(locked);
    this.#commit(layer.locked ? 'Lock layer' : 'Unlock layer');
  }

  setLayerOpacity(layerId, opacity, { commit = true } = {}) {
    this.#assertLoaded();
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error('Layer not found.');
    layer.opacity = Math.max(0, Math.min(1, Number(opacity) || 0));
    if (commit) {
      this.#commit('Change layer opacity');
    }
  }

  deleteLayer(layerId) {
    this.#assertLoaded();
    if (this.layers.length <= 1) {
      throw new Error('Cannot delete the last remaining layer.');
    }
    const idx = this.layers.findIndex((l) => l.id === layerId);
    if (idx < 0) throw new Error('Layer not found.');
    const removed = this.layers[idx];
    this.layers = this.layers.filter((l) => l.id !== layerId);
    if (this.activeLayerId === layerId) {
      this.activeLayerId = this.layers[Math.max(0, idx - 1)].id;
    }
    this.#commit(`Delete layer "${removed.name}"`);
  }

  // --- Selection ---

  setSelectionRect(rect) {
    this.#assertLoaded();
    this.selectionMask = createRectSelectionMask(this.width, this.height, rect);
    return this.selectionMask;
  }

  setSelectionFreeform(points) {
    this.#assertLoaded();
    this.selectionMask = createFreeformSelectionMask(this.width, this.height, points);
    return this.selectionMask;
  }

  moveSelection(dx, dy) {
    this.#assertLoaded();
    this.selectionMask = moveSelectionMask(
      this.selectionMask,
      dx,
      dy,
      this.width,
      this.height,
    );
    return this.selectionMask;
  }

  invertSelection() {
    this.#assertLoaded();
    this.selectionMask = invertSelectionMask(this.selectionMask, this.width, this.height);
    return this.selectionMask;
  }

  clearSelection() {
    this.selectionMask = null;
  }

  deleteSelectedPixels() {
    this.#assertLoaded();
    if (!this.selectionMask) {
      throw new Error('No active selection.');
    }
    const layer = this.getActiveLayer();
    assertLayerEditable(layer);
    if (layer.type !== 'raster' || !layer.rasterRgba) {
      throw new Error('Pixel deletion requires an editable raster layer.');
    }
    layer.rasterRgba = deleteSelectedPixelsFromRgba(
      layer.rasterRgba,
      layer.rasterWidth,
      layer.rasterHeight,
      this.selectionMask,
    );
    this.#commit('Delete selected pixels');
  }

  copySelectionToNewLayer() {
    this.#assertLoaded();
    if (!this.selectionMask) {
      throw new Error('No active selection.');
    }
    const check = validateLayerCount(this.layers);
    if (!check.valid) {
      throw new Error(check.error);
    }
    const sourceLayer =
      this.layers.find(
        (l) => l.id === this.activeLayerId && l.type === 'raster' && l.rasterRgba,
      ) || this.layers.find((l) => l.type === 'raster' && l.rasterRgba);
    if (!sourceLayer) {
      throw new Error('No raster layer available to copy pixels from.');
    }
    const copiedRgba = copySelectedPixelsToRgba(
      sourceLayer.rasterRgba,
      sourceLayer.rasterWidth,
      sourceLayer.rasterHeight,
      this.selectionMask,
    );
    const newLayer = createLayer({
      name: `Selection copy`,
      type: 'raster',
      isBaseSource: false,
      rasterRgba: copiedRgba,
      rasterWidth: sourceLayer.rasterWidth,
      rasterHeight: sourceLayer.rasterHeight,
    });
    this.layers = [...this.layers, newLayer];
    this.activeLayerId = newLayer.id;
    this.#commit('Copy selection to layer');
    return newLayer;
  }

  // --- History & Lifecycle ---

  undo() {
    this.#assertLoaded();
    const snap = this.history.undo();
    if (!snap) return false;
    this.#restoreSnapshot(snap);
    return true;
  }

  redo() {
    this.#assertLoaded();
    const snap = this.history.redo();
    if (!snap) return false;
    this.#restoreSnapshot(snap);
    return true;
  }

  resetDocument() {
    this.#assertLoaded();
    const orig = this.originalSource;
    this.width = orig.width;
    this.height = orig.height;
    this.adjustments = { ...DEFAULT_ADJUSTMENTS };
    this.filters = [];
    this.selectionMask = null;
    this.selectedObjectId = null;
    const baseLayer = createLayer({
      id: 'layer_base',
      name: 'Background',
      type: 'raster',
      visible: true,
      locked: false,
      opacity: 1,
      isBaseSource: true,
      rasterRgba: new Uint8ClampedArray(orig.rgba),
      rasterWidth: orig.width,
      rasterHeight: orig.height,
    });
    const drawLayer = createLayer({
      id: 'layer_draw_1',
      name: 'Drawing 1',
      type: 'drawing',
      visible: true,
      locked: false,
      opacity: 1,
    });
    this.layers = [baseLayer, drawLayer];
    this.activeLayerId = baseLayer.id;
    this.#commit('Reset image');
  }

  markExported() {
    this.history.markExported();
  }

  close() {
    this.generation++;
    this.renderGeneration++;
    this.#releaseResources(true);
  }

  // --- Internals ---

  #assertLoaded() {
    if (!this.isLoaded) {
      throw new Error('No image document is loaded.');
    }
  }

  #commit(label) {
    this.history.push(label, this.#captureSnapshot());
  }

  #captureSnapshot() {
    return {
      width: this.width,
      height: this.height,
      adjustments: { ...this.adjustments },
      filters: this.filters.map((f) => ({ ...f })),
      activeLayerId: this.activeLayerId,
      selectedObjectId: this.selectedObjectId,
      layers: this.layers.map((l) => {
        const cloned = cloneLayer(l);
        // Share immutable base RGBA if identical to originalSource so history memory stays small
        if (
          l.isBaseSource &&
          this.originalSource &&
          l.rasterWidth === this.originalSource.width &&
          l.rasterHeight === this.originalSource.height &&
          buffersEqual(l.rasterRgba, this.originalSource.rgba)
        ) {
          cloned.rasterRgba = this.originalSource.rgba;
          cloned.rasterPatchBytes = 0;
        } else if (cloned.rasterRgba) {
          cloned.rasterPatchBytes = cloned.rasterRgba.byteLength;
        }
        return cloned;
      }),
    };
  }

  #restoreSnapshot(snap) {
    this.width = snap.width;
    this.height = snap.height;
    this.adjustments = { ...snap.adjustments };
    this.filters = snap.filters.map((f) => ({ ...f }));
    this.activeLayerId = snap.activeLayerId;
    this.selectedObjectId = snap.selectedObjectId;
    this.selectionMask = null;
    this.layers = snap.layers.map((l) => cloneLayer(l));
  }

  #releaseResources(resetFlag) {
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls.clear();
    this.overlayAssets.clear();
    this.layers = [];
    this.selectionMask = null;
    this.history.clear();
    if (resetFlag) {
      this.isLoaded = false;
      this.originalSource = null;
      this.fileName = '';
      this.width = 0;
      this.height = 0;
    }
  }

  async #decodeImageUrl(url) {
    if (typeof createImageBitmap === 'function') {
      const resp = await fetch(url);
      const blob = await resp.blob();
      return createImageBitmap(blob, { imageOrientation: 'none' });
    }
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  }

  #extractNormalizedRgba(decoded, orientation) {
    const rawW = decoded.width || decoded.naturalWidth;
    const rawH = decoded.height || decoded.naturalHeight;
    const dimCheck = validateImageDimensions(rawW, rawH);
    if (!dimCheck.valid) {
      throw new Error(dimCheck.error);
    }
    const swap = orientation >= 5 && orientation <= 8;
    const outW = swap ? rawH : rawW;
    const outH = swap ? rawW : rawH;

    const surface = createOffscreenSurface(outW, outH);
    const ctx = surface.getContext('2d');
    ctx.save();
    switch (orientation) {
      case 2:
        ctx.transform(-1, 0, 0, 1, outW, 0);
        break;
      case 3:
        ctx.transform(-1, 0, 0, -1, outW, outH);
        break;
      case 4:
        ctx.transform(1, 0, 0, -1, 0, outH);
        break;
      case 5:
        ctx.transform(0, 1, 1, 0, 0, 0);
        break;
      case 6:
        ctx.transform(0, 1, -1, 0, outW, 0);
        break;
      case 7:
        ctx.transform(0, -1, -1, 0, outW, outH);
        break;
      case 8:
        ctx.transform(0, -1, 1, 0, 0, outH);
        break;
      default:
        break;
    }
    ctx.drawImage(decoded, 0, 0, rawW, rawH);
    ctx.restore();

    const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, outW, outH).data);
    releaseSurface(surface);
    return { rgba, width: outW, height: outH };
  }
}

function buffersEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  if (a === b) return true;
  // Fast spot check + full check
  for (let i = 0; i < a.length; i += Math.max(1, Math.floor(a.length / 64))) {
    if (a[i] !== b[i]) return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
