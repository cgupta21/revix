import {
  PDF_LIMITS,
  hasPdfHeader,
  parsePageRanges,
  sanitizeFilename,
  waitForPdfLoad,
} from '../pdf/limits.js';
import { OCR_LIMITS } from './limits.js';

function resolveLocalAssetUrl(relativePath) {
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(relativePath, document.baseURI).href;
  }
  return `/${relativePath}`;
}

async function resolvePdfJs(explicitPdfJs = null) {
  if (explicitPdfJs) return explicitPdfJs;
  if (typeof window !== 'undefined') {
    const pdfjs = await import('pdfjs-dist');
    if (!pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = resolveLocalAssetUrl(
        'pdfjs/pdf.worker.min.mjs',
      );
    }
    return pdfjs;
  }
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

function isPasswordError(error) {
  return (
    error?.name === 'PasswordException' ||
    (typeof error?.code === 'number' && (error.code === 1 || error.code === 2))
  );
}

/**
 * Validates and loads a PDF document locally via PDF.js for OCR & native text extraction.
 */
export async function loadPdfDocumentForOcr(
  inputBytes,
  {
    fileName = 'document.pdf',
    maxBytes = OCR_LIMITS.maxPdfFileBytes,
    pdfjsLib = null,
  } = {},
) {
  const bytes =
    inputBytes instanceof Uint8Array
      ? new Uint8Array(inputBytes)
      : new Uint8Array(inputBytes || 0);

  if (bytes.byteLength === 0) {
    return { ok: false, error: 'PDF file is empty.' };
  }
  if (bytes.byteLength > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `PDF exceeds the ${mb} MiB OCR size limit.` };
  }
  if (!hasPdfHeader(bytes)) {
    return { ok: false, error: 'Invalid PDF header (%PDF- missing).' };
  }

  const pdfjs = await resolvePdfJs(pdfjsLib);
  const isBrowser = typeof window !== 'undefined';
  const docOptions = {
    data: new Uint8Array(bytes),
    disableAutoFetch: true,
    useSystemFonts: false,
    enableXfa: false,
    maxImageSize: OCR_LIMITS.maxPdfRenderPixels,
    canvasMaxAreaInBytes: OCR_LIMITS.maxPdfRenderPixels * 4,
  };
  if (isBrowser) {
    docOptions.cMapUrl = resolveLocalAssetUrl('pdfjs/cmaps/');
    docOptions.cMapPacked = true;
    docOptions.standardFontDataUrl = resolveLocalAssetUrl('pdfjs/standard_fonts/');
    docOptions.wasmUrl = resolveLocalAssetUrl('pdfjs/wasm/');
    docOptions.iccUrl = resolveLocalAssetUrl('pdfjs/iccs/');
  } else {
    docOptions.standardFontDataUrl = new URL(
      '../../node_modules/pdfjs-dist/standard_fonts/',
      import.meta.url,
    ).href;
    docOptions.cMapUrl = new URL(
      '../../node_modules/pdfjs-dist/cmaps/',
      import.meta.url,
    ).href;
    docOptions.cMapPacked = true;
  }

  let loadingTask;
  try {
    loadingTask = pdfjs.getDocument(docOptions);
    const pdfDoc = await waitForPdfLoad(loadingTask);
    if (!pdfDoc || pdfDoc.numPages < 1) {
      await loadingTask.destroy().catch(() => {});
      return { ok: false, error: 'PDF contains no pages.' };
    }
    if (pdfDoc.numPages > PDF_LIMITS.maxPageCount) {
      await loadingTask.destroy().catch(() => {});
      return {
        ok: false,
        error: `PDF exceeds the ${PDF_LIMITS.maxPageCount}-page limit.`,
      };
    }
    return {
      ok: true,
      pdfDoc,
      loadingTask,
      destroy: () => loadingTask.destroy().catch(() => {}),
      pdfBytes: bytes,
      pageCount: pdfDoc.numPages,
      fileName: sanitizeFilename(fileName || 'document.pdf', '.pdf'),
    };
  } catch (err) {
    try {
      await loadingTask?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
    if (isPasswordError(err)) {
      return {
        ok: false,
        encrypted: true,
        error:
          'Encrypted or password-protected PDFs cannot be processed without unlocking first.',
      };
    }
    return {
      ok: false,
      error: err?.message || 'Unable to parse PDF document for OCR.',
    };
  }
}

/**
 * Resolves a page selection scope ('current' | 'selected' | 'all' | 'range') into sorted 1-based page numbers,
 * enforcing the maximum pages-per-job limit.
 */
export function resolvePdfPageSelection({
  pageCount,
  scope = 'current',
  currentPage = 1,
  selectedPages = [],
  customRangeText = '',
  maxPagesPerJob = OCR_LIMITS.maxPdfPagesPerJob,
} = {}) {
  const total = Math.max(0, Math.floor(Number(pageCount) || 0));
  if (total < 1) {
    return { ok: false, pages: [], error: 'No PDF pages available.' };
  }

  let pages = [];
  if (scope === 'current') {
    const p = Math.max(1, Math.min(total, Math.floor(Number(currentPage) || 1)));
    pages = [p];
  } else if (scope === 'selected') {
    const valid = Array.from(
      new Set(
        (selectedPages || [])
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= total),
      ),
    ).sort((a, b) => a - b);
    if (valid.length === 0) {
      return { ok: false, pages: [], error: 'No pages are currently selected.' };
    }
    pages = valid;
  } else if (scope === 'all') {
    for (let i = 1; i <= total; i++) pages.push(i);
  } else if (scope === 'range') {
    try {
      const groups = parsePageRanges(customRangeText, total);
      const unique = new Set();
      for (const g of groups) {
        for (const idx of g.indices) {
          unique.add(idx + 1);
        }
      }
      pages = Array.from(unique).sort((a, b) => a - b);
    } catch (err) {
      return { ok: false, pages: [], error: err?.message || 'Invalid page range.' };
    }
  } else {
    return { ok: false, pages: [], error: `Unsupported page scope "${scope}".` };
  }

  if (pages.length > maxPagesPerJob) {
    return {
      ok: false,
      pages: [],
      exceedsJobLimit: true,
      error: `Selected ${pages.length} pages exceeds the ${maxPagesPerJob}-page OCR job limit. Select a smaller custom page range (e.g. 1-${maxPagesPerJob}).`,
    };
  }

  return { ok: true, pages };
}

/**
 * Extracts either original or edited PDF bytes from an active PdfWorkspaceSession,
 * requiring an explicit source choice when edits exist.
 */
export async function resolveWorkspacePdfBytes(
  pdfSession,
  { sourceChoice = 'auto' } = {},
) {
  if (!pdfSession || !pdfSession.isLoaded) {
    return { ok: false, error: 'No PDF document is currently loaded.' };
  }
  const summary = pdfSession.getOcrSourceSummary
    ? pdfSession.getOcrSourceSummary()
    : {
        loaded: true,
        fileName: pdfSession.getSummary?.().fileName || 'document.pdf',
        hasEdits: Boolean(pdfSession.hasUnsavedChanges),
        editReasons: pdfSession.hasUnsavedChanges ? ['unsaved edits'] : [],
        canUseOriginal: true,
      };

  if (summary.hasEdits && sourceChoice === 'auto') {
    return {
      ok: false,
      requiresChoice: true,
      summary,
      error: `The current PDF has ${summary.editReasons.join(', ')}. Choose whether to recognize the edited PDF or the original PDF.`,
    };
  }

  const resolvedChoice =
    sourceChoice === 'original' && summary.canUseOriginal ? 'original' : 'edited';

  if (sourceChoice === 'original' && !summary.canUseOriginal) {
    return {
      ok: false,
      error:
        'Original single-file source is unavailable because pages were reordered, inserted, or deleted. Process the current edited PDF instead.',
    };
  }

  let bytes = null;
  if (resolvedChoice === 'original' && pdfSession.getOriginalPrimaryBytes) {
    bytes = pdfSession.getOriginalPrimaryBytes();
  } else {
    bytes = await pdfSession.exportPdf();
  }

  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { ok: false, error: 'Unable to obtain PDF bytes from workspace.' };
  }

  return {
    ok: true,
    bytes,
    sourceChoice: resolvedChoice,
    fileName: summary.fileName || 'document.pdf',
    summary,
  };
}
