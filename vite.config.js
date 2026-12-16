import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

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

function resolveStaticTarget(urlPathname) {
  const cleanPath = decodeURIComponent(urlPathname.split('?')[0]);
  if (cleanPath === '/manifest.webmanifest') {
    return resolve(rootDir, 'manifest.webmanifest');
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
    return resolve(rootDir, 'node_modules/tesseract.js/dist/worker.min.js');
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
      const body = await readFile(target);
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
  return {
    name: 'revix-static-assets',
    configResolved(config) {
      outDir = resolve(rootDir, config.build.outDir);
    },
    configureServer(server) {
      attachStaticMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachStaticMiddleware(server.middlewares);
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
      await cp(
        resolve(rootDir, 'node_modules/tesseract.js/dist/worker.min.js'),
        resolve(ocrDest, 'worker.min.js'),
      );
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
        'tesseract-core-simd-lstm.js',
        'tesseract-core-simd-lstm.wasm',
        'tesseract-core-simd-lstm.wasm.js',
        'tesseract-core.js',
        'tesseract-core.wasm',
        'tesseract-core.wasm.js',
        'tesseract-core-simd.js',
        'tesseract-core-simd.wasm',
        'tesseract-core-simd.wasm.js',
      ]) {
        await cp(
          resolve(rootDir, 'node_modules/tesseract.js-core', coreFile),
          resolve(ocrCoreDest, coreFile),
        );
      }
    },
  };
}

export default defineConfig({
  base: './',
  optimizeDeps: {
    exclude: ['@jsquash/webp'],
  },
  plugins: [revixStaticAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});
