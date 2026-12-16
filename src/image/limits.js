import { formatBytes, sanitizeFilename } from '../pdf/limits.js';

export { formatBytes, sanitizeFilename };

export const IMAGE_LIMITS = Object.freeze({
  maxFileSizeBytes: 25 * 1024 * 1024,
  maxWidth: 8192,
  maxHeight: 8192,
  maxPixels: 25_000_000,
  maxLayers: 24,
  maxTotalObjects: 200,
  maxDrawingPointsPerStroke: 2000,
  maxStrokesPerLayer: 500,
  maxSelectionMaskPixels: 25_000_000,
  maxSelectionMaskBytes: 25_000_000,
  maxHistoryDepth: 40,
  maxHistoryMemoryBytes: 48 * 1024 * 1024,
  maxOverlayAssets: 32,
  maxOverlayAssetBytes: 16 * 1024 * 1024,
  maxIntermediateBuffersBytes: 128 * 1024 * 1024,
  previewMaxDimension: 1200,
  minZoomPercent: 25,
  maxZoomPercent: 400,
  zoomStepPercent: 25,
});

export const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

export const EXPORT_IMAGE_FORMATS = Object.freeze({
  png: { mime: 'image/png', ext: '.png', label: 'PNG', supportsAlpha: true },
  jpeg: { mime: 'image/jpeg', ext: '.jpg', label: 'JPEG', supportsAlpha: false },
  webp: { mime: 'image/webp', ext: '.webp', label: 'WebP', supportsAlpha: true },
});

export function detectImageSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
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
  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  return null;
}

export function validateImageInput({ bytes, fileName = '', declaredMime = '' }) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { valid: false, error: 'Image file is empty.' };
  }
  if (bytes.length > IMAGE_LIMITS.maxFileSizeBytes) {
    const mb = Math.round(IMAGE_LIMITS.maxFileSizeBytes / (1024 * 1024));
    return { valid: false, error: `Image file exceeds the ${mb} MiB size limit.` };
  }
  const detectedMime = detectImageSignature(bytes);
  if (!detectedMime || !SUPPORTED_IMAGE_MIME_TYPES.has(detectedMime)) {
    return {
      valid: false,
      error:
        'Unsupported or corrupted image format. Supported: PNG, JPEG, WebP, GIF, BMP.',
    };
  }
  if (declaredMime && declaredMime !== detectedMime) {
    const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
    if (
      SUPPORTED_IMAGE_MIME_TYPES.has(normalizedDeclared) &&
      normalizedDeclared !== detectedMime
    ) {
      return {
        valid: false,
        error: `Image content (${detectedMime}) does not match declared type (${declaredMime}).`,
      };
    }
  }
  const dims = parseImageDimensionsFromHeader(bytes, detectedMime);
  if (!dims) return { valid: false, error: 'Unable to read valid image dimensions.' };
  const dimCheck = validateImageDimensions(dims.width, dims.height);
  if (!dimCheck.valid) return dimCheck;
  return {
    valid: true,
    mime: detectedMime,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    fileName: sanitizeFilename(fileName || 'image', ''),
  };
}

export function validateImageDimensions(width, height, limits = IMAGE_LIMITS) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return { valid: false, error: 'Image has invalid dimensions.' };
  }
  if (w > limits.maxWidth || h > limits.maxHeight) {
    return {
      valid: false,
      error: `Image dimensions (${w} × ${h}) exceed ${limits.maxWidth} × ${limits.maxHeight} px limit.`,
    };
  }
  if (w * h > limits.maxPixels) {
    const mp = Math.round(limits.maxPixels / 1_000_000);
    return {
      valid: false,
      error: `Image pixel count (${w * h}) exceeds the ${mp} megapixel limit.`,
    };
  }
  return { valid: true, width: w, height: h };
}

export function estimateRgbaBufferBytes(width, height, bufferCount = 1) {
  return (
    Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)) * 4 * bufferCount
  );
}

export function checkIntermediateBufferBudget(width, height, bufferCount = 2) {
  const bytes = estimateRgbaBufferBytes(width, height, bufferCount);
  if (bytes > IMAGE_LIMITS.maxIntermediateBuffersBytes) {
    return {
      valid: false,
      bytes,
      error: 'Operation exceeds intermediate processing memory budget.',
    };
  }
  return { valid: true, bytes };
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readUint32LE(bytes, offset) {
  return (
    bytes[offset] +
    (bytes[offset + 1] << 8) +
    (bytes[offset + 2] << 16) +
    ((bytes[offset + 3] << 24) >>> 0)
  );
}

export function parseImageDimensionsFromHeader(
  bytes,
  mime = detectImageSignature(bytes),
) {
  if (!(bytes instanceof Uint8Array) || !mime) {
    return null;
  }
  if (mime === 'image/png' && bytes.length >= 24) {
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (mime === 'image/gif' && bytes.length >= 10) {
    const width = readUint16LE(bytes, 6);
    const height = readUint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (mime === 'image/bmp' && bytes.length >= 26) {
    const width = readUint32LE(bytes, 18) | 0;
    const height = Math.abs(readUint32LE(bytes, 22) | 0);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (mime === 'image/jpeg') {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segLen = readUint16BE(bytes, offset + 2);
      if (segLen < 2 || offset + 2 + segLen > bytes.length) {
        break;
      }
      // SOF0, SOF1, SOF2, SOF3, SOF5..SOF15 (excluding DHT=C4, JPG=C8, DAC=CC)
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        offset + 9 <= bytes.length
      ) {
        const height = readUint16BE(bytes, offset + 5);
        const width = readUint16BE(bytes, offset + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += 2 + segLen;
    }
    return null;
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
        const width = readUint16LE(bytes, 26) & 0x3fff;
        const height = readUint16LE(bytes, 28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return { width, height };
    }
  }
  return null;
}

export function parseExifOrientation(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) {
    return 1;
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return 1;
  }
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      break;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      break;
    }
    const segLen = readUint16BE(bytes, offset + 2);
    if (segLen < 2 || offset + 2 + segLen > bytes.length) {
      break;
    }
    if (
      marker === 0xe1 &&
      segLen >= 14 &&
      bytes[offset + 4] === 0x45 &&
      bytes[offset + 5] === 0x78 &&
      bytes[offset + 6] === 0x69 &&
      bytes[offset + 7] === 0x66 &&
      bytes[offset + 8] === 0x00 &&
      bytes[offset + 9] === 0x00
    ) {
      const tiffStart = offset + 10;
      const littleEndian = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
      const bigEndian = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
      if (!littleEndian && !bigEndian) {
        return 1;
      }
      const read16 = (pos) =>
        littleEndian ? readUint16LE(bytes, pos) : readUint16BE(bytes, pos);
      const read32 = (pos) =>
        littleEndian ? readUint32LE(bytes, pos) : readUint32BE(bytes, pos);
      const ifdOffset = read32(tiffStart + 4);
      const ifdStart = tiffStart + ifdOffset;
      if (ifdStart + 2 > offset + 2 + segLen) {
        return 1;
      }
      const entries = read16(ifdStart);
      for (let i = 0; i < entries; i++) {
        const entryPos = ifdStart + 2 + i * 12;
        if (entryPos + 12 > offset + 2 + segLen) {
          break;
        }
        const tag = read16(entryPos);
        if (tag === 0x0112) {
          const val = read16(entryPos + 8);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    }
    offset += 2 + segLen;
  }
  return 1;
}
