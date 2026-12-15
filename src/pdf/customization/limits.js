import {
  FONT_FAMILIES,
  clampOpacity,
  findUnsupportedWinAnsiChars,
  hexToRgb01,
} from '../editor/limits.js';

export { FONT_FAMILIES, clampOpacity, findUnsupportedWinAnsiChars, hexToRgb01 };

export function measureTextWidth(text, fontSizePt, fontFamily = 'helvetica') {
  const avgCharFactor =
    fontFamily === 'courier' ? 0.6 : fontFamily === 'times' ? 0.48 : 0.52;
  return String(text || '').length * fontSizePt * avgCharFactor;
}

export const CUSTOMIZATION_LIMITS = {
  maxCustomizations: 100,
  maxTextLength: 500,
  maxExpandedTextLength: 1000,
  minFontSize: 6,
  maxFontSize: 200,
  minOpacity: 0.05,
  maxOpacity: 1,
  minRotation: -360,
  maxRotation: 360,
  minScale: 0.05,
  maxScale: 5,
  minTileSpacingPt: 24,
  maxTileSpacingPt: 2000,
  maxTilesPerPage: 200,
  maxPlacementsPerDocument: 5000,
  minMarginPt: 0,
  maxMarginPt: 360,
  minOffsetPt: -1000,
  maxOffsetPt: 1000,
  minThicknessPt: 0.25,
  maxThicknessPt: 12,
};

export const CUSTOMIZATION_TYPES = [
  'text-watermark',
  'image-watermark',
  'header',
  'footer',
  'page-number',
];

export const ALIGNMENT_9 = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

export const NUMBERING_FORMATS = [
  'decimal',
  'roman-upper',
  'roman-lower',
  'alpha-upper',
  'alpha-lower',
];

export const SCOPE_MODES = [
  'all',
  'current',
  'selected',
  'odd',
  'even',
  'range',
  'exclude',
];
