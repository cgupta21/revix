# REVIX Phase 07B Report — PDF OCR, Native Text Extraction and Searchable PDF Generation

**Status:** `COMPLETE — OWNER-VERIFIED ACCEPTANCE` (`v0.7.0`)
**Release:** `v0.7.0` (Full Phase 07 release baseline: `332/332` executions across `192` unique tests; `0` vulnerabilities)

## 1. Architecture & Modules

Phase 07B extends the lazy-loaded `src/ocr/` engine without adding new npm dependencies, reusing `pdfjs-dist`, `tesseract.js@7.0.0`, `pdf-lib`, `@pdf-lib/fontkit`, `fflate`, and local `LiberationSans-Regular.ttf` fonts.

### Modules Added / Extended

- `src/ocr/limits.js` — Added PDF OCR limits (`maxPdfFileBytes`, `maxPdfPagesPerJob`, `maxPdfRenderPixels`, `maxPdfTotalProcessingMemoryBytes`, `pdfPageTimeoutMs`, `defaultPdfDpi`, `nativeTextMinMeaningfulChars`).
- `src/ocr/pdf-source.js` — `loadPdfDocumentForOcr`, `resolvePdfPageSelection`, and `resolveWorkspacePdfBytes` (explicit source choice between original and edited PDF state, encrypted PDF rejection, header/size validation).
- `src/ocr/pdf-coordinates.js` — `computeViewportMatrix`, `invertAffineMatrix`, `applyAffineMatrix`, `mapImageBoxToPdfSpace`, `mapPdfBoxToImageSpace` supporting arbitrary DPI scaling, non-zero `CropBox`/`MediaBox` origins, and `0°`/`90°`/`180°`/`270°` rotations.
- `src/ocr/pdf-text-extraction.js` — `classifyPageTextLayer` and `extractNativePageText` via PDF.js `getTextContent()` (preserves Unicode text and positions; detects empty and page-number-only layers; does not fabricate OCR confidence).
- `src/ocr/pdf-recognition.js` — `computePdfRenderConfig`, `renderPdfPageToRgba` (composited over white, canvas immediately released), and `recognizePdfPage` (`auto`, `native`, `ocr` strategies).
- `src/ocr/pdf-queue.js` — `PdfOcrQueue` managing sequential per-page progress, generation guards, current-page skip, full-job cancellation with partial-result retention, retry failed/cancelled pages, and per-page text undo/redo/reset.
- `src/ocr/searchable-pdf.js` — `generateSearchablePdf` and `resolveSearchablePdfFilename` (`report-searchable.pdf`), embedding invisible PDF text (`TextRenderingMode.Invisible` / `3 Tr`) strictly on OCR-recognized pages using original word geometry (`word.pdfBox`).
- `src/ocr/export.js`, `src/ocr/session.js`, `src/ocr/workspace-ui.js`, `src/ocr/engine.js`, `src/pdf/workspace-session.js`, `src/app.js`, `index.html`.

## 2. Resource Limits & Privacy

| Limit                        | Value                                           |
| ---------------------------- | ----------------------------------------------- |
| Max PDF source size          | `50 MiB`                                        |
| Max OCR pages per job        | `50` pages (larger docs processable via ranges) |
| Max rendered pixels per page | `24,000,000` pixels (auto-clamped across DPI)   |
| Cumulative processing memory | `128 MiB`                                       |
| Recognition DPI presets      | `150`, `200` (default), `300` DPI               |
| Per-page recognition timeout | `90,000 ms`                                     |
| Max concurrent OCR workers   | `1` (sequential queue)                          |
| Max export size              | `32 MiB`                                        |

- **Privacy:** All PDF parsing, rendering, native text extraction, OCR, and searchable PDF generation execute locally in the browser with `disableAutoFetch: true` and `useSystemFonts: false`.

## 3. Script Support & Limitations

- **Searchable PDF Font & Script Policy:** Reuses `LiberationSans-Regular.ttf` (`@pdf-lib/fontkit`) and `detectUnsupportedPdfScripts()` from `src/document/pdf-export.js`. Extended Latin and basic Cyrillic/Greek glyphs embed cleanly; Devanagari, Kannada, CJK, Arabic/RTL, and supplementary emoji are blocked by default with an actionable error recommending UTF-8 TXT, JSON, HTML, or DOCX export (with an optional supported-subset toggle).
- **PDF Preservation & Signatures:** Preserves original vector graphics, page dimensions, rotations, annotations, forms, and existing native text without rasterizing the document. Exporting a modified PDF warns explicitly that existing cryptographic digital signatures may be invalidated.
- **Layout & Geometry:** Native reading-order reconstruction is heuristic (line/Y-proximity grouping) and may not preserve complex multi-column layouts. Searchable PDF placement uses original OCR word bounding boxes rather than arbitrary manual paragraph edits.

## 4. Verification Results (Non-Browser)

- **Targeted PDF OCR Unit Tests (`node --test tests/ocr-pdf.test.mjs`):** `6/6` passed.
- **Full Unit Test Suite (`npm test`):** `113/113` passed (`107` prior + `6` Phase 07B tests).
- **Production Build (`npm run build`):** Passed (`316 modules transformed`; lazy-loaded chunks `pdf-source` `4.40 kB`, `pdf-recognition` `16.66 kB`, `workspace-ui` `38.56 kB`, `LiberationSans-Regular.ttf` `139.51 kB`, main bundle `1,212.32 kB` / `409.49 kB` gzip).
- **Formatting (`npm run format:check`):** Passed.
- **Diff Check (`git diff --check`):** Passed.
- **Browser Tests (`tests/e2e/phase07b.spec.mjs`):**
  - **Chromium:** `2/2` passed.
  - **Firefox:** `2/2` passed.
  - **WebKit:** `2/2` passed.
  - **Targeted browser executions:** `6/6` passed (`12/12` combined Phase 07A + 07B targeted browser executions).

### Phase 07B.1 — PDF OCR Browser Regression Remediation (Test-Harness-Only)

- **Confirmed Root Causes (from `test-results/*-phase07b/`):**
  1. **`tests/e2e/phase07b.spec.mjs:107` (`toContainText` on `<textarea>`):** Production code in `src/ocr/workspace-ui.js` correctly extracted native text and assigned `#ocr-text-editor.value` (confirmed in Playwright's `error-context.md` snapshot: `"REVIX Native PDF Page One This native text layer must be extracted without OCR duplication."`). However, the test used `toContainText()` (which inspects `textContent`, empty for `.value`-assigned textareas) instead of `toHaveValue()`.
  2. **`tests/e2e/phase07b.spec.mjs:189` (obsolete `#new-text-tool` selector):** `#new-text-tool` does not exist in `index.html`; the valid workspace navigation button to leave OCR mode and open a blank rich document is `#doc-new`. The Chromium trace `ENOENT` error was a secondary artifact caused by Playwright aborting at the 120-second timeout while waiting for `#new-text-tool`.
- **Corrections Applied (`tests/e2e/phase07b.spec.mjs` only; zero production code changes):**
  - Replaced `toContainText('REVIX Native PDF Page One')` with `toHaveValue(/REVIX Native PDF Page One/)`.
  - Added an explicit non-duplication assertion for reopened Page 1 native text (`match(/REVIX Native PDF Page One/g)?.length === 1`).
  - Replaced `#new-text-tool` with `#doc-new` and added full cleanup assertions verifying `#ocr-workspace` is hidden, `data-document-ready="true"`, `data-ocr-ready` is cleared, `#document-canvas-wrap` is visible, `#ocr-export-ready-panel` is hidden, and `#ocr-preview-canvas` dimensions are reset to `0×0`.
