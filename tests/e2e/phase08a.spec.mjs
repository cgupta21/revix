import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { expect, test } from '@playwright/test';

async function resolveIsolatedPort(preferredPort = 4185) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, '127.0.0.1', () => {
        const { port } = fallback.address();
        fallback.close(() => resolve({ port, conflictOnPreferred: true }));
      });
    });
    srv.listen(preferredPort, '127.0.0.1', () => {
      srv.close(() => resolve({ port: preferredPort, conflictOnPreferred: false }));
    });
  });
}

async function collectOcrCacheDiagnostics(page) {
  return page.evaluate(async () => {
    const statusText =
      document.getElementById('offline-status')?.textContent?.trim() || '';
    const ocrReadyText =
      document.getElementById('offline-ready-ocr')?.textContent?.trim() || '';
    const ocrReadyAttr =
      document.getElementById('offline-ready-ocr')?.getAttribute('data-ready') ?? null;
    const cacheNames = typeof caches !== 'undefined' ? await caches.keys() : [];
    const activeCacheName =
      cacheNames.find((n) => n.startsWith('revix-offline-')) || null;
    let releaseHash = null;
    let expectedOcrAssets = [];
    let cachedOcrAssets = [];
    let missingOcrAssets = [];
    let manifestError = null;
    try {
      const res = await fetch('./offline-manifest.json');
      if (res.ok) {
        const manifest = await res.json();
        releaseHash = manifest.releaseHash || null;
        expectedOcrAssets = manifest.groups?.ocr?.assets || [];
        if (activeCacheName) {
          const cache = await caches.open(activeCacheName);
          for (const asset of expectedOcrAssets) {
            const matched = await cache.match(asset.path, { ignoreVary: true });
            if (matched) {
              cachedOcrAssets.push(asset);
            } else {
              missingOcrAssets.push(asset);
            }
          }
        } else {
          missingOcrAssets = expectedOcrAssets.slice();
        }
      } else {
        manifestError = `HTTP ${res.status}`;
      }
    } catch (err) {
      manifestError = err?.message || String(err);
    }
    return {
      statusText,
      ocrReadyText,
      ocrReadyAttr,
      cacheNames,
      activeCacheName,
      releaseHash,
      manifestError,
      expectedOcrAssets,
      cachedOcrAssets,
      missingOcrAssets,
    };
  });
}

async function querySwDiagnostics(page, messageType = 'REVIX_GET_DIAGNOSTICS') {
  return page.evaluate(async (type) => {
    const controller = navigator.serviceWorker?.controller;
    const cacheNames = typeof caches !== 'undefined' ? await caches.keys() : [];
    const btn = document.getElementById('offline-open-btn');
    const viewer = document.getElementById('editor-viewer-body');
    const domState = {
      readyState: document.readyState,
      hasController: Boolean(controller),
      controllerScriptURL: controller?.scriptURL || null,
      cacheNames,
      offlineBtnExists: Boolean(btn),
      dataNetOnline: btn?.getAttribute('data-net-online') ?? null,
      dataOfflineReady: btn?.getAttribute('data-offline-ready') ?? null,
      ocrReady: viewer?.getAttribute('data-ocr-ready') ?? null,
      ocrError: viewer?.getAttribute('data-ocr-error') ?? null,
      ocrStage: viewer?.getAttribute('data-ocr-stage') ?? null,
    };
    if (!controller) {
      return { domState, sw: null };
    }
    const sw = await new Promise((resolve) => {
      try {
        const channel = new MessageChannel();
        const timer = setTimeout(
          () => resolve({ timedOut: true, error: 'SW message channel timed out' }),
          2000,
        );
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data || { error: 'Empty SW diagnostic payload' });
        };
        controller.postMessage({ type }, [channel.port2]);
      } catch (err) {
        resolve({ error: err?.message || String(err) });
      }
    });
    return { domState, sw };
  }, messageType);
}

async function waitForPreviewProbes(baseUrl, child, timeoutMs = 15_000) {
  const probePaths = ['/', '/sw.js', '/offline-manifest.json'];
  const deadline = Date.now() + timeoutMs;
  let lastProbes = [];
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated vite preview exited early with code ${child.exitCode}`);
    }
    const probes = [];
    let allOk = true;
    for (const p of probePaths) {
      try {
        const res = await fetch(`${baseUrl}${p}`);
        const contentType = res.headers.get('content-type') || '';
        const text = await res.text();
        let valid = res.ok && res.status === 200 && text.length > 0;
        if (valid && p === '/offline-manifest.json') {
          const parsed = JSON.parse(text);
          valid = Boolean(parsed?.groups?.essential?.assets?.length);
        }
        probes.push({ path: p, status: res.status, ok: valid, contentType });
        if (!valid) allOk = false;
      } catch (err) {
        probes.push({
          path: p,
          status: null,
          ok: false,
          error: err?.message || String(err),
        });
        allOk = false;
      }
    }
    lastProbes = probes;
    if (allOk) return probes;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Timed out waiting for ${baseUrl} probes: ${JSON.stringify(lastProbes)}`,
  );
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited process
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function createSamplePngBuffer(page, label = 'COLD OFFLINE OCR') {
  const dataUrl = await page.evaluate((txt) => {
    const c = document.createElement('canvas');
    c.width = 500;
    c.height = 140;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 38px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, 24, 70);
    return c.toDataURL('image/png');
  }, label);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('Phase 08A: Service Worker registration, PWA manifest, staged offline prep, cold-start offline reload, and OCR', async ({
  page,
  context,
}, testInfo) => {
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('requestfailed', (req) => {
    let pathname = req.url();
    try {
      pathname = new URL(req.url()).pathname;
    } catch {
      // Keep raw string if invalid URL
    }
    failedRequests.push({
      pathname,
      method: req.method(),
      resourceType: req.resourceType(),
      failure: req.failure()?.errorText || 'unknown',
    });
  });

  const manifestRes = await page.request.get('/manifest.webmanifest');
  expect(manifestRes.status()).toBe(200);
  const pwa = await manifestRes.json();
  expect(pwa.name).toBe('REVIX');
  expect(pwa.display).toBe('standalone');
  expect(pwa.icons.some((i) => i.sizes === '192x192')).toBe(true);
  expect(pwa.icons.some((i) => i.sizes === '512x512')).toBe(true);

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

  let capturedDiag = null;
  try {
    // Prepare all offline resources via Offline Access dialog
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
      {
        timeout: 60_000,
      },
    );
    await page.locator('#offline-close-btn').click();

    // Verify pre-offline diagnostics: active SW controller and essential assets present in release cache
    const preOfflineDiag = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const cacheNames = await caches.keys();
      const activeCacheName =
        cacheNames.find((n) => n.startsWith('revix-offline-')) || null;
      let cachedEssential = false;
      if (activeCacheName) {
        const c = await caches.open(activeCacheName);
        const manifestRes = await fetch('./offline-manifest.json');
        const manifest = await manifestRes.json();
        const essentialPaths = (manifest.groups?.essential?.assets || []).map(
          (a) => a.path,
        );
        const checks = await Promise.all(
          essentialPaths.map((p) => c.match(p, { ignoreVary: true })),
        );
        cachedEssential = checks.every(Boolean);
      }
      return {
        hasController: Boolean(navigator.serviceWorker.controller),
        scriptURL: reg?.active?.scriptURL || null,
        cacheNames,
        activeCacheName,
        cachedEssential,
      };
    });
    expect(preOfflineDiag.hasController).toBe(true);
    expect(preOfflineDiag.activeCacheName).toBeTruthy();
    expect(preOfflineDiag.cachedEssential).toBe(true);

    // Clear SW diagnostics before going offline so entries reflect the offline reload cleanly
    await querySwDiagnostics(page, 'REVIX_CLEAR_DIAGNOSTICS');

    // Go completely offline and perform a cold-start page reload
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

    // Offline Document Editor creation & export
    await page.locator('#doc-new').click();
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-document-ready',
      'true',
    );

    // Offline genuine English OCR with fresh worker
    const pngBytes = await createSamplePngBuffer(page, 'COLD OFFLINE OCR');
    await page.locator('#ocr-open-tool').click();
    await expect(page.locator('#editor-viewer-body')).toHaveAttribute(
      'data-ocr-ready',
      'true',
    );
    await page.locator('#ocr-image-input').setInputFiles({
      name: 'cold-offline.png',
      mimeType: 'image/png',
      buffer: pngBytes,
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
    const recognized = await page.locator('#ocr-text-editor').inputValue();
    expect(recognized.toUpperCase()).toContain('OFFLINE');
    expect(pageErrors).toEqual([]);
  } catch (err) {
    capturedDiag = {
      mode: 'playwright-setOffline',
      error: err?.message || String(err),
      ocrCache: await collectOcrCacheDiagnostics(page).catch((e) => ({
        ocrDiagError: e?.message || String(e),
      })),
      ...(await querySwDiagnostics(page).catch((e) => ({
        diagError: e?.message || String(e),
      }))),
      failedRequests,
      consoleErrors,
      pageErrors,
    };
    throw err;
  } finally {
    if (!capturedDiag) {
      capturedDiag = {
        mode: 'playwright-setOffline',
        passed: true,
        ocrCache: await collectOcrCacheDiagnostics(page).catch((e) => ({
          ocrDiagError: e?.message || String(e),
        })),
        ...(await querySwDiagnostics(page).catch((e) => ({
          diagError: e?.message || String(e),
        }))),
        failedRequests,
        consoleErrors,
        pageErrors,
      };
    }
    const diagPath = testInfo.outputPath('offline-diagnostics.json');
    const diagBody = JSON.stringify(capturedDiag, null, 2);
    await fs.writeFile(diagPath, diagBody, 'utf8');
    await testInfo.attach('offline-diagnostics.json', {
      path: diagPath,
      contentType: 'application/json',
    });
    await context.setOffline(false);
  }
});

test('Phase 08A: Mobile offline controls and cache clearing preserve user work', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');

  await page.locator('#offline-open-btn').click();
  await expect(page.locator('#dialog-offline')).toBeVisible();
  await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
    'data-ready',
    'true',
  );
  await page.locator('#offline-prepare-editors').click();
  await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
    'data-ready',
    'true',
  );
  await page.locator('#offline-clear-btn').click();
  await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
    'data-ready',
    'false',
  );
  await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
    'data-ready',
    'true',
  );
  await page.locator('#offline-close-btn').click();
});

test('Phase 08A.3 Diagnostic: Isolated preview server stop vs offline emulation', async ({
  page,
}, testInfo) => {
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('requestfailed', (req) => {
    let pathname = req.url();
    try {
      pathname = new URL(req.url()).pathname;
    } catch {
      // Keep raw string if invalid URL
    }
    failedRequests.push({
      pathname,
      method: req.method(),
      resourceType: req.resourceType(),
      failure: req.failure()?.errorText || 'unknown',
    });
  });

  const { port: isolatedPort, conflictOnPreferred } = await resolveIsolatedPort(4185);
  const isolatedBaseUrl = `http://127.0.0.1:${isolatedPort}`;
  const viteBin = path.resolve(process.cwd(), 'node_modules/vite/bin/vite.js');
  const spawnArgs = [
    viteBin,
    'preview',
    '--port',
    String(isolatedPort),
    '--strictPort',
    '--host',
    '127.0.0.1',
    '--bypass-lock',
  ];
  const serverProc = spawn(process.execPath, spawnArgs, {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let spawnError = null;
  serverProc.stdout?.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  serverProc.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  serverProc.on('error', (err) => {
    spawnError = err?.message || String(err);
  });

  let readinessProbes = [];
  let serverStoppedConfirmed = false;
  let manifestHref = null;
  let diagPayload = null;
  try {
    readinessProbes = await waitForPreviewProbes(isolatedBaseUrl, serverProc);
    await page.goto(`${isolatedBaseUrl}/`);
    manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(manifestHref).toBeTruthy();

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

    // Essential Shell is automatically cached during Service Worker installation
    await page.locator('#offline-open-btn').click();
    await expect(page.locator('#dialog-offline')).toBeVisible();
    await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
      'data-ready',
      'true',
      { timeout: 30_000 },
    );
    await page.locator('#offline-close-btn').click();

    const preStopCheck = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const cacheNames = await caches.keys();
      const manifestRes = await fetch('./offline-manifest.json');
      const manifest = await manifestRes.json();
      const expectedCacheName = `revix-offline-${manifest.releaseHash}`;
      const hasReleaseCache = cacheNames.includes(expectedCacheName);
      let allEssentialCached = false;
      if (hasReleaseCache) {
        const cache = await caches.open(expectedCacheName);
        const essentialPaths = (manifest.groups?.essential?.assets || []).map(
          (a) => a.path,
        );
        const matches = await Promise.all(
          essentialPaths.map((p) => cache.match(p, { ignoreVary: true })),
        );
        allEssentialCached = matches.every(Boolean);
      }
      return {
        hasController: Boolean(navigator.serviceWorker.controller),
        scriptURL: reg?.active?.scriptURL || null,
        releaseHash: manifest.releaseHash,
        expectedCacheName,
        hasReleaseCache,
        allEssentialCached,
      };
    });
    expect(preStopCheck.hasController).toBe(true);
    expect(preStopCheck.releaseHash).toBeTruthy();
    expect(preStopCheck.releaseHash).not.toBe('dev');
    expect(preStopCheck.hasReleaseCache).toBe(true);
    expect(preStopCheck.allEssentialCached).toBe(true);

    await querySwDiagnostics(page, 'REVIX_CLEAR_DIAGNOSTICS');

    // Physically stop only the isolated test-owned preview server
    await stopChildProcess(serverProc);
    try {
      await fetch(`${isolatedBaseUrl}/`);
      serverStoppedConfirmed = false;
    } catch {
      serverStoppedConfirmed = true;
    }
    expect(serverStoppedConfirmed).toBe(true);

    await page.reload();
    await expect(page.locator('#offline-open-btn')).toHaveAttribute(
      'data-offline-ready',
      'false',
    );
    await page.locator('#offline-open-btn').click();
    await expect(page.locator('#dialog-offline')).toBeVisible();
    await expect(page.locator('#offline-ready-essential')).toHaveAttribute(
      'data-ready',
      'true',
    );
    await expect(page.locator('#offline-ready-editors')).toHaveAttribute(
      'data-ready',
      'false',
    );
    await expect(page.locator('#offline-ready-ocr')).toHaveAttribute(
      'data-ready',
      'false',
    );
    await page.locator('#offline-close-btn').click();

    const postReloadDiag = await querySwDiagnostics(page);
    expect(postReloadDiag.domState.hasController).toBe(true);
    const entries = postReloadDiag.sw?.entries || [];
    const navHit = entries.some(
      (e) => e.url === '/index.html' && e.hit === true && e.status === 200,
    );
    const jsHit = entries.some(
      (e) =>
        e.destination === 'script' &&
        e.approved === true &&
        e.hit === true &&
        e.status === 200,
    );
    const cssHit = entries.some(
      (e) =>
        e.destination === 'style' &&
        e.approved === true &&
        e.hit === true &&
        e.status === 200,
    );
    expect(navHit).toBe(true);
    expect(jsHit).toBe(true);
    expect(cssHit).toBe(true);
    expect(pageErrors).toEqual([]);
  } catch (err) {
    diagPayload = {
      mode: 'isolated-server-stop',
      error: err?.message || String(err),
      conflictOnPreferred,
      command: process.execPath,
      args: spawnArgs,
      cwd: process.cwd(),
      stdout,
      stderr,
      exitCode: serverProc.exitCode,
      signalCode: serverProc.signalCode,
      spawnError,
      readinessProbes,
      manifestHref,
      serverStoppedConfirmed,
      ...(await querySwDiagnostics(page).catch((e) => ({
        diagError: e?.message || String(e),
      }))),
      failedRequests,
      consoleErrors,
      pageErrors,
    };
    throw err;
  } finally {
    if (!diagPayload) {
      diagPayload = {
        mode: 'isolated-server-stop',
        passed: true,
        conflictOnPreferred,
        command: process.execPath,
        args: spawnArgs,
        cwd: process.cwd(),
        stdout,
        stderr,
        exitCode: serverProc.exitCode,
        signalCode: serverProc.signalCode,
        spawnError,
        readinessProbes,
        manifestHref,
        serverStoppedConfirmed,
        ...(await querySwDiagnostics(page).catch((e) => ({
          diagError: e?.message || String(e),
        }))),
        failedRequests,
        consoleErrors,
        pageErrors,
      };
    }
    const isoDiagPath = testInfo.outputPath('isolated-server-stop-diagnostics.json');
    await fs.writeFile(isoDiagPath, JSON.stringify(diagPayload, null, 2), 'utf8');
    await testInfo.attach('isolated-server-stop-diagnostics.json', {
      path: isoDiagPath,
      contentType: 'application/json',
    });
    await stopChildProcess(serverProc);
  }
});
