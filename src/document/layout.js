import { DOCUMENT_LIMITS } from './limits.js';

export const PT_PER_INCH = 72;
export const PT_PER_CM = 72 / 2.54;
export const PT_PER_MM = 72 / 25.4;

export const PAGE_SIZE_PRESETS = Object.freeze({
  A3: { label: 'A3 (297 × 420 mm)', widthPt: 841.89, heightPt: 1190.55 },
  A4: { label: 'A4 (210 × 297 mm)', widthPt: 595.28, heightPt: 841.89 },
  A5: { label: 'A5 (148 × 210 mm)', widthPt: 419.53, heightPt: 595.28 },
  Letter: { label: 'Letter (8.5 × 11 in)', widthPt: 612, heightPt: 792 },
  Legal: { label: 'Legal (8.5 × 14 in)', widthPt: 612, heightPt: 1008 },
});

export const MARGIN_PRESETS = Object.freeze({
  normal: { label: 'Normal (1 in)', topPt: 72, bottomPt: 72, leftPt: 72, rightPt: 72 },
  narrow: { label: 'Narrow (0.5 in)', topPt: 36, bottomPt: 36, leftPt: 36, rightPt: 36 },
  moderate: { label: 'Moderate', topPt: 72, bottomPt: 72, leftPt: 54, rightPt: 54 },
  wide: { label: 'Wide', topPt: 72, bottomPt: 72, leftPt: 144, rightPt: 144 },
});

export const DEFAULT_PAGE_SETTINGS = Object.freeze({
  preset: 'A4',
  orientation: 'portrait',
  unit: 'mm',
  widthPt: PAGE_SIZE_PRESETS.A4.widthPt,
  heightPt: PAGE_SIZE_PRESETS.A4.heightPt,
  marginPreset: 'normal',
  marginTopPt: 72,
  marginBottomPt: 72,
  marginLeftPt: 72,
  marginRightPt: 72,
});

export const DEFAULT_HEADER_FOOTER = Object.freeze({
  headerText: '',
  footerText: '',
  headerAlign: 'left',
  footerAlign: 'center',
  fontSizePt: 10,
  color: '#57606a',
  showPageNumbers: true,
  pageNumberFormat: 'pageOf', // 'pageOf' | 'pageOnly'
  differentFirstPage: false,
  headerSpacingPt: 24,
  footerSpacingPt: 24,
});

export function toPoints(value, unit = 'pt') {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  if (unit === 'in') return num * PT_PER_INCH;
  if (unit === 'cm') return num * PT_PER_CM;
  if (unit === 'mm') return num * PT_PER_MM;
  return num;
}

export function fromPoints(pt, unit = 'pt') {
  const num = Number(pt);
  if (!Number.isFinite(num)) return 0;
  if (unit === 'in') return num / PT_PER_INCH;
  if (unit === 'cm') return num / PT_PER_CM;
  if (unit === 'mm') return num / PT_PER_MM;
  return num;
}

export function getPageDimensionsPt(settings = DEFAULT_PAGE_SETTINGS) {
  const baseW = Number(settings.widthPt) || PAGE_SIZE_PRESETS.A4.widthPt;
  const baseH = Number(settings.heightPt) || PAGE_SIZE_PRESETS.A4.heightPt;
  if (settings.orientation === 'landscape') {
    return {
      widthPt: Math.max(baseW, baseH),
      heightPt: Math.min(baseW, baseH),
    };
  }
  return {
    widthPt: Math.min(baseW, baseH),
    heightPt: Math.max(baseW, baseH),
  };
}

export function normalizePageSettings(raw = {}) {
  const preset = PAGE_SIZE_PRESETS[raw.preset]
    ? raw.preset
    : raw.preset === 'Custom'
      ? 'Custom'
      : 'A4';
  const baseDims = PAGE_SIZE_PRESETS[preset];
  const widthPt = baseDims
    ? baseDims.widthPt
    : Math.max(144, Math.min(2400, Number(raw.widthPt) || 595.28));
  const heightPt = baseDims
    ? baseDims.heightPt
    : Math.max(144, Math.min(2400, Number(raw.heightPt) || 841.89));
  const orientation = raw.orientation === 'landscape' ? 'landscape' : 'portrait';
  const unit = ['pt', 'mm', 'cm', 'in'].includes(raw.unit) ? raw.unit : 'mm';

  const marginPreset = MARGIN_PRESETS[raw.marginPreset]
    ? raw.marginPreset
    : raw.marginPreset === 'custom'
      ? 'custom'
      : 'normal';
  const mp = MARGIN_PRESETS[marginPreset];
  const marginTopPt = mp ? mp.topPt : Math.max(0, Number(raw.marginTopPt) || 0);
  const marginBottomPt = mp ? mp.bottomPt : Math.max(0, Number(raw.marginBottomPt) || 0);
  const marginLeftPt = mp ? mp.leftPt : Math.max(0, Number(raw.marginLeftPt) || 0);
  const marginRightPt = mp ? mp.rightPt : Math.max(0, Number(raw.marginRightPt) || 0);

  return {
    preset,
    orientation,
    unit,
    widthPt,
    heightPt,
    marginPreset,
    marginTopPt,
    marginBottomPt,
    marginLeftPt,
    marginRightPt,
  };
}

export function validatePageSettings(settings) {
  const norm = normalizePageSettings(settings);
  const { widthPt, heightPt } = getPageDimensionsPt(norm);
  const printableW = widthPt - norm.marginLeftPt - norm.marginRightPt;
  const printableH = heightPt - norm.marginTopPt - norm.marginBottomPt;
  if (
    printableW < DOCUMENT_LIMITS.minPrintableWidthPt ||
    printableH < DOCUMENT_LIMITS.minPrintableHeightPt
  ) {
    return {
      valid: false,
      error:
        'Margins leave insufficient printable area (minimum 1 inch width and height required).',
    };
  }
  return {
    valid: true,
    settings: norm,
    widthPt,
    heightPt,
    printableWidthPt: printableW,
    printableHeightPt: printableH,
  };
}

export function formatHeaderFooterLine(template, pageNumber, totalPages, options = {}) {
  const base = String(template || '')
    .replace(/\{\{page\}\}/gi, String(pageNumber))
    .replace(/\{\{total\}\}/gi, String(totalPages));
  if (!options.appendPageNumber) return base;
  const numStr =
    options.pageNumberFormat === 'pageOnly'
      ? `Page ${pageNumber}`
      : `Page ${pageNumber} of ${totalPages}`;
  if (/\{\{page\}\}/i.test(String(template || ''))) return base;
  return base ? `${base}  ·  ${numStr}` : numStr;
}

function estimateTextLines(text, maxWidthPt, fontSizePt = 11) {
  const str = String(text || '');
  if (!str) return 1;
  const charsPerLine = Math.max(12, Math.floor(maxWidthPt / (fontSizePt * 0.52)));
  let lines = 0;
  for (const para of str.split('\n')) {
    lines += Math.max(1, Math.ceil(para.length / charsPerLine));
  }
  return lines;
}

function estimateNodeHeightPt(node, printableW, printableH) {
  const type = node.type?.name;
  if (type === 'page_break') return 0;
  if (type === 'horizontal_rule') return 16;
  if (type === 'doc_image') {
    const pxToPt = 0.75;
    const rawW = (Number(node.attrs?.width) || 320) * pxToPt;
    const rawH = (Number(node.attrs?.height) || 240) * pxToPt;
    const scale = rawW > printableW ? printableW / rawW : 1;
    const scaledH = Math.min(printableH - 24, rawH * scale);
    const captionH = node.attrs?.caption ? 18 : 0;
    return Math.max(24, scaledH + captionH + 14);
  }
  if (type === 'heading') {
    const lvl = Number(node.attrs?.level) || 1;
    const fontPt = Math.max(11, 24 - (lvl - 1) * 2.2);
    const lh = Number(node.attrs?.lineHeight) || 1.3;
    const lines = estimateTextLines(node.textContent, printableW, fontPt);
    return lines * fontPt * lh + (Number(node.attrs?.spaceAfter) || 10) + 6;
  }
  if (type === 'paragraph') {
    const fontPt = 11.5;
    const lh = Number(node.attrs?.lineHeight) || 1.5;
    const indentPt = (Number(node.attrs?.indent) || 0) * 18;
    const lines = estimateTextLines(
      node.textContent,
      Math.max(80, printableW - indentPt),
      fontPt,
    );
    const before = Number(node.attrs?.spaceBefore) || 0;
    const after = Number(node.attrs?.spaceAfter ?? 8);
    return lines * fontPt * lh + before * 0.75 + after * 0.75;
  }
  if (type === 'code_block') {
    const lines = estimateTextLines(node.textContent, printableW - 16, 10);
    return lines * 14 + 20;
  }
  if (type === 'blockquote') {
    let h = 10;
    node.forEach((child) => {
      h += estimateNodeHeightPt(child, Math.max(80, printableW - 20), printableH);
    });
    return h;
  }
  if (type === 'bullet_list' || type === 'ordered_list' || type === 'task_list') {
    let h = 6;
    node.forEach((item) => {
      item.forEach((child) => {
        h += estimateNodeHeightPt(child, Math.max(80, printableW - 22), printableH);
      });
    });
    return h;
  }
  if (type === 'table') {
    let h = 8;
    node.forEach((row) => {
      h += estimateTableRowHeightPt(row, printableW);
    });
    return h;
  }
  return 20;
}

function estimateTableRowHeightPt(row, printableW) {
  const cols = Math.max(1, row.childCount);
  const colW = Math.max(40, printableW / cols - 8);
  let maxLines = 1;
  row.forEach((cell) => {
    const lines = estimateTextLines(cell.textContent, colW, 10.5);
    if (lines > maxLines) maxLines = lines;
  });
  return maxLines * 14 + 12;
}

/**
 * Computes deterministic paginated layout from the authoritative ProseMirror document.
 */
export function paginateDocument(
  doc,
  pageSettings = DEFAULT_PAGE_SETTINGS,
  headerFooter = DEFAULT_HEADER_FOOTER,
) {
  const validation = validatePageSettings(pageSettings);
  const { widthPt, heightPt, printableWidthPt, printableHeightPt } = validation.valid
    ? validation
    : {
        widthPt: PAGE_SIZE_PRESETS.A4.widthPt,
        heightPt: PAGE_SIZE_PRESETS.A4.heightPt,
        printableWidthPt: 451.28,
        printableHeightPt: 697.89,
      };

  const pages = [];
  let currentItems = [];
  let usedH = 0;
  let truncated = false;

  const pushPage = () => {
    if (pages.length >= DOCUMENT_LIMITS.maxPaginationPages) {
      truncated = true;
      return false;
    }
    pages.push({
      pageNumber: pages.length + 1,
      items: currentItems,
    });
    currentItems = [];
    usedH = 0;
    return true;
  };

  const childCount = doc ? doc.childCount : 0;
  for (let i = 0; i < childCount; i++) {
    if (truncated) break;
    const node = doc.child(i);
    const type = node.type?.name;

    if (type === 'page_break') {
      if (!pushPage()) break;
      continue;
    }

    if (type === 'table') {
      const headerRow =
        node.firstChild && node.firstChild.firstChild?.type?.name === 'table_header'
          ? node.firstChild
          : null;
      const rowCount = node.childCount;
      for (let r = 0; r < rowCount; r++) {
        const row = node.child(r);
        const rowH = estimateTableRowHeightPt(row, printableWidthPt);
        if (usedH > 0 && usedH + rowH > printableHeightPt) {
          if (!pushPage()) break;
          if (headerRow && r > 0) {
            const hdrH = estimateTableRowHeightPt(headerRow, printableWidthPt);
            currentItems.push({
              kind: 'table-row',
              row: headerRow,
              isRepeatedHeader: true,
              heightPt: hdrH,
            });
            usedH += hdrH;
          }
        }
        currentItems.push({
          kind: 'table-row',
          row,
          isRepeatedHeader: false,
          heightPt: rowH,
        });
        usedH += rowH;
      }
      continue;
    }

    const blockH = estimateNodeHeightPt(node, printableWidthPt, printableHeightPt);
    // Keep-with-next for headings: avoid orphaned heading at bottom of page
    let minNeeded = blockH;
    if (type === 'heading' && i + 1 < childCount) {
      const nextNode = doc.child(i + 1);
      if (nextNode.type?.name !== 'page_break') {
        const nextMin = Math.min(
          36,
          estimateNodeHeightPt(nextNode, printableWidthPt, printableHeightPt),
        );
        minNeeded += nextMin;
      }
    }

    if (usedH > 0 && usedH + minNeeded > printableHeightPt) {
      if (!pushPage()) break;
    }

    currentItems.push({ kind: 'node', node, heightPt: blockH });
    usedH += blockH;
  }

  if (!truncated && (currentItems.length > 0 || pages.length === 0)) {
    pushPage();
  }

  const totalPages = pages.length;
  for (const p of pages) {
    const hideFirst = Boolean(headerFooter.differentFirstPage && p.pageNumber === 1);
    p.headerText = hideFirst
      ? ''
      : formatHeaderFooterLine(headerFooter.headerText, p.pageNumber, totalPages, {
          appendPageNumber: false,
        });
    p.footerText = hideFirst
      ? ''
      : formatHeaderFooterLine(headerFooter.footerText, p.pageNumber, totalPages, {
          appendPageNumber: Boolean(headerFooter.showPageNumbers),
          pageNumberFormat: headerFooter.pageNumberFormat,
        });
  }

  return {
    pages,
    pageCount: totalPages,
    widthPt,
    heightPt,
    printableWidthPt,
    printableHeightPt,
    truncated,
  };
}
