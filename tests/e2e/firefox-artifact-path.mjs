import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function normalizeForCompare(targetPath, platform = process.platform) {
  const resolved = resolve(targetPath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Validates that a Firefox file:/// URL points to an authorized .webp artifact
 * inside the active Playwright output root (including worker .playwright-artifacts-* dirs).
 */
export function validateFirefoxArtifactPath(
  fileUrl,
  { artifactRoot, expectedExt = '.webp', platform = process.platform } = {},
) {
  if (typeof fileUrl !== 'string' || !fileUrl.startsWith('file://')) {
    throw new Error(`Unexpected Firefox opened URL: ${fileUrl}`);
  }
  if (!artifactRoot || typeof artifactRoot !== 'string') {
    throw new Error('Missing active Playwright artifactRoot.');
  }

  const filePath = resolve(fileURLToPath(fileUrl));
  const rootPath = resolve(artifactRoot);
  const normFile = normalizeForCompare(filePath, platform);
  const normRoot = normalizeForCompare(rootPath, platform);

  const rel = relative(normRoot, normFile);
  if (
    !rel ||
    rel === '.' ||
    rel.startsWith(`..${sep}`) ||
    rel === '..' ||
    isAbsolute(rel)
  ) {
    throw new Error(`Unexpected Firefox saved file path: ${filePath}`);
  }

  const segments = rel.split(sep).filter(Boolean);
  if (segments.length < 2) {
    throw new Error(`Unexpected Firefox saved file path: ${filePath}`);
  }
  const containerDir = segments[0];
  if (
    !/^\.playwright-artifacts-\d+$/i.test(containerDir) &&
    containerDir.startsWith('.')
  ) {
    throw new Error(`Unexpected Firefox artifact directory: ${filePath}`);
  }

  const name = basename(filePath);
  if (!name.toLowerCase().endsWith(expectedExt.toLowerCase()) || name.includes('..')) {
    throw new Error(`Unexpected Firefox saved filename: ${filePath}`);
  }

  return { filePath, filename: name, relativePath: rel };
}
