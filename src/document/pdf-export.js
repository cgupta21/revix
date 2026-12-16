import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import {
  DEFAULT_HEADER_FOOTER,
  DEFAULT_PAGE_SETTINGS,
  paginateDocument,
} from './layout.js';
import { DOCUMENT_LIMITS } from './limits.js';
import { sanitizeSafeUrl } from './security.js';
import { resolveDocumentExportFilename } from './session.js';

let cachedFontBytes = null;

export async function loadLocalUnicodeFonts() {
  if (cachedFontBytes) return cachedFontBytes;
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const [regRes, boldRes] = await Promise.all([
      fetch('/pdfjs/standard_fonts/LiberationSans-Regular.ttf'),
      fetch('/pdfjs/standard_fonts/LiberationSans-Bold.ttf'),
    ]);
    if (!regRes.ok || !boldRes.ok) {
      throw new Error('Unable to load local Unicode PDF fonts.');
    }
    cachedFontBytes = {
      regular: new Uint8Array(await regRes.arrayBuffer()),
      bold: new Uint8Array(await boldRes.arrayBuffer()),
    };
    return cachedFontBytes;
  }
  const { readFile } = await import('node:fs/promises');
  const regUrl = new URL(
    '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf',
    import.meta.url,
  );
  const boldUrl = new URL(
    '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf',
    import.meta.url,
  );
  cachedFontBytes = {
    regular: new Uint8Array(await readFile(regUrl)),
    bold: new Uint8Array(await readFile(boldUrl)),
  };
  return cachedFontBytes;
}

const COMPLEX_SCRIPT_DETECTORS = [
  { name: 'Devanagari (Hindi)', re: /[\u0900-\u097F]/ },
  { name: 'Kannada', re: /[\u0C80-\u0CFF]/ },
  {
    name: 'CJK (Chinese/Japanese/Korean)',
    re: /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/,
  },
  { name: 'Arabic / RTL', re: /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/ },
  { name: 'Emoji / Supplementary Symbols', re: /[\u{1F000}-\u{1FAFF}]/u },
];

export function detectUnsupportedPdfScripts(text, font) {
  const normalized = String(text || '').normalize('NFC');
  const scripts = new Set();
  for (const det of COMPLEX_SCRIPT_DETECTORS) {
    if (det.re.test(normalized)) {
      scripts.add(det.name);
    }
  }
  if (font) {
    for (const ch of normalized) {
      if (ch === '\n' || ch === '\r' || ch === '\t') continue;
      if (COMPLEX_SCRIPT_DETECTORS.some((d) => d.re.test(ch))) continue;
      try {
        font.encodeText(ch);
      } catch {
        scripts.add(
          `Unsupported glyph (U+${ch.codePointAt(0).toString(16).toUpperCase()})`,
        );
      }
    }
  }
  return Array.from(scripts);
}

function hexToRgbColor(hex, fallback = { r: 0.12, g: 0.14, b: 0.16 }) {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) {
    return rgb(fallback.r, fallback.g, fallback.b);
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

function normalizePdfText(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(/\t/g, '  ');
}

function wrapTextLines(text, font, fontSize, maxWidth) {
  const words = String(text || '').split(/(\s+)/);
  const lines = [];
  let line = '';
  for (const token of words) {
    if (token === '\n') {
      lines.push(line);
      line = '';
      continue;
    }
    const candidate = line + token;
    if (line && font.widthOfTextAtSize(candidate, fontSize) > maxWidth) {
      lines.push(line.trimEnd());
      line = token.trimStart();
    } else {
      line = candidate;
    }
  }
  if (line || lines.length === 0) {
    lines.push(line.trimEnd());
  }
  return lines;
}

async function convertWebpToPngBytes(bytes) {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  try {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    return pngBlob ? new Uint8Array(await pngBlob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function addLinkAnnotation(pdfDoc, page, rect, url) {
  const safe = sanitizeSafeUrl(url);
  if (!safe) return;
  const annot = pdfDoc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: rect,
    Border: [0, 0, 0],
    A: {
      Type: 'Action',
      S: 'URI',
      URI: PDFString.of(safe),
    },
  });
  const ref = pdfDoc.context.register(annot);
  const existing = page.node.lookup(PDFName.of('Annots'));
  if (existing && typeof existing.push === 'function') {
    existing.push(ref);
  } else {
    page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([ref]));
  }
}

function collectLinks(node) {
  const links = [];
  node.forEach((ch) => {
    if (ch.isText) {
      for (const m of ch.marks) {
        if (m.type.name === 'link' && m.attrs.href) {
          links.push({ text: ch.text, href: m.attrs.href });
        }
      }
    }
  });
  return links;
}

export async function exportDocToPdf(
  doc,
  {
    fileName = 'Document.pdf',
    pageSettings = DEFAULT_PAGE_SETTINGS,
    headerFooter = DEFAULT_HEADER_FOOTER,
    assetStore = null,
  } = {},
) {
  if (!doc) return { ok: false, error: 'No active document.' };

  const layout = paginateDocument(doc, pageSettings, headerFooter);
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  const fontBytes = await loadLocalUnicodeFonts();
  const fontRegular = await pdfDoc.embedFont(fontBytes.regular, { subset: true });
  const fontBold = await pdfDoc.embedFont(fontBytes.bold, { subset: true });
  const fontMono = fontRegular;

  const allTexts = [doc.textBetween(0, doc.content.size, '\n')];
  if (headerFooter?.headerText) allTexts.push(headerFooter.headerText);
  if (headerFooter?.footerText) allTexts.push(headerFooter.footerText);
  const unsupportedScripts = detectUnsupportedPdfScripts(
    allTexts.join('\n'),
    fontRegular,
  );
  if (unsupportedScripts.length > 0) {
    return {
      ok: false,
      blockedByScript: true,
      unsupportedScripts,
      error: `PDF export blocked to prevent character loss (${unsupportedScripts.join(', ')}). Export as Standalone HTML (.html) or Word (.docx) instead.`,
    };
  }

  const warningsSet = new Set();
  const embeddedImages = new Map();

  const hf = { ...DEFAULT_HEADER_FOOTER, ...headerFooter };
  const norm = layout;

  for (const pageModel of layout.pages) {
    const page = pdfDoc.addPage([norm.widthPt, norm.heightPt]);
    const marginL = pageSettings.marginLeftPt ?? 72;
    const marginT = pageSettings.marginTopPt ?? 72;
    const marginB = pageSettings.marginBottomPt ?? 72;
    const printableW = norm.printableWidthPt;
    let cursorY = norm.heightPt - marginT;

    // Header
    if (pageModel.headerText) {
      const hTxt = normalizePdfText(pageModel.headerText);
      const hSize = Number(hf.fontSizePt) || 10;
      const w = fontRegular.widthOfTextAtSize(hTxt, hSize);
      const hx =
        hf.headerAlign === 'center'
          ? marginL + (printableW - w) / 2
          : hf.headerAlign === 'right'
            ? marginL + printableW - w
            : marginL;
      page.drawText(hTxt, {
        x: Math.max(12, hx),
        y: norm.heightPt - Math.max(18, marginT - (hf.headerSpacingPt || 24)),
        size: hSize,
        font: fontRegular,
        color: hexToRgbColor(hf.color),
      });
    }

    // Footer
    if (pageModel.footerText) {
      const fTxt = normalizePdfText(pageModel.footerText);
      const fSize = Number(hf.fontSizePt) || 10;
      const w = fontRegular.widthOfTextAtSize(fTxt, fSize);
      const fx =
        hf.footerAlign === 'center'
          ? marginL + (printableW - w) / 2
          : hf.footerAlign === 'right'
            ? marginL + printableW - w
            : marginL;
      page.drawText(fTxt, {
        x: Math.max(12, fx),
        y: Math.max(14, marginB - (hf.footerSpacingPt || 24)),
        size: fSize,
        font: fontRegular,
        color: hexToRgbColor(hf.color),
      });
    }

    const drawTextBlock = (
      node,
      {
        font = fontRegular,
        size = 11.5,
        x = marginL,
        maxW = printableW,
        prefix = '',
      } = {},
    ) => {
      const raw = prefix + node.textContent;
      const safeTxt = normalizePdfText(raw);
      const lh = Number(node.attrs?.lineHeight) || 1.5;
      const lineStep = size * lh;
      const lines = wrapTextLines(safeTxt, font, size, maxW);
      const before = (Number(node.attrs?.spaceBefore) || 0) * 0.75;
      const after = Number(node.attrs?.spaceAfter ?? 8) * 0.75;
      cursorY -= before;

      if (node.attrs?.shading) {
        const boxH = lines.length * lineStep + 4;
        page.drawRectangle({
          x: x - 3,
          y: cursorY - boxH + size,
          width: maxW + 6,
          height: boxH,
          color: hexToRgbColor(node.attrs.shading),
        });
      }

      const links = collectLinks(node);
      for (const ln of lines) {
        if (cursorY < marginB) break;
        const lw = font.widthOfTextAtSize(ln, size);
        let drawX = x;
        if (node.attrs?.align === 'center') drawX = x + (maxW - lw) / 2;
        else if (node.attrs?.align === 'right') drawX = x + maxW - lw;

        page.drawText(ln, {
          x: drawX,
          y: cursorY,
          size,
          font,
          color: rgb(0.12, 0.14, 0.16),
        });
        for (const lk of links) {
          if (ln.includes(lk.text)) {
            addLinkAnnotation(
              pdfDoc,
              page,
              [drawX, cursorY - 2, drawX + lw, cursorY + size],
              lk.href,
            );
          }
        }
        cursorY -= lineStep;
      }
      cursorY -= after;
    };

    const drawNode = async (node, indentX = marginL) => {
      const type = node.type.name;
      const availW = Math.max(80, printableW - (indentX - marginL));

      if (type === 'heading') {
        const lvl = Number(node.attrs?.level) || 1;
        const size = Math.max(12, 22 - (lvl - 1) * 2);
        drawTextBlock(node, { font: fontBold, size, x: indentX, maxW: availW });
        return;
      }
      if (type === 'paragraph') {
        const extraInd = (Number(node.attrs?.indent) || 0) * 18;
        drawTextBlock(node, {
          font: fontRegular,
          size: 11.5,
          x: indentX + extraInd,
          maxW: Math.max(60, availW - extraInd),
        });
        return;
      }
      if (type === 'code_block') {
        const safe = normalizePdfText(node.textContent);
        const lines = wrapTextLines(safe, fontMono, 9.5, availW - 12);
        const boxH = lines.length * 13 + 10;
        page.drawRectangle({
          x: indentX,
          y: cursorY - boxH + 10,
          width: availW,
          height: boxH,
          color: rgb(0.95, 0.96, 0.96),
        });
        for (const ln of lines) {
          page.drawText(ln, {
            x: indentX + 6,
            y: cursorY - 2,
            size: 9.5,
            font: fontMono,
            color: rgb(0.12, 0.14, 0.16),
          });
          cursorY -= 13;
        }
        cursorY -= 8;
        return;
      }
      if (type === 'horizontal_rule') {
        page.drawLine({
          start: { x: indentX, y: cursorY + 4 },
          end: { x: indentX + availW, y: cursorY + 4 },
          thickness: 0.75,
          color: rgb(0.82, 0.84, 0.86),
        });
        cursorY -= 14;
        return;
      }
      if (type === 'blockquote') {
        const startY = cursorY + 8;
        for (let i = 0; i < node.childCount; i++) {
          await drawNode(node.child(i), indentX + 14);
        }
        page.drawLine({
          start: { x: indentX + 4, y: startY },
          end: { x: indentX + 4, y: cursorY + 8 },
          thickness: 2.5,
          color: rgb(1, 0.79, 0.24),
        });
        return;
      }
      if (type === 'bullet_list' || type === 'ordered_list' || type === 'task_list') {
        let num = node.attrs?.order || 1;
        for (let i = 0; i < node.childCount; i++) {
          const item = node.child(i);
          const prefix =
            type === 'ordered_list'
              ? `${num++}. `
              : type === 'task_list'
                ? item.attrs.checked
                  ? '[x] '
                  : '[ ] '
                : '• ';
          for (let j = 0; j < item.childCount; j++) {
            const sub = item.child(j);
            if (j === 0 && sub.type.name === 'paragraph') {
              drawTextBlock(sub, {
                font: fontRegular,
                size: 11.5,
                x: indentX + 12,
                maxW: availW - 12,
                prefix,
              });
            } else {
              await drawNode(sub, indentX + 18);
            }
          }
        }
        return;
      }
      if (type === 'doc_image') {
        const asset = assetStore?.get(node.attrs.assetId);
        if (!asset) return;
        let pdfImg = embeddedImages.get(asset.assetId);
        if (!pdfImg) {
          if (asset.mime === 'image/png') {
            pdfImg = await pdfDoc.embedPng(asset.bytes);
          } else if (asset.mime === 'image/jpeg') {
            pdfImg = await pdfDoc.embedJpg(asset.bytes);
          } else if (asset.mime === 'image/webp') {
            const png = await convertWebpToPngBytes(asset.bytes);
            if (png) pdfImg = await pdfDoc.embedPng(png);
            else
              warningsSet.add(
                'WebP image could not be transcoded to PNG for PDF export.',
              );
          }
          if (pdfImg) embeddedImages.set(asset.assetId, pdfImg);
        }
        if (!pdfImg) return;
        let wPt = (Number(node.attrs.width) || 320) * 0.75;
        let hPt = (Number(node.attrs.height) || 240) * 0.75;
        if (wPt > availW) {
          const scale = availW / wPt;
          wPt *= scale;
          hPt *= scale;
        }
        const maxH = Math.max(40, cursorY - marginB - 20);
        if (hPt > maxH) {
          const scale = maxH / hPt;
          wPt *= scale;
          hPt *= scale;
        }
        const imgX =
          node.attrs.align === 'left'
            ? indentX
            : node.attrs.align === 'right'
              ? indentX + availW - wPt
              : indentX + (availW - wPt) / 2;
        page.drawImage(pdfImg, { x: imgX, y: cursorY - hPt, width: wPt, height: hPt });
        cursorY -= hPt + 8;
        if (node.attrs.caption) {
          const cap = normalizePdfText(node.attrs.caption);
          page.drawText(cap, {
            x: imgX,
            y: cursorY,
            size: 9.5,
            font: fontRegular,
            color: rgb(0.35, 0.38, 0.42),
          });
          cursorY -= 14;
        }
      }
    };

    for (const item of pageModel.items) {
      if (item.kind === 'node') {
        await drawNode(item.node);
      } else if (item.kind === 'table-row') {
        const row = item.row;
        const cols = Math.max(1, row.childCount);
        const colW = printableW / cols;
        const rowH = Math.max(22, item.heightPt);
        let cellX = marginL;
        for (let c = 0; c < cols; c++) {
          const cell = row.child(c);
          const span = Math.max(1, Number(cell.attrs.colspan) || 1);
          const w = Math.min(printableW - (cellX - marginL), colW * span);
          const bgHex =
            cell.attrs.background ||
            (cell.type.name === 'table_header' ? '#f3f4f6' : null);
          page.drawRectangle({
            x: cellX,
            y: cursorY - rowH + 6,
            width: w,
            height: rowH,
            color: bgHex ? hexToRgbColor(bgHex) : undefined,
            borderColor: rgb(0.79, 0.8, 0.82),
            borderWidth: 0.75,
          });
          const cellTxt = normalizePdfText(cell.textContent.trim());
          const lines = wrapTextLines(cellTxt, fontRegular, 10, Math.max(20, w - 8));
          let ty = cursorY - 8;
          for (const ln of lines.slice(0, 4)) {
            page.drawText(ln, {
              x: cellX + 4,
              y: ty,
              size: 10,
              font: cell.type.name === 'table_header' ? fontBold : fontRegular,
              color: rgb(0.12, 0.14, 0.16),
            });
            ty -= 12;
          }
          cellX += w;
        }
        cursorY -= rowH;
      }
    }
  }

  const bytes = await pdfDoc.save();
  if (bytes.length > DOCUMENT_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported PDF exceeds maximum export size limit.' };
  }
  const outName = resolveDocumentExportFilename(fileName, 'pdf');
  return {
    ok: true,
    format: 'pdf',
    fileName: outName,
    mime: 'application/pdf',
    bytes,
    blob: new Blob([bytes], { type: 'application/pdf' }),
    pageCount: layout.pageCount,
    warnings: Array.from(warningsSet),
  };
}
