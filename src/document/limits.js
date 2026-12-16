import { formatBytes, sanitizeFilename } from '../pdf/limits.js';

export { formatBytes, sanitizeFilename };

export const DOCUMENT_LIMITS = Object.freeze({
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxTextLength: 500_000,
  maxNodeCount: 20_000,
  maxNestingDepth: 16,
  maxHistoryDepth: 100,
  maxHistoryMemoryBytes: 16 * 1024 * 1024,
  maxImportLines: 50_000,
  maxSearchResults: 2_000,
  minZoomPercent: 50,
  maxZoomPercent: 200,
  zoomStepPercent: 25,
  // Phase 06B — Advanced element limits
  maxTablesPerDoc: 50,
  maxTableRows: 200,
  maxTableCols: 20,
  maxTableCells: 2_000,
  maxCellSpan: 20,
  maxImagesPerDoc: 50,
  maxImageFileBytes: 10 * 1024 * 1024,
  maxImageDimension: 8192,
  maxImagePixels: 24_000_000,
  maxCumulativeImageMemoryBytes: 64 * 1024 * 1024,
  maxClipboardBytes: 8 * 1024 * 1024,
  maxExportBytes: 64 * 1024 * 1024,
  // Phase 06C — DOCX & pagination limits
  maxDocxCompressedBytes: 15 * 1024 * 1024,
  maxDocxUncompressedBytes: 50 * 1024 * 1024,
  maxDocxEntries: 500,
  maxZipCompressionRatio: 100,
  maxDocxXmlBytes: 10 * 1024 * 1024,
  maxXmlDepth: 64,
  maxPaginationPages: 500,
  minPrintableWidthPt: 72,
  minPrintableHeightPt: 72,
});

export const SUPPORTED_DOCUMENT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'html',
  'htm',
  'docx',
]);

export function validateDocumentInput({ bytes, fileName = '' }) {
  if (!(bytes instanceof Uint8Array)) {
    return { valid: false, error: 'Document input must be a byte buffer.' };
  }
  if (bytes.length > DOCUMENT_LIMITS.maxFileSizeBytes) {
    const mb = Math.round(DOCUMENT_LIMITS.maxFileSizeBytes / (1024 * 1024));
    return { valid: false, error: `Document exceeds the ${mb} MiB size limit.` };
  }
  const ext = String(fileName || '')
    .split('.')
    .pop()
    .toLowerCase();
  if (ext && !SUPPORTED_DOCUMENT_EXTENSIONS.has(ext)) {
    return { valid: false, error: `Unsupported document extension: .${ext}` };
  }
  return {
    valid: true,
    ext: ext || 'txt',
    fileName: sanitizeFilename(fileName || 'Untitled.txt', ''),
  };
}

export function validateDocumentTree(doc) {
  if (!doc) {
    return { valid: false, error: 'Document is empty.' };
  }
  let nodeCount = 0;
  let textLength = 0;
  let maxDepth = 0;
  let tableCount = 0;
  let totalTableCells = 0;
  let imageCount = 0;

  function walk(node, depth) {
    nodeCount++;
    if (depth > maxDepth) {
      maxDepth = depth;
    }
    if (nodeCount > DOCUMENT_LIMITS.maxNodeCount) {
      throw new Error(
        `Document exceeds maximum node limit (${DOCUMENT_LIMITS.maxNodeCount}).`,
      );
    }
    if (maxDepth > DOCUMENT_LIMITS.maxNestingDepth) {
      throw new Error(
        `Document exceeds maximum nesting depth (${DOCUMENT_LIMITS.maxNestingDepth}).`,
      );
    }

    const typeName = node.type?.name;
    if (typeName === 'table') {
      tableCount++;
      if (tableCount > DOCUMENT_LIMITS.maxTablesPerDoc) {
        throw new Error(
          `Document exceeds maximum table limit (${DOCUMENT_LIMITS.maxTablesPerDoc}).`,
        );
      }
      if (node.childCount > DOCUMENT_LIMITS.maxTableRows) {
        throw new Error(
          `Table exceeds maximum row limit (${DOCUMENT_LIMITS.maxTableRows}).`,
        );
      }
      node.forEach((row) => {
        if (row.childCount > DOCUMENT_LIMITS.maxTableCols) {
          throw new Error(
            `Table exceeds maximum column limit (${DOCUMENT_LIMITS.maxTableCols}).`,
          );
        }
      });
    } else if (typeName === 'table_cell' || typeName === 'table_header') {
      totalTableCells++;
      if (totalTableCells > DOCUMENT_LIMITS.maxTableCells) {
        throw new Error(
          `Document exceeds maximum table cell limit (${DOCUMENT_LIMITS.maxTableCells}).`,
        );
      }
      const colspan = Number(node.attrs?.colspan) || 1;
      const rowspan = Number(node.attrs?.rowspan) || 1;
      if (
        colspan < 1 ||
        rowspan < 1 ||
        colspan > DOCUMENT_LIMITS.maxCellSpan ||
        rowspan > DOCUMENT_LIMITS.maxCellSpan
      ) {
        throw new Error(
          `Table cell span exceeds maximum limit (${DOCUMENT_LIMITS.maxCellSpan}).`,
        );
      }
    } else if (typeName === 'doc_image') {
      imageCount++;
      if (imageCount > DOCUMENT_LIMITS.maxImagesPerDoc) {
        throw new Error(
          `Document exceeds maximum embedded image limit (${DOCUMENT_LIMITS.maxImagesPerDoc}).`,
        );
      }
    }

    if (node.isText) {
      textLength += node.text.length;
      if (textLength > DOCUMENT_LIMITS.maxTextLength) {
        throw new Error(
          `Document exceeds maximum text length (${DOCUMENT_LIMITS.maxTextLength} characters).`,
        );
      }
      return;
    }
    node.forEach((child) => walk(child, depth + 1));
  }

  try {
    walk(doc, 0);
    return {
      valid: true,
      nodeCount,
      textLength,
      maxDepth,
      tableCount,
      totalTableCells,
      imageCount,
    };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}
