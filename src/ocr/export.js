import { strToU8, zipSync } from 'fflate';
import { exportDocToDocx } from '../document/docx-export.js';
import { parseTxtToDoc } from '../document/import.js';
import { documentSchema } from '../document/schema.js';
import { OCR_LIMITS, sanitizeFilename } from './limits.js';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveOcrExportFilename(rawName, targetExt, { addSuffix = true } = {}) {
  const ext = String(targetExt || 'txt')
    .replace(/^\./, '')
    .toLowerCase();
  const safeBase = sanitizeFilename(rawName || 'ocr-result', '');
  const withoutExt =
    safeBase.replace(/\.(png|jpe?g|webp|pdf|txt|json|html?|docx|zip)$/i, '') ||
    'ocr-result';
  if (!addSuffix) {
    return `${withoutExt}.${ext}`;
  }
  const withoutSuffix = withoutExt.replace(/-ocr$/i, '') || 'ocr-result';
  return `${withoutSuffix}-ocr.${ext}`;
}

export function exportOcrTxt({
  text,
  fileName = 'ocr-result',
  customFileName = false,
} = {}) {
  const str = String(text ?? '');
  const bytes = new TextEncoder().encode(str);
  if (bytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported OCR text exceeds size limit.' };
  }
  const outName = resolveOcrExportFilename(fileName, 'txt', {
    addSuffix: !customFileName,
  });
  const mime = 'text/plain;charset=utf-8';
  return {
    ok: true,
    format: 'txt',
    fileName: outName,
    mime,
    bytes,
    blob: new Blob([bytes], { type: mime }),
    text: str,
  };
}

export function exportOcrJson({
  result,
  correctedText,
  fileName = 'ocr-result',
  customFileName = false,
} = {}) {
  if (!result) return { ok: false, error: 'No OCR result available to export.' };
  const payload = {
    sourceFile: fileName,
    languages: result.languages,
    psm: result.psm,
    confidence: result.confidence,
    lowConfidenceThreshold: result.lowConfidenceThreshold,
    lowConfidenceCount: result.lowConfidenceCount,
    sourceDimensions: result.sourceDimensions,
    region: result.region,
    durationMs: result.durationMs,
    originalText: result.text,
    correctedText: correctedText ?? result.text,
    paragraphs: result.paragraphs,
    lines: result.lines,
    words: result.words,
    warnings: result.warnings,
  };
  const json = JSON.stringify(payload, null, 2);
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported OCR JSON exceeds size limit.' };
  }
  const outName = resolveOcrExportFilename(fileName, 'json', {
    addSuffix: !customFileName,
  });
  const mime = 'application/json;charset=utf-8';
  return {
    ok: true,
    format: 'json',
    fileName: outName,
    mime,
    bytes,
    blob: new Blob([bytes], { type: mime }),
    json,
  };
}

export function exportOcrHtml({
  text,
  result,
  fileName = 'ocr-result',
  customFileName = false,
} = {}) {
  const str = String(text ?? result?.text ?? '');
  const title = resolveOcrExportFilename(fileName, 'html', {
    addSuffix: !customFileName,
  });
  const paragraphs = str
    .split(/\r?\n\r?\n/)
    .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br>')}</p>`)
    .join('\n');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.5; color: #1f2328; }
</style>
</head>
<body>
${paragraphs}
</body>
</html>`;
  const bytes = new TextEncoder().encode(html);
  if (bytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported OCR HTML exceeds size limit.' };
  }
  const mime = 'text/html;charset=utf-8';
  return {
    ok: true,
    format: 'html',
    fileName: title,
    mime,
    bytes,
    blob: new Blob([bytes], { type: mime }),
    html,
  };
}

export async function exportOcrDocx({
  text,
  fileName = 'ocr-result',
  customFileName = false,
} = {}) {
  const str = String(text ?? '');
  const doc = parseTxtToDoc(str, documentSchema);
  const outName = resolveOcrExportFilename(fileName, 'docx', {
    addSuffix: !customFileName,
  });
  return exportDocToDocx(doc, { fileName: outName });
}

export function exportBatchTxt(queueItems, { fileName = 'ocr-batch' } = {}) {
  const completed = (queueItems || []).filter((j) => j.status === 'complete' && j.result);
  if (completed.length === 0) {
    return { ok: false, error: 'No completed OCR batch items to export.' };
  }
  const combined = completed
    .map((j) => `=== ${j.fileName} ===\n${j.result.text}`)
    .join('\n\n');
  const bytes = new TextEncoder().encode(combined);
  const outName = resolveOcrExportFilename(fileName, 'txt');
  const mime = 'text/plain;charset=utf-8';
  return {
    ok: true,
    format: 'txt',
    fileName: outName,
    mime,
    bytes,
    blob: new Blob([bytes], { type: mime }),
    text: combined,
  };
}

export function exportBatchZip(queueItems, { fileName = 'ocr-batch' } = {}) {
  const completed = (queueItems || []).filter((j) => j.status === 'complete' && j.result);
  if (completed.length === 0) {
    return { ok: false, error: 'No completed OCR batch items to export.' };
  }
  const entries = {};
  for (let i = 0; i < completed.length; i++) {
    const item = completed[i];
    const name = `${i + 1}-${resolveOcrExportFilename(item.fileName, 'txt')}`;
    entries[name] = strToU8(item.result.text);
  }
  const zipBytes = zipSync(entries, { level: 6 });
  if (zipBytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Batch ZIP export exceeds size limit.' };
  }
  const outName = resolveOcrExportFilename(fileName, 'zip');
  const mime = 'application/zip';
  return {
    ok: true,
    format: 'zip',
    fileName: outName,
    mime,
    bytes: zipBytes,
    blob: new Blob([zipBytes], { type: mime }),
  };
}

export function exportPdfOcrJson({
  pageResults = [],
  fileName = 'document.pdf',
  customFileName = false,
} = {}) {
  const pages = [...(pageResults || [])].sort((a, b) => a.pageNumber - b.pageNumber);
  if (pages.length === 0) {
    return { ok: false, error: 'No completed PDF OCR pages to export.' };
  }
  const payload = {
    sourceFile: fileName,
    pageCount: pages.length,
    pages: pages.map((p) => ({
      pageNumber: p.pageNumber,
      method: p.method,
      confidence: p.confidence,
      sourceDimensions: p.sourceDimensions,
      originalText: p.text,
      correctedText: p.correctedText ?? p.text,
      lines: p.lines || [],
      words: p.words || [],
      warnings: p.warnings || [],
    })),
  };
  const json = JSON.stringify(payload, null, 2);
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported PDF OCR JSON exceeds size limit.' };
  }
  const outName = resolveOcrExportFilename(fileName, 'json', {
    addSuffix: !customFileName,
  });
  const mime = 'application/json;charset=utf-8';
  return {
    ok: true,
    format: 'json',
    fileName: outName,
    mime,
    bytes,
    blob: new Blob([bytes], { type: mime }),
    json,
  };
}

export function exportPdfOcrZip({
  pageResults = [],
  fileName = 'document.pdf',
  customFileName = false,
  useCorrected = true,
} = {}) {
  const pages = [...(pageResults || [])].sort((a, b) => a.pageNumber - b.pageNumber);
  if (pages.length === 0) {
    return { ok: false, error: 'No completed PDF OCR pages to export.' };
  }
  const entries = {};
  const baseName = resolveOcrExportFilename(fileName, 'txt', { addSuffix: true }).replace(
    /\.txt$/i,
    '',
  );
  for (const p of pages) {
    const text = useCorrected ? (p.correctedText ?? p.text ?? '') : (p.text ?? '');
    entries[`${baseName}-page-${String(p.pageNumber).padStart(3, '0')}.txt`] =
      strToU8(text);
  }
  const zipBytes = zipSync(entries, { level: 6 });
  if (zipBytes.length > OCR_LIMITS.maxExportBytes) {
    return { ok: false, error: 'PDF OCR ZIP export exceeds size limit.' };
  }
  const outName = resolveOcrExportFilename(fileName, 'zip', {
    addSuffix: !customFileName,
  });
  const mime = 'application/zip';
  return {
    ok: true,
    format: 'zip',
    fileName: outName,
    mime,
    bytes: zipBytes,
    blob: new Blob([zipBytes], { type: mime }),
  };
}
