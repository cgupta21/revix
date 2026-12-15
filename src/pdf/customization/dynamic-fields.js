import { parsePageRanges } from '../limits.js';
import {
  CUSTOMIZATION_LIMITS,
  NUMBERING_FORMATS,
  SCOPE_MODES,
  findUnsupportedWinAnsiChars,
} from './limits.js';

export class CustomizationError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CustomizationError';
    this.code = code;
  }
}

const ROMAN_TABLE = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

function toRoman(num) {
  let rem = Math.max(1, Math.min(3999, Math.trunc(num)));
  let out = '';
  for (const [val, sym] of ROMAN_TABLE) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function toAlpha(num) {
  let n = Math.max(1, Math.trunc(num));
  let out = '';
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

export function formatPageNumber(num, format = 'decimal') {
  const n = Math.trunc(Number(num));
  if (!Number.isFinite(n) || n < 1) {
    throw new CustomizationError(
      'invalid_page_number',
      'Page number must be a positive integer.',
    );
  }
  if (!NUMBERING_FORMATS.includes(format)) {
    throw new CustomizationError(
      'invalid_format',
      `Unsupported numbering format: ${format}`,
    );
  }
  if (format === 'decimal') {
    return String(n);
  }
  if (format === 'roman-upper') {
    return toRoman(n);
  }
  if (format === 'roman-lower') {
    return toRoman(n).toLowerCase();
  }
  if (format === 'alpha-upper') {
    return toAlpha(n);
  }
  return toAlpha(n).toLowerCase();
}

export function resolveDynamicText(
  template,
  {
    pageNumber = 1,
    totalPages = 1,
    format = 'decimal',
    filename = 'document.pdf',
    dateString = new Date().toISOString().slice(0, 10),
  } = {},
) {
  const raw = String(template ?? '');
  if (raw.length > CUSTOMIZATION_LIMITS.maxTextLength) {
    throw new CustomizationError(
      'text_too_long',
      `Template exceeds ${CUSTOMIZATION_LIMITS.maxTextLength} characters.`,
    );
  }
  const pageText = formatPageNumber(pageNumber, format);
  const totalText = formatPageNumber(totalPages, format);
  const cleanName = String(filename || 'document.pdf');
  const cleanDate = String(dateString || new Date().toISOString().slice(0, 10));

  const expanded = raw
    .replace(/\{\{page\}\}/g, pageText)
    .replace(/\{\{total\}\}/g, totalText)
    .replace(/\{\{filename\}\}/g, cleanName)
    .replace(/\{\{date\}\}/g, cleanDate);

  if (expanded.length > CUSTOMIZATION_LIMITS.maxExpandedTextLength) {
    throw new CustomizationError(
      'expanded_text_too_long',
      `Expanded text exceeds ${CUSTOMIZATION_LIMITS.maxExpandedTextLength} characters.`,
    );
  }
  const unsupported = findUnsupportedWinAnsiChars(expanded);
  if (unsupported.length > 0) {
    throw new CustomizationError(
      'unsupported_chars',
      `Unsupported PDF font characters: ${unsupported.slice(0, 5).join(' ')}`,
    );
  }
  return expanded;
}

function collectIndicesFromRanges(rangesText, totalPages) {
  const groups = parsePageRanges(rangesText, totalPages);
  const set = new Set();
  for (const group of groups) {
    for (const idx of group.indices) {
      set.add(idx);
    }
  }
  return set;
}

export function resolvePageScopeTargets(
  pages,
  {
    scope = 'all',
    currentPageId = null,
    selectedIds = [],
    trackedPageIds = [],
    rangesText = '',
    excludedRangesText = '',
  } = {},
) {
  if (!SCOPE_MODES.includes(scope)) {
    throw new CustomizationError('invalid_scope', `Unsupported page scope: ${scope}`);
  }
  if (!Array.isArray(pages) || pages.length === 0) {
    return [];
  }

  if (scope === 'current' || scope === 'selected') {
    const allowed = new Set(
      trackedPageIds.length > 0
        ? trackedPageIds
        : scope === 'current'
          ? currentPageId
            ? [currentPageId]
            : []
          : selectedIds,
    );
    return pages.filter((p) => allowed.has(p.id)).map((p) => p.id);
  }

  if (scope === 'all') {
    return pages.map((p) => p.id);
  }

  if (scope === 'odd') {
    return pages.filter((_, idx) => (idx + 1) % 2 === 1).map((p) => p.id);
  }

  if (scope === 'even') {
    return pages.filter((_, idx) => (idx + 1) % 2 === 0).map((p) => p.id);
  }

  if (scope === 'range') {
    const indices = collectIndicesFromRanges(rangesText, pages.length);
    return pages.filter((_, idx) => indices.has(idx)).map((p) => p.id);
  }

  // scope === 'exclude': all pages except excluded ranges
  const excluded = excludedRangesText.trim()
    ? collectIndicesFromRanges(excludedRangesText, pages.length)
    : new Set();
  return pages.filter((_, idx) => !excluded.has(idx)).map((p) => p.id);
}

export function computePageNumberingMap(
  pages,
  targetPageIds,
  { startNumber = 1, numberingMode = 'position' } = {},
) {
  const start = Math.trunc(Number(startNumber));
  if (!Number.isFinite(start) || start < 1) {
    throw new CustomizationError(
      'invalid_start_number',
      'Starting page number must be at least 1.',
    );
  }
  const targetSet = new Set(targetPageIds);
  const map = new Map();

  if (numberingMode === 'sequential') {
    let seq = 0;
    const totalApplicable = pages.filter((p) => targetSet.has(p.id)).length;
    for (const page of pages) {
      if (targetSet.has(page.id)) {
        const displayNum =
          Number.isFinite(page.preservedPageNumber) && page.preservedPageNumber > 0
            ? page.preservedPageNumber
            : start + seq;
        map.set(page.id, {
          pageNumber: displayNum,
          totalPages: Math.max(1, start + totalApplicable - 1),
        });
        seq += 1;
      }
    }
    return map;
  }

  const totalPosition = Math.max(1, start + pages.length - 1);
  pages.forEach((page, idx) => {
    if (targetSet.has(page.id)) {
      const displayNum =
        Number.isFinite(page.preservedPageNumber) && page.preservedPageNumber > 0
          ? page.preservedPageNumber
          : start + idx;
      map.set(page.id, {
        pageNumber: displayNum,
        totalPages: totalPosition,
      });
    }
  });
  return map;
}
