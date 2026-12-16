export {
  OCR_LANGUAGES,
  formatLanguageSpec,
  getApprovedModelUrl,
  getLanguageByCode,
  isApprovedModelUrl,
  normalizeLanguageSelection,
  searchLanguages,
} from './languages.js';
export {
  OCR_LIMITS,
  SUPPORTED_OCR_IMAGE_MIMES,
  detectOcrImageSignature,
  validateOcrImageInput,
} from './limits.js';
export {
  OCR_MODEL_CACHE_DB,
  OCR_MODEL_CACHE_VERSION,
  OcrModelCache,
  isValidGzipModelBytes,
} from './model-cache.js';
export {
  DEFAULT_PREPROCESSING_OPTIONS,
  cropRgbaRegion,
  preprocessRgbaImage,
} from './preprocessing.js';
export { runOcrRecognition } from './recognition.js';
export {
  computeTextStats,
  mapPreprocessedBoxToSource,
  normalizeOcrResult,
} from './results.js';
export { OcrSession } from './session.js';
export { OCR_PSM_MODES, OcrWorkerManager } from './worker-manager.js';
export {
  exportBatchTxt,
  exportBatchZip,
  exportOcrDocx,
  exportOcrHtml,
  exportOcrJson,
  exportOcrTxt,
  exportPdfOcrJson,
  exportPdfOcrZip,
  resolveOcrExportFilename,
} from './export.js';
export {
  applyAffineMatrix,
  computeViewportMatrix,
  invertAffineMatrix,
  mapImageBoxToPdfSpace,
  mapPdfBoxToImageSpace,
} from './pdf-coordinates.js';
export { PdfOcrQueue } from './pdf-queue.js';
export {
  computePdfRenderConfig,
  recognizePdfPage,
  renderPdfPageToRgba,
} from './pdf-recognition.js';
export {
  loadPdfDocumentForOcr,
  resolvePdfPageSelection,
  resolveWorkspacePdfBytes,
} from './pdf-source.js';
export { classifyPageTextLayer, extractNativePageText } from './pdf-text-extraction.js';
export { generateSearchablePdf, resolveSearchablePdfFilename } from './searchable-pdf.js';
