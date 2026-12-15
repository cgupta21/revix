import { IMAGE_LIMITS } from './limits.js';

export const DRAWING_TOOLS = Object.freeze(['brush', 'pencil', 'highlighter', 'eraser']);

let nextStrokeSeq = 1;

export function createStroke({
  id,
  tool = 'brush',
  color = '#ffc93c',
  width = 6,
  opacity = 1,
  points = [],
} = {}) {
  if (!DRAWING_TOOLS.includes(tool)) {
    throw new Error(`Unsupported drawing tool: ${tool}`);
  }
  const safeWidth = Math.max(1, Math.min(120, Number(width) || 6));
  const safeOpacity = Math.max(0.05, Math.min(1, Number(opacity) || 1));
  return {
    id: id || `strk_${nextStrokeSeq++}`,
    tool,
    color: String(color || '#ffc93c'),
    width: safeWidth,
    opacity: safeOpacity,
    points: (points || []).map((pt) => ({ x: Number(pt.x) || 0, y: Number(pt.y) || 0 })),
  };
}

export function appendStrokePoint(stroke, point, minDistance = 1.5) {
  if (!stroke || stroke.points.length >= IMAGE_LIMITS.maxDrawingPointsPerStroke) {
    return false;
  }
  const x = Number(point?.x);
  const y = Number(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return false;
  }
  const prev = stroke.points[stroke.points.length - 1];
  if (prev) {
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (dx * dx + dy * dy < minDistance * minDistance) {
      return false;
    }
  }
  stroke.points.push({ x, y });
  return true;
}

export function cloneStroke(stroke) {
  return {
    ...stroke,
    points: (stroke.points || []).map((pt) => ({ x: pt.x, y: pt.y })),
  };
}

export function drawStrokeOnContext(ctx, stroke, scale = 1) {
  if (!stroke || !stroke.points || stroke.points.length === 0) {
    return;
  }
  ctx.save();
  const isEraser = stroke.tool === 'eraser';
  const isHighlighter = stroke.tool === 'highlighter';
  const isPencil = stroke.tool === 'pencil';

  ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
  ctx.globalAlpha = isHighlighter
    ? Math.min(0.45, stroke.opacity * 0.45)
    : stroke.opacity;
  ctx.strokeStyle = isEraser ? '#000000' : stroke.color;
  ctx.fillStyle = isEraser ? '#000000' : stroke.color;
  ctx.lineWidth = Math.max(1, stroke.width * scale);
  ctx.lineCap = isHighlighter ? 'butt' : 'round';
  ctx.lineJoin = isPencil ? 'miter' : 'round';

  const pts = stroke.points;
  if (pts.length === 1) {
    const p = pts[0];
    ctx.beginPath();
    ctx.arc(p.x * scale, p.y * scale, (stroke.width * scale) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x * scale, pts[0].y * scale);
  if (isPencil || pts.length === 2) {
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * scale, pts[i].y * scale);
    }
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = ((pts[i].x + pts[i + 1].x) / 2) * scale;
      const midY = ((pts[i].y + pts[i + 1].y) / 2) * scale;
      ctx.quadraticCurveTo(pts[i].x * scale, pts[i].y * scale, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x * scale, last.y * scale);
  }
  ctx.stroke();
  ctx.restore();
}
