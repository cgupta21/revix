import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { normalizeRotation } from '../limits.js';
import { removeActivePdfContent } from '../export-security.js';
import { boxesEqual } from './boxes.js';
import { isIdentityTransform, transformRect } from './transforms.js';

export function inspectPdfPageBoxes(pdfPage) {
  const mediaBox = pdfPage.getMediaBox();
  const cropBox = pdfPage.getCropBox() || mediaBox;
  const bleedBox = pdfPage.node.BleedBox()?.asRectangle() || null;
  const trimBox = pdfPage.node.TrimBox()?.asRectangle() || null;
  const artBox = pdfPage.node.ArtBox()?.asRectangle() || null;

  const unsupportedStructures = [];
  const annots = pdfPage.node.Annots();
  if (annots) {
    for (let i = 0; i < annots.size(); i++) {
      const dict = annots.lookup(i);
      if (dict instanceof PDFDict) {
        const subtype = dict.get(PDFName.of('Subtype'))?.toString();
        if (subtype === '/Widget' || subtype === '/Link') {
          if (!unsupportedStructures.includes(subtype)) {
            unsupportedStructures.push(subtype);
          }
        }
      }
    }
  }

  return {
    mediaBox: { ...mediaBox },
    cropBox: { ...cropBox },
    bleedBox: bleedBox ? { ...bleedBox } : null,
    trimBox: trimBox ? { ...trimBox } : null,
    artBox: artBox ? { ...artBox } : null,
    unsupportedStructures,
  };
}

function transformNativeAnnots(pdfPage, outDoc, m) {
  const annots = pdfPage.node.Annots();
  if (!annots || isIdentityTransform(m)) {
    return;
  }

  for (let i = 0; i < annots.size(); i++) {
    const dict = annots.lookup(i);
    if (!(dict instanceof PDFDict)) {
      continue;
    }
    const subtype = dict.get(PDFName.of('Subtype'))?.toString();
    // Skip Widget/Link structures rather than silently corrupting interactive actions.
    if (subtype === '/Widget' || subtype === '/Link') {
      continue;
    }

    const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
    if (rectArr && rectArr.size() === 4) {
      const x1 = rectArr.lookup(0, PDFNumber).asNumber();
      const y1 = rectArr.lookup(1, PDFNumber).asNumber();
      const x2 = rectArr.lookup(2, PDFNumber).asNumber();
      const y2 = rectArr.lookup(3, PDFNumber).asNumber();
      const t = transformRect(
        {
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          width: Math.abs(x2 - x1),
          height: Math.abs(y2 - y1),
        },
        m,
      );
      dict.set(
        PDFName.of('Rect'),
        outDoc.context.obj([t.x, t.y, t.x + t.width, t.y + t.height]),
      );
    }

    const quadsArr = dict.lookupMaybe(PDFName.of('QuadPoints'), PDFArray);
    if (quadsArr && quadsArr.size() >= 8) {
      const nextQuads = [];
      for (let q = 0; q + 1 < quadsArr.size(); q += 2) {
        const qx = quadsArr.lookup(q, PDFNumber).asNumber();
        const qy = quadsArr.lookup(q + 1, PDFNumber).asNumber();
        nextQuads.push(qx * m.scaleX + m.translateX, qy * m.scaleY + m.translateY);
      }
      dict.set(PDFName.of('QuadPoints'), outDoc.context.obj(nextQuads));
    }

    const inkList = dict.lookupMaybe(PDFName.of('InkList'), PDFArray);
    if (inkList) {
      const nextInkList = [];
      for (let s = 0; s < inkList.size(); s++) {
        const stroke = inkList.lookup(s, PDFArray);
        const nextStroke = [];
        for (let p = 0; p + 1 < stroke.size(); p += 2) {
          const px = stroke.lookup(p, PDFNumber).asNumber();
          const py = stroke.lookup(p + 1, PDFNumber).asNumber();
          nextStroke.push(px * m.scaleX + m.translateX, py * m.scaleY + m.translateY);
        }
        nextInkList.push(outDoc.context.obj(nextStroke));
      }
      dict.set(PDFName.of('InkList'), outDoc.context.obj(nextInkList));
    }
  }
}

export function applyGeometryToPdfPage(pdfPage, outDoc, geometry) {
  if (!geometry) {
    return;
  }

  const origMedia = pdfPage.getMediaBox();
  const origBleed = pdfPage.node.BleedBox()?.asRectangle() || null;
  const origTrim = pdfPage.node.TrimBox()?.asRectangle() || null;
  const origArt = pdfPage.node.ArtBox()?.asRectangle() || null;

  const m = geometry.contentTransform;
  if (m && !isIdentityTransform(m)) {
    pdfPage.scaleContent(m.scaleX, m.scaleY);
    pdfPage.translateContent(m.translateX, m.translateY);
    transformNativeAnnots(pdfPage, outDoc, m);
  }

  if (geometry.mediaBox) {
    const mb = geometry.mediaBox;
    pdfPage.setMediaBox(mb.x, mb.y, mb.width, mb.height);
    if (origBleed && boxesEqual(origBleed, origMedia)) {
      pdfPage.setBleedBox(mb.x, mb.y, mb.width, mb.height);
    }
    if (origTrim && boxesEqual(origTrim, origMedia)) {
      pdfPage.setTrimBox(mb.x, mb.y, mb.width, mb.height);
    }
    if (origArt && boxesEqual(origArt, origMedia)) {
      pdfPage.setArtBox(mb.x, mb.y, mb.width, mb.height);
    }
  }

  if (geometry.cropBox) {
    const cb = geometry.cropBox;
    pdfPage.setCropBox(cb.x, cb.y, cb.width, cb.height);
  }
}

export async function buildSinglePageGeometryPdf(descriptor, sourceBytes) {
  const outDoc = await PDFDocument.create();
  let page;
  if (descriptor.kind === 'blank') {
    page = outDoc.addPage([descriptor.width, descriptor.height]);
    if (descriptor.rotationDelta !== 0) {
      page.setRotation(degrees(normalizeRotation(descriptor.rotationDelta)));
    }
  } else {
    const srcDoc = await PDFDocument.load(sourceBytes, {
      ignoreEncryption: false,
      updateMetadata: false,
    });
    removeActivePdfContent(srcDoc);
    const [copied] = await outDoc.copyPages(srcDoc, [descriptor.sourcePageIndex]);
    if (descriptor.rotationDelta !== 0) {
      copied.setRotation(
        degrees(normalizeRotation(descriptor.baseRotation + descriptor.rotationDelta)),
      );
    }
    page = outDoc.addPage(copied);
  }

  if (descriptor.geometry) {
    applyGeometryToPdfPage(page, outDoc, descriptor.geometry);
  }

  return outDoc.save();
}
