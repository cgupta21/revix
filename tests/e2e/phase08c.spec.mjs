import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.gz': 'application/gzip',
  '.pbf': 'application/octet-stream',
};

async function startTwoReleaseDistServer() {
  let mode = 'rel1';
  const releaseTwoShell = Buffer.from(
    (await fs.readFile(path.join(DIST_DIR, 'index.html'), 'utf8')).replace(
      '<html ',
      '<html data-test-release="two" ',
    ),
  );
  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = (req.url || '/').split('?')[0];
      const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.resolve(DIST_DIR, relPath);
      if (!fullPath.startsWith(DIST_DIR)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      let data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      const mime = MIME_MAP[ext] || 'application/octet-stream';
      if (relPath === 'index.html' && mode === 'rel2') data = releaseTwoShell;
      if (relPath === 'sw.js' && mode !== 'rel1') {
        const text = data.toString('utf8');
        const lineEnd = text.indexOf('\n');
        const manifest = JSON.parse(text.slice(text.indexOf('=') + 1, lineEnd - 1));
        manifest.releaseHash = mode === 'rel2' ? 'rel2phase08c' : 'brokenrel-08c';
        const shell = manifest.groups.essential.assets.find(
          (asset) => asset.path === '/index.html',
        );
        if (mode === 'rel2') {
          shell.bytes = releaseTwoShell.length;
          shell.sha256 = createHash('sha256').update(releaseTwoShell).digest('hex');
        } else {
          shell.sha256 = '0'.repeat(64);
        }
        data = Buffer.from(
          'const __REVIX_OFFLINE_MANIFEST__ = ' +
            JSON.stringify(manifest) +
            ';' +
            text.slice(lineEnd),
        );
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'no-store',
        'Service-Worker-Allowed': '/',
      });
      res.end(data);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    setMode: (next) => {
      mode = next;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

async function prepareAllOfflineAndReload(page, context) {
  await test.step('Prepare all offline groups and reload offline', async () => {
    await page.goto('/');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', resolve, {
            once: true,
          });
        });
      }
    });
    await page.locator('#offline-open-btn').click();
    await expect(page.locator('#dialog-offline')).toBeVisible();
    await page.locator('#offline-prepare-all').click();
    await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
      'data-ready',
      'true',
      { timeout: 30_000 },
    );
    await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
      'data-ready',
      'true',
      { timeout: 60_000 },
    );
    await expect(page.locator('#offline-ready-ocr')).toHaveAttribute(
      'data-ready',
      'true',
      { timeout: 60_000 },
    );
    await page.locator('#offline-close-btn').click();

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#offline-open-btn')).toHaveAttribute(
      'data-net-online',
      'false',
    );
    await expect(page.locator('#offline-open-btn')).toHaveAttribute(
      'data-offline-ready',
      'true',
    );
  });
}

async function runWithPhase08cDiagnostics(page, context, testInfo, fn) {
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  try {
    await fn({ pageErrors });
  } catch (err) {
    const diag = await page
      .evaluate(() => {
        const body = document.getElementById('editor-viewer-body');
        const btn = document.getElementById('offline-open-btn');
        return {
          netOnline: btn?.getAttribute('data-net-online') ?? null,
          offlineReady: btn?.getAttribute('data-offline-ready') ?? null,
          pdfReady: body?.getAttribute('data-pdf-ready') ?? null,
          imageReady: body?.getAttribute('data-image-ready') ?? null,
          docReady: body?.getAttribute('data-document-ready') ?? null,
          ocrReady: body?.getAttribute('data-ocr-ready') ?? null,
          ocrProcessing: body?.getAttribute('data-ocr-processing') ?? null,
          ocrStage: body?.getAttribute('data-ocr-stage') ?? null,
          ocrPdfFile: body?.getAttribute('data-ocr-pdf-file') ?? null,
          ocrError: body?.getAttribute('data-ocr-error') ?? null,
          statusText: document.getElementById('editor-status')?.textContent?.trim() || '',
        };
      })
      .catch(() => ({}));
    await testInfo
      .attach('phase08c-diagnostics.json', {
        body: JSON.stringify(
          { error: err?.message || String(err), ...diag, pageErrors, consoleErrors },
          null,
          2,
        ),
        contentType: 'application/json',
      })
      .catch(() => {});
    throw err;
  } finally {
    await context.setOffline(false).catch(() => {});
  }
}

test('Phase 08C: Cold-start offline PDF editing and export', async ({
  page,
  context,
}, testInfo) => {
  await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
    await prepareAllOfflineAndReload(page, context);

    await test.step('Open, navigate, rotate page, and export PDF offline', async () => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage([400, 600]);
      pdfDoc.addPage([400, 600]);
      const pdfBytes = Buffer.from(await pdfDoc.save());

      await page.locator('#file-input').setInputFiles({
        name: 'offline-08c.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBytes,
      });
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-pdf-ready',
        'true',
        { timeout: 30_000 },
      );
      await page.locator('#pdf-next').click();
      await expect(page.locator('#pdf-page-input')).toHaveValue('2');
      await page.locator('#pdf-rotate-page').click();

      const [pdfDownload] = await Promise.all([
        page.waitForEvent('download', { timeout: 25_000 }),
        page.locator('#export').click(),
      ]);
      expect(pdfDownload.suggestedFilename()).toMatch(/offline-08c-edited\.pdf/);
      const pdfStream = await pdfDownload.createReadStream();
      const pdfChunks = [];
      for await (const ch of pdfStream) pdfChunks.push(ch);
      const outPdf = Buffer.concat(pdfChunks);
      expect(outPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const loadedOutPdf = await PDFDocument.load(outPdf);
      expect(loadedOutPdf.getPageCount()).toBe(2);
      expect(loadedOutPdf.getPage(1).getRotation().angle).toBe(90);
    });

    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08C: Cold-start offline Image editing and export', async ({
  page,
  context,
}, testInfo) => {
  await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
    await prepareAllOfflineAndReload(page, context);

    await test.step('Open, rotate, and export PNG image offline', async () => {
      const pngDataUrl = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 120;
        c.height = 80;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#0ea5e9';
        ctx.fillRect(0, 0, 120, 80);
        return c.toDataURL('image/png');
      });
      await page.locator('#file-input').setInputFiles({
        name: 'offline-img.png',
        mimeType: 'image/png',
        buffer: Buffer.from(pngDataUrl.split(',')[1], 'base64'),
      });
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-image-ready',
        'true',
        { timeout: 30_000 },
      );
      await page.locator('#img-rotate-right').click();
      await page.locator('[data-img-tab="export"]').click();
      await page.locator('#img-export-btn').click();
      await expect(page.locator('#img-export-ready-panel')).toHaveAttribute(
        'data-export-state',
        'READY',
        { timeout: 30_000 },
      );
      const [imgDownload] = await Promise.all([
        page.waitForEvent('download', { timeout: 25_000 }),
        page.locator('#img-export-download').click(),
      ]);
      expect(imgDownload.suggestedFilename()).toMatch(/offline-img-edited\.png/);
      const imgStream = await imgDownload.createReadStream();
      const imgChunks = [];
      for await (const ch of imgStream) imgChunks.push(ch);
      const outImg = Buffer.concat(imgChunks);
      expect(outImg.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      expect(outImg.readUInt32BE(16)).toBe(80);
      expect(outImg.readUInt32BE(20)).toBe(120);
    });

    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08C: Cold-start offline Rich Document editing and export', async ({
  page,
  context,
}, testInfo) => {
  await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
    await prepareAllOfflineAndReload(page, context);

    await test.step('Create rich document, type content, and export HTML offline', async () => {
      await page.locator('#doc-new').click();
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-document-ready',
        'true',
        { timeout: 30_000 },
      );
      const pm = page.locator('.revix-doc-prosemirror');
      await expect(pm).toBeVisible();
      await pm.click();
      await page.keyboard.type('REVIX Offline Document 08C');
      await expect(pm).toContainText('REVIX Offline Document 08C');

      await page.locator('#export').click();
      await expect(page.locator('#dialog-doc-export')).toBeVisible();
      await page.locator('#doc-export-format').selectOption('html');
      await page.locator('#doc-export-prepare').click();
      await expect(page.locator('#doc-export-ready-panel')).toBeVisible({
        timeout: 20_000,
      });
      const [docDownload] = await Promise.all([
        page.waitForEvent('download', { timeout: 25_000 }),
        page.locator('#doc-export-download-link').click(),
      ]);
      const docStream = await docDownload.createReadStream();
      const docChunks = [];
      for await (const ch of docStream) docChunks.push(ch);
      expect(Buffer.concat(docChunks).toString('utf8')).toContain(
        'REVIX Offline Document 08C',
      );
    });

    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08C: Cold-start offline scanned-PDF OCR and private-cache exclusion', async ({
  page,
  context,
}, testInfo) => {
  await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
    await prepareAllOfflineAndReload(page, context);

    await test.step('Run offline OCR on scanned PDF', async () => {
      const pngDataUrl = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 480;
        c.height = 140;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 480, 140);
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 40px Arial, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText('OFFLINE PDF OCR', 20, 70);
        return c.toDataURL('image/png');
      });
      const scannedPdf = await PDFDocument.create();
      const img = await scannedPdf.embedPng(
        Buffer.from(pngDataUrl.split(',')[1], 'base64'),
      );
      const p = scannedPdf.addPage([480, 140]);
      p.drawImage(img, { x: 0, y: 0, width: 480, height: 140 });
      const scannedBytes = Buffer.from(await scannedPdf.save());

      await page.locator('#ocr-open-tool').click();
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-ocr-ready',
        'true',
        { timeout: 30_000 },
      );
      await page.locator('#ocr-pdf-input').setInputFiles({
        name: 'private-scanned-08c.pdf',
        mimeType: 'application/pdf',
        buffer: scannedBytes,
      });
      await page.locator('#ocr-run-btn').click();
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-ocr-processing',
        'false',
        { timeout: 30_000 },
      );
      await expect(page.locator('#editor-viewer-body')).not.toHaveAttribute(
        'data-ocr-error',
        /.+/,
      );
      const extracted = await page.locator('#ocr-text-editor').inputValue();
      expect(extracted.toUpperCase()).toContain('OFFLINE');
    });

    await test.step('Export Searchable PDF offline and verify reopened text', async () => {
      await page.locator('#ocr-export-format').selectOption('pdf');
      await page.locator('#ocr-export-prepare').click();
      await expect(page.locator('#ocr-export-ready-panel')).toBeVisible({
        timeout: 20_000,
      });
      const [searchableDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 25_000 }),
        page.locator('#ocr-export-download-link').click(),
      ]);
      const searchablePath = testInfo.outputPath('reopened-searchable.pdf');
      await searchableDl.saveAs(searchablePath);
      await page.locator('#ocr-pdf-input').setInputFiles(searchablePath);
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-ocr-pdf-file',
        'reopened-searchable.pdf',
        { timeout: 20_000 },
      );
      await expect(page.locator('#ocr-text-editor')).toHaveValue('');
      await page.locator('#ocr-pdf-mode').selectOption('native');
      await page.locator('#ocr-run-btn').click();
      await expect(page.locator('#editor-status')).toContainText(
        /PDF extraction complete/i,
        { timeout: 30_000 },
      );
      await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
        'data-ocr-processing',
        'false',
      );
      await expect(page.locator('#ocr-pdf-method-badge')).toHaveText('Native PDF Text');
      const reopenedText = await page.locator('#ocr-text-editor').inputValue();
      expect(reopenedText.toUpperCase()).toContain('OFFLINE');
    });

    await test.step('Verify private user filenames are excluded from Cache Storage', async () => {
      const cachedKeys = await page.evaluate(async () => {
        const names = await caches.keys();
        const urls = [];
        for (const n of names) {
          const c = await caches.open(n);
          const keys = await c.keys();
          for (const k of keys) urls.push(k.url);
        }
        return urls;
      });
      expect(cachedKeys.some((u) => u.includes('private-scanned-08c'))).toBe(false);
    });

    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08C: Preparation cancellation, cache clearing, and recovery when connectivity returns', async ({
  page,
  context,
}, testInfo) => {
  await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
    await test.step('Clear cache, cancel preparation mid-flight, and recover', async () => {
      await page.goto('/');
      await page.locator('#offline-open-btn').click();
      await expect(page.locator('#dialog-offline')).toBeVisible();

      await page.locator('#offline-clear-btn').click();
      await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
        'data-ready',
        'false',
      );
      await page.locator('#offline-prepare-editors').click();
      await page.locator('#offline-cancel-btn').click();
      await page.locator('#offline-prepare-editors').click();
      await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
        'data-ready',
        'true',
        { timeout: 60_000 },
      );
      await page.locator('#offline-close-btn').click();
    });

    expect(pageErrors).toEqual([]);
  });
});

test('Phase 08C: a waiting release preserves every open tab and keeps its shell isolated', async ({
  page,
  context,
}) => {
  const srv = await startTwoReleaseDistServer();
  try {
    await page.goto(srv.baseUrl);
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
      .toBe('activated');
    const pageB = await context.newPage();
    await pageB.goto(srv.baseUrl);
    await pageB.locator('#doc-new').click();
    const editor = pageB.locator('.revix-doc-prosemirror');
    await editor.fill('Unsaved multi-tab work');
    await expect(editor).toHaveText('Unsaved multi-tab work');

    srv.setMode('rel2');
    await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration()).update(),
    );
    await page.locator('#offline-open-btn').click();
    await expect(page.locator('#offline-update-banner')).toBeVisible();
    await page.locator('#offline-apply-update').click();
    await expect(page.locator('#editor-status')).toContainText(/Close every REVIX tab/i);
    await expect(editor).toHaveText('Unsaved multi-tab work');

    // A legacy message and a new client cannot bypass the browser's waiting lifecycle.
    await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration()).waiting.postMessage({
        type: 'REVIX_SKIP_WAITING',
      }),
    );
    const newTab = await context.newPage();
    await newTab.goto(srv.baseUrl);
    await expect(newTab.locator('html')).not.toHaveAttribute('data-test-release');
    await expect
      .poll(() =>
        newTab.evaluate(
          async () => (await navigator.serviceWorker.getRegistration()).waiting?.state,
        ),
      )
      .toBe('installed');
    await newTab.close();
    await pageB.close();
    await expect(page.locator('#offline-update-banner')).toBeVisible();

    // Leaving the last incumbent document permits native activation.
    await page.goto('about:blank');
    await expect
      .poll(async () => {
        await page.goto(srv.baseUrl);
        const release = await page.evaluate(
          async () => (await (await fetch('/offline-manifest.json')).json()).releaseHash,
        );
        if (release !== 'rel2phase08c') await page.goto('about:blank');
        return release;
      })
      .toBe('rel2phase08c');
    await expect(page.locator('html')).toHaveAttribute('data-test-release', 'two');
    const releaseCaches = await page.evaluate(async () =>
      (await caches.keys()).filter((key) => key.startsWith('revix-offline-')),
    );
    expect(releaseCaches).toContain('revix-offline-rel2phase08c');
    expect(releaseCaches).toHaveLength(2);
  } finally {
    await srv.close();
  }
});

test('Phase 08C: Failed update installation preserves previous working release offline', async ({
  page,
  context,
}, testInfo) => {
  const srv = await startTwoReleaseDistServer();
  try {
    await runWithPhase08cDiagnostics(page, context, testInfo, async ({ pageErrors }) => {
      await test.step('Prepare release 1 offline on isolated server', async () => {
        await page.goto(srv.baseUrl);
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) {
            await new Promise((resolve) => {
              navigator.serviceWorker.addEventListener('controllerchange', resolve, {
                once: true,
              });
            });
          }
        });
        await page.locator('#offline-open-btn').click();
        await page.locator('#offline-prepare-all').click();
        await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
          'data-ready',
          'true',
          { timeout: 30_000 },
        );
        await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
          'data-ready',
          'true',
          { timeout: 60_000 },
        );
        await expect(page.locator('#offline-ready-ocr')).toHaveAttribute(
          'data-ready',
          'true',
          { timeout: 60_000 },
        );
        await page.locator('#offline-close-btn').click();
      });

      await test.step('Simulate failed SW install and verify previous release survives offline', async () => {
        srv.setMode('broken');
        await page.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          await reg?.update().catch(() => {});
          const inst = reg?.installing;
          if (inst && inst.state !== 'redundant') {
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, 4000);
              inst.addEventListener('statechange', () => {
                if (inst.state === 'redundant' || inst.state === 'installed') {
                  clearTimeout(timer);
                  resolve();
                }
              });
            });
          }
        });
        srv.setMode('rel1');

        await context.setOffline(true);
        await page.reload();
        await expect(page.locator('#offline-open-btn')).toHaveAttribute(
          'data-net-online',
          'false',
        );
        await expect(page.locator('#offline-open-btn')).toHaveAttribute(
          'data-offline-ready',
          'true',
        );
        const cacheKeys = await page.evaluate(async () => caches.keys());
        expect(cacheKeys.some((k) => k.includes('brokenrel-'))).toBe(false);
      });

      expect(pageErrors).toEqual([]);
    });
  } finally {
    await srv.close();
  }
});
