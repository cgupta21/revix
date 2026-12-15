import { TOOL_DEFAULTS } from './limits.js';
import { SvgAnnotationLayer } from './svg-layer.js';
import { clientRectsToPdfQuads } from './text-markup.js';

const TEXT_MARKUP_TOOLS = new Set(['highlight', 'underline', 'strikethrough']);

export function createAnnotationController({
  $,
  pdfSession,
  setStatus,
  onMutated,
  onNavigateToPage,
}) {
  let currentPageMeta = null;
  let currentCssWidth = 0;
  let currentCssHeight = 0;
  let hasSelectableText = false;
  let textLayerEl = null;
  let toolStyle = { ...TOOL_DEFAULTS.pen };

  const svgLayer = new SvgAnnotationLayer({
    onSelectAnnotation: (annotationId) => {
      pdfSession.selectAnnotation(annotationId);
      renderLayer();
      syncPanels();
    },
    onCommitStroke: async ({ subtype, points }) => {
      try {
        pdfSession.addAnnotation(
          {
            type: 'ink',
            subtype,
            points,
            color: toolStyle.color,
            strokeWidth: toolStyle.strokeWidth,
            opacity: toolStyle.opacity,
          },
          `Draw ${subtype}`,
        );
        await onMutated(`Added ${subtype} stroke`);
      } catch (error) {
        setStatus(error?.message || 'Unable to save drawing stroke');
      }
    },
    onPlaceNote: async (pdfPoint) => {
      try {
        const author = $('#ann-author-input')?.value?.trim() || '';
        pdfSession.addAnnotation(
          {
            type: 'note',
            x: pdfPoint.x,
            y: pdfPoint.y,
            text: 'New note',
            author,
            color: toolStyle.color,
            opacity: 1,
            collapsed: false,
          },
          'Add sticky note',
        );
        await onMutated('Added sticky note');
        const noteInput = $('#ann-note-text');
        if (noteInput && !noteInput.closest('[hidden]')) {
          noteInput.focus();
          noteInput.select();
        }
      } catch (error) {
        setStatus(error?.message || 'Unable to add sticky note');
      }
    },
    onEraseAt: async (pdfPoint) => {
      try {
        const erased = pdfSession.eraseStrokeAt(pdfPoint, 8);
        if (erased) {
          await onMutated('Erased stroke');
        }
      } catch (error) {
        setStatus(error?.message || 'Unable to erase stroke');
      }
    },
  });

  function renderLayer() {
    if (!currentPageMeta || !pdfSession.isLoaded) {
      return;
    }
    svgLayer.render({
      annotations: pdfSession.getCurrentPageAnnotations(),
      selectedAnnotationId: pdfSession.selectedAnnotationId,
      pageMeta: currentPageMeta,
      cssWidth: currentCssWidth,
      cssHeight: currentCssHeight,
      activeTool: pdfSession.annotateMode ? pdfSession.annotationTool : 'select',
      toolStyle,
    });
    if (textLayerEl) {
      const isTextMarkup =
        pdfSession.annotateMode && TEXT_MARKUP_TOOLS.has(pdfSession.annotationTool);
      textLayerEl.classList.toggle('is-selectable', isTextMarkup);
    }
  }

  function syncToolButtons() {
    for (const btn of document.querySelectorAll('[data-ann-tool]')) {
      const tool = btn.getAttribute('data-ann-tool');
      btn.setAttribute('aria-pressed', String(tool === pdfSession.annotationTool));
    }
  }

  function syncStyleInputs() {
    $('#ann-color').value = toolStyle.color;
    $('#ann-width').value = String(toolStyle.strokeWidth);
    $('#ann-opacity').value = String(Math.round(toolStyle.opacity * 100));
    $('#ann-export-mode').value = pdfSession.annotationExportMode;
  }

  function syncSelectedAnnotationPanel() {
    const ann = pdfSession.getSelectedAnnotation();
    const propsBox = $('#ann-selected-props');
    const noteGroup = $('#ann-note-fields');
    if (!ann) {
      propsBox.hidden = true;
      return;
    }
    propsBox.hidden = false;
    $('#ann-sel-type').textContent = ann.type.toUpperCase();
    $('#ann-sel-color').value = ann.color;
    $('#ann-sel-opacity').value = String(Math.round(ann.opacity * 100));

    const isNote = ann.type === 'note';
    noteGroup.hidden = !isNote;
    if (isNote) {
      if (document.activeElement !== $('#ann-note-text')) {
        $('#ann-note-text').value = ann.text || '';
      }
      $('#ann-note-collapsed').checked = Boolean(ann.collapsed);
      $('#ann-note-meta').textContent =
        (ann.author ? `${ann.author} · ` : '') +
        new Date(ann.updatedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
    }
  }

  function syncAnnotationsList() {
    const list = $('#pdf-annotations-list');
    list.replaceChildren();
    const pageFilter = $('#ann-filter-page').value;
    const typeFilter = $('#ann-filter-type').value;
    const currentPageNum = pdfSession.currentPage;

    const items = pdfSession.getAllAnnotationsWithPageNumbers().filter((ann) => {
      if (pageFilter === 'current' && ann.pageNumber !== currentPageNum) {
        return false;
      }
      if (typeFilter !== 'all' && ann.type !== typeFilter) {
        return false;
      }
      return true;
    });

    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'layers-empty';
      empty.textContent = 'No annotations match this filter.';
      list.append(empty);
      return;
    }

    for (const ann of items) {
      const li = document.createElement('li');
      li.className = 'ann-list-item';
      if (ann.id === pdfSession.selectedAnnotationId) {
        li.classList.add('is-selected');
      }

      const navBtn = document.createElement('button');
      navBtn.type = 'button';
      navBtn.className = 'ann-nav-btn';

      const swatch = document.createElement('span');
      swatch.className = 'ann-swatch';
      swatch.style.background = ann.color;

      const label = document.createElement('span');
      label.className = 'ann-item-label';
      const detail =
        ann.type === 'note'
          ? ann.text || '(empty note)'
          : ann.textSnippet || ann.subtype || ann.type;
      label.textContent = `P${ann.pageNumber} · ${ann.type}: ${detail.slice(0, 22)}`;

      navBtn.append(swatch, label);
      navBtn.addEventListener('click', async () => {
        if (ann.pageNumber !== pdfSession.currentPage) {
          await onNavigateToPage(ann.pageNumber);
        }
        pdfSession.selectAnnotation(ann.id);
        renderLayer();
        syncPanels();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'subtle compact-btn';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', `Delete annotation on page ${ann.pageNumber}`);
      delBtn.addEventListener('click', async () => {
        pdfSession.deleteAnnotationById(ann.pageId, ann.id);
        await onMutated('Deleted annotation');
      });

      li.append(navBtn, delBtn);
      list.append(li);
    }
  }

  function syncScannedWarning() {
    const notice = $('#ann-text-notice');
    const isTextMarkup =
      pdfSession.annotateMode && TEXT_MARKUP_TOOLS.has(pdfSession.annotationTool);
    if (isTextMarkup && !hasSelectableText) {
      notice.textContent =
        'No selectable PDF text found on this page (scanned page). Use Freehand Highlight instead.';
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }
  }

  function syncPanels() {
    syncToolButtons();
    syncStyleInputs();
    syncSelectedAnnotationPanel();
    syncAnnotationsList();
    syncScannedWarning();
  }

  async function commitTextSelectionMarkup() {
    if (
      !pdfSession.annotateMode ||
      !TEXT_MARKUP_TOOLS.has(pdfSession.annotationTool) ||
      !textLayerEl ||
      !currentPageMeta
    ) {
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return;
    }
    const range = selection.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) {
      return;
    }
    const clientRects = range.getClientRects();
    const containerRect = textLayerEl.getBoundingClientRect();
    const quads = clientRectsToPdfQuads(clientRects, containerRect, currentPageMeta);
    const textSnippet = selection.toString().trim();
    selection.removeAllRanges();

    if (!quads.length) {
      return;
    }

    const type = pdfSession.annotationTool;
    try {
      pdfSession.addAnnotation(
        {
          type,
          quads,
          textSnippet,
          color: toolStyle.color,
          strokeWidth: toolStyle.strokeWidth,
          opacity: toolStyle.opacity,
        },
        `Add ${type}`,
      );
      await onMutated(`Added ${type}`);
    } catch (error) {
      setStatus(error?.message || `Unable to add ${type}`);
    }
  }

  function bindEvents() {
    for (const btn of document.querySelectorAll('[data-ann-tool]')) {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-ann-tool');
        pdfSession.setAnnotationTool(tool);
        if (TOOL_DEFAULTS[tool]) {
          toolStyle = { ...TOOL_DEFAULTS[tool] };
        }
        syncPanels();
        renderLayer();
        setStatus(`Annotation tool: ${tool}`);
      });
    }

    $('#ann-color').addEventListener('change', () => {
      toolStyle.color = $('#ann-color').value;
      renderLayer();
    });
    $('#ann-width').addEventListener('change', () => {
      toolStyle.strokeWidth = Number($('#ann-width').value) || 2;
      renderLayer();
    });
    $('#ann-opacity').addEventListener('change', () => {
      toolStyle.opacity = Math.max(
        0.05,
        Math.min(1, Number($('#ann-opacity').value) / 100),
      );
      renderLayer();
    });
    $('#ann-export-mode').addEventListener('change', () => {
      pdfSession.setAnnotationExportMode($('#ann-export-mode').value);
      setStatus(
        pdfSession.annotationExportMode === 'flatten'
          ? 'Export mode: Flattened annotations (notes rendered as callouts)'
          : 'Export mode: Native PDF annotations',
      );
    });

    const updateSelected = async (label, buildPatch) => {
      const ann = pdfSession.getSelectedAnnotation();
      if (!ann) {
        return;
      }
      try {
        pdfSession.updateAnnotation(ann.id, buildPatch(ann), label);
        await onMutated(label);
      } catch (error) {
        setStatus(error?.message || 'Unable to update annotation');
      }
    };

    $('#ann-sel-color').addEventListener('change', () =>
      updateSelected('Change annotation color', () => ({
        color: $('#ann-sel-color').value,
      })),
    );
    $('#ann-sel-opacity').addEventListener('change', () =>
      updateSelected('Change annotation opacity', () => ({
        opacity: Number($('#ann-sel-opacity').value) / 100,
      })),
    );
    $('#ann-note-text').addEventListener('change', () =>
      updateSelected('Edit note text', () => ({
        text: $('#ann-note-text').value,
      })),
    );
    $('#ann-note-collapsed').addEventListener('change', () =>
      updateSelected('Toggle note marker', () => ({
        collapsed: $('#ann-note-collapsed').checked,
      })),
    );
    $('#ann-sel-delete').addEventListener('click', async () => {
      if (pdfSession.deleteSelectedAnnotation() > 0) {
        await onMutated('Deleted annotation');
      }
    });

    $('#ann-filter-page').addEventListener('change', syncAnnotationsList);
    $('#ann-filter-type').addEventListener('change', syncAnnotationsList);
  }

  bindEvents();

  return {
    attachLayers: (svgEl, textEl) => {
      svgLayer.attach(svgEl);
      textLayerEl = textEl;
      if (textLayerEl) {
        textLayerEl.addEventListener('pointerup', commitTextSelectionMarkup);
      }
    },
    detachLayers: () => {
      svgLayer.detach();
      if (textLayerEl) {
        textLayerEl.removeEventListener('pointerup', commitTextSelectionMarkup);
        textLayerEl.replaceChildren();
        textLayerEl = null;
      }
    },
    setViewport: ({ pageMeta, cssWidth, cssHeight, hasText }) => {
      currentPageMeta = pageMeta;
      currentCssWidth = cssWidth;
      currentCssHeight = cssHeight;
      if (typeof hasText === 'boolean') {
        hasSelectableText = hasText;
      }
      renderLayer();
      syncPanels();
    },
    setHasSelectableText: (value) => {
      hasSelectableText = Boolean(value);
      syncScannedWarning();
    },
    refresh: () => {
      renderLayer();
      syncPanels();
    },
    destroy: () => svgLayer.destroy(),
  };
}
