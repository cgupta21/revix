# REVIX Phase 08B Report — Performance, Memory and Large-File Optimization

**Status:** `COMPLETE — OWNER-VERIFIED ACCEPTANCE`
**Baseline:** `v0.7.0` (`137/137` unit tests; `5/5` Phase 08B performance unit tests; Chromium `3/3`, Firefox `3/3`, WebKit `3/3`)

## 1. Repeatable Performance Baseline (`scripts/measure-perf.mjs`)

| Metric                                       |  Before (Phase 08A Accepted) |            After (Phase 08B) |                                 Change |
| -------------------------------------------- | ---------------------------: | ---------------------------: | -------------------------------------: |
| Initial JS (`dist/assets/index-*.js`, raw)   |                `1,214,937` B |                   `49,604` B |          **`-1,165,333` B (`-95.9%`)** |
| Initial JS (gzip level 9)                    |                  `406,950` B |                   `16,032` B |            **`-390,918` B (`-96.1%`)** |
| Initial JS (Brotli)                          |                  `349,669` B |                   `14,214` B |            **`-335,455` B (`-95.9%`)** |
| Initial CSS (`dist/assets/index-*.css`, raw) |                   `37,485` B |                   `37,485` B |                                  `0` B |
| Initial CSS (gzip / Brotli)                  |        `7,444` B / `6,604` B |        `7,444` B / `6,604` B |                                  `0` B |
| Essential Offline Group                      |   `44` files / `1,576,065` B |     `46` files / `427,105` B |          **`-1,148,960` B (`-72.9%`)** |
| Editors Offline Group                        |  `234` files / `8,201,006` B |  `252` files / `9,353,314` B | `+1,152,308` B (deferred from initial) |
| OCR Offline Group                            |  `20` files / `48,308,789` B |  `20` files / `48,308,789` B |                                  `0` B |
| Total Offline Asset Inventory                | `298` files / `58,085,860` B | `318` files / `58,089,208` B |            `+3,348` B (chunk wrappers) |

## 2. Implemented Optimizations

1. **Lazy-Loaded PDF & Image Engines (`src/app.js`):**
   - Removed eager top-level imports of `PdfWorkspaceSession`, all 6 PDF controller modules (`organizer-ui`, `annotations/panel-ui`, `editor/editor-ui`, `geometry/geometry-ui`, `customization/customize-ui`, `signatures/sign-fill-ui`), `ImageDocumentSession`, and `createImageWorkspaceController`.
   - Added cached `ensurePdfEngine()` and `ensureImageEngine()` dynamic-import loaders (matching the existing `ensureDocumentEngine()` and `ensureOcrEngine()` pattern), preserving branding, signature laser animation (`mountLaser`), and essential offline bootstrap.
   - Guarded all pre-load `pdfSession?.`, `imageSession?.`, and `imageController?.` accesses across workspace chrome, history UI, file switching, export, and unsaved-work prompts.

2. **PDF Thumbnail Scheduling & Memory Cleanup (`src/pdf/workspace-session.js`):**
   - Added `#thumbBatchId` cancellation in `renderAllThumbnails()` and `clearThumbnailCanvases()` so rapid page navigation, zoom, or document switching cancels superseded thumbnail loops immediately.
   - Ordered `renderAllThumbnails()` outward from `#currentPage` so visible and nearby page thumbnails render first; preserved `canvas.width = 0; canvas.height = 0` memory release in `clearThumbnailCanvases()` and `close()`.

3. **Bounded-Concurrency Offline Preparation (`src/offline/cache-manager.js`):**
   - Updated `prepareFeatureGroup()` from strictly sequential single-asset fetching to a bounded worker pool (`concurrency = 4`, clamped `1..6`) with immediate abort/error short-circuiting and preserved SHA-256 verification for `/ocr/lang/eng.traineddata.gz`.

4. **OCR Storage Evaluation:**
   - Evaluated the 4 packaged `tesseract.js-core` variants (`standard`, `simd`, `relaxedsimd`, `lstm` + non-`lstm`, totaling `20` OCR files / `48,308,789` B). Retained all `20` files in `dist/ocr/` and `offline-manifest.json` so Chromium (Relaxed SIMD), Firefox, and WebKit retain guaranteed fallback execution and accurate readiness accounting.

## 3. Verification Results (Non-Browser)

- **Targeted Performance Unit Tests (`node --test tests/performance-engine.test.mjs`):** `4/4` passed.
- **Full Unit Test Suite (`npm test`):** `136/136` passed (`132` prior + `4` Phase 08B tests).
- **Production Build (`npm run build`):** Passed (`323` modules transformed).
- **Service Worker Syntax (`node --check dist/sw.js`):** Passed.
- **Preview HTTP Check (test-owned `vite preview` on port `4186`):** Passed (`20/20` OCR assets, essential startup chunks, `/sw.js`, `/offline-manifest.json`).
- **Formatting & Diff (`npm run format:check`, `git diff --check`):** Passed.

## 4. Browser Test Inventory (`tests/e2e/phase08b.spec.mjs` — Created, Not Executed)

1. `Phase 08B: Lazy workspace initialization defers heavy editor chunks until opened`
2. `Phase 08B: Rapid PDF navigation and clean document switching`
3. `Phase 08B: Large image editing, export preparation, and mobile responsiveness`

## 5. Known Limitations & Phase 08C Scope

- Cross-browser Playwright verification of `tests/e2e/phase08b.spec.mjs` remains pending owner execution.
- Multi-version cache isolation hardening, update lifecycle stress testing, and final cross-browser offline integration belong to **Phase 08C**.

### Phase 08B.1 — Lazy PDF Engine Initialization Remediation

- **Confirmed Root Cause (`test-results/chromium-phase08b/`, `firefox-phase08b/`, `webkit-phase08b/`):**
  - `1-trace.trace` recorded two `pageerror` exceptions during initial page load and PDF file opening:
    1. `TypeError: Cannot read properties of null (reading 'unmountStage')` in `drawTextOrImage()` at initial load (`imageController` was `null` before `ensureImageEngine()`).
    2. `TypeError: Cannot read properties of null (reading 'detachOverlay')` in `buildPdfStage()` (`openPdfFile()` called `buildPdfStage()` before `ensurePdfEngine()` initialized `contentEditor`, `annotationUi`, `geometryUi`, `customizeUi`, and `signFillUi`).
- **Production & Test-Harness Corrections:**
  - `src/app.js`:
    - Guarded `imageController?.unmountStage()` in `drawTextOrImage()`, all overlay `?.detach*()` / `?.attach*()` calls in `buildPdfStage()`, `pdfSession?.close()` in `openPdfFile()`'s catch block, and `pagehide` cleanup.
    - Reordered `openPdfFile()` to await `Promise.all([ensurePdfEngine(), file.arrayBuffer()])` before calling `buildPdfStage()` so all 6 PDF controllers are initialized before attaching overlays.
    - Added `.catch()` promise reset to `ensurePdfEngine()` and `ensureImageEngine()` so failed lazy initialization recovers cleanly on retry.
  - `tests/performance-engine.test.mjs`: Added regression test verifying `drawTextOrImage()`/`buildPdfStage()` guards, `openPdfFile()` ordering, and concurrent lazy-init promise reuse + retry-after-failure.
  - `tests/e2e/phase08b.spec.mjs`: Added browser failure diagnostics (`pageErrors`, `consoleErrors`, `failedRequests`, `#editor-viewer-body` readiness) attached as `phase08b-diagnostics.json`.
- **Non-Browser Verification (Phase 08B.1):**
  - `node --test tests/performance-engine.test.mjs`: `5/5` passed.
  - `npm test`: `137/137` passed.
  - `npm run build` & `node scripts/measure-perf.mjs`: Initial JS `49,674` B raw (`16,041` B gzip, `14,220` B Brotli); Essential group `46` files / `427,175` B; Editors `252` files / `9,353,314` B; OCR `20` files / `48,308,789` B.
  - `node --check dist/sw.js`, `npm run format:check`, `git diff --check`, and preview HTTP check (port `4186`): all passed.

### Phase 08B.2 — Browser Test Selector and Navigation Verification Correction (Test-Harness Only)

- **Owner-Verified Browser Milestone:**
  - `Phase 08B: Lazy workspace initialization defers heavy editor chunks until opened` **passed across Chromium, Firefox, and WebKit**.
- **Confirmed Test-Harness Root Cause (`test-results/*-phase08b1-final/` & static `index.html` audit):**
  - No production defect was found; `tests/e2e/phase08b.spec.mjs` used three nonexistent/incomplete selectors:
    1. `#pdf-page-indicator` (line 135) does not exist in `index.html`; the actual PDF page indicators are `#pdf-page-input` (value `'4'`) and `#pdf-page-total` (text `'5'`).
    2. `#img-export-download-link` and `#img-export-close-btn` do not exist in `index.html`; the actual IDs are `#img-export-download` and `#img-export-cancel` inside `#img-export-ready-panel[data-export-state="READY"]`.
    3. `[data-img-tab="export"]` must be selected before clicking `#img-export-btn`.
- **Test-Harness-Only Corrections (No Production Changes):**
  - `tests/e2e/phase08b.spec.mjs`: Replaced `#pdf-page-indicator` with `#pdf-page-input` (`'4'`) + `#pdf-page-total` (`'5'`) + `#pdf-canvas` checks; updated image export flow to click `[data-img-tab="export"]`, wait for `#img-export-ready-panel[data-export-state="READY"]`, assert `#img-export-download`, and click `#img-export-cancel`; added `runWithDiagnostics()` failure attachment (`phase08b-diagnostics.json`) to all three tests.
- **Non-Browser Verification (Phase 08B.2):**
  - `node --test tests/performance-engine.test.mjs`: `5/5` passed.
  - `npm run format:check` & `git diff --check`: passed.

### Phase 08B.3 — PDF Workspace Resource Cleanup Verification

- **Owner-Verified Browser Milestone:**
  - `Phase 08B: Large image editing, export preparation, and mobile responsiveness` **passed in Chromium**.
- **Confirmed Production Defect (`src/app.js`):**
  - When switching from PDF to `#doc-new`, `runOpenFile()` (`document` branch), or `openOcrMode()`, `src/app.js` called `await pdfSession?.close()` (cancelling renders and destroying PDF.js state), **but never cleared `#editor-content` or `#pdf-thumbnails` or called `clearPdfCanvas()`**. Consequently, `#pdf-canvas` remained attached inside hidden `#editor-content` with its full backing pixel buffer (`width > 0`, `height > 0`) unreleased.
- **Production & Test-Harness Corrections:**
  - `src/app.js`: Added `clearPdfStageDom()` (`clearPdfCanvas()` zeroing `width`/`height` + `content.replaceChildren()` + `thumbnailsEl.replaceChildren()`) and invoked it on PDF exit in `#doc-new`, `openOcrMode()`, and `runOpenFile()` (`document` branch); also guarded `imageController?.unmountStage()` / `imageSession?.close()` in `runOpenFile()`.
  - `tests/performance-engine.test.mjs`: Added regression check verifying `clearPdfStageDom()` is defined and called across all 3 workspace exit paths.
  - `tests/e2e/phase08b.spec.mjs`: Added `#pdf-thumbnails canvas` count `0` check after switching to `#doc-new`, plus PDF reopening verification (`data-pdf-ready="true"`, page `1` of `5`, `#pdf-canvas` visible).
- **Non-Browser Verification (Phase 08B.3):**
  - `node --test tests/performance-engine.test.mjs`: `5/5` passed.
  - `npm test`: `137/137` passed.
  - `npm run build` & `node scripts/measure-perf.mjs`: Initial JS `49,749` B raw (`16,051` B gzip, `14,259` B Brotli).
  - `node --check dist/sw.js`, `npm run format:check`, & `git diff --check`: passed.

### Owner-Verified Browser Acceptance (Phase 08B)

- **Chromium (`tests/e2e/phase08b.spec.mjs`):** `3/3` passed.
- **Firefox (`tests/e2e/phase08b.spec.mjs`):** `3/3` passed.
- **WebKit (`tests/e2e/phase08b.spec.mjs`):** `3/3` passed.
- **Total Phase 08B Browser Verification:** `9/9` executions passed across all 3 engines.
