# REVIX Phase 06B Report — Advanced Document Elements

**Status:** `TARGETED VERIFICATION ACCEPTED` (Full regression scheduled for Phase 06D)
**Baseline:** `v0.5.0` (release version unchanged; Phase 06 incomplete)
**Targeted Browser Verification:** Phase 06A + 06B Chromium `7/7`, Firefox `7/7`, WebKit `7/7` (`21/21` passed); Unit tests `90/90` passed.

## 1. Architecture & Dependencies

Phase 06B extends the lazy-loaded ProseMirror document engine under `src/document/`:

- **`prosemirror-tables`** (MIT): Schema nodes (`table`, `table_row`, `table_cell`, `table_header`), `columnResizing()`, `tableEditing()`, `CellSelection`, `goToNextCell`, row/column add & delete, cell merge/split, header row/column toggles, and cell background/alignment/border styling.
- **`dompurify`** (Apache-2.0 / MPL-2.0): Allowlist-based HTML sanitization (`sanitizeHtmlAllowlist`) in `src/document/security.js` (with an allowlist tag/attribute fallback in Node.js) for clipboard paste and HTML import.
- **Modules Added/Updated:**
  - `src/document/assets.js` (`DocumentAssetStore`): Local PNG/JPEG/WebP signature & dimension validation, stable `assetId` references (never duplicated in history transactions), cumulative memory accounting, object URL lifecycle, and self-contained base64 data URI generation for HTML export.
  - `src/document/security.js`: Explicit URL protocol allowlist (`http:`, `https:`, `mailto:`, `tel:`, relative `#`/`/`), HTML-entity & control-char obfuscation rejection, CSS style allowlist filtering, and `DOMPurify` hooks blocking external image fetches.
  - `src/document/schema.js`, `src/document/commands.js`, `src/document/session.js`, `src/document/serialize.js`, `src/document/workspace-ui.js`, `index.html`, `src/styles.css`.

## 2. Resource Limits

| Limit                           | Value        | Rationale                              |
| ------------------------------- | ------------ | -------------------------------------- |
| `maxTablesPerDoc`               | `50`         | Bounds DOM & table-map layout overhead |
| `maxTableRows`                  | `200`        | Prevents runaway row rendering         |
| `maxTableCols`                  | `20`         | Preserves readable column widths       |
| `maxTableCells`                 | `2,000`      | Caps total cell nodes per document     |
| `maxCellSpan`                   | `20`         | Rejects malformed `colspan`/`rowspan`  |
| `maxImagesPerDoc`               | `50`         | Bounds embedded image nodes            |
| `maxImageFileBytes`             | `10 MiB`     | Prevents oversized encoded payloads    |
| `maxImageDimension`             | `8192 px`    | Bounds decoded raster dimensions       |
| `maxImagePixels`                | `24,000,000` | Prevents decompression memory spikes   |
| `maxCumulativeImageMemoryBytes` | `64 MiB`     | Bounds total retained asset memory     |
| `maxClipboardBytes`             | `8 MiB`      | Bounds HTML sanitizer input size       |
| `maxExportBytes`                | `64 MiB`     | Bounds standalone HTML/TXT export size |

## 3. Verification Results (Non-Browser)

- **Targeted Document Elements Unit Tests (`node --test tests/document-elements.test.mjs`):** `8/8` passed.
- **Targeted Document Editor Unit Tests (`node --test tests/document-editor.test.mjs`):** `10/10` passed.
- **Full Unit Test Suite (`npm test`):** `90/90` passed (`82` existing + `8` Phase 06B tests).
- **Formatting (`npm run format:check`):** Passed.
- **Production Build (`npm run build`):** Passed (`dist/assets/workspace-ui-cdWCEKAW.js`: `26.77 kB` / `7.30 kB` gzip; `dist/assets/session-yFpWH5ZM.js`: `328.93 kB` / `104.62 kB` gzip).
- **Security Audit (`npm audit`):** `0` vulnerabilities.
- **Browser Tests (`tests/e2e/phase06b.spec.mjs`):** Created; **not executed** per testing policy (pending owner execution in PowerShell).

### Phase 06B.1 — HTML Import, Document Lifecycle and Sanitization Remediation

- **Root Cause:** In `tests/e2e/phase06b.spec.mjs:125–137`, the preceding checklist and hyperlink edits left `docSession.hasUnsavedChanges === true`. Uploading `malicious.html` triggered `confirmDiscardUnsaved(...)` (`#dialog-confirm`), which paused `runOpenFile` awaiting user confirmation. Because the previous `EditorView` remained mounted while the confirmation modal was open, `#editor-viewer-body[data-document-ready="true"]` passed immediately, and the assertion on `Clean` timed out against the unreplaced previous document (`Check itemREVIX Home`).
- **Correction:**
  - Updated `runOpenFile` in `src/app.js` to reset `data-document-ready="false"` while loading an incoming document, validate and parse into a separate `incomingSession` before closing the active document, preserve the existing document and `data-document-ready="true"` if import fails, and swap/mount the new session only after validation succeeds.
  - Updated `tests/e2e/phase06b.spec.mjs` to explicitly confirm `#dialog-confirm` (`#confirm-ok`) and assert `#file-name` updates to `malicious.html` before checking `Clean`, zero external requests, and `window.__xss === false`.
- **Security Findings:** `DOMPurify` allowlist sanitization (`sanitizeHtmlAllowlist`) and `DOMParser.parseFromString(..., 'text/html')` operate on inert DOM trees, stripping `<script>`, remote `<img>`, `on*` handlers, and unsafe URLs/CSS before mounting while preserving harmless text inside unsupported elements.
- **Regression Coverage:** Added unit test coverage in `tests/document-elements.test.mjs` for mixed safe/malicious HTML sanitization, harmless inner text preservation, document replacement, and failed-import preservation (`8/8` document-elements, `10/10` document-editor, `90/90` total unit tests passed).

## 4. Known Limitations (Phase 06B Scope)

- Continuous document canvas only (pagination, DOCX import/export, and Markdown export belong to Phase 06C).
- Plain text (`.txt`) export preserves table cell text, checklist markers (`[x]`/`[ ]`), and image captions, but strips rich styling.
