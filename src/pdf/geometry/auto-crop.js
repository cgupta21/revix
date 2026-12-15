import { screenPointToPdf } from '../editor/coordinates.js';
import { constrainCropBox } from './boxes.js';
import { GEOMETRY_LIMITS } from './limits.js';

function sampleCornerBackground(data, width, height) {
  const coords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  for (const [cx, cy] of coords) {
    const idx = (cy * width + cx) * 4;
    rSum += data[idx];
    gSum += data[idx + 1];
    bSum += data[idx + 2];
  }
  return {
    r: Math.round(rSum / 4),
    g: Math.round(gSum / 4),
    b: Math.round(bSum / 4),
  };
}

export function detectWhitespaceBounds(
  rgbaData,
  {
    width,
    height,
    tolerance = GEOMETRY_LIMITS.defaultWhitespaceTolerance,
    paddingPx = 6,
  },
) {
  if (
    !rgbaData ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  ) {
    return { isBlank: true, pxRect: null };
  }

  const bg = sampleCornerBackground(rgbaData, width, height);
  const tol = Math.max(2, Math.min(120, Number(tolerance) || 18));

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      const alpha = rgbaData[idx + 3];
      if (alpha < 10) {
        continue;
      }
      const diff =
        Math.abs(rgbaData[idx] - bg.r) +
        Math.abs(rgbaData[idx + 1] - bg.g) +
        Math.abs(rgbaData[idx + 2] - bg.b);
      if (diff > tol * 3) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { isBlank: true, pxRect: null };
  }

  const pad = Math.max(0, Math.round(paddingPx));
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const right = Math.min(width, maxX + 1 + pad);
  const bottom = Math.min(height, maxY + 1 + pad);

  return {
    isBlank: false,
    pxRect: {
      left,
      top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    },
  };
}

function expandBoxWithOverlayBounds(box, contentObjects, annotations, paddingPt) {
  let minX = box ? box.x : Infinity;
  let minY = box ? box.y : Infinity;
  let maxX = box ? box.x + box.width : -Infinity;
  let maxY = box ? box.y + box.height : -Infinity;

  for (const obj of contentObjects || []) {
    minX = Math.min(minX, obj.x - paddingPt);
    minY = Math.min(minY, obj.y - paddingPt);
    maxX = Math.max(maxX, obj.x + obj.width + paddingPt);
    maxY = Math.max(maxY, obj.y + obj.height + paddingPt);
  }

  for (const ann of annotations || []) {
    if (ann.type === 'ink') {
      for (const pt of ann.points || []) {
        minX = Math.min(minX, pt.x - paddingPt);
        minY = Math.min(minY, pt.y - paddingPt);
        maxX = Math.max(maxX, pt.x + paddingPt);
        maxY = Math.max(maxY, pt.y + paddingPt);
      }
    } else if (ann.quads) {
      for (const q of ann.quads) {
        minX = Math.min(minX, q.x - paddingPt);
        minY = Math.min(minY, q.y - paddingPt);
        maxX = Math.max(maxX, q.x + q.width + paddingPt);
        maxY = Math.max(maxY, q.y + q.height + paddingPt);
      }
    } else if (ann.type === 'note') {
      minX = Math.min(minX, ann.x - 16 - paddingPt);
      minY = Math.min(minY, ann.y - 16 - paddingPt);
      maxX = Math.max(maxX, ann.x + 16 + paddingPt);
      maxY = Math.max(maxY, ann.y + 16 + paddingPt);
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    return null;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export async function detectPageWhitespaceCrop({
  engine,
  descriptor,
  boundsBox,
  contentObjects = [],
  annotations = [],
  tolerance = GEOMETRY_LIMITS.defaultWhitespaceTolerance,
  paddingPt = GEOMETRY_LIMITS.defaultCropPaddingPt,
}) {
  if (!engine || !descriptor) {
    return { isBlank: true, cropBox: null };
  }

  const maxSide = Math.max(boundsBox.width, boundsBox.height, 1);
  const scale = Math.min(1.5, GEOMETRY_LIMITS.autoCropMaxDimensionPx / maxSide);

  const canvas = document.createElement('canvas');
  try {
    const res = await engine.renderDescriptorPage(descriptor, canvas, {
      scale,
      previewRotation: 0,
    });
    if (!res || res.cancelled) {
      return { cancelled: true, isBlank: false, cropBox: null };
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    const dpr = res.dpr || 1;
    const paddingPx = paddingPt * scale * dpr;
    const detected = detectWhitespaceBounds(imgData.data, {
      width: canvas.width,
      height: canvas.height,
      tolerance,
      paddingPx,
    });

    let pdfBox = null;
    if (!detected.isBlank && detected.pxRect) {
      const pageMeta = {
        pageWidth: boundsBox.width,
        pageHeight: boundsBox.height,
        originX: boundsBox.x,
        originY: boundsBox.y,
        scale: scale * dpr,
        rotation: 0,
      };
      const p1 = screenPointToPdf(detected.pxRect.left, detected.pxRect.top, pageMeta);
      const p2 = screenPointToPdf(
        detected.pxRect.left + detected.pxRect.width,
        detected.pxRect.top + detected.pxRect.height,
        pageMeta,
      );
      pdfBox = {
        x: Math.min(p1.x, p2.x),
        y: Math.min(p1.y, p2.y),
        width: Math.abs(p2.x - p1.x),
        height: Math.abs(p2.y - p1.y),
      };
    }

    const combined = expandBoxWithOverlayBounds(
      pdfBox,
      contentObjects,
      annotations,
      paddingPt,
    );
    if (!combined) {
      return { isBlank: true, cropBox: null };
    }

    return {
      isBlank: false,
      cropBox: constrainCropBox(combined, boundsBox),
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
