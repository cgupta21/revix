# REVIX v0.8.3 Release Notes — Document Editor and OCR Reliability Fixes

**Version:** `v0.8.3`  
**Base Release:** `v0.8.2`

## Summary of Changes

- **Document Outline ReferenceError Fix (`src/document/serialize.js`):**
  - Removed leftover `task_list`, `table`, and `doc_image` plain-text serialization fragments inside `extractDocumentOutline(doc)` that referenced undeclared `blocks`, `pad`, `serializeBlock`, and `indentLevel`.
- **OCR Preprocessed Preview ReferenceError Fix (`src/ocr/workspace-ui.js`):**
  - Fixed `dispData` → `displayData` in `renderPreview()` when `showPreprocessed` is enabled.
- **Workspace Error Recovery & Responsive Offline Dialog (`src/app.js`, `src/offline/workspace-ui.js`):**
  - Guarded `runOpenFile()`'s document error path so failed document initialization resets partial state and displays an explicit error notice instead of leaving the workspace blank.
  - Updated `OfflineWorkspaceUI.openDialog()` to open `#dialog-offline` immediately before `await this.refresh()` so WebKit and other browsers show the dialog without waiting on IndexedDB/storage estimates.
- **Maintainable Undeclared-Identifier Static Analysis (`scripts/check-undeclared.mjs`, `tests/static-analysis.test.mjs`, `npm run check:static`):**
  - Added AST-based undeclared-identifier verification across all `src/**/*.js` files (`104` files, `0` issues) and validated detection against synthetic `blocks` and `dispData` errors.
- **Regression Coverage (`tests/document-editor.test.mjs`, `tests/e2e/phase06d.spec.mjs`):**
  - Added unit and cross-browser tests verifying actual rendered content and exported bytes for `Sample report.txt`, TXT, Markdown (checklists + tables), HTML, and file switching.
