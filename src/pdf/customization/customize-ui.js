import { decodeAndNormalizeImage } from '../editor/editor-ui.js';
import { normalizeCustomizationSpec } from './store.js';
import { SvgCustomizationLayer } from './svg-preview.js';

export function createCustomizationController({
  $,
  pdfSession,
  setStatus,
  onMutated,
  onCancelMode,
}) {
  const previewLayer = new SvgCustomizationLayer();
  let currentPageMeta = null;
  let currentCssWidth = 0;
  let currentCssHeight = 0;
  let pendingImageAssetId = null;
  let pendingImageName = '';
  let selectedAlignment = 'center';
  let bold = false;
  let italic = false;
  let livePreviewEnabled = true;
  let hasDraftPreview = false;

  function getActiveTool() {
    return pdfSession.customizeTool || 'text-watermark';
  }

  function syncToolButtons() {
    const tool = getActiveTool();
    for (const btn of document.querySelectorAll('[data-cust-tool]')) {
      btn.setAttribute(
        'aria-pressed',
        String(btn.getAttribute('data-cust-tool') === tool),
      );
    }
    const isTextWm = tool === 'text-watermark';
    const isImageWm = tool === 'image-watermark';
    const isWm = isTextWm || isImageWm;
    const isHf = tool === 'header' || tool === 'footer';
    const isPn = tool === 'page-number';

    $('#cust-watermark-group').hidden = !isWm;
    $('#cust-text-group').hidden = !isTextWm;
    $('#cust-image-group').hidden = !isImageWm;
    $('#cust-hf-group').hidden = !isHf;
    $('#cust-pn-group').hidden = !isPn;
    $('#cust-layer-row').hidden = !isWm;
    $('#cust-align-section').hidden = !isWm && !isPn;
  }

  function syncAlignmentButtons() {
    for (const btn of document.querySelectorAll('[data-cust-align]')) {
      btn.setAttribute(
        'aria-pressed',
        String(btn.getAttribute('data-cust-align') === selectedAlignment),
      );
    }
  }

  function readSpecFromForm(existingId = null) {
    const tool = getActiveTool();
    const scope = $('#cust-scope').value;
    const rangeVal = $('#cust-range').value.trim();
    const existing = existingId ? pdfSession.getCustomization(existingId) : null;
    const base = {
      id: existingId || undefined,
      type: tool,
      name: $('#cust-name').value.trim() || tool,
      enabled: existing ? existing.enabled : true,
      scope,
      rangesText: scope === 'range' ? rangeVal : '',
      excludedRangesText: scope === 'exclude' ? rangeVal : '',
      fontFamily: $('#cust-font-family').value,
      bold,
      italic,
      color: $('#cust-color').value,
      opacity: Math.max(0.05, Math.min(1, Number($('#cust-opacity').value || 35) / 100)),
    };

    if (tool === 'text-watermark') {
      return {
        ...base,
        layer: $('#cust-layer').value,
        text: $('#cust-wm-text').value,
        fontSize: Number($('#cust-font-size').value || 42),
        rotation: Number($('#cust-rotation').value || 0),
        scale: Number($('#cust-scale').value || 1),
        proportionalScale: $('#cust-prop-scale').checked,
        alignment: selectedAlignment,
        offsetX: Number($('#cust-offset-x').value || 0),
        offsetY: Number($('#cust-offset-y').value || 0),
        tiled: $('#cust-tiled').checked,
        tileSpacingX: Number($('#cust-tile-spacing-x').value || 180),
        tileSpacingY: Number($('#cust-tile-spacing-y').value || 160),
      };
    }

    if (tool === 'image-watermark') {
      return {
        ...base,
        layer: $('#cust-layer').value,
        assetId: pendingImageAssetId,
        rotation: Number($('#cust-rotation').value || 0),
        scale: Number($('#cust-scale').value || 0.4),
        proportionalScale: $('#cust-prop-scale').checked,
        alignment: selectedAlignment,
        offsetX: Number($('#cust-offset-x').value || 0),
        offsetY: Number($('#cust-offset-y').value || 0),
        tiled: $('#cust-tiled').checked,
        tileSpacingX: Number($('#cust-tile-spacing-x').value || 220),
        tileSpacingY: Number($('#cust-tile-spacing-y').value || 200),
      };
    }

    if (tool === 'header' || tool === 'footer') {
      return {
        ...base,
        leftText: $('#cust-hf-left').value,
        centerText: $('#cust-hf-center').value,
        rightText: $('#cust-hf-right').value,
        fontSize: Number($('#cust-font-size').value || 10),
        marginX: Number($('#cust-hf-margin-x').value || 36),
        edgeOffset: Number($('#cust-hf-edge-offset').value || 24),
        separatorEnabled: $('#cust-hf-sep-enabled').checked,
        separatorColor: $('#cust-hf-sep-color').value,
        separatorThickness: Number($('#cust-hf-sep-thickness').value || 0.75),
      };
    }

    return {
      ...base,
      format: $('#cust-pn-format').value,
      startNumber: Number($('#cust-pn-start').value || 1),
      numberingMode: $('#cust-pn-mode').value,
      placement: $('#cust-pn-placement').value,
      alignment: selectedAlignment,
      prefix: $('#cust-pn-prefix').value,
      suffix: $('#cust-pn-suffix').value,
      includeTotal: $('#cust-pn-include-total').checked,
      fontSize: Number($('#cust-font-size').value || 10),
      marginX: Number($('#cust-hf-margin-x').value || 36),
      edgeOffset: Number($('#cust-hf-edge-offset').value || 24),
      offsetX: Number($('#cust-offset-x').value || 0),
      offsetY: Number($('#cust-offset-y').value || 0),
    };
  }

  function loadSpecIntoForm(record) {
    if (!record) {
      return;
    }
    pdfSession.setCustomizeTool(record.type);
    syncToolButtons();

    $('#cust-name').value = record.name || '';
    $('#cust-scope').value = record.scope || 'all';
    $('#cust-range').hidden = record.scope !== 'range' && record.scope !== 'exclude';
    $('#cust-range').value =
      record.scope === 'exclude'
        ? record.excludedRangesText || ''
        : record.rangesText || '';
    $('#cust-font-family').value = record.fontFamily || 'helvetica';
    bold = Boolean(record.bold);
    italic = Boolean(record.italic);
    $('#cust-bold').setAttribute('aria-pressed', String(bold));
    $('#cust-italic').setAttribute('aria-pressed', String(italic));
    $('#cust-color').value = record.color || '#2b2d21';
    $('#cust-opacity').value = String(Math.round((record.opacity ?? 0.35) * 100));
    $('#cust-font-size').value = String(record.fontSize ?? 12);

    if (record.type === 'text-watermark' || record.type === 'image-watermark') {
      $('#cust-layer').value = record.layer || 'foreground';
      $('#cust-rotation').value = String(record.rotation ?? 0);
      $('#cust-scale').value = String(record.scale ?? 1);
      $('#cust-prop-scale').checked = Boolean(record.proportionalScale);
      selectedAlignment = record.alignment || 'center';
      $('#cust-offset-x').value = String(record.offsetX ?? 0);
      $('#cust-offset-y').value = String(record.offsetY ?? 0);
      $('#cust-tiled').checked = Boolean(record.tiled);
      $('#cust-tile-spacing-x').value = String(record.tileSpacingX ?? 180);
      $('#cust-tile-spacing-y').value = String(record.tileSpacingY ?? 160);
      if (record.type === 'text-watermark') {
        $('#cust-wm-text').value = record.text || '';
      } else {
        pendingImageAssetId = record.assetId;
        const asset = pdfSession.getWatermarkImageAsset(record.assetId);
        pendingImageName = asset?.name || 'Selected image';
        $('#cust-wm-image-label').textContent = pendingImageName;
      }
    } else if (record.type === 'header' || record.type === 'footer') {
      $('#cust-hf-left').value = record.leftText || '';
      $('#cust-hf-center').value = record.centerText || '';
      $('#cust-hf-right').value = record.rightText || '';
      $('#cust-hf-margin-x').value = String(record.marginX ?? 36);
      $('#cust-hf-edge-offset').value = String(record.edgeOffset ?? 24);
      $('#cust-hf-sep-enabled').checked = Boolean(record.separatorEnabled);
      $('#cust-hf-sep-color').value = record.separatorColor || '#9da1a6';
      $('#cust-hf-sep-thickness').value = String(record.separatorThickness ?? 0.75);
    } else if (record.type === 'page-number') {
      $('#cust-pn-format').value = record.format || 'decimal';
      $('#cust-pn-start').value = String(record.startNumber ?? 1);
      $('#cust-pn-mode').value = record.numberingMode || 'position';
      $('#cust-pn-placement').value = record.placement || 'footer';
      selectedAlignment = record.alignment || 'bottom-center';
      $('#cust-pn-prefix').value = record.prefix || '';
      $('#cust-pn-suffix').value = record.suffix || '';
      $('#cust-pn-include-total').checked = Boolean(record.includeTotal);
      $('#cust-hf-margin-x').value = String(record.marginX ?? 36);
      $('#cust-hf-edge-offset').value = String(record.edgeOffset ?? 24);
      $('#cust-offset-x').value = String(record.offsetX ?? 0);
      $('#cust-offset-y').value = String(record.offsetY ?? 0);
    }
    syncAlignmentButtons();
    $('#cust-apply').textContent = 'Update';
  }

  function resetFormForTool(tool, { showDraft = false } = {}) {
    pdfSession.selectCustomization(null);
    pdfSession.setCustomizeTool(tool);
    hasDraftPreview = Boolean(showDraft);
    syncToolButtons();
    $('#cust-name').value = '';
    $('#cust-apply').textContent = 'Apply';
    bold = false;
    italic = false;
    $('#cust-bold').setAttribute('aria-pressed', 'false');
    $('#cust-italic').setAttribute('aria-pressed', 'false');

    if (tool === 'text-watermark') {
      $('#cust-wm-text').value = 'CONFIDENTIAL';
      $('#cust-font-size').value = '42';
      $('#cust-opacity').value = '35';
      $('#cust-rotation').value = '-35';
      $('#cust-scale').value = '1';
      selectedAlignment = 'center';
    } else if (tool === 'image-watermark') {
      $('#cust-opacity').value = '35';
      $('#cust-rotation').value = '0';
      $('#cust-scale').value = '0.4';
      selectedAlignment = 'center';
    } else if (tool === 'header' || tool === 'footer') {
      $('#cust-font-size').value = '10';
      $('#cust-opacity').value = '90';
      $('#cust-hf-left').value = '';
      $('#cust-hf-center').value =
        tool === 'header' ? '{{filename}}' : 'Page {{page}} of {{total}}';
      $('#cust-hf-right').value = tool === 'header' ? '{{date}}' : '';
    } else {
      $('#cust-font-size').value = '10';
      $('#cust-opacity').value = '95';
      selectedAlignment = 'bottom-center';
    }
    syncAlignmentButtons();
    renderPreview();
  }

  function renderPreview() {
    if (!pdfSession.isLoaded || !currentPageMeta) {
      return;
    }
    let candidate = null;
    const selectedId = pdfSession.selectedCustomizationId;
    if (
      pdfSession.customizeMode &&
      livePreviewEnabled &&
      (selectedId || hasDraftPreview)
    ) {
      try {
        const spec = readSpecFromForm(selectedId);
        candidate = normalizeCustomizationSpec(spec, selectedId || 'preview-draft');
      } catch {
        candidate = null;
      }
    }
    let placements = [];
    try {
      placements = pdfSession.getCustomizationPlacementsForCurrentPage(candidate);
    } catch {
      placements = pdfSession.getCustomizationPlacementsForCurrentPage(null);
    }
    if (!selectedId && candidate) {
      placements = placements.map((p) =>
        p.customizationId === 'preview-draft' ? { ...p, isDraft: true } : p,
      );
    }
    previewLayer.render({
      placements,
      pageMeta: currentPageMeta,
      cssWidth: currentCssWidth,
      cssHeight: currentCssHeight,
      contentStore: { getAsset: (id) => pdfSession.getWatermarkImageAsset(id) },
    });
  }

  function renderList() {
    const listEl = $('#cust-list');
    const items = pdfSession.getCustomizations();
    listEl.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'cust-empty';
      empty.textContent = 'No customizations applied yet.';
      listEl.append(empty);
      return;
    }

    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'cust-item';
      if (item.id === pdfSession.selectedCustomizationId) {
        li.classList.add('is-selected');
      }
      li.dataset.custId = item.id;

      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = item.enabled;
      toggle.setAttribute('aria-label', `Enable ${item.name}`);
      toggle.addEventListener('change', async () => {
        try {
          hasDraftPreview = false;
          await pdfSession.updateCustomization(item.id, { enabled: toggle.checked });
          await onMutated(`${toggle.checked ? 'Enabled' : 'Disabled'} ${item.name}`);
        } catch (error) {
          setStatus(error?.message || 'Unable to update customization');
          renderList();
        }
      });

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'cust-item-select';
      selectBtn.textContent = `${item.name} (${item.scope})`;
      selectBtn.addEventListener('click', () => {
        pdfSession.selectCustomization(item.id);
        loadSpecIntoForm(item);
        renderList();
        renderPreview();
      });

      const actions = document.createElement('div');
      actions.className = 'cust-item-actions';

      const dupBtn = document.createElement('button');
      dupBtn.type = 'button';
      dupBtn.className = 'subtle compact-btn';
      dupBtn.textContent = 'Dup';
      dupBtn.setAttribute('aria-label', `Duplicate ${item.name}`);
      dupBtn.addEventListener('click', async () => {
        pdfSession.duplicateCustomization(item.id);
        await onMutated(`Duplicated ${item.name}`);
      });

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'subtle compact-btn';
      upBtn.textContent = '↑';
      upBtn.setAttribute('aria-label', `Move ${item.name} up`);
      upBtn.addEventListener('click', async () => {
        if (pdfSession.reorderCustomization(item.id, 'up')) {
          await onMutated(`Reordered ${item.name}`);
        }
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'subtle compact-btn';
      downBtn.textContent = '↓';
      downBtn.setAttribute('aria-label', `Move ${item.name} down`);
      downBtn.addEventListener('click', async () => {
        if (pdfSession.reorderCustomization(item.id, 'down')) {
          await onMutated(`Reordered ${item.name}`);
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'subtle compact-btn';
      delBtn.textContent = '✕';
      delBtn.setAttribute('aria-label', `Remove ${item.name}`);
      delBtn.addEventListener('click', async () => {
        pdfSession.removeCustomization(item.id);
        resetFormForTool(getActiveTool(), { showDraft: false });
        await onMutated(`Removed ${item.name}`);
      });

      actions.append(dupBtn, upBtn, downBtn, delBtn);
      li.append(toggle, selectBtn, actions);
      listEl.append(li);
    }
  }

  function bindEvents() {
    for (const btn of document.querySelectorAll('[data-cust-tool]')) {
      btn.addEventListener('click', () => {
        resetFormForTool(btn.getAttribute('data-cust-tool'), { showDraft: false });
      });
    }

    for (const btn of document.querySelectorAll('[data-cust-align]')) {
      btn.addEventListener('click', () => {
        selectedAlignment = btn.getAttribute('data-cust-align');
        hasDraftPreview = true;
        syncAlignmentButtons();
        renderPreview();
      });
    }

    $('#cust-bold').addEventListener('click', () => {
      bold = !bold;
      hasDraftPreview = true;
      $('#cust-bold').setAttribute('aria-pressed', String(bold));
      renderPreview();
    });

    $('#cust-italic').addEventListener('click', () => {
      italic = !italic;
      hasDraftPreview = true;
      $('#cust-italic').setAttribute('aria-pressed', String(italic));
      renderPreview();
    });

    $('#cust-scope').addEventListener('change', () => {
      const val = $('#cust-scope').value;
      $('#cust-range').hidden = val !== 'range' && val !== 'exclude';
      hasDraftPreview = true;
      renderPreview();
    });

    $('#cust-wm-image-btn').addEventListener('click', () => {
      $('#cust-wm-image-input').click();
    });

    $('#cust-wm-image-input').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) {
        return;
      }
      try {
        const info = await decodeAndNormalizeImage(file);
        const asset = pdfSession.registerWatermarkImageAsset(info);
        pendingImageAssetId = asset.assetId;
        pendingImageName = file.name;
        hasDraftPreview = true;
        $('#cust-wm-image-label').textContent = file.name;
        renderPreview();
        setStatus(`Loaded watermark image: ${file.name}`);
      } catch (error) {
        setStatus(error?.message || 'Unable to load watermark image');
      }
    });

    for (const sel of [
      '#cust-name',
      '#cust-range',
      '#cust-font-family',
      '#cust-font-size',
      '#cust-color',
      '#cust-opacity',
      '#cust-layer',
      '#cust-wm-text',
      '#cust-rotation',
      '#cust-scale',
      '#cust-prop-scale',
      '#cust-offset-x',
      '#cust-offset-y',
      '#cust-tiled',
      '#cust-tile-spacing-x',
      '#cust-tile-spacing-y',
      '#cust-hf-left',
      '#cust-hf-center',
      '#cust-hf-right',
      '#cust-hf-margin-x',
      '#cust-hf-edge-offset',
      '#cust-hf-sep-enabled',
      '#cust-hf-sep-color',
      '#cust-hf-sep-thickness',
      '#cust-pn-format',
      '#cust-pn-start',
      '#cust-pn-mode',
      '#cust-pn-placement',
      '#cust-pn-prefix',
      '#cust-pn-suffix',
      '#cust-pn-include-total',
    ]) {
      const onFormEdit = () => {
        hasDraftPreview = true;
        renderPreview();
      };
      $(sel).addEventListener('input', onFormEdit);
      $(sel).addEventListener('change', onFormEdit);
    }

    $('#cust-apply').addEventListener('click', async () => {
      try {
        const selectedId = pdfSession.selectedCustomizationId;
        const spec = readSpecFromForm(selectedId);
        if (selectedId) {
          const updated = pdfSession.updateCustomization(selectedId, spec);
          hasDraftPreview = false;
          await onMutated(`Updated ${updated.name}`);
        } else {
          const created = pdfSession.createCustomization(spec);
          hasDraftPreview = false;
          loadSpecIntoForm(created);
          await onMutated(`Applied ${created.name}`);
        }
      } catch (error) {
        setStatus(error?.message || 'Unable to apply customization');
      }
    });

    $('#cust-reset-form').addEventListener('click', () => {
      resetFormForTool(getActiveTool(), { showDraft: false });
    });

    $('#cust-cancel').addEventListener('click', () => {
      onCancelMode();
    });
  }

  bindEvents();

  return {
    attachLayer: (svgEl) => previewLayer.attach(svgEl),
    detachLayer: () => previewLayer.detach(),
    setViewport: ({ pageMeta, cssWidth, cssHeight }) => {
      currentPageMeta = pageMeta;
      currentCssWidth = cssWidth;
      currentCssHeight = cssHeight;
      renderPreview();
    },
    setLivePreview: (enabled) => {
      livePreviewEnabled = Boolean(enabled);
      renderPreview();
    },
    refresh: () => {
      syncToolButtons();
      syncAlignmentButtons();
      renderList();
      renderPreview();
    },
    destroy: () => previewLayer.destroy(),
  };
}
