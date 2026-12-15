import { pdfPointToScreen, pdfRectToScreen } from '../editor/coordinates.js';
import { FONT_FAMILIES } from './limits.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

export class SvgCustomizationLayer {
  #svg = null;
  #objectUrls = new Map();

  attach(svgElement) {
    this.#svg = svgElement;
  }

  detach() {
    if (this.#svg) {
      this.#svg.replaceChildren();
      this.#svg = null;
    }
  }

  destroy() {
    this.detach();
    for (const url of this.#objectUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.#objectUrls.clear();
  }

  #getImageUrl(assetId, contentStore) {
    if (!contentStore) {
      return null;
    }
    let url = this.#objectUrls.get(assetId);
    if (!url) {
      const asset = contentStore.getAsset(assetId);
      if (!asset) {
        return null;
      }
      url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }));
      this.#objectUrls.set(assetId, url);
    }
    return url;
  }

  render({ placements = [], pageMeta, cssWidth, cssHeight, contentStore }) {
    if (!this.#svg) {
      return;
    }
    if (!pageMeta || !placements.length) {
      this.#svg.replaceChildren();
      return;
    }

    this.#svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`);
    this.#svg.style.width = `${cssWidth}px`;
    this.#svg.style.height = `${cssHeight}px`;
    this.#svg.replaceChildren();

    const bgGroup = svgEl('g', { 'data-cust-layer': 'background' });
    const fgGroup = svgEl('g', { 'data-cust-layer': 'foreground' });

    for (const item of placements) {
      const targetGroup = item.layer === 'background' ? bgGroup : fgGroup;

      if (item.kind === 'line') {
        const p1 = pdfPointToScreen(
          item.x1 - (pageMeta.originX || 0),
          item.y1 - (pageMeta.originY || 0),
          pageMeta,
        );
        const p2 = pdfPointToScreen(
          item.x2 - (pageMeta.originX || 0),
          item.y2 - (pageMeta.originY || 0),
          pageMeta,
        );
        targetGroup.append(
          svgEl('line', {
            x1: p1.x,
            y1: p1.y,
            x2: p2.x,
            y2: p2.y,
            stroke: item.color,
            'stroke-width': Math.max(0.5, item.thickness * pageMeta.scale),
            opacity: item.opacity,
          }),
        );
        continue;
      }

      const rect = pdfRectToScreen(
        {
          x: item.localX,
          y: item.localY,
          width: item.width,
          height: item.height,
        },
        pageMeta,
      );
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const totalRot = (item.rotation || 0) + (pageMeta.rotation || 0);
      const transform = totalRot ? `rotate(${totalRot} ${cx} ${cy})` : undefined;

      if (item.kind === 'image') {
        const url = this.#getImageUrl(item.assetId, contentStore);
        if (!url) {
          continue;
        }
        targetGroup.append(
          svgEl('image', {
            href: url,
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
            opacity: item.opacity,
            transform,
            preserveAspectRatio: 'none',
            'data-cust-id': item.customizationId,
            'data-cust-draft': item.isDraft ? 'true' : undefined,
          }),
        );
        continue;
      }

      const font = FONT_FAMILIES[item.fontFamily] || FONT_FAMILIES.helvetica;
      const textEl = svgEl('text', {
        x: rect.left,
        y: rect.top + item.fontSize * pageMeta.scale * 0.88,
        fill: item.color,
        opacity: item.opacity,
        'font-family': font.cssFamily,
        'font-size': item.fontSize * pageMeta.scale,
        'font-weight': item.bold ? 'bold' : 'normal',
        'font-style': item.italic ? 'italic' : 'normal',
        transform,
        'data-cust-id': item.customizationId,
        'data-cust-draft': item.isDraft ? 'true' : undefined,
      });
      textEl.textContent = item.text;
      targetGroup.append(textEl);
    }

    this.#svg.append(bgGroup, fgGroup);
  }
}
