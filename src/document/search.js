import { closeHistory } from 'prosemirror-history';
import { DOCUMENT_LIMITS } from './limits.js';

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordBoundary(text, index, length) {
  const before = index > 0 ? text[index - 1] : '';
  const after = index + length < text.length ? text[index + length] : '';
  const beforeIsWord = before ? WORD_CHAR_RE.test(before) : false;
  const afterIsWord = after ? WORD_CHAR_RE.test(after) : false;
  return !beforeIsWord && !afterIsWord;
}

/**
 * Finds literal text matches across a ProseMirror document without regex backtracking.
 * Matches spanning inline mark boundaries inside the same textblock are supported.
 */
export function findMatchesInDoc(doc, query, options = {}) {
  const rawQuery = typeof query === 'string' ? query : '';
  if (!rawQuery || rawQuery.length > 256) {
    return { matches: [], truncated: false };
  }

  const caseSensitive = Boolean(options.caseSensitive);
  const wholeWord = Boolean(options.wholeWord);
  const maxMatches = Math.min(
    DOCUMENT_LIMITS.maxSearchResults,
    Math.max(1, Number(options.maxMatches) || DOCUMENT_LIMITS.maxSearchResults),
  );

  const needle = caseSensitive ? rawQuery : rawQuery.toLocaleLowerCase();
  const matches = [];
  let truncated = false;

  doc.descendants((node, pos) => {
    if (truncated) return false;
    if (!node.isTextblock) return true;

    let blockText = '';
    const charPositions = [];

    node.forEach((child, offset) => {
      const childStart = pos + 1 + offset;
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i++) {
          blockText += child.text[i];
          charPositions.push(childStart + i);
        }
      } else if (child.isLeaf) {
        blockText += '\n';
        charPositions.push(childStart);
      }
    });

    if (!blockText) return false;

    const haystack = caseSensitive ? blockText : blockText.toLocaleLowerCase();
    let searchFrom = 0;

    while (searchFrom <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx === -1) break;

      const endIdx = idx + needle.length;
      if (!wholeWord || isWordBoundary(blockText, idx, needle.length)) {
        const from = charPositions[idx];
        const to = charPositions[endIdx - 1] + 1;
        matches.push({
          from,
          to,
          text: blockText.slice(idx, endIdx),
        });
        if (matches.length >= maxMatches) {
          truncated = true;
          break;
        }
      }
      searchFrom = idx + Math.max(1, needle.length);
    }

    return false;
  });

  return { matches, truncated };
}

/**
 * Creates a ProseMirror transaction replacing a single match range.
 */
export function replaceMatchInState(state, match, replacement) {
  if (!match || typeof match.from !== 'number' || typeof match.to !== 'number') {
    return null;
  }
  const text = typeof replacement === 'string' ? replacement : '';
  const tr = closeHistory(state.tr);
  if (text.length === 0) {
    tr.delete(match.from, match.to);
  } else {
    const marks = state.doc.resolve(match.from).marks();
    tr.replaceWith(match.from, match.to, state.schema.text(text, marks));
  }
  tr.setMeta('revixCloseHistoryAfter', true);
  return tr;
}

/**
 * Creates a single ProseMirror transaction replacing all matches in reverse document order.
 */
export function replaceAllInState(state, query, replacement, options = {}) {
  const { matches, truncated } = findMatchesInDoc(state.doc, query, options);
  if (matches.length === 0) {
    return { tr: null, count: 0, truncated };
  }
  const text = typeof replacement === 'string' ? replacement : '';
  const tr = closeHistory(state.tr);

  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    if (text.length === 0) {
      tr.delete(m.from, m.to);
    } else {
      const marks = state.doc.resolve(m.from).marks();
      tr.replaceWith(m.from, m.to, state.schema.text(text, marks));
    }
  }

  tr.setMeta('revixCloseHistoryAfter', true);
  return { tr, count: matches.length, truncated };
}
