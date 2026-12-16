import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { validateFirefoxArtifactPath } from './e2e/firefox-artifact-path.mjs';

test('validateFirefoxArtifactPath accepts active default and custom Playwright output dirs and worker artifacts', () => {
  const defaultRoot = 'C:\\CG_PROJECT\\REVIX\\test-results';
  const customRoot = 'C:\\CG_PROJECT\\REVIX\\test-results\\firefox-phase06-final';

  const res1 = validateFirefoxArtifactPath(
    pathToFileURL(`${defaultRoot}\\.playwright-artifacts-0\\studio-edited.webp`).href,
    { artifactRoot: defaultRoot },
  );
  assert.equal(res1.filename, 'studio-edited.webp');

  const res2 = validateFirefoxArtifactPath(
    pathToFileURL(`${customRoot}\\.playwright-artifacts-1\\studio-edited.webp`).href,
    { artifactRoot: customRoot },
  );
  assert.equal(res2.filename, 'studio-edited.webp');

  const res3 = validateFirefoxArtifactPath(
    pathToFileURL(`${customRoot}\\.playwright-artifacts-2\\gradient-edited.webp`).href,
    { artifactRoot: customRoot },
  );
  assert.equal(res3.filename, 'gradient-edited.webp');

  // Windows case-insensitive normalization
  if (process.platform === 'win32') {
    const resCase = validateFirefoxArtifactPath(
      pathToFileURL(
        `c:\\cg_project\\revix\\test-results\\firefox-phase06-final\\.playwright-artifacts-3\\out.webp`,
      ).href,
      { artifactRoot: customRoot },
    );
    assert.equal(resCase.filename, 'out.webp');
  }
});

test('validateFirefoxArtifactPath rejects sibling dirs, traversal, non-file URLs, and non-webp extensions', () => {
  const root = 'C:\\CG_PROJECT\\REVIX\\test-results\\firefox-phase06-final';

  assert.throws(
    () =>
      validateFirefoxArtifactPath('https://example.com/a.webp', { artifactRoot: root }),
    /Unexpected Firefox opened URL/,
  );

  // Sibling directory outside active artifactRoot
  assert.throws(
    () =>
      validateFirefoxArtifactPath(
        pathToFileURL(
          'C:\\CG_PROJECT\\REVIX\\test-results\\other-run\\.playwright-artifacts-1\\a.webp',
        ).href,
        { artifactRoot: root },
      ),
    /Unexpected Firefox saved file path/,
  );

  // Traversal outside artifactRoot
  assert.throws(
    () =>
      validateFirefoxArtifactPath(pathToFileURL(`${root}\\..\\escape.webp`).href, {
        artifactRoot: root,
      }),
    /Unexpected Firefox saved file path/,
  );

  // Unexpected extension
  assert.throws(
    () =>
      validateFirefoxArtifactPath(
        pathToFileURL(`${root}\\.playwright-artifacts-1\\payload.exe`).href,
        { artifactRoot: root },
      ),
    /Unexpected Firefox saved filename/,
  );
});
