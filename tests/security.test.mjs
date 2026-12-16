import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { strToU8, zipSync } from 'fflate';
import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { sanitizeSafeUrl } from '../src/document/security.js';
import {
  parseXmlBounded,
  validateAndUnpackDocxZip,
} from '../src/document/xml-security.js';
import { OCR_LANGUAGES } from '../src/ocr/languages.js';
import { OcrModelCache } from '../src/ocr/model-cache.js';
import { verifyOfflineAsset } from '../src/offline/asset-integrity.js';
import { fetchOfflineManifest } from '../src/offline/cache-manager.js';
import { buildOfflineManifest } from '../src/offline/manifest.js';
import { computeSafeRenderScale } from '../src/pdf/engine.js';
import { removeActivePdfContent } from '../src/pdf/export-security.js';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

test('release verification rejects a different same-length payload and fallback HTML', async () => {
  const asset = { bytes: 3, sha256: sha256('abc') };
  await verifyOfflineAsset(asset, new Response('abc'));
  await assert.rejects(verifyOfflineAsset(asset, new Response('xyz')), /SHA-256/);
  await assert.rejects(verifyOfflineAsset(asset, new Response('<html>')), /size/);
  await assert.rejects(
    verifyOfflineAsset(asset, new Response('abc', { status: 206 })),
    /Unexpected/,
  );
});

test('offline update activation ignores legacy commands and a non-responsive controller cannot select a different release', async () => {
  const source = await fs.readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const context = { URL, Response };
  vm.runInNewContext(source, context);
  const manifest = buildOfflineManifest({ releaseHash: 'current' });
  let legacyCalls = 0;
  const handlers = context.createSwHandlers({
    embeddedManifest: manifest,
    selfLocation: { origin: 'https://revix.example' },
    skipWaitingFn: () => legacyCalls++,
  });
  handlers.onMessage({ data: { type: 'REVIX_SKIP_WAITING' } });
  assert.equal(legacyCalls, 0);
  const serviceWorkerContainer = {
    controller: {
      postMessage(_message, [port]) {
        port.postMessage({
          type: 'REVIX_MANIFEST',
          releaseHash: 'current',
          cacheName: 'revix-offline-different',
          manifest,
        });
        port.close();
      },
    },
  };
  let networkReads = 0;
  const result = await fetchOfflineManifest({
    serviceWorkerContainer,
    fetcher: async () => {
      networkReads++;
      return Response.json({ groups: {} });
    },
  });
  assert.equal(result.ok, false);
  assert.equal(networkReads, 0);
});

test('ZIP import rejects corrupt checksums and oversized central directory metadata without partial import', () => {
  const archive = zipSync(
    {
      '[Content_Types].xml': strToU8('<Types/>'),
      '_rels/.rels': strToU8('<Relationships/>'),
      'word/document.xml': strToU8('<document/>'),
    },
    { level: 0 },
  );
  assert.equal(validateAndUnpackDocxZip(archive, 'a.docx').ok, true);

  const checksum = new Uint8Array(archive);
  const view = new DataView(checksum.buffer);
  const dataStart = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  checksum[dataStart] ^= 1;
  const corrupted = validateAndUnpackDocxZip(checksum, 'a.docx');
  assert.equal(corrupted.ok, false);
  assert.match(corrupted.error, /checksum/i);

  const inconsistent = new Uint8Array(archive);
  new DataView(inconsistent.buffer).setUint16(inconsistent.length - 22 + 8, 1, true);
  assert.equal(validateAndUnpackDocxZip(inconsistent, 'a.docx').ok, false);
  assert.throws(() => parseXmlBounded('<p>&#9999999;</p>'), /character reference/);
});

test('input boundaries allow ordinary links and strictly clamp extreme PDF render dimensions', () => {
  assert.equal(sanitizeSafeUrl('//example.com'), null);
  assert.equal(sanitizeSafeUrl('/\\example.com'), null);
  assert.equal(sanitizeSafeUrl('/help'), '/help');
  assert.equal(sanitizeSafeUrl('https://example.com'), 'https://example.com/');
  const sizes = computeSafeRenderScale({
    viewportWidth: 100_000_000,
    viewportHeight: 40_000_000,
    desiredDpr: 3,
  });
  assert.equal(sizes.clamped, true);
  assert.ok(sizes.pixelWidth * sizes.pixelHeight <= 25_000_000);
  assert.ok(sizes.pixelWidth <= 8192 && sizes.pixelHeight <= 8192);
  assert.throws(
    () => computeSafeRenderScale({ viewportWidth: Infinity, viewportHeight: 1 }),
    /dimensions/,
  );
});

test('PDF export policy preserves standard links and removes inherited automatic actions and active media', async () => {
  const key = PDFName.of;
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  const action = doc.context.obj({
    S: 'URI',
    URI: PDFString.of('https://example.com/'),
    Next: doc.context.obj({ S: 'GoTo' }),
  });
  const link = doc.context.obj({ Subtype: 'Link', A: action, AA: doc.context.obj({}) });
  const media = doc.context.obj({ Subtype: 'RichMedia' });
  page.node.set(key('Annots'), doc.context.obj([link, media]));
  doc.catalog.set(key('OpenAction'), doc.context.obj([]));
  doc.catalog.set(key('Names'), doc.context.obj({ JavaScript: {} }));
  removeActivePdfContent(doc);
  const out = await PDFDocument.load(await doc.save());
  assert.equal(out.catalog.has(key('OpenAction')), false);
  assert.equal(out.catalog.lookup(key('Names'), PDFDict).has(key('JavaScript')), false);
  const annotations = out.getPage(0).node.Annots();
  assert.equal(annotations.size(), 1);
  const exportedLink = annotations.lookup(0, PDFDict);
  assert.equal(exportedLink.has(key('AA')), false);
  assert.equal(exportedLink.lookup(key('A'), PDFDict).has(key('Next')), false);
});

test('all 21 OCR language entries have pins and a wrong authentic model cannot be substituted', async () => {
  assert.equal(OCR_LANGUAGES.length, 21);
  for (const language of OCR_LANGUAGES) {
    assert.match(language.expectedSha256, /^[a-f\d]{64}$/);
    assert.match(language.expectedRawSha256, /^[a-f\d]{64}$/);
    assert.ok(language.approxBytes > 0 && language.rawBytes > 0);
  }
  const english = new Uint8Array(
    await fs.readFile(
      new URL(
        '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
        import.meta.url,
      ),
    ),
  );
  const result = await new OcrModelCache().putModel('fra', english);
  assert.equal(result.ok, false);
  assert.match(result.error, /SHA-256/);
});
