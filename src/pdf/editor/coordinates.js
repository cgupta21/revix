import { normalizeRotation } from '../limits.js';

/**
 * Maps unrotated PDF-space bounding boxes { x, y, width, height }
 * (where x, y is bottom-left relative to MediaBox origin)
 * to/from browser CSS viewport coordinates at any zoom and rotation.
 */
export function pdfPointToScreen(
  pdfX,
  pdfY,
  { pageWidth, pageHeight, originX = 0, originY = 0, scale = 1, rotation = 0 },
) {
  const localX = pdfX - originX;
  const localY = pdfY - originY;
  const rot = normalizeRotation(rotation);

  if (rot === 0) {
    return {
      x: localX * scale,
      y: (pageHeight - localY) * scale,
    };
  }
  if (rot === 90) {
    return {
      x: localY * scale,
      y: localX * scale,
    };
  }
  if (rot === 180) {
    return {
      x: (pageWidth - localX) * scale,
      y: localY * scale,
    };
  }
  return {
    x: (pageHeight - localY) * scale,
    y: (pageWidth - localX) * scale,
  };
}

export function screenPointToPdf(
  screenX,
  screenY,
  { pageWidth, pageHeight, originX = 0, originY = 0, scale = 1, rotation = 0 },
) {
  const s = Math.max(0.01, scale);
  const sx = screenX / s;
  const sy = screenY / s;
  const rot = normalizeRotation(rotation);

  if (rot === 0) {
    return { x: originX + sx, y: originY + (pageHeight - sy) };
  }
  if (rot === 90) {
    return { x: originX + sy, y: originY + sx };
  }
  if (rot === 180) {
    return { x: originX + (pageWidth - sx), y: originY + sy };
  }
  return { x: originX + (pageWidth - sy), y: originY + (pageHeight - sx) };
}

export function pdfRectToScreen(rect, pageMeta) {
  const originX = pageMeta.originX || 0;
  const originY = pageMeta.originY || 0;
  const bl = pdfPointToScreen(originX + rect.x, originY + rect.y, pageMeta);
  const tr = pdfPointToScreen(
    originX + rect.x + rect.width,
    originY + rect.y + rect.height,
    pageMeta,
  );
  const left = Math.min(bl.x, tr.x);
  const top = Math.min(bl.y, tr.y);
  const width = Math.abs(tr.x - bl.x);
  const height = Math.abs(tr.y - bl.y);
  return { left, top, width, height };
}

export function screenDeltaToPdfDelta(dxScreen, dyScreen, { scale = 1, rotation = 0 }) {
  const s = Math.max(0.01, scale);
  const dx = dxScreen / s;
  const dy = dyScreen / s;
  const rot = normalizeRotation(rotation);

  if (rot === 0) {
    return { dx, dy: -dy };
  }
  if (rot === 90) {
    return { dx: dy, dy: dx };
  }
  if (rot === 180) {
    return { dx: -dx, dy };
  }
  return { dx: -dy, dy: -dx };
}

export function getRotatedViewportSize({
  pageWidth,
  pageHeight,
  scale = 1,
  rotation = 0,
}) {
  const swapped = normalizeRotation(rotation) % 180 !== 0;
  return {
    width: Math.round((swapped ? pageHeight : pageWidth) * scale),
    height: Math.round((swapped ? pageWidth : pageHeight) * scale),
  };
}
