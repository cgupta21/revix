import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const distDir = path.resolve(process.cwd(), 'dist');
const html = await fs.readFile(path.join(distDir, 'index.html'), 'utf8');
const manifest = JSON.parse(
  await fs.readFile(path.join(distDir, 'offline-manifest.json'), 'utf8'),
);

const entryJsMatch = html.match(/src="\.\/(assets\/index-[^"]+\.js)"/);
const entryCssMatch = html.match(/href="\.\/(assets\/index-[^"]+\.css)"/);

async function measureFile(relPath) {
  const buf = await fs.readFile(path.join(distDir, relPath));
  const gz = zlib.gzipSync(buf, { level: 9 });
  const br = zlib.brotliCompressSync(buf);
  return {
    path: relPath,
    rawBytes: buf.length,
    gzipBytes: gz.length,
    brotliBytes: br.length,
  };
}

const initialJs = entryJsMatch ? await measureFile(entryJsMatch[1]) : null;
const initialCss = entryCssMatch ? await measureFile(entryCssMatch[1]) : null;

const allAssets = [];
const assetFiles = await fs.readdir(path.join(distDir, 'assets'));
for (const f of assetFiles) {
  if (f.endsWith('.js') || f.endsWith('.css') || f.endsWith('.wasm')) {
    const info = await fs.stat(path.join(distDir, 'assets', f));
    allAssets.push({ path: `assets/${f}`, bytes: info.size });
  }
}
allAssets.sort((a, b) => b.bytes - a.bytes);

const entryJsText = entryJsMatch
  ? await fs.readFile(path.join(distDir, entryJsMatch[1]), 'utf8')
  : '';
const staticImports = [
  ...new Set(
    [...entryJsText.matchAll(/\bfrom\s*(["'])\.\/([^"']+\.js)\1/g)].map((m) => m[2]),
  ),
];
const dynamicImports = [
  ...new Set(
    [...entryJsText.matchAll(/\bimport\(\s*(["'`])\.\/([^"'`]+\.js)\1\s*\)/g)].map(
      (m) => m[2],
    ),
  ),
];

const report = {
  version: manifest.version,
  releaseHash: manifest.releaseHash,
  initialJs,
  initialCss,
  eagerStaticImports: staticImports,
  lazyDynamicImports: dynamicImports,
  offlineGroups: {
    essential: {
      count: manifest.groups.essential.count,
      bytes: manifest.groups.essential.bytes,
    },
    editors: {
      count: manifest.groups.editors.count,
      bytes: manifest.groups.editors.bytes,
    },
    ocr: {
      count: manifest.groups.ocr.count,
      bytes: manifest.groups.ocr.bytes,
    },
    totalBytes: manifest.totalBytes,
  },
  largestAssets: allAssets.slice(0, 10),
};

console.log(JSON.stringify(report, null, 2));
