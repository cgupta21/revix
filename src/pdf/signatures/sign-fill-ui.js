import { decodeAndNormalizeImage } from '../editor/editor-ui.js';
import { pdfRectToScreen, screenPointToPdf } from '../editor/coordinates.js';
import { FONT_FAMILIES, SIGNATURE_LIMITS } from './limits.js';
import { trimTransparentImageBounds } from './store.js';

export function createSignFillController({
  $,
  pdfSession,
  setStatus,
  onMutated,
  onNavigateToPage,
}) {
  let layerEl = null;
  let currentPageMeta = null;
  let currentCssWidth = 0;
  let currentCssHeight = 0;
  let activeDefinitionId = null;

  // Signature drawing pad state
  let padStrokes = [];
  let currentStroke = null;
  const drawCanvas = $('#sig-draw-canvas');
  const drawCtx = drawCanvas ? drawCanvas.getContext('2d') : null;

  function redrawPad() {
    if (!drawCanvas || !drawCtx) {
      return;
    }
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    for (const s of padStrokes) {
      drawStrokeOnCtx(drawCtx, s);
    }
    if (currentStroke) {
      drawStrokeOnCtx(drawCtx, currentStroke);
    }
  }

  function drawStrokeOnCtx(ctx, stroke) {
    if (!stroke.points.length) {
      return;
    }
    ctx.save();
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (stroke.points.length === 1) {
      ctx.beginPath();
      ctx.arc(
        stroke.points[0].x,
        stroke.points[0].y,
        stroke.strokeWidth / 2,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function syncToolButtons() {
    const tool = pdfSession.signTool || 'fill';
    for (const btn of document.querySelectorAll('[data-sign-tool]')) {
      btn.setAttribute(
        'aria-pressed',
        String(btn.getAttribute('data-sign-tool') === tool),
      );
    }
    if (layerEl) {
      layerEl.classList.toggle('is-active', pdfSession.signMode);
      layerEl.style.pointerEvents = pdfSession.signMode ? 'auto' : 'none';
    }
  }

  function syncWarnings() {
    const banner = $('#sign-warning-banner');
    if (!banner) {
      return;
    }
    const msgs = [];
    if (pdfSession.hasSignedSignatures) {
      msgs.push(
        'Document contains cryptographic signature(s). Modifying or exporting may invalidate existing signatures.',
      );
    }
    if (pdfSession.hasXFA) {
      msgs.push('XFA form detected. Interactive XFA scripts are not executed.');
    }
    if (pdfSession.unsupportedFormFields?.length > 0) {
      msgs.push(
        `${pdfSession.unsupportedFormFields.length} unsupported field(s) preserved read-only.`,
      );
    }
    banner.textContent = msgs.join(' ');
    banner.hidden = msgs.length === 0;
  }

  function renderSignatureDefinitions() {
    const list = $('#sig-def-list');
    if (!list) return;
    const defs = pdfSession.getSignatureDefinitions();
    list.replaceChildren();
    if (!defs.length) {
      const empty = document.createElement('li');
      empty.className = 'cust-empty';
      empty.textContent = 'No signatures saved in this session.';
      list.append(empty);
      return;
    }
    for (const def of defs) {
      const li = document.createElement('li');
      li.className = 'cust-item';
      if (def.id === activeDefinitionId) {
        li.classList.add('is-selected');
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cust-item-select';
      btn.textContent = `${def.name} (${def.category})`;
      btn.addEventListener('click', () => {
        activeDefinitionId = def.id;
        pdfSession.setSignTool('place-sig');
        syncToolButtons();
        renderSignatureDefinitions();
        setStatus(`Click PDF page to place "${def.name}"`);
      });

      const placeBtn = document.createElement('button');
      placeBtn.type = 'button';
      placeBtn.className = 'subtle compact-btn';
      placeBtn.textContent = 'Place';
      placeBtn.addEventListener('click', async () => {
        const cur = pdfSession.getCurrentPageDescriptor();
        const x = cur ? Math.max(24, cur.width / 2 - def.width / 2) : 72;
        const y = cur ? Math.max(24, cur.height / 2 - def.height / 2) : 72;
        pdfSession.placeSignature(def.id, { x, y });
        await onMutated(`Placed ${def.name}`);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'subtle compact-btn';
      delBtn.textContent = '✕';
      delBtn.setAttribute('aria-label', `Remove ${def.name}`);
      delBtn.addEventListener('click', async () => {
        pdfSession.removeSignatureDefinition(def.id);
        if (activeDefinitionId === def.id) {
          activeDefinitionId = null;
        }
        await onMutated(`Removed ${def.name} definition`);
      });

      li.append(btn, placeBtn, delBtn);
      list.append(li);
    }
  }

  function renderSelectedSignatureProps() {
    const panel = $('#sig-sel-props');
    if (!panel) return;
    const sigId = pdfSession.selectedSignatureId;
    const sig = sigId
      ? pdfSession.getCurrentPageSignatures().find((s) => s.id === sigId)
      : null;
    panel.hidden = !sig;
    if (!sig) return;
    $('#sig-sel-rot').value = String(Math.round(sig.rotation || 0));
    $('#sig-sel-opacity').value = String(Math.round((sig.opacity ?? 1) * 100));
  }

  function renderFieldListAndProps() {
    const list = $('#form-field-list');
    if (!list) return;
    const fields = pdfSession.getFormFields();
    list.replaceChildren();
    if (!fields.length) {
      const empty = document.createElement('li');
      empty.className = 'cust-empty';
      empty.textContent = 'No form fields on document.';
      list.append(empty);
    } else {
      for (const f of fields) {
        const li = document.createElement('li');
        li.className = 'cust-item';
        if (f.id === pdfSession.selectedFieldId) {
          li.classList.add('is-selected');
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cust-item-select';
        btn.textContent = `${f.name} [${f.type}]${f.required ? ' *' : ''}`;
        btn.addEventListener('click', async () => {
          pdfSession.selectField(f.id);
          const firstW = f.widgets[0];
          if (firstW) {
            const pages = pdfSession.getPages();
            const targetIdx = pages.findIndex((p) => p.id === firstW.pageId);
            if (targetIdx >= 0 && targetIdx + 1 !== pdfSession.currentPage) {
              await onNavigateToPage(targetIdx + 1);
            }
          }
          renderFieldListAndProps();
          renderOverlay();
        });
        li.append(btn);
        list.append(li);
      }
    }

    const sel = pdfSession.selectedFieldId
      ? fields.find((f) => f.id === pdfSession.selectedFieldId)
      : null;
    const props = $('#form-sel-props');
    props.hidden = !sel;
    if (!sel) return;
    const isImported = sel.source === 'imported';
    $('#form-prop-name').value = sel.name;
    $('#form-prop-name').disabled = isImported;
    $('#form-prop-options').value = (sel.options || []).join(', ');
    $('#form-prop-options').disabled =
      isImported ||
      (sel.type !== 'dropdown' && sel.type !== 'listbox' && sel.type !== 'radio');
    $('#form-prop-required').checked = sel.required;
    $('#form-prop-required').disabled = isImported;
    $('#form-prop-readonly').checked = sel.readOnly;
    $('#form-prop-readonly').disabled = isImported;
    $('#form-prop-validation').value = sel.validationRule || 'none';
    $('#form-prop-validation').disabled =
      isImported || (sel.type !== 'text' && sel.type !== 'multiline');
    $('#form-prop-delete').disabled = isImported;
  }

  function renderOverlay() {
    if (!layerEl) return;
    layerEl.replaceChildren();
    if (!pdfSession.isLoaded || !currentPageMeta) {
      return;
    }
    layerEl.style.width = `${currentCssWidth}px`;
    layerEl.style.height = `${currentCssHeight}px`;

    const curPage = pdfSession.getCurrentPageDescriptor();
    if (!curPage) return;

    // 1. Render placed signatures
    for (const sig of pdfSession.getCurrentPageSignatures()) {
      const rect = pdfRectToScreen(
        { x: sig.x, y: sig.y, width: sig.width, height: sig.height },
        currentPageMeta,
      );
      const wrap = document.createElement('div');
      wrap.className = 'sign-placed-item';
      if (sig.id === pdfSession.selectedSignatureId) {
        wrap.classList.add('is-selected');
      }
      wrap.dataset.sigId = sig.id;
      wrap.style.left = `${rect.left}px`;
      wrap.style.top = `${rect.top}px`;
      wrap.style.width = `${rect.width}px`;
      wrap.style.height = `${rect.height}px`;
      wrap.style.opacity = String(sig.opacity ?? 1);
      if (sig.rotation) {
        wrap.style.transform = `rotate(${sig.rotation}deg)`;
      }

      if (sig.kind === 'typed') {
        const span = document.createElement('span');
        span.className = 'sign-typed-preview';
        const f = FONT_FAMILIES[sig.fontFamily] || FONT_FAMILIES.times;
        span.style.fontFamily = f.cssFamily;
        span.style.fontStyle = sig.italic ? 'italic' : 'normal';
        span.style.fontWeight = sig.bold ? 'bold' : 'normal';
        span.style.color = sig.color;
        span.style.fontSize = `${Math.max(10, rect.height * 0.58)}px`;
        span.textContent = sig.text;
        wrap.append(span);
      } else if (sig.kind === 'drawn') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute(
          'viewBox',
          `0 0 ${sig.sourceWidth || sig.width} ${sig.sourceHeight || sig.height}`,
        );
        svg.style.width = '100%';
        svg.style.height = '100%';
        for (const st of sig.strokes || []) {
          if (!st.points.length) continue;
          const d = st.points
            .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
            .join(' ');
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', d);
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', st.color);
          path.setAttribute('stroke-width', String(st.strokeWidth));
          path.setAttribute('stroke-linecap', 'round');
          path.setAttribute('stroke-linejoin', 'round');
          svg.append(path);
        }
        wrap.append(svg);
      } else if (sig.kind === 'image') {
        const asset = pdfSession.getWatermarkImageAsset(sig.assetId);
        if (asset) {
          const img = document.createElement('img');
          const url = URL.createObjectURL(
            new Blob([asset.bytes], { type: asset.mimeType }),
          );
          img.src = url;
          img.alt = 'Placed signature';
          img.onload = () => URL.revokeObjectURL(url);
          wrap.append(img);
        }
      }

      wrap.addEventListener('pointerdown', (ev) => {
        if (!pdfSession.signMode) return;
        ev.stopPropagation();
        pdfSession.selectSignature(sig.id);
        renderSelectedSignatureProps();
        renderOverlay();
      });

      layerEl.append(wrap);
    }

    // 2. Render interactive form widgets
    for (const { field, widget } of pdfSession.getCurrentPageFormWidgets()) {
      const rect = pdfRectToScreen(
        { x: widget.x, y: widget.y, width: widget.width, height: widget.height },
        currentPageMeta,
      );
      const box = document.createElement('div');
      box.className = 'form-widget-box';
      if (field.type === 'checkbox' || field.type === 'radio') {
        box.classList.add('is-check');
      }
      if (field.id === pdfSession.selectedFieldId) {
        box.classList.add('is-selected');
      }
      box.dataset.fieldId = field.id;
      box.dataset.widgetId = widget.id;
      box.style.left = `${rect.left}px`;
      box.style.top = `${rect.top}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;

      let control;
      if (field.type === 'text') {
        control = document.createElement('input');
        control.type = 'text';
        control.value = String(field.value || '');
        if (field.maxLength) control.maxLength = field.maxLength;
      } else if (field.type === 'multiline') {
        control = document.createElement('textarea');
        control.value = String(field.value || '');
      } else if (field.type === 'checkbox') {
        control = document.createElement('input');
        control.type = 'checkbox';
        control.checked = Boolean(field.value);
      } else if (field.type === 'radio') {
        control = document.createElement('input');
        control.type = 'radio';
        control.name = `radio-${field.id}`;
        control.value = widget.optionValue || '';
        control.checked = field.value === widget.optionValue;
      } else if (field.type === 'dropdown' || field.type === 'listbox') {
        control = document.createElement('select');
        if (field.type === 'listbox') {
          control.multiple = Boolean(field.multiselect);
          control.size = Math.min(4, Math.max(2, field.options.length));
        }
        if (field.type === 'dropdown') {
          const blank = document.createElement('option');
          blank.value = '';
          blank.textContent = '—';
          control.append(blank);
        }
        for (const opt of field.options) {
          const o = document.createElement('option');
          o.value = opt;
          o.textContent = opt;
          if (Array.isArray(field.value)) {
            o.selected = field.value.includes(opt);
          } else {
            o.selected = field.value === opt;
          }
          control.append(o);
        }
      }

      if (control) {
        control.className = 'form-widget-control';
        control.setAttribute(
          'aria-label',
          `${field.name}${field.required ? ' (required)' : ''}`,
        );
        control.disabled = !pdfSession.signMode || field.readOnly;
        control.addEventListener('focus', () => {
          pdfSession.selectField(field.id);
          renderFieldListAndProps();
        });
        control.addEventListener('change', async () => {
          try {
            let nextVal;
            if (field.type === 'checkbox') nextVal = control.checked;
            else if (field.type === 'radio') nextVal = widget.optionValue;
            else if (field.type === 'listbox' && field.multiselect) {
              nextVal = [...control.selectedOptions].map((o) => o.value);
            } else {
              nextVal = control.value;
            }
            pdfSession.setFormFieldValue(field.id, nextVal);
            await onMutated(`Updated ${field.name}`);
          } catch (err) {
            setStatus(err?.message || 'Invalid field value');
            renderOverlay();
          }
        });
        box.append(control);
      }

      layerEl.append(box);
    }
  }

  function bindEvents() {
    for (const btn of document.querySelectorAll('[data-sign-tool]')) {
      btn.addEventListener('click', () => {
        pdfSession.setSignTool(btn.getAttribute('data-sign-tool'));
        syncToolButtons();
      });
    }

    if (drawCanvas) {
      drawCanvas.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        const r = drawCanvas.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const pt = {
          x: ((ev.clientX - r.left) / r.width) * drawCanvas.width,
          y: ((ev.clientY - r.top) / r.height) * drawCanvas.height,
        };
        currentStroke = {
          color: $('#sig-draw-color').value,
          strokeWidth: Number($('#sig-draw-width').value || 2.5),
          points: [pt],
        };
        try {
          drawCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore if pointer capture is unavailable
        }
        redrawPad();
      });
      drawCanvas.addEventListener('pointermove', (ev) => {
        if (!currentStroke) return;
        const r = drawCanvas.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const pt = {
          x: ((ev.clientX - r.left) / r.width) * drawCanvas.width,
          y: ((ev.clientY - r.top) / r.height) * drawCanvas.height,
        };
        if (currentStroke.points.length < SIGNATURE_LIMITS.maxPointsPerStroke) {
          currentStroke.points.push(pt);
        }
        redrawPad();
      });
      const finishPadStroke = () => {
        if (!currentStroke) return;
        padStrokes.push(currentStroke);
        currentStroke = null;
        redrawPad();
      };
      drawCanvas.addEventListener('pointerup', finishPadStroke);
      drawCanvas.addEventListener('pointercancel', finishPadStroke);
      drawCanvas.addEventListener('lostpointercapture', finishPadStroke);
    }

    $('#sig-draw-undo')?.addEventListener('click', () => {
      padStrokes.pop();
      redrawPad();
    });
    $('#sig-draw-clear')?.addEventListener('click', () => {
      padStrokes = [];
      currentStroke = null;
      redrawPad();
    });
    $('#sig-draw-save')?.addEventListener('click', async () => {
      try {
        const def = pdfSession.createSignatureDefinition({
          kind: 'drawn',
          category: $('#sig-category').value,
          name: $('#sig-name-input').value.trim() || 'Drawn signature',
          strokes: padStrokes,
        });
        activeDefinitionId = def.id;
        padStrokes = [];
        redrawPad();
        await onMutated(`Saved ${def.name}`);
      } catch (err) {
        setStatus(err?.message || 'Unable to save drawn signature');
      }
    });

    $('#sig-type-save')?.addEventListener('click', async () => {
      try {
        const def = pdfSession.createSignatureDefinition({
          kind: 'typed',
          category: $('#sig-category').value,
          name: $('#sig-name-input').value.trim() || $('#sig-type-text').value.trim(),
          text: $('#sig-type-text').value,
          fontFamily: $('#sig-type-font').value,
          fontSize: Number($('#sig-type-size').value || 28),
          color: $('#sig-type-color').value,
        });
        activeDefinitionId = def.id;
        await onMutated(`Saved ${def.name}`);
      } catch (err) {
        setStatus(err?.message || 'Unable to save typed signature');
      }
    });

    $('#sig-upload-btn')?.addEventListener('click', () => {
      $('#sig-upload-input').click();
    });
    $('#sig-upload-input')?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const info = await decodeAndNormalizeImage(file);
        const asset = pdfSession.registerWatermarkImageAsset(info);
        const aspect = info.width / Math.max(1, info.height);
        const w = Math.min(180, Math.max(48, info.width));
        const h = Math.max(24, w / Math.max(0.1, aspect));
        const def = pdfSession.createSignatureDefinition({
          kind: 'image',
          category: $('#sig-category').value,
          name: $('#sig-name-input').value.trim() || file.name,
          assetId: asset.assetId,
          width: w,
          height: h,
        });
        activeDefinitionId = def.id;
        await onMutated(`Uploaded signature: ${def.name}`);
      } catch (err) {
        setStatus(err?.message || 'Unable to upload signature image');
      }
    });

    $('#sig-sel-rot')?.addEventListener('change', async () => {
      if (!pdfSession.selectedSignatureId) return;
      pdfSession.updateSignaturePlacement(pdfSession.selectedSignatureId, {
        rotation: Number($('#sig-sel-rot').value || 0),
      });
      await onMutated('Rotated signature');
    });
    $('#sig-sel-opacity')?.addEventListener('change', async () => {
      if (!pdfSession.selectedSignatureId) return;
      pdfSession.updateSignaturePlacement(pdfSession.selectedSignatureId, {
        opacity: Number($('#sig-sel-opacity').value || 100) / 100,
      });
      await onMutated('Updated signature opacity');
    });
    $('#sig-sel-delete')?.addEventListener('click', async () => {
      if (pdfSession.deleteSelectedSignature()) {
        await onMutated('Deleted placed signature');
      }
    });

    $('#form-export-mode')?.addEventListener('change', () => {
      pdfSession.setFormExportMode($('#form-export-mode').value);
      setStatus(`Form export mode: ${pdfSession.formExportMode}`);
    });
    $('#form-validate-btn')?.addEventListener('click', () => {
      const res = pdfSession.validateForm();
      const summary = $('#form-validation-summary');
      summary.hidden = false;
      if (res.valid) {
        summary.textContent = 'All form fields valid.';
        setStatus('Form validation passed');
      } else {
        summary.textContent = res.errors.map((e) => e.message).join(' · ');
        setStatus(`${res.errors.length} form validation issue(s)`);
      }
    });
    $('#form-reset-btn')?.addEventListener('click', async () => {
      pdfSession.resetFormValues();
      await onMutated('Reset form values');
    });

    $('#form-prop-name')?.addEventListener('change', async () => {
      if (!pdfSession.selectedFieldId) return;
      try {
        pdfSession.updateFormField(pdfSession.selectedFieldId, {
          name: $('#form-prop-name').value,
        });
        await onMutated('Renamed form field');
      } catch (err) {
        setStatus(err?.message || 'Unable to rename field');
      }
    });
    $('#form-prop-options')?.addEventListener('change', async () => {
      if (!pdfSession.selectedFieldId) return;
      const opts = $('#form-prop-options')
        .value.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      pdfSession.updateFormField(pdfSession.selectedFieldId, { options: opts });
      await onMutated('Updated field options');
    });
    $('#form-prop-required')?.addEventListener('change', async () => {
      if (!pdfSession.selectedFieldId) return;
      pdfSession.updateFormField(pdfSession.selectedFieldId, {
        required: $('#form-prop-required').checked,
      });
      await onMutated('Updated required flag');
    });
    $('#form-prop-readonly')?.addEventListener('change', async () => {
      if (!pdfSession.selectedFieldId) return;
      pdfSession.updateFormField(pdfSession.selectedFieldId, {
        readOnly: $('#form-prop-readonly').checked,
      });
      await onMutated('Updated read-only flag');
    });
    $('#form-prop-validation')?.addEventListener('change', async () => {
      if (!pdfSession.selectedFieldId) return;
      pdfSession.updateFormField(pdfSession.selectedFieldId, {
        validationRule: $('#form-prop-validation').value,
      });
      await onMutated('Updated validation rule');
    });
    $('#form-prop-delete')?.addEventListener('click', async () => {
      if (!pdfSession.selectedFieldId) return;
      try {
        pdfSession.deleteFormField(pdfSession.selectedFieldId);
        await onMutated('Deleted form field');
      } catch (err) {
        setStatus(err?.message || 'Unable to delete field');
      }
    });
  }

  function onLayerClick(ev) {
    if (!pdfSession.signMode || !currentPageMeta || ev.target !== layerEl) {
      return;
    }
    const tool = pdfSession.signTool || 'fill';
    if (tool === 'fill') {
      pdfSession.selectSignature(null);
      pdfSession.selectField(null);
      renderSelectedSignatureProps();
      renderFieldListAndProps();
      renderOverlay();
      return;
    }

    const r = layerEl.getBoundingClientRect();
    const pt = screenPointToPdf(ev.clientX - r.left, ev.clientY - r.top, currentPageMeta);
    const localX = pt.x - (currentPageMeta.originX || 0);
    const localY = pt.y - (currentPageMeta.originY || 0);
    const curPage = pdfSession.getCurrentPageDescriptor();
    if (!curPage) return;

    if (tool === 'place-sig') {
      if (!activeDefinitionId) {
        setStatus('Create or select a signature definition first');
        return;
      }
      pdfSession.placeSignature(activeDefinitionId, {
        x: Math.max(0, localX - 60),
        y: Math.max(0, localY - 20),
      });
      onMutated('Placed signature');
      return;
    }

    // Field creation tools
    const fieldName = pdfSession
      .getFormFields()
      .find((f) => f.id === pdfSession.selectedFieldId)
      ? null
      : null;
    const baseName =
      tool === 'text'
        ? 'text_field'
        : tool === 'multiline'
          ? 'notes_field'
          : tool === 'checkbox'
            ? 'checkbox'
            : tool === 'radio'
              ? 'radio_group'
              : tool === 'dropdown'
                ? 'dropdown'
                : 'listbox';
    const name = `${baseName}_${pdfSession.getFormFields().length + 1}`;
    const w = tool === 'checkbox' || tool === 'radio' ? 18 : 160;
    const h =
      tool === 'multiline'
        ? 56
        : tool === 'listbox'
          ? 64
          : tool === 'checkbox' || tool === 'radio'
            ? 18
            : 24;
    const options =
      tool === 'dropdown' || tool === 'listbox'
        ? ['Option 1', 'Option 2', 'Option 3']
        : tool === 'radio'
          ? ['Option 1', 'Option 2']
          : [];

    const widgets =
      tool === 'radio'
        ? [
            {
              pageId: curPage.id,
              x: Math.max(0, localX),
              y: Math.max(0, localY - h),
              width: w,
              height: h,
              optionValue: 'Option 1',
            },
            {
              pageId: curPage.id,
              x: Math.max(0, localX + 36),
              y: Math.max(0, localY - h),
              width: w,
              height: h,
              optionValue: 'Option 2',
            },
          ]
        : [
            {
              pageId: curPage.id,
              x: Math.max(0, localX),
              y: Math.max(0, localY - h),
              width: w,
              height: h,
            },
          ];

    pdfSession.createFormField({
      name,
      type: tool,
      options,
      widgets,
    });
    onMutated(`Created ${tool} field "${name}"`);
  }

  bindEvents();

  return {
    attachLayer: (el) => {
      layerEl = el;
      layerEl.addEventListener('click', onLayerClick);
    },
    detachLayer: () => {
      if (layerEl) {
        layerEl.removeEventListener('click', onLayerClick);
        layerEl.replaceChildren();
        layerEl = null;
      }
    },
    setViewport: ({ pageMeta, cssWidth, cssHeight }) => {
      currentPageMeta = pageMeta;
      currentCssWidth = cssWidth;
      currentCssHeight = cssHeight;
      renderOverlay();
    },
    refresh: () => {
      syncToolButtons();
      syncWarnings();
      renderSignatureDefinitions();
      renderSelectedSignatureProps();
      renderFieldListAndProps();
      renderOverlay();
    },
    destroy: () => {
      padStrokes = [];
      currentStroke = null;
    },
  };
}
