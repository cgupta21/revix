import { mountLaser } from './animation.js';
import { IMAGE_LIMITS } from './image/limits.js';
import { PDF_LIMITS, formatBytes, sanitizeFilename } from './pdf/limits.js';

const $ = (selector) => document.querySelector(selector);

const ICONS = {
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="2"/>' +
    '<path d="m3 17 6-5 4 4 4-6 4 5"/>',
  text: '<path d="M4 5h16M12 5v15M8 20h8"/>',
  scan: '<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5M5 12h14"/>',
  rotate: '<path d="M3 11a9 9 0 1 1 3 7M3 4v7h7"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  pen: '<path d="m4 16 12-12 4 4L8 20H4zM13 7l4 4"/>',
  crop: '<path d="M6 2v16h16M2 6h16v16"/>',
  signature:
    '<path d="M3 17c2.5-3 4-3 5.5 0s3 2 4.5-1 2.5-1 3.5 1h4.5"/><path d="M14 4l4 4-7 7H7v-4z"/>',
  edit: '<path d="M3 17c2.5-3 4-3 5.5 0s3 2 4.5-1 2.5-1 3.5 1h4.5"/><path d="M14 4l4 4-7 7H7v-4z"/>',
  fitWidth: '<path d="M4 7V4h16v3M4 17v3h16v-3M7 12h10M9 10l-2 2 2 2M15 10l2 2-2 2"/>',
  fitPage:
    '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 8h6M9 12h6M9 16h4"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  history:
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  signature:
    '<path d="M3 17c2.5-3 4-3 5.5 0s3 2 4.5-1 2.5-1 3.5 1h4.5"/><path d="M14 4l4 4-7 7H7v-4z"/>',
  edit: '<path d="M3 17c2.5-3 4-3 5.5 0s3 2 4.5-1 2.5-1 3.5 1h4.5"/><path d="M14 4l4 4-7 7H7v-4z"/>',
  fitWidth: '<path d="M4 7V4h16v3M4 17v3h16v-3M7 12h10M9 10l-2 2 2 2M15 10l2 2-2 2"/>',
  fitPage:
    '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 8h6M9 12h6M9 16h4"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  history:
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
};

for (const node of document.querySelectorAll('[data-icon]')) {
  node.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ' +
    `aria-hidden="true">${ICONS[node.dataset.icon]}</svg>`;
}

const SAMPLE_TEXT = `REVIX / SAMPLE REPORT

PROJECT OVERVIEW

This is an editable local text document.
Try changing this text, adjusting the zoom,
and exporting your work.

WORKSPACE

• Edit plain text and Markdown source
• View, inspect, organize and export PDFs locally
• Rotate and export images

PRIVACY

Your files are not uploaded by this application.
`;

let pdfSession = null;
let imageSession = null;
let imageController = null;
let imageEnginePromise = null;

async function ensureImageEngine() {
  if (!imageEnginePromise) {
    imageEnginePromise = Promise.all([
      import('./image/document.js'),
      import('./image/workspace-ui.js'),
    ]).catch((err) => {
      imageEnginePromise = null;
      throw err;
    });
  }
  const [{ ImageDocumentSession }, { createImageWorkspaceController }] =
    await imageEnginePromise;
  if (!imageSession) {
    imageSession = new ImageDocumentSession();
  }
  if (!imageController) {
    imageController = createImageWorkspaceController({
      session: imageSession,
      getContentEl: () => content,
      getScrollEl: () => editorScroll,
      setStatus: (msg) => setStatus(msg),
      syncChrome: () => syncWorkspaceChrome(),
      downloadBlob: (blob, name) => downloadBlob(blob, name),
    });
  }
  return { imageSession, imageController };
}
let current = { kind: 'text', name: 'Sample report.txt', text: SAMPLE_TEXT };
let objectUrl = null;
let zoom = 100;
let imageRotation = 0;
let generation = 0;
let statusGeneration = 0;
let isOpeningPdf = false;
let pdfCanvas = null;
let pdfTextLayerEl = null;

const content = $('#editor-content');
const thumbnailsEl = $('#pdf-thumbnails');
const editorScroll = $('#editor-scroll');

let docEnginePromise = null;
let docSession = null;
let docUI = null;

async function ensureDocumentEngine() {
  if (!docEnginePromise) {
    docEnginePromise = Promise.all([
      import('./document/session.js'),
      import('./document/workspace-ui.js'),
    ]);
  }
  const [{ DocumentSession }, { DocumentWorkspaceUI }] = await docEnginePromise;
  if (!docSession) {
    docSession = new DocumentSession();
  }
  if (!docUI) {
    docUI = new DocumentWorkspaceUI({
      viewerBody: $('#editor-viewer-body'),
      toolbarEl: $('#document-toolbar'),
      mountEl: $('#document-editor-mount'),
      canvasWrapEl: $('#document-canvas-wrap'),
      pageEl: $('#document-page'),
      sidebarEl: $('#document-sidebar'),
      onStateChange: () => syncWorkspaceChrome(),
      onStatus: (msg) => setStatus(msg),
      onConfirmReset: () =>
        confirmDiscardUnsaved('Reset this document to its initial state?'),
    });
  }
  return { docSession, docUI };
}

function closeDocumentMode() {
  if (docUI) {
    docUI.unmount();
  }
  if (docSession) {
    docSession.close();
  }
}

let ocrEnginePromise = null;
let ocrSession = null;
let ocrUI = null;

async function ensureOcrEngine() {
  if (!ocrEnginePromise) {
    ocrEnginePromise = Promise.all([
      import('./ocr/session.js'),
      import('./ocr/workspace-ui.js'),
    ]);
  }
  const [{ OcrSession }, { OcrWorkspaceUI, decodeImageBytesInBrowser }] =
    await ocrEnginePromise;
  if (!ocrSession || ocrSession.closed) {
    ocrSession = new OcrSession({ decodeImage: decodeImageBytesInBrowser });
  }
  if (!ocrUI) {
    ocrUI = new OcrWorkspaceUI({
      viewerBody: $('#editor-viewer-body'),
      toolbarEl: $('#ocr-toolbar'),
      workspaceEl: $('#ocr-workspace'),
      sidebarEl: $('#ocr-sidebar'),
      onStateChange: () => syncWorkspaceChrome(),
      onStatus: (msg) => setStatus(msg),
      onTransferToDocument: async (text, sourceName) => {
        if (docSession?.hasUnsavedChanges) {
          const ok = await confirmDiscardUnsaved(
            'Discard existing unsaved document changes and transfer OCR text?',
          );
          if (!ok) return;
        }
        const token = ++generation;
        closeOcrMode();
        const { docSession: session, docUI: ui } = await ensureDocumentEngine();
        if (token !== generation) return;
        const baseName = (sourceName || 'OCR').replace(/\.[^.]+$/, '') + '.txt';
        current = { kind: 'document', name: baseName, text: '' };
        session.openFromText({ text: text || '', fileName: baseName, ext: 'txt' });
        ui.mount(session);
        syncWorkspaceChrome();
        setStatus('Transferred OCR text to Document Editor');
      },
    });
  }
  return { ocrSession, ocrUI };
}

function closeOcrMode() {
  if (ocrUI) {
    ocrUI.unmount();
  }
  if (ocrSession) {
    const closing = ocrSession;
    ocrSession = null;
    closing.close().catch(() => {});
  }
}

async function openOcrMode({ fromCurrentImage = false, fromCurrentPdf = false } = {}) {
  const token = ++generation;
  let carried = null;
  let carriedPdf = null;
  if (fromCurrentImage && current.kind === 'image' && imageSession?.isLoaded) {
    const rendered = imageSession.renderToCanvas?.({ includeSelection: false });
    const orig = imageSession.originalCanvas;
    if (rendered) {
      const rCtx = rendered.getContext('2d');
      const rData = rCtx.getImageData(0, 0, rendered.width, rendered.height);
      let oData = null;
      if (orig) {
        const oCtx = orig.getContext('2d');
        oData = oCtx.getImageData(0, 0, orig.width, orig.height).data;
      }
      carried = {
        fileName: current.name || 'image.png',
        width: rendered.width,
        height: rendered.height,
        rgba: rData.data,
        originalRgba: oData,
      };
    }
  } else if (fromCurrentPdf && current.kind === 'pdf' && pdfSession?.isLoaded) {
    const { resolveWorkspacePdfBytes } = await import('./ocr/pdf-source.js');
    const summary = pdfSession.getOcrSourceSummary();
    let sourceChoice = 'edited';
    if (summary.hasEdits && summary.canUseOriginal) {
      const useEdited = await confirmDiscardUnsaved(
        `This PDF has ${summary.editReasons.join(', ')}. Click Confirm to run OCR on the current edited PDF, or Cancel to use the original unedited PDF.`,
      );
      sourceChoice = useEdited ? 'edited' : 'original';
    }
    const resolved = await resolveWorkspacePdfBytes(pdfSession, { sourceChoice });
    if (token !== generation) return;
    if (!resolved.ok) {
      setStatus(resolved.error || 'Unable to prepare PDF for OCR.');
      return;
    }
    const editWarnings = summary.hasEdits
      ? [
          `Source: ${resolved.sourceChoice === 'original' ? 'Original PDF' : 'Current edited PDF'} (${summary.editReasons.join(', ')}).`,
        ]
      : [];
    carriedPdf = {
      bytes: resolved.bytes,
      fileName: resolved.fileName || current.name || 'document.pdf',
      initialPage: summary.currentPage || 1,
      selectedPages: summary.selectedPageNumbers || [],
      editWarnings,
      sourceChoice: resolved.sourceChoice,
    };
  }
  await pdfSession?.close();
  clearPdfStageDom();
  imageController?.unmountStage();
  imageSession?.close();
  closeDocumentMode();
  closeOcrMode();
  if (token !== generation) return;
  revokeObjectUrl();
  current = {
    kind: 'ocr',
    name: carried?.fileName || carriedPdf?.fileName || 'OCR Workspace',
    text: '',
  };
  setStatus('Initializing OCR workspace…');
  const { ocrSession: session, ocrUI: ui } = await ensureOcrEngine();
  if (token !== generation) return;
  if (carried) {
    session.setImagePixels(carried);
  } else if (carriedPdf) {
    const pdfRes = await session.openPdfBytes(carriedPdf.bytes, carriedPdf);
    if (!pdfRes.ok && !pdfRes.stale) {
      setStatus(pdfRes.error || 'Unable to open PDF in OCR workspace.');
    }
  }
  ui.mount(session);
  syncWorkspaceChrome();
  setStatus(
    carriedPdf
      ? `OCR workspace ready with PDF (${session.pdfPageCount} page(s))`
      : carried
        ? 'OCR workspace ready with image'
        : 'OCR workspace ready',
  );
}

function setStatus(message) {
  statusGeneration++;
  $('#editor-status').textContent = message;
}

function revokeObjectUrl() {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

let thumbObserver = null;

function disconnectThumbObserver() {
  if (thumbObserver) {
    thumbObserver.disconnect();
    thumbObserver = null;
  }
}

function clearPdfCanvas() {
  disconnectThumbObserver();
  if (pdfCanvas) {
    pdfCanvas.width = 0;
    pdfCanvas.height = 0;
    pdfCanvas = null;
  }
}

function clearPdfStageDom() {
  clearPdfCanvas();
  content.replaceChildren();
  thumbnailsEl.replaceChildren();
}

function getViewportDimensions() {
  const styles = getComputedStyle(editorScroll);
  const padX =
    parseFloat(styles.paddingLeft || '0') + parseFloat(styles.paddingRight || '0');
  const padY =
    parseFloat(styles.paddingTop || '0') + parseFloat(styles.paddingBottom || '0');
  return {
    containerWidth: Math.max(200, editorScroll.clientWidth - padX),
    containerHeight: Math.max(200, editorScroll.clientHeight - padY),
  };
}

function setTextOrImageZoom(next) {
  zoom = Math.max(50, Math.min(200, next));
  content.style.zoom = `${zoom}%`;
  $('#zoom-value').textContent = `${zoom}%`;
}

function updatePdfControls() {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const summary = pdfSession.getSummary();
  $('#pdf-page-input').value = String(summary.currentPage);
  $('#pdf-page-input').max = String(summary.pageCount);
  $('#pdf-page-total').textContent = String(summary.pageCount);
  $('#pdf-prev').disabled = summary.currentPage <= 1;
  $('#pdf-next').disabled = summary.currentPage >= summary.pageCount;
  $('#pdf-fit-width').setAttribute('aria-pressed', String(summary.fitMode === 'width'));
  $('#pdf-fit-page').setAttribute('aria-pressed', String(summary.fitMode === 'page'));
  $('#zoom-value').textContent = `${summary.zoomPercent}%`;
  $('#zoom-out').disabled = summary.zoomPercent <= PDF_LIMITS.minZoomPercent;
  $('#zoom-in').disabled = summary.zoomPercent >= PDF_LIMITS.maxZoomPercent;

  const unsavedLabel = summary.hasUnsavedChanges ? ' · Unsaved changes' : '';
  $('#file-info').textContent =
    `PDF · ${summary.pageCount} ${summary.pageCount === 1 ? 'page' : 'pages'}${unsavedLabel}`;
  $('#property-pages').textContent = String(summary.pageCount);
  $('#property-dimensions').textContent = summary.dimensionsLabel;
  $('#property-preview-rotation').textContent = `${summary.previewRotation}°`;
  $('#property-page-rotation').textContent = `${summary.pagePermanentDelta}°`;
  $('#property-size').textContent = formatBytes(summary.aggregateSize);

  const metaParts = [];
  if (summary.metadata?.title) {
    metaParts.push(summary.metadata.title);
  }
  if (summary.metadata?.author) {
    metaParts.push(summary.metadata.author);
  }
  if (summary.metadata?.producer) {
    metaParts.push(summary.metadata.producer);
  }
  $('#property-metadata').textContent = metaParts.length ? metaParts.join(' · ') : 'None';

  for (const button of thumbnailsEl.querySelectorAll('.pdf-thumb')) {
    const pageNum = Number(button.dataset.page);
    if (pageNum === summary.currentPage) {
      button.setAttribute('aria-current', 'page');
      button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } else {
      button.removeAttribute('aria-current');
    }
  }
}

async function renderPdfPage() {
  if (
    current.kind !== 'pdf' ||
    !pdfSession.isLoaded ||
    !pdfCanvas ||
    pdfSession.viewMode !== 'viewer'
  ) {
    return;
  }
  const token = generation;
  delete pdfCanvas.dataset.rendered;
  const dims = getViewportDimensions();
  const result = await pdfSession.renderCurrentPage(pdfCanvas, dims);
  if (token !== generation || !result || result.cancelled) {
    return;
  }
  updatePdfControls();
  if (result.pageMeta) {
    contentEditor.setViewport({
      pageMeta: result.pageMeta,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
    });
    let hasText = false;
    if (pdfTextLayerEl) {
      const textRes = await pdfSession.renderTextLayer(pdfTextLayerEl, {
        scale: result.pageMeta.scale,
      });
      if (token !== generation) {
        return;
      }
      hasText = textRes.hasSelectableText;
    }
    annotationUi.setViewport({
      pageMeta: result.pageMeta,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
      hasText,
    });
    geometryUi.setViewport({
      pageMeta: result.pageMeta,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
    });
    customizeUi.setViewport({
      pageMeta: result.pageMeta,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
    });
    signFillUi.setViewport({
      pageMeta: result.pageMeta,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
    });
    pdfCanvas.dataset.rendered = 'true';
  }
  if (result.clamped) {
    setStatus(
      `Page ${result.pageNumber}/${pdfSession.pageCount} (DPI clamped to safe memory limit)`,
    );
  }
}

function buildPdfStage({ loadingText = '', errorText = '' } = {}) {
  contentEditor?.detachOverlay();
  annotationUi?.detachLayers();
  geometryUi?.detachOverlay();
  customizeUi?.detachLayer();
  signFillUi?.detachLayer();
  content.replaceChildren();
  content.style.zoom = '';
  clearPdfCanvas();
  pdfTextLayerEl = null;

  const stage = document.createElement('div');
  stage.className = 'pdf-stage';

  const frame = document.createElement('div');
  frame.className = 'pdf-canvas-frame';

  const canvas = document.createElement('canvas');
  canvas.className = 'pdf-canvas';
  canvas.id = 'pdf-canvas';
  canvas.setAttribute('aria-label', 'PDF page preview');

  const textLayer = document.createElement('div');
  textLayer.className = 'pdf-text-layer';
  textLayer.id = 'pdf-text-layer';

  const svgOverlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svgOverlay.setAttribute('class', 'pdf-editor-overlay');
  svgOverlay.id = 'pdf-editor-overlay';
  contentEditor?.attachOverlay(svgOverlay);

  const annLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  annLayer.setAttribute('class', 'pdf-annotation-layer');
  annLayer.id = 'pdf-annotation-layer';
  annotationUi?.attachLayers(annLayer, textLayer);

  const overlay = document.createElement('div');
  overlay.className = 'pdf-state-overlay';
  overlay.id = 'pdf-state-overlay';
  overlay.hidden = !loadingText && !errorText;

  if (errorText) {
    overlay.classList.add('is-error');
    const msg = document.createElement('div');
    msg.textContent = errorText;
    overlay.append(msg);
    frame.hidden = true;
  } else if (loadingText) {
    const msg = document.createElement('div');
    msg.id = 'pdf-overlay-message';
    msg.textContent = loadingText;
    const track = document.createElement('div');
    track.className = 'pdf-progress-track';
    const fill = document.createElement('div');
    fill.className = 'pdf-progress-fill';
    fill.id = 'pdf-progress-fill';
    track.append(fill);
    overlay.append(msg, track);
    frame.hidden = true;
  }

  const cropLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  cropLayer.setAttribute('class', 'pdf-crop-layer');
  cropLayer.id = 'pdf-crop-layer';
  geometryUi?.attachOverlay(cropLayer);

  const custLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  custLayer.setAttribute('class', 'pdf-customization-layer');
  custLayer.id = 'pdf-customization-layer';
  customizeUi?.attachLayer(custLayer);

  const signLayer = document.createElement('div');
  signLayer.className = 'pdf-sign-layer';
  signLayer.id = 'pdf-sign-layer';
  signFillUi?.attachLayer(signLayer);

  frame.append(canvas, custLayer, textLayer, annLayer, svgOverlay, signLayer, cropLayer);
  stage.append(overlay, frame);
  content.append(stage);
  pdfCanvas = canvas;
  pdfTextLayerEl = textLayer;
  return { canvas, overlay, frame };
}

function buildViewerThumbnails() {
  disconnectThumbObserver();
  pdfSession.clearThumbnailCanvases();
  thumbnailsEl.replaceChildren();
  const pages = pdfSession.getPages();

  if (typeof IntersectionObserver !== 'undefined') {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        const visibleIds = [];
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target?.dataset?.pageId) {
            visibleIds.push(entry.target.dataset.pageId);
          }
        }
        if (visibleIds.length > 0 && pdfSession?.isLoaded) {
          pdfSession.prioritizeThumbnails(visibleIds);
        }
      },
      { root: thumbnailsEl, rootMargin: '180px 0px', threshold: 0.01 },
    );
  }

  for (const descriptor of pages) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pdf-thumb';
    button.dataset.page = String(descriptor.pageNumber);
    button.dataset.pageId = descriptor.id;
    button.dataset.thumbState = 'loading';
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', `Go to page ${descriptor.pageNumber}`);

    const thumbCanvas = document.createElement('canvas');
    const label = document.createElement('span');
    label.textContent = String(descriptor.pageNumber);

    button.append(thumbCanvas, label);
    button.addEventListener('click', () => {
      if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
        return;
      }
      pdfSession.setPage(descriptor.pageNumber);
      renderPdfPage();
      setStatus(`Page ${descriptor.pageNumber} of ${pdfSession.pageCount}`);
    });

    thumbnailsEl.append(button);
    pdfSession.registerThumbnailCanvas(descriptor.id, thumbCanvas);
    thumbObserver?.observe(button);
  }
}

function ensureThumbnailsReadyForViewer(wasOrganizer) {
  const needsRebuild =
    wasOrganizer || thumbnailsEl.childElementCount !== pdfSession.pageCount;
  if (needsRebuild) {
    buildViewerThumbnails();
  }
  const hasPending = Boolean(
    thumbnailsEl.querySelector('.pdf-thumb[data-thumb-state="loading"]'),
  );
  if (needsRebuild || hasPending) {
    pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
  }
}

function syncWorkspaceChrome() {
  const isPdf = current.kind === 'pdf';
  const isImage = current.kind === 'image';
  const isText = current.kind === 'text';
  const isDoc = current.kind === 'document';
  const isOcr = current.kind === 'ocr';
  const pdfReady = Boolean(isPdf && pdfSession?.isLoaded && !isOpeningPdf);
  const imageReady = Boolean(isImage && imageSession?.isLoaded);
  const docReady = Boolean(isDoc && docSession?.state && !docSession?.closed);
  const ocrReady = Boolean(isOcr && ocrSession && !ocrSession.closed);
  const isOrganizer = pdfReady && pdfSession.viewMode === 'organizer';
  const isEditing = pdfReady && !isOrganizer && pdfSession.editMode;
  const isAnnotating = pdfReady && !isOrganizer && pdfSession.annotateMode;
  const isGeometry = pdfReady && !isOrganizer && pdfSession.geometryMode;
  const isCustomizing = pdfReady && !isOrganizer && pdfSession.customizeMode;
  const isSigning = pdfReady && !isOrganizer && pdfSession.signMode;

  $('#file-name').textContent = current.name;
  $('#property-type').textContent = current.kind.toUpperCase();
  $('#property-size').textContent = formatBytes(
    isPdf && pdfSession?.isLoaded
      ? pdfSession.getSummary().aggregateSize
      : (current.file?.size ?? new Blob([current.text || '']).size),
  );

  $('#editor-mode').textContent = isText
    ? 'TEXT EDITOR'
    : isDoc
      ? 'DOCUMENT EDITOR'
      : isOcr
        ? 'OCR RECOGNITION'
        : isImage
          ? 'IMAGE EDITOR'
          : isOrganizer
            ? 'PAGE ORGANIZER'
            : isEditing
              ? 'CONTENT EDITOR'
              : isAnnotating
                ? 'ANNOTATIONS'
                : isGeometry
                  ? 'CROP & RESIZE'
                  : isCustomizing
                    ? 'CUSTOMIZE'
                    : isSigning
                      ? 'SIGN & FILL'
                      : 'PDF VIEWER';

  $('#rotate').disabled = !imageReady;
  const pdfHint = $('#pdf-sidebar-hint');
  if (pdfHint) pdfHint.hidden = pdfReady;
  $('#pdf-rotate-preview').disabled = !pdfReady || isOrganizer;
  $('#pdf-rotate-page').disabled = !pdfReady || isOrganizer;
  $('#pdf-organize-toggle').disabled = !pdfReady;
  $('#pdf-edit-toggle').disabled = !pdfReady;
  $('#pdf-annotate-toggle').disabled = !pdfReady;
  $('#pdf-crop-toggle').disabled = !pdfReady;
  $('#pdf-customize-toggle').disabled = !pdfReady;
  $('#pdf-sign-toggle').disabled = !pdfReady;
  $('#pdf-ocr-toggle').disabled = !pdfReady;
  $('#pdf-mode-edit').setAttribute('aria-pressed', String(isEditing));
  $('#pdf-mode-annotate').setAttribute('aria-pressed', String(isAnnotating));
  $('#pdf-mode-crop').setAttribute('aria-pressed', String(isGeometry));
  $('#pdf-mode-customize').setAttribute('aria-pressed', String(isCustomizing));
  $('#pdf-mode-sign').setAttribute('aria-pressed', String(isSigning));
  $('#export').disabled =
    (isPdf && !pdfReady) ||
    (isImage && !imageReady) ||
    (isDoc && !docReady) ||
    (isOcr && !ocrReady);

  $('#image-toolbar').hidden = !imageReady;
  $('#image-sidebar').hidden = !imageReady;
  $('#inspector-image').hidden = !imageReady;

  const wsBody = $('.workspace-body');
  if (wsBody) wsBody.dataset.workspaceMode = current.kind;
  const topToolbar = $('.editor > .toolbar');
  if (topToolbar) topToolbar.hidden = docReady || ocrReady;

  $('#document-toolbar').hidden = !docReady;
  $('#document-canvas-wrap').hidden = !docReady;
  $('#document-sidebar').hidden = !docReady;
  $('#inspector-document').hidden = !docReady;
  const docStats = $('#doc-status-stats');
  if (docStats) docStats.hidden = !docReady;

  $('#ocr-toolbar').hidden = !ocrReady;
  $('#ocr-workspace').hidden = !ocrReady;
  $('#ocr-sidebar').hidden = !ocrReady;
  $('#editor-scroll').hidden = docReady || ocrReady;

  const pdfNav = $('#pdf-nav');
  if (pdfNav) pdfNav.hidden = !pdfReady || isOrganizer;
  const pdfPageNav = $('#pdf-page-nav');
  if (pdfPageNav) pdfPageNav.hidden = !pdfReady || isOrganizer;
  $('#pdf-edit-toolbar').hidden = !isEditing;
  $('#pdf-editor-sidebar').hidden = !isEditing;
  $('#pdf-annotate-toolbar').hidden = !isAnnotating;
  $('#pdf-annotations-sidebar').hidden = !isAnnotating;
  $('#pdf-geometry-toolbar').hidden = !isGeometry;
  $('#pdf-geometry-sidebar').hidden = !isGeometry;
  $('#pdf-customize-toolbar').hidden = !isCustomizing;
  $('#pdf-customize-sidebar').hidden = !isCustomizing;
  $('#pdf-sign-toolbar').hidden = !isSigning;
  $('#pdf-sign-sidebar').hidden = !isSigning;
  $('#pdf-history-controls').hidden = !pdfReady;
  if (!pdfReady) {
    $('#pdf-history-panel').hidden = true;
    $('#pdf-history-toggle').setAttribute('aria-expanded', 'false');
  }
  $('.zoom-controls').hidden = isOrganizer;
  thumbnailsEl.hidden = !pdfReady || isOrganizer;
  $('#editor-viewer-body').hidden = isOrganizer;
  $('#editor-viewer-body').dataset.pdfReady = pdfReady ? 'true' : 'false';
  $('#editor-viewer-body').dataset.imageReady = imageReady ? 'true' : 'false';
  $('#editor-viewer-body').dataset.documentReady = docReady ? 'true' : 'false';
  $('#pdf-organizer').hidden = !isOrganizer;
  $('#inspector-pdf').hidden = !pdfReady;

  if (!isPdf) {
    if (isImage && imageReady) {
      const unsaved = imageSession.hasUnsavedChanges ? ' · Unsaved changes' : '';
      $('#file-info').textContent =
        `Image · ${imageSession.width}×${imageSession.height} px${unsaved}`;
    } else if (isDoc && docReady) {
      const stats = docSession.getStats();
      const unsaved = docSession.hasUnsavedChanges ? ' · Unsaved changes' : '';
      $('#file-info').textContent = `Document · ${stats.words} words${unsaved}`;
      $('#doc-prop-format').textContent = docSession.sourceFormat.toUpperCase();
      $('#doc-prop-words').textContent = String(stats.words);
      $('#doc-prop-chars').textContent = String(stats.characters);
      $('#doc-prop-unsaved').textContent = docSession.hasUnsavedChanges ? 'Yes' : 'No';
    } else {
      $('#zoom-in').disabled = false;
      $('#zoom-out').disabled = false;
      $('#file-info').textContent = isText
        ? 'Editable text · Local session'
        : isOcr
          ? 'Local OCR & text extraction'
          : 'Local image editor';
    }
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 2000);
}

function confirmDiscardUnsaved(message) {
  const dialog = $('#dialog-confirm');
  const prevFocus = document.activeElement;
  $('#confirm-message').textContent = message;
  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
        prevFocus.focus();
      }
      resolve(dialog.returnValue === 'confirm');
    };
    dialog.addEventListener('close', onClose);
    $('#confirm-cancel').onclick = () => {
      dialog.close('cancel');
    };
    $('#confirm-ok').onclick = (event) => {
      event.preventDefault();
      dialog.close('confirm');
    };
    dialog.showModal();
  });
}

function syncHistoryUi() {
  const ready = Boolean(current.kind === 'pdf' && pdfSession?.isLoaded);
  $('#pdf-undo').disabled = !ready || !pdfSession.canUndo;
  $('#pdf-redo').disabled = !ready || !pdfSession.canRedo;
  $('#pdf-reset-original').disabled = !ready || !pdfSession.canUndo;

  const list = $('#history-list');
  const evictionNote = $('#history-eviction-note');
  if (!ready) {
    list.replaceChildren();
    evictionNote.hidden = true;
    return;
  }

  const state = pdfSession.getHistoryState();
  if (state.evictedCount > 0) {
    evictionNote.textContent =
      `${state.evictedCount} older history ` +
      `${state.evictedCount === 1 ? 'entry' : 'entries'} trimmed (depth/memory limit).`;
    evictionNote.hidden = false;
  } else {
    evictionNote.hidden = true;
  }

  list.replaceChildren();
  for (const entry of state.entries) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-entry';
    if (entry.isCurrent) {
      button.classList.add('is-current');
      button.setAttribute('aria-current', 'step');
    }

    const label = document.createElement('span');
    label.textContent = entry.label;
    const meta = document.createElement('span');
    meta.className = 'history-entry-meta';
    meta.textContent = `${entry.pageCount}p`;

    button.append(label, meta);
    button.addEventListener('click', async () => {
      const restored = await pdfSession.restoreHistoryAt(entry.index);
      if (restored) {
        await applyRestoredHistoryState(`Restored: ${restored.label}`);
      }
    });
    li.append(button);
    list.append(li);
  }
}

let contentEditor = null;
let annotationUi = null;
let geometryUi = null;
let customizeUi = null;
let signFillUi = null;
let organizer = null;
let pdfEnginePromise = null;

async function ensurePdfEngine() {
  if (!pdfEnginePromise) {
    pdfEnginePromise = Promise.all([
      import('./pdf/workspace-session.js'),
      import('./pdf/editor/editor-ui.js'),
      import('./pdf/annotations/panel-ui.js'),
      import('./pdf/geometry/geometry-ui.js'),
      import('./pdf/customization/customize-ui.js'),
      import('./pdf/signatures/sign-fill-ui.js'),
      import('./pdf/organizer-ui.js'),
    ]).catch((err) => {
      pdfEnginePromise = null;
      throw err;
    });
  }
  const [
    { PdfWorkspaceSession },
    { createContentEditorController },
    { createAnnotationController },
    { createGeometryController },
    { createCustomizationController },
    { createSignFillController },
    { createOrganizerController },
  ] = await pdfEnginePromise;
  if (!pdfSession) {
    pdfSession = new PdfWorkspaceSession();
  }
  if (!contentEditor) {
    contentEditor = createContentEditorController({
      $,
      pdfSession,
      setStatus,
      onMutated: async (statusMessage) => {
        syncWorkspaceChrome();
        updatePdfControls();
        syncHistoryUi();
        contentEditor.refresh();
        contentEditor.releaseUnusedAssets();
        setStatus(statusMessage);
      },
    });
  }
  if (!annotationUi) {
    annotationUi = createAnnotationController({
      $,
      pdfSession,
      setStatus,
      onMutated: async (statusMessage) => {
        syncWorkspaceChrome();
        updatePdfControls();
        syncHistoryUi();
        annotationUi.refresh();
        setStatus(statusMessage);
      },
      onNavigateToPage: async (pageNumber) => {
        pdfSession.setPage(pageNumber);
        await renderPdfPage();
      },
    });
  }
  if (!geometryUi) {
    geometryUi = createGeometryController({
      $,
      pdfSession,
      setStatus,
      onMutated: async (statusMessage) => {
        await applyRestoredHistoryState(statusMessage);
      },
      onCancelMode: async () => {
        if (pdfSession?.geometryMode) {
          await toggleGeometryMode();
        }
      },
    });
  }
  if (!customizeUi) {
    customizeUi = createCustomizationController({
      $,
      pdfSession,
      setStatus,
      onMutated: async (statusMessage) => {
        await applyRestoredHistoryState(statusMessage);
      },
      onCancelMode: async () => {
        if (pdfSession?.customizeMode) {
          await toggleCustomizeMode();
        }
      },
    });
  }
  if (!signFillUi) {
    signFillUi = createSignFillController({
      $,
      pdfSession,
      setStatus,
      onMutated: async (statusMessage) => {
        await applyRestoredHistoryState(statusMessage);
      },
      onNavigateToPage: async (pageNumber) => {
        pdfSession.setPage(pageNumber);
        await renderPdfPage();
      },
    });
  }
  if (!organizer) {
    organizer = createOrganizerController({
      $,
      pdfSession,
      setStatus,
      downloadBlob,
      onDocumentMutated: async (statusMessage) => {
        syncWorkspaceChrome();
        updatePdfControls();
        syncHistoryUi();
        if (pdfSession.viewMode === 'organizer') {
          organizer.renderGrid();
        } else {
          buildViewerThumbnails();
          await renderPdfPage();
          pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
        }
        setStatus(statusMessage);
      },
      onSwitchToViewer: async () => {
        if (!pdfSession?.isLoaded) {
          return;
        }
        pdfSession.setViewMode('viewer');
        syncWorkspaceChrome();
        buildViewerThumbnails();
        await renderPdfPage();
        pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
        setStatus(`Page ${pdfSession.currentPage} of ${pdfSession.pageCount}`);
      },
    });
  }
  return {
    pdfSession,
    contentEditor,
    annotationUi,
    geometryUi,
    customizeUi,
    signFillUi,
    organizer,
  };
}

async function applyRestoredHistoryState(statusMessage) {
  const statusToken = statusGeneration;
  syncWorkspaceChrome();
  updatePdfControls();
  syncHistoryUi();
  contentEditor?.releaseUnusedAssets();
  geometryUi?.resetPending();
  if (pdfSession?.viewMode === 'organizer') {
    organizer?.renderGrid();
  } else if (pdfSession) {
    buildViewerThumbnails();
    await renderPdfPage();
    contentEditor?.refresh();
    annotationUi?.refresh();
    geometryUi?.refresh();
    customizeUi?.refresh();
    signFillUi?.refresh();
    pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
  }
  if (statusToken === statusGeneration) {
    setStatus(statusMessage);
  }
}

async function switchToOrganizer() {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  pdfSession.setViewMode('organizer');
  syncWorkspaceChrome();
  updatePdfControls();
  organizer.renderGrid();
  setStatus('Page organizer mode');
}

function drawTextOrImage() {
  disconnectThumbObserver();
  content.replaceChildren();
  clearPdfCanvas();
  thumbnailsEl.replaceChildren();
  imageController?.unmountStage();
  syncWorkspaceChrome();

  if (current.kind === 'text') {
    const editor = document.createElement('textarea');
    editor.className = 'text-page';
    editor.setAttribute('aria-label', 'Document text');
    editor.value = current.text;
    editor.addEventListener('input', () => {
      current.text = editor.value;
      $('#property-size').textContent = formatBytes(new Blob([current.text]).size);
      setStatus('Unsaved changes');
    });
    content.append(editor);
    setTextOrImageZoom(100);
  } else if (current.kind === 'image' && imageSession?.isLoaded) {
    imageController?.mountStage();
    syncWorkspaceChrome();
  }
}

async function openPdfFile(file, token) {
  isOpeningPdf = true;
  closeDocumentMode();
  closeOcrMode();
  imageController?.unmountStage();
  imageSession?.close();
  await pdfSession?.close();
  revokeObjectUrl();
  current = { kind: 'pdf', file, name: file.name, text: '' };
  syncWorkspaceChrome();
  setStatus('Loading PDF…');

  try {
    const [{ pdfSession: activePdfSession }, buffer] = await Promise.all([
      ensurePdfEngine(),
      file.arrayBuffer(),
    ]);
    if (token !== generation) {
      return;
    }
    const { overlay, frame } = buildPdfStage({ loadingText: 'Loading PDF locally…' });
    const bytes = new Uint8Array(buffer);
    const summary = await activePdfSession.open(bytes, {
      fileName: file.name,
      fileSize: file.size,
      onProgress: ({ fraction }) => {
        if (token !== generation) {
          return;
        }
        const fill = $('#pdf-progress-fill');
        if (fill && fraction !== null) {
          fill.style.width = `${Math.round(fraction * 100)}%`;
        }
      },
    });
    if (token !== generation || !summary) {
      return;
    }

    overlay.hidden = true;
    frame.hidden = false;
    syncWorkspaceChrome();
    syncHistoryUi();
    buildViewerThumbnails();
    await renderPdfPage();
    if (token !== generation) {
      return;
    }
    isOpeningPdf = false;
    syncWorkspaceChrome();
    setStatus(
      `Opened locally · ${summary.pageCount} ${summary.pageCount === 1 ? 'page' : 'pages'}`,
    );
    pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
  } catch (error) {
    if (token !== generation) {
      return;
    }
    isOpeningPdf = false;
    await pdfSession?.close();
    syncWorkspaceChrome();
    const message = error?.message || 'Unable to open this PDF file.';
    buildPdfStage({ errorText: message });
    setStatus(message);
  }
}

let openQueue = Promise.resolve();

function openFile(file) {
  if (!file) {
    return Promise.resolve();
  }
  const token = ++generation;
  openQueue = openQueue.catch(() => {}).then(() => runOpenFile(file, token));
  return openQueue;
}

async function runOpenFile(file, token) {
  if (token !== generation) {
    return;
  }
  if (current.kind === 'pdf' && pdfSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved PDF changes. Discard them and open the new file?',
    );
    if (!ok || token !== generation) {
      return;
    }
  }
  if (current.kind === 'image' && imageSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved image changes. Discard them and open the new file?',
    );
    if (!ok || token !== generation) {
      return;
    }
  }
  if (current.kind === 'document' && docSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved document changes. Discard them and open the new file?',
    );
    if (!ok || token !== generation) {
      return;
    }
  }
  const ext = file.name.split('.').pop().toLowerCase();
  const kind = ['csv', 'json'].includes(ext)
    ? 'text'
    : ['txt', 'md', 'markdown', 'html', 'htm', 'docx', 'doc', 'docm'].includes(ext)
      ? 'document'
      : ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)
        ? 'image'
        : ext === 'pdf'
          ? 'pdf'
          : null;

  if (!kind) {
    setStatus('Unsupported file type');
    return;
  }

  if (file.size > PDF_LIMITS.maxFileSizeBytes) {
    const limitMiB = Math.round(PDF_LIMITS.maxFileSizeBytes / (1024 * 1024));
    const message = `File exceeds the ${limitMiB} MiB limit.`;
    if (kind === 'pdf') {
      await pdfSession?.close();
      revokeObjectUrl();
      current = { kind: 'pdf', file, name: file.name, text: '' };
      syncWorkspaceChrome();
      buildPdfStage({ errorText: message });
    }
    setStatus(message);
    return;
  }

  $('#workspace').scrollIntoView({ block: 'start' });

  if (kind === 'pdf') {
    await openPdfFile(file, token);
    return;
  }

  try {
    if (kind === 'document') {
      const hadActiveDoc = Boolean(
        current.kind === 'document' && docSession?.state && !docSession?.closed,
      );
      $('#editor-viewer-body').dataset.documentReady = 'false';
      setStatus('Loading document…');
      const { docSession: session, docUI: ui } = await ensureDocumentEngine();
      if (token !== generation) {
        return;
      }
      const incomingSession = hadActiveDoc ? new session.constructor() : session;
      const res = await incomingSession.openFromFile(file);
      if (token !== generation || res.stale) {
        if (hadActiveDoc) incomingSession.close();
        return;
      }
      if (!res.ok) {
        if (hadActiveDoc) {
          incomingSession.close();
          $('#editor-viewer-body').dataset.documentReady = 'true';
        } else {
          closeDocumentMode();
          syncWorkspaceChrome();
        }
        setStatus(res.error || 'Unable to open this document');
        return;
      }
      await pdfSession?.close();
      clearPdfStageDom();
      revokeObjectUrl();
      imageController?.unmountStage();
      imageSession?.close();
      closeOcrMode();
      if (hadActiveDoc) {
        closeDocumentMode();
        docSession = incomingSession;
      }
      current = { kind: 'document', file, name: file.name, text: '' };
      ui.mount(docSession);
      syncWorkspaceChrome();
      setStatus('Opened locally');
      return;
    }
    if (kind === 'image') {
      await pdfSession?.close();
      revokeObjectUrl();
      closeDocumentMode();
      closeOcrMode();
      imageController?.unmountStage();
      current = { kind: 'image', file, name: file.name, text: '' };
      syncWorkspaceChrome();
      setStatus('Loading image…');
      const { imageSession: activeImageSession } = await ensureImageEngine();
      if (token !== generation) {
        return;
      }
      const summary = await activeImageSession.openFromFile(file);
      if (token !== generation || !summary) {
        return;
      }
      drawTextOrImage();
      setStatus(`Opened locally · ${summary.width}×${summary.height} px`);
      return;
    }
    const text = await file.text();
    if (token !== generation) {
      return;
    }
    await pdfSession?.close();
    closeDocumentMode();
    closeOcrMode();
    imageController?.unmountStage();
    imageSession?.close();
    revokeObjectUrl();
    imageRotation = 0;
    current = { kind, file, name: file.name, text };
    drawTextOrImage();
    setStatus('Opened locally');
  } catch (error) {
    if (token === generation) {
      if (kind === 'image') {
        imageSession?.close();
        syncWorkspaceChrome();
      } else if (kind === 'document') {
        closeDocumentMode();
        syncWorkspaceChrome();
        const notice = document.createElement('p');
        notice.className = 'muted';
        notice.textContent = `Unable to render document: ${error?.message || 'Unexpected error'}`;
        content.replaceChildren(notice);
      }
      setStatus(error?.message || 'Unable to read this file');
    }
  }
}

async function exportFile() {
  if (current.kind === 'text') {
    downloadBlob(
      new Blob([current.text], { type: 'text/plain;charset=utf-8' }),
      sanitizeFilename(current.name, ''),
    );
    setStatus('Text exported');
    return;
  }

  if (current.kind === 'image' && imageSession?.isLoaded) {
    try {
      await imageController.handleExport();
    } catch (error) {
      setStatus(error?.message || 'Unable to export this image');
    }
    return;
  }

  if (current.kind === 'document' && docSession?.state && docUI) {
    docUI.openExportDialog();
    return;
  }

  if (current.kind === 'ocr' && ocrSession && ocrUI) {
    await ocrUI.prepareExport();
    return;
  }

  if (current.kind === 'pdf' && pdfSession?.isLoaded) {
    try {
      if (pdfSession.hasSignedSignatures && pdfSession.canUndo) {
        const proceed = await confirmDiscardUnsaved(
          'This document contains existing cryptographic signatures. Exporting modifications may invalidate those signatures. Continue export?',
        );
        if (!proceed) {
          return;
        }
      }
      setStatus('Exporting and validating PDF…');
      const exportedBytes = await pdfSession.exportPdf();
      if (!exportedBytes) {
        setStatus('No PDF loaded');
        return;
      }
      const base = current.name.replace(/\.pdf$/i, '');
      const outName = sanitizeFilename(`${base}-edited`, '.pdf');
      downloadBlob(new Blob([exportedBytes], { type: 'application/pdf' }), outName);
      pdfSession.markExported();
      syncWorkspaceChrome();
      updatePdfControls();
      syncHistoryUi();
      setStatus(`Export initiated: ${outName} (history preserved)`);
    } catch (error) {
      setStatus(error?.message || 'Unable to export this PDF');
    }
  }
}

const input = $('#file-input');
for (const id of ['#open-file', '#browse', '#tool-card-pdf', '#tool-card-image']) {
  $(id)?.addEventListener('click', () => input.click());
}
$('#tool-card-doc')?.addEventListener('click', () => {
  $('#workspace')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  $('#doc-new')?.click();
});
$('#tool-card-ocr')?.addEventListener('click', () => {
  $('#workspace')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  $('#ocr-open-tool')?.click();
});
input.addEventListener('change', () => {
  openFile(input.files[0]);
  input.value = '';
});

$('#sample').addEventListener('click', async () => {
  if (current.kind === 'pdf' && pdfSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved PDF changes. Discard them and restore the sample document?',
    );
    if (!ok) {
      return;
    }
  }
  if (current.kind === 'image' && imageSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved image changes. Discard them and restore the sample document?',
    );
    if (!ok) {
      return;
    }
  }
  if (current.kind === 'document' && docSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved document changes. Discard them and restore the sample document?',
    );
    if (!ok) {
      return;
    }
  }
  const token = ++generation;
  await pdfSession?.close();
  closeDocumentMode();
  closeOcrMode();
  imageController?.unmountStage();
  imageSession?.close();
  if (token !== generation) {
    return;
  }
  revokeObjectUrl();
  current = { kind: 'text', name: 'Sample report.txt', text: SAMPLE_TEXT };
  drawTextOrImage();
  syncHistoryUi();
  setStatus('Sample restored');
});

$('#doc-new').addEventListener('click', async () => {
  if (current.kind === 'pdf' && pdfSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved PDF changes. Discard them and create a new document?',
    );
    if (!ok) return;
  }
  if (current.kind === 'image' && imageSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved image changes. Discard them and create a new document?',
    );
    if (!ok) return;
  }
  if (current.kind === 'document' && docSession?.hasUnsavedChanges) {
    const ok = await confirmDiscardUnsaved(
      'You have unsaved document changes. Discard them and create a new document?',
    );
    if (!ok) return;
  }
  const token = ++generation;
  await pdfSession?.close();
  clearPdfStageDom();
  imageController?.unmountStage();
  imageSession?.close();
  closeDocumentMode();
  closeOcrMode();
  if (token !== generation) return;
  revokeObjectUrl();
  current = { kind: 'document', name: 'Untitled.html', text: '' };
  setStatus('Initializing document editor…');
  const { docSession: session, docUI: ui } = await ensureDocumentEngine();
  if (token !== generation) return;
  session.createBlank({ fileName: 'Untitled.html' });
  ui.mount(session);
  syncWorkspaceChrome();
  setStatus('New document ready');
});

$('#ocr-open-tool').addEventListener('click', () => {
  openOcrMode({
    fromCurrentImage: current.kind === 'image',
    fromCurrentPdf: current.kind === 'pdf',
  });
});

$('#img-ocr-btn')?.addEventListener('click', () => {
  openOcrMode({ fromCurrentImage: true });
});

$('#select-tool').addEventListener('click', () => {
  content.querySelector('textarea, canvas, img')?.focus();
});

$('#rotate').addEventListener('click', () => {
  if (current.kind !== 'image' || !imageSession.isLoaded) {
    return;
  }
  imageSession.rotate90('right');
  imageController.scheduleRender();
  imageController.syncAllPanels();
  syncWorkspaceChrome();
  setStatus(`Rotated 90° right (${imageSession.width}×${imageSession.height})`);
});

$('#pdf-rotate-preview').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const previewAngle = pdfSession.rotatePreview(90);
  await renderPdfPage();
  pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
  setStatus(`Preview rotation: ${previewAngle}° (view only)`);
});

$('#pdf-rotate-page').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const info = pdfSession.rotateCurrentPagePermanently(90);
  syncHistoryUi();
  await renderPdfPage();
  await pdfSession.renderThumbnail(info);
  setStatus(
    `Page ${info.pageNumber} rotated to ${info.totalRotation}° (unsaved changes)`,
  );
});

$('#pdf-undo').addEventListener('click', async () => {
  const entry = await pdfSession.undo();
  if (entry) {
    await applyRestoredHistoryState(`Undid: ${entry.label}`);
  }
});

$('#pdf-redo').addEventListener('click', async () => {
  const entry = await pdfSession.redo();
  if (entry) {
    await applyRestoredHistoryState(`Redid: ${entry.label}`);
  }
});

$('#pdf-history-toggle').addEventListener('click', () => {
  const panel = $('#pdf-history-panel');
  const nextHidden = !panel.hidden;
  panel.hidden = nextHidden;
  $('#pdf-history-toggle').setAttribute('aria-expanded', String(!nextHidden));
  if (!nextHidden) {
    syncHistoryUi();
  }
});

$('#pdf-reset-original').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const ok = await confirmDiscardUnsaved(
    'Reset PDF to its original state? (This action can be undone from History.)',
  );
  if (!ok) {
    return;
  }
  pdfSession.resetToOriginal();
  await applyRestoredHistoryState('Reset to original document');
});

document.addEventListener('keydown', async (event) => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  if (document.querySelector('dialog[open]')) {
    return;
  }
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable="true"]')
  ) {
    return;
  }
  if (event.altKey) {
    return;
  }
  const key = event.key.toLowerCase();
  const hasMod = event.ctrlKey || event.metaKey;

  if (hasMod && !event.altKey) {
    if (key === 'z' && !event.shiftKey) {
      if (pdfSession.canUndo) {
        event.preventDefault();
        const entry = await pdfSession.undo();
        if (entry) {
          await applyRestoredHistoryState(`Undid: ${entry.label}`);
        }
      }
      return;
    }
    if ((key === 'y' && !event.shiftKey) || (key === 'z' && event.shiftKey)) {
      if (pdfSession.canRedo) {
        event.preventDefault();
        const entry = await pdfSession.redo();
        if (entry) {
          await applyRestoredHistoryState(`Redid: ${entry.label}`);
        }
      }
      return;
    }
    if (key === 'd' && pdfSession.editMode && pdfSession.selectedObjectId) {
      event.preventDefault();
      try {
        const dup = pdfSession.duplicateSelectedObject();
        if (dup) {
          await applyRestoredHistoryState('Duplicated object');
        }
      } catch (error) {
        setStatus(error?.message || 'Unable to duplicate object');
      }
      return;
    }
  }

  if (pdfSession.geometryMode) {
    if (event.key === 'Escape') {
      await toggleGeometryMode();
      return;
    }
  }

  if (pdfSession.customizeMode) {
    if (event.key === 'Escape') {
      await toggleCustomizeMode();
      return;
    }
  }

  if (pdfSession.annotateMode) {
    if (event.key === 'Escape') {
      if (pdfSession.annotationTool !== 'select') {
        pdfSession.setAnnotationTool('select');
        annotationUi.refresh();
        setStatus('Annotation select tool active');
      } else if (pdfSession.selectedAnnotationId) {
        pdfSession.selectAnnotation(null);
        annotationUi.refresh();
      }
      return;
    }
    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      pdfSession.selectedAnnotationId
    ) {
      event.preventDefault();
      if (pdfSession.deleteSelectedAnnotation() > 0) {
        await applyRestoredHistoryState('Deleted annotation');
      }
      return;
    }
  }

  if (!pdfSession.editMode) {
    return;
  }

  if (event.key === 'Escape') {
    if (pdfSession.activeTool !== 'select') {
      pdfSession.setActiveTool('select');
      contentEditor.refresh();
      setStatus('Select tool active');
    } else if (pdfSession.selectedObjectId) {
      pdfSession.selectObject(null);
      contentEditor.refresh();
    }
    return;
  }

  if (
    (event.key === 'Delete' || event.key === 'Backspace') &&
    pdfSession.selectedObjectId
  ) {
    event.preventDefault();
    if (pdfSession.deleteSelectedObject() > 0) {
      await applyRestoredHistoryState('Deleted object');
    }
    return;
  }

  if (
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) &&
    pdfSession.selectedObjectId
  ) {
    const obj = pdfSession.getSelectedObject();
    if (!obj) {
      return;
    }
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const patch =
      event.key === 'ArrowLeft'
        ? { x: obj.x - step }
        : event.key === 'ArrowRight'
          ? { x: obj.x + step }
          : event.key === 'ArrowUp'
            ? { y: obj.y + step }
            : { y: obj.y - step };
    pdfSession.updateContentObject(obj.id, patch, 'Move object');
    await applyRestoredHistoryState('Moved object');
  }
});

async function togglePdfToolMode({
  isActive,
  setMode,
  activeStatus,
  refreshUi,
  resetPending,
}) {
  if (current.kind !== 'pdf' || !pdfSession.isLoaded || isOpeningPdf) {
    return;
  }
  const sessionGen = pdfSession.generation;
  const statusToken = statusGeneration;
  const wasOrganizer = pdfSession.viewMode === 'organizer';
  const next = !isActive();
  setMode(next);
  syncWorkspaceChrome();
  if (next) {
    ensureThumbnailsReadyForViewer(wasOrganizer);
    await renderPdfPage();
    if (sessionGen !== pdfSession.generation) {
      return;
    }
    resetPending?.();
    refreshUi?.();
    if (statusToken === statusGeneration) {
      setStatus(activeStatus);
    }
  } else {
    resetPending?.();
    refreshUi?.();
    setStatus(`Page ${pdfSession.currentPage} of ${pdfSession.pageCount}`);
  }
}

const toggleEditMode = () =>
  togglePdfToolMode({
    isActive: () => pdfSession.editMode,
    setMode: (next) => pdfSession.setEditMode(next),
    activeStatus: 'Content editing mode',
    refreshUi: () => contentEditor.refresh(),
  });

$('#pdf-edit-toggle').addEventListener('click', toggleEditMode);
$('#pdf-mode-edit').addEventListener('click', toggleEditMode);

const toggleAnnotateMode = () =>
  togglePdfToolMode({
    isActive: () => pdfSession.annotateMode,
    setMode: (next) => pdfSession.setAnnotateMode(next),
    activeStatus: 'Annotation mode',
    refreshUi: () => annotationUi.refresh(),
  });

$('#pdf-annotate-toggle').addEventListener('click', toggleAnnotateMode);
$('#pdf-mode-annotate').addEventListener('click', toggleAnnotateMode);

const toggleGeometryMode = () =>
  togglePdfToolMode({
    isActive: () => pdfSession.geometryMode,
    setMode: (next) => pdfSession.setGeometryMode(next),
    activeStatus: 'Crop & Resize mode',
    resetPending: () => geometryUi.resetPending(),
    refreshUi: () => geometryUi.refresh(),
  });

$('#pdf-crop-toggle').addEventListener('click', toggleGeometryMode);
$('#pdf-mode-crop').addEventListener('click', toggleGeometryMode);

const toggleCustomizeMode = () =>
  togglePdfToolMode({
    isActive: () => pdfSession.customizeMode,
    setMode: (next) => pdfSession.setCustomizeMode(next),
    activeStatus: 'Customize mode',
    refreshUi: () => customizeUi.refresh(),
  });

$('#pdf-customize-toggle').addEventListener('click', toggleCustomizeMode);
$('#pdf-mode-customize').addEventListener('click', toggleCustomizeMode);

const toggleSignMode = () =>
  togglePdfToolMode({
    isActive: () => pdfSession.signMode,
    setMode: (next) => pdfSession.setSignMode(next),
    activeStatus: 'Sign & Fill mode',
    refreshUi: () => signFillUi.refresh(),
  });

$('#pdf-sign-toggle').addEventListener('click', toggleSignMode);
$('#pdf-mode-sign').addEventListener('click', toggleSignMode);
$('#pdf-ocr-toggle').addEventListener('click', () => {
  openOcrMode({ fromCurrentPdf: true });
});

$('#pdf-organize-toggle').addEventListener('click', async () => {
  if (pdfSession.viewMode === 'organizer') {
    pdfSession.setViewMode('viewer');
    syncWorkspaceChrome();
    buildViewerThumbnails();
    await renderPdfPage();
    pdfSession.renderAllThumbnails(pdfSession.generation).catch(() => {});
    setStatus(`Page ${pdfSession.currentPage} of ${pdfSession.pageCount}`);
  } else {
    await switchToOrganizer();
  }
});

$('#pdf-mode-organizer').addEventListener('click', switchToOrganizer);

$('#pdf-prev').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const nextPage = pdfSession.setPage(pdfSession.currentPage - 1);
  await renderPdfPage();
  setStatus(`Page ${nextPage} of ${pdfSession.pageCount}`);
});

$('#pdf-next').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const nextPage = pdfSession.setPage(pdfSession.currentPage + 1);
  await renderPdfPage();
  setStatus(`Page ${nextPage} of ${pdfSession.pageCount}`);
});

$('#pdf-page-input').addEventListener('change', async (event) => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  const requested = Number(event.target.value);
  if (!Number.isFinite(requested)) {
    event.target.value = String(pdfSession.currentPage);
    return;
  }
  const targetPage = pdfSession.setPage(requested);
  await renderPdfPage();
  setStatus(`Page ${targetPage} of ${pdfSession.pageCount}`);
});

$('#pdf-fit-width').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  pdfSession.setFitMode('width');
  await renderPdfPage();
  setStatus('Fit to width');
});

$('#pdf-fit-page').addEventListener('click', async () => {
  if (current.kind !== 'pdf' || !pdfSession?.isLoaded) {
    return;
  }
  pdfSession.setFitMode('page');
  await renderPdfPage();
  setStatus('Fit to page');
});

$('#zoom-in').addEventListener('click', async () => {
  if (current.kind === 'pdf' && pdfSession?.isLoaded) {
    const next = pdfSession.setCustomZoom(
      pdfSession.zoomPercent + PDF_LIMITS.zoomStepPercent,
    );
    $('#zoom-value').textContent = `${next}%`;
    await renderPdfPage();
    return;
  }
  if (current.kind === 'image' && imageSession?.isLoaded) {
    imageController.setZoomPercent(
      imageController.getZoomPercent() + IMAGE_LIMITS.zoomStepPercent,
    );
    return;
  }
  if (current.kind === 'document' && docUI) {
    docUI.adjustZoom(25);
    return;
  }
  setTextOrImageZoom(zoom + 10);
});

$('#zoom-out').addEventListener('click', async () => {
  if (current.kind === 'pdf' && pdfSession?.isLoaded) {
    const next = pdfSession.setCustomZoom(
      pdfSession.zoomPercent - PDF_LIMITS.zoomStepPercent,
    );
    $('#zoom-value').textContent = `${next}%`;
    await renderPdfPage();
    return;
  }
  if (current.kind === 'image' && imageSession?.isLoaded) {
    imageController.setZoomPercent(
      imageController.getZoomPercent() - IMAGE_LIMITS.zoomStepPercent,
    );
    return;
  }
  if (current.kind === 'document' && docUI) {
    docUI.adjustZoom(-25);
    return;
  }
  setTextOrImageZoom(zoom - 10);
});

$('#export').addEventListener('click', exportFile);

const dropZone = $('#drop-zone');
for (const eventName of ['dragenter', 'dragover']) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add('drag-over');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove('drag-over');
  });
}
dropZone.addEventListener('drop', (event) => {
  openFile(event.dataTransfer.files[0]);
});

$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  $('[data-brand]').src = `assets/brand/logo-${next}.svg`;
  $('#theme').textContent = next === 'dark' ? '☼' : '☾';
  $('#theme').setAttribute(
    'aria-label',
    `Switch to ${next === 'dark' ? 'light' : 'dark'} theme`,
  );
});

// Phase 08A — Service Worker, PWA & Offline Access
(function initMoreToolsDropdown() {
  const container = document.getElementById('more-tools');
  const trigger = document.getElementById('more-tools-btn');
  const menu = document.getElementById('more-tools-menu');
  if (!container || !trigger || !menu) return;

  let closeTimer = null;
  const items = () => Array.from(menu.querySelectorAll('[role="menuitem"]'));

  const setOpen = (open, { focusTrigger = false, focusIndex = -1 } = {}) => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      menu.hidden = false;
      requestAnimationFrame(() => {
        menu.dataset.open = 'true';
        if (focusIndex >= 0) {
          const list = items();
          list[focusIndex]?.focus();
        }
      });
    } else {
      menu.dataset.open = 'false';
      closeTimer = setTimeout(() => {
        if (menu.dataset.open !== 'true') {
          menu.hidden = true;
        }
        closeTimer = null;
      }, 170);
      if (focusTrigger) trigger.focus();
    }
  };

  trigger.addEventListener('click', () => {
    const isOpen = trigger.getAttribute('aria-expanded') === 'true';
    setOpen(!isOpen);
  });

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = items();
      setOpen(true, { focusIndex: e.key === 'ArrowUp' ? list.length - 1 : 0 });
    } else if (e.key === 'Escape' && trigger.getAttribute('aria-expanded') === 'true') {
      e.preventDefault();
      setOpen(false);
    }
  });

  menu.addEventListener('keydown', (e) => {
    const list = items();
    const idx = list.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false, { focusTrigger: true });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(idx + 1) % list.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(idx - 1 + list.length) % list.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      list[list.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (
      trigger.getAttribute('aria-expanded') === 'true' &&
      !container.contains(e.target)
    ) {
      setOpen(false);
    }
  });
})();

(async function initOfflineAccess() {
  try {
    const [
      { ConnectivityMonitor },
      { OfflineUpdateManager },
      { PwaInstallController, registerOfflineServiceWorker },
      { OfflineWorkspaceUI },
    ] = await Promise.all([
      import('./offline/connectivity.js'),
      import('./offline/update-manager.js'),
      import('./offline/registration.js'),
      import('./offline/workspace-ui.js'),
    ]);

    const hasUnsavedWork = () =>
      Boolean(
        (current.kind === 'pdf' && pdfSession?.hasUnsavedChanges) ||
        (current.kind === 'image' && imageSession?.hasUnsavedChanges) ||
        (current.kind === 'document' && docSession?.hasUnsavedChanges) ||
        (current.kind === 'ocr' && ocrSession?.hasUnsavedChanges),
      );

    let offlineUi = null;
    const connectivity = new ConnectivityMonitor({
      onChange: () => offlineUi?.refresh(),
    });
    const updateManager = new OfflineUpdateManager({
      hasUnsavedWork,
      onUpdateAvailable: () => offlineUi?.refresh(),
    });
    const installController = new PwaInstallController({
      onAvailabilityChange: () => offlineUi?.refresh(),
    });
    installController.start();

    offlineUi = new OfflineWorkspaceUI({
      dialogEl: $('#dialog-offline'),
      openBtnEl: $('#offline-open-btn'),
      connectivity,
      updateManager,
      installController,
      onStatus: (msg) => setStatus(msg),
    });
    offlineUi.init();
    await registerOfflineServiceWorker({ updateManager });
  } catch {
    // Non-fatal if offline modules fail in unsupported environments
  }
})();

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  revokeObjectUrl();
  clearPdfCanvas();
  closeDocumentMode();
  closeOcrMode();
  imageController?.unmountStage();
  imageSession?.close();
  pdfSession?.close().catch(() => {});
});

mountLaser();
drawTextOrImage();
