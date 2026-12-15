import {
  EXPORT_IMAGE_FORMATS,
  checkIntermediateBufferBudget,
  detectImageSignature,
  sanitizeFilename,
  validateImageDimensions,
} from './limits.js';
import {
  compositeDocumentToCanvas,
  createOffscreenSurface,
  releaseSurface,
} from './renderer.js';

const KNOWN_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export function defaultExportStem(sourceFileName) {
  const raw = String(sourceFileName || 'image').trim() || 'image';
  const stripped = raw.replace(/\.[^./\\]+$/, '') || 'image';
  const stem = stripped.endsWith('-edited') ? stripped : `${stripped}-edited`;
  return sanitizeFilename(stem, '');
}

export function resolveExportFilename({ customName, sourceFileName, formatKey }) {
  const spec = EXPORT_IMAGE_FORMATS[formatKey];
  if (!spec) {
    throw new Error(`Unsupported export format: ${formatKey}`);
  }
  const trimmedCustom = String(customName || '').trim();
  const baseStem = trimmedCustom
    ? trimmedCustom.replace(KNOWN_IMAGE_EXT_RE, '')
    : defaultExportStem(sourceFileName);
  return sanitizeFilename(baseStem || 'image-edited', spec.ext);
}

export function buildExportFilename(baseName, formatKey) {
  return resolveExportFilename({ sourceFileName: baseName, formatKey });
}

export async function canvasToValidatedBlob(
  canvas,
  formatKey,
  quality = 0.92,
  { forceFallback = false, encodeWebpFallbackFn = null } = {},
) {
  const spec = EXPORT_IMAGE_FORMATS[formatKey];
  if (!spec) {
    throw new Error(`Unsupported export format: ${formatKey}`);
  }
  const q = Math.max(0.1, Math.min(1, Number(quality) || 0.92));
  let blob = null;
  if (!forceFallback) {
    try {
      if (typeof canvas.convertToBlob === 'function') {
        const opts =
          formatKey === 'png' ? { type: spec.mime } : { type: spec.mime, quality: q };
        blob = await canvas.convertToBlob(opts);
      } else if (typeof canvas.toBlob === 'function') {
        blob = await new Promise((resolve) =>
          formatKey === 'png'
            ? canvas.toBlob(resolve, spec.mime)
            : canvas.toBlob(resolve, spec.mime, q),
        );
      }
    } catch {
      blob = null;
    }
  }

  let bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array(0);
  let actualSignature = detectImageSignature(bytes);
  if (actualSignature !== spec.mime && formatKey === 'webp') {
    const budget = checkIntermediateBufferBudget(canvas.width, canvas.height, 2);
    if (!budget.valid) {
      throw new Error(budget.error);
    }
    const ctx = canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const fallbackFn =
      encodeWebpFallbackFn || (await import('./webp-fallback.js')).encodeRgbaToWebpWasm;
    const webpBytes = await fallbackFn({
      rgba: imgData.data,
      width: canvas.width,
      height: canvas.height,
      quality: q,
    });
    blob = new Blob([webpBytes], { type: spec.mime });
    bytes = webpBytes;
    actualSignature = detectImageSignature(bytes);
  }
  if (!blob || actualSignature !== spec.mime) {
    throw new Error(
      `Encoded output signature (${actualSignature || 'unknown'}) does not match requested ${spec.mime}.`,
    );
  }

  return { blob, mime: spec.mime, bytes };
}

export async function exportImageDocument(session, options = {}) {
  if (!session || !session.isLoaded) {
    throw new Error('No image document is loaded.');
  }
  const formatKey = EXPORT_IMAGE_FORMATS[options.format] ? options.format : 'png';
  const spec = EXPORT_IMAGE_FORMATS[formatKey];
  const targetW = options.width ? Math.round(Number(options.width)) : session.width;
  const targetH = options.height ? Math.round(Number(options.height)) : session.height;
  const dimCheck = validateImageDimensions(targetW, targetH);
  if (!dimCheck.valid) {
    throw new Error(dimCheck.error);
  }

  const backgroundColor =
    formatKey === 'jpeg' ? options.backgroundColor || '#ffffff' : null;

  const { canvas } = compositeDocumentToCanvas({
    docWidth: session.width,
    docHeight: session.height,
    layers: session.layers,
    adjustments: session.adjustments,
    filters: session.filters,
    assetResolver: (id) => session.getOverlayAssetElement(id),
    isPreview: false,
    backgroundColor,
  });

  let exportCanvas = canvas;
  if (targetW !== session.width || targetH !== session.height) {
    exportCanvas = createOffscreenSurface(targetW, targetH);
    const eCtx = exportCanvas.getContext('2d');
    if (backgroundColor) {
      eCtx.fillStyle = backgroundColor;
      eCtx.fillRect(0, 0, targetW, targetH);
    }
    eCtx.imageSmoothingEnabled = true;
    eCtx.imageSmoothingQuality = 'high';
    eCtx.drawImage(canvas, 0, 0, targetW, targetH);
    releaseSurface(canvas);
  }

  try {
    const { blob, mime } = await canvasToValidatedBlob(
      exportCanvas,
      formatKey,
      options.quality ?? 0.92,
      {
        forceFallback: Boolean(options.forceWebpFallback),
        encodeWebpFallbackFn: options.encodeWebpFallbackFn || null,
      },
    );
    const filename = resolveExportFilename({
      customName: options.filename,
      sourceFileName: options.sourceFileName || session.fileName,
      formatKey,
    });
    return {
      blob,
      mime,
      filename,
      width: targetW,
      height: targetH,
      format: spec.label,
    };
  } finally {
    releaseSurface(exportCanvas);
  }
}
