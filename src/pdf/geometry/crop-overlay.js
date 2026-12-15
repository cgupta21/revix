import { pdfRectToScreen, screenDeltaToPdfDelta } from '../editor/coordinates.js';
import { constrainCropBox } from './boxes.js';
import { GEOMETRY_LIMITS } from './limits.js';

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

const CROP_HANDLES = [
  { id: 'nw', fx: 0, fy: 0, cursor: 'nwse-resize' },
  { id: 'n', fx: 0.5, fy: 0, cursor: 'ns-resize' },
  { id: 'ne', fx: 1, fy: 0, cursor: 'nesw-resize' },
  { id: 'e', fx: 1, fy: 0.5, cursor: 'ew-resize' },
  { id: 'se', fx: 1, fy: 1, cursor: 'nwse-resize' },
  { id: 's', fx: 0.5, fy: 1, cursor: 'ns-resize' },
  { id: 'sw', fx: 0, fy: 1, cursor: 'nesw-resize' },
  { id: 'w', fx: 0, fy: 0.5, cursor: 'ew-resize' },
];

export function computeCropOverlayLayout({ cropBox, pageMeta, cssWidth, cssHeight }) {
  const localCrop = {
    x: cropBox.x - (pageMeta.originX || 0),
    y: cropBox.y - (pageMeta.originY || 0),
    width: cropBox.width,
    height: cropBox.height,
  };
  const rect = pdfRectToScreen(localCrop, pageMeta);
  const maskPath =
    `M 0 0 H ${cssWidth} V ${cssHeight} H 0 Z ` +
    `M ${rect.left} ${rect.top} V ${rect.top + rect.height} ` +
    `H ${rect.left + rect.width} V ${rect.top} Z`;
  const handles = CROP_HANDLES.map((handle) => ({
    ...handle,
    x: rect.left + rect.width * handle.fx - 5,
    y: rect.top + rect.height * handle.fy - 5,
  }));
  return { rect, maskPath, handles };
}

export class SvgCropOverlay {
  #svg = null;
  #pageMeta = null;
  #boundsBox = null;
  #cropBox = null;
  #showGuides = true;
  #lockAspect = false;
  #gesture = null;
  #callbacks;

  constructor(callbacks) {
    this.#callbacks = callbacks;
  }

  attach(svgElement) {
    this.#svg = svgElement;
    this.#svg.addEventListener('pointerdown', this.#onPointerDown);
    this.#svg.addEventListener('pointermove', this.#onPointerMove);
    this.#svg.addEventListener('pointerup', this.#onPointerUp);
    this.#svg.addEventListener('pointercancel', this.#onPointerUp);
  }

  detach() {
    this.#gesture = null;
    if (this.#svg) {
      this.#svg.removeEventListener('pointerdown', this.#onPointerDown);
      this.#svg.removeEventListener('pointermove', this.#onPointerMove);
      this.#svg.removeEventListener('pointerup', this.#onPointerUp);
      this.#svg.removeEventListener('pointercancel', this.#onPointerUp);
      this.#svg.replaceChildren();
      this.#svg = null;
    }
  }

  destroy() {
    this.detach();
  }

  render({
    active,
    boundsBox,
    cropBox,
    pageMeta,
    cssWidth,
    cssHeight,
    showGuides = true,
    lockAspect = false,
  }) {
    if (!this.#svg) {
      return;
    }
    this.#svg.classList.toggle('is-cropping', Boolean(active));
    if (!active || !pageMeta || !cropBox || !boundsBox) {
      this.#svg.replaceChildren();
      return;
    }

    this.#pageMeta = pageMeta;
    this.#boundsBox = boundsBox;
    this.#cropBox = cropBox;
    this.#showGuides = Boolean(showGuides);
    this.#lockAspect = Boolean(lockAspect);

    this.#svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`);
    this.#svg.style.width = `${cssWidth}px`;
    this.#svg.style.height = `${cssHeight}px`;
    this.#svg.replaceChildren();

    const { rect, maskPath, handles } = computeCropOverlayLayout({
      cropBox,
      pageMeta,
      cssWidth,
      cssHeight,
    });

    // Darkened outer mask using evenodd fill-rule.
    this.#svg.append(
      svgEl('path', {
        class: 'crop-mask',
        d: maskPath,
        fill: 'rgba(16, 16, 16, 0.55)',
        'fill-rule': 'evenodd',
      }),
    );

    // Draggable interior crop box.
    this.#svg.append(
      svgEl('rect', {
        class: 'crop-rect',
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        fill: 'transparent',
        stroke: '#ffc93c',
        'stroke-width': 2,
        'data-crop-move': 'true',
        style: 'cursor: move;',
      }),
    );

    if (this.#showGuides) {
      for (const frac of [1 / 3, 2 / 3]) {
        const vx = rect.left + rect.width * frac;
        const hy = rect.top + rect.height * frac;
        this.#svg.append(
          svgEl('line', {
            x1: vx,
            y1: rect.top,
            x2: vx,
            y2: rect.top + rect.height,
            stroke: 'rgba(255, 201, 60, 0.45)',
            'stroke-width': 1,
            'stroke-dasharray': '3 3',
            'pointer-events': 'none',
          }),
        );
        this.#svg.append(
          svgEl('line', {
            x1: rect.left,
            y1: hy,
            x2: rect.left + rect.width,
            y2: hy,
            stroke: 'rgba(255, 201, 60, 0.45)',
            'stroke-width': 1,
            'stroke-dasharray': '3 3',
            'pointer-events': 'none',
          }),
        );
      }
    }

    for (const handle of handles) {
      this.#svg.append(
        svgEl('rect', {
          x: handle.x,
          y: handle.y,
          width: 10,
          height: 10,
          rx: 2,
          fill: '#ffc93c',
          stroke: '#2b2d21',
          'stroke-width': 1.5,
          'data-crop-handle': handle.id,
          style: `cursor: ${handle.cursor};`,
        }),
      );
    }
  }

  #onPointerDown = (event) => {
    if (!this.#pageMeta || !this.#cropBox || event.button !== 0) {
      return;
    }
    const handle = event.target?.getAttribute?.('data-crop-handle');
    const isMove = event.target?.getAttribute?.('data-crop-move');
    if (!handle && !isMove) {
      return;
    }
    event.preventDefault();
    try {
      this.#svg.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events.
    }
    this.#gesture = {
      pointerId: event.pointerId,
      kind: handle ? 'resize' : 'move',
      handle,
      startBox: { ...this.#cropBox },
      startClientX: event.clientX,
      startClientY: event.clientY,
      nextBox: null,
    };
  };

  #onPointerMove = (event) => {
    if (!this.#gesture || event.pointerId !== this.#gesture.pointerId) {
      return;
    }
    const g = this.#gesture;
    const dxScreen = event.clientX - g.startClientX;
    const dyScreen = event.clientY - g.startClientY;
    const { dx, dy } = screenDeltaToPdfDelta(dxScreen, dyScreen, this.#pageMeta);
    const minSize = GEOMETRY_LIMITS.minPageSizePt;

    if (g.kind === 'move') {
      g.nextBox = constrainCropBox(
        {
          x: g.startBox.x + dx,
          y: g.startBox.y + dy,
          width: g.startBox.width,
          height: g.startBox.height,
        },
        this.#boundsBox,
        { minSize },
      );
    } else {
      let { x, y, width, height } = g.startBox;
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
      const ratio = g.startBox.width / Math.max(1, g.startBox.height);
      g.nextBox = constrainCropBox({ x, y, width, height }, this.#boundsBox, {
        lockAspect: this.#lockAspect || event.shiftKey,
        targetRatio: ratio,
        minSize,
      });
    }

    if (g.nextBox) {
      this.#callbacks.onPreviewCrop(g.nextBox);
    }
  };

  #onPointerUp = (event) => {
    if (!this.#gesture || event.pointerId !== this.#gesture.pointerId) {
      return;
    }
    try {
      this.#svg.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if not captured.
    }
    const nextBox = this.#gesture.nextBox;
    this.#gesture = null;
    if (nextBox) {
      this.#callbacks.onCommitCropPreview(nextBox);
    }
  };
}
