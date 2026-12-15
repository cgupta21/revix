import { applyAdjustmentsToRgba, applyFilterStackToRgba } from './adjustments.js';
import { drawStrokeOnContext } from './drawing.js';
import { IMAGE_LIMITS } from './limits.js';
import { drawObjectOnContext } from './objects.js';

export function computePreviewDimensions(
  docWidth,
  docHeight,
  maxDim = IMAGE_LIMITS.previewMaxDimension,
) {
  const w = Math.max(1, Math.round(docWidth));
  const h = Math.max(1, Math.round(docHeight));
  const largest = Math.max(w, h);
  if (largest <= maxDim) {
    return { width: w, height: h, scale: 1 };
  }
  const scale = maxDim / largest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
  };
}

export function createOffscreenSurface(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('No 2D canvas surface available in this environment.');
}

export function releaseSurface(surface) {
  if (!surface) return;
  try {
    surface.width = 0;
    surface.height = 0;
  } catch {
    // ignore
  }
}

export function renderBaseRgbaToCanvas(
  rgba,
  srcWidth,
  srcHeight,
  targetWidth,
  targetHeight,
) {
  const srcSurface = createOffscreenSurface(srcWidth, srcHeight);
  const srcCtx = srcSurface.getContext('2d');
  const imgData = srcCtx.createImageData(srcWidth, srcHeight);
  imgData.data.set(rgba);
  srcCtx.putImageData(imgData, 0, 0);

  if (srcWidth === targetWidth && srcHeight === targetHeight) {
    return srcSurface;
  }

  const dstSurface = createOffscreenSurface(targetWidth, targetHeight);
  const dstCtx = dstSurface.getContext('2d');
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(srcSurface, 0, 0, targetWidth, targetHeight);
  releaseSurface(srcSurface);
  return dstSurface;
}

export function compositeDocumentToCanvas({
  docWidth,
  docHeight,
  layers,
  adjustments,
  filters,
  assetResolver = null,
  isPreview = false,
  backgroundColor = null,
  showOriginalOnly = false,
  originalSource = null,
}) {
  const dims = isPreview
    ? computePreviewDimensions(docWidth, docHeight)
    : { width: docWidth, height: docHeight, scale: 1 };

  const outCanvas = createOffscreenSurface(dims.width, dims.height);
  const ctx = outCanvas.getContext('2d');
  ctx.clearRect(0, 0, dims.width, dims.height);

  if (backgroundColor) {
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, dims.width, dims.height);
  }

  if (showOriginalOnly && originalSource) {
    const origSurface = renderBaseRgbaToCanvas(
      originalSource.rgba,
      originalSource.width,
      originalSource.height,
      dims.width,
      dims.height,
    );
    ctx.drawImage(origSurface, 0, 0, dims.width, dims.height);
    releaseSurface(origSurface);
    return { canvas: outCanvas, ...dims };
  }

  const scale = dims.scale;

  for (const layer of layers || []) {
    if (!layer.visible || layer.opacity <= 0) {
      continue;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));

    if (
      layer.type === 'raster' &&
      layer.rasterRgba &&
      layer.rasterWidth > 0 &&
      layer.rasterHeight > 0
    ) {
      let processedRgba = layer.rasterRgba;
      let procW = layer.rasterWidth;
      let procH = layer.rasterHeight;

      // For preview, scale down before expensive adjustments/filters
      if (isPreview && scale < 1) {
        const tmpSurface = renderBaseRgbaToCanvas(
          layer.rasterRgba,
          layer.rasterWidth,
          layer.rasterHeight,
          dims.width,
          dims.height,
        );
        const tmpCtx = tmpSurface.getContext('2d');
        processedRgba = tmpCtx.getImageData(0, 0, dims.width, dims.height).data;
        procW = dims.width;
        procH = dims.height;
        releaseSurface(tmpSurface);
      }

      if (layer.isBaseSource) {
        const adjBuffer = new Uint8ClampedArray(processedRgba.length);
        applyAdjustmentsToRgba(processedRgba, adjBuffer, procW, procH, adjustments);
        processedRgba = applyFilterStackToRgba(adjBuffer, procW, procH, filters, {
          previewScale: scale,
        });
      }

      const layerSurface = renderBaseRgbaToCanvas(
        processedRgba,
        procW,
        procH,
        dims.width,
        dims.height,
      );
      ctx.drawImage(layerSurface, 0, 0, dims.width, dims.height);
      releaseSurface(layerSurface);
    } else if (layer.type === 'drawing') {
      const layerSurface = createOffscreenSurface(dims.width, dims.height);
      const layerCtx = layerSurface.getContext('2d');
      for (const stroke of layer.strokes || []) {
        drawStrokeOnContext(layerCtx, stroke, scale);
      }
      ctx.drawImage(layerSurface, 0, 0);
      releaseSurface(layerSurface);
    } else if (
      layer.type === 'text' ||
      layer.type === 'shape' ||
      layer.type === 'image-overlay'
    ) {
      for (const obj of layer.objects || []) {
        drawObjectOnContext(ctx, obj, assetResolver, scale);
      }
    }

    ctx.restore();
  }

  return { canvas: outCanvas, ...dims };
}
