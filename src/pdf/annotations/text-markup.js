import { screenPointToPdf } from '../editor/coordinates.js';

export function mergeLineRects(rects, yTolerance = 3, xGapTolerance = 3) {
  if (!rects || !rects.length) {
    return [];
  }
  const sorted = rects
    .filter((r) => r.width > 0.5 && r.height > 0.5)
    .slice()
    .sort((a, b) => a.top - b.top || a.left - b.left);

  const merged = [];
  for (const rect of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - rect.top) <= yTolerance &&
      Math.abs(prev.height - rect.height) <= yTolerance + 2 &&
      rect.left <= prev.left + prev.width + xGapTolerance
    ) {
      const right = Math.max(prev.left + prev.width, rect.left + rect.width);
      const bottom = Math.max(prev.top + prev.height, rect.top + rect.height);
      prev.left = Math.min(prev.left, rect.left);
      prev.top = Math.min(prev.top, rect.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      merged.push({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
    }
  }
  return merged;
}

export function clientRectsToPdfQuads(clientRects, containerRect, pageMeta) {
  if (!clientRects || !clientRects.length || !pageMeta) {
    return [];
  }
  const localRects = [];
  for (const r of clientRects) {
    localRects.push({
      left: r.left - containerRect.left,
      top: r.top - containerRect.top,
      width: r.width,
      height: r.height,
    });
  }
  const merged = mergeLineRects(localRects);
  const originX = pageMeta.originX || 0;
  const originY = pageMeta.originY || 0;

  return merged.map((r) => {
    const p1 = screenPointToPdf(r.left, r.top, pageMeta);
    const p2 = screenPointToPdf(r.left + r.width, r.top + r.height, pageMeta);
    const minX = Math.min(p1.x, p2.x) - originX;
    const minY = Math.min(p1.y, p2.y) - originY;
    const width = Math.abs(p2.x - p1.x);
    const height = Math.abs(p2.y - p1.y);
    return {
      x: Math.round(minX * 100) / 100,
      y: Math.round(minY * 100) / 100,
      width: Math.round(width * 100) / 100,
      height: Math.round(height * 100) / 100,
    };
  });
}

export function isPointInQuads(quads, pdfPoint, padding = 2) {
  return (quads || []).some(
    (q) =>
      pdfPoint.x >= q.x - padding &&
      pdfPoint.x <= q.x + q.width + padding &&
      pdfPoint.y >= q.y - padding &&
      pdfPoint.y <= q.y + q.height + padding,
  );
}
