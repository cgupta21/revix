import { OCR_LIMITS } from './limits.js';
import { computeViewportMatrix, mapImageBoxToPdfSpace } from './pdf-coordinates.js';
import { extractNativePageText } from './pdf-text-extraction.js';
import { runOcrRecognition } from './recognition.js';
import { computeTextStats } from './results.js';

/**
 * Computes bounded PDF page rendering dimensions and scale for a target DPI.
 */
export function computePdfRenderConfig({
  pageWidthPt,
  pageHeightPt,
  dpi = OCR_LIMITS.defaultPdfDpi,
  maxPixels = OCR_LIMITS.maxPdfRenderPixels,
} = {}) {
  const safeDpi = Math.max(72, Math.min(300, Number(dpi) || OCR_LIMITS.defaultPdfDpi));
  const desiredScale = safeDpi / 72;
  const wPt = Math.max(1, Number(pageWidthPt) || 612);
  const hPt = Math.max(1, Number(pageHeightPt) || 792);
  const rawPixels = wPt * desiredScale * (hPt * desiredScale);

  let effectiveScale = desiredScale;
  let clamped = false;
  if (rawPixels > maxPixels && rawPixels > 0) {
    effectiveScale = desiredScale * Math.sqrt(maxPixels / rawPixels);
    clamped = true;
  }

  const width = Math.max(1, Math.floor(wPt * effectiveScale));
  const height = Math.max(1, Math.floor(hPt * effectiveScale));
  return {
    dpi: safeDpi,
    effectiveScale,
    clamped,
    width,
    height,
    byteLength: width * height * 4,
  };
}

/**
 * Renders a PDF.js page proxy into a bounded RGBA buffer composited over white,
 * releasing the temporary canvas immediately afterward.
 */
export async function renderPdfPageToRgba(
  pageProxy,
  { dpi = OCR_LIMITS.defaultPdfDpi, maxPixels = OCR_LIMITS.maxPdfRenderPixels } = {},
) {
  if (typeof document === 'undefined') {
    throw new Error('Canvas rendering requires a browser DOM environment.');
  }
  const baseViewport = pageProxy.getViewport({
    scale: 1,
    rotation: pageProxy.rotate || 0,
  });
  const config = computePdfRenderConfig({
    pageWidthPt: baseViewport.width,
    pageHeightPt: baseViewport.height,
    dpi,
    maxPixels,
  });
  const viewport = pageProxy.getViewport({
    scale: config.effectiveScale,
    rotation: pageProxy.rotate || 0,
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for PDF OCR rendering.');
  }

  try {
    // Composite transparent PDF backgrounds over solid white for reliable OCR
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await pageProxy.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const viewportMeta = computeViewportMatrix({
      viewBox: viewport.viewBox || [0, 0, baseViewport.width, baseViewport.height],
      scale: viewport.scale,
      rotation: viewport.rotation,
    });
    viewportMeta.transform = Array.from(viewport.transform || viewportMeta.transform);
    viewportMeta.width = canvas.width;
    viewportMeta.height = canvas.height;

    return {
      rgba: imgData.data,
      width: canvas.width,
      height: canvas.height,
      dpi: config.dpi,
      effectiveScale: config.effectiveScale,
      clamped: config.clamped,
      viewportMeta,
      byteLength: imgData.data.byteLength,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Recognizes a single PDF page using 'auto', 'native', or 'ocr' strategy.
 * Maps OCR word bounding boxes into PDF user-space coordinates and releases render buffers.
 */
export async function recognizePdfPage({
  pageProxy,
  pageNumber = 1,
  mode = 'auto',
  dpi = OCR_LIMITS.defaultPdfDpi,
  languages = ['eng'],
  psm = 'auto',
  preprocessing = {},
  region = null,
  workerManager,
  renderPageFn = renderPdfPageToRgba,
  onProgress,
} = {}) {
  if (!pageProxy) {
    return { ok: false, error: `PDF page ${pageNumber} is unavailable.` };
  }

  let nativeRes = null;
  if (mode === 'native' || mode === 'auto') {
    nativeRes = await extractNativePageText(pageProxy, { pageNumber });
    if (mode === 'native') {
      return { ok: true, pageResult: nativeRes };
    }
    if (nativeRes.classification.hasUsableText && !region) {
      return { ok: true, pageResult: nativeRes };
    }
  }

  if (!workerManager) {
    return { ok: false, error: 'OCR worker manager is not initialized.' };
  }

  let renderRes = null;
  try {
    const upscale = Math.max(
      1,
      Math.min(OCR_LIMITS.maxUpscaleFactor, Number(preprocessing?.upscale) || 1),
    );
    const maxRenderPixels = Math.max(
      100_000,
      Math.floor(OCR_LIMITS.maxPdfRenderPixels / (upscale * upscale)),
    );
    renderRes = await renderPageFn(pageProxy, {
      dpi,
      maxPixels: maxRenderPixels,
    });

    const ocrRes = await runOcrRecognition({
      rgba: renderRes.rgba,
      width: renderRes.width,
      height: renderRes.height,
      region,
      preprocessing,
      languages,
      psm,
      workerManager,
      onProgress,
    });

    const viewportMeta = renderRes.viewportMeta;
    const renderWarnings = [];
    if (renderRes.clamped) {
      renderWarnings.push(
        `Page ${pageNumber} render resolution was clamped to stay within the ${OCR_LIMITS.maxPdfRenderPixels.toLocaleString()} pixel limit.`,
      );
    }

    // Release render RGBA buffer immediately after OCR finishes
    renderRes.rgba = null;

    if (!ocrRes.ok) {
      return ocrRes;
    }

    const wordsWithPdf = ocrRes.result.words.map((w) => ({
      ...w,
      pdfBox: mapImageBoxToPdfSpace(w.bbox, viewportMeta, null),
    }));

    const linesWithPdf = ocrRes.result.lines.map((ln) => ({
      ...ln,
      pdfBox: mapImageBoxToPdfSpace(ln.bbox, viewportMeta, null),
    }));

    const text = ocrRes.result.text.trim();
    const stats = computeTextStats(text);

    return {
      ok: true,
      pageResult: {
        pageNumber,
        method: 'ocr',
        isNative: false,
        classification: nativeRes?.classification || null,
        text,
        lines: linesWithPdf,
        words: wordsWithPdf,
        paragraphs: ocrRes.result.paragraphs,
        confidence: ocrRes.result.confidence,
        lowConfidenceCount: ocrRes.result.lowConfidenceCount,
        lowConfidenceThreshold: ocrRes.result.lowConfidenceThreshold,
        languages: ocrRes.result.languages,
        psm: ocrRes.result.psm,
        dpi: renderRes.dpi,
        effectiveScale: renderRes.effectiveScale,
        sourceDimensions: { width: renderRes.width, height: renderRes.height },
        viewportMeta,
        region: region ? { ...region } : null,
        stats,
        durationMs: ocrRes.result.durationMs,
        warnings: [...renderWarnings, ...(ocrRes.result.warnings || [])],
      },
      renderByteLength: renderRes.byteLength,
    };
  } finally {
    if (renderRes) {
      renderRes.rgba = null;
    }
  }
}
