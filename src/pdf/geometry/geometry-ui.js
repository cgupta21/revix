import { computeCropBoxFromMargins, computeMarginsFromCropBox } from './boxes.js';
import { SvgCropOverlay } from './crop-overlay.js';
import {
  GEOMETRY_LIMITS,
  convertFromPoints,
  convertToPoints,
  resolvePresetDimensions,
} from './limits.js';

export function createGeometryController({
  $,
  pdfSession,
  setStatus,
  onMutated,
  onCancelMode,
}) {
  let currentPageMeta = null;
  let currentCssWidth = 0;
  let currentCssHeight = 0;
  let pendingCropBox = null;
  let unit = 'pt';
  let showGuides = true;
  let lockCropAspect = false;
  let selectedAlignment = 'center';

  const cropOverlay = new SvgCropOverlay({
    onPreviewCrop: (nextBox) => {
      pendingCropBox = nextBox;
      renderOverlay();
      syncMarginInputs();
    },
    onCommitCropPreview: (nextBox) => {
      pendingCropBox = nextBox;
      renderOverlay();
      syncMarginInputs();
    },
  });

  function getBoundsBox() {
    const desc = pdfSession.getCurrentPageDescriptor();
    return desc?.mediaBox || { x: 0, y: 0, width: 612, height: 792 };
  }

  function ensurePendingCrop() {
    const desc = pdfSession.getCurrentPageDescriptor();
    if (!desc) {
      pendingCropBox = null;
      return null;
    }
    if (!pendingCropBox) {
      pendingCropBox = { ...(desc.cropBox || desc.mediaBox) };
    }
    return pendingCropBox;
  }

  function renderOverlay() {
    if (!pdfSession.isLoaded) {
      return;
    }
    const active = pdfSession.geometryMode;
    const bounds = getBoundsBox();
    if (active) {
      ensurePendingCrop();
    }
    cropOverlay.render({
      active,
      boundsBox: bounds,
      cropBox: pendingCropBox,
      pageMeta: currentPageMeta,
      cssWidth: currentCssWidth,
      cssHeight: currentCssHeight,
      showGuides,
      lockAspect: lockCropAspect,
    });
  }

  function syncMarginInputs() {
    const desc = pdfSession.getCurrentPageDescriptor();
    if (!desc) {
      return;
    }
    const bounds = getBoundsBox();
    const crop = ensurePendingCrop();
    if (!crop) {
      return;
    }
    const margins = computeMarginsFromCropBox(bounds, crop);
    $('#crop-top').value = String(convertFromPoints(margins.top, unit));
    $('#crop-right').value = String(convertFromPoints(margins.right, unit));
    $('#crop-bottom').value = String(convertFromPoints(margins.bottom, unit));
    $('#crop-left').value = String(convertFromPoints(margins.left, unit));

    const origW = convertFromPoints(desc.originalCropBox?.width || desc.width, unit);
    const origH = convertFromPoints(desc.originalCropBox?.height || desc.height, unit);
    const resW = convertFromPoints(crop.width, unit);
    const resH = convertFromPoints(crop.height, unit);
    $('#geom-orig-dims').textContent = `${origW} × ${origH} ${unit}`;
    $('#geom-crop-dims').textContent = `${resW} × ${resH} ${unit}`;

    const warn = $('#geom-warning');
    if (desc.unsupportedStructures?.length > 0) {
      warn.textContent =
        `Page contains ${desc.unsupportedStructures.join(', ')} structures; ` +
        'their coordinates are not transformed on resize.';
      warn.hidden = false;
    } else {
      warn.hidden = true;
    }
  }

  function syncResizeInputs() {
    const desc = pdfSession.getCurrentPageDescriptor();
    if (!desc) {
      return;
    }
    const preset = $('#resize-preset').value;
    const orientation = $('#resize-orientation').value;
    const resolved = resolvePresetDimensions(
      preset,
      orientation,
      desc.originalCropBox || desc.mediaBox,
    );
    if (resolved) {
      $('#resize-width').value = String(convertFromPoints(resolved.width, unit));
      $('#resize-height').value = String(convertFromPoints(resolved.height, unit));
    }
    const mode = $('#resize-scaling').value;
    const scaleWarn = $('#resize-scaling-note');
    if (mode === 'fill') {
      scaleWarn.textContent = 'Fill scales proportionally and may clip edge content.';
      scaleWarn.hidden = false;
    } else if (mode === 'stretch') {
      scaleWarn.textContent =
        'Stretch applies non-uniform scaling and may distort content.';
      scaleWarn.hidden = false;
    } else {
      scaleWarn.hidden = true;
    }
  }

  function syncAlignmentButtons() {
    for (const btn of document.querySelectorAll('[data-geom-align]')) {
      const val = btn.getAttribute('data-geom-align');
      btn.setAttribute('aria-pressed', String(val === selectedAlignment));
    }
  }

  function syncAllInputs() {
    syncMarginInputs();
    syncResizeInputs();
    syncAlignmentButtons();
  }

  function updateMarginsFromInputs() {
    const bounds = getBoundsBox();
    try {
      const next = computeCropBoxFromMargins(bounds, {
        top: convertToPoints($('#crop-top').value, unit),
        right: convertToPoints($('#crop-right').value, unit),
        bottom: convertToPoints($('#crop-bottom').value, unit),
        left: convertToPoints($('#crop-left').value, unit),
      });
      pendingCropBox = next;
      renderOverlay();
      syncMarginInputs();
    } catch (error) {
      setStatus(error?.message || 'Invalid crop margins');
      syncMarginInputs();
    }
  }

  function bindEvents() {
    $('#geom-scope').addEventListener('change', () => {
      $('#geom-range').hidden = $('#geom-scope').value !== 'range';
    });

    $('#geom-unit').addEventListener('change', () => {
      unit = $('#geom-unit').value;
      syncAllInputs();
    });

    for (const id of ['#crop-top', '#crop-right', '#crop-bottom', '#crop-left']) {
      $(id).addEventListener('change', updateMarginsFromInputs);
    }

    $('#crop-guides').addEventListener('change', () => {
      showGuides = $('#crop-guides').checked;
      renderOverlay();
    });

    $('#crop-lock-aspect').addEventListener('change', () => {
      lockCropAspect = $('#crop-lock-aspect').checked;
      renderOverlay();
    });

    $('#geom-auto-crop').addEventListener('click', async () => {
      try {
        setStatus('Detecting whitespace…');
        const tolerance = Number($('#crop-tolerance').value);
        const paddingPt = convertToPoints($('#crop-padding').value, unit);
        const result = await pdfSession.detectAutoCrop({
          tolerance: Number.isFinite(tolerance)
            ? tolerance
            : GEOMETRY_LIMITS.defaultWhitespaceTolerance,
          paddingPt: Number.isFinite(paddingPt)
            ? paddingPt
            : GEOMETRY_LIMITS.defaultCropPaddingPt,
        });
        if (result.cancelled) {
          return;
        }
        if (result.isBlank || !result.cropBox) {
          setStatus('Page appears blank; automatic crop skipped.');
          return;
        }
        pendingCropBox = result.cropBox;
        renderOverlay();
        syncMarginInputs();
        setStatus('Auto-crop preview ready — click Apply crop to commit.');
      } catch (error) {
        setStatus(error?.message || 'Auto-crop detection failed');
      }
    });

    $('#geom-apply-crop').addEventListener('click', async () => {
      const cropBox = ensurePendingCrop();
      if (!cropBox) {
        return;
      }
      try {
        const pageIds = pdfSession.getTargetPageIdsForScope(
          $('#geom-scope').value,
          $('#geom-range').value,
        );
        pdfSession.applyCrop({
          pageIds,
          cropBox,
          proportional: $('#crop-proportional').checked,
        });
        pendingCropBox = null;
        await onMutated(
          pageIds.length === 1
            ? 'Applied non-destructive crop'
            : `Cropped ${pageIds.length} pages`,
        );
      } catch (error) {
        setStatus(error?.message || 'Unable to apply crop');
      }
    });

    $('#resize-preset').addEventListener('change', syncResizeInputs);
    $('#resize-orientation').addEventListener('change', syncResizeInputs);
    $('#resize-scaling').addEventListener('change', syncResizeInputs);

    $('#resize-width').addEventListener('change', () => {
      $('#resize-preset').value = 'custom';
      if ($('#resize-lock-aspect').checked) {
        const desc = pdfSession.getCurrentPageDescriptor();
        const ratio = desc.width / Math.max(1, desc.height);
        const w = Number($('#resize-width').value);
        if (Number.isFinite(w) && w > 0) {
          $('#resize-height').value = String(Math.round((w / ratio) * 100) / 100);
        }
      }
    });

    $('#resize-height').addEventListener('change', () => {
      $('#resize-preset').value = 'custom';
      if ($('#resize-lock-aspect').checked) {
        const desc = pdfSession.getCurrentPageDescriptor();
        const ratio = desc.width / Math.max(1, desc.height);
        const h = Number($('#resize-height').value);
        if (Number.isFinite(h) && h > 0) {
          $('#resize-width').value = String(Math.round(h * ratio * 100) / 100);
        }
      }
    });

    for (const btn of document.querySelectorAll('[data-geom-align]')) {
      btn.addEventListener('click', () => {
        selectedAlignment = btn.getAttribute('data-geom-align');
        syncAlignmentButtons();
      });
    }

    $('#geom-apply-resize').addEventListener('click', async () => {
      try {
        const pageIds = pdfSession.getTargetPageIdsForScope(
          $('#geom-scope').value,
          $('#geom-range').value,
        );
        const targetWidth = convertToPoints($('#resize-width').value, unit);
        const targetHeight = convertToPoints($('#resize-height').value, unit);
        pdfSession.applyResize({
          pageIds,
          targetWidth,
          targetHeight,
          scalingMode: $('#resize-scaling').value,
          alignment: selectedAlignment,
        });
        pendingCropBox = null;
        await onMutated(
          pageIds.length === 1 ? 'Resized page' : `Resized ${pageIds.length} pages`,
        );
      } catch (error) {
        setStatus(error?.message || 'Unable to resize page');
      }
    });

    $('#geom-reset').addEventListener('click', async () => {
      try {
        const pageIds = pdfSession.getTargetPageIdsForScope(
          $('#geom-scope').value,
          $('#geom-range').value,
        );
        pdfSession.resetGeometry(pageIds);
        pendingCropBox = null;
        await onMutated('Reset page geometry');
      } catch (error) {
        setStatus(error?.message || 'Unable to reset geometry');
      }
    });

    $('#geom-cancel').addEventListener('click', () => {
      pendingCropBox = null;
      onCancelMode();
    });
  }

  bindEvents();

  return {
    attachOverlay: (svgEl) => cropOverlay.attach(svgEl),
    detachOverlay: () => cropOverlay.detach(),
    setViewport: ({ pageMeta, cssWidth, cssHeight }) => {
      currentPageMeta = pageMeta;
      currentCssWidth = cssWidth;
      currentCssHeight = cssHeight;
      if (pdfSession.geometryMode) {
        renderOverlay();
        syncAllInputs();
      }
    },
    resetPending: () => {
      pendingCropBox = null;
    },
    refresh: () => {
      renderOverlay();
      syncAllInputs();
    },
    destroy: () => cropOverlay.destroy(),
  };
}
