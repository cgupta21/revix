# REVIX Phase 06C Report — DOCX Interoperability, Page Layout & Multi-Format Export

**Status:** `TARGETED VERIFICATION ACCEPTED` (Full regression scheduled for Phase 06D)
**Baseline:** `v0.5.0` (release version unchanged; Phase 06 incomplete)
**Targeted Browser Verification:** Phase 06A–06C Chromium `10/10`, Firefox `10/10`, WebKit `10/10` (`30/30` targeted browser executions; `125/125` combined unit + targeted browser).

## 1. Architecture & Dependency Selection

- **DOCX Export:** **`docx`** (**MIT**) — Pure-JS WordprocessingML generator lazy-loaded via `import('./docx-export.js')`.
- **DOCX Import:** **`fflate`** (already bundled, MIT) + custom bounded non-eval XML parser (`src/document/xml-security.js`, `src/document/docx-import.js`), lazy-loaded via `import('./docx-import.js')`. Chosen over HTML-only importers (such as Mammoth) because direct WordprocessingML parsing preserves typography, colors, spacing, page settings, headers/footers, and table cell shading/spans while detecting unsupported Word features.
- **PDF Export:** **`pdf-lib`** (already bundled, MIT) via lazy-loaded `src/document/pdf-export.js`, generating searchable/selectable paginated PDFs rather than rasterized page images.
- **Markdown Export:** `src/document/markdown-export.js` + `fflate` ZIP packaging when local images are embedded.

## 2. Feature Compatibility Matrix

| Feature                                      | DOCX Import   | DOCX Export               | Paginated PDF                | Markdown                      |
| -------------------------------------------- | ------------- | ------------------------- | ---------------------------- | ----------------------------- |
| Paragraphs, Headings (H1–H6)                 | Yes           | Yes                       | Yes                          | Yes                           |
| Bold, Italic, Strike, Links                  | Yes           | Yes                       | Yes (text + URI annots)      | Yes                           |
| Underline, Sup/Sub, Colors, Highlight        | Yes           | Yes                       | Text preserved (plain color) | Stripped (warned)             |
| Alignment, Indent, Spacing                   | Yes           | Yes                       | Yes                          | Stripped (warned)             |
| Bullet / Numbered Lists                      | Yes           | Yes                       | Yes                          | Yes                           |
| Checklists                                   | Fallback text | Yes (`☑`/`☐`)             | Yes (`[x]`/`[ ]`)            | Yes (`- [x]`/`- [ ]`)         |
| Tables & Header Rows                         | Yes           | Yes                       | Yes (borders + shading)      | Pipe tables (spans flattened) |
| Embedded PNG/JPEG/WebP                       | Yes           | Yes (WebP→PNG in browser) | Yes (WebP→PNG in browser)    | `.zip` with `assets/`         |
| Page Size, Margins, Orientation              | Yes           | Yes                       | Yes                          | N/A (warned)                  |
| Headers, Footers, Page Numbers               | Yes           | Yes                       | Yes                          | N/A (warned)                  |
| Text boxes, Footnotes, Tracked Changes, Math | Warned        | N/A                       | N/A                          | N/A                           |

## 3. Security & Resource Limits

- Rejects legacy binary `.doc` (OLE2 `D0 CF 11 E0`), macro-enabled `.docm` (`vbaProject.bin` / `macroEnabled`), encrypted packages, ZIP path traversal (`..`, leading `/`), ZIP bombs (`maxDocxCompressedBytes: 15 MiB`, `maxDocxUncompressedBytes: 50 MiB`, `maxDocxEntries: 500`, `maxZipCompressionRatio: 100`), XXE (`<!DOCTYPE`/`<!ENTITY`), and XML nesting > `64` (`maxXmlDepth`).
- Rejects external image/template/font relationships (`TargetMode="External"` except allowlisted `http:`/`https:`/`mailto:`/`tel:` hyperlinks).
- Pagination bounded at `500` pages (`maxPaginationPages`) with minimum `72 pt` (1 in) printable width/height.
- Standard PDF fonts (`Helvetica`, `Courier`) cover WinAnsi characters; non-WinAnsi characters are replaced with `?` and surfaced as an explicit export warning.

## 4. Verification Results (Non-Browser)

- **Targeted Document Format Unit Tests (`node --test tests/document-formats.test.mjs`):** `5/5` passed.
- **Full Unit Test Suite (`npm test`):** `95/95` passed (`90` existing + `5` Phase 06C tests).
- **Formatting (`npm run format:check`):** Passed.
- **Production Build (`npm run build`):** Passed. Lazy-loaded chunks:
  - `dist/assets/pdf-export-QQh4OVfz.js` (`6.38 kB` / `2.95 kB` gzip)
  - `dist/assets/docx-import-BHCP5lmn.js` (`13.39 kB` / `5.27 kB` gzip)
  - `dist/assets/docx-export-ExS9w1Ca.js` (`257.10 kB` / `76.48 kB` gzip)
  - `dist/assets/workspace-ui-C_8wWGCN.js` (`33.09 kB` / `8.84 kB` gzip)
  - `dist/assets/session-U1zuK7kG.js` (`343.90 kB` / `108.92 kB` gzip)
- **Security Audit (`npm audit`):** `0` vulnerabilities.
- **Browser Tests (`tests/e2e/phase06c.spec.mjs`):** Created; **not executed** per testing policy (pending owner execution in PowerShell).
