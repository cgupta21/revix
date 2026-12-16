# REVIX Phase 08C Report — Offline Integration, Release Isolation and Final Regression

**Status:** `COMPLETE — AGENT-VERIFIED ACCEPTANCE`
**Baseline:** `v0.7.0` (`145/145` unit tests; `8/8` offline isolation & lifecycle tests; Phase 08C `7/7` Chromium, `7/7` Firefox, `7/7` WebKit; Full cross-browser regression `83/83` Chromium, `83/83` Firefox, `83/83` WebKit = `249/249` browser executions, `394/394` combined executions; `0` npm audit vulnerabilities)

## 1. Release-Specific Cache Isolation & Update Lifecycle

1. **Active-Controller Manifest Resolution (`src/sw.js`, `src/offline/cache-manager.js`):**
   - Removed the global `cachesApi.match('/offline-manifest.json')` fallback from `loadManifest()` in `src/sw.js` so an older release cache can never override the active release manifest.
   - Added a `REVIX_GET_MANIFEST` message handler in `src/sw.js` returning `{ type: 'REVIX_MANIFEST', releaseHash, cacheName, manifest }` directly from the active Service Worker release context.
   - Added `queryActiveControllerManifest()` in `src/offline/cache-manager.js` (using `MessageChannel` with explicit `port1.close()` / `port2.close()` cleanup) and updated `readCachedOfflineManifest()` to prefer the active controller manifest, falling back to `caches.open(expectedCacheName)` only when no controller is active and refusing to mix ambiguous multiple `revix-offline-*` caches.
2. **Multi-Tab Update Coordination & Safe Cache Cleanup (`src/offline/update-manager.js`, `src/sw.js`):**
   - Added `BroadcastChannel` (`revix-sw-update-coord`) coordination in `OfflineUpdateManager` so `applyUpdate()` queries other open REVIX tabs for unsaved PDF, image, document, or OCR edits before posting `REVIX_SKIP_WAITING`, returning `{ ok: false, blockedByOtherTab: true }` if any other tab reports unsaved edits.
   - Guarded the `controllerchange` listener in `OfflineUpdateManager.attachRegistration()` with `_controllerChangeBound` so repeated calls never stack listeners; `window.location.reload()` runs only after explicit user approval (`_reloadRequested === true`).
   - Updated `onActivate` in `src/sw.js` to check `clientsApi.matchAll({ type: 'window', includeUncontrolled: true })` and retain previous `revix-offline-*` caches while `openClients.length > 1`, deleting old release caches only when `<= 1` client remains.
3. **Cancellation & Cache-Write Rollback Safety (`src/offline/cache-manager.js`, `src/offline/workspace-ui.js`):**
   - Added `signal?.aborted || fatalResult` checks both immediately before and immediately after `await cache.put(asset.path, res)` in `prepareFeatureGroup()` (`src/offline/cache-manager.js`), rolling back any write aborted mid-flight via `cache.delete(asset.path)`.
   - Tracked `this._activePreparePromise` in `OfflineWorkspaceUI` (`src/offline/workspace-ui.js`) so `clearCaches()` / `#offline-clear-btn` aborts active preparation and awaits settlement of all in-flight writes before clearing `revix-offline-*` caches.

## 2. Performance & Bundle Measurements (`scripts/measure-perf.mjs`)

Measured on production `dist/` (`releaseHash: c9ddd8e0b892`, `v0.7.0`):

| Metric                                              |                                                     Value |
| --------------------------------------------------- | --------------------------------------------------------: |
| Initial JS (`dist/assets/index-Cidxxytd.js`, raw)   | `49,749` B (`-95.9%` vs `1,214,937` B Phase 08A baseline) |
| Initial JS (gzip / Brotli)                          |                                   `16,051` B / `14,254` B |
| Initial CSS (`dist/assets/index-DRyp0Ff7.css`, raw) |            `37,524` B (`7,448` B gzip / `6,613` B Brotli) |
| Essential Offline Group                             |                                  `46` files / `430,150` B |
| Editors Offline Group                               |                               `252` files / `9,353,426` B |
| OCR Offline Group                                   |                               `20` files / `48,308,789` B |
| Total Offline Asset Inventory                       |                              `318` files / `58,092,365` B |

## 3. Non-Browser Verification Results

- **Phase 08C Isolation & Lifecycle Unit Tests (`node --test tests/offline-isolation.test.mjs`):** `8/8` passed (adds `registerOfflineServiceWorker` `updateViaCache: 'none'` and `.doc-find-actions[hidden]` CSS check).
- **Full Unit Test Suite (`npm test`):** `145/145` passed (`144` prior + `1` Phase 08C.3 test).
- **Production Build & Preview HTTP Verification:** `npm run build`, `node --check dist/sw.js`, and local preview HTTP verification (`releaseHash: c9ddd8e0b892`, `20` OCR assets, `sw.js` MIME & content) all passed.
- **Full Cross-Browser Regression (`--workers=1`, agent-executed):**
  - **Phase 08C Targeted (`tests/e2e/phase08c.spec.mjs`):** Chromium `7/7`, Firefox `7/7`, WebKit `7/7` (`21/21` total).
  - **Full Browser Suite (`npx playwright test --project=<browser> --workers=1`):** Chromium `83/83` (`2.4m`), Firefox `83/83` (`3.7m`), WebKit `83/83` (`3.8m`) = `249/249` passed, `0` failed, `0` skipped.
  - **Combined Release Regression:** `145` unit + `249` browser = **`394/394` executions passed**.
- **Security Audit (`npm audit`):** `0` vulnerabilities reported.

## 4. Browser Test Inventory (`tests/e2e/phase08c.spec.mjs`, Agent-Verified `21/21`)

### Final Phase 08C Stabilization (Issue A & Issue B)

- **Issue A — Update Activation Navigation Race (`chromium-phase08c-final`, `webkit-phase08c-final`, `tests/e2e/phase08c.spec.mjs:491`):** Clicking `#offline-apply-update` triggers `REVIX_SKIP_WAITING` → `controllerchange` → `window.location.reload()`, destroying the JS execution context while `expect.poll(() => page.evaluate(...))` ran concurrently. Synchronized `Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.locator('#offline-apply-update').click()])`, verified `#offline-open-btn[data-net-online="true"]` and `REVIX_GET_MANIFEST` controller release `'rel2phase08c'`, and then asserted `caches.keys()` equals `['revix-offline-rel2phase08c']`.
- **Issue B — Failed-Release Cache Rollback (`src/sw.js`, `firefox-phase08c-final`, `tests/e2e/phase08c.spec.mjs:565`):** `onInstall` in `src/sw.js` opened `revix-offline-<releaseHash>` before fetching essential assets and did not delete the partial cache if an essential asset failed. Wrapped the `onInstall` cache population loop in `try/catch` to call `cachesApi.delete(cacheName)` on failure without affecting existing working release caches, and added regression assertion in `tests/offline-isolation.test.mjs`.

### Phase 08C.4 Searchable PDF Reopen Filename Correction (Test-Harness Only)

- **Owner-Verified Browser Pass:** WebKit `Phase 08C: Two-release update lifecycle, multi-tab unsaved-work protection, and safe cache cleanup` passed (`1/1`).
- **Confirmed Test-Harness Failure (`tests/e2e/phase08c.spec.mjs:367`):** `download.path()` returns a Playwright temporary UUID path, causing `data-ocr-pdf-file` to receive that UUID instead of matching `/searchable\.pdf/i`.
- **Test-Harness Fix:** Replaced `searchableDl.path()` with `searchableDl.saveAs(testInfo.outputPath('reopened-searchable.pdf'))` and asserted `data-ocr-pdf-file="reopened-searchable.pdf"` while preserving native extraction (`#ocr-pdf-mode="native"`), `#ocr-pdf-method-badge="Native PDF Text"`, `OFFLINE` text verification, and private-cache exclusion.

### Phase 08C.3 Searchable PDF & WebKit Update Remediation

- **Owner-Verified Browser Passes (`phase08c2`):** Offline PDF, Image, and Rich Document editing/export passed across Chromium, Firefox, and WebKit; Searchable PDF OCR passed in WebKit; Two-release multi-tab update lifecycle passed in Chromium and Firefox (`11` passed, `3` failed).
- **Confirmed Failure 1 — Searchable PDF Reopen Race (`chromium-phase08c2`, `firefox-phase08c2`, `tests/e2e/phase08c.spec.mjs:309`):** Reopening the 1-page Searchable PDF matched `#ocr-pdf-page-label` (`"Page 1 / 1"`) from the _previous_ 1-page PDF before `openPdfBytes()` completed, triggering `#ocr-run-btn` prematurely and returning `{ stale: true }` with `statusText: "OCR PDF ready · 1 page(s)"`.
  - **Fix (`src/ocr/workspace-ui.js`, `tests/e2e/phase08c.spec.mjs`):** Exposed `data-ocr-pdf-file` on `#editor-viewer-body` when `openPdfBytes` finishes; updated the test to wait for `data-ocr-pdf-file`, select `#ocr-pdf-mode` `'native'`, run extraction, and assert `PDF extraction complete` + `#ocr-pdf-method-badge="Native PDF Text"`.
- **Confirmed Failure 2 — WebKit SW Update Visibility & Routing (`webkit-phase08c2`, `tests/e2e/phase08c.spec.mjs:407`):** `.doc-find-actions { display: flex; }` in `src/styles.css` overrode `[hidden]` on `#offline-update-banner`, while WebKit did not intercept `reg.update()` via `context.route('**/sw.js*')` (network log showed only 2 initial `GET /sw.js` requests). Thus `toBeVisible()` passed falsely while `registration.waiting` was `null`.
  - **Production Fixes (`src/styles.css`, `src/offline/registration.js`):** Added `.doc-find-actions[hidden] { display: none; }` and `updateViaCache: 'none'` in `navigator.serviceWorker.register()`.
  - **Test-Harness Fix (`tests/e2e/phase08c.spec.mjs`):** Replaced `context.route` SW interception with an in-process two-release Node HTTP server (`startTwoReleaseDistServer()`) so Chromium, Firefox, and WebKit all fetch `/sw.js` over real HTTP during `reg.update()`.

### Phase 08C.2 Timeout Root Cause & Remediation (Test-Harness Only)

- **Trace Evidence (`test-results/*-phase08c1/trace.zip`):** In Chromium, Firefox, and WebKit, `1-trace.trace` completed `#offline-open-btn`, `#file-input`, `#editor-viewer-body[data-pdf-ready="true"]`, `#pdf-next`, and `#pdf-page-input="2"`, then hung identically on nonexistent `#pdf-rotate` (`index.html` uses `#pdf-rotate-page`), causing the 180s test timeout and masking the failure during `context.setOffline(false)` teardown.
- **Static Selector & Harness Fixes:**
  - Replaced `#pdf-rotate` with `#pdf-rotate-page` and `#doc-editor-host .ProseMirror` with `.revix-doc-prosemirror`.
  - Separated PDF, Image, and Rich Document offline workflows into independent tests with named `test.step()` boundaries, bounded `waitForEvent('download', { timeout: 25_000 })`, pre-teardown diagnostics, and `context.setOffline(false).catch(() => {})` cleanup.

### Current Browser Test Suite (`7` Tests)

1. `Phase 08C: Cold-start offline PDF editing and export` (verifies exported PDF page count `2` and 90° rotation).
2. `Phase 08C: Cold-start offline Image editing and export` (verifies exported PNG signature and rotated `80×120` dimensions).
3. `Phase 08C: Cold-start offline Rich Document editing and export` (verifies exported HTML document text).
4. `Phase 08C: Cold-start offline scanned-PDF OCR and private-cache exclusion` (runs OCR, exports Searchable PDF offline, reopens it in REVIX to verify extracted text, and verifies Cache Storage excludes private user filenames).
5. `Phase 08C: Preparation cancellation, cache clearing, and recovery when connectivity returns`
6. `Phase 08C: Two-release update lifecycle, multi-tab unsaved-work protection, and safe cache cleanup`
7. `Phase 08C: Failed update installation preserves previous working release offline`

## 5. Known Limitations & Remaining Phase 09 Scope

- Multi-tab update coordination (`BroadcastChannel`) and cross-browser Playwright execution of `tests/e2e/phase08c.spec.mjs` plus the full cross-browser regression (`Chromium`, `Firefox`, `WebKit`) are pending owner browser verification.
- Multi-tab coordination relies on `BroadcastChannel` availability in same-origin tabs within a `120` ms response window; `onActivate` conservatively retains old release caches whenever `clients.matchAll` reports more than 1 open window client.
- Live Cloudflare Pages deployment verification and full Phase 09 security hardening / penetration verification remain outside Phase 08C scope and are reserved for Phase 09.
