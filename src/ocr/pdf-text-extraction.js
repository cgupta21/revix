import { OCR_LIMITS } from './limits.js';
import { applyAffineMatrix, computeViewportMatrix } from './pdf-coordinates.js';
import { computeTextStats } from './results.js';

const PAGE_NUMBER_ONLY_RE = /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i;

/**
 * Classifies a PDF page's native text layer as usable, minimal/page-number-only, or empty.
 */
export function classifyPageTextLayer(textContent) {
  const items = Array.isArray(textContent?.items) ? textContent.items : [];
  const rawJoined = items
    .map((it) => String(it?.str || ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!rawJoined) {
    return {
      hasUsableText: false,
      isEmpty: true,
      isMinimal: false,
      meaningfulChars: 0,
      wordCount: 0,
      reason: 'No native text layer found on page.',
    };
  }

  const withoutSpaces = rawJoined.replace(/\s+/g, '');
  const meaningfulChars = withoutSpaces.length;
  const words = rawJoined.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  if (PAGE_NUMBER_ONLY_RE.test(rawJoined)) {
    return {
      hasUsableText: false,
      isEmpty: false,
      isMinimal: true,
      meaningfulChars,
      wordCount,
      reason: 'Native text contains only a page number.',
    };
  }

  if (meaningfulChars < OCR_LIMITS.nativeTextMinMeaningfulChars && wordCount < 5) {
    return {
      hasUsableText: false,
      isEmpty: false,
      isMinimal: true,
      meaningfulChars,
      wordCount,
      reason: `Native text is minimal (${meaningfulChars} characters, ${wordCount} words).`,
    };
  }

  return {
    hasUsableText: true,
    isEmpty: false,
    isMinimal: false,
    meaningfulChars,
    wordCount,
    reason: 'Usable native PDF text layer detected.',
  };
}

/**
 * Extracts structured native text from a PDF.js page proxy, preserving Unicode text,
 * item positions, line/paragraph breaks, and rotated/cropped viewport geometry.
 * Does not fabricate OCR confidence scores.
 */
export async function extractNativePageText(
  pageProxy,
  { pageNumber = 1, viewport = null } = {},
) {
  const startedAt = Date.now();
  const baseViewport =
    viewport ||
    pageProxy.getViewport({
      scale: 1,
      rotation: pageProxy.rotate || 0,
    });
  const viewportMeta = {
    width: baseViewport.width,
    height: baseViewport.height,
    transform: baseViewport.transform,
    viewBox: baseViewport.viewBox || [0, 0, baseViewport.width, baseViewport.height],
    scale: baseViewport.scale || 1,
    rotation: baseViewport.rotation || 0,
  };

  const textContent = await pageProxy.getTextContent({ includeMarkedContent: false });
  const classification = classifyPageTextLayer(textContent);

  const positionedItems = [];
  for (const item of textContent?.items || []) {
    const str = String(item?.str || '');
    if (!str && !item?.hasEOL) continue;
    const tx = Array.isArray(item?.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
    const pdfX = Number(tx[4]) || 0;
    const pdfY = Number(tx[5]) || 0;
    const fontHeight = Math.max(1, Math.hypot(Number(tx[2]) || 0, Number(tx[3]) || 1));
    const itemWidthPt = Math.max(0, Number(item?.width) || 0);
    const vpStart = applyAffineMatrix(viewportMeta.transform, pdfX, pdfY);
    const vpEnd = applyAffineMatrix(viewportMeta.transform, pdfX + itemWidthPt, pdfY);
    const x0 = Math.min(vpStart.x, vpEnd.x);
    const x1 = Math.max(vpStart.x, vpEnd.x);
    const y1 = Math.max(vpStart.y, vpEnd.y);
    const y0 = y1 - fontHeight * (viewportMeta.scale || 1);

    positionedItems.push({
      str,
      hasEOL: Boolean(item?.hasEOL),
      x: vpStart.x,
      y: vpStart.y,
      fontHeight,
      bbox: {
        x0: Math.round(x0),
        y0: Math.round(y0),
        x1: Math.round(x1),
        y1: Math.round(y1),
      },
      pdfX,
      pdfY,
    });
  }

  // Group into lines by Y proximity in viewport coordinates (top-to-bottom, left-to-right)
  const lines = [];
  const sorted = [...positionedItems].sort((a, b) => a.y - b.y || a.x - b.x);
  let currentLine = null;
  for (const item of sorted) {
    if (!item.str.trim() && !item.hasEOL) continue;
    const tol = Math.max(4, item.fontHeight * 0.45);
    if (!currentLine || Math.abs(item.y - currentLine.y) > tol) {
      currentLine = { y: item.y, fontHeight: item.fontHeight, items: [] };
      lines.push(currentLine);
    }
    currentLine.items.push(item);
  }

  const outputLines = [];
  const textBlocks = [];
  let prevLineY = null;
  let prevLineHeight = 12;

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let lineText = '';
    let prevEndX = null;
    for (const item of line.items) {
      if (!item.str) continue;
      if (
        prevEndX !== null &&
        item.x - prevEndX > Math.max(2, item.fontHeight * 0.25) &&
        !lineText.endsWith(' ') &&
        !item.str.startsWith(' ')
      ) {
        lineText += ' ';
      }
      lineText += item.str;
      prevEndX = item.bbox.x1;
    }
    const cleaned = lineText.replace(/[ \t]+/g, ' ').trim();
    if (!cleaned) continue;

    if (prevLineY !== null && line.y - prevLineY > Math.max(14, prevLineHeight * 1.5)) {
      textBlocks.push('');
    }
    textBlocks.push(cleaned);
    outputLines.push({
      text: cleaned,
      confidence: null,
      bbox: {
        x0: Math.min(...line.items.map((i) => i.bbox.x0)),
        y0: Math.min(...line.items.map((i) => i.bbox.y0)),
        x1: Math.max(...line.items.map((i) => i.bbox.x1)),
        y1: Math.max(...line.items.map((i) => i.bbox.y1)),
      },
    });
    prevLineY = line.y;
    prevLineHeight = line.fontHeight;
  }

  const fullText = textBlocks
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const stats = computeTextStats(fullText);

  return {
    pageNumber,
    method: 'native',
    isNative: true,
    classification,
    text: fullText,
    lines: outputLines,
    words: [],
    confidence: null,
    lowConfidenceCount: 0,
    sourceDimensions: {
      width: Math.round(viewportMeta.width),
      height: Math.round(viewportMeta.height),
    },
    viewportMeta: computeViewportMatrix({
      viewBox: viewportMeta.viewBox,
      scale: viewportMeta.scale,
      rotation: viewportMeta.rotation,
    }),
    stats,
    durationMs: Math.max(0, Date.now() - startedAt),
    warnings: [],
  };
}
