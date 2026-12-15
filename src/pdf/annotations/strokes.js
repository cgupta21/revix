import { ANNOTATION_LIMITS } from './limits.js';

function perpendicularDistance(pt, lineStart, lineEnd) {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(pt.x - lineStart.x, pt.y - lineStart.y);
  }
  const t = Math.max(
    0,
    Math.min(1, ((pt.x - lineStart.x) * dx + (pt.y - lineStart.y) * dy) / lenSq),
  );
  const projX = lineStart.x + t * dx;
  const projY = lineStart.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

function rdpSimplify(points, tolerance) {
  if (points.length <= 2) {
    return points;
  }
  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const dist = perpendicularDistance(points[i], first, last);
    if (dist > maxDist) {
      maxDist = dist;
      splitIdx = i;
    }
  }

  if (maxDist > tolerance) {
    const left = rdpSimplify(points.slice(0, splitIdx + 1), tolerance);
    const right = rdpSimplify(points.slice(splitIdx), tolerance);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

export function simplifyStrokePoints(
  points,
  tolerance = 0.6,
  maxPoints = ANNOTATION_LIMITS.maxPointsPerStroke,
) {
  const valid = (points || [])
    .filter((pt) => Number.isFinite(pt?.x) && Number.isFinite(pt?.y))
    .map((pt) => ({
      x: Math.round(pt.x * 100) / 100,
      y: Math.round(pt.y * 100) / 100,
    }));

  if (valid.length <= 2) {
    return valid;
  }

  let simplified = rdpSimplify(valid, tolerance);
  if (simplified.length > maxPoints) {
    const stride = Math.ceil(simplified.length / maxPoints);
    const bounded = [];
    for (let i = 0; i < simplified.length; i += stride) {
      bounded.push(simplified[i]);
    }
    const last = simplified[simplified.length - 1];
    if (bounded[bounded.length - 1] !== last) {
      bounded.push(last);
    }
    simplified = bounded.slice(0, maxPoints);
  }
  return simplified;
}

export function buildSmoothScreenPath(screenPoints) {
  if (!screenPoints || screenPoints.length === 0) {
    return '';
  }
  if (screenPoints.length === 1) {
    const p = screenPoints[0];
    return `M ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${(p.x + 0.1).toFixed(2)} ${p.y.toFixed(2)}`;
  }
  let d = `M ${screenPoints[0].x.toFixed(2)} ${screenPoints[0].y.toFixed(2)}`;
  for (let i = 1; i < screenPoints.length - 1; i++) {
    const midX = (screenPoints[i].x + screenPoints[i + 1].x) / 2;
    const midY = (screenPoints[i].y + screenPoints[i + 1].y) / 2;
    d += ` Q ${screenPoints[i].x.toFixed(2)} ${screenPoints[i].y.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
  }
  const last = screenPoints[screenPoints.length - 1];
  d += ` L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return d;
}

export function hitTestStroke(annotation, pdfPoint, tolerancePt = 8) {
  if (!annotation || annotation.type !== 'ink' || !annotation.points?.length) {
    return false;
  }
  const threshold = tolerancePt + (annotation.strokeWidth || 2) / 2;
  const pts = annotation.points;
  if (pts.length === 1) {
    return Math.hypot(pdfPoint.x - pts[0].x, pdfPoint.y - pts[0].y) <= threshold;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    if (perpendicularDistance(pdfPoint, pts[i], pts[i + 1]) <= threshold) {
      return true;
    }
  }
  return false;
}
