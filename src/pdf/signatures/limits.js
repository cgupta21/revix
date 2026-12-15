import {
  FONT_FAMILIES,
  clampOpacity,
  findUnsupportedWinAnsiChars,
  hexToRgb01,
} from '../editor/limits.js';
import { normalizeRotation } from '../limits.js';

export {
  FONT_FAMILIES,
  clampOpacity,
  findUnsupportedWinAnsiChars,
  hexToRgb01,
  normalizeRotation,
};

export const SIGNATURE_LIMITS = {
  maxDefinitions: 50,
  maxPlacementsPerPage: 50,
  maxPlacementsPerDocument: 500,
  maxStrokesPerSignature: 200,
  maxPointsPerStroke: 2000,
  maxTotalPointsPerSignature: 10000,
  maxTypedLength: 120,
  minFontSize: 10,
  maxFontSize: 72,
  minStrokeWidth: 1,
  maxStrokeWidth: 16,
  minWidthPt: 24,
  minHeightPt: 14,
  drawPadWidth: 320,
  drawPadHeight: 120,
};

export const SIGNATURE_KINDS = ['drawn', 'typed', 'image'];
export const SIGNATURE_CATEGORIES = ['signature', 'initials'];
