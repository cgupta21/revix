# REVIX v0.8.6 Release Notes — OCR Hotfix Release Synchronization

**Version:** `v0.8.6`  
**Base Release:** `v0.8.5` (`e3925da0abf871bd5a2e81dc841714effa260e4b` + hotfix `4f8ab3535cae466706646a38fad9c858d3a60771`)

## Summary of Changes

- **PDF-to-OCR Transfer Hotfix Synchronization (`src/pdf/workspace-session.js`):**
  - Preserves and synchronizes the `getOcrSourceSummary()` fix (`this.getPages().filter((p) => this.#selectedIds.has(p.id)).map((p) => p.pageNumber)` replacing the undefined `this.getSelectedPages()` call) into a clean tagged release (`v0.8.6`) without altering or force-pushing the existing `v0.8.5` tag.
- **Permanent Regression Coverage (`tests/ocr-pdf.test.mjs`, `tests/e2e/phase07c.spec.mjs`):**
  - Added unit test `PdfWorkspaceSession.getOcrSourceSummary returns selectedPageNumbers without ReferenceError/TypeError` verifying `selectedPageNumbers` with multi-page selection.
  - Added cross-browser E2E test `Phase 07C: PDF-to-OCR transfer supports current, selected, and all-page scopes without errors` verifying Organizer multi-page selection -> `#ocr-open-tool` -> `current`, `selected`, and `all` scopes with zero page errors.

## Verification Baseline

- **Unit tests (`npm test`):** `153/153` passed
- **Static analysis (`npm run check:static`):** `104` files, `0` issues
- **Security & hygiene:** `npm audit` `0` vulnerabilities; Prettier formatting and `git diff --check` passed
- **Preserved full regression baseline:** `419/419` (`152` unit + `89` Chromium + `89` Firefox + `89` WebKit) plus targeted cross-browser OCR and Service Worker verification for `v0.8.6`
