# REVIX Phase 07A Report — Core OCR Engine and Image Recognition

**Status:** `COMPLETE — OWNER-VERIFIED ACCEPTANCE` (`v0.7.0`)
**Release:** `v0.7.0` (Full Phase 07 release baseline: `332/332` executions across `192` unique tests; `0` vulnerabilities)

## 1. Architecture & Dependency Decisions

- **Selected Engine:** **`tesseract.js@7.0.0`** (**Apache-2.0**) + **`tesseract.js-core`** (**Apache-2.0**) + **`@tesseract.js-data/eng`** (**Apache-2.0**).
- **Local Assets:** `worker.min.js` (`111.3 kB`), `tesseract-core*.wasm*` (SIMD & non-SIMD LSTM/standard cores), and `eng.traineddata.gz` (`2.95 MB` / `~2.82 MiB`) are served locally under `/ocr/` via `vite.config.js` and copied into `dist/ocr/` on production build.
- **Lazy Loading:** `src/ocr/session.js` and `src/ocr/workspace-ui.js` are dynamically imported only when opening the OCR workspace (`#ocr-open-tool` or `#img-ocr-btn`).

### Modules Created

- `src/ocr/limits.js` — `OCR_LIMITS`, PNG/JPEG/WebP binary signature & dimension validation (`validateOcrImageInput`).
- `src/ocr/languages.js` — 21-language catalogue (`eng`, `hin`, `kan`, `tam`, `tel`, `mal`, `ben`, `mar`, `guj`, `pan`, `urd`, `ara`, `fra`, `deu`, `spa`, `por`, `rus`, `chi_sim`, `chi_tra`, `jpn`, `kor`), search, and approved model URL validation (`isApprovedModelUrl`).
- `src/ocr/model-cache.js` — `OcrModelCache` using versioned IndexedDB (`revix-ocr-models` v1) with in-memory fallback, gzip magic validation (`1F 8B`), `AbortController` download cancellation, quota tracking (`250 MiB` max), and corrupted entry recovery.
- `src/ocr/preprocessing.js` — Non-destructive `cropRgbaRegion` and `preprocessRgbaImage` (grayscale, brightness, contrast, global/adaptive threshold, 3×3 denoise, invert, 1×–3× bilinear upscale, 90°/180°/270° rotation).
- `src/ocr/worker-manager.js` — `OcrWorkerManager` managing lazy worker creation, reuse, `PSM` modes (`3`, `6`, `7`, `8`, `11`), cancellation, timeouts (`90s`), and clean termination.
- `src/ocr/recognition.js`, `src/ocr/results.js`, `src/ocr/session.js`, `src/ocr/export.js`, `src/ocr/workspace-ui.js`, `src/ocr/engine.js`.

## 2. Resource Limits & Privacy

| Limit                        | Value                                                    |
| ---------------------------- | -------------------------------------------------------- |
| Max image file size          | `15 MiB`                                                 |
| Max dimensions / pixels      | `8192 px` / `24,000,000` pixels                          |
| Max upscale factor           | `3×` (bounded by `24M` pixels)                           |
| Max batch queue size         | `20` items (sequential execution, `1` concurrent worker) |
| Max model download / cache   | `60 MiB` per model / `250 MiB` total cache               |
| Max recognized text / export | `1,000,000` chars / `32 MiB`                             |
| Recognition timeout          | `90,000 ms`                                              |

- **Privacy:** English OCR runs 100% locally with zero network requests. Additional language models download on demand from `https://cdn.jsdelivr.net/npm/@tesseract.js-data/<lang>@1.0.0/4.0.0_best_int/<lang>.traineddata.gz`; user images, filenames, and recognized text are never transmitted.

## 3. Verification Results (Non-Browser)

- **Targeted OCR Unit Tests (`node --test tests/ocr-engine.test.mjs`):** `8/8` passed.
- **Full Unit Test Suite (`npm test`):** `107/107` passed (`106` prior + `1` Phase 07A.1 filename regression test).
- **Production Build (`npm run build`):** Passed.
- **Security Audit (`npm audit`):** `0` vulnerabilities.
- **Browser Tests (`tests/e2e/phase07a.spec.mjs`):**
  - **Chromium:** `2/2` passed.
  - **Firefox:** `2/2` passed.
  - **WebKit:** `2/2` passed.
  - **Targeted browser executions:** `6/6` passed.

### Phase 07A.1 — OCR Export Filename Remediation

- **Root Cause:** `OcrWorkspaceUI.syncExportFilename()` populated `#ocr-export-filename` with `ocr-sample-ocr.txt` via `resolveOcrExportFilename()`, and `prepareExport()` passed that input value back into `exportOcrTxt()` / `exportOcrJson()` / `exportOcrHtml()` / `exportOcrDocx()`, which called `resolveOcrExportFilename()` a second time without stripping an existing `-ocr` suffix—producing `ocr-sample-ocr-ocr.txt`.
- **Correction:** Made `resolveOcrExportFilename(rawName, targetExt, { addSuffix = true })` in `src/ocr/export.js` idempotent (stripping trailing `-ocr` before appending `-ocr.<ext>`, and respecting `addSuffix: false` for custom filenames). Updated `OcrWorkspaceUI` in `src/ocr/workspace-ui.js` to track `_lastAutoFilename` so default exports remain idempotent (`ocr-sample-ocr.txt` -> `ocr-sample-ocr.json`) while explicit user-edited custom filenames are preserved across formats. Added focused unit tests in `tests/ocr-engine.test.mjs`.

## 4. Known Limitations

- Searchable PDF generation and PDF page OCR belong to Phase 07B.
- Preprocessing transformations do not guarantee higher recognition accuracy on all inputs.
- Non-English models require initial on-demand download unless previously cached in IndexedDB.
