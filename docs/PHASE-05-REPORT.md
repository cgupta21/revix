# REVIX Phase 05 Report — Image Editing Engine

**Status: COMPLETE — OWNER ACCEPTED (`v0.5.0`)**

## Overview

Phase 05 introduces a local, privacy-first Image Editing Engine under `src/image/`, using browser-native Canvas 2D compositing and SVG interactive overlays without adding third-party image editor frameworks or runtime dependencies.

## Architecture & Changed Files

### New Modules (`src/image/`)

- `src/image/limits.js`: Resource limits (`IMAGE_LIMITS`), magic-byte signature validation (`detectImageSignature`, `validateImageInput`), header-only dimension parsing before decode (`parseImageDimensionsFromHeader`), EXIF orientation parsing (`parseExifOrientation`), and intermediate buffer budget checks.
- `src/image/geometry.js`: Aspect ratio presets (`free`, `original`, `1:1`, `4:3`, `3:2`, `16:9`, `9:16`, `custom`), 8-handle crop clamping, pixel/percentage resize calculations, rotated bounding boxes, viewport-to-document coordinate mapping, and synchronized object/stroke geometry transforms.
- `src/image/adjustments.js`: Non-destructive, alpha-preserving pixel adjustments (`brightness`, `contrast`, `saturation`, `exposure`, `temperature`, `gamma`, `highlights`, `shadows`) and reorderable filter stack (`grayscale`, `sepia`, `invert`, `blur`, `sharpen`).
- `src/image/drawing.js`: `brush`, `pencil`, `highlighter`, and `eraser` stroke creation, bounded point sampling (`maxDrawingPointsPerStroke`), and Canvas 2D smooth stroke rendering.
- `src/image/objects.js`: Stable-ID editable objects (`text`, `shape` [`rect`, `rounded-rect`, `ellipse`, `line`, `arrow`], `image-overlay`), local/system font list, duplication, hit-testing, and Canvas 2D rendering.
- `src/image/layers.js`: `raster`, `drawing`, `text`, `shape`, and `image-overlay` layers with visibility, lock enforcement, opacity, duplication, reordering, and deletion guards.
- `src/image/selection.js`: Rectangular and freeform (scanline polygon) selection masks, move, invert, clear, delete selected pixels, and copy selection to a new layer while preserving transparency.
- `src/image/history.js`: Bounded `ImageHistory` (`maxHistoryDepth: 40`, `maxHistoryMemoryBytes: 48 MiB`), sharing immutable `originalSource` buffers by reference, tracking `exportBaselineIndex` and `hasUnsavedChanges`.
- `src/image/renderer.js`: Preview and full-resolution Canvas 2D compositing with reduced-resolution interactive previews (`previewMaxDimension: 1200`), non-mutating original-vs-edited comparison support, and surface cleanup.
- `src/image/export.js`: Flattened PNG, JPEG (with explicit background compositing), and WebP export with encoded MIME/signature validation (`detectImageSignature`) and filename sanitization.
- `src/image/document.js`: `ImageDocumentSession` coordinating validation, EXIF normalization, immutable `originalSource`, geometry, adjustments, filters, drawing, objects, layers, selection, history, and generation/lifecycle guards.
- `src/image/workspace-ui.js`: Interactive Canvas 2D + SVG stage controller, 25%–400% zoom, Fit/100%, pan, transparency checkerboard, comparison toggle, and studio tabs.

### Updated Files

- `index.html`: Added `#image-toolbar`, `#image-sidebar`, `#inspector-image`, and `#img-overlay-input`.
- `src/styles.css`: Added Phase 05 workspace, checkerboard stage, SVG overlay, and responsive studio sidebar styles.
- `src/app.js`: Integrated `ImageDocumentSession` and `createImageWorkspaceController` with existing file opening, unsaved-change confirmation, zoom, rotate, export, and `pagehide` cleanup while keeping PDF and text modes independent.
- `README.md` and `docs/DEVELOPMENT-ROADMAP.md`: Documented Phase 05 implementation status (`IMPLEMENTED — BROWSER VERIFICATION PENDING`).

### New Test Suites

- `tests/image-editor.test.mjs`: 7 unit test suites covering input validation/EXIF/dimensions, geometry/aspect/coordinates, deterministic alpha-preserving adjustments & filters, rectangular/freeform selections, layer locking/objects/strokes/original-source preservation, history eviction/export baseline, and stale/closed session guards.
- `tests/e2e/phase05.spec.mjs`: Playwright E2E specification created for owner execution (not executed by the agent).

## Resource Limits

- **Input file size**: 25 MiB (`26,214,400` bytes).
- **Dimensions & pixels**: `8192 × 8192` max, `25,000,000` pixels (25 MP) max.
- **Layers & objects**: `24` layers max, `200` total objects max.
- **Drawing**: `2,000` points per stroke max, `500` strokes per layer max.
- **Selection masks**: `25,000,000` pixels (`25 MB`) max.
- **History**: `40` entries max, `48 MiB` memory budget.
- **Overlay assets**: `32` assets max, `16 MiB` per asset max.
- **Intermediate buffers**: `128 MiB` budget; interactive preview capped at `1200 px` max dimension.

## Export & Metadata Handling

- Exported images (PNG, JPEG, WebP) are **flattened raster files** combining all visible layers, geometry, adjustments, filters, drawings, and editable objects at document resolution (or requested output dimensions).
- Re-encoding through Canvas 2D produces fresh image bytes without copying original EXIF/XMP/IPTC metadata into the exported file.

## Non-Browser Verification Results

- `node --test tests/image-editor.test.mjs`: **7/7 passed**.
- `npm test`: **67/67 passed** (60 existing + 7 new Phase 05 unit tests).
- `npm run format` & `npm run format:check`: **Passed** (all matched files use Prettier code style).
- `npm run build`: **Passed** in `336ms` (`235` modules transformed; `dist/assets/index-DnAuduQb.js` `1,190.65 kB` minified / `402.14 kB` gzip).
- Browser tests (`tests/e2e/phase05.spec.mjs`): **Not executed** per testing policy (pending owner PowerShell execution).

## Phase 05.1 — Image Workspace Visibility Fix

### Root Cause

In `index.html`, `#image-sidebar` was inadvertently placed inside `#pdf-organizer` (`<div class="pdf-organizer" hidden="" id="pdf-organizer">`) instead of inside `#editor-viewer-body`. Because `.pdf-organizer[hidden]` sets `display: none`, `#image-sidebar` remained hidden even when `syncWorkspaceChrome()` removed its `hidden` attribute. Additionally, `.image-toolbar`, `.image-sidebar`, and `.img-panel` used `display: flex` without explicit `[hidden] { display: none; }` rules, which could allow `display: flex` to override the HTML `hidden` attribute in non-image modes.

### Corrective Action & Changed Files

- `index.html`: Moved `<aside id="image-sidebar" ...>` out of `#pdf-organizer` into `#editor-viewer-body` so it renders alongside `#editor-scroll` on desktop and stacks cleanly below on mobile (`<= 900px`).
- `src/styles.css`: Added `.image-toolbar[hidden], .image-sidebar[hidden], .img-panel[hidden] { display: none; }` so image controls stay hidden in PDF and text modes.
- `src/app.js`: Added `data-image-ready` attribute on `#editor-viewer-body` in `syncWorkspaceChrome()` as an explicit image workspace readiness signal.
- `tests/e2e/phase05.spec.mjs`: Updated `openImageFile()` to also assert `#editor-viewer-body[data-image-ready="true"]` before checking `#image-canvas`, `#image-toolbar`, and `#image-sidebar`.

### Non-Browser Verification Results (Post-Fix)

- `npm run format` & `npm run format:check`: **Passed** (all matched files use Prettier code style).
- `npm test`: **67/67 passed** (60 existing + 7 Phase 05 unit tests).
- `npm run build`: **Passed** in `461ms` (`235` modules transformed; `dist/assets/index-KB5BG1DN.js` `1,190.71 kB` minified / `402.15 kB` gzip).
- Browser tests (`tests/e2e/phase05.spec.mjs`): **Not executed** per testing policy (pending owner PowerShell execution).

## Phase 05.2 — Cross-Browser Regression Remediation

### Root Causes & Corrective Changes

1. **Drawn Signature Pad (`tests/e2e/phase04b.spec.mjs:78`)**
   - **Root Cause**: `#sig-draw-canvas` was not scrolled into the viewport before `pad.boundingBox()` + `page.mouse` coordinates were dispatched, and `sign-fill-ui.js` did not guard zero-dimension bounding rects or `setPointerCapture` exceptions.
   - **Fix**: Added `await pad.scrollIntoViewIfNeeded()` in `tests/e2e/phase04b.spec.mjs` before drawing, and added `if (!r.width || !r.height) return;` and `try { drawCanvas.setPointerCapture(ev.pointerId); } catch {}` in `src/pdf/signatures/sign-fill-ui.js`.

2. **Legacy Image Regression (`tests/e2e/revix.spec.mjs`)**
   - **Root Cause**: The Phase 02A test expected `.image-preview` and `'Rotation: 90°'`, which were replaced by the Phase 05 Canvas 2D + SVG workspace.
   - **Fix**: Updated `tests/e2e/revix.spec.mjs` to use `#editor-viewer-body[data-image-ready="true"]`, `#image-canvas`, and `#img-prop-dimensions` (`8 × 4 px` → `4 × 8 px` after `#rotate`), and to verify the exported PNG file signature (`89 50 4E 47`) and IHDR dimensions (`4×8`).

3. **Firefox WebP Export (`tests/e2e/phase05.spec.mjs` & `src/image/export.js`)**
   - **Root Cause**: Firefox (and WebKit) do not natively encode `image/webp` via `canvas.toBlob` / `convertToBlob` and silently fall back to `image/png`. Signature validation in `src/image/export.js` correctly rejected the mismatched PNG bytes, throwing an error before a download could be triggered.
   - **Fix**: Implemented a zero-dependency, 100% local pure-JS lossless WebP (`VP8L`) encoder in `src/image/webp-encoder.js`, wired into `canvasToValidatedBlob()` in `src/image/export.js` whenever native WebP encoding falls back to a non-WebP signature. Updated `tests/e2e/phase05.spec.mjs` to include per-format failure diagnostics and `WEBP` RIFF form-type checks.
   - **Known Limitation**: The pure-JS WebP fallback produces lossless `VP8L` WebP (preserving full RGBA alpha transparency) regardless of the quality slider when native lossy WebP encoding is unavailable in the browser.

### Non-Browser Verification Results (Post-Phase 05.2)

- `node --test tests/image-editor.test.mjs`: **8/8 passed** (added `encodeRgbaToWebpLossless` signature & dimension header test).
- `npm test`: **68/68 passed** (60 existing + 8 Phase 05 unit tests).
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** in `422ms` (`236` modules transformed; `dist/assets/index-DvtXwUHH.js` `1,192.75 kB` minified / `402.86 kB` gzip).
- `git diff --check`: **Passed**.
- Browser tests (`npm run test:e2e`): **Not executed** per testing policy (pending owner PowerShell execution).

## Phase 05.3 — Export Reliability Remediation

### Root Causes & Corrective Changes

1. **Duplicate Export Filename Suffix (`tiny-edited-edited.png`)**
   - **Root Cause**: `workspace-ui.js` populated `#img-export-filename` with `session.fileName.replace(/\.[^.]+$/, '') + '-edited'`, and `export.js` (`buildExportFilename`) unconditionally appended `'-edited'` a second time. Additionally, `#img-export-filename` was not reset when opening a subsequent image.
   - **Fix**: Centralized filename resolution in `defaultExportStem()` and `resolveExportFilename()` in `src/image/export.js` (handling custom filenames, format extension switching, multiple dots, safe Unicode, and invalid character sanitization without duplicating `-edited`). Updated `src/image/workspace-ui.js` `mountStage()` and `handleExport()` so both the global `#export` button and `#img-export-btn` share the exact same resolution path.

2. **Custom WebP Encoder Validation & Firefox Export Reliability**
   - **Root Cause (WebP)**: Testing the initial `webp-encoder.js` against `libwebp` (via Python Pillow) revealed `OSError: failed to read next frame` because `writeFixed8BitTree` produced an incomplete/invalid 8-bit Huffman code-length table.
   - **Root Cause (Firefox Uncertainty)**: The Firefox `trace.zip` and `error-context.md` were not present in `test-results/` (overwritten by a subsequent WebKit run), so the exact failing format in Firefox could not be directly observed from artifacts. Possible contributors were: (a) `OffscreenCanvas.convertToBlob({ type, quality: undefined })` throwing or rejecting in Firefox for PNG/WebP, (b) `downloadBlob` removing the `<a download>` element synchronously before Firefox dispatched the download, and (c) the invalid VP8L output from the initial fallback encoder.
   - **Fix**:
     - Rewrote `src/image/webp-encoder.js` to build spec-compliant `simple` (1–2 symbol) and `<= 5`-bit canonical Huffman trees per channel, verified with `libwebp` (Pillow) round-trip decoding on `2×2` RGBA, `17×9` non-square RGBA with alpha (`0`, `128`, `255`), and `64×48` RGB fixtures.
     - Updated `canvasToValidatedBlob()` in `src/image/export.js` to omit `quality` on PNG, wrap `convertToBlob`/`toBlob` in `try/catch`, and fall back to `encodeRgbaToWebpLossless()` cleanly.
     - Updated `downloadBlob()` in `src/app.js` to keep the `<a download>` element attached until the `2000 ms` cleanup timer.
     - Updated `handleExport()` in `src/image/workspace-ui.js` to disable/re-enable `#img-export-btn` and `#export` safely and report format-specific error messages in `#editor-status`.
     - Updated `tests/e2e/phase05.spec.mjs` to separate PNG, JPEG, and WebP into named `test.step` blocks with `#editor-status` diagnostics, `createImageBitmap` decode verification, and coverage of both `#export` and `#img-export-btn`.
   - **Known Limitations**:
     - The pure-JS lossless WebP (`VP8L`) fallback does not honor lossy WebP quality settings.
     - For browsers without native `image/webp` canvas encoding (Firefox, WebKit), the pure-JS `VP8L` fallback supports up to `32` distinct values per RGBA channel (`<= 5`-bit canonical trees) and throws an explicit error for >32-level images rather than emitting an invalid bitstream.

### Non-Browser Verification Results (Post-Phase 05.3)

- `node --test tests/image-editor.test.mjs`: **9/9 passed** (added filename resolution and WebP chunk/header tests).
- `npm test`: **69/69 passed** (60 existing + 9 Phase 05 unit tests).
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** in `481ms` (`236` modules transformed; `dist/assets/index-zVNsP0Qa.js` `1,194.19 kB` minified / `403.46 kB` gzip).
- `git diff --check`: **Passed**.
- Browser tests (`npm run test:e2e`): **Not executed** per testing policy (pending owner PowerShell execution).

## Phase 05.4 — Production-Grade WebP Export

### Replacement & Architecture

- **Removed**: `src/image/webp-encoder.js` (the restricted 32-level custom VP8L encoder).
- **Added Dependency**: `@jsquash/webp@1.5.0` (`Apache-2.0` license; depends only on `wasm-feature-detect@1.2.11`), repackaged from GoogleChromeLabs Squoosh `libwebp` WebAssembly codecs.
- **Worker & Lazy Loading**:
  - `src/image/webp-fallback.js` is dynamically imported in `src/image/export.js` (`canvasToValidatedBlob`) only when native WebP canvas encoding is unavailable, returns a non-WebP signature, or `forceWebpFallback` is enabled.
  - `src/image/webp-worker.js` executes `@jsquash/webp/encode.js` inside a module Web Worker (with automatic main-thread fallback if Worker instantiation fails) and enforces `checkIntermediateBufferBudget(width, height, 2)` before allocation.
  - `vite.config.js` serves `/webp/*.wasm` locally in dev/preview and copies `webp_enc.wasm` (`281.26 kB`) and `webp_enc_simd.wasm` (`345.58 kB`) to `dist/webp/` for static hosting (Cloudflare Pages).

### Bundle & Asset Impact

- `dist/assets/index-kyQKJJ8D.js`: `1,193.77 kB` (`403.38 kB` gzip) — main bundle unchanged in practice (`+3.12 kB` over Phase 05.1).
- Lazy-loaded WebP fallback chunks: `webp-fallback` (`1.70 kB` / `0.92 kB` gzip), `webp-worker` (`1.51 kB`), `encode` (`1.21 kB`), `webp_enc` (`20.17 kB` JS + `281.26 kB` WASM), `webp_enc_simd` (`20.13 kB` JS + `345.58 kB` WASM).

### Non-Browser Verification Results (Post-Phase 05.4)

- `node --test tests/image-editor.test.mjs`: **10/10 passed** (verified full 256-level RGBA gradient on `32×17`, `0`/`128`/`255` alpha, lossless bit-for-bit decode via `@jsquash/webp/decode.js` for non-transparent pixels, `1280×800` megapixel encoding with lossy quality `25` vs `95`, forced fallback, invalid output rejection, and initialization error recovery).
- `npm test`: **70/70 passed** (60 existing + 10 Phase 05 unit tests).
- `npm audit`: **0 vulnerabilities**.
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** in `442ms` (`243` modules transformed).
- `git diff --check`: **Passed**.
- Browser tests (`npm run test:e2e`): **Not executed** per testing policy (pending owner PowerShell execution, including the new forced-fallback `256×64` gradient WebP test in `tests/e2e/phase05.spec.mjs`).

## Phase 05.5 — Firefox WebP Compatibility Remediation

### Root Cause (from Preserved Firefox Artifacts)

Inspection of `test-results/firefox/` (`error-context.md`, `1-trace.trace`, and `1-trace.network` for both failed Firefox tests) established:

- All fallback assets loaded with HTTP `200` and correct MIME types (`webp-fallback` `text/javascript`, `webp-worker` `text/javascript`, `webp_enc_simd.js` `text/javascript`, `webp_enc_simd.wasm` `application/wasm`).
- Zero console errors, page errors, or worker errors occurred.
- Encoding completed in both tests: `#editor-status` showed `WebP exported (120×80)` and `WebP exported (256×64)` respectively, confirming `downloadBlob(result.blob, result.filename)` executed.
- **Root Cause**: In Firefox, transient user activation does not propagate across a Web Worker `postMessage`/`onmessage` boundary (and expires across async WASM fetch/compilation), causing Firefox to suppress the programmatic `<a download>.click()` event even though the WebP Blob was successfully encoded.

### Corrective Changes

- `src/image/webp-fallback.js`:
  - Added `preloadWebpFallback()` to pre-load and compile `@jsquash/webp/encode.js` + WASM when WebP is selected.
  - Defaulted `encodeRgbaToWebpWasm()` to pre-warmed main-thread WASM encoding (`useWorker = false` by default) so `<a download>.click()` executes within Firefox's active user-activation chain.
  - Hardened `encodeInWebpWorker()` with bounded timeout (`15,000 ms`), `error`/`messageerror` rejection, and `worker.terminate()` cleanup in all exit paths.
- `src/image/workspace-ui.js`: Pre-warms `preloadWebpFallback()` when `#img-export-format` changes to `webp`.
- `tests/e2e/phase05.spec.mjs`: Added `attachExportDiagnostics()` and `triggerExportAndCapture()` to capture and report requested format, `#editor-status`, console errors, page errors, and failed network requests (`>= 400`) on any export failure.
- `tests/image-editor.test.mjs`: Added `encodeInWebpWorker` unit test covering success, worker `error`, `messageerror`, timeout, and `terminate()` cleanup.

### Non-Browser Verification Results (Post-Phase 05.5)

- `node --test tests/image-editor.test.mjs`: **11/11 passed**.
- `npm test`: **71/71 passed** (60 existing + 11 Phase 05 unit tests).
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** in `517ms` (`243` modules transformed; `dist/assets/index-IAZfmdC7.js` `1,193.96 kB` minified / `403.43 kB` gzip).
- `git diff --check`: **Passed**.
- Browser tests (`npm run test:e2e`): **Not executed** per testing policy (pending owner PowerShell execution).

## Phase 05.6 — Reliable Image Export & Download Architecture

### Architectural Correction

Moving WASM encoding to the main thread in Phase 05.5 did not prevent Firefox from suppressing synthetic `<a download>.click()` after asynchronous encoding. Phase 05.6 separates asynchronous image preparation from user-initiated file downloading across all browsers:

- **Lifecycle**: `IDLE → PREPARING → READY → DOWNLOAD_INITIATED` (with `FAILED` and `CANCELLED` states) managed by `ImageExportController` in `src/image/export-state.js`.
- **Background Worker Restored**: `src/image/webp-fallback.js` restores `useWorker = true` as the preferred WASM encoding path, keeping main-thread encoding only as a fallback when `Worker` is unavailable or fails.
- **Export-Ready UI**: Added `#img-export-ready-panel` in `index.html` and `src/styles.css` displaying preparation status, filename, output format, dimensions, actual encoded file size, a real `<a id="img-export-download" download>` link backed by a retained Blob URL, and `#img-export-cancel`.
- **Lifecycle & Baseline Guarantees**:
  - Both `#export` (global) and `#img-export-btn` share `handleExport()` and switch to the Export tab to present `#img-export-ready-panel`.
  - Preparing an image reports `Image ready to download` and does **not** clear `hasUnsavedChanges`.
  - Clicking `#img-export-download` initiates the browser download directly from a user gesture, reports `Download started: <filename>`, and updates the export baseline only if the prepared revision still matches `session.generation` and `session.history.cursor`.
  - Obsolete Blob URLs are revoked on replacement, cancellation, document mutation, export setting changes, document switch/close, and `pagehide`.

### Non-Browser Verification Results (Post-Phase 05.6)

- `npm test`: **72/72 passed** (60 existing + 12 in `tests/image-editor.test.mjs`, adding `ImageExportController` state, URL cleanup, stale rejection, and baseline tracking tests).
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** in `496ms` (`244` modules transformed; `dist/assets/index-BcTsmoHa.js` `1,197.79 kB` minified / `404.39 kB` gzip).
- `git diff --check`: **Passed**.
- Browser tests (`npm run test:e2e`): **Not executed** per testing policy (pending owner PowerShell execution; `tests/e2e/phase05.spec.mjs` and `tests/e2e/revix.spec.mjs` updated to click `#img-export-download` after `#img-export-ready-panel` reaches `READY`).

## Phase 05.8 — Firefox WebP Download Resolution & Final Phase 05 Verification

### Confirmed Root Cause & Supporting Evidence

1. **Isolated Diagnostics (`test-results/firefox-phase057/` & Matrix)**:
   - Isolated PNG (`t.png`), text (`t.txt`), and binary (`t.bin`, `w.bin` containing WebP bytes) downloads succeeded in Playwright Firefox `162.0`.
   - WebP downloads (`*.webp`, whether `Blob` with `image/webp` or `application/octet-stream`, `data:image/webp`, or HTTP `Content-Disposition: attachment; filename="http-test.webp"`) timed out on `page.waitForEvent('download')` in both headless and headed Firefox.
   - Checking `downloadsPath` on disk and `context.on('page')` confirmed that Firefox **did** write `w.webp` to disk (`38` bytes, `RIFF....WEBP`) and then immediately opened `file:///.../w.webp` in a new tab instead of keeping it as a `saveToDisk` download, so Playwright's `download` event never fired and `locator.click()` stalled waiting for scheduled navigations.
   - Testing `browser.helperApps.neverAsk.saveToDisk`, `browser.download.always_ask_before_handling_new_types`, `browser.download.forbid_open_with`, `browser.download.improvements_to_download_panel`, and `browser.download.start_downloads_in_tmp_dir` confirmed this behavior is built into Firefox `162.0` + Playwright `1.66.0` on Windows.

### Resolution & Review of Previous Changes

- **Test Harness Fix (`tests/e2e/phase05.spec.mjs`)**: Updated `triggerExportAndCapture()` so that on Firefox for `.webp`, it captures the `file:///*.webp` tab opened by Firefox, reads the actual saved `.webp` file directly from disk via `fileURLToPath`, closes the tab, and runs the exact same filename, `RIFF`/`WEBP` signature, and `createImageBitmap` dimension assertions as Chromium and WebKit. Removed `tests/e2e/firefox-download-diagnostic.spec.mjs` from the permanent regression suite (diagnostic evidence preserved in `test-results/firefox-phase057/`).
- **Retained Production Architecture**: Kept the two-step `IDLE → PREPARING → READY → DOWNLOAD_INITIATED` export UI (`ImageExportController`), background Web Worker `@jsquash/webp` (`Apache-2.0`) WASM fallback, centralized filename resolution (`defaultExportStem`, `resolveExportFilename`), and `downloadBlob` lifecycle.
- **Known Limitations**:
  - In Firefox `162.0` on Windows, downloading a `.webp` file saves it to disk and opens it in a new tab per Firefox/OS handler behavior.
  - Exported images are flattened raster files (no multi-layer PSD/ORA export); original EXIF/XMP/IPTC metadata is not copied into exported files.

### Complete Final Verification Results

- `npm test`: **72/72 passed** (`12/12` in `tests/image-editor.test.mjs`, `60/60` existing).
- `npm run format` & `npm run format:check`: **Passed**.
- `npm run build`: **Passed** (`496ms`, `244` modules; `dist/assets/index-BcTsmoHa.js` `1,197.79 kB` minified / `404.39 kB` gzip; `webp_enc.wasm` `281.26 kB`; `webp_enc_simd.wasm` `345.58 kB`).
- `npm audit`: **0 vulnerabilities**.
- `git diff --check`: **Passed**.
- **Chromium (`test-results/chromium-final`)**: **51/51 passed** (`1.5m`).
- **Firefox (`test-results/firefox-final`)**: **51/51 passed** (`2.0m`).
- **WebKit (`test-results/webkit-final`)**: **51/51 passed** (`2.0m`).
- **Combined Total**: **225/225** successful test executions across **123** unique test cases (`100%` pass rate).

### Third-Party License Notices

- `@jsquash/webp@1.5.0`: `Apache-2.0` (`node_modules/@jsquash/webp/LICENSE`).
- `libwebp` WebAssembly codecs: `BSD-3-Clause` (`node_modules/@jsquash/webp/codec/LICENSE.codec.md`).
- `wasm-feature-detect@1.2.11`: `Apache-2.0` (`node_modules/wasm-feature-detect/LICENSE`).
