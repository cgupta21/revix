import { lift, selectAll, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { closeHistory } from 'prosemirror-history';
import { liftListItem, sinkListItem, wrapInList } from 'prosemirror-schema-list';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  mergeCells,
  setCellAttr,
  splitCell,
  toggleHeaderColumn,
  toggleHeaderRow,
} from 'prosemirror-tables';
import { DOCUMENT_LIMITS } from './limits.js';
import { sanitizeSafeUrl } from './security.js';

const INLINE_MARK_NAMES = [
  'strong',
  'em',
  'underline',
  'strike',
  'superscript',
  'subscript',
  'font_family',
  'font_size',
  'text_color',
  'highlight',
];

/**
 * Toggles a boolean inline mark (bold, italic, underline, strike, superscript, subscript).
 */
export function toggleDocumentMark(markName) {
  return (state, dispatch) => {
    const markType = state.schema.marks[markName];
    if (!markType) return false;
    return toggleMark(markType)(state, dispatch);
  };
}

/**
 * Sets or clears an attribute-bearing inline mark (font_family, font_size, text_color, highlight).
 * Pass `attrs = null` to remove the mark.
 */
export function setMarkAttribute(markName, attrs) {
  return (state, dispatch) => {
    const markType = state.schema.marks[markName];
    if (!markType) return false;
    const { from, to, empty } = state.selection;

    if (!attrs) {
      if (dispatch) {
        const tr = state.tr;
        if (empty) {
          tr.removeStoredMark(markType);
        } else {
          tr.removeMark(from, to, markType);
        }
        dispatch(tr.scrollIntoView());
      }
      return true;
    }

    const mark = markType.create(attrs);
    if (dispatch) {
      const tr = state.tr;
      if (empty) {
        tr.addStoredMark(mark);
      } else {
        tr.addMark(from, to, mark);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Clears all inline formatting marks across the current selection or stored marks.
 */
export function clearFormatting(state, dispatch) {
  const { from, to, empty } = state.selection;
  if (dispatch) {
    const tr = state.tr;
    for (const name of INLINE_MARK_NAMES) {
      const markType = state.schema.marks[name];
      if (!markType) continue;
      if (empty) {
        tr.removeStoredMark(markType);
      } else {
        tr.removeMark(from, to, markType);
      }
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Sets block type to paragraph, heading (1-6), or code_block, preserving shared block attrs.
 */
export function setDocumentBlockType(typeName, attrs = {}) {
  return (state, dispatch) => {
    const nodeType = state.schema.nodes[typeName];
    if (!nodeType) return false;
    if (typeName === 'heading') {
      const level = Math.max(1, Math.min(6, Number(attrs.level) || 1));
      return setBlockType(nodeType, { ...attrs, level })(state, dispatch);
    }
    return setBlockType(nodeType, attrs)(state, dispatch);
  };
}

/**
 * Updates block formatting attributes (align, indent, lineHeight, spaceAfter) on selected blocks.
 */
export function setBlockAttrs(attrs) {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    let changed = false;
    const tr = state.tr;

    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'paragraph' || node.type.name === 'heading') {
        const nextAttrs = { ...node.attrs, ...attrs };
        tr.setNodeMarkup(pos, null, nextAttrs);
        changed = true;
        return false;
      }
      return true;
    });

    if (changed && dispatch) {
      dispatch(tr.scrollIntoView());
    }
    return changed;
  };
}

function isInsideNode(state, nodeName) {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === nodeName) return true;
  }
  return false;
}

/**
 * Indents or outdents list items when inside a list, or adjusts paragraph/heading indent.
 */
export function adjustBlockIndent(delta) {
  return (state, dispatch) => {
    const listItemType = state.schema.nodes.list_item;
    if (listItemType && isInsideNode(state, 'list_item')) {
      const cmd = delta > 0 ? sinkListItem(listItemType) : liftListItem(listItemType);
      if (cmd(state, dispatch)) return true;
    }
    const taskItemType = state.schema.nodes.task_item;
    if (taskItemType && isInsideNode(state, 'task_item')) {
      const cmd = delta > 0 ? sinkListItem(taskItemType) : liftListItem(taskItemType);
      if (cmd(state, dispatch)) return true;
    }

    const { from, to } = state.selection;
    let changed = false;
    const tr = state.tr;

    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'paragraph' || node.type.name === 'heading') {
        const currentIndent = Number(node.attrs.indent) || 0;
        const nextIndent = Math.max(0, Math.min(8, currentIndent + delta));
        if (nextIndent !== currentIndent) {
          tr.setNodeMarkup(pos, null, { ...node.attrs, indent: nextIndent });
          changed = true;
        }
        return false;
      }
      return true;
    });

    if (changed && dispatch) {
      dispatch(tr.scrollIntoView());
    }
    return changed;
  };
}

/**
 * Toggles wrapping the selection in a blockquote.
 */
export function toggleBlockquote(state, dispatch) {
  const bqType = state.schema.nodes.blockquote;
  if (!bqType) return false;
  if (isInsideNode(state, 'blockquote')) {
    return lift(state, dispatch);
  }
  return wrapIn(bqType)(state, dispatch);
}

/**
 * Toggles a bullet or ordered list around the current selection.
 */
export function toggleDocumentList(listName) {
  return (state, dispatch) => {
    const listType = state.schema.nodes[listName];
    const listItemType = state.schema.nodes.list_item;
    if (!listType || !listItemType) return false;
    if (isInsideNode(state, listName)) {
      return liftListItem(listItemType)(state, dispatch);
    }
    return wrapInList(listType)(state, dispatch);
  };
}

/**
 * Inserts a horizontal rule at the selection.
 */
export function insertHorizontalRule(state, dispatch) {
  const hrType = state.schema.nodes.horizontal_rule;
  if (!hrType) return false;
  if (dispatch) {
    const hr = hrType.create();
    const tr = state.tr.replaceSelectionWith(hr);
    const nextPos = Math.min(tr.doc.content.size, tr.selection.to);
    if (tr.doc.nodeAt(nextPos) === null) {
      const resolved = tr.doc.resolve(nextPos);
      tr.setSelection(TextSelection.near(resolved));
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Inserts an explicit page break at the selection.
 */
export function insertPageBreak(state, dispatch) {
  const pbType = state.schema.nodes.page_break;
  const pType = state.schema.nodes.paragraph;
  if (!pbType || !pType) return false;
  if (dispatch) {
    const pb = pbType.create();
    const tr = closeHistory(state.tr).replaceSelectionWith(pb);
    const afterPb = tr.selection.to;
    const $after = tr.doc.resolve(afterPb);
    if (!$after.nodeAfter || $after.nodeAfter.type.name !== 'paragraph') {
      tr.insert(afterPb, pType.create());
    }
    const targetPos = Math.min(tr.doc.content.size, afterPb + 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)));
    tr.setMeta('revixCloseHistoryAfter', true);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Selects the entire document content.
 */
export function selectAllDocument(state, dispatch) {
  return selectAll(state, dispatch);
}

/**
 * Resets paragraph/heading formatting attributes (align, indent, spacing, shading, border).
 */
export function clearParagraphFormatting(state, dispatch) {
  const { from, to } = state.selection;
  let changed = false;
  const tr = state.tr;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'paragraph') {
      tr.setNodeMarkup(pos, null, {
        align: 'left',
        indent: 0,
        lineHeight: 1.5,
        spaceBefore: 0,
        spaceAfter: 8,
        shading: '',
        border: '',
      });
      changed = true;
      return false;
    }
    if (node.type.name === 'heading') {
      tr.setNodeMarkup(pos, null, {
        ...node.attrs,
        align: 'left',
        indent: 0,
        lineHeight: 1.3,
        spaceAfter: 10,
      });
      changed = true;
      return false;
    }
    return true;
  });
  if (changed && dispatch) {
    dispatch(tr.scrollIntoView());
  }
  return changed;
}

/**
 * Toggles a checklist (task_list) around the current selection.
 */
export function toggleTaskList(state, dispatch) {
  const taskListType = state.schema.nodes.task_list;
  const taskItemType = state.schema.nodes.task_item;
  if (!taskListType || !taskItemType) return false;
  if (isInsideNode(state, 'task_list')) {
    return liftListItem(taskItemType)(state, dispatch);
  }
  return wrapInList(taskListType)(state, dispatch);
}

/**
 * Toggles the checked state of a task_item node at `pos`.
 */
export function toggleTaskItemChecked(pos) {
  return (state, dispatch) => {
    const node = state.doc.nodeAt(pos);
    if (!node || node.type.name !== 'task_item') return false;
    if (dispatch) {
      const tr = closeHistory(state.tr).setNodeMarkup(pos, null, {
        ...node.attrs,
        checked: !node.attrs.checked,
      });
      tr.setMeta('revixCloseHistoryAfter', true);
      dispatch(tr);
    }
    return true;
  };
}

/**
 * Inserts a table with `rows` rows and `cols` columns, optionally with a header row.
 */
export function insertTable(rows = 3, cols = 3, withHeaderRow = true) {
  return (state, dispatch) => {
    const r = Number(rows);
    const c = Number(cols);
    if (
      !Number.isInteger(r) ||
      !Number.isInteger(c) ||
      r < 1 ||
      c < 1 ||
      r > DOCUMENT_LIMITS.maxTableRows ||
      c > DOCUMENT_LIMITS.maxTableCols ||
      r * c > DOCUMENT_LIMITS.maxTableCells
    ) {
      return false;
    }

    const { table, table_row, table_cell, table_header, paragraph } = state.schema.nodes;
    if (!table || !table_row || !table_cell || !paragraph) return false;

    const rowNodes = [];
    for (let ri = 0; ri < r; ri++) {
      const cellType =
        withHeaderRow && ri === 0 && table_header ? table_header : table_cell;
      const cells = [];
      for (let ci = 0; ci < c; ci++) {
        cells.push(cellType.create(null, paragraph.create()));
      }
      rowNodes.push(table_row.create(null, cells));
    }

    const tableNode = table.create(null, rowNodes);
    if (dispatch) {
      const tr = closeHistory(state.tr).replaceSelectionWith(tableNode);
      tr.setMeta('revixCloseHistoryAfter', true);
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

function wrapTableCmd(cmd) {
  return (state, dispatch) => {
    if (!dispatch) return cmd(state);
    return cmd(state, (tr) => {
      const wrapped = closeHistory(tr);
      wrapped.setMeta('revixCloseHistoryAfter', true);
      dispatch(wrapped);
    });
  };
}

export const addTableRowBefore = wrapTableCmd(addRowBefore);
export const addTableRowAfter = wrapTableCmd(addRowAfter);
export const deleteTableRow = wrapTableCmd(deleteRow);
export const addTableColBefore = wrapTableCmd(addColumnBefore);
export const addTableColAfter = wrapTableCmd(addColumnAfter);
export const deleteTableCol = wrapTableCmd(deleteColumn);
export const mergeTableCells = wrapTableCmd(mergeCells);
export const splitTableCell = wrapTableCmd(splitCell);
export const toggleTableHeaderRow = wrapTableCmd(toggleHeaderRow);
export const toggleTableHeaderColumn = wrapTableCmd(toggleHeaderColumn);
export const deleteCurrentTable = wrapTableCmd(deleteTable);

export function setTableCellBackground(color) {
  return wrapTableCmd(setCellAttr('background', color || null));
}

export function setTableCellAlign(align) {
  return wrapTableCmd(setCellAttr('textAlign', align || null));
}

export function setTableBorderColor(color) {
  return wrapTableCmd(setCellAttr('borderColor', color || null));
}

/**
 * Inserts a local embedded image node referencing `assetId`.
 */
export function insertDocumentImage({
  assetId,
  width,
  height,
  naturalWidth,
  naturalHeight,
  align = 'center',
  alt = '',
  caption = '',
}) {
  return (state, dispatch) => {
    const imgType = state.schema.nodes.doc_image;
    if (!imgType || !assetId) return false;
    const natW = Math.max(1, Number(naturalWidth || width) || 320);
    const natH = Math.max(1, Number(naturalHeight || height) || 240);
    const w = Math.max(
      24,
      Math.min(1600, Math.round(Number(width) || Math.min(480, natW))),
    );
    const h = Math.max(
      24,
      Math.min(1600, Math.round(Number(height) || Math.round((w * natH) / natW))),
    );
    if (dispatch) {
      const node = imgType.create({
        assetId,
        width: w,
        height: h,
        naturalWidth: natW,
        naturalHeight: natH,
        aspectLocked: true,
        align,
        alt,
        caption,
      });
      const tr = closeHistory(state.tr).replaceSelectionWith(node);
      tr.setMeta('revixCloseHistoryAfter', true);
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Updates attributes on the currently selected `doc_image` node.
 */
export function updateSelectedImageAttrs(patch, { closeBoundary = true } = {}) {
  return (state, dispatch) => {
    const sel = state.selection;
    if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'doc_image') {
      return false;
    }
    const nextAttrs = { ...sel.node.attrs, ...patch };
    if (dispatch) {
      let tr = state.tr.setNodeMarkup(sel.from, null, nextAttrs);
      tr = tr.setSelection(NodeSelection.create(tr.doc, sel.from));
      if (closeBoundary) {
        tr = closeHistory(tr);
        tr.setMeta('revixCloseHistoryAfter', true);
      }
      dispatch(tr);
    }
    return true;
  };
}

/**
 * Deletes the currently selected `doc_image` node.
 */
export function deleteSelectedImage(state, dispatch) {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'doc_image') {
    return false;
  }
  if (dispatch) {
    const tr = closeHistory(state.tr).deleteSelection();
    tr.setMeta('revixCloseHistoryAfter', true);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Sets or updates a hyperlink on the current selection (or inserts link text if collapsed).
 */
export function setDocumentLink({ href, text = '', title = '' }) {
  return (state, dispatch) => {
    const linkType = state.schema.marks.link;
    if (!linkType) return false;
    const safeHref = sanitizeSafeUrl(href);
    if (!safeHref) return false;

    const mark = linkType.create({ href: safeHref, title: String(title || '') });
    const { from, to, empty } = state.selection;

    if (dispatch) {
      let tr = closeHistory(state.tr);
      if (empty) {
        const label = String(text || safeHref);
        tr.insert(from, state.schema.text(label, [mark]));
      } else if (text && text !== state.doc.textBetween(from, to)) {
        tr.replaceWith(from, to, state.schema.text(text, [mark]));
      } else {
        tr.addMark(from, to, mark);
      }
      tr.setMeta('revixCloseHistoryAfter', true);
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Removes hyperlink marks from the current selection or active link range.
 */
export function removeDocumentLink(state, dispatch) {
  const linkType = state.schema.marks.link;
  if (!linkType) return false;
  const { from, to, $from, empty } = state.selection;
  let rangeFrom = from;
  let rangeTo = to;

  if (empty) {
    const active = linkType.isInSet($from.marks());
    if (!active) return false;
    // Expand across contiguous link text inside parent
    const parentStart = $from.start();
    const parent = $from.parent;
    let offset = 0;
    parent.forEach((child) => {
      const childStart = parentStart + offset;
      const childEnd = childStart + child.nodeSize;
      if (childStart <= from && from <= childEnd && linkType.isInSet(child.marks)) {
        rangeFrom = childStart;
        rangeTo = childEnd;
      }
      offset += child.nodeSize;
    });
  }

  if (dispatch) {
    const tr = closeHistory(state.tr).removeMark(rangeFrom, rangeTo, linkType);
    tr.setMeta('revixCloseHistoryAfter', true);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

function selectionHasMark(state, markType) {
  if (!markType) return null;
  const { from, $from, to, empty } = state.selection;
  if (empty) {
    const marks = state.storedMarks || $from.marks();
    return markType.isInSet(marks) || null;
  }
  let found = null;
  state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.isInline) {
      const m = markType.isInSet(node.marks);
      if (m) found = m;
    }
    return true;
  });
  return found;
}

/**
 * Inspects the current EditorState selection and returns active formatting flags/values.
 */
export function getActiveFormattingState(state) {
  const { marks } = state.schema;
  const { $from } = state.selection;

  let activeBlock = $from.parent;
  for (let d = $from.depth; d >= 0; d--) {
    const n = $from.node(d);
    if (
      n.type.name === 'paragraph' ||
      n.type.name === 'heading' ||
      n.type.name === 'code_block'
    ) {
      activeBlock = n;
      break;
    }
  }

  const fontMark = selectionHasMark(state, marks.font_family);
  const sizeMark = selectionHasMark(state, marks.font_size);
  const colorMark = selectionHasMark(state, marks.text_color);
  const highlightMark = selectionHasMark(state, marks.highlight);
  const linkMark = selectionHasMark(state, marks.link);
  const selectedImage =
    state.selection instanceof NodeSelection &&
    state.selection.node.type.name === 'doc_image'
      ? { pos: state.selection.from, attrs: state.selection.node.attrs }
      : null;

  return {
    bold: Boolean(selectionHasMark(state, marks.strong)),
    italic: Boolean(selectionHasMark(state, marks.em)),
    underline: Boolean(selectionHasMark(state, marks.underline)),
    strike: Boolean(selectionHasMark(state, marks.strike)),
    superscript: Boolean(selectionHasMark(state, marks.superscript)),
    subscript: Boolean(selectionHasMark(state, marks.subscript)),
    fontFamily: fontMark?.attrs?.family || '',
    fontSize: sizeMark?.attrs?.size || '',
    textColor: colorMark?.attrs?.color || '#1f2328',
    highlight: highlightMark?.attrs?.color || '',
    linkHref: linkMark?.attrs?.href || '',
    linkTitle: linkMark?.attrs?.title || '',
    blockType: activeBlock?.type?.name || 'paragraph',
    headingLevel: activeBlock?.type?.name === 'heading' ? activeBlock.attrs.level : 0,
    align: activeBlock?.attrs?.align || 'left',
    indent: Number(activeBlock?.attrs?.indent) || 0,
    lineHeight: Number(activeBlock?.attrs?.lineHeight) || 1.5,
    spaceBefore: Number(activeBlock?.attrs?.spaceBefore) || 0,
    spaceAfter: activeBlock?.attrs?.spaceAfter ?? 8,
    shading: activeBlock?.attrs?.shading || '',
    border: activeBlock?.attrs?.border || '',
    inBulletList: isInsideNode(state, 'bullet_list'),
    inOrderedList: isInsideNode(state, 'ordered_list'),
    inTaskList: isInsideNode(state, 'task_list'),
    inBlockquote: isInsideNode(state, 'blockquote'),
    inCodeBlock: activeBlock?.type?.name === 'code_block',
    inTable: isInsideNode(state, 'table'),
    canMergeCells: mergeCells(state),
    canSplitCell: splitCell(state),
    selectedImage,
  };
}
