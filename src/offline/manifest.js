export const OFFLINE_GROUPS = Object.freeze(['essential', 'editors', 'ocr']);

/**
 * Classifies a built relative asset path (e.g. "assets/index-abc.js", "ocr/worker.min.js")
 * into one of the staged offline preparation groups, or null if excluded (e.g. licenses, sourcemaps).
 */
export function classifyOfflineAsset(relPath) {
  const clean = String(relPath || '')
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');
  if (!clean) return null;
  if (
    clean.endsWith('.map') ||
    clean.endsWith('LICENSE') ||
    clean.endsWith('LICENSE.txt') ||
    clean === 'sw.js' ||
    clean === '_headers'
  ) {
    return null;
  }
  if (
    clean === 'index.html' ||
    clean === 'manifest.webmanifest' ||
    clean === 'offline-manifest.json' ||
    /^assets\/index-[A-Za-z0-9_-]+\.(js|css)$/.test(clean) ||
    /^assets\/manifest-[A-Za-z0-9_-]+\.webmanifest$/.test(clean) ||
    clean.startsWith('assets/brand/')
  ) {
    return 'essential';
  }
  if (clean.startsWith('ocr/')) {
    return 'ocr';
  }
  if (
    clean.startsWith('assets/') ||
    clean.startsWith('pdfjs/') ||
    clean.startsWith('webp/')
  ) {
    return 'editors';
  }
  return null;
}

/**
 * Builds a structured offline manifest from a list of { path, bytes } entries.
 */
export function buildOfflineManifest({
  version = '0.8.0',
  releaseHash = 'dev',
  entries = [],
} = {}) {
  const groups = {
    essential: { label: 'Essential App Shell', bytes: 0, assets: [] },
    editors: { label: 'PDF, Image & Document Editors', bytes: 0, assets: [] },
    ocr: { label: 'OCR Engine & English Model', bytes: 0, assets: [] },
  };
  const seen = new Set();

  for (const item of entries) {
    const clean = String(item?.path || '')
      .replace(/^\/+/, '')
      .replace(/\\/g, '/');
    if (!clean || seen.has(clean)) continue;
    const group = item.group || classifyOfflineAsset(clean);
    if (!group || !groups[group]) continue;
    seen.add(clean);
    const size = Math.max(0, Number(item.bytes) || 0);
    groups[group].assets.push({
      path: `/${clean}`,
      bytes: size,
      ...(item.sha256 ? { sha256: item.sha256 } : {}),
      ...(item.rawSha256 ? { rawBytes: item.rawBytes, rawSha256: item.rawSha256 } : {}),
    });
    groups[group].bytes += size;
  }

  for (const g of OFFLINE_GROUPS) {
    groups[g].assets.sort((a, b) => a.path.localeCompare(b.path));
    groups[g].count = groups[g].assets.length;
  }

  const totalBytes = groups.essential.bytes + groups.editors.bytes + groups.ocr.bytes;

  return {
    version,
    releaseHash,
    totalBytes,
    groups,
  };
}

/**
 * Checks whether a request URL is an approved same-origin application asset
 * listed in the active offline manifest (never matching user uploads, blob URLs, or third-party sites).
 */
export function isApprovedOfflineUrl(url, origin, manifest) {
  if (!url || !origin || !manifest?.groups) return false;
  let parsed;
  try {
    parsed = new URL(url, origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) return false;
  if (parsed.search && parsed.pathname !== '/') return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  let pathname = parsed.pathname;
  if (pathname === '/') pathname = '/index.html';

  for (const g of OFFLINE_GROUPS) {
    const list = manifest.groups[g]?.assets || [];
    if (list.some((a) => a.path === pathname)) {
      return true;
    }
  }
  return false;
}
