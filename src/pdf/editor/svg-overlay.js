import { normalizeRotation } from '../limits.js';
import {
  pdfRectToScreen,
  screenDeltaToPdfDelta,
  screenPointToPdf,
} from './coordinates.js';
import { EDITOR_LIMITS, FONT_FAMILIES, wrapTextLines } from './limits.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null) {
      el.setAttribute(key, String(val));
    }
  }
  return el;
}

const RESIZE_HANDLES = [
  { id: 'nw', fx: 0, fy: 0, cursor: 'nwse-resize' },
  { id: 'n', fx: 0.5, fy: 0, cursor: 'ns-resize' },
  { id: 'ne', fx: 1, fy: 0, cursor: 'nesw-resize' },
  { id: 'e', fx: 1, fy: 0.5, cursor: 'ew-resize' },
  { id: 'se', fx: 1, fy: 1, cursor: 'nwse-resize' },
  { id: 's', fx: 0.5, fy: 1, cursor: 'ns-resize' },
  { id: 'sw', fx: 0, fy: 1, cursor: 'nesw-resize' },
  { id: 'w', fx: 0, fy: 0.5, cursor: 'ew-resize' },
];

export class SvgEditorOverlay {
  #svg = null;
  #assetUrls = new Map();
  #pageMeta = null;
  #objects = [];
  #selectedObjectId = null;
  #editMode = false;
  #activeTool = 'select';
  #gesture = null;
  #callbacks;

  constructor(callbacks) {
    this.#callbacks = callbacks;
  }

  attach(svgElement) {
    this.#svg = svgElement;
    this.#svg.addEventListener('pointerdown', this.#onPointerDown);
    window.addEventListener('pointermove', this.#onPointerMove);
    window.addEventListener('pointerup', this.#onPointerUp);
    window.addEventListener('pointercancel', this.#onPointerUp);
  }

  detach() {
    if (this.#svg) {
      this.#svg.removeEventListener('pointerdown', this.#onPointerDown);
      this.#svg.replaceChildren();
      this.#svg = null;
    }
    window.removeEventListener('pointermove', this.#onPointerMove);
    window.removeEventListener('pointerup', this.#onPointerUp);
    window.removeEventListener('pointercancel', this.#onPointerUp);
    this.#gesture = null;
  }

  #getAssetUrl(assetId, contentStore) {
    if (this.#assetUrls.has(assetId)) {
      return this.#assetUrls.get(assetId);
    }
    const asset = contentStore?.getAsset(assetId);
    if (!asset) {
      return '';
    }
    const url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }));
    this.#assetUrls.set(assetId, url);
    return url;
  }

  releaseUnusedAssetUrls(activeIds) {
    for (const [assetId, url] of [...this.#assetUrls.entries()]) {
      if (!activeIds.has(assetId)) {
        URL.revokeObjectURL(url);
        this.#assetUrls.delete(assetId);
      }
    }
  }

  destroy() {
    this.detach();
    for (const url of this.#assetUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.#assetUrls.clear();
  }

  render({
    objects,
    selectedObjectId,
    pageMeta,
    cssWidth,
    cssHeight,
    editMode,
    activeTool,
    contentStore,
  }) {
    if (!this.#svg || !pageMeta) {
      return;
    }
    this.#objects = objects || [];
    this.#selectedObjectId = selectedObjectId || null;
    this.#pageMeta = pageMeta;
    this.#editMode = Boolean(editMode);
    this.#activeTool = activeTool || 'select';

    this.#svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`);
    this.#svg.style.width = `${cssWidth}px`;
    this.#svg.style.height = `${cssHeight}px`;
    this.#svg.classList.toggle('is-editing', this.#editMode);
    this.#svg.replaceChildren();

    const objectsLayer = svgEl('g', { class: 'editor-objects-layer' });

    for (const obj of this.#objects) {
      const rect = pdfRectToScreen(obj, pageMeta);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const visualRot = normalizeRotation(obj.rotation + (pageMeta.rotation || 0));
      const group = svgEl('g', {
        'data-object-id': obj.id,
        opacity: obj.opacity,
        transform: visualRot ? `rotate(${visualRot} ${cx} ${cy})` : undefined,
        style: this.#editMode ? 'cursor: move;' : undefined,
      });

      if (obj.type === 'text') {
        this.#appendTextSvg(group, obj, rect, pageMeta.scale);
      } else if (obj.type === 'image') {
        const href = this.#getAssetUrl(obj.assetId, contentStore);
        group.append(
          svgEl('image', {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
            href,
            preserveAspectRatio: 'none',
          }),
        );
      } else if (obj.type === 'rect' || obj.type === 'rounded-rect') {
        const radius =
          obj.type === 'rounded-rect' ? obj.cornerRadius * pageMeta.scale : 0;
        group.append(
          svgEl('rect', {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
            rx: radius,
            ry: radius,
            fill: obj.transparentFill ? 'none' : obj.fillColor,
            stroke: obj.strokeWidth > 0 ? obj.strokeColor : 'none',
            'stroke-width': obj.strokeWidth * pageMeta.scale,
          }),
        );
      } else if (obj.type === 'ellipse') {
        group.append(
          svgEl('ellipse', {
            cx,
            cy,
            rx: Math.max(1, rect.width / 2),
            cy: cy,
            ry: Math.max(1, rect.height / 2),
            fill: obj.transparentFill ? 'none' : obj.fillColor,
            stroke: obj.strokeWidth > 0 ? obj.strokeColor : 'none',
            'stroke-width': obj.strokeWidth * pageMeta.scale,
          }),
        );
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        this.#appendLineSvg(group, obj, rect, pageMeta.scale);
      }

      objectsLayer.append(group);
    }

    this.#svg.append(objectsLayer);

    if (this.#editMode && this.#selectedObjectId) {
      const selected = this.#objects.find((item) => item.id === this.#selectedObjectId);
      if (selected) {
        this.#appendSelectionChrome(selected, pageMeta);
      }
    }
  }

  #appendTextSvg(group, obj, rect, scale) {
    const fontPx = obj.fontSize * scale;
    const linePx = fontPx * obj.lineHeight;
    const lines = wrapTextLines(obj.text, obj.width, obj.fontSize, obj.fontFamily);
    const cssFamily = FONT_FAMILIES[obj.fontFamily]?.cssFamily || 'sans-serif';

    // Transparent hit rect so clicking anywhere inside the text box selects it.
    group.append(
      svgEl('rect', {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        fill: 'transparent',
      }),
    );

    const anchor =
      obj.align === 'center' ? 'middle' : obj.align === 'right' ? 'end' : 'start';
    const textX =
      obj.align === 'center'
        ? rect.left + rect.width / 2
        : obj.align === 'right'
          ? rect.left + rect.width - 2 * scale
          : rect.left + 2 * scale;

    const textEl = svgEl('text', {
      x: textX,
      y: rect.top + fontPx,
      fill: obj.color,
      'font-family': cssFamily,
      'font-size': fontPx,
      'font-weight': obj.bold ? 'bold' : 'normal',
      'font-style': obj.italic ? 'italic' : 'normal',
      'text-anchor': anchor,
      'xml:space': 'preserve',
      'aria-label': obj.text,
    });

    lines.forEach((line, idx) => {
      const tspan = svgEl('tspan', {
        x: textX,
        dy: idx === 0 ? 0 : linePx,
      });
      tspan.textContent = line || ' ';
      textEl.append(tspan);
    });
    group.append(textEl);
  }

  #appendLineSvg(group, obj, rect, scale) {
    const yMid = rect.top + rect.height / 2;
    const x1 = rect.left;
    const x2 = rect.left + rect.width;
    const sw = Math.max(1, obj.strokeWidth * scale);

    // Hit box for easy selection.
    group.append(
      svgEl('rect', {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        fill: 'transparent',
      }),
    );

    if (obj.type === 'arrow' && rect.width > 10 * scale) {
      const headLen = Math.min(rect.width * 0.4, Math.max(8 * scale, sw * 4));
      const headHalf = headLen * 0.45;
      group.append(
        svgEl('line', {
          x1,
          y1: yMid,
          x2: x2 - headLen * 0.8,
          y2: yMid,
          stroke: obj.strokeColor,
          'stroke-width': sw,
          'stroke-linecap': 'round',
        }),
      );
      group.append(
        svgEl('polygon', {
          points: `${x2},${yMid} ${x2 - headLen},${yMid - headHalf} ${x2 - headLen},${yMid + headHalf}`,
          fill: obj.strokeColor,
        }),
      );
    } else {
      group.append(
        svgEl('line', {
          x1,
          y1: yMid,
          x2,
          y2: yMid,
          stroke: obj.strokeColor,
          'stroke-width': sw,
          'stroke-linecap': 'round',
        }),
      );
    }
  }

  #appendSelectionChrome(obj, pageMeta) {
    const rect = pdfRectToScreen(obj, pageMeta);
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const visualRot = normalizeRotation(obj.rotation + (pageMeta.rotation || 0));

    const chrome = svgEl('g', {
      class: 'editor-selection-chrome',
      transform: visualRot ? `rotate(${visualRot} ${cx} ${cy})` : undefined,
    });

    chrome.append(
      svgEl('rect', {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        fill: 'none',
        stroke: '#ffc93c',
        'stroke-width': 1.5,
        'stroke-dasharray': '4 3',
      }),
    );

    const rotY = rect.top - 22;
    chrome.append(
      svgEl('line', {
        x1: cx,
        y1: rect.top,
        x2: cx,
        y2: rotY,
        stroke: '#ffc93c',
        'stroke-width': 1.5,
      }),
    );
    chrome.append(
      svgEl('circle', {
        cx,
        cy: rotY,
        r: 5,
        fill: '#2b2d21',
        stroke: '#ffc93c',
        'stroke-width': 1.5,
        'data-handle': 'rotate',
        style: 'cursor: grab;',
      }),
    );

    for (const handle of RESIZE_HANDLES) {
      const hx = rect.left + rect.width * handle.fx;
      const hy = rect.top + rect.height * handle.fy;
      chrome.append(
        svgEl('rect', {
          x: hx - 4,
          y: hy - 4,
          width: 8,
          height: 8,
          rx: 1.5,
          fill: '#ffc93c',
          stroke: '#2b2d21',
          'stroke-width': 1,
          'data-handle': handle.id,
          style: `cursor: ${handle.cursor};`,
        }),
      );
    }

    this.#svg.append(chrome);
  }

  #getLocalCoords(event) {
    const box = this.#svg.getBoundingClientRect();
    return {
      x: event.clientX - box.left,
      y: event.clientY - box.top,
    };
  }

  #onPointerDown = (event) => {
    if (!this.#editMode || !this.#pageMeta || event.button !== 0) {
      return;
    }
    const target = event.target;
    const handle = target?.getAttribute?.('data-handle');
    const objGroup = target?.closest?.('[data-object-id]');
    const local = this.#getLocalCoords(event);

    if (handle && this.#selectedObjectId) {
      const obj = this.#objects.find((item) => item.id === this.#selectedObjectId);
      if (!obj) {
        return;
      }
      event.preventDefault();
      this.#gesture = {
        kind: handle === 'rotate' ? 'rotate' : 'resize',
        handle,
        objectId: obj.id,
        startObj: { ...obj },
        currentPatch: null,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startLocal: local,
      };
      return;
    }

    if (objGroup) {
      const objectId = objGroup.getAttribute('data-object-id');
      const obj = this.#objects.find((item) => item.id === objectId);
      if (!obj) {
        return;
      }
      event.preventDefault();
      this.#callbacks.onSelectObject(objectId);
      if (event.detail === 2 && obj.type === 'text') {
        this.#callbacks.onRequestTextEdit(obj);
        return;
      }
      this.#gesture = {
        kind: 'move',
        objectId,
        startObj: { ...obj },
        currentPatch: null,
        startClientX: event.clientX,
        startClientY: event.clientY,
      };
      return;
    }

    if (this.#activeTool !== 'select') {
      event.preventDefault();
      const pdfPt = screenPointToPdf(local.x, local.y, this.#pageMeta);
      this.#callbacks.onPlaceToolAt(this.#activeTool, pdfPt);
      return;
    }

    this.#callbacks.onSelectObject(null);
  };

  #onPointerMove = (event) => {
    if (!this.#gesture || !this.#pageMeta) {
      return;
    }
    const g = this.#gesture;
    const dxScreen = event.clientX - g.startClientX;
    const dyScreen = event.clientY - g.startClientY;

    if (g.kind === 'move') {
      const { dx, dy } = screenDeltaToPdfDelta(dxScreen, dyScreen, this.#pageMeta);
      g.currentPatch = {
        x: Math.round((g.startObj.x + dx) * 10) / 10,
        y: Math.round((g.startObj.y + dy) * 10) / 10,
      };
    } else if (g.kind === 'resize') {
      const { dx, dy } = screenDeltaToPdfDelta(dxScreen, dyScreen, this.#pageMeta);
      const minSize = EDITOR_LIMITS.minObjectSizePt;
      let { x, y, width, height } = g.startObj;
      const ratio = g.startObj.width / Math.max(1, g.startObj.height);
      const lock = g.startObj.lockAspect || event.shiftKey;

      if (g.handle.includes('e')) {
        width = Math.max(minSize, width + dx);
      }
      if (g.handle.includes('w')) {
        const nextW = Math.max(minSize, width - dx);
        x = x + (width - nextW);
        width = nextW;
      }
      if (g.handle.includes('n')) {
        height = Math.max(minSize, height + dy);
      }
      if (g.handle.includes('s')) {
        const nextH = Math.max(minSize, height - dy);
        y = y + (height - nextH);
        height = nextH;
      }
      if (lock && g.handle.length === 2) {
        height = Math.max(minSize, width / ratio);
      }
      g.currentPatch = {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        width: Math.round(width * 10) / 10,
        height: Math.round(height * 10) / 10,
      };
    } else if (g.kind === 'rotate') {
      const rect = pdfRectToScreen(g.startObj, this.#pageMeta);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const local = this.#getLocalCoords(event);
      const angle = (Math.atan2(local.y - cy, local.x - cx) * 180) / Math.PI + 90;
      const snapped = event.shiftKey ? Math.round(angle / 15) * 15 : Math.round(angle);
      const nextRot = normalizeRotation(snapped - (this.#pageMeta.rotation || 0));
      g.currentPatch = { rotation: nextRot };
    }

    if (g.currentPatch) {
      this.#callbacks.onPreviewGesture(g.objectId, g.currentPatch);
    }
  };

  #onPointerUp = () => {
    if (!this.#gesture) {
      return;
    }
    const g = this.#gesture;
    this.#gesture = null;
    if (g.currentPatch) {
      const label =
        g.kind === 'move'
          ? 'Move object'
          : g.kind === 'resize'
            ? 'Resize object'
            : 'Rotate object';
      this.#callbacks.onCommitGesture(label, g.objectId, g.currentPatch);
    }
  };
}
