import { StandardFonts, degrees, rgb } from 'pdf-lib';
import { hexToRgb01, wrapTextLines } from './limits.js';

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

function roundedRectSvgPath(w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  return (
    `M ${rad} 0 H ${w - rad} ` +
    `Q ${w} 0 ${w} ${rad} V ${h - rad} ` +
    `Q ${w} ${h} ${w - rad} ${h} H ${rad} ` +
    `Q 0 ${h} 0 ${h - rad} V ${rad} ` +
    `Q 0 0 ${rad} 0 Z`
  );
}

export async function drawPageObjectsOnPdfPage({
  pdfPage,
  outDoc,
  objects,
  contentStore,
  fontCache,
  imageCache,
}) {
  if (!objects || !objects.length) {
    return;
  }

  const mediaBox = pdfPage.getMediaBox();
  const ox = mediaBox.x || 0;
  const oy = mediaBox.y || 0;

  for (const obj of objects) {
    const absX = ox + obj.x;
    const absY = oy + obj.y;

    if (obj.type === 'text') {
      const fontKey = getStandardFontKey(obj.fontFamily, obj.bold, obj.italic);
      let font = fontCache.get(fontKey);
      if (!font) {
        font = await outDoc.embedFont(fontKey);
        fontCache.set(fontKey, font);
      }
      const c = hexToRgb01(obj.color);
      const color = rgb(c.r, c.g, c.b);
      const lines = wrapTextLines(obj.text, obj.width, obj.fontSize, obj.fontFamily);
      const lineStep = obj.fontSize * obj.lineHeight;
      const cx = absX + obj.width / 2;
      const cy = absY + obj.height / 2;

      lines.forEach((line, idx) => {
        if (!line) {
          return;
        }
        const textWidth = font.widthOfTextAtSize(line, obj.fontSize);
        let lineX = absX + 2;
        if (obj.align === 'center') {
          lineX = absX + (obj.width - textWidth) / 2;
        } else if (obj.align === 'right') {
          lineX = absX + obj.width - textWidth - 2;
        }
        const lineY = absY + obj.height - obj.fontSize - idx * lineStep;
        const pos = rotatePointAround(lineX, lineY, cx, cy, obj.rotation);

        pdfPage.drawText(line, {
          x: pos.x,
          y: pos.y,
          size: obj.fontSize,
          font,
          color,
          opacity: obj.opacity,
          rotate: obj.rotation ? degrees(-obj.rotation) : undefined,
        });
      });
      continue;
    }

    if (obj.type === 'image') {
      const asset = contentStore?.getAsset(obj.assetId);
      if (!asset) {
        continue;
      }
      let embedded = imageCache.get(asset.assetId);
      if (!embedded) {
        embedded =
          asset.mimeType === 'image/jpeg'
            ? await outDoc.embedJpg(asset.bytes)
            : await outDoc.embedPng(asset.bytes);
        imageCache.set(asset.assetId, embedded);
      }
      const placement = getRotatedOrigin(absX, absY, obj.width, obj.height, obj.rotation);
      pdfPage.drawImage(embedded, {
        x: placement.x,
        y: placement.y,
        width: obj.width,
        height: obj.height,
        opacity: obj.opacity,
        rotate: placement.rotate,
      });
      continue;
    }

    const fillRgb = hexToRgb01(obj.fillColor);
    const strokeRgb = hexToRgb01(obj.strokeColor);
    const fill = obj.transparentFill ? undefined : rgb(fillRgb.r, fillRgb.g, fillRgb.b);
    const border =
      obj.strokeWidth > 0 ? rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b) : undefined;

    if (obj.type === 'rect') {
      const placement = getRotatedOrigin(absX, absY, obj.width, obj.height, obj.rotation);
      pdfPage.drawRectangle({
        x: placement.x,
        y: placement.y,
        width: obj.width,
        height: obj.height,
        color: fill,
        opacity: obj.transparentFill ? undefined : obj.opacity,
        borderColor: border,
        borderWidth: obj.strokeWidth,
        borderOpacity: border ? obj.opacity : undefined,
        rotate: placement.rotate,
      });
    } else if (obj.type === 'rounded-rect') {
      const path = roundedRectSvgPath(obj.width, obj.height, obj.cornerRadius);
      const cx = absX + obj.width / 2;
      const cy = absY + obj.height / 2;
      const topLeft = rotatePointAround(absX, absY + obj.height, cx, cy, obj.rotation);
      pdfPage.drawSvgPath(path, {
        x: topLeft.x,
        y: topLeft.y,
        color: fill,
        opacity: obj.transparentFill ? undefined : obj.opacity,
        borderColor: border,
        borderWidth: obj.strokeWidth,
        borderOpacity: border ? obj.opacity : undefined,
        rotate: obj.rotation ? degrees(-obj.rotation) : undefined,
      });
    } else if (obj.type === 'ellipse') {
      const cx = absX + obj.width / 2;
      const cy = absY + obj.height / 2;
      pdfPage.drawEllipse({
        x: cx,
        y: cy,
        xScale: obj.width / 2,
        yScale: obj.height / 2,
        color: fill,
        opacity: obj.transparentFill ? undefined : obj.opacity,
        borderColor: border,
        borderWidth: obj.strokeWidth,
        borderOpacity: border ? obj.opacity : undefined,
        rotate: obj.rotation ? degrees(-obj.rotation) : undefined,
      });
    } else if (obj.type === 'line' || obj.type === 'arrow') {
      const cx = absX + obj.width / 2;
      const cy = absY + obj.height / 2;
      const headLen =
        obj.type === 'arrow' && obj.width > 10
          ? Math.min(obj.width * 0.4, Math.max(8, obj.strokeWidth * 4))
          : 0;
      const p1 = rotatePointAround(absX, cy, cx, cy, obj.rotation);
      const p2 = rotatePointAround(
        absX + obj.width - headLen * 0.8,
        cy,
        cx,
        cy,
        obj.rotation,
      );
      pdfPage.drawLine({
        start: p1,
        end: p2,
        thickness: Math.max(1, obj.strokeWidth),
        color: rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b),
        opacity: obj.opacity,
      });
      if (headLen > 0) {
        const half = headLen * 0.45;
        const tip = rotatePointAround(absX + obj.width, cy, cx, cy, obj.rotation);
        const topWing = rotatePointAround(
          absX + obj.width - headLen,
          cy + half,
          cx,
          cy,
          obj.rotation,
        );
        const botWing = rotatePointAround(
          absX + obj.width - headLen,
          cy - half,
          cx,
          cy,
          obj.rotation,
        );
        const arrowPath =
          `M ${tip.x} ${-tip.y} L ${topWing.x} ${-topWing.y} ` +
          `L ${botWing.x} ${-botWing.y} Z`;
        pdfPage.drawSvgPath(arrowPath, {
          x: 0,
          y: 0,
          color: rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b),
          opacity: obj.opacity,
        });
      }
    }
  }
}
