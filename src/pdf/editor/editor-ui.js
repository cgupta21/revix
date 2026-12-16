import { EDITOR_LIMITS } from './limits.js';
import { SvgEditorOverlay } from './svg-overlay.js';
import { validateImageInput } from '../../image/limits.js';

export async function decodeAndNormalizeImage(file) {
  let mime = (file.type || '').toLowerCase();
  if (!mime && file.name) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'png') mime = 'image/png';
    else if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
    else if (ext === 'webp') mime = 'image/webp';
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
    throw new Error('Unsupported image format. Use PNG, JPEG, or WebP.');
  }
  if (file.size > EDITOR_LIMITS.maxImageFileBytes) {
    throw new Error(
      `Image exceeds the ${Math.round(EDITOR_LIMITS.maxImageFileBytes / (1024 * 1024))} MiB limit.`,
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const input = validateImageInput({ bytes, declaredMime: mime });
  if (!input.valid) throw new Error(`Unable to decode image file. ${input.error}`);
  if (
    input.width > EDITOR_LIMITS.maxImageDimension ||
    input.height > EDITOR_LIMITS.maxImageDimension ||
    input.width * input.height > EDITOR_LIMITS.maxImagePixels
  )
    throw new Error('Image exceeds PDF attachment pixel limits.');
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Unable to decode image file.'));
      img.src = url;
    });
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (
      width < 1 ||
      height < 1 ||
      width > EDITOR_LIMITS.maxImageDimension ||
      height > EDITOR_LIMITS.maxImageDimension
    ) {
      throw new Error(
        `Image dimensions must be between 1 and ${EDITOR_LIMITS.maxImageDimension} px.`,
      );
    }
    if (width * height > EDITOR_LIMITS.maxImagePixels) {
      throw new Error(`Image exceeds ${EDITOR_LIMITS.maxImagePixels} pixel limit.`);
    }

    if (mime === 'image/png' || mime === 'image/jpeg') {
      return { name: file.name, mimeType: mime, bytes, width, height };
    }

    // Convert WebP locally to PNG while preserving transparency.
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    let pngBlob;
    try {
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    } finally {
      canvas.width = canvas.height = 0;
    }
    if (!pngBlob) {
      throw new Error('Unable to convert WebP image to PNG.');
    }
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return { name: file.name, mimeType: 'image/png', bytes: pngBytes, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createContentEditorController({ $, pdfSession, setStatus, onMutated }) {
  let currentPageMeta = null;
  let currentCssWidth = 0;
  let currentCssHeight = 0;

  const overlay = new SvgEditorOverlay({
    onSelectObject: (objectId) => {
      pdfSession.selectObject(objectId);
      renderOverlay();
      syncPanels();
    },
    onRequestTextEdit: () => {
      const textInput = $('#prop-text');
      if (textInput && !textInput.closest('[hidden]')) {
        textInput.focus();
        textInput.select();
      }
    },
    onPlaceToolAt: (tool, pdfPt) => {
      placeToolObject(tool, pdfPt);
    },
    onPreviewGesture: (objectId, patch) => {
      pdfSession.previewContentObjectPatch(objectId, patch);
      renderOverlay();
      syncPropertyInputs();
    },
    onCommitGesture: async (label, objectId, patch) => {
      try {
        pdfSession.commitContentGesture(label, objectId, patch);
        await onMutated(label);
      } catch (error) {
        setStatus(error?.message || 'Unable to update object');
      }
    },
  });

  function renderOverlay() {
    if (!currentPageMeta || !pdfSession.isLoaded) {
      return;
    }
    overlay.render({
      objects: pdfSession.getCurrentPageObjects(),
      selectedObjectId: pdfSession.selectedObjectId,
      pageMeta: currentPageMeta,
      cssWidth: currentCssWidth,
      cssHeight: currentCssHeight,
      editMode: pdfSession.editMode,
      activeTool: pdfSession.activeTool,
      contentStore: pdfSession.contentStore,
    });
  }

  function syncToolButtons() {
    for (const btn of document.querySelectorAll('[data-editor-tool]')) {
      const tool = btn.getAttribute('data-editor-tool');
      btn.setAttribute('aria-pressed', String(tool === pdfSession.activeTool));
    }
  }

  function syncPropertyInputs() {
    const obj = pdfSession.getSelectedObject();
    const emptyNotice = $('#editor-props-empty');
    const form = $('#editor-props-form');
    if (!obj) {
      emptyNotice.hidden = false;
      form.hidden = true;
      return;
    }
    emptyNotice.hidden = true;
    form.hidden = false;

    $('#prop-x').value = String(Math.round(obj.x * 10) / 10);
    $('#prop-y').value = String(Math.round(obj.y * 10) / 10);
    $('#prop-w').value = String(Math.round(obj.width * 10) / 10);
    $('#prop-h').value = String(Math.round(obj.height * 10) / 10);
    $('#prop-rot').value = String(obj.rotation);
    $('#prop-opacity').value = String(Math.round(obj.opacity * 100));
    $('#prop-lock-aspect').checked = Boolean(obj.lockAspect);

    const isText = obj.type === 'text';
    const isShape = ['rect', 'rounded-rect', 'ellipse', 'line', 'arrow'].includes(
      obj.type,
    );
    $('#prop-text-group').hidden = !isText;
    $('#prop-shape-group').hidden = !isShape;

    if (isText) {
      if (document.activeElement !== $('#prop-text')) {
        $('#prop-text').value = obj.text;
      }
      $('#prop-font').value = obj.fontFamily;
      $('#prop-font-size').value = String(obj.fontSize);
      $('#prop-bold').setAttribute('aria-pressed', String(obj.bold));
      $('#prop-italic').setAttribute('aria-pressed', String(obj.italic));
      $('#prop-align').value = obj.align;
      $('#prop-line-height').value = String(obj.lineHeight);
      $('#prop-text-color').value = obj.color;
    }

    if (isShape) {
      $('#prop-fill-color').value = obj.fillColor;
      $('#prop-transparent-fill').checked = Boolean(obj.transparentFill);
      $('#prop-stroke-color').value = obj.strokeColor;
      $('#prop-stroke-width').value = String(obj.strokeWidth);
    }
  }

  function syncLayersList() {
    const list = $('#editor-layers-list');
    list.replaceChildren();
    const objects = pdfSession.getCurrentPageObjects();
    if (!objects.length) {
      const empty = document.createElement('li');
      empty.className = 'layers-empty';
      empty.textContent = 'No objects on this page.';
      list.append(empty);
      return;
    }

    // Display front-most layer at top of list.
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i];
      const li = document.createElement('li');
      li.className = 'layer-item';
      if (obj.id === pdfSession.selectedObjectId) {
        li.classList.add('is-selected');
      }

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'layer-select-btn';
      const labelText =
        obj.type === 'text'
          ? `Text: ${obj.text.slice(0, 18)}`
          : obj.type === 'image'
            ? 'Image'
            : obj.type;
      selectBtn.textContent = labelText;
      selectBtn.addEventListener('click', () => {
        pdfSession.selectObject(obj.id);
        renderOverlay();
        syncPanels();
      });

      const orderBtns = document.createElement('div');
      orderBtns.className = 'layer-order-btns';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'subtle compact-btn';
      up.textContent = '↑';
      up.title = 'Bring forward';
      up.disabled = i === objects.length - 1;
      up.addEventListener('click', async () => {
        pdfSession.reorderObjectLayer(obj.id, 'forward');
        await onMutated('Brought object forward');
      });

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'subtle compact-btn';
      down.textContent = '↓';
      down.title = 'Send backward';
      down.disabled = i === 0;
      down.addEventListener('click', async () => {
        pdfSession.reorderObjectLayer(obj.id, 'backward');
        await onMutated('Sent object backward');
      });

      orderBtns.append(up, down);
      li.append(selectBtn, orderBtns);
      list.append(li);
    }
  }

  function syncPanels() {
    syncToolButtons();
    syncPropertyInputs();
    syncLayersList();
    const hasSel = Boolean(pdfSession.selectedObjectId);
    $('#editor-obj-duplicate').disabled = !hasSel;
    $('#editor-obj-delete').disabled = !hasSel;
    $('#editor-layer-front').disabled = !hasSel;
    $('#editor-layer-back').disabled = !hasSel;
  }

  async function placeToolObject(tool, pdfPt) {
    const page = pdfSession.getCurrentPageDescriptor();
    if (!page) {
      return;
    }
    const cx = pdfPt ? pdfPt.x : page.width / 2;
    const cy = pdfPt ? pdfPt.y : page.height / 2;

    try {
      if (tool === 'text') {
        pdfSession.addContentObject(
          {
            type: 'text',
            x: Math.max(12, cx - 80),
            y: Math.max(12, cy - 20),
            width: 160,
            height: 44,
            text: 'Sample text',
            fontFamily: 'helvetica',
            fontSize: 16,
            color: '#2b2d21',
          },
          'Add text box',
        );
        await onMutated('Added text box');
      } else if (['rect', 'rounded-rect', 'ellipse', 'line', 'arrow'].includes(tool)) {
        const isLine = tool === 'line' || tool === 'arrow';
        pdfSession.addContentObject(
          {
            type: tool,
            x: Math.max(12, cx - 60),
            y: Math.max(12, cy - (isLine ? 12 : 40)),
            width: 120,
            height: isLine ? 24 : 80,
          },
          `Add ${tool}`,
        );
        await onMutated(`Added ${tool}`);
      }
    } catch (error) {
      setStatus(error?.message || 'Unable to place object');
    }
  }

  function bindEvents() {
    for (const btn of document.querySelectorAll('[data-editor-tool]')) {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-editor-tool');
        if (tool === 'image') {
          $('#editor-image-input').click();
          return;
        }
        pdfSession.setActiveTool(tool);
        syncToolButtons();
        renderOverlay();
        setStatus(
          tool === 'select' ? 'Select tool active' : `Click page to place ${tool}`,
        );
      });
    }

    $('#editor-image-input').addEventListener('change', async (event) => {
      const file = event.target.files[0];
      event.target.value = '';
      if (!file || !pdfSession.isLoaded) {
        return;
      }
      try {
        setStatus('Loading image locally…');
        const info = await decodeAndNormalizeImage(file);
        const asset = pdfSession.registerImageAsset(info);
        const page = pdfSession.getCurrentPageDescriptor();
        const maxW = Math.min(220, page.width * 0.6);
        const scale = maxW / Math.max(1, info.width);
        const w = Math.round(info.width * scale);
        const h = Math.round(info.height * scale);
        pdfSession.addContentObject(
          {
            type: 'image',
            assetId: asset.assetId,
            x: Math.max(12, (page.width - w) / 2),
            y: Math.max(12, (page.height - h) / 2),
            width: w,
            height: h,
            lockAspect: true,
          },
          `Insert image ${info.name}`,
        );
        await onMutated(`Inserted ${info.name}`);
      } catch (error) {
        setStatus(error?.message || 'Unable to insert image');
      }
    });

    const commitProp = async (label, buildPatch) => {
      const obj = pdfSession.getSelectedObject();
      if (!obj) {
        return;
      }
      try {
        pdfSession.updateContentObject(obj.id, buildPatch(obj), label);
        await onMutated(label);
      } catch (error) {
        setStatus(error?.message || 'Invalid property value');
        syncPropertyInputs();
      }
    };

    $('#prop-x').addEventListener('change', () =>
      commitProp('Move object', () => ({ x: Number($('#prop-x').value) })),
    );
    $('#prop-y').addEventListener('change', () =>
      commitProp('Move object', () => ({ y: Number($('#prop-y').value) })),
    );
    $('#prop-w').addEventListener('change', () =>
      commitProp('Resize object', (obj) => {
        const w = Number($('#prop-w').value);
        if (obj.lockAspect) {
          const ratio = obj.width / Math.max(1, obj.height);
          return { width: w, height: Math.round((w / ratio) * 10) / 10 };
        }
        return { width: w };
      }),
    );
    $('#prop-h').addEventListener('change', () =>
      commitProp('Resize object', (obj) => {
        const h = Number($('#prop-h').value);
        if (obj.lockAspect) {
          const ratio = obj.width / Math.max(1, obj.height);
          return { height: h, width: Math.round(h * ratio * 10) / 10 };
        }
        return { height: h };
      }),
    );
    $('#prop-rot').addEventListener('change', () =>
      commitProp('Rotate object', () => ({ rotation: Number($('#prop-rot').value) })),
    );
    $('#prop-opacity').addEventListener('change', () =>
      commitProp('Change opacity', () => ({
        opacity: Number($('#prop-opacity').value) / 100,
      })),
    );
    $('#prop-lock-aspect').addEventListener('change', () =>
      commitProp('Toggle aspect lock', () => ({
        lockAspect: $('#prop-lock-aspect').checked,
      })),
    );

    $('#prop-text').addEventListener('change', () =>
      commitProp('Edit text', () => ({ text: $('#prop-text').value })),
    );
    $('#prop-font').addEventListener('change', () =>
      commitProp('Change font', () => ({ fontFamily: $('#prop-font').value })),
    );
    $('#prop-font-size').addEventListener('change', () =>
      commitProp('Change font size', () => ({
        fontSize: Number($('#prop-font-size').value),
      })),
    );
    $('#prop-bold').addEventListener('click', () =>
      commitProp('Toggle bold', (obj) => ({ bold: !obj.bold })),
    );
    $('#prop-italic').addEventListener('click', () =>
      commitProp('Toggle italic', (obj) => ({ italic: !obj.italic })),
    );
    $('#prop-align').addEventListener('change', () =>
      commitProp('Change alignment', () => ({ align: $('#prop-align').value })),
    );
    $('#prop-line-height').addEventListener('change', () =>
      commitProp('Change line spacing', () => ({
        lineHeight: Number($('#prop-line-height').value),
      })),
    );
    $('#prop-text-color').addEventListener('change', () =>
      commitProp('Change text color', () => ({ color: $('#prop-text-color').value })),
    );

    $('#prop-fill-color').addEventListener('change', () =>
      commitProp('Change fill color', () => ({
        fillColor: $('#prop-fill-color').value,
      })),
    );
    $('#prop-transparent-fill').addEventListener('change', () =>
      commitProp('Toggle transparent fill', () => ({
        transparentFill: $('#prop-transparent-fill').checked,
      })),
    );
    $('#prop-stroke-color').addEventListener('change', () =>
      commitProp('Change stroke color', () => ({
        strokeColor: $('#prop-stroke-color').value,
      })),
    );
    $('#prop-stroke-width').addEventListener('change', () =>
      commitProp('Change stroke width', () => ({
        strokeWidth: Number($('#prop-stroke-width').value),
      })),
    );

    for (const btn of document.querySelectorAll('[data-align-obj]')) {
      btn.addEventListener('click', async () => {
        const align = btn.getAttribute('data-align-obj');
        if (pdfSession.alignSelectedObject(align)) {
          await onMutated(`Aligned object (${align})`);
        }
      });
    }

    $('#editor-obj-duplicate').addEventListener('click', async () => {
      try {
        const created = pdfSession.duplicateSelectedObject();
        if (created) {
          await onMutated('Duplicated object');
        }
      } catch (error) {
        setStatus(error?.message || 'Unable to duplicate object');
      }
    });

    $('#editor-obj-delete').addEventListener('click', async () => {
      if (pdfSession.deleteSelectedObject() > 0) {
        await onMutated('Deleted object');
      }
    });

    $('#editor-layer-front').addEventListener('click', async () => {
      const id = pdfSession.selectedObjectId;
      if (id) {
        pdfSession.reorderObjectLayer(id, 'front');
        await onMutated('Brought object to front');
      }
    });

    $('#editor-layer-back').addEventListener('click', async () => {
      const id = pdfSession.selectedObjectId;
      if (id) {
        pdfSession.reorderObjectLayer(id, 'back');
        await onMutated('Sent object to back');
      }
    });
  }

  bindEvents();

  return {
    attachOverlay: (svgEl) => overlay.attach(svgEl),
    detachOverlay: () => overlay.detach(),
    setViewport: ({ pageMeta, cssWidth, cssHeight }) => {
      currentPageMeta = pageMeta;
      currentCssWidth = cssWidth;
      currentCssHeight = cssHeight;
      renderOverlay();
      syncPanels();
    },
    refresh: () => {
      renderOverlay();
      syncPanels();
    },
    releaseUnusedAssets: () => {
      const active = pdfSession.contentStore.getActiveAssetIds();
      overlay.releaseUnusedAssetUrls(active);
    },
    destroy: () => overlay.destroy(),
  };
}
