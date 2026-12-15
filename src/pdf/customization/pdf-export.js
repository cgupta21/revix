import {
  StandardFonts,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from 'pdf-lib';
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

async function drawPlacementList({
  pdfPage,
  outDoc,
  placements,
  contentStore,
  fontCache,
  imageCache,
}) {
  const box = pdfPage.getCropBox() || pdfPage.getMediaBox();
  const ox = box.x || 0;
  const oy = box.y || 0;

  for (const item of placements) {
    if (item.kind === 'line') {
      const c = hexToRgb01(item.color);
      pdfPage.drawLine({
        start: { x: ox + item.localX1, y: oy + item.localY1 },
        end: { x: ox + item.localX2, y: oy + item.localY2 },
        thickness: item.thickness,
        color: rgb(c.r, c.g, c.b),
        opacity: item.opacity,
      });
      continue;
    }

    if (item.kind === 'image') {
      const asset = contentStore?.getAsset(item.assetId);
      if (!asset) {
        continue;
      }
      let embedded = imageCache.get(item.assetId);
      if (!embedded) {
        embedded =
          asset.mimeType === 'image/jpeg'
            ? await outDoc.embedJpg(asset.bytes)
            : await outDoc.embedPng(asset.bytes);
        imageCache.set(item.assetId, embedded);
      }
      const geom = getRotatedOrigin(
        ox + item.localX,
        oy + item.localY,
        item.width,
        item.height,
        item.rotation || 0,
      );
      pdfPage.drawImage(embedded, {
        x: geom.x,
        y: geom.y,
        width: item.width,
        height: item.height,
        opacity: item.opacity,
        rotate: geom.rotate,
      });
      continue;
    }

    const fontKey = getStandardFontKey(item.fontFamily, item.bold, item.italic);
    let font = fontCache.get(fontKey);
    if (!font) {
      font = await outDoc.embedFont(fontKey);
      fontCache.set(fontKey, font);
    }
    const c = hexToRgb01(item.color);
    const geom = getRotatedOrigin(
      ox + item.localX,
      oy + item.localY,
      item.width,
      item.height,
      item.rotation || 0,
    );
    pdfPage.drawText(item.text, {
      x: geom.x,
      y: geom.y + item.fontSize * 0.2,
      size: item.fontSize,
      font,
      color: rgb(c.r, c.g, c.b),
      opacity: item.opacity,
      rotate: geom.rotate,
    });
  }
}

export async function applyCustomizationsToPdfPage({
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

  const background = placements.filter((p) => p.layer === 'background');
  const foreground = placements.filter((p) => p.layer !== 'background');

  if (background.length > 0) {
    const prevStream = pdfPage.contentStream;
    const prevRef = pdfPage.contentStreamRef;
    const bgStream = pdfPage.createContentStream(pushGraphicsState());
    const bgRef = outDoc.context.register(bgStream);
    pdfPage.contentStream = bgStream;
    pdfPage.contentStreamRef = bgRef;

    await drawPlacementList({
      pdfPage,
      outDoc,
      placements: background,
      contentStore,
      fontCache,
      imageCache,
    });

    pdfPage.pushOperators(popGraphicsState());
    const endStream = pdfPage.createContentStream();
    const endRef = outDoc.context.register(endStream);
    pdfPage.node.wrapContentStreams(bgRef, endRef);

    pdfPage.contentStream = prevStream;
    pdfPage.contentStreamRef = prevRef;
  }

  if (foreground.length > 0) {
    pdfPage.pushOperators(pushGraphicsState());
    await drawPlacementList({
      pdfPage,
      outDoc,
      placements: foreground,
      contentStore,
      fontCache,
      imageCache,
    });
    pdfPage.pushOperators(popGraphicsState());
  }
}
