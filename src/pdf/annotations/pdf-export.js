import {
  LineCapStyle,
  LineJoinStyle,
  PDFArray,
  PDFName,
  PDFNumber,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import { hexToRgb01, wrapTextLines } from '../editor/limits.js';

function getOrCreateAnnotsArray(pdfPage, outDoc) {
  let annots = pdfPage.node.Annots();
  if (!annots) {
    annots = outDoc.context.obj([]);
    pdfPage.node.set(PDFName.of('Annots'), annots);
  }
  return annots;
}

function pdfColorArray(outDoc, hexColor) {
  const c = hexToRgb01(hexColor);
  return outDoc.context.obj([c.r, c.g, c.b]);
}

export function appendNativeAnnotationsToPage({ pdfPage, outDoc, annotations }) {
  if (!annotations || !annotations.length) {
    return;
  }

  const mediaBox = pdfPage.getMediaBox();
  const ox = mediaBox.x || 0;
  const oy = mediaBox.y || 0;
  const annotsArray = getOrCreateAnnotsArray(pdfPage, outDoc);

  for (const ann of annotations) {
    if (ann.type === 'ink') {
      const xs = ann.points.map((p) => ox + p.x);
      const ys = ann.points.map((p) => oy + p.y);
      const pad = (ann.strokeWidth || 2) + 2;
      const rect = outDoc.context.obj([
        Math.min(...xs) - pad,
        Math.min(...ys) - pad,
        Math.max(...xs) + pad,
        Math.max(...ys) + pad,
      ]);

      const flatCoords = [];
      for (const pt of ann.points) {
        flatCoords.push(
          PDFNumber.of(Math.round((ox + pt.x) * 100) / 100),
          PDFNumber.of(Math.round((oy + pt.y) * 100) / 100),
        );
      }
      const inkList = outDoc.context.obj([outDoc.context.obj(flatCoords)]);
      const dict = outDoc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Ink'),
        Rect: rect,
        InkList: inkList,
        C: pdfColorArray(outDoc, ann.color),
        CA: PDFNumber.of(ann.opacity),
        BS: outDoc.context.obj({ W: PDFNumber.of(ann.strokeWidth) }),
        F: PDFNumber.of(4),
      });
      annotsArray.push(outDoc.context.register(dict));
      continue;
    }

    if (
      ann.type === 'highlight' ||
      ann.type === 'underline' ||
      ann.type === 'strikethrough'
    ) {
      const subtype =
        ann.type === 'highlight'
          ? 'Highlight'
          : ann.type === 'underline'
            ? 'Underline'
            : 'StrikeOut';
      const quadCoords = [];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const q of ann.quads) {
        const x1 = ox + q.x;
        const y1 = oy + q.y;
        const x2 = x1 + q.width;
        const y2 = y1 + q.height;
        minX = Math.min(minX, x1);
        minY = Math.min(minY, y1);
        maxX = Math.max(maxX, x2);
        maxY = Math.max(maxY, y2);
        // PDF QuadPoints order: top-left, top-right, bottom-left, bottom-right.
        quadCoords.push(x1, y2, x2, y2, x1, y1, x2, y1);
      }

      const dict = outDoc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of(subtype),
        Rect: outDoc.context.obj([minX, minY, maxX, maxY]),
        QuadPoints: outDoc.context.obj(quadCoords),
        C: pdfColorArray(outDoc, ann.color),
        CA: PDFNumber.of(ann.opacity),
        F: PDFNumber.of(4),
      });
      annotsArray.push(outDoc.context.register(dict));
      continue;
    }

    if (ann.type === 'note') {
      const nx = ox + ann.x;
      const ny = oy + ann.y;
      const dict = outDoc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Text'),
        Rect: outDoc.context.obj([nx - 10, ny - 10, nx + 10, ny + 10]),
        Contents: PDFString.of(ann.text || ''),
        T: PDFString.of(ann.author || 'PaperForge User'),
        Name: PDFName.of('Comment'),
        C: pdfColorArray(outDoc, ann.color),
        Open: !ann.collapsed,
        F: PDFNumber.of(4),
      });
      annotsArray.push(outDoc.context.register(dict));
    }
  }
}

export async function flattenAnnotationsToPage({
  pdfPage,
  outDoc,
  annotations,
  fontCache,
}) {
  if (!annotations || !annotations.length) {
    return;
  }

  const mediaBox = pdfPage.getMediaBox();
  const ox = mediaBox.x || 0;
  const oy = mediaBox.y || 0;
  const pageRight = ox + mediaBox.width;

  for (const ann of annotations) {
    const c = hexToRgb01(ann.color);
    const color = rgb(c.r, c.g, c.b);

    if (ann.type === 'ink') {
      const pts = ann.points;
      if (pts.length === 1) {
        pdfPage.drawCircle({
          x: ox + pts[0].x,
          y: oy + pts[0].y,
          size: Math.max(0.5, ann.strokeWidth / 2),
          color,
          opacity: ann.opacity,
        });
      } else {
        for (let i = 0; i < pts.length - 1; i++) {
          pdfPage.drawLine({
            start: { x: ox + pts[i].x, y: oy + pts[i].y },
            end: { x: ox + pts[i + 1].x, y: oy + pts[i + 1].y },
            thickness: ann.strokeWidth,
            color,
            opacity: ann.opacity,
            lineCap: LineCapStyle.Round,
          });
        }
      }
      continue;
    }

    if (ann.type === 'highlight') {
      for (const q of ann.quads) {
        pdfPage.drawRectangle({
          x: ox + q.x,
          y: oy + q.y,
          width: q.width,
          height: q.height,
          color,
          opacity: ann.opacity,
        });
      }
      continue;
    }

    if (ann.type === 'underline' || ann.type === 'strikethrough') {
      for (const q of ann.quads) {
        const lineY =
          ann.type === 'underline' ? oy + q.y + 1 : oy + q.y + q.height * 0.48;
        pdfPage.drawLine({
          start: { x: ox + q.x, y: lineY },
          end: { x: ox + q.x + q.width, y: lineY },
          thickness: Math.max(1, ann.strokeWidth),
          color,
          opacity: ann.opacity,
        });
      }
      continue;
    }

    if (ann.type === 'note') {
      // Explicit flattening policy: render marker + bordered comment callout box so text is preserved.
      let font = fontCache.get(StandardFonts.Helvetica);
      if (!font) {
        font = await outDoc.embedFont(StandardFonts.Helvetica);
        fontCache.set(StandardFonts.Helvetica, font);
      }
      const nx = ox + ann.x;
      const ny = oy + ann.y;
      pdfPage.drawRectangle({
        x: nx - 8,
        y: ny - 8,
        width: 16,
        height: 16,
        color,
        borderColor: rgb(0.17, 0.18, 0.13),
        borderWidth: 1,
      });

      const header = ann.author ? `[Note - ${ann.author}]` : '[Note]';
      const bodyLines = ann.text
        ? wrapTextLines(ann.text, 160, 8.5, 'helvetica')
        : ['(empty note)'];
      const allLines = [header, ...bodyLines];
      const boxW = 172;
      const boxH = allLines.length * 11 + 10;
      const boxX = Math.min(pageRight - boxW - 8, nx + 12);
      const boxY = Math.max(oy + 8, ny - boxH / 2);

      pdfPage.drawRectangle({
        x: boxX,
        y: boxY,
        width: boxW,
        height: boxH,
        color: rgb(1, 0.98, 0.9),
        borderColor: rgb(0.17, 0.18, 0.13),
        borderWidth: 0.8,
        opacity: 0.96,
      });

      allLines.forEach((line, idx) => {
        if (!line) {
          return;
        }
        pdfPage.drawText(line, {
          x: boxX + 6,
          y: boxY + boxH - 12 - idx * 11,
          size: 8.5,
          font,
          color: rgb(0.17, 0.18, 0.13),
        });
      });
    }
  }
}
