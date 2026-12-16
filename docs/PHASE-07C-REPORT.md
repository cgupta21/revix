# REVIX Phase 07C Report — OCR Integration, Optimization and Final Verification

**Status:** `COMPLETE — OWNER-VERIFIED ACCEPTANCE` (`v0.7.0`)
**Release:** `v0.7.0` (Full Phase 07 release baseline: `332/332` executions across `192` unique tests; `0` vulnerabilities)

## 1. Scope & Hardening Summary

- **Model Integrity & Caching (`src/ocr/languages.js`, `src/ocr/model-cache.js`, `src/ocr/limits.js`):**
  - Pinned `@tesseract.js-data/<lang>@1.0.0` (`4.0.0_best_int`, `Apache-2.0`) and bundled English (`eng`) SHA-256 (`45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91`, `2,952,873` bytes compressed / `5,199,098` bytes decompressed).
  - Upgraded `OcrModelCache` to `revix-ocr-models` v2 with full `gunzipSync` stream validation, `120 MiB` decompressed-size cap (gzip-bomb protection), stale-version eviction, `redirect: 'error'` enforcement, concurrent download deduplication (`_inFlightDownloads`), and explicit offline error messages for uncached remote models.
  - Non-bundled language models do not have hardcoded SHA-256 hashes because only `eng` is locally bundled; self-computed hashes are never treated as proof of authenticity.
- **Offline & Worker Lifecycle (`src/ocr/worker-manager.js`):**
  - Bundled English (`eng`) uses `langPath: '/ocr/lang'` with zero external network requests.
  - Cancelled or failed worker initializations terminate cleanly without leaving orphan workers.
- **Deskew & Peak Memory Bounds (`src/ocr/preprocessing.js`, `src/ocr/results.js`, `src/ocr/pdf-recognition.js`):**
  - Implemented deterministic bilinear deskew (`-15°..15°`) in `preprocessRgbaImage`, inverse deskew coordinate mapping in `mapPreprocessedBoxToSource`, and `#ocr-pre-deskew` UI control.
  - Scaled PDF render pixel budgets inversely by `upscale^2` to keep peak RGBA + preprocessing allocations within the `24,000,000` pixel (`~91.6 MiB`) limit.
- **Searchable PDF Duplicate Prevention (`src/ocr/searchable-pdf.js`):**
  - Skips adding duplicate invisible text overlays on pages with usable native text even when Force OCR is used, and tags exported PDFs with `/REVIXSearchableOcr` to block accidental repeated searchable PDF overlays.
- **Accessibility & Mobile:**
  - Added `aria-live="polite"` to `#ocr-progress-label` and `#ocr-pdf-queue-summary`.

## 2. Non-Browser Verification Results

- **Targeted OCR Tests (`tests/ocr-engine.test.mjs`, `tests/ocr-pdf.test.mjs`, `tests/ocr-integration.test.mjs`):** `23/23` passed (`8` + `6` + `9`).
- **Full Unit Test Suite (`npm test`):** `122/122` passed (`121` prior + `1` Phase 07C.2 offline/warm-worker regression test).
- **Production Build (`npm run build`):** Passed (`316` modules transformed).
- **Formatting (`npm run format:check`):** Passed.
- **Diff Check (`git diff --check`):** Passed.
- **`npm audit`:** Unavailable in offline sandbox (`ENOTFOUND registry.npmjs.org`); no npm dependencies were added or modified in Phase 07C.
- **Browser Tests & Final Acceptance (`v0.7.0`):**
  - **Unit Tests (`npm test`):** `122/122` passed (`23/23` OCR-specific unit & integration tests, including genuine local Tesseract.js Node recognition).
  - **Chromium Full Regression:** `70/70` passed (`11/11` targeted geometry regression).
  - **Firefox Full Regression (after Phase 07C.4 test-harness-only fix):** `70/70` passed (`1/1` targeted geometry remediation).
  - **WebKit Full Regression:** `70/70` passed (`11/11` targeted geometry regression).
  - **Combined Targeted OCR Regression:** `21/21` passed (`6/6` 07A, `6/6` 07B, `9/9` 07C).
  - **Release Baseline:** `332/332` executions across `192` unique test cases; `0` failures.
  - **`npm audit`:** `0` vulnerabilities.

### Phase 07C.4 — Firefox Geometry Regression Remediation (Test-Harness-Only)

- **Confirmed Root Cause (from `test-results/firefox-phase07-release/.../trace.zip`):**
  - `uploadPdfAndOpenGeometry()` in `tests/e2e/phase03c.spec.mjs:33-45` waited only for `#pdf-canvas[data-rendered="true"]` (which is set before `isOpeningPdf = false` and `syncWorkspaceChrome()` in `src/app.js:952-957`) and `#pdf-mode-crop` `toBeEnabled()` (which is never disabled).
  - When Playwright clicked `#pdf-mode-crop`, CSS `scroll-behavior: smooth` (`src/styles.css:22`) initiated a smooth scroll in Firefox (`jcix@2407`: `scrolling into view if needed` → `done scrolling` in `1.4 ms`), causing the synthetic click at `46581 ms` to miss the moving button before smooth scrolling settled.
- **Correction Applied (`tests/e2e/phase03c.spec.mjs` only; zero production changes):**
  - Updated `uploadPdfAndOpenGeometry()` to wait for `#editor-viewer-body[data-pdf-ready="true"]`, `#pdf-canvas[data-rendered="true"]`, and `#pdf-mode-crop` visibility/enabled state, then align `#pdf-mode-crop` with `scrollIntoView({ behavior: 'instant', block: 'center' })` before clicking. All geometry toolbar, sidebar, crop rectangle, export, and reopen assertions remain intact.

### Phase 07C.3 — Mobile Theme Compatibility Remediation (Test-Harness-Only)

- **Confirmed Root Cause (`tests/e2e/phase07c.spec.mjs:167`):** The test clicked `#theme-toggle`, which does not exist in `index.html`. The actual theme toggle button is `#theme` (`index.html:44`, `src/app.js:1785`).
- **Correction Applied (`tests/e2e/phase07c.spec.mjs` only; zero production changes):** Updated the selector to `#theme`, verified `data-theme` transitions from `dark` to `light`, confirmed recognized OCR text (`MOBILE`) and `#ocr-run-btn` / `#ocr-text-editor` remain visible and preserved across theme switching, and asserted zero horizontal overflow (`scrollWidth <= innerWidth`) at `375×812`.

### Phase 07C.2 — Offline OCR Recognition Remediation

- **Confirmed Root Cause (from `test-results/chromium-phase07c1-final/` `trace.zip`):**
  - `tests/e2e/phase07c.spec.mjs` called `context.setOffline(true)` **before** the OCR worker, WASM core, or bundled `eng.traineddata.gz` model had been initialized or cached.
  - Because REVIX does not yet have a Service Worker (deferred to Phase 08), Playwright's offline mode caused the same-origin fetch for `http://127.0.0.1:4179/ocr/lang/eng.traineddata.gz` to fail with `net::ERR_INTERNET_DISCONNECTED` (`data-ocr-error="Failed to fetch"`).
  - Additionally, `tests/e2e/phase07c.spec.mjs` did not check `data-ocr-error` before reading `#ocr-text-editor`, masking the fetch error as an empty recognition string `""`.
- **Production & Test Corrections:**
  - `src/ocr/model-cache.js`: Added explicit `Offline: <Language> OCR model is not cached locally...` error handling when `navigator.onLine === false` during fetch failure.
  - `src/ocr/worker-manager.js`: Added `isWorkerReady(languages)` helper to inspect initialized worker readiness.
  - `tests/e2e/phase07c.spec.mjs`: Split verification into (A) local English OCR with all external origins aborted via `page.route`, (B) warm-offline recognition (initialize worker + cache `eng` online, then `setOffline(true)` and recognize a brand-new `OFFLINE GENUINE` image), and (C) mobile/theme compatibility, asserting `not.toHaveAttribute('data-ocr-error', /.+/)` on all recognition runs.
  - `tests/ocr-integration.test.mjs`: Added regression tests for warm worker reuse when network fails and explicit offline error messaging for uncached models.
- **Remaining Offline Limitation:** Cold-start offline OCR (opening REVIX for the first time with zero network connectivity and no prior cached assets) requires Service Worker asset caching, which is intentionally scheduled for Phase 08.

### Phase 07C.1 — Genuine OCR Recognition Regression Remediation

- **Confirmed Root Cause (from `test-results/chromium-phase07c/` `trace.zip`):**
  - `OcrModelCache._downloadAndCacheModel()` in `src/ocr/model-cache.js` fetched `/ocr/lang/eng.traineddata.gz` (`HTTP 200`, `2,952,873` bytes), and the browser resolved `response.url` to `http://127.0.0.1:4179/ocr/lang/eng.traineddata.gz`.
  - `isApprovedModelUrl()` in `src/ocr/languages.js` compared `response.url === '/ocr/lang/eng.traineddata.gz'` literally, returning `false` and rejecting the bundled English model with `"OCR model response URL did not match approved source."` before Tesseract worker initialization.
- **Production & Test Corrections:**
  - `src/ocr/languages.js`: Updated `isApprovedModelUrl()` to accept same-origin resolved URLs (`parsed.origin === window.location.origin && parsed.pathname === expected && !parsed.search && !parsed.hash`) for relative bundled paths while still rejecting cross-origin, query, and hash mismatches.
  - `src/ocr/model-cache.js`: Replaced `gunzipSync` with streaming `fflate.Gunzip` in `verifyGzipModelBytes()` so oversized gzip streams abort during decompression before unbounded allocation.
  - `src/ocr/workspace-ui.js` & `tests/e2e/phase07a.spec.mjs`: Added `data-ocr-error` / `#ocr-progress-label` error diagnostics on recognition failure and asserted `not.toHaveAttribute('data-ocr-error', /.+/)` prior to checking `#ocr-text-editor`.
  - `tests/ocr-integration.test.mjs`: Added unit tests for same-origin resolved `response.url` approval and genuine local Tesseract.js English recognition on a deterministic bitmap fixture.
