import { ADJUSTMENT_BOUNDS, DEFAULT_ADJUSTMENTS } from './adjustments.js';
import { appendStrokePoint, createStroke, drawStrokeOnContext } from './drawing.js';
import { EXPORT_STATES, ImageExportController } from './export-state.js';
import { defaultExportStem, exportImageDocument } from './export.js';
import {
  clampCropRect,
  clientToDocumentPoint,
  computeCropHandles,
  computeFitZoomPercent,
  computeResizeDimensions,
  resolveAspectRatio,
} from './geometry.js';
import {
  IMAGE_LIMITS,
  formatBytes,
  validateImageDimensions,
  validateImageInput,
} from './limits.js';
import { LOCAL_FONT_FAMILIES, hitTestObject } from './objects.js';
import { compositeDocumentToCanvas, releaseSurface } from './renderer.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function createImageWorkspaceController({
  session,
  getContentEl,
  getScrollEl,
  setStatus,
  syncChrome,
  downloadBlob,
  onUnsavedChange,
}) {
  let activeTool = 'select';
  let activeTab = 'geometry';
  let zoomPercent = 100;
  let panOffset = { x: 0, y: 0 };
  let isComparing = false;
  let cropRect = null;
  let cropPreset = 'free';
  let customAspectRatio = '1.5';
  let drawSettings = { tool: 'brush', color: '#ffc93c', width: 6, opacity: 1 };
  let shapeKind = 'rect';
  let activeStroke = null;
  let freeformPoints = [];
  let marqueeStart = null;
  let dragState = null;
  let stageCanvas = null;
  let overlaySvg = null;
  let renderPending = false;
  let resizeChangedField = 'width';
  let resizeMode = 'scale';
  let resizeUnit = 'pixels';
  const exportState = new ImageExportController();

  const $ = (sel) => document.querySelector(sel);

  function getZoomPercent() {
    return zoomPercent;
  }

  function setZoomPercent(next) {
    zoomPercent = Math.max(
      IMAGE_LIMITS.minZoomPercent,
      Math.min(IMAGE_LIMITS.maxZoomPercent, Math.round(next)),
    );
    applyCanvasZoom();
    const zoomOut = $('#zoom-out');
    const zoomIn = $('#zoom-in');
    const zoomVal = $('#zoom-value');
    if (zoomVal) zoomVal.textContent = `${zoomPercent}%`;
    if (zoomOut) zoomOut.disabled = zoomPercent <= IMAGE_LIMITS.minZoomPercent;
    if (zoomIn) zoomIn.disabled = zoomPercent >= IMAGE_LIMITS.maxZoomPercent;
    renderOverlaySvg();
  }

  function fitToViewport() {
    if (!session.isLoaded) return;
    const scroll = getScrollEl();
    const pct = computeFitZoomPercent(
      session.width,
      session.height,
      scroll.clientWidth || 640,
      scroll.clientHeight || 480,
    );
    panOffset = { x: 0, y: 0 };
    setZoomPercent(pct);
    setStatus(`Fit to view (${pct}%)`);
  }

  function actualSize() {
    if (!session.isLoaded) return;
    panOffset = { x: 0, y: 0 };
    setZoomPercent(100);
    setStatus('Actual size (100%)');
  }

  function applyCanvasZoom() {
    if (!stageCanvas || !overlaySvg || !session.isLoaded) return;
    const scale = zoomPercent / 100;
    const dispW = Math.max(1, Math.round(session.width * scale));
    const dispH = Math.max(1, Math.round(session.height * scale));
    stageCanvas.style.width = `${dispW}px`;
    stageCanvas.style.height = `${dispH}px`;
    overlaySvg.style.width = `${dispW}px`;
    overlaySvg.style.height = `${dispH}px`;
    overlaySvg.setAttribute('viewBox', `0 0 ${session.width} ${session.height}`);
    const wrap = stageCanvas.parentElement;
    if (wrap) {
      wrap.style.transform = `translate(${panOffset.x}px, ${panOffset.y}px)`;
    }
  }

  function mountStage() {
    const content = getContentEl();
    content.replaceChildren();
    content.style.zoom = '';

    const wrap = document.createElement('div');
    wrap.className = 'image-stage-wrap image-stage-checker';
    wrap.id = 'image-stage-wrap';

    stageCanvas = document.createElement('canvas');
    stageCanvas.id = 'image-canvas';
    stageCanvas.className = 'image-canvas';
    stageCanvas.tabIndex = 0;
    stageCanvas.setAttribute('aria-label', 'Image editor canvas');

    overlaySvg = document.createElementNS(SVG_NS, 'svg');
    overlaySvg.id = 'image-overlay-svg';
    overlaySvg.classList.add('image-overlay-svg');

    wrap.append(stageCanvas, overlaySvg);
    content.append(wrap);

    bindStagePointerEvents(wrap);
    fitToViewport();
    scheduleRender();
    exportState.invalidate();
    const exportName = $('#img-export-filename');
    if (exportName) {
      exportName.value = defaultExportStem(session.fileName);
    }
    syncExportPanel();
    syncAllPanels();
  }

  function unmountStage() {
    exportState.invalidate();
    syncExportPanel();
    if (stageCanvas) {
      stageCanvas.width = 0;
      stageCanvas.height = 0;
      stageCanvas = null;
    }
    overlaySvg = null;
    cropRect = null;
    activeStroke = null;
    dragState = null;
    isComparing = false;
  }

  function scheduleRender() {
    if (renderPending || !session.isLoaded || !stageCanvas) return;
    renderPending = true;
    const gen = ++session.renderGeneration;
    requestAnimationFrame(() => {
      renderPending = false;
      if (gen !== session.renderGeneration || !session.isLoaded || !stageCanvas) {
        return;
      }
      const {
        canvas: offscreen,
        width,
        height,
      } = compositeDocumentToCanvas({
        docWidth: session.width,
        docHeight: session.height,
        layers: session.layers,
        adjustments: session.adjustments,
        filters: session.filters,
        assetResolver: (id) => session.getOverlayAssetElement(id),
        isPreview: true,
        showOriginalOnly: isComparing,
        originalSource: session.originalSource,
      });
      stageCanvas.width = width;
      stageCanvas.height = height;
      const ctx = stageCanvas.getContext('2d');
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(offscreen, 0, 0);
      releaseSurface(offscreen);
      applyCanvasZoom();
      renderOverlaySvg();
    });
  }

  function renderOverlaySvg() {
    if (!overlaySvg || !session.isLoaded) return;
    overlaySvg.replaceChildren();

    // Crop overlay
    if (activeTool === 'crop' && cropRect) {
      const { x, y, width, height } = cropRect;
      const mask = document.createElementNS(SVG_NS, 'path');
      const d = `M0,0 H${session.width} V${session.height} H0 Z M${x},${y} V${y + height} H${x + width} V${y} Z`;
      mask.setAttribute('d', d);
      mask.setAttribute('fill', 'rgba(0, 0, 0, 0.55)');
      mask.setAttribute('fill-rule', 'evenodd');
      overlaySvg.append(mask);

      const rectEl = document.createElementNS(SVG_NS, 'rect');
      rectEl.setAttribute('x', String(x));
      rectEl.setAttribute('y', String(y));
      rectEl.setAttribute('width', String(width));
      rectEl.setAttribute('height', String(height));
      rectEl.setAttribute('fill', 'none');
      rectEl.setAttribute('stroke', '#ffc93c');
      rectEl.setAttribute('stroke-width', String(Math.max(1, 2 / (zoomPercent / 100))));
      rectEl.dataset.cropDrag = 'move';
      overlaySvg.append(rectEl);

      const handleSize = Math.max(6, 10 / (zoomPercent / 100));
      for (const h of computeCropHandles(cropRect)) {
        const handle = document.createElementNS(SVG_NS, 'rect');
        handle.setAttribute('x', String(h.x - handleSize / 2));
        handle.setAttribute('y', String(h.y - handleSize / 2));
        handle.setAttribute('width', String(handleSize));
        handle.setAttribute('height', String(handleSize));
        handle.setAttribute('fill', '#ffc93c');
        handle.setAttribute('stroke', '#1c1d18');
        handle.setAttribute(
          'stroke-width',
          String(Math.max(1, 1.5 / (zoomPercent / 100))),
        );
        handle.dataset.cropHandle = h.id;
        overlaySvg.append(handle);
      }
    }

    // Selection mask overlay
    if (session.selectionMask) {
      const m = session.selectionMask;
      const selEl = document.createElementNS(SVG_NS, 'rect');
      selEl.setAttribute('x', String(m.x));
      selEl.setAttribute('y', String(m.y));
      selEl.setAttribute('width', String(m.width));
      selEl.setAttribute('height', String(m.height));
      selEl.setAttribute('fill', 'rgba(255, 201, 60, 0.14)');
      selEl.setAttribute('stroke', '#ffc93c');
      selEl.setAttribute('stroke-dasharray', '6 4');
      selEl.setAttribute('stroke-width', String(Math.max(1, 2 / (zoomPercent / 100))));
      overlaySvg.append(selEl);
    }

    // Freeform lasso preview
    if (freeformPoints.length > 1) {
      const poly = document.createElementNS(SVG_NS, 'polyline');
      poly.setAttribute('points', freeformPoints.map((p) => `${p.x},${p.y}`).join(' '));
      poly.setAttribute('fill', 'rgba(255, 201, 60, 0.12)');
      poly.setAttribute('stroke', '#ffc93c');
      poly.setAttribute('stroke-width', String(Math.max(1, 2 / (zoomPercent / 100))));
      overlaySvg.append(poly);
    }

    // Selected object handles
    if (session.selectedObjectId) {
      const found = session.findObjectById(session.selectedObjectId);
      if (found) {
        const obj = found.object;
        const box = document.createElementNS(SVG_NS, 'rect');
        box.setAttribute('x', String(obj.x));
        box.setAttribute('y', String(obj.y));
        box.setAttribute('width', String(obj.width));
        box.setAttribute('height', String(obj.height));
        box.setAttribute('fill', 'none');
        box.setAttribute('stroke', '#ffc93c');
        box.setAttribute('stroke-width', String(Math.max(1, 2 / (zoomPercent / 100))));
        if (obj.rotation) {
          box.setAttribute(
            'transform',
            `rotate(${obj.rotation} ${obj.x + obj.width / 2} ${obj.y + obj.height / 2})`,
          );
        }
        overlaySvg.append(box);
      }
    }
  }

  function setTool(tool) {
    activeTool = tool;
    if (tool === 'crop' && session.isLoaded && !cropRect) {
      const ratio = resolveAspectRatio(
        cropPreset,
        session.originalSource?.width || session.width,
        session.originalSource?.height || session.height,
        customAspectRatio,
      );
      cropRect = clampCropRect(
        {
          x: Math.round(session.width * 0.1),
          y: Math.round(session.height * 0.1),
          width: Math.round(session.width * 0.8),
          height: Math.round(session.height * 0.8),
        },
        session.width,
        session.height,
        ratio,
      );
    }
    if (['brush', 'pencil', 'highlighter', 'eraser'].includes(tool)) {
      drawSettings.tool = tool;
      setTab('draw');
    } else if (tool === 'crop') {
      setTab('geometry');
    } else if (['select-rect', 'select-freeform'].includes(tool)) {
      setTab('selection');
    } else if (
      ['text', 'rect', 'rounded-rect', 'ellipse', 'line', 'arrow', 'overlay'].includes(
        tool,
      )
    ) {
      if (['rect', 'rounded-rect', 'ellipse', 'line', 'arrow'].includes(tool)) {
        shapeKind = tool;
      }
      setTab('objects');
    }

    for (const btn of document.querySelectorAll('[data-img-tool]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.imgTool === tool));
    }
    syncCropInputs();
    renderOverlaySvg();
  }

  function setTab(tab) {
    activeTab = tab;
    for (const btn of document.querySelectorAll('[data-img-tab]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.imgTab === tab));
    }
    for (const panel of document.querySelectorAll('[data-img-panel]')) {
      panel.hidden = panel.dataset.imgPanel !== tab;
    }
  }

  function bindStagePointerEvents(wrap) {
    wrap.addEventListener('pointerdown', (e) => {
      if (!session.isLoaded || isComparing) return;
      const rect = stageCanvas.getBoundingClientRect();
      const pt = clientToDocumentPoint(e.clientX, e.clientY, rect, zoomPercent);

      if (activeTool === 'pan') {
        dragState = {
          kind: 'pan',
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: panOffset.x,
          origY: panOffset.y,
        };
        wrap.setPointerCapture?.(e.pointerId);
        return;
      }

      if (activeTool === 'crop' && cropRect) {
        const handle = e.target?.dataset?.cropHandle;
        if (handle) {
          dragState = {
            kind: 'crop-handle',
            handle,
            startPt: pt,
            origRect: { ...cropRect },
          };
          wrap.setPointerCapture?.(e.pointerId);
          return;
        }
        if (
          pt.x >= cropRect.x &&
          pt.x <= cropRect.x + cropRect.width &&
          pt.y >= cropRect.y &&
          pt.y <= cropRect.y + cropRect.height
        ) {
          dragState = { kind: 'crop-move', startPt: pt, origRect: { ...cropRect } };
          wrap.setPointerCapture?.(e.pointerId);
          return;
        }
      }

      if (['brush', 'pencil', 'highlighter', 'eraser'].includes(activeTool)) {
        try {
          activeStroke = createStroke({
            tool: activeTool,
            color: drawSettings.color,
            width: drawSettings.width,
            opacity: drawSettings.opacity,
            points: [pt],
          });
          wrap.setPointerCapture?.(e.pointerId);
        } catch (err) {
          setStatus(err.message);
        }
        return;
      }

      if (activeTool === 'select-rect') {
        marqueeStart = pt;
        dragState = { kind: 'select-rect', startPt: pt };
        wrap.setPointerCapture?.(e.pointerId);
        return;
      }

      if (activeTool === 'select-freeform') {
        freeformPoints = [pt];
        dragState = { kind: 'select-freeform' };
        wrap.setPointerCapture?.(e.pointerId);
        return;
      }

      if (activeTool === 'text') {
        try {
          session.addObject({
            type: 'text',
            x: Math.max(0, Math.round(pt.x - 60)),
            y: Math.max(0, Math.round(pt.y - 20)),
            width: 180,
            height: 44,
            text: 'New text',
          });
          setTool('select');
          onDocumentMutated('Text added');
        } catch (err) {
          setStatus(err.message);
        }
        return;
      }

      if (['rect', 'rounded-rect', 'ellipse', 'line', 'arrow'].includes(activeTool)) {
        try {
          session.addObject({
            type: 'shape',
            shapeKind: activeTool,
            x: Math.max(0, Math.round(pt.x - 60)),
            y: Math.max(0, Math.round(pt.y - 40)),
            width: 120,
            height: 80,
          });
          setTool('select');
          onDocumentMutated(`${activeTool} added`);
        } catch (err) {
          setStatus(err.message);
        }
        return;
      }

      if (activeTool === 'select') {
        // Hit-test objects top-to-bottom
        let hit = null;
        for (let i = session.layers.length - 1; i >= 0; i--) {
          const layer = session.layers[i];
          if (!layer.visible || !layer.objects?.length) continue;
          for (let j = layer.objects.length - 1; j >= 0; j--) {
            if (hitTestObject(layer.objects[j], pt.x, pt.y)) {
              hit = layer.objects[j];
              break;
            }
          }
          if (hit) break;
        }
        session.selectedObjectId = hit ? hit.id : null;
        if (hit) {
          dragState = {
            kind: 'obj-move',
            objId: hit.id,
            startPt: pt,
            origX: hit.x,
            origY: hit.y,
          };
          wrap.setPointerCapture?.(e.pointerId);
        }
        syncObjectPanel();
        renderOverlaySvg();
      }
    });

    wrap.addEventListener('pointermove', (e) => {
      if (!session.isLoaded) return;
      if (dragState?.kind === 'pan') {
        panOffset = {
          x: dragState.origX + (e.clientX - dragState.startClientX),
          y: dragState.origY + (e.clientY - dragState.startClientY),
        };
        applyCanvasZoom();
        return;
      }
      const rect = stageCanvas.getBoundingClientRect();
      const pt = clientToDocumentPoint(e.clientX, e.clientY, rect, zoomPercent);

      if (activeStroke) {
        if (appendStrokePoint(activeStroke, pt)) {
          // Live preview stroke on canvas
          const ctx = stageCanvas.getContext('2d');
          const scale = stageCanvas.width / session.width;
          drawStrokeOnContext(ctx, activeStroke, scale);
        }
        return;
      }

      if (dragState?.kind === 'crop-move') {
        const dx = Math.round(pt.x - dragState.startPt.x);
        const dy = Math.round(pt.y - dragState.startPt.y);
        cropRect = clampCropRect(
          {
            ...dragState.origRect,
            x: Math.max(
              0,
              Math.min(
                session.width - dragState.origRect.width,
                dragState.origRect.x + dx,
              ),
            ),
            y: Math.max(
              0,
              Math.min(
                session.height - dragState.origRect.height,
                dragState.origRect.y + dy,
              ),
            ),
          },
          session.width,
          session.height,
        );
        syncCropInputs();
        renderOverlaySvg();
        return;
      }

      if (dragState?.kind === 'crop-handle') {
        const dx = Math.round(pt.x - dragState.startPt.x);
        const dy = Math.round(pt.y - dragState.startPt.y);
        const o = dragState.origRect;
        const next = { ...o };
        if (dragState.handle.includes('e')) next.width = Math.max(4, o.width + dx);
        if (dragState.handle.includes('s')) next.height = Math.max(4, o.height + dy);
        if (dragState.handle.includes('w')) {
          next.x = Math.min(o.x + o.width - 4, o.x + dx);
          next.width = o.width - (next.x - o.x);
        }
        if (dragState.handle.includes('n')) {
          next.y = Math.min(o.y + o.height - 4, o.y + dy);
          next.height = o.height - (next.y - o.y);
        }
        const ratio = resolveAspectRatio(
          cropPreset,
          session.originalSource?.width || session.width,
          session.originalSource?.height || session.height,
          customAspectRatio,
        );
        cropRect = clampCropRect(
          next,
          session.width,
          session.height,
          ratio,
          dragState.handle,
        );
        syncCropInputs();
        renderOverlaySvg();
        return;
      }

      if (dragState?.kind === 'select-freeform') {
        freeformPoints.push(pt);
        renderOverlaySvg();
        return;
      }

      if (dragState?.kind === 'obj-move') {
        const dx = pt.x - dragState.startPt.x;
        const dy = pt.y - dragState.startPt.y;
        try {
          session.updateObject(
            dragState.objId,
            { x: Math.round(dragState.origX + dx), y: Math.round(dragState.origY + dy) },
            { commit: false },
          );
          scheduleRender();
        } catch {
          // locked layer
        }
      }
    });

    const endPointer = (e, cancelled) => {
      if (activeStroke) {
        const stroke = activeStroke;
        activeStroke = null;
        if (!cancelled && stroke.points.length > 0) {
          try {
            session.commitStroke(stroke);
            onDocumentMutated('Stroke committed');
          } catch (err) {
            setStatus(err.message);
            scheduleRender();
          }
        } else {
          scheduleRender();
        }
      }

      if (!cancelled && dragState?.kind === 'select-rect' && marqueeStart) {
        const rect = stageCanvas.getBoundingClientRect();
        const pt = clientToDocumentPoint(e.clientX, e.clientY, rect, zoomPercent);
        const x = Math.min(marqueeStart.x, pt.x);
        const y = Math.min(marqueeStart.y, pt.y);
        const width = Math.abs(pt.x - marqueeStart.x);
        const height = Math.abs(pt.y - marqueeStart.y);
        if (width >= 2 && height >= 2) {
          session.setSelectionRect({ x, y, width, height });
          setStatus(`Selected ${Math.round(width)}×${Math.round(height)} px`);
        }
        marqueeStart = null;
        renderOverlaySvg();
      }

      if (!cancelled && dragState?.kind === 'select-freeform') {
        if (freeformPoints.length >= 3) {
          session.setSelectionFreeform(freeformPoints);
          setStatus('Freeform selection active');
        }
        freeformPoints = [];
        renderOverlaySvg();
      }

      if (!cancelled && dragState?.kind === 'obj-move') {
        const found = session.findObjectById(dragState.objId);
        if (found) {
          try {
            session.updateObject(
              dragState.objId,
              { x: found.object.x, y: found.object.y },
              { commit: true },
            );
            onDocumentMutated('Object moved');
          } catch (err) {
            setStatus(err.message);
          }
        }
      }

      dragState = null;
    };

    wrap.addEventListener('pointerup', (e) => endPointer(e, false));
    wrap.addEventListener('pointercancel', (e) => endPointer(e, true));
  }

  function onDocumentMutated(statusMsg) {
    exportState.invalidate();
    syncExportPanel();
    scheduleRender();
    syncAllPanels();
    syncChrome();
    if (statusMsg) setStatus(statusMsg);
    if (onUnsavedChange) onUnsavedChange();
  }

  function syncCropInputs() {
    if (!cropRect) return;
    const setVal = (id, val) => {
      const el = $(id);
      if (el) el.value = String(Math.round(val));
    };
    setVal('#img-crop-x', cropRect.x);
    setVal('#img-crop-y', cropRect.y);
    setVal('#img-crop-w', cropRect.width);
    setVal('#img-crop-h', cropRect.height);
  }

  function syncAllPanels() {
    if (!session.isLoaded) return;
    const rw = $('#img-resize-w');
    const rh = $('#img-resize-h');
    if (rw && document.activeElement !== rw) rw.value = String(session.width);
    if (rh && document.activeElement !== rh) rh.value = String(session.height);

    // Adjustments
    for (const key of Object.keys(DEFAULT_ADJUSTMENTS)) {
      const slider = $(`#img-adj-${key}`);
      const num = $(`#img-adj-${key}-num`);
      if (slider) slider.value = String(session.adjustments[key]);
      if (num) num.value = String(session.adjustments[key]);
    }

    // Inspector
    const dimEl = $('#img-prop-dimensions');
    const origEl = $('#img-prop-original');
    const layerEl = $('#img-prop-layer');
    const unsavedEl = $('#img-prop-unsaved');
    if (dimEl) dimEl.textContent = `${session.width} × ${session.height} px`;
    if (origEl && session.originalSource) {
      origEl.textContent = `${session.originalSource.width} × ${session.originalSource.height} px`;
    }
    if (layerEl) layerEl.textContent = session.getActiveLayer()?.name || '—';
    if (unsavedEl) unsavedEl.textContent = session.hasUnsavedChanges ? 'Yes' : 'No';

    // History buttons
    const undoBtn = $('#img-undo');
    const redoBtn = $('#img-redo');
    if (undoBtn) undoBtn.disabled = !session.canUndo;
    if (redoBtn) redoBtn.disabled = !session.canRedo;

    renderFilterList();
    renderLayerList();
    syncObjectPanel();
  }

  function renderFilterList() {
    const list = $('#img-filter-list');
    if (!list) return;
    list.replaceChildren();
    session.filters.forEach((flt, idx) => {
      const li = document.createElement('li');
      li.className = 'img-list-row';

      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = flt.enabled;
      toggle.setAttribute('aria-label', `Enable ${flt.type}`);
      toggle.addEventListener('change', () => {
        session.toggleFilter(flt.id);
        onDocumentMutated(`${flt.type} ${flt.enabled ? 'disabled' : 'enabled'}`);
      });

      const label = document.createElement('span');
      label.textContent = flt.type;
      label.className = 'img-row-label';

      const range = document.createElement('input');
      range.type = 'range';
      range.min = flt.type === 'blur' ? '1' : '0';
      range.max = flt.type === 'blur' ? '12' : '100';
      range.value = String(flt.intensity);
      range.setAttribute('aria-label', `${flt.type} intensity`);
      range.addEventListener('input', () => {
        session.updateFilterIntensity(flt.id, Number(range.value), { commit: false });
        scheduleRender();
      });
      range.addEventListener('change', () => {
        session.updateFilterIntensity(flt.id, Number(range.value), { commit: true });
        onDocumentMutated(`${flt.type} updated`);
      });

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'subtle compact-btn';
      upBtn.textContent = '↑';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => {
        session.reorderFilter(flt.id, idx - 1);
        onDocumentMutated('Filter reordered');
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'subtle compact-btn';
      rmBtn.textContent = '×';
      rmBtn.setAttribute('aria-label', `Remove ${flt.type}`);
      rmBtn.addEventListener('click', () => {
        session.removeFilter(flt.id);
        onDocumentMutated('Filter removed');
      });

      li.append(toggle, label, range, upBtn, rmBtn);
      list.append(li);
    });
  }

  function renderLayerList() {
    const list = $('#img-layer-list');
    if (!list) return;
    list.replaceChildren();
    // Display top-to-bottom
    const reversed = session.layers.slice().reverse();
    reversed.forEach((layer) => {
      const li = document.createElement('li');
      li.className = 'img-list-row';
      if (layer.id === session.activeLayerId) {
        li.classList.add('active');
      }

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'subtle compact-btn img-layer-name';
      selectBtn.textContent = layer.name;
      selectBtn.addEventListener('click', () => {
        session.selectLayer(layer.id);
        syncAllPanels();
      });

      const visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = 'subtle compact-btn';
      visBtn.textContent = layer.visible ? '👁' : '🚫';
      visBtn.setAttribute('aria-label', `Toggle visibility ${layer.name}`);
      visBtn.addEventListener('click', () => {
        session.setLayerVisibility(layer.id, !layer.visible);
        onDocumentMutated(`Layer ${layer.visible ? 'hidden' : 'shown'}`);
      });

      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = 'subtle compact-btn';
      lockBtn.textContent = layer.locked ? '🔒' : '🔓';
      lockBtn.setAttribute('aria-label', `Toggle lock ${layer.name}`);
      lockBtn.addEventListener('click', () => {
        session.setLayerLocked(layer.id, !layer.locked);
        onDocumentMutated(`Layer ${layer.locked ? 'unlocked' : 'locked'}`);
      });

      const dupBtn = document.createElement('button');
      dupBtn.type = 'button';
      dupBtn.className = 'subtle compact-btn';
      dupBtn.textContent = '⧉';
      dupBtn.title = 'Duplicate layer';
      dupBtn.addEventListener('click', () => {
        try {
          session.duplicateLayer(layer.id);
          onDocumentMutated('Layer duplicated');
        } catch (err) {
          setStatus(err.message);
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'subtle compact-btn';
      delBtn.textContent = '×';
      delBtn.disabled = session.layers.length <= 1;
      delBtn.addEventListener('click', () => {
        try {
          session.deleteLayer(layer.id);
          onDocumentMutated('Layer deleted');
        } catch (err) {
          setStatus(err.message);
        }
      });

      li.append(selectBtn, visBtn, lockBtn, dupBtn, delBtn);
      list.append(li);
    });

    const active = session.getActiveLayer();
    const opInput = $('#img-layer-opacity');
    const renameInput = $('#img-layer-rename');
    if (active && opInput) opInput.value = String(Math.round(active.opacity * 100));
    if (active && renameInput && document.activeElement !== renameInput) {
      renameInput.value = active.name;
    }
  }

  function syncObjectPanel() {
    const propsWrap = $('#img-obj-props');
    const emptyNote = $('#img-obj-empty');
    if (!propsWrap || !emptyNote) return;
    const found = session.selectedObjectId
      ? session.findObjectById(session.selectedObjectId)
      : null;
    if (!found) {
      propsWrap.hidden = true;
      emptyNote.hidden = false;
      return;
    }
    propsWrap.hidden = false;
    emptyNote.hidden = true;
    const obj = found.object;
    const textWrap = $('#img-obj-text-wrap');
    if (textWrap) textWrap.hidden = obj.type !== 'text';
    if (obj.type === 'text') {
      if ($('#img-obj-text')) $('#img-obj-text').value = obj.text;
      if ($('#img-obj-font-size')) $('#img-obj-font-size').value = String(obj.fontSize);
      if ($('#img-obj-font')) $('#img-obj-font').value = obj.fontFamily;
      if ($('#img-obj-color')) $('#img-obj-color').value = obj.color;
    }
    if ($('#img-obj-opacity'))
      $('#img-obj-opacity').value = String(Math.round(obj.opacity * 100));
    if ($('#img-obj-rotation'))
      $('#img-obj-rotation').value = String(Math.round(obj.rotation));
  }

  function syncExportPanel() {
    const panel = $('#img-export-ready-panel');
    const stateLabel = $('#img-export-state-label');
    const metaEl = $('#img-export-meta');
    const dlLink = $('#img-export-download');
    if (!panel || !stateLabel || !metaEl || !dlLink) return;

    const st = exportState.state;
    if (st === EXPORT_STATES.IDLE || st === EXPORT_STATES.CANCELLED) {
      panel.hidden = true;
      dlLink.hidden = true;
      dlLink.removeAttribute('href');
      dlLink.removeAttribute('download');
      return;
    }

    panel.hidden = false;
    panel.dataset.exportState = st;

    if (st === EXPORT_STATES.PREPARING) {
      stateLabel.textContent = 'Preparing image…';
      metaEl.textContent = 'Encoding and validating output locally.';
      dlLink.hidden = true;
      dlLink.removeAttribute('href');
    } else if (st === EXPORT_STATES.FAILED) {
      stateLabel.textContent = 'Export preparation failed';
      metaEl.textContent = exportState.error || 'Unable to prepare image export.';
      dlLink.hidden = true;
      dlLink.removeAttribute('href');
    } else if (exportState.isReady && exportState.prepared) {
      const p = exportState.prepared;
      stateLabel.textContent =
        st === EXPORT_STATES.DOWNLOAD_INITIATED
          ? 'Download started'
          : 'Image ready to download';
      metaEl.textContent = `${p.filename} · ${p.format} · ${p.width}×${p.height} · ${formatBytes(p.sizeBytes)}`;
      dlLink.href = exportState.objectUrl;
      dlLink.download = p.filename;
      dlLink.hidden = false;
    }
  }

  async function handleExport() {
    if (!session.isLoaded || exportState.isPreparing) return;
    setTab('export');
    const format = $('#img-export-format')?.value || 'png';
    const quality = (Number($('#img-export-quality')?.value || 92) || 92) / 100;
    const widthVal = Number($('#img-export-w')?.value || 0);
    const heightVal = Number($('#img-export-h')?.value || 0);
    const bgColor = $('#img-export-bg')?.value || '#ffffff';
    const customName = $('#img-export-filename')?.value || '';
    const imgBtn = $('#img-export-btn');
    const globalBtn = $('#export');

    const token = exportState.beginPrepare(session);
    syncExportPanel();
    if (imgBtn) imgBtn.disabled = true;
    if (globalBtn) globalBtn.disabled = true;
    setStatus(`Preparing ${format.toUpperCase()}…`);
    try {
      const result = await exportImageDocument(session, {
        format,
        quality,
        width: widthVal > 0 ? widthVal : session.width,
        height: heightVal > 0 ? heightVal : session.height,
        backgroundColor: bgColor,
        filename: customName,
        sourceFileName: session.fileName,
        forceWebpFallback: Boolean(globalThis.__REVIX_FORCE_WEBP_FALLBACK__),
      });
      const accepted = exportState.completePrepare({ ...token, session, result });
      syncExportPanel();
      if (accepted) {
        setStatus('Image ready to download');
      }
    } catch (err) {
      const msg = err?.message || `Failed to prepare ${format.toUpperCase()}.`;
      exportState.failPrepare({ exportGen: token.exportGen, error: err });
      syncExportPanel();
      setStatus(`Export failed (${format.toUpperCase()}): ${msg}`);
    } finally {
      if (imgBtn) imgBtn.disabled = false;
      if (globalBtn) globalBtn.disabled = !session.isLoaded;
    }
  }

  function bindStaticControls() {
    for (const btn of document.querySelectorAll('[data-img-tool]')) {
      btn.addEventListener('click', () => setTool(btn.dataset.imgTool));
    }
    for (const btn of document.querySelectorAll('[data-img-tab]')) {
      btn.addEventListener('click', () => setTab(btn.dataset.imgTab));
    }

    $('#img-undo')?.addEventListener('click', () => {
      if (session.undo()) onDocumentMutated('Undo');
    });
    $('#img-redo')?.addEventListener('click', () => {
      if (session.redo()) onDocumentMutated('Redo');
    });
    $('#img-rotate-left')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.rotate90('left');
      onDocumentMutated('Rotated 90° left');
    });
    $('#img-rotate-right')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.rotate90('right');
      onDocumentMutated('Rotated 90° right');
    });
    $('#img-flip-h')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.flip('horizontal');
      onDocumentMutated('Flipped horizontal');
    });
    $('#img-flip-v')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.flip('vertical');
      onDocumentMutated('Flipped vertical');
    });
    $('#img-fit')?.addEventListener('click', fitToViewport);
    $('#img-actual')?.addEventListener('click', actualSize);
    $('#img-compare')?.addEventListener('click', () => {
      isComparing = !isComparing;
      $('#img-compare')?.setAttribute('aria-pressed', String(isComparing));
      scheduleRender();
      setStatus(isComparing ? 'Showing original' : 'Showing edited');
    });
    $('#img-reset')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.resetDocument();
      cropRect = null;
      onDocumentMutated('Image reset to original');
    });

    // Crop controls
    $('#img-crop-preset')?.addEventListener('change', (e) => {
      cropPreset = e.target.value;
      const customEl = $('#img-crop-custom');
      if (customEl) customEl.hidden = cropPreset !== 'custom';
      if (cropRect && session.isLoaded) {
        const ratio = resolveAspectRatio(
          cropPreset,
          session.originalSource?.width || session.width,
          session.originalSource?.height || session.height,
          customAspectRatio,
        );
        cropRect = clampCropRect(cropRect, session.width, session.height, ratio);
        syncCropInputs();
        renderOverlaySvg();
      }
    });
    $('#img-crop-custom')?.addEventListener('input', (e) => {
      customAspectRatio = e.target.value;
    });
    for (const field of ['x', 'y', 'w', 'h']) {
      $(`#img-crop-${field}`)?.addEventListener('change', () => {
        if (!session.isLoaded) return;
        cropRect = clampCropRect(
          {
            x: Number($('#img-crop-x').value),
            y: Number($('#img-crop-y').value),
            width: Number($('#img-crop-w').value),
            height: Number($('#img-crop-h').value),
          },
          session.width,
          session.height,
        );
        syncCropInputs();
        renderOverlaySvg();
      });
    }
    $('#img-crop-apply')?.addEventListener('click', () => {
      if (!session.isLoaded || !cropRect) return;
      try {
        session.crop(cropRect);
        cropRect = null;
        setTool('select');
        onDocumentMutated(`Cropped to ${session.width}×${session.height}`);
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-crop-cancel')?.addEventListener('click', () => {
      cropRect = null;
      setTool('select');
    });

    // Resize controls
    $('#img-resize-mode')?.addEventListener('change', (e) => {
      resizeMode = e.target.value;
    });
    $('#img-resize-unit')?.addEventListener('change', (e) => {
      resizeUnit = e.target.value;
      const pxWrap = $('#img-resize-px-wrap');
      const pctWrap = $('#img-resize-pct-wrap');
      if (pxWrap) pxWrap.hidden = resizeUnit !== 'pixels';
      if (pctWrap) pctWrap.hidden = resizeUnit !== 'percent';
    });
    $('#img-resize-w')?.addEventListener('input', () => {
      resizeChangedField = 'width';
    });
    $('#img-resize-h')?.addEventListener('input', () => {
      resizeChangedField = 'height';
    });
    $('#img-resize-apply')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      const lockAspect = $('#img-resize-lock')?.checked ?? true;
      const res = computeResizeDimensions({
        currentWidth: session.width,
        currentHeight: session.height,
        unit: resizeUnit,
        width: Number($('#img-resize-w')?.value),
        height: Number($('#img-resize-h')?.value),
        percent: Number($('#img-resize-pct')?.value),
        lockAspect,
        changedField: resizeChangedField,
      });
      if (!res.valid) {
        setStatus(res.error);
        return;
      }
      try {
        session.resize({ width: res.width, height: res.height, mode: resizeMode });
        onDocumentMutated(`Resized to ${res.width}×${res.height}`);
      } catch (err) {
        setStatus(err.message);
      }
    });

    // Arbitrary rotate
    $('#img-rotate-arb-apply')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      const deg = Number($('#img-rotate-arb')?.value || 0);
      try {
        if (session.rotateArbitrary(deg)) {
          onDocumentMutated(`Rotated ${deg}°`);
        }
      } catch (err) {
        setStatus(err.message);
      }
    });

    // Adjustments
    for (const key of Object.keys(ADJUSTMENT_BOUNDS)) {
      const slider = $(`#img-adj-${key}`);
      const num = $(`#img-adj-${key}-num`);
      const onInput = (val) => {
        if (!session.isLoaded) return;
        session.setAdjustments({ [key]: Number(val) }, { commit: false });
        if (slider) slider.value = String(session.adjustments[key]);
        if (num) num.value = String(session.adjustments[key]);
        scheduleRender();
      };
      const onCommit = (val) => {
        if (!session.isLoaded) return;
        session.setAdjustments(
          { [key]: Number(val) },
          { commit: true, label: `Adjust ${key}` },
        );
        onDocumentMutated();
      };
      slider?.addEventListener('input', () => onInput(slider.value));
      slider?.addEventListener('change', () => onCommit(slider.value));
      num?.addEventListener('change', () => onCommit(num.value));
    }
    $('#img-adj-reset')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.resetAdjustments();
      onDocumentMutated('Adjustments reset');
    });

    // Filters
    for (const btn of document.querySelectorAll('[data-img-add-filter]')) {
      btn.addEventListener('click', () => {
        if (!session.isLoaded) return;
        session.addFilter(btn.dataset.imgAddFilter);
        onDocumentMutated(`Added ${btn.dataset.imgAddFilter} filter`);
      });
    }

    // Drawing
    $('#img-draw-color')?.addEventListener('input', (e) => {
      drawSettings.color = e.target.value;
    });
    $('#img-draw-width')?.addEventListener('input', (e) => {
      drawSettings.width = Number(e.target.value) || 6;
    });
    $('#img-draw-opacity')?.addEventListener('input', (e) => {
      drawSettings.opacity = (Number(e.target.value) || 100) / 100;
    });

    // Objects
    $('#img-add-text-btn')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      try {
        session.addObject({
          type: 'text',
          x: Math.round(session.width * 0.25),
          y: Math.round(session.height * 0.25),
          width: 200,
          height: 48,
          text: 'REVIX',
          fontFamily: LOCAL_FONT_FAMILIES[0],
        });
        onDocumentMutated('Text added');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-add-shape-btn')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      const kind = $('#img-shape-kind')?.value || shapeKind;
      try {
        session.addObject({
          type: 'shape',
          shapeKind: kind,
          x: Math.round(session.width * 0.3),
          y: Math.round(session.height * 0.3),
          width: 140,
          height: 90,
        });
        onDocumentMutated(`Shape (${kind}) added`);
      } catch (err) {
        setStatus(err.message);
      }
    });

    const overlayInput = $('#img-overlay-input');
    $('#img-add-overlay-btn')?.addEventListener('click', () => overlayInput?.click());
    overlayInput?.addEventListener('change', async () => {
      const file = overlayInput.files?.[0];
      overlayInput.value = '';
      if (!file || !session.isLoaded) return;
      const generation = session.generation;
      let url;
      try {
        if (file.size > IMAGE_LIMITS.maxOverlayAssetBytes)
          throw new Error('Overlay image exceeds the file size limit.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const check = validateImageInput({
          bytes,
          fileName: file.name,
          declaredMime: file.type,
        });
        if (!check.valid) {
          setStatus(check.error);
          return;
        }
        url = URL.createObjectURL(new Blob([bytes], { type: check.mime }));
        const img = new Image();
        img.src = url;
        await img.decode();
        if (generation !== session.generation || !session.isLoaded) return;
        const dimensions = validateImageDimensions(img.naturalWidth, img.naturalHeight);
        if (!dimensions.valid) throw new Error(dimensions.error);
        const assetId = session.registerOverlayAsset({
          bytes,
          element: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
        });
        const w = Math.min(img.naturalWidth, Math.round(session.width * 0.5));
        const h = Math.round((w / img.naturalWidth) * img.naturalHeight);
        session.addObject({
          type: 'image-overlay',
          assetId,
          x: 24,
          y: 24,
          width: w,
          height: h,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        });
        onDocumentMutated('Image overlay added');
      } catch (err) {
        setStatus(err.message || 'Unable to load overlay image');
      } finally {
        if (url) URL.revokeObjectURL(url);
      }
    });

    $('#img-obj-text')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, { text: e.target.value });
        onDocumentMutated('Text updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-font-size')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, {
          fontSize: Number(e.target.value),
        });
        onDocumentMutated('Font size updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-font')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, { fontFamily: e.target.value });
        onDocumentMutated('Font updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-color')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, { color: e.target.value });
        onDocumentMutated('Color updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-opacity')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, {
          opacity: Number(e.target.value) / 100,
        });
        onDocumentMutated('Opacity updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-rotation')?.addEventListener('change', (e) => {
      if (!session.selectedObjectId) return;
      try {
        session.updateObject(session.selectedObjectId, {
          rotation: Number(e.target.value),
        });
        onDocumentMutated('Rotation updated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-duplicate')?.addEventListener('click', () => {
      if (!session.selectedObjectId) return;
      try {
        session.duplicateObject(session.selectedObjectId);
        onDocumentMutated('Object duplicated');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-obj-delete')?.addEventListener('click', () => {
      if (!session.selectedObjectId) return;
      try {
        session.deleteObject(session.selectedObjectId);
        onDocumentMutated('Object deleted');
      } catch (err) {
        setStatus(err.message);
      }
    });

    // Layers
    $('#img-layer-add-draw')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      try {
        session.addLayer({ type: 'drawing' });
        onDocumentMutated('Drawing layer added');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-layer-add-raster')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      try {
        session.addLayer({ type: 'raster' });
        onDocumentMutated('Raster layer added');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-layer-rename-btn')?.addEventListener('click', () => {
      const active = session.getActiveLayer();
      const val = $('#img-layer-rename')?.value;
      if (!active || !val) return;
      try {
        session.renameLayer(active.id, val);
        onDocumentMutated('Layer renamed');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-layer-opacity')?.addEventListener('change', (e) => {
      const active = session.getActiveLayer();
      if (!active) return;
      session.setLayerOpacity(active.id, Number(e.target.value) / 100);
      onDocumentMutated('Layer opacity updated');
    });

    // Selection
    $('#img-sel-invert')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      session.invertSelection();
      renderOverlaySvg();
      setStatus('Selection inverted');
    });
    $('#img-sel-clear')?.addEventListener('click', () => {
      session.clearSelection();
      renderOverlaySvg();
      setStatus('Selection cleared');
    });
    $('#img-sel-delete')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      try {
        session.deleteSelectedPixels();
        onDocumentMutated('Selected pixels deleted');
      } catch (err) {
        setStatus(err.message);
      }
    });
    $('#img-sel-copy')?.addEventListener('click', () => {
      if (!session.isLoaded) return;
      try {
        session.copySelectionToNewLayer();
        onDocumentMutated('Selection copied to new layer');
      } catch (err) {
        setStatus(err.message);
      }
    });

    // Export
    $('#img-export-format')?.addEventListener('change', (e) => {
      if (e.target.value === 'webp') {
        import('./webp-fallback.js').then((m) => m.preloadWebpFallback()).catch(() => {});
      }
    });
    for (const id of [
      '#img-export-filename',
      '#img-export-format',
      '#img-export-quality',
      '#img-export-w',
      '#img-export-h',
      '#img-export-bg',
    ]) {
      $(id)?.addEventListener('change', () => {
        if (exportState.state !== EXPORT_STATES.IDLE) {
          exportState.invalidate();
          syncExportPanel();
        }
      });
    }
    $('#img-export-format')?.addEventListener('change', (e) => {
      if (e.target.value === 'webp') {
        import('./webp-fallback.js').then((m) => m.preloadWebpFallback()).catch(() => {});
      }
    });
    $('#img-export-btn')?.addEventListener('click', () => {
      handleExport().catch((err) => setStatus(err.message || 'Image export failed'));
    });
    $('#img-export-download')?.addEventListener('click', () => {
      if (exportState.markDownloadInitiated(session)) {
        syncExportPanel();
        syncAllPanels();
        syncChrome();
        setStatus(`Download started: ${exportState.prepared.filename}`);
      }
    });
    $('#img-export-cancel')?.addEventListener('click', () => {
      exportState.cancel();
      syncExportPanel();
      setStatus('Export cancelled');
    });
  }

  bindStaticControls();

  return {
    mountStage,
    unmountStage,
    scheduleRender,
    syncAllPanels,
    getZoomPercent,
    setZoomPercent,
    fitToViewport,
    actualSize,
    handleExport,
    setTool,
  };
}
