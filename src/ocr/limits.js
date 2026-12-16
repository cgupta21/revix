import { parseImageDimensions } from '../document/assets.js';
import { formatBytes, sanitizeFilename } from '../pdf/limits.js';

export { formatBytes, sanitizeFilename };

export const OCR_LIMITS = Object.freeze({
  maxImageFileBytes: 15 * 1024 * 1024,
  maxImageDimension: 8192,
  maxImagePixels: 24_000_000,
  maxPreprocessPixels: 24_000_000,
  maxUpscaleFactor: 3,
  maxQueueSize: 20,
  maxBatchImageBytes: 128 * 1024 * 1024,
  maxConcurrentWorkers: 1,
  maxModelDownloadBytes: 60 * 1024 * 1024,
  maxDecompressedModelBytes: 120 * 1024 * 1024,
  maxModelCacheBytes: 250 * 1024 * 1024,
  maxRecognizedTextChars: 1_000_000,
  recognitionTimeoutMs: 90_000,
  maxExportBytes: 32 * 1024 * 1024,
  lowConfidenceThreshold: 65,
  // Phase 07B: PDF OCR & extraction limits
  maxPdfFileBytes: 50 * 1024 * 1024,
  maxPdfPagesPerJob: 50,
  maxPdfRenderPixels: 24_000_000,
  maxPdfTotalProcessingMemoryBytes: 128 * 1024 * 1024,
  pdfPageTimeoutMs: 90_000,
  defaultPdfDpi: 200,
  pdfDpiPresets: Object.freeze([150, 200, 300]),
  nativeTextMinMeaningfulChars: 24,
});

export const SUPPORTED_OCR_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export function detectOcrImageSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function validateOcrImageInput({
  bytes,
  fileName = 'image.png',
  declaredMime = '',
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { valid: false, error: 'OCR image buffer is empty or invalid.' };
  }
  if (bytes.length > OCR_LIMITS.maxImageFileBytes) {
    const mb = Math.round(OCR_LIMITS.maxImageFileBytes / (1024 * 1024));
    return { valid: false, error: `Image exceeds the ${mb} MiB OCR size limit.` };
  }
  const mime = detectOcrImageSignature(bytes);
  if (!mime || !SUPPORTED_OCR_IMAGE_MIMES.has(mime)) {
    return {
      valid: false,
      error: 'Unsupported or corrupted image signature (PNG, JPEG, WebP only).',
    };
  }
  if (
    declaredMime &&
    declaredMime !== mime &&
    !(declaredMime === 'image/jpg' && mime === 'image/jpeg')
  ) {
    return {
      valid: false,
      error: `Image content (${mime}) does not match declared MIME type (${declaredMime}).`,
    };
  }
  const dims = parseImageDimensions(bytes, mime);
  if (!dims || dims.width < 1 || dims.height < 1) {
    return { valid: false, error: 'Unable to parse valid image dimensions.' };
  }
  if (
    dims.width > OCR_LIMITS.maxImageDimension ||
    dims.height > OCR_LIMITS.maxImageDimension
  ) {
    return {
      valid: false,
      error: `Image dimensions (${dims.width}×${dims.height}) exceed ${OCR_LIMITS.maxImageDimension}px OCR limit.`,
    };
  }
  if (dims.width * dims.height > OCR_LIMITS.maxImagePixels) {
    return {
      valid: false,
      error: `Image pixel count exceeds ${OCR_LIMITS.maxImagePixels.toLocaleString()} pixel OCR limit.`,
    };
  }
  return {
    valid: true,
    mime,
    width: dims.width,
    height: dims.height,
    fileName: sanitizeFilename(fileName || 'image.png', ''),
  };
}
