export const PDF_LIMITS = {
  maxFileSizeBytes: 50 * 1024 * 1024,
  maxAggregateSizeBytes: 100 * 1024 * 1024,
  maxPageCount: 500,
  maxCanvasPixels: 25_000_000,
  maxCanvasDimension: 8192,
  loadTimeoutMs: 25_000,
  minZoomPercent: 25,
  maxZoomPercent: 400,
  zoomStepPercent: 25,
  thumbnailMaxWidth: 120,
  maxDevicePixelRatio: 3,
};

export const PAGE_PRESETS = {
  letter: { label: 'Letter (612 × 792 pt)', width: 612, height: 792 },
  a4: { label: 'A4 (595 × 842 pt)', width: 595, height: 842 },
  legal: { label: 'Legal (612 × 1008 pt)', width: 612, height: 1008 },
};

export async function waitForPdfLoad(task, timeoutMs = PDF_LIMITS.loadTimeoutMs) {
  let timer;
  try {
    return await Promise.race([
      task.promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF loading timed out.')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeRotation(degreesValue) {
  const normalized = Math.round(Number(degreesValue) || 0) % 360;
  return normalized < 0 ? normalized + 360 : normalized;
}

export function computeFitScale({
  pageWidth,
  pageHeight,
  rotationDelta,
  containerWidth,
  containerHeight,
  mode,
  limits = PDF_LIMITS,
}) {
  const swapped = normalizeRotation(rotationDelta) % 180 !== 0;
  const effectiveWidth = Math.max(1, swapped ? pageHeight : pageWidth);
  const effectiveHeight = Math.max(1, swapped ? pageWidth : pageHeight);
  const availWidth = Math.max(120, containerWidth);
  const availHeight = Math.max(120, containerHeight);

  let rawScale = 1;
  if (mode === 'width') {
    rawScale = availWidth / effectiveWidth;
  } else if (mode === 'page') {
    rawScale = Math.min(availWidth / effectiveWidth, availHeight / effectiveHeight);
  }

  const minScale = limits.minZoomPercent / 100;
  const maxScale = limits.maxZoomPercent / 100;
  return Math.max(minScale, Math.min(maxScale, rawScale));
}

export function hasPdfHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) {
    return false;
  }
  const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
  return header === '%PDF-';
}

export function classifyDimensions(pages) {
  if (!pages.length) {
    return { label: '—', mixed: false };
  }
  const first = pages[0];
  const tolerance = 1.5;
  const mixed = pages.some(
    (page) =>
      Math.abs(page.width - first.width) > tolerance ||
      Math.abs(page.height - first.height) > tolerance,
  );
  const w = Math.round(first.width);
  const h = Math.round(first.height);
  const orientation = w > h ? 'Landscape' : w < h ? 'Portrait' : 'Square';
  if (mixed) {
    return { label: `${w} × ${h} pt (Mixed)`, mixed: true };
  }
  return { label: `${w} × ${h} pt (${orientation})`, mixed: false };
}

export function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function sanitizeFilename(rawName, defaultExtension = '.pdf') {
  const base = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const safeBase = base.replace(/^\.+/, '').trim() || 'document';
  if (!defaultExtension) {
    return safeBase;
  }
  const ext = defaultExtension.startsWith('.')
    ? defaultExtension
    : `.${defaultExtension}`;
  return safeBase.toLowerCase().endsWith(ext.toLowerCase())
    ? safeBase
    : `${safeBase}${ext}`;
}

export function parsePageRanges(rangeText, maxPages) {
  const cleaned = String(rangeText || '').trim();
  if (!cleaned) {
    throw new Error('Enter at least one page number or range (e.g. 1-3, 5).');
  }
  const parts = cleaned
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) {
    throw new Error('Enter at least one valid page range.');
  }

  return parts.map((part) => {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!match) {
      throw new Error(`Invalid range syntax: "${part}". Use e.g. 1-3, 5.`);
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (start < 1 || end < 1 || start > maxPages || end > maxPages) {
      throw new Error(`Range "${part}" is outside the document bounds (1–${maxPages}).`);
    }
    if (start > end) {
      throw new Error(`Range "${part}" has a start page greater than end page.`);
    }
    const indices = [];
    for (let pageNum = start; pageNum <= end; pageNum++) {
      indices.push(pageNum - 1);
    }
    const label = start === end ? `page-${start}` : `pages-${start}-${end}`;
    return { label, indices };
  });
}
