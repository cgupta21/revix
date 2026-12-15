import { IMAGE_LIMITS } from './limits.js';

export function createRectSelectionMask(docWidth, docHeight, rect) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(docWidth, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(docHeight, Math.ceil(rect.y + rect.height));
  const width = Math.max(0, x1 - x0);
  const height = Math.max(0, y1 - y0);

  if (width === 0 || height === 0) {
    return null;
  }
  const pixels = width * height;
  if (pixels > IMAGE_LIMITS.maxSelectionMaskPixels) {
    throw new Error('Selection mask exceeds memory limit.');
  }

  const data = new Uint8Array(pixels);
  data.fill(255);
  return { kind: 'rect', x: x0, y: y0, width, height, data };
}

export function createFreeformSelectionMask(docWidth, docHeight, points) {
  if (!Array.isArray(points) || points.length < 3) {
    return null;
  }
  let minX = docWidth;
  let minY = docHeight;
  let maxX = 0;
  let maxY = 0;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(docWidth, Math.ceil(maxX));
  const y1 = Math.min(docHeight, Math.ceil(maxY));
  const width = Math.max(0, x1 - x0);
  const height = Math.max(0, y1 - y0);
  if (width === 0 || height === 0) {
    return null;
  }
  if (width * height > IMAGE_LIMITS.maxSelectionMaskPixels) {
    throw new Error('Selection mask exceeds memory limit.');
  }

  const data = new Uint8Array(width * height);
  // Scanline polygon fill
  for (let py = y0; py < y1; py++) {
    const sampleY = py + 0.5;
    const intersections = [];
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const pi = points[i];
      const pj = points[j];
      if (pi.y > sampleY !== pj.y > sampleY) {
        const ix = ((pj.x - pi.x) * (sampleY - pi.y)) / (pj.y - pi.y) + pi.x;
        intersections.push(ix);
      }
    }
    intersections.sort((a, b) => a - b);
    const rowOffset = (py - y0) * width;
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const startX = Math.max(x0, Math.floor(intersections[k]));
      const endX = Math.min(x1, Math.ceil(intersections[k + 1]));
      for (let px = startX; px < endX; px++) {
        data[rowOffset + (px - x0)] = 255;
      }
    }
  }

  return { kind: 'freeform', x: x0, y: y0, width, height, data };
}

export function moveSelectionMask(mask, dx, dy, docWidth, docHeight) {
  if (!mask) {
    return null;
  }
  const nextX = Math.max(
    -mask.width + 1,
    Math.min(docWidth - 1, Math.round(mask.x + dx)),
  );
  const nextY = Math.max(
    -mask.height + 1,
    Math.min(docHeight - 1, Math.round(mask.y + dy)),
  );
  return {
    ...mask,
    x: nextX,
    y: nextY,
  };
}

export function invertSelectionMask(mask, docWidth, docHeight) {
  const totalPixels = docWidth * docHeight;
  if (totalPixels > IMAGE_LIMITS.maxSelectionMaskPixels) {
    throw new Error('Inverted selection mask exceeds memory limit.');
  }
  const data = new Uint8Array(totalPixels);
  data.fill(255);
  if (mask) {
    for (let my = 0; my < mask.height; my++) {
      const dy = mask.y + my;
      if (dy < 0 || dy >= docHeight) continue;
      for (let mx = 0; mx < mask.width; mx++) {
        const dx = mask.x + mx;
        if (dx < 0 || dx >= docWidth) continue;
        if (mask.data[my * mask.width + mx] > 0) {
          data[dy * docWidth + dx] = 0;
        }
      }
    }
  }
  return { kind: 'inverted', x: 0, y: 0, width: docWidth, height: docHeight, data };
}

export function isPointInSelectionMask(mask, x, y) {
  if (!mask) return false;
  const mx = Math.floor(x) - mask.x;
  const my = Math.floor(y) - mask.y;
  if (mx < 0 || my < 0 || mx >= mask.width || my >= mask.height) {
    return false;
  }
  return mask.data[my * mask.width + mx] > 0;
}

export function deleteSelectedPixelsFromRgba(rgba, docWidth, docHeight, mask) {
  if (!mask || !(rgba instanceof Uint8ClampedArray)) {
    return null;
  }
  const next = new Uint8ClampedArray(rgba);
  for (let my = 0; my < mask.height; my++) {
    const dy = mask.y + my;
    if (dy < 0 || dy >= docHeight) continue;
    for (let mx = 0; mx < mask.width; mx++) {
      const dx = mask.x + mx;
      if (dx < 0 || dx >= docWidth) continue;
      if (mask.data[my * mask.width + mx] > 0) {
        const idx = (dy * docWidth + dx) * 4;
        next[idx] = 0;
        next[idx + 1] = 0;
        next[idx + 2] = 0;
        next[idx + 3] = 0;
      }
    }
  }
  return next;
}

export function copySelectedPixelsToRgba(rgba, docWidth, docHeight, mask) {
  if (!mask || !(rgba instanceof Uint8ClampedArray)) {
    return null;
  }
  const out = new Uint8ClampedArray(docWidth * docHeight * 4);
  for (let my = 0; my < mask.height; my++) {
    const dy = mask.y + my;
    if (dy < 0 || dy >= docHeight) continue;
    for (let mx = 0; mx < mask.width; mx++) {
      const dx = mask.x + mx;
      if (dx < 0 || dx >= docWidth) continue;
      if (mask.data[my * mask.width + mx] > 0) {
        const idx = (dy * docWidth + dx) * 4;
        out[idx] = rgba[idx];
        out[idx + 1] = rgba[idx + 1];
        out[idx + 2] = rgba[idx + 2];
        out[idx + 3] = rgba[idx + 3];
      }
    }
  }
  return out;
}
