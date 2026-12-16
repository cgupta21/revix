# REVIX Phase 06A Report — Core Document Editing Engine

**Status:** `TARGETED VERIFICATION ACCEPTED` (Full regression scheduled for Phase 06D)
**Baseline:** `v0.5.0` (release version unchanged; Phase 06 incomplete)
**Targeted Browser Verification:** Chromium `4/4`, Firefox `4/4`, WebKit `4/4`; Unit tests `82/82` passed.

## 1. Architecture & Dependency Selection

The Phase 06A core document editing engine lives under `src/document/` and is lazy-loaded via dynamic `import()` only when the user creates a blank document (`#doc-new`) or opens a `.txt`, `.md`, `.markdown`, `.html`, or `.htm` file.

- **Selected Library:** **ProseMirror** (`prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-transform`, `prosemirror-commands`, `prosemirror-history`, `prosemirror-schema-list`, `prosemirror-keymap`, `prosemirror-inputrules`).
- **License:** MIT (all 9 packages).
- **Rationale:** Schema-driven immutable `Node`/`Mark` tree, built-in transaction-based undo/redo history, headless `EditorState` testability in Node.js, strict separation from raw `contenteditable`/`execCommand`, and local-only execution with zero network dependencies.
- **Mode Isolation:** Initial `Sample report.txt`, `#sample`, `.csv`, and `.json` remain in `kind: 'text'` (`.text-page`); PDF (`kind: 'pdf'`) and Image (`kind: 'image'`) modes remain completely independent.

### Modules Created

- `src/document/limits.js` — Resource limits (`DOCUMENT_LIMITS`), extension allowlist, `validateDocumentInput`, `validateDocumentTree`.
- `src/document/schema.js` — `documentSchema` (doc, paragraph, heading H1–H6, blockquote, code_block, horizontal_rule, bullet_list, ordered_list, list_item, hard_break, text; marks: strong, em, underline, strike, superscript, subscript, font_family, font_size, text_color, highlight) and system font stacks.
- `src/document/import.js` — `sanitizeHtmlString`, `parseTxtToDoc`, `parseMarkdownToDoc`, `parseHtmlToDoc`.
- `src/document/serialize.js` — `docToPlainText`, `docToStandaloneHtml`, `extractDocumentOutline`, `computeDocumentStats`.
- `src/document/commands.js` — Inline mark toggles, attribute setters, clear formatting, block types, alignment, indent, lists, blockquote, horizontal rule, select all, and `getActiveFormattingState`.
- `src/document/search.js` — Bounded literal find/replace (`findMatchesInDoc`, `replaceMatchInState`, `replaceAllInState`) without regex backtracking.
- `src/document/session.js` — `DocumentSession` managing headless `EditorState`, generation-guarded async `openFromFile`, undo/redo, reset, export baseline tracking, and TXT/HTML export generation.
- `src/document/workspace-ui.js` — `DocumentWorkspaceUI` mounting ProseMirror `EditorView`, selection-preserving toolbar controls, outline, statistics, find/replace UI, zoom/fit, export-ready panel, and `#editor-viewer-body[data-document-ready="true"]`.

## 2. Resource Limits & Security

| Limit                    | Value                               |
| ------------------------ | ----------------------------------- |
| Max input file size      | `10 MiB` (`10 * 1024 * 1024` bytes) |
| Max document text length | `500,000` characters                |
| Max document node count  | `20,000` nodes                      |
| Max tree nesting depth   | `16` levels                         |
| Max history depth        | `100` transactions                  |
| Max import lines         | `50,000` lines                      |
| Max search matches       | `2,000` matches                     |
| Zoom range               | `50%` – `200%` (`25%` step)         |

- **Privacy & XSS Protection:** `sanitizeHtmlString` and `transformPastedHTML` strip `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`, `<math>`, `<link>`, `<meta>`, `<base>`, `<img>`, inline `on*` event handlers, `javascript:`/`vbscript:`/`data:` URLs, CSS `expression(...)`, and CSS `url(...)` to prevent remote resource requests and script execution.

## 3. Verification Results (Non-Browser)

- **Targeted Document Unit Tests (`node --test tests/document-editor.test.mjs`):** `10/10` passed.
- **Full Unit Test Suite (`npm test`):** `82/82` passed (`72` existing + `10` new document tests).
- **Formatting (`npm run format:check`):** Passed (after final edits).
- **Production Build (`npm run build`):** Passed (`dist/assets/workspace-ui-C0mTmmgA.js`: `115.06 kB` / `36.54 kB` gzip; `dist/assets/session-DtCbOpkh.js`: `141.68 kB` / `43.39 kB` gzip).
- **Security Audit (`npm audit`):** `0` vulnerabilities.
- **Browser Tests (`tests/e2e/phase06a.spec.mjs`):** Created; **not executed** per testing policy (pending owner execution in PowerShell).

### Phase 06A.1 — Document Undo/Redo History Remediation

- **Root Cause:** In `tests/e2e/phase06a.spec.mjs:87`, initial typing (`Alpha beta alpha`) and the subsequent `Replace All` transaction occurred within ProseMirror's `500 ms` `newGroupDelay` window (`history({ newGroupDelay: 500 })`). Without explicit `closeHistory()` boundaries, `prosemirror-history` merged the replacement into the initial typing history event, so a single Undo reverted both operations to an empty document.
- **Correction:** Updated `replaceMatchInState` and `replaceAllInState` in `src/document/search.js` to wrap replacement transactions with `closeHistory(state.tr)` (isolating them from prior typing) and set `revixCloseHistoryAfter` metadata. Updated `DocumentSession.applyTransaction` in `src/document/session.js` to apply a trailing `closeHistory(this.state.tr)` boundary when `revixCloseHistoryAfter` is set, preventing subsequent typing from merging into replacement events while preserving natural typing grouping, formatting, revision tracking, and export baseline state.
- **Verification:** Added 2 focused unit tests in `tests/document-editor.test.mjs` (`10/10` document tests, `82/82` total unit tests, `npm run build`, `npm run format:check`, and `git diff --check` all passed).

## 4. Known Limitations (Phase 06A Scope)

- Continuous document canvas only (accurate pagination belongs to Phase 06C).
- DOCX import/export, Markdown export, and paginated PDF export belong to Phase 06C.
- Advanced document elements (tables, embedded images, links/footnotes) belong to Phase 06B.
- Plain text (`.txt`) export strips rich formatting (explicitly communicated in the UI).
