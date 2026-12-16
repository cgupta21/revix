import fontkit from '@pdf-lib/fontkit';
import {
  PDFDocument,
  PDFName,
  TextRenderingMode,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setTextRenderingMode,
} from 'pdf-lib';
import {
  detectUnsupportedPdfScripts,
  loadLocalUnicodeFonts,
} from '../document/pdf-export.js';
import { removeActivePdfContent } from '../pdf/export-security.js';
import { OCR_LIMITS, sanitizeFilename } from './limits.js';

export function resolveSearchablePdfFilename(
  rawName = 'document.pdf',
  { customFileName = false } = {},
) {
  const safeBase = sanitizeFilename(rawName || 'document', '');
  const withoutExt = safeBase.replace(/\.pdf$/i, '') || 'document';
  if (customFileName) {
    return `${withoutExt}.pdf`;
  }
  const withoutSuffix = withoutExt.replace(/-searchable$/i, '') || 'document';
  return `${withoutSuffix}-searchable.pdf`;
}

function inspectSignatureWarnings(pdfDoc) {
  const warnings = [
    'Exporting a modified PDF can invalidate existing digital signatures.',
  ];
  try {
    const acroForm = pdfDoc.catalog.lookup(PDFName.of('AcroForm'));
    if (acroForm && typeof acroForm.toString === 'function') {
      const text = acroForm.toString();
      if (text.includes('/Sig')) {
        warnings.unshift(
          'This PDF contains digital signature fields; saving a searchable copy will invalidate existing cryptographic signatures.',
        );
      }
    }
  } catch {
    // Best-effort inspection
  }
  return warnings;
}

/**
 * Generates a searchable PDF by preserving the original visual PDF pages,
 * vector content, annotations, links, forms, dimensions, and rotations,
 * and adding an invisible PDF text layer (TextRenderingMode.Invisible / `3 Tr`)
 * strictly on pages recognized via OCR (never duplicating native text pages).
 *
 * Uses original OCR word geometry (`word.pdfBox`) rather than arbitrary paragraph-level
 * text edits so selectable bounding boxes remain aligned with visual glyphs.
 */
export async function generateSearchablePdf({
  pdfBytes,
  pageResults = [],
  fileName = 'document.pdf',
  customFileName = false,
  allowSupportedSubset = false,
  allowDuplicateNativeOverlay = false,
  allowRepeatedSearchableExport = false,
  fontBytes = null,
} = {}) {
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) {
    return { ok: false, error: 'Source PDF bytes are missing or empty.' };
  }

  let pdfDoc;
  try {
    pdfDoc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: false,
      updateMetadata: false,
    });
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Unable to load source PDF for searchable export.',
    };
  }

  const ocrPages = (pageResults || []).filter(
    (p) => p && p.method === 'ocr' && Array.isArray(p.words) && p.words.length > 0,
  );
  const nativePagesCount = (pageResults || []).filter(
    (p) => p?.method === 'native',
  ).length;

  const loadedFonts = fontBytes || (await loadLocalUnicodeFonts());
  pdfDoc.registerFontkit(fontkit);
  const embeddedFont = await pdfDoc.embedFont(loadedFonts.regular, { subset: false });

  // Validate scripts on all OCR words to be embedded
  const combinedOcrText = ocrPages
    .map((p) => p.words.map((w) => w.text).join(' '))
    .join('\n');
  const unsupportedScripts = detectUnsupportedPdfScripts(combinedOcrText, embeddedFont);
  if (unsupportedScripts.length > 0 && !allowSupportedSubset) {
    return {
      ok: false,
      blockedByScript: true,
      unsupportedScripts,
      error: `Searchable PDF export blocked: Liberation Sans cannot reliably embed/shape ${unsupportedScripts.join(', ')}. Export UTF-8 TXT, JSON, HTML, or DOCX instead, or enable supported-subset export.`,
    };
  }

  const warnings = inspectSignatureWarnings(pdfDoc);
  const alreadyMarkedSearchable = pdfDoc.catalog.has(PDFName.of('REVIXSearchableOcr'));
  if (alreadyMarkedSearchable && !allowRepeatedSearchableExport) {
    return {
      ok: false,
      duplicatePrevented: true,
      error:
        'This PDF already contains a REVIX searchable OCR text layer. Re-exporting would duplicate text layers.',
    };
  }

  const eligibleOcrPages = [];
  let skippedNativeOverlapCount = 0;
  for (const p of ocrPages) {
    if (p.classification?.hasUsableText && !allowDuplicateNativeOverlay) {
      skippedNativeOverlapCount++;
      continue;
    }
    eligibleOcrPages.push(p);
  }
  if (skippedNativeOverlapCount > 0) {
    warnings.push(
      `Skipped adding duplicate OCR text layers on ${skippedNativeOverlapCount} page(s) that already contain usable native PDF text.`,
    );
  }

  if (eligibleOcrPages.some((p) => p.hasTextCorrections)) {
    warnings.push(
      'Searchable PDF text layer uses original OCR word positions rather than manual paragraph text edits.',
    );
  }
  if (unsupportedScripts.length > 0 && allowSupportedSubset) {
    warnings.push(
      `Supported-subset mode skipped words containing unsupported scripts (${unsupportedScripts.join(', ')}).`,
    );
  }

  let embeddedWordCount = 0;
  let skippedWordCount = 0;
  const pageCount = pdfDoc.getPageCount();

  for (const pageResult of eligibleOcrPages) {
    const pageIdx = pageResult.pageNumber - 1;
    if (pageIdx < 0 || pageIdx >= pageCount) continue;
    const pdfPage = pdfDoc.getPage(pageIdx);

    pdfPage.pushOperators(
      pushGraphicsState(),
      setTextRenderingMode(TextRenderingMode.Invisible),
    );

    for (const word of pageResult.words) {
      const rawWord = String(word?.text || '')
        .normalize('NFC')
        .trim();
      if (!rawWord) continue;
      if (detectUnsupportedPdfScripts(rawWord, embeddedFont).length > 0) {
        skippedWordCount++;
        continue;
      }

      const box = word.pdfBox;
      if (!box) continue;

      const boxH = Math.max(4, Number(box.boxHeightPt) || 10);
      const boxW = Math.max(2, Number(box.boxWidthPt) || 10);
      let fontSize = Math.max(4, Math.min(72, boxH * 0.85));
      try {
        const measuredW = embeddedFont.widthOfTextAtSize(rawWord, fontSize);
        if (measuredW > boxW * 1.15 && measuredW > 0) {
          fontSize = Math.max(3, fontSize * (boxW / measuredW));
        }
        pdfPage.drawText(rawWord, {
          x: box.baselineX,
          y: box.baselineY,
          size: fontSize,
          font: embeddedFont,
          color: rgb(0, 0, 0),
          rotate: degrees(box.angleDeg || 0),
        });
        embeddedWordCount++;
      } catch {
        skippedWordCount++;
      }
    }

    pdfPage.pushOperators(popGraphicsState());
  }

  if (embeddedWordCount > 0) {
    pdfDoc.catalog.set(PDFName.of('REVIXSearchableOcr'), PDFName.of('True'));
  }

  removeActivePdfContent(pdfDoc);
  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  if (outBytes.byteLength > OCR_LIMITS.maxExportBytes) {
    return {
      ok: false,
      error: `Searchable PDF (${outBytes.byteLength} bytes) exceeds the export size limit.`,
    };
  }

  const outName = resolveSearchablePdfFilename(fileName, { customFileName });
  const mime = 'application/pdf';
  return {
    ok: true,
    format: 'pdf',
    fileName: outName,
    mime,
    bytes: outBytes,
    blob: new Blob([outBytes], { type: mime }),
    warnings,
    geometrySource: 'original-ocr-words',
    stats: {
      ocrPagesCount: eligibleOcrPages.length,
      nativePagesPreserved: nativePagesCount + skippedNativeOverlapCount,
      embeddedWordCount,
      skippedWordCount,
    },
  };
}
