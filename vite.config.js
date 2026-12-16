import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { writeThirdPartyNotices } from './scripts/third-party-notices.mjs';
import { buildOfflineManifest } from './src/offline/manifest.js';
import { verifyOfflineAsset } from './src/offline/asset-integrity.js';
import { getLanguageByCode } from './src/ocr/languages.js';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

const productionHeaders = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; worker-src 'self'; connect-src 'self' blob: https://cdn.jsdelivr.net/npm/@tesseract.js-data/; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-cache',
};

const MIME_TYPES = {
  '.bcmap': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8',
  '.icc': 'application/octet-stream',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pfb': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const tesseractWorkerPath = resolve(
  rootDir,
  'node_modules/tesseract.js/dist/worker.min.js',
);

async function readTesseractWorker() {
  const [bootstrap, worker] = await Promise.all([
    readFile(resolve(rootDir, 'src/ocr/tesseract-worker-bootstrap.js'), 'utf8'),
    readFile(tesseractWorkerPath, 'utf8'),
  ]);
  return `${bootstrap}\n${worker}`;
}

function resolveStaticTarget(urlPathname) {
  const cleanPath = decodeURIComponent(urlPathname.split('?')[0]);
  if (cleanPath === '/manifest.webmanifest') {
    return resolve(rootDir, 'manifest.webmanifest');
  }
  if (cleanPath === '/sw.js') {
    return resolve(rootDir, 'src/sw.js');
  }
  if (cleanPath.startsWith('/assets/')) {
    const target = resolve(rootDir, `.${cleanPath}`);
    if (target.startsWith(resolve(rootDir, 'assets') + sep)) {
      return target;
    }
  }
  if (cleanPath === '/pdfjs/pdf.worker.min.mjs') {
    return resolve(rootDir, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
  }
  if (cleanPath.startsWith('/webp/')) {
    const relative = cleanPath.slice('/webp/'.length);
    const webpRoot = resolve(rootDir, 'node_modules/@jsquash/webp/codec/enc');
    const target = resolve(webpRoot, relative);
    if (target.startsWith(webpRoot + sep)) {
      return target;
    }
  }
  if (cleanPath.startsWith('/pdfjs/')) {
    const relative = cleanPath.slice('/pdfjs/'.length);
    const pdfjsRoot = resolve(rootDir, 'node_modules/pdfjs-dist');
    const target = resolve(pdfjsRoot, relative);
    if (target.startsWith(pdfjsRoot + sep)) {
      return target;
    }
  }
  if (cleanPath === '/ocr/worker.min.js') {
    return tesseractWorkerPath;
  }
  if (cleanPath === '/ocr/lang/eng.traineddata.gz') {
    return resolve(
      rootDir,
      'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    );
  }
  if (cleanPath.startsWith('/ocr/core/')) {
    const relative = cleanPath.slice('/ocr/core/'.length);
    const coreRoot = resolve(rootDir, 'node_modules/tesseract.js-core');
    const target = resolve(coreRoot, relative);
    if (target.startsWith(coreRoot + sep)) {
      return target;
    }
  }
  return null;
}

function attachStaticMiddleware(middlewares) {
  middlewares.use(async (req, res, next) => {
    try {
      const cleanPath = req.url ? decodeURIComponent(req.url.split('?')[0]) : '';
      if (cleanPath === '/offline-manifest.json') {
        const pkg = JSON.parse(await readFile(resolve(rootDir, 'package.json'), 'utf8'));
        const manifest = buildOfflineManifest({
          version: pkg.version,
          releaseHash: 'dev',
          entries: [
            { path: 'index.html', bytes: 0, group: 'essential' },
            { path: 'manifest.webmanifest', bytes: 0, group: 'essential' },
            { path: 'pdfjs/pdf.worker.min.mjs', bytes: 0, group: 'editors' },
            { path: 'ocr/worker.min.js', bytes: 0, group: 'ocr' },
            { path: 'ocr/lang/eng.traineddata.gz', bytes: 0, group: 'ocr' },
          ],
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(JSON.stringify(manifest));
        return;
      }
      const target = req.url ? resolveStaticTarget(req.url) : null;
      if (!target) {
        next();
        return;
      }
      const info = await stat(target);
      if (!info.isFile()) {
        next();
        return;
      }
      const body =
        target === tesseractWorkerPath
          ? await readTesseractWorker()
          : await readFile(target);
      res.statusCode = 200;
      res.setHeader(
        'Content-Type',
        MIME_TYPES[extname(target)] || 'application/octet-stream',
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(body);
    } catch {
      next();
    }
  });
}

function revixStaticAssets() {
  let outDir = resolve(rootDir, 'dist');
  const essentialBundlePaths = new Set();
  return {
    name: 'revix-static-assets',
    configResolved(config) {
      outDir = resolve(rootDir, config.build.outDir);
    },
    configureServer(server) {
      attachStaticMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] === '/sw.js')
          res.setHeader('Service-Worker-Allowed', '/');
        next();
      });
    },
    generateBundle(_, bundle) {
      essentialBundlePaths.clear();
      const queue = [];
      const visited = new Set();
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue;
        const modIds = Object.keys(item.modules || {});
        const isOfflineBootstrap = modIds.some((id) =>
          id.replace(/\\/g, '/').includes('/src/offline/'),
        );
        if (item.isEntry || isOfflineBootstrap) {
          queue.push(item.fileName);
        }
      }
      while (queue.length > 0) {
        const fileName = queue.shift();
        if (!fileName || visited.has(fileName)) continue;
        visited.add(fileName);
        const item = bundle[fileName];
        if (!item || item.type !== 'chunk') continue;
        essentialBundlePaths.add(fileName);
        for (const dep of item.imports || []) {
          if (!visited.has(dep)) queue.push(dep);
        }
        for (const css of item.viteMetadata?.importedCss || []) {
          essentialBundlePaths.add(css);
        }
        for (const asset of item.viteMetadata?.importedAssets || []) {
          essentialBundlePaths.add(asset);
        }
      }
    },
    async closeBundle() {
      await mkdir(outDir, { recursive: true });
      await cp(resolve(rootDir, 'assets'), resolve(outDir, 'assets'), {
        recursive: true,
      });
      await cp(
        resolve(rootDir, 'manifest.webmanifest'),
        resolve(outDir, 'manifest.webmanifest'),
      );
      const pdfjsDest = resolve(outDir, 'pdfjs');
      await mkdir(pdfjsDest, { recursive: true });
      await cp(
        resolve(rootDir, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
        resolve(pdfjsDest, 'pdf.worker.min.mjs'),
      );
      for (const dir of PDFJS_ASSET_DIRS) {
        await cp(
          resolve(rootDir, 'node_modules/pdfjs-dist', dir),
          resolve(pdfjsDest, dir),
          { recursive: true },
        );
      }
      const webpDest = resolve(outDir, 'webp');
      await mkdir(webpDest, { recursive: true });
      for (const wasmFile of ['webp_enc.wasm', 'webp_enc_simd.wasm']) {
        await cp(
          resolve(rootDir, 'node_modules/@jsquash/webp/codec/enc', wasmFile),
          resolve(webpDest, wasmFile),
        );
      }
      const ocrDest = resolve(outDir, 'ocr');
      const ocrCoreDest = resolve(ocrDest, 'core');
      const ocrLangDest = resolve(ocrDest, 'lang');
      await mkdir(ocrCoreDest, { recursive: true });
      await mkdir(ocrLangDest, { recursive: true });
      await writeFile(resolve(ocrDest, 'worker.min.js'), await readTesseractWorker());
      await cp(
        resolve(rootDir, 'node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt'),
        resolve(ocrDest, 'worker.min.js.LICENSE.txt'),
      );
      await cp(
        resolve(
          rootDir,
          'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
        ),
        resolve(ocrLangDest, 'eng.traineddata.gz'),
      );
      for (const coreFile of [
        'LICENSE',
        'tesseract-core-lstm.js',
        'tesseract-core-lstm.wasm',
        'tesseract-core-lstm.wasm.js',
        'tesseract-core-relaxedsimd-lstm.js',
        'tesseract-core-relaxedsimd-lstm.wasm',
        'tesseract-core-relaxedsimd-lstm.wasm.js',
        'tesseract-core-simd-lstm.js',
        'tesseract-core-simd-lstm.wasm',
        'tesseract-core-simd-lstm.wasm.js',
        'tesseract-core.js',
        'tesseract-core.wasm',
        'tesseract-core.wasm.js',
        'tesseract-core-relaxedsimd.js',
        'tesseract-core-relaxedsimd.wasm',
        'tesseract-core-relaxedsimd.wasm.js',
        'tesseract-core-simd.js',
        'tesseract-core-simd.wasm',
        'tesseract-core-simd.wasm.js',
      ]) {
        await cp(
          resolve(rootDir, 'node_modules/tesseract.js-core', coreFile),
          resolve(ocrCoreDest, coreFile),
        );
      }

      const headersContent = [
        '/*',
        ...Object.entries(productionHeaders).map(
          ([name, value]) => `  ${name}: ${value}`,
        ),
        '',
        '/sw.js',
        '  Service-Worker-Allowed: /',
        '',
        '/ocr/lang/eng.traineddata.gz',
        '  Content-Type: application/gzip',
        '',
      ].join('\n');
      await writeFile(resolve(outDir, '_headers'), headersContent, 'utf8');

      // Walk dist/ and generate offline-manifest.json + self-contained dist/sw.js
      const pkg = JSON.parse(await readFile(resolve(rootDir, 'package.json'), 'utf8'));
      const entries = [];
      async function walk(dir) {
        const items = await readdir(dir, { withFileTypes: true });
        for (const item of items) {
          const full = resolve(dir, item.name);
          if (item.isDirectory()) {
            await walk(full);
          } else if (item.isFile()) {
            const rel = relative(outDir, full).replace(/\\/g, '/');
            const data = await readFile(full);
            if (data.byteLength > 25 * 1024 * 1024) {
              throw new Error(`Cloudflare Pages asset exceeds 25 MiB: ${rel}`);
            }
            const sha256 = createHash('sha256').update(data).digest('hex');
            const english =
              rel === 'ocr/lang/eng.traineddata.gz' ? getLanguageByCode('eng') : null;
            if (english && sha256 !== english.expectedSha256) {
              throw new Error(
                'Bundled English OCR model does not match its SHA-256 pin.',
              );
            }
            entries.push({
              path: rel,
              bytes: data.byteLength,
              sha256,
              ...(english
                ? { rawBytes: english.rawBytes, rawSha256: english.expectedRawSha256 }
                : {}),
              ...(essentialBundlePaths.has(rel) ? { group: 'essential' } : {}),
            });
          }
        }
      }
      await walk(outDir);
      entries.push({ path: 'offline-manifest.json', bytes: 0 });
      entries.sort((a, b) => a.path.localeCompare(b.path));
      const swSource = await readFile(resolve(rootDir, 'src/sw.js'), 'utf8');
      const verifier = verifyOfflineAsset.toString();
      const releaseHash = createHash('sha256')
        .update(JSON.stringify([pkg.version, entries, swSource, verifier]))
        .digest('hex')
        .slice(0, 32);
      const manifest = buildOfflineManifest({
        version: pkg.version,
        releaseHash,
        entries,
      });
      const manifestJson = JSON.stringify(manifest, null, 2);
      await writeFile(resolve(outDir, 'offline-manifest.json'), manifestJson, 'utf8');
      await writeFile(
        resolve(outDir, 'sw.js'),
        `const __REVIX_OFFLINE_MANIFEST__ = ${JSON.stringify(manifest)};\n${verifier}\n${swSource}`,
        'utf8',
      );
      await writeFile(
        resolve(outDir, '404.html'),
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>REVIX · Not found</title><p>File unavailable. <a href="/">Open REVIX</a>.</p></html>\n',
      );
      await writeThirdPartyNotices(rootDir, outDir);
    },
  };
}

export default defineConfig({
  base: './',
  appType: 'mpa',
  optimizeDeps: {
    exclude: ['@jsquash/webp'],
  },
  plugins: [revixStaticAssets()],
  preview: { headers: productionHeaders },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});
