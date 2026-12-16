import { mapPreprocessedBoxToSource } from './results.js';

/**
 * Computes the 6-element PDF.js-compatible affine transform [a, b, c, d, e, f]
 * mapping PDF user space (bottom-left origin, Y-up, pt) to viewport/image pixel space
 * (top-left origin, Y-down, px).
 */
export function computeViewportMatrix({
  viewBox = [0, 0, 612, 792],
  scale = 1,
  rotation = 0,
} = {}) {
  const [vx0, vy0, vx1, vy1] = viewBox;
  const pageW = Math.max(1, vx1 - vx0);
  const pageH = Math.max(1, vy1 - vy0);
  const rot = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
  const s = Math.max(0.01, Number(scale) || 1);

  if (rot === 90) {
    return {
      width: Math.round(pageH * s),
      height: Math.round(pageW * s),
      transform: [0, s, s, 0, -vy0 * s, -vx0 * s],
      viewBox: [vx0, vy0, vx1, vy1],
      scale: s,
      rotation: rot,
    };
  }
  if (rot === 180) {
    return {
      width: Math.round(pageW * s),
      height: Math.round(pageH * s),
      transform: [-s, 0, 0, s, vx1 * s, -vy0 * s],
      viewBox: [vx0, vy0, vx1, vy1],
      scale: s,
      rotation: rot,
    };
  }
  if (rot === 270) {
    return {
      width: Math.round(pageH * s),
      height: Math.round(pageW * s),
      transform: [0, -s, -s, 0, vy1 * s, vx1 * s],
      viewBox: [vx0, vy0, vx1, vy1],
      scale: s,
      rotation: rot,
    };
  }
  return {
    width: Math.round(pageW * s),
    height: Math.round(pageH * s),
    transform: [s, 0, 0, -s, -vx0 * s, vy1 * s],
    viewBox: [vx0, vy0, vx1, vy1],
    scale: s,
    rotation: 0,
  };
}

export function invertAffineMatrix(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) {
    throw new Error('Non-invertible PDF viewport transform.');
  }
  return [
    d / det,
    -b / det,
    -c / det,
    a / det,
    (c * f - d * e) / det,
    (b * e - a * f) / det,
  ];
}

export function applyAffineMatrix(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

/**
 * Maps an image-space bounding box { x0, y0, x1, y1 } (optionally from preprocessed space)
 * into unrotated PDF user-space coordinates and text-layer placement metrics.
 */
export function mapImageBoxToPdfSpace(bbox, viewportMeta, preprocessTransform = null) {
  const sourceBox = preprocessTransform
    ? mapPreprocessedBoxToSource(bbox, preprocessTransform)
    : {
        x0: Number(bbox?.x0) || 0,
        y0: Number(bbox?.y0) || 0,
        x1: Number(bbox?.x1) || 0,
        y1: Number(bbox?.y1) || 0,
      };

  const m = viewportMeta?.transform || [1, 0, 0, -1, 0, 792];
  const inv = invertAffineMatrix(m);

  const corners = [
    applyAffineMatrix(inv, sourceBox.x0, sourceBox.y0),
    applyAffineMatrix(inv, sourceBox.x1, sourceBox.y0),
    applyAffineMatrix(inv, sourceBox.x0, sourceBox.y1),
    applyAffineMatrix(inv, sourceBox.x1, sourceBox.y1),
  ];

  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  // Horizontal left->right direction in image space (1, 0) mapped into PDF user space
  const dirX = inv[0];
  const dirY = inv[1];
  const angleDeg = Number(((Math.atan2(dirY, dirX) * 180) / Math.PI).toFixed(4));

  // Baseline sits slightly above bottom of the OCR word bounding box (approx 15% ascender/descender ratio)
  const imgH = Math.max(1, sourceBox.y1 - sourceBox.y0);
  const baselineImgY = sourceBox.y1 - imgH * 0.15;
  const baselinePdf = applyAffineMatrix(inv, sourceBox.x0, baselineImgY);

  const leftTop = applyAffineMatrix(inv, sourceBox.x0, sourceBox.y0);
  const rightTop = applyAffineMatrix(inv, sourceBox.x1, sourceBox.y0);
  const leftBot = applyAffineMatrix(inv, sourceBox.x0, sourceBox.y1);
  const boxWidthPt = Math.hypot(rightTop.x - leftTop.x, rightTop.y - leftTop.y);
  const boxHeightPt = Math.hypot(leftBot.x - leftTop.x, leftBot.y - leftTop.y);

  return {
    minX,
    minY,
    maxX,
    maxY,
    baselineX: baselinePdf.x,
    baselineY: baselinePdf.y,
    boxWidthPt,
    boxHeightPt,
    angleDeg,
    sourceBox,
  };
}

/**
 * Maps a PDF user-space bounding box { minX, minY, maxX, maxY } to viewport/image coordinates.
 */
export function mapPdfBoxToImageSpace(pdfBox, viewportMeta) {
  const m = viewportMeta?.transform || [1, 0, 0, -1, 0, 792];
  const corners = [
    applyAffineMatrix(m, pdfBox.minX, pdfBox.minY),
    applyAffineMatrix(m, pdfBox.maxX, pdfBox.minY),
    applyAffineMatrix(m, pdfBox.minX, pdfBox.maxY),
    applyAffineMatrix(m, pdfBox.maxX, pdfBox.maxY),
  ];
  return {
    x0: Math.min(...corners.map((p) => p.x)),
    y0: Math.min(...corners.map((p) => p.y)),
    x1: Math.max(...corners.map((p) => p.x)),
    y1: Math.max(...corners.map((p) => p.y)),
  };
}
