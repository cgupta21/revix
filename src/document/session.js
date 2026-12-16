import { baseKeymap, chainCommands, exitCode } from 'prosemirror-commands';
import {
  closeHistory,
  history,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from 'prosemirror-history';
import {
  inputRules,
  smartQuotes,
  emDash,
  ellipsis,
  wrappingInputRule,
  textblockTypeInputRule,
} from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { EditorState } from 'prosemirror-state';
import { columnResizing, goToNextCell, tableEditing } from 'prosemirror-tables';
import { DocumentAssetStore } from './assets.js';
import { clearFormatting, selectAllDocument, toggleDocumentMark } from './commands.js';
import { parseHtmlToDoc, parseMarkdownToDoc, parseTxtToDoc } from './import.js';
import {
  DEFAULT_HEADER_FOOTER,
  DEFAULT_PAGE_SETTINGS,
  paginateDocument,
  validatePageSettings,
} from './layout.js';
import {
  DOCUMENT_LIMITS,
  sanitizeFilename,
  validateDocumentInput,
  validateDocumentTree,
} from './limits.js';
import { docToMarkdownPackage } from './markdown-export.js';
import { documentSchema } from './schema.js';
import {
  computeDocumentStats,
  docToPlainText,
  docToStandaloneHtml,
  extractDocumentOutline,
} from './serialize.js';

/**
 * Resolves a safe export filename with the requested extension.
 */
export function resolveDocumentExportFilename(rawName, targetExt) {
  const ext = String(targetExt || 'txt')
    .replace(/^\./, '')
    .toLowerCase();
  const safeBase = sanitizeFilename(rawName || 'Untitled', '');
  const stripped =
    safeBase.replace(/\.(txt|md|markdown|html|htm|docx|pdf|zip)$/i, '') || 'Untitled';
  return `${stripped}.${ext}`;
}

function buildDocumentInputRules(schema) {
  const rules = [...smartQuotes, ellipsis, emDash];
  if (schema.nodes.blockquote) {
    rules.push(wrappingInputRule(/^\s*>\s$/, schema.nodes.blockquote));
  }
  if (schema.nodes.bullet_list) {
    rules.push(wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes.bullet_list));
  }
  if (schema.nodes.ordered_list) {
    rules.push(
      wrappingInputRule(
        /^(\d+)\.\s$/,
        schema.nodes.ordered_list,
        (match) => ({ order: +match[1] }),
        (match, node) => node.childCount + node.attrs.order === +match[1],
      ),
    );
  }
  if (schema.nodes.code_block) {
    rules.push(textblockTypeInputRule(/^```$/, schema.nodes.code_block));
  }
  if (schema.nodes.heading) {
    rules.push(
      textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes.heading, (match) => ({
        level: match[1].length,
      })),
    );
  }
  return inputRules({ rules });
}

function insertHardBreak(state, dispatch) {
  const br = state.schema.nodes.hard_break;
  if (!br) return false;
  if (dispatch) {
    dispatch(state.tr.replaceSelectionWith(br.create()).scrollIntoView());
  }
  return true;
}

export function buildDocumentPlugins(schema = documentSchema) {
  const listItem = schema.nodes.list_item;
  const taskItem = schema.nodes.task_item;
  const customKeys = {
    'Mod-b': toggleDocumentMark('strong'),
    'Mod-i': toggleDocumentMark('em'),
    'Mod-u': toggleDocumentMark('underline'),
    'Mod-Shift-x': toggleDocumentMark('strike'),
    'Mod-\\': clearFormatting,
    'Mod-z': undo,
    'Mod-y': redo,
    'Shift-Mod-z': redo,
    'Mod-a': selectAllDocument,
    'Shift-Enter': chainCommands(exitCode, insertHardBreak),
  };

  const enterCmds = [];
  const tabCmds = [goToNextCell(1)];
  const shiftTabCmds = [goToNextCell(-1)];
  if (listItem) {
    enterCmds.push(splitListItem(listItem));
    tabCmds.push(sinkListItem(listItem));
    shiftTabCmds.push(liftListItem(listItem));
  }
  if (taskItem) {
    enterCmds.push(splitListItem(taskItem));
    tabCmds.push(sinkListItem(taskItem));
    shiftTabCmds.push(liftListItem(taskItem));
  }
  if (enterCmds.length) customKeys.Enter = chainCommands(...enterCmds);
  customKeys.Tab = chainCommands(...tabCmds);
  customKeys['Shift-Tab'] = chainCommands(...shiftTabCmds);

  return [
    columnResizing(),
    tableEditing(),
    history({ depth: DOCUMENT_LIMITS.maxHistoryDepth, newGroupDelay: 500 }),
    buildDocumentInputRules(schema),
    keymap(customKeys),
    keymap(baseKeymap),
  ];
}

export class DocumentSession {
  constructor() {
    this.schema = documentSchema;
    this.state = null;
    this.initialDoc = null;
    this.exportedDoc = null;
    this.fileName = 'Untitled.html';
    this.sourceFormat = 'blank';
    this.revision = 0;
    this.exportedRevision = 0;
    this.generation = 0;
    this.closed = false;
    this.assetStore = new DocumentAssetStore();
    this.pageSettings = { ...DEFAULT_PAGE_SETTINGS };
    this.headerFooter = { ...DEFAULT_HEADER_FOOTER };
    this.importWarnings = [];
    this.layoutRevision = 0;
    this.exportedLayoutRevision = 0;
    this._layoutUndo = [];
    this._layoutRedo = [];
    this._timelineUndo = [];
    this._timelineRedo = [];
  }

  _initState(doc, { fileName, sourceFormat, pageSettings, headerFooter, warnings = [] }) {
    const check = validateDocumentTree(doc);
    if (!check.valid) {
      return { ok: false, error: check.error };
    }
    this.fileName = sanitizeFilename(fileName || 'Untitled.html', '');
    this.sourceFormat = sourceFormat;
    this.initialDoc = doc;
    this.exportedDoc = doc;
    this.revision = 0;
    this.exportedRevision = 0;
    this.pageSettings = pageSettings ? { ...pageSettings } : { ...DEFAULT_PAGE_SETTINGS };
    this.headerFooter = headerFooter ? { ...headerFooter } : { ...DEFAULT_HEADER_FOOTER };
    this.importWarnings = Array.isArray(warnings) ? [...warnings] : [];
    this.layoutRevision = 0;
    this.exportedLayoutRevision = 0;
    this._layoutUndo = [];
    this._layoutRedo = [];
    this._timelineUndo = [];
    this._timelineRedo = [];
    this.closed = false;
    this.state = EditorState.create({
      doc,
      plugins: buildDocumentPlugins(this.schema),
    });
    return {
      ok: true,
      doc,
      stats: computeDocumentStats(doc),
      warnings: this.importWarnings,
    };
  }

  createBlank({ fileName = 'Untitled.html' } = {}) {
    this.generation++;
    this.assetStore.clear();
    const doc = this.schema.topNodeType.createAndFill();
    return this._initState(doc, { fileName, sourceFormat: 'blank' });
  }

  openFromText({ text, fileName = 'Untitled.txt', ext, generation } = {}) {
    if (generation !== undefined && generation !== this.generation) {
      return { ok: false, stale: true, error: 'Stale document import ignored.' };
    }
    if (this.closed && generation !== undefined) {
      return { ok: false, stale: true, error: 'Document session is closed.' };
    }
    if (generation === undefined) {
      this.generation++;
    }
    this.assetStore.clear();

    const rawText = typeof text === 'string' ? text : '';
    const bytes = new TextEncoder().encode(rawText);
    const inputCheck = validateDocumentInput({ bytes, fileName });
    if (!inputCheck.valid) {
      return { ok: false, error: inputCheck.error };
    }

    const resolvedExt = (ext || inputCheck.ext || 'txt').toLowerCase();
    let doc;
    let sourceFormat = 'txt';
    if (resolvedExt === 'md' || resolvedExt === 'markdown') {
      doc = parseMarkdownToDoc(rawText, this.schema);
      sourceFormat = 'markdown';
    } else if (resolvedExt === 'html' || resolvedExt === 'htm') {
      doc = parseHtmlToDoc(rawText, this.schema, this.assetStore);
      sourceFormat = 'html';
    } else {
      doc = parseTxtToDoc(rawText, this.schema);
      sourceFormat = 'txt';
    }

    return this._initState(doc, { fileName: inputCheck.fileName, sourceFormat });
  }

  async openFromFile(file) {
    const gen = ++this.generation;
    this.closed = false;
    if (!file) {
      return { ok: false, error: 'No file provided.' };
    }
    if (
      typeof file.size === 'number' &&
      file.size > DOCUMENT_LIMITS.maxDocxCompressedBytes
    ) {
      const mb = Math.round(DOCUMENT_LIMITS.maxDocxCompressedBytes / (1024 * 1024));
      return { ok: false, error: `Document exceeds the ${mb} MiB size limit.` };
    }

    const buffer = await file.arrayBuffer();
    if (gen !== this.generation || this.closed) {
      return { ok: false, stale: true, error: 'Stale document import ignored.' };
    }

    const bytes = new Uint8Array(buffer);
    const ext = String(file.name || '')
      .split('.')
      .pop()
      .toLowerCase();
    if (ext === 'docx' || ext === 'doc' || ext === 'docm') {
      return this.openFromDocxBytes(bytes, { fileName: file.name, generation: gen });
    }

    const inputCheck = validateDocumentInput({ bytes, fileName: file.name });
    if (!inputCheck.valid) {
      return { ok: false, error: inputCheck.error };
    }

    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return this.openFromText({
      text,
      fileName: inputCheck.fileName,
      ext: inputCheck.ext,
      generation: gen,
    });
  }

  async openFromDocxBytes(bytes, { fileName = 'Imported.docx', generation } = {}) {
    if (generation !== undefined && generation !== this.generation) {
      return { ok: false, stale: true, error: 'Stale document import ignored.' };
    }
    if (generation === undefined) {
      this.generation++;
    }
    const gen = generation ?? this.generation;
    const { importDocxBytes } = await import('./docx-import.js');
    if (gen !== this.generation || this.closed) {
      return { ok: false, stale: true, error: 'Stale document import ignored.' };
    }
    this.assetStore.clear();
    const res = importDocxBytes(bytes, {
      fileName,
      schema: this.schema,
      assetStore: this.assetStore,
    });
    if (!res.ok) {
      this.assetStore.clear();
      return { ok: false, error: res.error };
    }
    return this._initState(res.doc, {
      fileName,
      sourceFormat: 'docx',
      pageSettings: res.pageSettings,
      headerFooter: res.headerFooter,
      warnings: res.warnings,
    });
  }

  applyTransaction(tr) {
    if (!this.state || this.closed) {
      return { ok: false, error: 'No active document.' };
    }
    if (tr.docChanged) {
      const check = validateDocumentTree(tr.doc);
      if (!check.valid) {
        return { ok: false, error: check.error };
      }
    }
    this.state = this.state.apply(tr);
    if (tr.getMeta('revixCloseHistoryAfter')) {
      this.state = this.state.apply(closeHistory(this.state.tr));
    }
    if (tr.docChanged) {
      this.revision++;
      if (!tr.getMeta('revixFromLayoutUndo')) {
        this._timelineUndo.push('doc');
        this._timelineRedo = [];
      }
    }
    return { ok: true, state: this.state, docChanged: tr.docChanged };
  }

  setPageSettings(nextSettings) {
    if (!this.state || this.closed) return { ok: false, error: 'No active document.' };
    const check = validatePageSettings({ ...this.pageSettings, ...nextSettings });
    if (!check.valid) return { ok: false, error: check.error };
    this._layoutUndo.push({
      pageSettings: { ...this.pageSettings },
      headerFooter: { ...this.headerFooter },
    });
    this._layoutRedo = [];
    this._timelineUndo.push('layout');
    this._timelineRedo = [];
    this.pageSettings = check.settings;
    this.layoutRevision++;
    return { ok: true, pageSettings: this.pageSettings };
  }

  setHeaderFooter(nextHf) {
    if (!this.state || this.closed) return { ok: false, error: 'No active document.' };
    this._layoutUndo.push({
      pageSettings: { ...this.pageSettings },
      headerFooter: { ...this.headerFooter },
    });
    this._layoutRedo = [];
    this._timelineUndo.push('layout');
    this._timelineRedo = [];
    this.headerFooter = { ...this.headerFooter, ...nextHf };
    this.layoutRevision++;
    return { ok: true, headerFooter: this.headerFooter };
  }

  getPagination() {
    if (!this.state) return null;
    return paginateDocument(this.state.doc, this.pageSettings, this.headerFooter);
  }

  undo() {
    if (!this.state || this.closed) return false;
    const top = this._timelineUndo[this._timelineUndo.length - 1];
    if (top === 'layout' && this._layoutUndo.length > 0) {
      this._timelineUndo.pop();
      this._layoutRedo.push({
        pageSettings: { ...this.pageSettings },
        headerFooter: { ...this.headerFooter },
      });
      this._timelineRedo.push('layout');
      const prev = this._layoutUndo.pop();
      this.pageSettings = prev.pageSettings;
      this.headerFooter = prev.headerFooter;
      this.layoutRevision++;
      return true;
    }
    const ok = undo(this.state, (tr) => {
      tr.setMeta('revixFromLayoutUndo', true);
      return this.applyTransaction(tr);
    });
    if (ok) {
      if (this._timelineUndo[this._timelineUndo.length - 1] === 'doc') {
        this._timelineUndo.pop();
      }
      this._timelineRedo.push('doc');
    }
    return ok;
  }

  redo() {
    if (!this.state || this.closed) return false;
    const top = this._timelineRedo[this._timelineRedo.length - 1];
    if (top === 'layout' && this._layoutRedo.length > 0) {
      this._timelineRedo.pop();
      this._layoutUndo.push({
        pageSettings: { ...this.pageSettings },
        headerFooter: { ...this.headerFooter },
      });
      this._timelineUndo.push('layout');
      const next = this._layoutRedo.pop();
      this.pageSettings = next.pageSettings;
      this.headerFooter = next.headerFooter;
      this.layoutRevision++;
      return true;
    }
    const ok = redo(this.state, (tr) => {
      tr.setMeta('revixFromLayoutUndo', true);
      return this.applyTransaction(tr);
    });
    if (ok) {
      if (this._timelineRedo[this._timelineRedo.length - 1] === 'doc') {
        this._timelineRedo.pop();
      }
      this._timelineUndo.push('doc');
    }
    return ok;
  }

  canUndo() {
    return Boolean(
      this.state && (this._layoutUndo.length > 0 || undoDepth(this.state) > 0),
    );
  }

  canRedo() {
    return Boolean(
      this.state && (this._layoutRedo.length > 0 || redoDepth(this.state) > 0),
    );
  }

  resetToInitial() {
    if (!this.state || !this.initialDoc || this.closed) return false;
    const tr = this.state.tr.replaceWith(
      0,
      this.state.doc.content.size,
      this.initialDoc.content,
    );
    const res = this.applyTransaction(tr);
    return res.ok;
  }

  get hasUnsavedChanges() {
    if (!this.state || !this.exportedDoc || this.closed) return false;
    return (
      !this.state.doc.eq(this.exportedDoc) ||
      this.layoutRevision !== this.exportedLayoutRevision
    );
  }

  markExported() {
    if (!this.state) return;
    this.exportedDoc = this.state.doc;
    this.exportedRevision = this.revision;
    this.exportedLayoutRevision = this.layoutRevision;
  }

  getStats() {
    if (!this.state) return { words: 0, characters: 0, paragraphs: 0 };
    return computeDocumentStats(this.state.doc);
  }

  getOutline() {
    if (!this.state) return [];
    return extractDocumentOutline(this.state.doc);
  }

  async addImageFile(file) {
    const gen = this.generation;
    if (!this.state || this.closed) {
      return { ok: false, stale: true, error: 'No active document.' };
    }
    if (!file) {
      return { ok: false, error: 'No image file provided.' };
    }
    if (typeof file.size === 'number' && file.size > DOCUMENT_LIMITS.maxImageFileBytes) {
      const mb = Math.round(DOCUMENT_LIMITS.maxImageFileBytes / (1024 * 1024));
      return { ok: false, error: `Image exceeds the ${mb} MiB file size limit.` };
    }
    const buffer = await file.arrayBuffer();
    if (gen !== this.generation || this.closed || !this.state) {
      return { ok: false, stale: true, error: 'Stale image import ignored.' };
    }
    return this.assetStore.addBytes(new Uint8Array(buffer), {
      fileName: file.name || 'image',
      declaredMime: file.type || '',
    });
  }

  exportTxt({ fileName } = {}) {
    if (!this.state) {
      return { ok: false, error: 'No active document.' };
    }
    const text = docToPlainText(this.state.doc);
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > DOCUMENT_LIMITS.maxExportBytes) {
      return { ok: false, error: 'Exported text exceeds maximum export size limit.' };
    }
    const outName = resolveDocumentExportFilename(fileName || this.fileName, 'txt');
    const mime = 'text/plain;charset=utf-8';
    const blob = new Blob([bytes], { type: mime });
    return {
      ok: true,
      format: 'txt',
      fileName: outName,
      mime,
      bytes,
      blob,
      text,
      warning: 'Plain text export does not preserve rich text formatting.',
    };
  }

  exportHtml({ fileName } = {}) {
    if (!this.state) {
      return { ok: false, error: 'No active document.' };
    }
    const outName = resolveDocumentExportFilename(fileName || this.fileName, 'html');
    const title = outName.replace(/\.html$/i, '');
    const html = docToStandaloneHtml(this.state.doc, {
      title,
      assetStore: this.assetStore,
    });
    const bytes = new TextEncoder().encode(html);
    if (bytes.length > DOCUMENT_LIMITS.maxExportBytes) {
      return { ok: false, error: 'Exported HTML exceeds maximum export size limit.' };
    }
    const mime = 'text/html;charset=utf-8';
    const blob = new Blob([bytes], { type: mime });
    return {
      ok: true,
      format: 'html',
      fileName: outName,
      mime,
      bytes,
      blob,
      html,
    };
  }

  exportMarkdown({ fileName } = {}) {
    if (!this.state) {
      return { ok: false, error: 'No active document.' };
    }
    return docToMarkdownPackage(this.state.doc, {
      fileName: fileName || this.fileName,
      assetStore: this.assetStore,
    });
  }

  async exportDocx({ fileName } = {}) {
    if (!this.state || this.closed) {
      return { ok: false, error: 'No active document.' };
    }
    const gen = this.generation;
    const rev = this.revision;
    const layoutRev = this.layoutRevision;
    const { exportDocToDocx } = await import('./docx-export.js');
    if (gen !== this.generation || this.closed || !this.state) {
      return {
        ok: false,
        stale: true,
        error: 'Export cancelled due to document change.',
      };
    }
    if (rev !== this.revision || layoutRev !== this.layoutRevision) {
      return {
        ok: false,
        stale: true,
        error: 'Document changed during DOCX export preparation.',
      };
    }
    return exportDocToDocx(this.state.doc, {
      fileName: fileName || this.fileName,
      pageSettings: this.pageSettings,
      headerFooter: this.headerFooter,
      assetStore: this.assetStore,
    });
  }

  async exportPdf({ fileName } = {}) {
    if (!this.state || this.closed) {
      return { ok: false, error: 'No active document.' };
    }
    const gen = this.generation;
    const rev = this.revision;
    const layoutRev = this.layoutRevision;
    const { exportDocToPdf } = await import('./pdf-export.js');
    if (gen !== this.generation || this.closed || !this.state) {
      return {
        ok: false,
        stale: true,
        error: 'Export cancelled due to document change.',
      };
    }
    if (rev !== this.revision || layoutRev !== this.layoutRevision) {
      return {
        ok: false,
        stale: true,
        error: 'Document changed during PDF export preparation.',
      };
    }
    return exportDocToPdf(this.state.doc, {
      fileName: fileName || this.fileName,
      pageSettings: this.pageSettings,
      headerFooter: this.headerFooter,
      assetStore: this.assetStore,
    });
  }

  close() {
    this.generation++;
    this.closed = true;
    this.state = null;
    this.initialDoc = null;
    this.exportedDoc = null;
    this.assetStore.clear();
  }

  gcAssets(extraRetainedIds = null) {
    if (!this.state || this.closed) {
      this.assetStore.clear();
      return 0;
    }
    if (this.canUndo() || this.canRedo()) {
      // Preserve assets potentially reachable via undo/redo until history is cleared
      return 0;
    }
    const retained = new Set(extraRetainedIds || []);
    const collect = (doc) => {
      if (!doc) return;
      doc.descendants((node) => {
        if (node.type?.name === 'doc_image' && node.attrs?.assetId) {
          retained.add(node.attrs.assetId);
        }
        return true;
      });
    };
    collect(this.state.doc);
    collect(this.initialDoc);
    collect(this.exportedDoc);
    return this.assetStore.releaseUnused(retained);
  }
}
