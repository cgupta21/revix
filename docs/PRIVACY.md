# REVIX privacy

REVIX processes files on your device. It has no upload endpoint, user account or in-app telemetry. Open files, workspace revisions, signatures, OCR results and edit history are held in browser memory. Export uses the browser's download system and creates a copy at the location selected by the browser or user. Clipboard actions use the system clipboard at your request. Documents and work in memory may be lost when you close or reload the page, when a tab is discarded, or when the browser exits.

## Network and on-device storage

- Your browser requests REVIX startup files and editor assets from the hosting origin. The host can receive ordinary connection information such as IP address, user agent and requested asset URL. Hosting and browser policies govern those records.
- Additional OCR languages download versioned language data from jsDelivr when requested. That request reveals the language asset and ordinary connection metadata to the CDN. REVIX sends neither the source document nor recognition text with the download. English is served from the REVIX origin.
- Cache Storage holds approved application files. IndexedDB holds verified OCR model bytes and model metadata. REVIX service-worker diagnostics retain recent approved asset activity in memory and redact unapproved paths. The browser may persist, quota-limit or evict this storage.
- The offline panel can clear downloaded editor and OCR application assets for the active release. The OCR language manager can remove downloaded language models. Browser site-data controls can clear all REVIX data. Files already downloaded and content copied to the clipboard are managed by your device.
- Opening a link in an imported document leaves the workspace and follows that site's privacy practices. The editor strips embedded external image requests.

## Sharing exported files

Exports can contain document text, images, comments, signature marks, form values, metadata and other source material. Inspect exports before sharing. Cropping changes visible boundaries and can leave hidden content in the PDF.
