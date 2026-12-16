import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { preview } from 'vite';
import { verifyOfflineAsset } from '../src/offline/asset-integrity.js';

const root = resolve('dist');
const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(
  (item) => item.isFile(),
);
const manifest = JSON.parse(
  await readFile(resolve(root, 'offline-manifest.json'), 'utf8'),
);
const assets = Object.values(manifest.groups).flatMap((group) => group.assets);
const uniqueAssetPaths = new Set(assets.map((asset) => asset.path));
assert.equal(uniqueAssetPaths.size, assets.length, 'Duplicate offline asset paths');
const hashedAssets = assets.filter((asset) => asset.path !== '/offline-manifest.json');
assert.equal(
  assets.length - hashedAssets.length,
  1,
  'Expected one self-referential manifest entry',
);
let largest = { path: '', bytes: 0 };
let totalBytes = 0;
for (const file of files) {
  const path = resolve(file.parentPath, file.name);
  const bytes = (await readFile(path)).byteLength;
  assert.ok(bytes <= 25 * 1024 * 1024, path);
  totalBytes += bytes;
  if (bytes > largest.bytes) largest = { path: relative(root, path), bytes };
}
assert.ok(files.length < 20_000);
for (const asset of hashedAssets) {
  const data = await readFile(resolve(root, '.' + asset.path));
  assert.equal(data.length, asset.bytes, asset.path);
  assert.equal(createHash('sha256').update(data).digest('hex'), asset.sha256, asset.path);
}

const { httpServer } = await preview({
  preview: { host: '127.0.0.1', port: 0, strictPort: true },
});
try {
  const url = 'http://127.0.0.1:' + httpServer.address().port;
  const get = (path) =>
    fetch(url + path, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  const shell = await get('/');
  assert.equal(shell.status, 200);
  const html = await shell.text();
  const js = html.match(/src="\.\/(assets\/index-[^"]+\.js)"/)[1];
  const css = html.match(/href="\.\/(assets\/index-[^"]+\.css)"/)[1];
  const probes = [
    ['/', /^text\/html/],
    ['/sw.js', /javascript/],
    ['/offline-manifest.json', /^application\/json/],
    ['/manifest.webmanifest', /^application\/manifest\+json/],
    ['/' + js, /javascript/],
    ['/' + css, /^text\/css/],
    ['/pdfjs/pdf.worker.min.mjs', /javascript/],
    ['/pdfjs/wasm/openjpeg.wasm', /^application\/wasm/],
    [
      '/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
      /font\/ttf|application\/x-font-ttf/,
    ],
    ['/ocr/worker.min.js', /javascript/],
    ['/ocr/lang/eng.traineddata.gz', /gzip|octet-stream|^$/],
    ['/third-party-notices.txt', /^text\/plain/],
  ];
  for (const [path, mime] of probes) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') ?? '', mime, path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    assert.match(res.headers.get('cache-control'), /no-cache/, path);
    const csp = res.headers.get('content-security-policy');
    for (const directive of [
      "default-src 'none'",
      "worker-src 'self'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]) {
      assert.ok(csp?.includes(directive), path + ' ' + directive);
    }
    if (path === '/sw.js') {
      assert.equal(res.headers.get('service-worker-allowed'), '/');
      assert.ok((await res.text()).includes(manifest.releaseHash));
      continue;
    }
    const asset = assets.find(
      (entry) => entry.path === (path === '/' ? '/index.html' : path),
    );
    if (asset?.sha256) await verifyOfflineAsset(asset, res);
    await res.body?.cancel();
  }
  for (const path of ['/missing-asset.js', '/unlisted-route']) {
    assert.equal((await get(path)).status, 404, path);
  }
  const headers = await readFile(resolve(root, '_headers'), 'utf8');
  assert.ok(headers.includes(shell.headers.get('content-security-policy')));
  assert.ok(headers.includes('Service-Worker-Allowed: /'));
  console.log(
    JSON.stringify(
      {
        version: manifest.version,
        releaseHash: manifest.releaseHash,
        manifestEntries: assets.length,
        uniqueAssets: uniqueAssetPaths.size,
        verifiedAssets: hashedAssets.length,
        totalFiles: files.length,
        totalBytes,
        largest,
        httpProbes: probes.length + 2,
      },
      null,
      2,
    ),
  );
} finally {
  await new Promise((resolve) => {
    httpServer.close(resolve);
    httpServer.closeAllConnections();
  });
}
