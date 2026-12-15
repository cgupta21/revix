import {
  FONT_FAMILIES,
  findUnsupportedWinAnsiChars,
  hexToRgb01,
} from '../editor/limits.js';

export { FONT_FAMILIES, findUnsupportedWinAnsiChars, hexToRgb01 };

export const FORM_LIMITS = {
  maxFields: 500,
  maxWidgetsPerPage: 200,
  maxWidgetsPerDocument: 1000,
  maxFieldNameLength: 120,
  maxTextValueLength: 10_000,
  maxOptionsPerField: 200,
  minWidgetWidthPt: 14,
  minWidgetHeightPt: 12,
  minFontSize: 6,
  maxFontSize: 48,
};

export const FIELD_TYPES = [
  'text',
  'multiline',
  'checkbox',
  'radio',
  'dropdown',
  'listbox',
];

export const VALIDATION_RULES = ['none', 'email', 'number'];
