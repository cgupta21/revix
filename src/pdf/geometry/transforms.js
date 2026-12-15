import { GeometryError, roundPt } from './boxes.js';
import { GEOMETRY_LIMITS } from './limits.js';

export const IDENTITY_TRANSFORM = Object.freeze({
  scaleX: 1,
  scaleY: 1,
  translateX: 0,
  translateY: 0,
});

export const ALIGNMENT_OPTIONS = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

function getAlignmentFactors(alignment) {
  const horiz = alignment.includes('left') ? 0 : alignment.includes('right') ? 1 : 0.5;
  const vert = alignment.includes('bottom') ? 0 : alignment.includes('top') ? 1 : 0.5;
  return { horiz, vert };
}

export function isIdentityTransform(m, epsilon = 1e-5) {
  if (!m) {
    return true;
  }
  return (
    Math.abs(m.scaleX - 1) <= epsilon &&
    Math.abs(m.scaleY - 1) <= epsilon &&
    Math.abs(m.translateX) <= epsilon &&
    Math.abs(m.translateY) <= epsilon
  );
}

export function computeResizeTransform(
  { sourceBox, targetWidth, targetHeight, scalingMode = 'fit', alignment = 'center' },
  limits = GEOMETRY_LIMITS,
) {
  const sw = Number(sourceBox?.width);
  const sh = Number(sourceBox?.height);
  const sx0 = Number(sourceBox?.x || 0);
  const sy0 = Number(sourceBox?.y || 0);
  const tw = Number(targetWidth);
  const th = Number(targetHeight);

  if (
    !Number.isFinite(sw) ||
    !Number.isFinite(sh) ||
    !Number.isFinite(tw) ||
    !Number.isFinite(th) ||
    sw <= 0 ||
    sh <= 0 ||
    tw < limits.minPageSizePt ||
    th < limits.minPageSizePt ||
    tw > limits.maxPageSizePt ||
    th > limits.maxPageSizePt
  ) {
    throw new GeometryError(
      'invalid_resize',
      'Invalid source or target page dimensions.',
    );
  }

  let scaleX = 1;
  let scaleY = 1;

  if (scalingMode === 'actual') {
    scaleX = 1;
    scaleY = 1;
  } else if (scalingMode === 'fit') {
    const s = Math.min(tw / sw, th / sh);
    scaleX = s;
    scaleY = s;
  } else if (scalingMode === 'fill') {
    const s = Math.max(tw / sw, th / sh);
    scaleX = s;
    scaleY = s;
  } else if (scalingMode === 'stretch') {
    scaleX = tw / sw;
    scaleY = th / sh;
  } else {
    throw new GeometryError('invalid_mode', `Unsupported scaling mode: ${scalingMode}`);
  }

  if (
    scaleX < limits.minTransformScale ||
    scaleY < limits.minTransformScale ||
    scaleX > limits.maxTransformScale ||
    scaleY > limits.maxTransformScale
  ) {
    throw new GeometryError(
      'scale_limit',
      `Scale factor must stay between ${limits.minTransformScale} and ${limits.maxTransformScale}.`,
    );
  }

  const scaledW = sw * scaleX;
  const scaledH = sh * scaleY;
  const { horiz, vert } = getAlignmentFactors(alignment);

  const targetLeft = (tw - scaledW) * horiz;
  const targetBottom = (th - scaledH) * vert;

  // Maps source point (x, y) -> (x * scaleX + translateX, y * scaleY + translateY)
  const translateX = targetLeft - sx0 * scaleX;
  const translateY = targetBottom - sy0 * scaleY;

  return {
    scaleX: roundPt(scaleX),
    scaleY: roundPt(scaleY),
    translateX: roundPt(translateX),
    translateY: roundPt(translateY),
    clipsContent: scaledW > tw + 0.1 || scaledH > th + 0.1,
    distortsContent: scalingMode === 'stretch' && Math.abs(scaleX - scaleY) > 0.001,
  };
}

export function composeTransforms(prev, next) {
  const a = prev || IDENTITY_TRANSFORM;
  const b = next || IDENTITY_TRANSFORM;
  return {
    scaleX: roundPt(a.scaleX * b.scaleX),
    scaleY: roundPt(a.scaleY * b.scaleY),
    translateX: roundPt(a.translateX * b.scaleX + b.translateX),
    translateY: roundPt(a.translateY * b.scaleY + b.translateY),
  };
}

export function transformPoint(pt, m) {
  if (!m || isIdentityTransform(m)) {
    return { x: pt.x, y: pt.y };
  }
  return {
    x: roundPt(pt.x * m.scaleX + m.translateX),
    y: roundPt(pt.y * m.scaleY + m.translateY),
  };
}

export function transformRect(rect, m) {
  if (!m || isIdentityTransform(m)) {
    return { ...rect };
  }
  return {
    x: roundPt(rect.x * m.scaleX + m.translateX),
    y: roundPt(rect.y * m.scaleY + m.translateY),
    width: roundPt(rect.width * Math.abs(m.scaleX)),
    height: roundPt(rect.height * Math.abs(m.scaleY)),
  };
}
