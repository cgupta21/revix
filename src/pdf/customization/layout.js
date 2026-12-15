import {
  CustomizationError,
  computePageNumberingMap,
  formatPageNumber,
  resolveDynamicText,
  resolvePageScopeTargets,
} from './dynamic-fields.js';
import { CUSTOMIZATION_LIMITS, measureTextWidth } from './limits.js';

function getPageBox(page) {
  return (
    page.geometry?.cropBox ||
    page.cropBox ||
    page.originalCropBox ||
    page.mediaBox || { x: 0, y: 0, width: page.width, height: page.height }
  );
}

function getAlignmentAnchor(
  alignment,
  boxWidth,
  boxHeight,
  itemWidth,
  itemHeight,
  pad = 24,
) {
  let x = (boxWidth - itemWidth) / 2;
  let y = (boxHeight - itemHeight) / 2;

  if (alignment.includes('left')) {
    x = pad;
  } else if (alignment.includes('right')) {
    x = boxWidth - itemWidth - pad;
  }

  if (alignment.includes('top')) {
    y = boxHeight - itemHeight - pad;
  } else if (alignment.includes('bottom')) {
    y = pad;
  }

  return { x, y };
}

function buildTiledPositions(
  boxWidth,
  boxHeight,
  itemW,
  itemH,
  spacingX,
  spacingY,
  offsetX,
  offsetY,
) {
  const stepX = Math.max(CUSTOMIZATION_LIMITS.minTileSpacingPt, spacingX);
  const stepY = Math.max(CUSTOMIZATION_LIMITS.minTileSpacingPt, spacingY);
  const positions = [];
  const startX = (boxWidth % stepX) / 2 - itemW / 2 + offsetX;
  const startY = (boxHeight % stepY) / 2 - itemH / 2 + offsetY;

  for (let y = startY; y < boxHeight + itemH; y += stepY) {
    for (let x = startX; x < boxWidth + itemW; x += stepX) {
      positions.push({ x, y });
      if (positions.length >= CUSTOMIZATION_LIMITS.maxTilesPerPage) {
        return positions;
      }
    }
  }
  return positions;
}

export function computeCustomizationPlacementsForPage(
  customization,
  {
    page,
    pageNumber = 1,
    totalPages = 1,
    filename = 'document.pdf',
    dateString,
    contentStore = null,
  },
) {
  const box = getPageBox(page);
  const bw = box.width;
  const bh = box.height;
  const ox = box.x || 0;
  const oy = box.y || 0;
  const layer = customization.layer || 'foreground';

  if (customization.type === 'text-watermark') {
    const text = resolveDynamicText(customization.text, {
      pageNumber,
      totalPages,
      filename,
      dateString: dateString || customization.dateString,
    });
    const refDiag = Math.hypot(612, 792);
    const pageDiag = Math.hypot(bw, bh);
    const propFactor = customization.proportionalScale ? pageDiag / refDiag : 1;
    const fontSize = Math.max(
      CUSTOMIZATION_LIMITS.minFontSize,
      Math.min(
        CUSTOMIZATION_LIMITS.maxFontSize,
        customization.fontSize * customization.scale * propFactor,
      ),
    );
    const textW = Math.max(
      10,
      measureTextWidth(text, fontSize, customization.fontFamily),
    );
    const textH = fontSize * 1.15;

    const coords = customization.tiled
      ? buildTiledPositions(
          bw,
          bh,
          textW,
          textH,
          customization.tileSpacingX,
          customization.tileSpacingY,
          customization.offsetX,
          customization.offsetY,
        )
      : [
          (() => {
            const a = getAlignmentAnchor(customization.alignment, bw, bh, textW, textH);
            return {
              x: a.x + customization.offsetX,
              y: a.y + customization.offsetY,
            };
          })(),
        ];

    return coords.map((pos) => ({
      kind: 'text',
      layer,
      customizationId: customization.id,
      text,
      x: ox + pos.x,
      y: oy + pos.y,
      localX: pos.x,
      localY: pos.y,
      width: textW,
      height: textH,
      fontFamily: customization.fontFamily,
      fontSize,
      bold: customization.bold,
      italic: customization.italic,
      color: customization.color,
      opacity: customization.opacity,
      rotation: customization.rotation,
    }));
  }

  if (customization.type === 'image-watermark') {
    const asset = contentStore?.getAsset(customization.assetId);
    if (!asset) {
      throw new CustomizationError(
        'missing_asset',
        'Image watermark asset is no longer available.',
      );
    }
    const aspect = asset.width / Math.max(1, asset.height);
    const baseMaxW = bw * 0.45 * customization.scale;
    const itemW = Math.max(16, Math.min(bw * 0.95, baseMaxW));
    const itemH = Math.max(16, itemW / Math.max(0.05, aspect));

    const coords = customization.tiled
      ? buildTiledPositions(
          bw,
          bh,
          itemW,
          itemH,
          customization.tileSpacingX,
          customization.tileSpacingY,
          customization.offsetX,
          customization.offsetY,
        )
      : [
          (() => {
            const a = getAlignmentAnchor(customization.alignment, bw, bh, itemW, itemH);
            return {
              x: a.x + customization.offsetX,
              y: a.y + customization.offsetY,
            };
          })(),
        ];

    return coords.map((pos) => ({
      kind: 'image',
      layer,
      customizationId: customization.id,
      assetId: customization.assetId,
      x: ox + pos.x,
      y: oy + pos.y,
      localX: pos.x,
      localY: pos.y,
      width: itemW,
      height: itemH,
      opacity: customization.opacity,
      rotation: customization.rotation,
    }));
  }

  if (customization.type === 'header' || customization.type === 'footer') {
    const isHeader = customization.type === 'header';
    const marginX = customization.marginX;
    const availW = bw - marginX * 2;
    if (availW < 36 || bh < customization.edgeOffset + customization.fontSize + 24) {
      throw new CustomizationError(
        'insufficient_space',
        `Page dimensions (${Math.round(bw)} × ${Math.round(bh)} pt) leave insufficient space for ${customization.type}.`,
      );
    }

    const slots = [
      { align: 'left', raw: customization.leftText },
      { align: 'center', raw: customization.centerText },
      { align: 'right', raw: customization.rightText },
    ].map((slot) => {
      const expanded = slot.raw.trim()
        ? resolveDynamicText(slot.raw, {
            pageNumber,
            totalPages,
            filename,
            dateString: dateString || customization.dateString,
          })
        : '';
      const width = expanded
        ? measureTextWidth(expanded, customization.fontSize, customization.fontFamily)
        : 0;
      return { ...slot, text: expanded, width };
    });

    const totalSlotWidth = slots.reduce((sum, s) => sum + s.width, 0);
    if (totalSlotWidth > availW * 0.98) {
      throw new CustomizationError(
        'layout_overlap',
        `${isHeader ? 'Header' : 'Footer'} text slots exceed available page width.`,
      );
    }
    const leftSlot = slots[0];
    const centerSlot = slots[1];
    const rightSlot = slots[2];
    if (
      leftSlot.text &&
      centerSlot.text &&
      marginX + leftSlot.width + 8 > bw / 2 - centerSlot.width / 2
    ) {
      throw new CustomizationError(
        'layout_overlap',
        `${isHeader ? 'Header' : 'Footer'} left and center text overlap.`,
      );
    }
    if (
      centerSlot.text &&
      rightSlot.text &&
      bw / 2 + centerSlot.width / 2 + 8 > bw - marginX - rightSlot.width
    ) {
      throw new CustomizationError(
        'layout_overlap',
        `${isHeader ? 'Header' : 'Footer'} center and right text overlap.`,
      );
    }

    const baselineY = isHeader
      ? bh - customization.edgeOffset - customization.fontSize
      : customization.edgeOffset;

    const placements = [];
    for (const slot of slots) {
      if (!slot.text) {
        continue;
      }
      let localX = marginX;
      if (slot.align === 'center') {
        localX = (bw - slot.width) / 2;
      } else if (slot.align === 'right') {
        localX = bw - marginX - slot.width;
      }
      placements.push({
        kind: 'text',
        layer: 'foreground',
        customizationId: customization.id,
        text: slot.text,
        x: ox + localX,
        y: oy + baselineY,
        localX,
        localY: baselineY,
        width: slot.width,
        height: customization.fontSize * 1.15,
        fontFamily: customization.fontFamily,
        fontSize: customization.fontSize,
        bold: customization.bold,
        italic: customization.italic,
        color: customization.color,
        opacity: customization.opacity,
        rotation: 0,
      });
    }

    if (customization.separatorEnabled) {
      const lineY = isHeader ? baselineY - 4 : baselineY + customization.fontSize + 4;
      placements.push({
        kind: 'line',
        layer: 'foreground',
        customizationId: customization.id,
        x1: ox + marginX,
        y1: oy + lineY,
        x2: ox + bw - marginX,
        y2: oy + lineY,
        localX1: marginX,
        localY1: lineY,
        localX2: bw - marginX,
        localY2: lineY,
        color: customization.separatorColor,
        thickness: customization.separatorThickness,
        opacity: customization.opacity,
      });
    }
    return placements;
  }

  // page-number
  const numStr = formatPageNumber(pageNumber, customization.format);
  const totStr = formatPageNumber(totalPages, customization.format);
  const body = customization.includeTotal ? `${numStr} of ${totStr}` : numStr;
  const fullText = resolveDynamicText(
    `${customization.prefix}${body}${customization.suffix}`,
    {
      pageNumber,
      totalPages,
      format: customization.format,
      filename,
      dateString: dateString || customization.dateString,
    },
  );
  const textW = Math.max(
    8,
    measureTextWidth(fullText, customization.fontSize, customization.fontFamily),
  );
  const textH = customization.fontSize * 1.15;

  let localX = (bw - textW) / 2;
  let localY = customization.edgeOffset;
  if (customization.placement === 'custom') {
    const a = getAlignmentAnchor(
      customization.alignment,
      bw,
      bh,
      textW,
      textH,
      customization.marginX,
    );
    localX = a.x + customization.offsetX;
    localY = a.y + customization.offsetY;
  } else {
    localY =
      customization.placement === 'header'
        ? bh - customization.edgeOffset - customization.fontSize
        : customization.edgeOffset;
    if (customization.alignment.includes('left')) {
      localX = customization.marginX;
    } else if (customization.alignment.includes('right')) {
      localX = bw - customization.marginX - textW;
    }
    localX += customization.offsetX;
    localY += customization.offsetY;
  }

  return [
    {
      kind: 'text',
      layer: 'foreground',
      customizationId: customization.id,
      text: fullText,
      x: ox + localX,
      y: oy + localY,
      localX,
      localY,
      width: textW,
      height: textH,
      fontFamily: customization.fontFamily,
      fontSize: customization.fontSize,
      bold: customization.bold,
      italic: customization.italic,
      color: customization.color,
      opacity: customization.opacity,
      rotation: 0,
    },
  ];
}

export function resolveAllCustomizationsForPages(
  customizations,
  pages,
  {
    currentPageId = null,
    selectedIds = [],
    filename = 'document.pdf',
    dateString,
    contentStore = null,
  } = {},
) {
  const byPageId = new Map(pages.map((p) => [p.id, []]));
  let totalPlacements = 0;

  for (const cust of customizations) {
    if (!cust.enabled) {
      continue;
    }
    const targetIds = resolvePageScopeTargets(pages, {
      scope: cust.scope,
      currentPageId,
      selectedIds,
      trackedPageIds: cust.trackedPageIds,
      rangesText: cust.rangesText,
      excludedRangesText: cust.excludedRangesText,
    });
    const numberingMap = computePageNumberingMap(pages, targetIds, {
      startNumber: cust.startNumber ?? 1,
      numberingMode: cust.numberingMode || 'position',
    });

    for (const page of pages) {
      const nums = numberingMap.get(page.id);
      if (!nums) {
        continue;
      }
      const placements = computeCustomizationPlacementsForPage(cust, {
        page,
        pageNumber: nums.pageNumber,
        totalPages: nums.totalPages,
        filename,
        dateString,
        contentStore,
      });
      totalPlacements += placements.length;
      if (totalPlacements > CUSTOMIZATION_LIMITS.maxPlacementsPerDocument) {
        throw new CustomizationError(
          'placement_limit',
          `Document exceeds ${CUSTOMIZATION_LIMITS.maxPlacementsPerDocument} generated customization placements.`,
        );
      }
      byPageId.get(page.id).push(...placements);
    }
  }

  return byPageId;
}
