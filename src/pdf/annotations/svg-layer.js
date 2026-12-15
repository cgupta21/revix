import {
  pdfPointToScreen,
  pdfRectToScreen,
  screenPointToPdf,
} from '../editor/coordinates.js';
import { TOOL_DEFAULTS } from './limits.js';
import { buildSmoothScreenPath } from './strokes.js';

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

const FREEHAND_TOOLS = new Set(['pen', 'pencil', 'freehand-highlighter']);

export class SvgAnnotationLayer {
  #svg = null;
  #pageMeta = null;
  #annotations = [];
  #selectedAnnotationId = null;
  #activeTool = 'select';
  #toolStyle = { ...TOOL_DEFAULTS.pen };
  #activeStroke = null;
  #livePathEl = null;
  #callbacks;

  constructor(callbacks) {
    this.#callbacks = callbacks;
  }

  attach(svgElement) {
    this.#svg = svgElement;
    this.#svg.addEventListener('pointerdown', this.#onPointerDown);
    this.#svg.addEventListener('pointermove', this.#onPointerMove);
    this.#svg.addEventListener('pointerup', this.#onPointerUp);
    this.#svg.addEventListener('pointercancel', this.#onPointerCancel);
    this.#svg.addEventListener('lostpointercapture', this.#onLostPointerCapture);
  }

  detach() {
    this.#cancelActiveStroke();
    if (this.#svg) {
      this.#svg.removeEventListener('pointerdown', this.#onPointerDown);
      this.#svg.removeEventListener('pointermove', this.#onPointerMove);
      this.#svg.removeEventListener('pointerup', this.#onPointerUp);
      this.#svg.removeEventListener('pointercancel', this.#onPointerCancel);
      this.#svg.removeEventListener('lostpointercapture', this.#onLostPointerCapture);
      this.#svg.replaceChildren();
      this.#svg = null;
    }
  }

  destroy() {
    this.detach();
  }

  #cancelActiveStroke() {
    if (this.#livePathEl) {
      this.#livePathEl.remove();
      this.#livePathEl = null;
    }
    this.#activeStroke = null;
  }

  render({
    annotations,
    selectedAnnotationId,
    pageMeta,
    cssWidth,
    cssHeight,
    activeTool,
    toolStyle,
  }) {
    if (!this.#svg || !pageMeta) {
      return;
    }
    this.#annotations = annotations || [];
    this.#selectedAnnotationId = selectedAnnotationId || null;
    this.#pageMeta = pageMeta;
    this.#activeTool = activeTool || 'select';
    this.#toolStyle = toolStyle || { ...TOOL_DEFAULTS.pen };

    const isDrawOrErase =
      FREEHAND_TOOLS.has(this.#activeTool) ||
      this.#activeTool === 'eraser' ||
      this.#activeTool === 'note';

    this.#svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`);
    this.#svg.style.width = `${cssWidth}px`;
    this.#svg.style.height = `${cssHeight}px`;
    this.#svg.classList.toggle('is-drawing', isDrawOrErase);
    this.#svg.classList.toggle('is-interactive-select', this.#activeTool === 'select');
    this.#svg.replaceChildren();

    const originX = pageMeta.originX || 0;
    const originY = pageMeta.originY || 0;

    for (const ann of this.#annotations) {
      const isSelected = ann.id === this.#selectedAnnotationId;
      const group = svgEl('g', {
        'data-annotation-id': ann.id,
        'data-annotation-type': ann.type,
        class: isSelected ? 'ann-item is-selected' : 'ann-item',
        style:
          this.#activeTool === 'select' || this.#activeTool === 'eraser'
            ? 'cursor: pointer;'
            : undefined,
      });

      if (ann.type === 'ink') {
        const screenPts = ann.points.map((pt) =>
          pdfPointToScreen(originX + pt.x, originY + pt.y, pageMeta),
        );
        const d = buildSmoothScreenPath(screenPts);
        group.append(
          svgEl('path', {
            d,
            fill: 'none',
            stroke: ann.color,
            'stroke-width': Math.max(1, ann.strokeWidth * pageMeta.scale),
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            opacity: ann.opacity,
          }),
        );
      } else if (
        ann.type === 'highlight' ||
        ann.type === 'underline' ||
        ann.type === 'strikethrough'
      ) {
        for (const q of ann.quads) {
          const rect = pdfRectToScreen(q, pageMeta);
          if (ann.type === 'highlight') {
            group.append(
              svgEl('rect', {
                x: rect.left,
                y: rect.top,
                width: rect.width,
                height: rect.height,
                fill: ann.color,
                opacity: ann.opacity,
              }),
            );
          } else {
            const lineY =
              ann.type === 'underline'
                ? rect.top + rect.height - 1
                : rect.top + rect.height * 0.52;
            group.append(
              svgEl('line', {
                x1: rect.left,
                y1: lineY,
                x2: rect.left + rect.width,
                y2: lineY,
                stroke: ann.color,
                'stroke-width': Math.max(1.5, ann.strokeWidth * pageMeta.scale),
                opacity: ann.opacity,
              }),
            );
          }
        }
      } else if (ann.type === 'note') {
        const pt = pdfPointToScreen(originX + ann.x, originY + ann.y, pageMeta);
        group.append(
          svgEl('rect', {
            x: pt.x - 10,
            y: pt.y - 10,
            width: 20,
            height: 20,
            rx: 4,
            fill: ann.color,
            stroke: isSelected ? '#ffffff' : '#2b2d21',
            'stroke-width': isSelected ? 2 : 1.5,
            opacity: ann.opacity,
          }),
        );
        const iconText = svgEl('text', {
          x: pt.x,
          y: pt.y + 4,
          'text-anchor': 'middle',
          'font-size': 11,
          'font-weight': 'bold',
          fill: '#2b2d21',
        });
        iconText.textContent = 'N';
        group.append(iconText);

        if (!ann.collapsed && ann.text) {
          const boxX = Math.min(cssWidth - 150, pt.x + 14);
          const boxY = Math.max(4, pt.y - 12);
          group.append(
            svgEl('rect', {
              x: boxX,
              y: boxY,
              width: 142,
              height: 36,
              rx: 4,
              fill: '#fffbe6',
              stroke: '#2b2d21',
              'stroke-width': 1,
            }),
          );
          const preview = svgEl('text', {
            x: boxX + 6,
            y: boxY + 21,
            'font-size': 10,
            fill: '#2b2d21',
          });
          preview.textContent =
            ann.text.length > 22 ? `${ann.text.slice(0, 21)}…` : ann.text;
          group.append(preview);
        }
      }

      if (isSelected && ann.type !== 'note') {
        group.append(
          svgEl('circle', {
            cx: 8,
            cy: 8,
            r: 4,
            fill: '#ffc93c',
            stroke: '#2b2d21',
            'stroke-width': 1,
          }),
        );
      }

      this.#svg.append(group);
    }
  }

  #getLocalPdfPoint(event) {
    const box = this.#svg.getBoundingClientRect();
    const sx = event.clientX - box.left;
    const sy = event.clientY - box.top;
    const pt = screenPointToPdf(sx, sy, this.#pageMeta);
    return {
      screen: { x: sx, y: sy },
      pdf: {
        x: pt.x - (this.#pageMeta.originX || 0),
        y: pt.y - (this.#pageMeta.originY || 0),
      },
    };
  }

  #onPointerDown = (event) => {
    if (!this.#pageMeta || event.button !== 0) {
      return;
    }

    const annGroup = event.target?.closest?.('[data-annotation-id]');
    if (this.#activeTool === 'select') {
      if (annGroup) {
        event.preventDefault();
        this.#callbacks.onSelectAnnotation(annGroup.getAttribute('data-annotation-id'));
      } else {
        this.#callbacks.onSelectAnnotation(null);
      }
      return;
    }

    const { screen, pdf } = this.#getLocalPdfPoint(event);

    if (this.#activeTool === 'note') {
      event.preventDefault();
      if (annGroup && annGroup.getAttribute('data-annotation-type') === 'note') {
        this.#callbacks.onSelectAnnotation(annGroup.getAttribute('data-annotation-id'));
        return;
      }
      this.#callbacks.onPlaceNote(pdf);
      return;
    }

    if (this.#activeTool === 'eraser') {
      event.preventDefault();
      try {
        this.#svg.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors on synthetic test events.
      }
      this.#activeStroke = { mode: 'eraser', pointerId: event.pointerId };
      this.#callbacks.onEraseAt(pdf);
      return;
    }

    if (FREEHAND_TOOLS.has(this.#activeTool)) {
      event.preventDefault();
      try {
        this.#svg.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors on synthetic test events.
      }
      this.#activeStroke = {
        mode: 'draw',
        subtype: this.#activeTool,
        pointerId: event.pointerId,
        pdfPoints: [pdf],
        screenPoints: [screen],
      };
      this.#livePathEl = svgEl('path', {
        d: buildSmoothScreenPath([screen]),
        fill: 'none',
        stroke: this.#toolStyle.color,
        'stroke-width': Math.max(1, this.#toolStyle.strokeWidth * this.#pageMeta.scale),
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        opacity: this.#toolStyle.opacity,
      });
      this.#svg.append(this.#livePathEl);
    }
  };

  #onPointerMove = (event) => {
    if (!this.#activeStroke || event.pointerId !== this.#activeStroke.pointerId) {
      return;
    }
    const { screen, pdf } = this.#getLocalPdfPoint(event);
    if (this.#activeStroke.mode === 'eraser') {
      this.#callbacks.onEraseAt(pdf);
      return;
    }
    const lastScreen =
      this.#activeStroke.screenPoints[this.#activeStroke.screenPoints.length - 1];
    if (Math.hypot(screen.x - lastScreen.x, screen.y - lastScreen.y) < 1.5) {
      return;
    }
    this.#activeStroke.screenPoints.push(screen);
    this.#activeStroke.pdfPoints.push(pdf);
    if (this.#livePathEl) {
      this.#livePathEl.setAttribute(
        'd',
        buildSmoothScreenPath(this.#activeStroke.screenPoints),
      );
    }
  };

  #onPointerUp = (event) => {
    if (!this.#activeStroke || event.pointerId !== this.#activeStroke.pointerId) {
      return;
    }
    try {
      this.#svg.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if not captured.
    }
    const stroke = this.#activeStroke;
    this.#cancelActiveStroke();
    if (stroke.mode === 'draw' && stroke.pdfPoints.length >= 1) {
      this.#callbacks.onCommitStroke({
        subtype: stroke.subtype,
        points: stroke.pdfPoints,
      });
    }
  };

  #onPointerCancel = () => {
    this.#cancelActiveStroke();
  };

  #onLostPointerCapture = () => {
    if (this.#activeStroke && this.#activeStroke.mode === 'draw') {
      const stroke = this.#activeStroke;
      this.#cancelActiveStroke();
      if (stroke.pdfPoints.length >= 2) {
        this.#callbacks.onCommitStroke({
          subtype: stroke.subtype,
          points: stroke.pdfPoints,
        });
      }
      return;
    }
    this.#cancelActiveStroke();
  };
}
