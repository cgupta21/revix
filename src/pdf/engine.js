import * as pdfjsLib from 'pdfjs-dist';
import { PDF_LIMITS, hasPdfHeader, normalizeRotation, waitForPdfLoad } from './limits.js';

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = resolveLocalAssetUrl(
    'pdfjs/pdf.worker.min.mjs',
  );
}

export class PdfEngineError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'PdfEngineError';
    this.code = code;
  }
}

function resolveLocalAssetUrl(relativePath) {
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(relativePath, document.baseURI).href;
  }
  return `/${relativePath}`;
}

function isCancelledError(error) {
  return (
    error?.name === 'RenderingCancelledException' ||
    error?.name === 'AbortException' ||
    String(error?.message || '')
      .toLowerCase()
      .includes('cancelled')
  );
}

function isPasswordError(error) {
  return (
    error?.name === 'PasswordException' ||
    (typeof error?.code === 'number' && (error.code === 1 || error.code === 2))
  );
}

export function computeSafeRenderScale({
  viewportWidth,
  viewportHeight,
  desiredDpr,
  maxCanvasPixels = PDF_LIMITS.maxCanvasPixels,
  maxCanvasDimension = PDF_LIMITS.maxCanvasDimension,
}) {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    throw new PdfEngineError(
      'invalid_dimensions',
      'PDF viewport has invalid dimensions.',
    );
  }
  const safeDpr = Math.max(1, Math.min(desiredDpr || 1, PDF_LIMITS.maxDevicePixelRatio));
  const clampedDpr = Math.min(
    safeDpr,
    maxCanvasDimension / viewportWidth,
    maxCanvasDimension / viewportHeight,
    Math.sqrt(maxCanvasPixels) / Math.sqrt(viewportWidth) / Math.sqrt(viewportHeight),
  );
  return {
    dpr: clampedDpr,
    clamped: clampedDpr < safeDpr,
    pixelWidth: Math.max(
      1,
      Math.min(maxCanvasDimension, Math.floor(viewportWidth * clampedDpr)),
    ),
    pixelHeight: Math.max(
      1,
      Math.min(maxCanvasDimension, Math.floor(viewportHeight * clampedDpr)),
    ),
  };
}

export class PdfRenderEngine {
  #sources = new Map();
  #loadingTasks = new Set();
  #mainRenderTask = null;
  #activeTextLayer = null;
  #thumbnailTasks = new Map();
  #metadata = null;

  get isLoaded() {
    return this.#sources.size > 0;
  }

  get metadata() {
    return this.#metadata;
  }

  async registerSource(
    sourceId,
    inputBytes,
    { onProgress, limits = PDF_LIMITS, isPrimary = false } = {},
  ) {
    const bytes =
      inputBytes instanceof Uint8Array
        ? new Uint8Array(inputBytes)
        : new Uint8Array(inputBytes || 0);

    if (bytes.byteLength > limits.maxFileSizeBytes) {
      throw new PdfEngineError(
        'oversized',
        `File exceeds the ${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MiB limit.`,
      );
    }

    if (!hasPdfHeader(bytes)) {
      throw new PdfEngineError('invalid_header', 'Invalid PDF header.');
    }

    // Pass a separate copy so PDF.js transferring the buffer does not detach caller bytes.
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(bytes),
      cMapUrl: resolveLocalAssetUrl('pdfjs/cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: resolveLocalAssetUrl('pdfjs/standard_fonts/'),
      wasmUrl: resolveLocalAssetUrl('pdfjs/wasm/'),
      iccUrl: resolveLocalAssetUrl('pdfjs/iccs/'),
      disableAutoFetch: true,
      useSystemFonts: false,
      enableXfa: false,
      maxImageSize: limits.maxCanvasPixels,
      canvasMaxAreaInBytes: limits.maxCanvasPixels * 4,
    });
    this.#loadingTasks.add(loadingTask);

    if (typeof onProgress === 'function') {
      loadingTask.onProgress = ({ loaded, total }) => {
        const fraction = total > 0 ? Math.min(1, loaded / total) : null;
        onProgress({ loaded, total, fraction });
      };
    }

    let pdfDoc;
    try {
      pdfDoc = await waitForPdfLoad(loadingTask, limits.loadTimeoutMs);
    } catch (error) {
      this.#loadingTasks.delete(loadingTask);
      await loadingTask.destroy().catch(() => {});
      if (error instanceof PdfEngineError) throw error;
      if (isCancelledError(error)) {
        throw new PdfEngineError('cancelled', 'PDF loading was cancelled.', error);
      }
      if (isPasswordError(error)) {
        throw new PdfEngineError(
          'encrypted',
          'This PDF is encrypted or password-protected.',
          error,
        );
      }
      throw new PdfEngineError(
        'corrupted',
        'Unable to render this PDF. The file may be corrupted or unsupported.',
        error,
      );
    }

    if (!this.#loadingTasks.has(loadingTask)) {
      await loadingTask.destroy();
      throw new PdfEngineError('cancelled', 'PDF loading was superseded.');
    }
    this.#loadingTasks.delete(loadingTask);

    if (pdfDoc.numPages < 1) {
      await loadingTask.destroy();
      throw new PdfEngineError('corrupted', 'PDF contains no pages.');
    }
    if (pdfDoc.numPages > limits.maxPageCount) {
      await loadingTask.destroy();
      throw new PdfEngineError(
        'page_limit',
        `PDF exceeds the ${limits.maxPageCount}-page limit (${pdfDoc.numPages} pages).`,
      );
    }

    this.#sources.set(sourceId, { pdfDoc, loadingTask, pageCache: new Map() });

    if (isPrimary) {
      try {
        const meta = await pdfDoc.getMetadata();
        const info = meta?.info || {};
        this.#metadata = {
          title: typeof info.Title === 'string' ? info.Title.trim() : '',
          author: typeof info.Author === 'string' ? info.Author.trim() : '',
          creator: typeof info.Creator === 'string' ? info.Creator.trim() : '',
          producer: typeof info.Producer === 'string' ? info.Producer.trim() : '',
          pdfVersion:
            typeof info.PDFFormatVersion === 'string' ? info.PDFFormatVersion : '',
        };
      } catch {
        this.#metadata = {
          title: '',
          author: '',
          creator: '',
          producer: '',
          pdfVersion: '',
        };
      }
    }

    return pdfDoc.numPages;
  }

  async #getSourcePage(sourceId, pageNumber) {
    const entry = this.#sources.get(sourceId);
    if (!entry) {
      throw new PdfEngineError('not_loaded', `PDF source "${sourceId}" is not loaded.`);
    }
    if (entry.pageCache.has(pageNumber)) {
      return entry.pageCache.get(pageNumber);
    }
    const page = await entry.pdfDoc.getPage(pageNumber);
    entry.pageCache.set(pageNumber, page);
    return page;
  }

  cancelMainRender() {
    if (this.#activeTextLayer) {
      try {
        this.#activeTextLayer.cancel();
      } catch {
        // Ignore text layer cancellation errors.
      }
      this.#activeTextLayer = null;
    }
    if (this.#mainRenderTask) {
      try {
        this.#mainRenderTask.cancel();
      } catch {
        // Ignore already-completed tasks.
      }
      this.#mainRenderTask = null;
    }
  }

  cancelThumbnailRender(taskKey) {
    const task = this.#thumbnailTasks.get(taskKey);
    if (task) {
      try {
        task.cancel();
      } catch {
        // Ignore already-completed tasks.
      }
      this.#thumbnailTasks.delete(taskKey);
    }
  }

  cancelAllRenders() {
    this.cancelMainRender();
    for (const key of [...this.#thumbnailTasks.keys()]) {
      this.cancelThumbnailRender(key);
    }
  }

  #renderBlankCanvas(descriptor, canvas, { scale, previewRotation = 0, limits }) {
    const totalDelta = normalizeRotation(descriptor.rotationDelta + previewRotation);
    const swapped = totalDelta % 180 !== 0;
    const width = (swapped ? descriptor.height : descriptor.width) * scale;
    const height = (swapped ? descriptor.width : descriptor.height) * scale;
    const deviceDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const sizing = computeSafeRenderScale({
      viewportWidth: width,
      viewportHeight: height,
      desiredDpr: deviceDpr,
      maxCanvasPixels: limits.maxCanvasPixels,
    });

    canvas.width = sizing.pixelWidth;
    canvas.height = sizing.pixelHeight;
    canvas.style.width = `${Math.round(width)}px`;
    canvas.style.height = `${Math.round(height)}px`;

    const context = canvas.getContext('2d', { alpha: false });
    if (context) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }

    return {
      pageNumber: descriptor.pageNumber,
      cssWidth: Math.round(width),
      cssHeight: Math.round(height),
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
      dpr: sizing.dpr,
      clamped: sizing.clamped,
      cancelled: false,
      pageMeta: {
        pageWidth: descriptor.width,
        pageHeight: descriptor.height,
        originX: 0,
        originY: 0,
        scale,
        rotation: totalDelta,
      },
    };
  }

  async renderDescriptorPage(
    descriptor,
    canvas,
    { scale = 1, previewRotation = 0, limits = PDF_LIMITS } = {},
  ) {
    if (!descriptor) {
      throw new PdfEngineError('not_loaded', 'No page descriptor available.');
    }

    this.cancelMainRender();

    if (descriptor.kind === 'blank') {
      return this.#renderBlankCanvas(descriptor, canvas, {
        scale,
        previewRotation,
        limits,
      });
    }

    const page = await this.#getSourcePage(
      descriptor.sourceId,
      descriptor.sourcePageIndex + 1,
    );
    const totalRotation = normalizeRotation(
      page.rotate + descriptor.rotationDelta + previewRotation,
    );
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    const deviceDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const renderSizing = computeSafeRenderScale({
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      desiredDpr: deviceDpr,
      maxCanvasPixels: limits.maxCanvasPixels,
    });

    canvas.width = renderSizing.pixelWidth;
    canvas.height = renderSizing.pixelHeight;
    canvas.style.width = `${Math.round(viewport.width)}px`;
    canvas.style.height = `${Math.round(viewport.height)}px`;

    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      throw new PdfEngineError('canvas_error', 'Unable to acquire 2D canvas context.');
    }
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const transform =
      renderSizing.dpr !== 1
        ? [renderSizing.dpr, 0, 0, renderSizing.dpr, 0, 0]
        : undefined;

    const renderTask = page.render({
      canvasContext: context,
      viewport,
      transform,
    });
    this.#mainRenderTask = renderTask;

    try {
      await renderTask.promise;
      if (this.#mainRenderTask === renderTask) {
        this.#mainRenderTask = null;
      }
      const view = page.view || [0, 0, descriptor.width, descriptor.height];
      return {
        pageNumber: descriptor.pageNumber,
        cssWidth: Math.round(viewport.width),
        cssHeight: Math.round(viewport.height),
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
        dpr: renderSizing.dpr,
        clamped: renderSizing.clamped,
        cancelled: false,
        pageMeta: {
          pageWidth: view[2] - view[0],
          pageHeight: view[3] - view[1],
          originX: view[0],
          originY: view[1],
          scale,
          rotation: totalRotation,
        },
      };
    } catch (error) {
      if (this.#mainRenderTask === renderTask) {
        this.#mainRenderTask = null;
      }
      if (isCancelledError(error)) {
        return { pageNumber: descriptor.pageNumber, cancelled: true };
      }
      throw new PdfEngineError('render_error', 'Failed to render PDF page.', error);
    }
  }

  async renderDescriptorTextLayer(
    descriptor,
    container,
    { scale = 1, previewRotation = 0 } = {},
  ) {
    if (!container) {
      return { hasSelectableText: false };
    }
    if (this.#activeTextLayer) {
      try {
        this.#activeTextLayer.cancel();
      } catch {
        // Ignore already-completed text layer.
      }
      this.#activeTextLayer = null;
    }
    container.replaceChildren();

    if (!descriptor || descriptor.kind === 'blank') {
      return { hasSelectableText: false };
    }

    const page = await this.#getSourcePage(
      descriptor.sourceId,
      descriptor.sourcePageIndex + 1,
    );
    const totalRotation = normalizeRotation(
      page.rotate + descriptor.rotationDelta + previewRotation,
    );
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    const textContent = await page.getTextContent();
    const hasSelectableText = (textContent?.items || []).some(
      (item) => String(item.str || '').trim().length > 0,
    );

    if (!hasSelectableText) {
      return { hasSelectableText: false };
    }

    container.style.width = `${Math.round(viewport.width)}px`;
    container.style.height = `${Math.round(viewport.height)}px`;
    container.style.setProperty('--scale-factor', String(scale));

    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container,
      viewport,
    });
    this.#activeTextLayer = textLayer;
    try {
      await textLayer.render();
    } catch (error) {
      if (!isCancelledError(error)) {
        throw error;
      }
    } finally {
      if (this.#activeTextLayer === textLayer) {
        this.#activeTextLayer = null;
      }
    }
    return { hasSelectableText: true };
  }

  async renderDescriptorThumbnail(
    descriptor,
    canvas,
    { maxWidth = PDF_LIMITS.thumbnailMaxWidth, previewRotation = 0 } = {},
  ) {
    if (!descriptor || !canvas) {
      return { cancelled: true };
    }
    const taskKey = `${descriptor.id}:${maxWidth}`;
    this.cancelThumbnailRender(taskKey);

    if (descriptor.kind === 'blank') {
      const totalDelta = normalizeRotation(descriptor.rotationDelta + previewRotation);
      const swapped = totalDelta % 180 !== 0;
      const baseW = swapped ? descriptor.height : descriptor.width;
      const baseH = swapped ? descriptor.width : descriptor.height;
      const scale = maxWidth / Math.max(1, baseW, baseH);
      canvas.width = Math.max(1, Math.round(baseW * scale));
      canvas.height = Math.max(1, Math.round(baseH * scale));
      canvas.style.width = `${canvas.width}px`;
      canvas.style.height = `${canvas.height}px`;
      const context = canvas.getContext('2d', { alpha: false });
      if (context) {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      return { pageNumber: descriptor.pageNumber, cancelled: false };
    }

    if (!this.#sources.has(descriptor.sourceId)) {
      return { cancelled: true };
    }

    const page = await this.#getSourcePage(
      descriptor.sourceId,
      descriptor.sourcePageIndex + 1,
    );
    const totalRotation = normalizeRotation(
      page.rotate + descriptor.rotationDelta + previewRotation,
    );
    const baseViewport = page.getViewport({ scale: 1, rotation: totalRotation });
    const scale = maxWidth / Math.max(1, baseViewport.width, baseViewport.height);
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    const dpr =
      typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = `${Math.round(viewport.width)}px`;
    canvas.style.height = `${Math.round(viewport.height)}px`;

    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      return { cancelled: true };
    }
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({
      canvasContext: context,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    this.#thumbnailTasks.set(taskKey, renderTask);

    try {
      await renderTask.promise;
      if (this.#thumbnailTasks.get(taskKey) === renderTask) {
        this.#thumbnailTasks.delete(taskKey);
      }
      return { pageNumber: descriptor.pageNumber, cancelled: false };
    } catch (error) {
      if (this.#thumbnailTasks.get(taskKey) === renderTask) {
        this.#thumbnailTasks.delete(taskKey);
      }
      if (isCancelledError(error)) {
        return { pageNumber: descriptor.pageNumber, cancelled: true };
      }
      throw new PdfEngineError('render_error', 'Failed to render thumbnail.', error);
    }
  }

  async releaseUnusedSources(allowedSourceIds) {
    for (const [sourceId, entry] of [...this.#sources.entries()]) {
      if (allowedSourceIds.has(sourceId)) {
        continue;
      }
      this.#sources.delete(sourceId);
      for (const page of entry.pageCache.values()) {
        try {
          page.cleanup();
        } catch {
          // Ignore page cleanup errors.
        }
      }
      entry.pageCache.clear();
      try {
        await entry.loadingTask.destroy();
      } catch {
        // Ignore document destroy errors.
      }
    }
  }

  async destroy() {
    this.cancelAllRenders();

    for (const task of this.#loadingTasks) {
      try {
        await task.destroy();
      } catch {
        // Ignore cleanup errors on cancelled load tasks.
      }
    }
    this.#loadingTasks.clear();

    for (const entry of this.#sources.values()) {
      for (const page of entry.pageCache.values()) {
        try {
          page.cleanup();
        } catch {
          // Ignore page cleanup errors.
        }
      }
      entry.pageCache.clear();
      try {
        await entry.loadingTask.destroy();
      } catch {
        // Ignore document destroy errors.
      }
    }
    this.#sources.clear();
    this.#metadata = null;
  }
}
