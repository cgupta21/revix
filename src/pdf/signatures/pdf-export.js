import { StandardFonts, degrees, rgb } from 'pdf-lib';
import { hexToRgb01 } from './limits.js';

function getStandardFontKey(family, bold, italic) {
  if (family === 'times') {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (family === 'courier') {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

function getRotatedOrigin(x, y, width, height, clockwiseDeg) {
  if (!clockwiseDeg) {
    return { x, y, rotate: undefined };
  }
  const cx = x + width / 2;
  const cy = y + height / 2;
  const theta = (-clockwiseDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const rx = (-width / 2) * cos - (-height / 2) * sin;
  const ry = (-width / 2) * sin + (-height / 2) * cos;
  return {
    x: cx + rx,
    y: cy + ry,
    rotate: degrees(-clockwiseDeg),
  };
}

function rotatePointAround(px, py, cx, cy, clockwiseDeg) {
  if (!clockwiseDeg) {
    return { x: px, y: py };
  }
  const theta = (-clockwiseDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

export async function drawSignaturesOnPdfPage({
  pdfPage,
  outDoc,
  placements,
  contentStore,
  fontCache,
  imageCache,
}) {
  if (!placements || !placements.length) {
    return;
  }
  const box = pdfPage.getCropBox() || pdfPage.getMediaBox();
  const ox = box.x || 0;
  const oy = box.y || 0;

  for (const sig of placements) {
    const absX = ox + sig.x;
    const absY = oy + sig.y;

    if (sig.kind === 'drawn') {
      const sx = sig.width / Math.max(1, sig.sourceWidth || sig.width);
      const sy = sig.height / Math.max(1, sig.sourceHeight || sig.height);
      const cx = absX + sig.width / 2;
      const cy = absY + sig.height / 2;

      for (const stroke of sig.strokes || []) {
        const c = hexToRgb01(stroke.color);
        const pts = stroke.points || [];
        if (pts.length === 1) {
          const p0 = rotatePointAround(
            absX + pts[0].x * sx,
            absY + sig.height - pts[0].y * sy,
            cx,
            cy,
            sig.rotation || 0,
          );
          pdfPage.drawCircle({
            x: p0.x,
            y: p0.y,
            size: Math.max(1, (stroke.strokeWidth * Math.min(sx, sy)) / 2),
            color: rgb(c.r, c.g, c.b),
            opacity: sig.opacity,
          });
          continue;
        }
        for (let i = 1; i < pts.length; i++) {
          const p1 = rotatePointAround(
            absX + pts[i - 1].x * sx,
            absY + sig.height - pts[i - 1].y * sy,
            cx,
            cy,
            sig.rotation || 0,
          );
          const p2 = rotatePointAround(
            absX + pts[i].x * sx,
            absY + sig.height - pts[i].y * sy,
            cx,
            cy,
            sig.rotation || 0,
          );
          pdfPage.drawLine({
            start: p1,
            end: p2,
            thickness: Math.max(0.5, stroke.strokeWidth * Math.min(sx, sy)),
            color: rgb(c.r, c.g, c.b),
            opacity: sig.opacity,
          });
        }
      }
      continue;
    }

    if (sig.kind === 'typed') {
      const fontKey = getStandardFontKey(sig.fontFamily, sig.bold, sig.italic);
      let font = fontCache.get(fontKey);
      if (!font) {
        font = await outDoc.embedFont(fontKey);
        fontCache.set(fontKey, font);
      }
      const c = hexToRgb01(sig.color);
      const scaleH = sig.height / Math.max(14, sig.fontSize * 1.4);
      const drawSize = sig.fontSize * scaleH;
      const geom = getRotatedOrigin(absX, absY, sig.width, sig.height, sig.rotation || 0);
      pdfPage.drawText(sig.text, {
        x: geom.x + 6,
        y: geom.y + sig.height * 0.25,
        size: Math.max(8, drawSize),
        font,
        color: rgb(c.r, c.g, c.b),
        opacity: sig.opacity,
        rotate: geom.rotate,
      });
      continue;
    }

    if (sig.kind === 'image') {
      const asset = contentStore?.getAsset(sig.assetId);
      if (!asset) {
        continue;
      }
      let embedded = imageCache.get(sig.assetId);
      if (!embedded) {
        embedded =
          asset.mimeType === 'image/jpeg'
            ? await outDoc.embedJpg(asset.bytes)
            : await outDoc.embedPng(asset.bytes);
        imageCache.set(sig.assetId, embedded);
      }
      const geom = getRotatedOrigin(absX, absY, sig.width, sig.height, sig.rotation || 0);
      pdfPage.drawImage(embedded, {
        x: geom.x,
        y: geom.y,
        width: sig.width,
        height: sig.height,
        opacity: sig.opacity,
        rotate: geom.rotate,
      });
    }
  }
}
