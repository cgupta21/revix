# REVIX security

REVIX is a static browser application. Treat imported documents, images, embedded resources, clipboard data and cached responses as untrusted. Use the official HTTPS origin or a trusted local build. A compromised host, same-origin script, browser extension or device sits outside this trust boundary.

## Controls

- The Pages build emits a Content Security Policy with a default deny, same-origin scripts and workers, explicit local WebAssembly compilation, local image and font sources, and a path-scoped OCR language CDN. Inline styles are required by the editor. The policy blocks frames, HTML form submission, plugins, and injected base URLs. Responses also set `nosniff`, `DENY`, `no-referrer`, same-origin resource policy and a restricted permissions policy.
- HTML enters an inert template, passes through the DOMPurify element and attribute allowlists and then enters the editor schema. REVIX bounds node count and depth, strips external image sources and validates local embedded raster images. Document links are opened by user action with opener isolation.
- DOCX ZIP checks cover archive structure, counts, sizes, ratios, duplicate names, paths, overlapping ranges, flags, methods and checksums. Deflate input is consumed in small chunks with a declared output ceiling. XML depth and token count are limited. Macro-enabled, encrypted and legacy binary documents and DTD/entity declarations are rejected.
- PDF.js runs in a locally shipped worker where the browser supports it. PDF opening, rendered image size, canvas dimensions, page count and OCR job size have limits. PDF exports remove automatic actions, action chains, document-level JavaScript hooks, XFA, and active multimedia annotations. Ordinary web links and standard form widgets remain available. Exported signatures are visual marks.
- Raster images are checked before native decode. Image, PDF attachment and OCR flows enforce dimension and pixel budgets, and OCR batch images have a combined memory budget. Object URLs, image bitmaps, canvases and OCR workers have explicit cleanup paths.
- Every supported OCR model has compressed and raw SHA-256 pins derived from the versioned npm data archives. REVIX validates bytes before handing them to Tesseract. Tesseract uses the verified in-memory copies with its own model cache disabled. Keep the pinned model source and its hashes in sync when changing language versions.
- The service worker uses the browser's waiting lifecycle. A replacement waits until the old release loses its clients. Cache keys identify release content, and new writes verify the streamed asset against that release. Failed installation preserves incumbent caches. Completed verified writes can survive a cancellation. Clear downloaded assets removes the optional assets of the active release and preserves its startup shell.

## Limits and incident handling

The application is a general-purpose editor. Browser-native decoding, third-party PDF parsers and WASM still process untrusted content. Especially complex PDFs can take time or exceed a device's memory, and pdf-lib structural parsing during editing and export can occupy the main thread. Active-content stripping covers the documented REVIX export paths. An export can retain attachments, source metadata and underlying page content outside the visible crop. Use dedicated redaction when content must be removed.

Browsers can evict offline data or suspend a page with work in memory. If a staged release lacks an older asset, export work that is still available and close all REVIX tabs and app windows before reopening online. Old caches remain available until browser eviction or site-data removal. Clearing all site data also removes optional language downloads.

Report security issues privately to the REVIX repository owner through an existing private contact channel. Include the REVIX release identifier, browser and OS versions, affected feature, and a minimal non-sensitive example. Keep real private documents and credentials out of reports. Use the repository's private advisory form if available. [REVIX repository](https://github.com/cgupta21/revix)
