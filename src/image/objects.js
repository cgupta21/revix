export const LOCAL_FONT_FAMILIES = Object.freeze([
  'system-ui, -apple-system, sans-serif',
  'Georgia, serif',
  '"Courier New", monospace',
  'Arial, sans-serif',
]);

export const SHAPE_KINDS = Object.freeze([
  'rect',
  'rounded-rect',
  'ellipse',
  'line',
  'arrow',
]);

let nextObjectSeq = 1;

export function createImageObject(spec = {}) {
  const id = spec.id || `obj_${nextObjectSeq++}`;
  const base = {
    id,
    type: spec.type || 'shape',
    x: Number(spec.x) || 0,
    y: Number(spec.y) || 0,
    width: Math.max(4, Number(spec.width) || 120),
    height: Math.max(4, Number(spec.height) || 60),
    rotation: (((Number(spec.rotation) || 0) % 360) + 360) % 360,
    opacity: Math.max(0, Math.min(1, spec.opacity ?? 1)),
  };

  if (base.type === 'text') {
    return {
      ...base,
      text: typeof spec.text === 'string' ? spec.text : 'Text',
      fontFamily: LOCAL_FONT_FAMILIES.includes(spec.fontFamily)
        ? spec.fontFamily
        : LOCAL_FONT_FAMILIES[0],
      fontStyle: spec.fontStyle === 'italic' ? 'italic' : 'normal',
      fontWeight: spec.fontWeight === 'bold' ? 'bold' : 'normal',
      fontSize: Math.max(8, Math.min(240, Number(spec.fontSize) || 28)),
      color: String(spec.color || '#ffffff'),
      align: ['left', 'center', 'right'].includes(spec.align) ? spec.align : 'left',
    };
  }

  if (base.type === 'image-overlay') {
    return {
      ...base,
      assetId: String(spec.assetId || ''),
      lockAspect: spec.lockAspect !== false,
      naturalWidth: Math.max(1, Number(spec.naturalWidth) || base.width),
      naturalHeight: Math.max(1, Number(spec.naturalHeight) || base.height),
    };
  }

  const shapeKind = SHAPE_KINDS.includes(spec.shapeKind) ? spec.shapeKind : 'rect';
  return {
    ...base,
    type: 'shape',
    shapeKind,
    fill: spec.fill ?? 'rgba(255, 201, 60, 0.25)',
    stroke: spec.stroke ?? '#ffc93c',
    strokeWidth: Math.max(0, Math.min(40, Number(spec.strokeWidth ?? 3))),
    cornerRadius: Math.max(0, Math.min(100, Number(spec.cornerRadius ?? 12))),
  };
}

export function cloneImageObject(obj) {
  return obj ? { ...obj } : null;
}

export function duplicateImageObject(obj, offset = 16) {
  if (!obj) return null;
  return createImageObject({
    ...obj,
    id: undefined,
    x: obj.x + offset,
    y: obj.y + offset,
  });
}

export function hitTestObject(obj, px, py) {
  if (!obj) return false;
  const cx = obj.x + obj.width / 2;
  const cy = obj.y + obj.height / 2;
  const rad = (-(obj.rotation || 0) * Math.PI) / 180;
  const dx = px - cx;
  const dy = py - cy;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad) + cx;
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad) + cy;
  const pad =
    obj.type === 'shape' && (obj.shapeKind === 'line' || obj.shapeKind === 'arrow')
      ? 8
      : 0;
  return (
    lx >= obj.x - pad &&
    lx <= obj.x + obj.width + pad &&
    ly >= obj.y - pad &&
    ly <= obj.y + obj.height + pad
  );
}

export function drawObjectOnContext(ctx, obj, assetResolver = null, scale = 1) {
  if (!obj || obj.opacity <= 0) {
    return;
  }
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, obj.opacity));
  const x = obj.x * scale;
  const y = obj.y * scale;
  const w = obj.width * scale;
  const h = obj.height * scale;
  const cx = x + w / 2;
  const cy = y + h / 2;

  if (obj.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate((obj.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  if (obj.type === 'text') {
    const fontSize = Math.max(6, obj.fontSize * scale);
    ctx.font = `${obj.fontStyle || 'normal'} ${obj.fontWeight || 'normal'} ${fontSize}px ${obj.fontFamily}`;
    ctx.fillStyle = obj.color || '#ffffff';
    ctx.textBaseline = 'top';
    ctx.textAlign = obj.align || 'left';
    const lines = String(obj.text || '').split('\n');
    const lineHeight = fontSize * 1.25;
    const anchorX =
      obj.align === 'center' ? x + w / 2 : obj.align === 'right' ? x + w : x;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], anchorX, y + i * lineHeight, w);
    }
  } else if (obj.type === 'image-overlay') {
    const img = typeof assetResolver === 'function' ? assetResolver(obj.assetId) : null;
    if (img) {
      ctx.drawImage(img, x, y, w, h);
    }
  } else if (obj.type === 'shape') {
    const sw = (obj.strokeWidth || 0) * scale;
    ctx.lineWidth = sw;
    ctx.strokeStyle = obj.stroke || '#ffc93c';
    ctx.fillStyle = obj.fill || 'transparent';

    if (obj.shapeKind === 'rect') {
      if (obj.fill && obj.fill !== 'transparent') {
        ctx.fillRect(x, y, w, h);
      }
      if (sw > 0) {
        ctx.strokeRect(x, y, w, h);
      }
    } else if (obj.shapeKind === 'rounded-rect') {
      const r = Math.min((obj.cornerRadius || 12) * scale, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      if (obj.fill && obj.fill !== 'transparent') ctx.fill();
      if (sw > 0) ctx.stroke();
    } else if (obj.shapeKind === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      if (obj.fill && obj.fill !== 'transparent') ctx.fill();
      if (sw > 0) ctx.stroke();
    } else if (obj.shapeKind === 'line' || obj.shapeKind === 'arrow') {
      const x1 = x;
      const y1 = y + h / 2;
      const x2 = x + w;
      const y2 = y + h / 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (obj.shapeKind === 'arrow') {
        const headLen = Math.max(8 * scale, sw * 3);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - headLen, y2 - headLen * 0.55);
        ctx.lineTo(x2 - headLen, y2 + headLen * 0.55);
        ctx.closePath();
        ctx.fillStyle = obj.stroke || '#ffc93c';
        ctx.fill();
      }
    }
  }

  ctx.restore();
}
