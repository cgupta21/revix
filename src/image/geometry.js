import { IMAGE_LIMITS, validateImageDimensions } from './limits.js';

export const ASPECT_PRESETS = Object.freeze({
  free: { label: 'Free', ratio: null },
  original: { label: 'Original', ratio: 'original' },
  '1:1': { label: '1:1', ratio: 1 },
  '4:3': { label: '4:3', ratio: 4 / 3 },
  '3:2': { label: '3:2', ratio: 3 / 2 },
  '16:9': { label: '16:9', ratio: 16 / 9 },
  '9:16': { label: '9:16', ratio: 9 / 16 },
  custom: { label: 'Custom', ratio: 'custom' },
});

export function resolveAspectRatio(
  preset,
  originalWidth,
  originalHeight,
  customRatio = null,
) {
  if (!preset || preset === 'free') {
    return null;
  }
  if (preset === 'original') {
    return originalWidth > 0 && originalHeight > 0
      ? originalWidth / originalHeight
      : null;
  }
  if (preset === 'custom') {
    const parsed = Number(customRatio);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  const entry = ASPECT_PRESETS[preset];
  return entry && typeof entry.ratio === 'number' ? entry.ratio : null;
}

export function clampCropRect(
  rect,
  docWidth,
  docHeight,
  aspectRatio = null,
  anchor = 'se',
) {
  const maxW = Math.max(1, Math.floor(docWidth));
  const maxH = Math.max(1, Math.floor(docHeight));
  let x = Math.round(Number(rect?.x) || 0);
  let y = Math.round(Number(rect?.y) || 0);
  let width = Math.max(1, Math.round(Number(rect?.width) || maxW));
  let height = Math.max(1, Math.round(Number(rect?.height) || maxH));

  x = Math.max(0, Math.min(maxW - 1, x));
  y = Math.max(0, Math.min(maxH - 1, y));
  width = Math.max(1, Math.min(maxW - x, width));
  height = Math.max(1, Math.min(maxH - y, height));

  if (aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    if (anchor === 'n' || anchor === 's') {
      width = Math.max(1, Math.round(height * aspectRatio));
      if (x + width > maxW) {
        width = maxW - x;
        height = Math.max(1, Math.round(width / aspectRatio));
      }
    } else {
      height = Math.max(1, Math.round(width / aspectRatio));
      if (y + height > maxH) {
        height = maxH - y;
        width = Math.max(1, Math.round(height * aspectRatio));
      }
    }
  }

  return { x, y, width, height };
}

export function computeCropHandles(cropRect) {
  const { x, y, width, height } = cropRect;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const right = x + width;
  const bottom = y + height;
  return [
    { id: 'nw', x, y },
    { id: 'n', x: cx, y },
    { id: 'ne', x: right, y },
    { id: 'e', x: right, y: cy },
    { id: 'se', x: right, y: bottom },
    { id: 's', x: cx, y: bottom },
    { id: 'sw', x, y: bottom },
    { id: 'w', x, y: cy },
  ];
}

export function computeResizeDimensions({
  currentWidth,
  currentHeight,
  unit = 'pixels',
  width,
  height,
  percent,
  lockAspect = true,
  changedField = 'width',
}) {
  const cw = Math.max(1, Math.round(currentWidth));
  const ch = Math.max(1, Math.round(currentHeight));
  const aspect = cw / ch;
  let nextW = cw;
  let nextH = ch;

  if (unit === 'percent') {
    const pct = Number(percent);
    if (!Number.isFinite(pct) || pct <= 0) {
      return { valid: false, error: 'Percentage must be a positive number.' };
    }
    nextW = Math.max(1, Math.round((cw * pct) / 100));
    nextH = Math.max(1, Math.round((ch * pct) / 100));
  } else {
    const reqW = Number(width);
    const reqH = Number(height);
    if (lockAspect) {
      if (changedField === 'height' && Number.isFinite(reqH) && reqH > 0) {
        nextH = Math.max(1, Math.round(reqH));
        nextW = Math.max(1, Math.round(nextH * aspect));
      } else if (Number.isFinite(reqW) && reqW > 0) {
        nextW = Math.max(1, Math.round(reqW));
        nextH = Math.max(1, Math.round(nextW / aspect));
      } else {
        return { valid: false, error: 'Width and height must be positive integers.' };
      }
    } else {
      if (!Number.isFinite(reqW) || reqW <= 0 || !Number.isFinite(reqH) || reqH <= 0) {
        return { valid: false, error: 'Width and height must be positive integers.' };
      }
      nextW = Math.max(1, Math.round(reqW));
      nextH = Math.max(1, Math.round(reqH));
    }
  }

  const check = validateImageDimensions(nextW, nextH, IMAGE_LIMITS);
  if (!check.valid) {
    return check;
  }
  return { valid: true, width: nextW, height: nextH };
}

export function computeRotatedBoundingBox(width, height, angleDeg) {
  const rad = (Number(angleDeg) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = Math.max(1, Math.round(width * cos + height * sin));
  const h = Math.max(1, Math.round(width * sin + height * cos));
  return { width: w, height: h };
}

export function clientToDocumentPoint(clientX, clientY, stageRect, zoomPercent) {
  const scale = Math.max(0.01, zoomPercent / 100);
  return {
    x: (clientX - stageRect.left) / scale,
    y: (clientY - stageRect.top) / scale,
  };
}

export function documentToClientPoint(docX, docY, stageRect, zoomPercent) {
  const scale = Math.max(0.01, zoomPercent / 100);
  return {
    x: stageRect.left + docX * scale,
    y: stageRect.top + docY * scale,
  };
}

export function computeFitZoomPercent(
  docWidth,
  docHeight,
  viewportWidth,
  viewportHeight,
) {
  const availW = Math.max(120, viewportWidth - 32);
  const availH = Math.max(120, viewportHeight - 32);
  const scale = Math.min(availW / Math.max(1, docWidth), availH / Math.max(1, docHeight));
  const pct = Math.round(scale * 100);
  return Math.max(
    IMAGE_LIMITS.minZoomPercent,
    Math.min(IMAGE_LIMITS.maxZoomPercent, pct),
  );
}

export function transformObjectsForCrop(objects, cropRect) {
  return (objects || []).map((obj) => ({
    ...obj,
    x: obj.x - cropRect.x,
    y: obj.y - cropRect.y,
  }));
}

export function transformStrokesForCrop(strokes, cropRect) {
  return (strokes || []).map((stroke) => ({
    ...stroke,
    points: (stroke.points || []).map((pt) => ({
      x: pt.x - cropRect.x,
      y: pt.y - cropRect.y,
    })),
  }));
}

export function transformObjectsForScale(objects, scaleX, scaleY) {
  const uniform = (scaleX + scaleY) / 2;
  return (objects || []).map((obj) => ({
    ...obj,
    x: obj.x * scaleX,
    y: obj.y * scaleY,
    width: obj.width * scaleX,
    height: obj.height * scaleY,
    fontSize: obj.fontSize
      ? Math.max(6, Math.round(obj.fontSize * uniform))
      : obj.fontSize,
    strokeWidth: obj.strokeWidth
      ? Math.max(1, obj.strokeWidth * uniform)
      : obj.strokeWidth,
  }));
}

export function transformStrokesForScale(strokes, scaleX, scaleY) {
  const uniform = (scaleX + scaleY) / 2;
  return (strokes || []).map((stroke) => ({
    ...stroke,
    width: Math.max(1, stroke.width * uniform),
    points: (stroke.points || []).map((pt) => ({
      x: pt.x * scaleX,
      y: pt.y * scaleY,
    })),
  }));
}

export function transformObjectsForRotate90(objects, docWidth, docHeight, direction) {
  const right = direction === 'right';
  return (objects || []).map((obj) => {
    const cx = obj.x + obj.width / 2;
    const cy = obj.y + obj.height / 2;
    const nextCx = right ? docHeight - cy : cy;
    const nextCy = right ? cx : docWidth - cx;
    return {
      ...obj,
      x: nextCx - obj.width / 2,
      y: nextCy - obj.height / 2,
      rotation: ((obj.rotation || 0) + (right ? 90 : -90) + 360) % 360,
    };
  });
}

export function transformStrokesForRotate90(strokes, docWidth, docHeight, direction) {
  const right = direction === 'right';
  return (strokes || []).map((stroke) => ({
    ...stroke,
    points: (stroke.points || []).map((pt) => ({
      x: right ? docHeight - pt.y : pt.y,
      y: right ? pt.x : docWidth - pt.x,
    })),
  }));
}

export function transformObjectsForFlip(objects, docWidth, docHeight, axis) {
  const horiz = axis === 'horizontal';
  return (objects || []).map((obj) => ({
    ...obj,
    x: horiz ? docWidth - (obj.x + obj.width) : obj.x,
    y: horiz ? obj.y : docHeight - (obj.y + obj.height),
    rotation: obj.rotation ? (360 - obj.rotation) % 360 : 0,
  }));
}

export function transformStrokesForFlip(strokes, docWidth, docHeight, axis) {
  const horiz = axis === 'horizontal';
  return (strokes || []).map((stroke) => ({
    ...stroke,
    points: (stroke.points || []).map((pt) => ({
      x: horiz ? docWidth - pt.x : pt.x,
      y: horiz ? pt.y : docHeight - pt.y,
    })),
  }));
}

export function transformObjectsForArbitraryRotate(
  objects,
  oldW,
  oldH,
  newW,
  newH,
  angleDeg,
) {
  const rad = (Number(angleDeg) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ocx = oldW / 2;
  const ocy = oldH / 2;
  const ncx = newW / 2;
  const ncy = newH / 2;
  return (objects || []).map((obj) => {
    const cx = obj.x + obj.width / 2 - ocx;
    const cy = obj.y + obj.height / 2 - ocy;
    const rx = cx * cos - cy * sin + ncx;
    const ry = cx * sin + cy * cos + ncy;
    return {
      ...obj,
      x: rx - obj.width / 2,
      y: ry - obj.height / 2,
      rotation: ((obj.rotation || 0) + angleDeg + 360) % 360,
    };
  });
}

export function transformStrokesForArbitraryRotate(
  strokes,
  oldW,
  oldH,
  newW,
  newH,
  angleDeg,
) {
  const rad = (Number(angleDeg) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ocx = oldW / 2;
  const ocy = oldH / 2;
  const ncx = newW / 2;
  const ncy = newH / 2;
  return (strokes || []).map((stroke) => ({
    ...stroke,
    points: (stroke.points || []).map((pt) => {
      const dx = pt.x - ocx;
      const dy = pt.y - ocy;
      return {
        x: dx * cos - dy * sin + ncx,
        y: dx * sin + dy * cos + ncy,
      };
    }),
  }));
}
