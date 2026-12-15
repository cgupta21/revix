import { cloneStroke } from './drawing.js';
import { IMAGE_LIMITS } from './limits.js';
import { cloneImageObject } from './objects.js';

export const LAYER_TYPES = Object.freeze([
  'raster',
  'drawing',
  'text',
  'shape',
  'image-overlay',
]);

let nextLayerSeq = 1;

export function createLayer({
  id,
  name,
  type = 'raster',
  visible = true,
  locked = false,
  opacity = 1,
  isBaseSource = false,
  rasterRgba = null,
  rasterWidth = 0,
  rasterHeight = 0,
  strokes = [],
  objects = [],
} = {}) {
  if (!LAYER_TYPES.includes(type)) {
    throw new Error(`Unsupported layer type: ${type}`);
  }
  return {
    id: id || `lyr_${nextLayerSeq++}`,
    name: String(name || `${type} layer`),
    type,
    visible: Boolean(visible),
    locked: Boolean(locked),
    opacity: Math.max(0, Math.min(1, Number(opacity ?? 1))),
    isBaseSource: Boolean(isBaseSource),
    rasterRgba: rasterRgba ? new Uint8ClampedArray(rasterRgba) : null,
    rasterWidth: Number(rasterWidth) || 0,
    rasterHeight: Number(rasterHeight) || 0,
    strokes: (strokes || []).map(cloneStroke),
    objects: (objects || []).map(cloneImageObject),
  };
}

export function cloneLayer(layer, { newId = false } = {}) {
  if (!layer) return null;
  return {
    id: newId ? `lyr_${nextLayerSeq++}` : layer.id,
    name: newId ? `${layer.name} copy` : layer.name,
    type: layer.type,
    visible: layer.visible,
    locked: layer.locked,
    opacity: layer.opacity,
    isBaseSource: newId ? false : layer.isBaseSource,
    rasterRgba: layer.rasterRgba ? new Uint8ClampedArray(layer.rasterRgba) : null,
    rasterWidth: layer.rasterWidth,
    rasterHeight: layer.rasterHeight,
    strokes: (layer.strokes || []).map(cloneStroke),
    objects: (layer.objects || []).map(cloneImageObject),
  };
}

export function validateLayerCount(layers) {
  if (layers.length >= IMAGE_LIMITS.maxLayers) {
    return {
      valid: false,
      error: `Maximum layer limit (${IMAGE_LIMITS.maxLayers}) reached.`,
    };
  }
  return { valid: true };
}

export function assertLayerEditable(layer) {
  if (!layer) {
    throw new Error('No active layer selected.');
  }
  if (layer.locked) {
    throw new Error(`Layer "${layer.name}" is locked.`);
  }
  return layer;
}

export function reorderLayersList(layers, layerId, toIndex) {
  const fromIndex = layers.findIndex((l) => l.id === layerId);
  if (fromIndex < 0) {
    throw new Error('Layer not found.');
  }
  const boundedTo = Math.max(0, Math.min(layers.length - 1, Math.floor(toIndex)));
  if (fromIndex === boundedTo) {
    return layers.slice();
  }
  const next = layers.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(boundedTo, 0, moved);
  return next;
}
