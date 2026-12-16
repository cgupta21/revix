import { DOCUMENT_LIMITS } from './limits.js';

function detectImageSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    return null;
  }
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

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint24LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function parseImageDimensions(bytes, mime) {
  if (mime === 'image/png' && bytes.length >= 24) {
    return { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) };
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const segLen = readUint16BE(bytes, i + 2);
      if (segLen < 2) break;
      if (
        marker === 0xc0 ||
        marker === 0xc1 ||
        marker === 0xc2 ||
        marker === 0xc3 ||
        marker === 0xc5 ||
        marker === 0xc6 ||
        marker === 0xc7 ||
        marker === 0xc9 ||
        marker === 0xca ||
        marker === 0xcb
      ) {
        if (i + 9 <= bytes.length) {
          return {
            height: readUint16BE(bytes, i + 5),
            width: readUint16BE(bytes, i + 7),
          };
        }
        break;
      }
      i += 2 + segLen;
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return {
        width: readUint24LE(bytes, 24) + 1,
        height: readUint24LE(bytes, 27) + 1,
      };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const bits = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      return {
        width: readUint16LE(bytes, 26) & 0x3fff,
        height: readUint16LE(bytes, 28) & 0x3fff,
      };
    }
  }
  return null;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function collectDocumentAssetIds(doc) {
  const ids = new Set();
  if (!doc) return ids;
  doc.descendants((node) => {
    if (node.type?.name === 'doc_image' && node.attrs?.assetId) {
      ids.add(node.attrs.assetId);
    }
    return true;
  });
  return ids;
}

export class DocumentAssetStore {
  constructor() {
    this.assets = new Map();
    this.nextId = 1;
    this.totalBytes = 0;
  }

  addBytes(bytes, { fileName = 'image', declaredMime = '' } = {}) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      return { ok: false, error: 'Image data is empty or invalid.' };
    }
    if (bytes.length > DOCUMENT_LIMITS.maxImageFileBytes) {
      const mb = Math.round(DOCUMENT_LIMITS.maxImageFileBytes / (1024 * 1024));
      return { ok: false, error: `Image exceeds the ${mb} MiB file size limit.` };
    }
    if (this.assets.size >= DOCUMENT_LIMITS.maxImagesPerDoc) {
      return {
        ok: false,
        error: `Document exceeds maximum embedded image limit (${DOCUMENT_LIMITS.maxImagesPerDoc}).`,
      };
    }

    const mime = detectImageSignature(bytes);
    if (!mime) {
      return {
        ok: false,
        error: 'Unsupported or corrupted image signature (PNG, JPEG, WebP only).',
      };
    }
    if (
      declaredMime &&
      declaredMime !== mime &&
      !(declaredMime === 'image/jpg' && mime === 'image/jpeg')
    ) {
      return {
        ok: false,
        error: `Image content (${mime}) does not match declared type (${declaredMime}).`,
      };
    }

    const dims = parseImageDimensions(bytes, mime);
    if (!dims || dims.width < 1 || dims.height < 1) {
      return { ok: false, error: 'Unable to parse valid image dimensions.' };
    }
    if (
      dims.width > DOCUMENT_LIMITS.maxImageDimension ||
      dims.height > DOCUMENT_LIMITS.maxImageDimension
    ) {
      return {
        ok: false,
        error: `Image dimensions exceed ${DOCUMENT_LIMITS.maxImageDimension}px limit.`,
      };
    }
    if (dims.width * dims.height > DOCUMENT_LIMITS.maxImagePixels) {
      return {
        ok: false,
        error: `Image pixel count exceeds ${DOCUMENT_LIMITS.maxImagePixels} pixels.`,
      };
    }

    const decodedEstimate = dims.width * dims.height * 4;
    const assetBudgetBytes = bytes.length + decodedEstimate;
    if (
      this.totalBytes + assetBudgetBytes >
      DOCUMENT_LIMITS.maxCumulativeImageMemoryBytes
    ) {
      return {
        ok: false,
        error:
          'Adding this image would exceed the cumulative document image memory limit.',
      };
    }

    const assetId = `doc-img-${this.nextId++}`;
    let objectUrl = null;
    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof Blob !== 'undefined'
    ) {
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    }

    const entry = {
      assetId,
      bytes,
      mime,
      fileName,
      width: dims.width,
      height: dims.height,
      byteLength: bytes.length,
      memoryBytes: assetBudgetBytes,
      objectUrl,
      dataUrl: null,
    };
    this.assets.set(assetId, entry);
    this.totalBytes += assetBudgetBytes;

    return {
      ok: true,
      assetId,
      mime,
      width: dims.width,
      height: dims.height,
      byteLength: bytes.length,
    };
  }

  addDataUrl(dataUrl, fileName = 'pasted-image') {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(
      String(dataUrl || '').trim(),
    );
    if (!match) {
      return { ok: false, error: 'Unsupported embedded image data URL.' };
    }
    const bytes = base64ToBytes(match[2]);
    return this.addBytes(bytes, { fileName, declaredMime: match[1].toLowerCase() });
  }

  get(assetId) {
    return this.assets.get(assetId) || null;
  }

  getObjectUrl(assetId) {
    const entry = this.assets.get(assetId);
    if (!entry) return null;
    if (
      !entry.objectUrl &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      entry.objectUrl = URL.createObjectURL(
        new Blob([entry.bytes], { type: entry.mime }),
      );
    }
    return entry.objectUrl || this.getDataUrl(assetId);
  }

  getDataUrl(assetId) {
    const entry = this.assets.get(assetId);
    if (!entry) return null;
    if (!entry.dataUrl) {
      entry.dataUrl = `data:${entry.mime};base64,${bytesToBase64(entry.bytes)}`;
    }
    return entry.dataUrl;
  }

  releaseUnused(retainedAssetIds) {
    let released = 0;
    for (const [id, entry] of this.assets.entries()) {
      if (retainedAssetIds && retainedAssetIds.has(id)) continue;
      if (
        entry.objectUrl &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(entry.objectUrl);
      }
      this.totalBytes = Math.max(0, this.totalBytes - entry.memoryBytes);
      this.assets.delete(id);
      released++;
    }
    return released;
  }

  clear() {
    this.releaseUnused(new Set());
    this.totalBytes = 0;
  }
}
