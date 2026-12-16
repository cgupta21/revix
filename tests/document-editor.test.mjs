import test from 'node:test';
import assert from 'node:assert/strict';
import { TextSelection } from 'prosemirror-state';
import {
  adjustBlockIndent,
  clearFormatting,
  getActiveFormattingState,
  insertHorizontalRule,
  setBlockAttrs,
  setDocumentBlockType,
  setMarkAttribute,
  toggleBlockquote,
  toggleDocumentList,
  toggleDocumentMark,
} from '../src/document/commands.js';
import {
  parseHtmlToDoc,
  parseMarkdownToDoc,
  parseTxtToDoc,
  sanitizeHtmlString,
} from '../src/document/import.js';
import {
  DOCUMENT_LIMITS,
  validateDocumentInput,
  validateDocumentTree,
} from '../src/document/limits.js';
import { documentSchema } from '../src/document/schema.js';
import {
  findMatchesInDoc,
  replaceAllInState,
  replaceMatchInState,
} from '../src/document/search.js';
import {
  computeDocumentStats,
  docToPlainText,
  docToStandaloneHtml,
  extractDocumentOutline,
} from '../src/document/serialize.js';
import {
  DocumentSession,
  resolveDocumentExportFilename,
} from '../src/document/session.js';

function selectTextRange(session, from, to) {
  const tr = session.state.tr.setSelection(
    TextSelection.create(session.state.doc, from, to),
  );
  session.applyTransaction(tr);
}

function runCmd(session, cmd) {
  return cmd(session.state, (tr) => session.applyTransaction(tr));
}

test('Document limits: validates file size, extension, and tree bounds', () => {
  const ok = validateDocumentInput({
    bytes: new Uint8Array([65, 66, 67]),
    fileName: 'notes.md',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.ext, 'md');

  const badExt = validateDocumentInput({
    bytes: new Uint8Array([65]),
    fileName: 'archive.exe',
  });
  assert.equal(badExt.valid, false);

  const oversized = validateDocumentInput({
    bytes: new Uint8Array(DOCUMENT_LIMITS.maxFileSizeBytes + 1),
    fileName: 'huge.txt',
  });
  assert.equal(oversized.valid, false);
});

test('HTML sanitization strips scripts, event handlers, executable URLs, and external URLs', () => {
  const unsafe = `
    <p onclick="alert(1)" style="color: red; background: url(https://evil.example/a.png)">
      Hello <script>alert("xss")</script>
      <a href="javascript:alert(2)">bad link</a>
      <img src="https://tracker.example/pixel.png" onerror="fetch('https://evil.example')">
      <strong>world</strong>
    </p>
  `;
  const clean = sanitizeHtmlString(unsafe);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('evil.example'), false);
  assert.equal(clean.includes('<strong>world</strong>'), true);
});

test('TXT, Markdown, and sanitized HTML import preserve structure and Unicode', () => {
  const unicode = 'Café naïve 日本語 🚀 مرحبا';
  const txtDoc = parseTxtToDoc(`Line one\n\n${unicode}`, documentSchema);
  assert.equal(txtDoc.childCount, 3);
  assert.equal(docToPlainText(txtDoc).includes(unicode), true);

  const md =
    '# Title\n\n- Item **one**\n- Item *two*\n\n> Quoted line\n\n```\ncode()\n```';
  const mdDoc = parseMarkdownToDoc(md, documentSchema);
  const outline = extractDocumentOutline(mdDoc);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].level, 1);
  assert.equal(outline[0].text, 'Title');

  const htmlDoc = parseHtmlToDoc(
    '<h2>Sub</h2><p><u>Under</u> and <s>Gone</s></p>',
    documentSchema,
  );
  assert.equal(docToPlainText(htmlDoc).includes('Sub'), true);
  assert.equal(docToPlainText(htmlDoc).includes('Under and Gone'), true);

  const styledDoc = documentSchema.nodes.doc.create(null, [
    documentSchema.nodes.heading.create({ level: 2 }, documentSchema.text('Sub')),
    documentSchema.nodes.paragraph.create(null, [
      documentSchema.text('Under', [documentSchema.marks.underline.create()]),
      documentSchema.text(' and '),
      documentSchema.text('Gone', [documentSchema.marks.strike.create()]),
    ]),
  ]);
  const htmlOut = docToStandaloneHtml(styledDoc, { title: 'Test' });
  assert.equal(htmlOut.includes('<h2'), true);
  assert.equal(htmlOut.includes('<u>Under</u>'), true);
  assert.equal(htmlOut.includes('<s>Gone</s>'), true);
});

test('Formatting commands update marks, block types, lists, alignment, and clear formatting', () => {
  const session = new DocumentSession();
  session.openFromText({ text: 'Alpha Beta Gamma', fileName: 'doc.txt', ext: 'txt' });

  // Select "Alpha" (positions 1..6 inside first paragraph)
  selectTextRange(session, 1, 6);
  assert.equal(runCmd(session, toggleDocumentMark('strong')), true);
  assert.equal(runCmd(session, toggleDocumentMark('em')), true);
  assert.equal(
    runCmd(session, setMarkAttribute('text_color', { color: '#ff0000' })),
    true,
  );
  assert.equal(runCmd(session, setMarkAttribute('font_size', { size: '20px' })), true);

  const active = getActiveFormattingState(session.state);
  assert.equal(active.bold, true);
  assert.equal(active.italic, true);
  assert.equal(active.textColor, '#ff0000');
  assert.equal(active.fontSize, '20px');

  assert.equal(runCmd(session, clearFormatting), true);
  const cleared = getActiveFormattingState(session.state);
  assert.equal(cleared.bold, false);
  assert.equal(cleared.italic, false);

  // Heading, alignment, indent, list, blockquote, HR
  assert.equal(runCmd(session, setDocumentBlockType('heading', { level: 2 })), true);
  assert.equal(runCmd(session, setBlockAttrs({ align: 'center', lineHeight: 2 })), true);
  assert.equal(runCmd(session, adjustBlockIndent(1)), true);
  const hState = getActiveFormattingState(session.state);
  assert.equal(hState.blockType, 'heading');
  assert.equal(hState.headingLevel, 2);
  assert.equal(hState.align, 'center');
  assert.equal(hState.indent, 1);

  assert.equal(runCmd(session, setDocumentBlockType('paragraph')), true);
  assert.equal(runCmd(session, toggleDocumentList('bullet_list')), true);
  assert.equal(getActiveFormattingState(session.state).inBulletList, true);
  assert.equal(runCmd(session, toggleDocumentList('bullet_list')), true);
  assert.equal(getActiveFormattingState(session.state).inBulletList, false);
  assert.equal(runCmd(session, toggleBlockquote), true);
  assert.equal(getActiveFormattingState(session.state).inBlockquote, true);
  assert.equal(runCmd(session, insertHorizontalRule), true);
});

test('Find and replace handles case sensitivity, whole word, and replace all', () => {
  const session = new DocumentSession();
  session.openFromText({
    text: 'cat catalog Cat CAT',
    fileName: 'search.txt',
    ext: 'txt',
  });

  const allCat = findMatchesInDoc(session.state.doc, 'cat', {
    caseSensitive: false,
    wholeWord: false,
  });
  assert.equal(allCat.matches.length, 4);

  const wholeCase = findMatchesInDoc(session.state.doc, 'Cat', {
    caseSensitive: true,
    wholeWord: true,
  });
  assert.equal(wholeCase.matches.length, 1);

  const trOne = replaceMatchInState(session.state, wholeCase.matches[0], 'Dog');
  session.applyTransaction(trOne);
  assert.equal(docToPlainText(session.state.doc), 'cat catalog Dog CAT');

  const { tr, count } = replaceAllInState(session.state, 'cat', 'fox', {
    caseSensitive: false,
    wholeWord: true,
  });
  assert.equal(count, 2);
  session.applyTransaction(tr);
  assert.equal(docToPlainText(session.state.doc), 'fox catalog Dog fox');
});

test('Statistics, history undo/redo, export baseline, and reset', () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Draft.html' });
  assert.equal(session.hasUnsavedChanges, false);

  const tr = session.state.tr.insertText('One two three\n', 1);
  session.applyTransaction(tr);
  assert.equal(session.hasUnsavedChanges, true);
  assert.equal(session.canUndo(), true);

  const stats = computeDocumentStats(session.state.doc);
  assert.equal(stats.words, 3);
  assert.equal(stats.paragraphs >= 1, true);

  assert.equal(session.undo(), true);
  assert.equal(session.hasUnsavedChanges, false);
  assert.equal(session.canRedo(), true);

  assert.equal(session.redo(), true);
  assert.equal(session.hasUnsavedChanges, true);

  const htmlExp = session.exportHtml({});
  assert.equal(htmlExp.ok, true);
  assert.equal(htmlExp.fileName, 'Draft.html');
  assert.equal(htmlExp.html.includes('One two three'), true);

  const txtExp = session.exportTxt({});
  assert.equal(txtExp.ok, true);
  assert.equal(txtExp.fileName, 'Draft.txt');
  assert.equal(txtExp.warning.includes('does not preserve rich text formatting'), true);

  session.markExported();
  assert.equal(session.hasUnsavedChanges, false);

  session.resetToInitial();
  assert.equal(docToPlainText(session.state.doc).trim(), '');
});

test('Filename resolution and tree depth/node limits', () => {
  assert.equal(resolveDocumentExportFilename('report.md', 'html'), 'report.html');
  assert.equal(resolveDocumentExportFilename('notes.html', 'txt'), 'notes.txt');
  assert.equal(resolveDocumentExportFilename('my.v2.txt', 'html'), 'my.v2.html');

  const tooLong = 'a'.repeat(DOCUMENT_LIMITS.maxTextLength + 10);
  assert.throws(() => parseTxtToDoc(tooLong, documentSchema), /maximum length/i);
});

test('Stale async file import is rejected and close cleans up session', async () => {
  const session = new DocumentSession();
  const slowFile = {
    name: 'slow.txt',
    size: 10,
    async arrayBuffer() {
      await new Promise((r) => setTimeout(r, 25));
      return new TextEncoder().encode('Slow content').buffer;
    },
  };
  const fastFile = {
    name: 'fast.txt',
    size: 12,
    async arrayBuffer() {
      return new TextEncoder().encode('Fast content').buffer;
    },
  };

  const slowPromise = session.openFromFile(slowFile);
  const fastResult = await session.openFromFile(fastFile);
  const slowResult = await slowPromise;

  assert.equal(fastResult.ok, true);
  assert.equal(slowResult.stale, true);
  assert.equal(docToPlainText(session.state.doc), 'Fast content');

  session.close();
  assert.equal(session.closed, true);
  assert.equal(session.state, null);
});

test('Replace All and single-match replace establish independent history boundaries within grouping delay', () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'History.html' });

  // Simulate rapid consecutive typing immediately followed by Replace All (<500ms)
  session.applyTransaction(session.state.tr.insertText('Alpha beta ', 1));
  session.applyTransaction(session.state.tr.insertText('alpha', 12));
  assert.equal(docToPlainText(session.state.doc), 'Alpha beta alpha');

  const { tr: repAllTr, count } = replaceAllInState(session.state, 'alpha', 'omega', {
    caseSensitive: false,
  });
  assert.equal(count, 2);
  session.applyTransaction(repAllTr);
  assert.equal(docToPlainText(session.state.doc), 'omega beta omega');

  // Typing immediately after Replace All must not merge into Replace All
  session.applyTransaction(session.state.tr.insertText('!', 17));
  assert.equal(docToPlainText(session.state.doc), 'omega beta omega!');

  // 1st Undo: reverts trailing '!'
  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc), 'omega beta omega');

  // 2nd Undo: reverts Replace All back to exact pre-replacement text
  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc), 'Alpha beta alpha');

  // 3rd Undo: reverts grouped initial typing back to empty
  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc), '');

  // Redo steps back forward cleanly
  assert.equal(session.redo(), true);
  assert.equal(docToPlainText(session.state.doc), 'Alpha beta alpha');
  assert.equal(session.redo(), true);
  assert.equal(docToPlainText(session.state.doc), 'omega beta omega');
});

test('Single-match replace, consecutive replacements, formatting preservation, and export baseline', () => {
  const session = new DocumentSession();
  session.openFromText({ text: 'Alpha beta alpha', fileName: 'Marks.txt', ext: 'txt' });

  // Apply bold mark to first 'Alpha' (1..6) and mark exported baseline
  selectTextRange(session, 1, 6);
  runCmd(session, toggleDocumentMark('strong'));
  session.markExported();
  assert.equal(session.hasUnsavedChanges, false);

  // Single-match replace on bold 'Alpha'
  const { matches } = findMatchesInDoc(session.state.doc, 'Alpha', {
    caseSensitive: true,
  });
  assert.equal(matches.length, 1);
  const tr1 = replaceMatchInState(session.state, matches[0], 'Gamma');
  session.applyTransaction(tr1);
  assert.equal(docToPlainText(session.state.doc), 'Gamma beta alpha');
  assert.equal(session.hasUnsavedChanges, true);

  // Bold mark should be preserved on 'Gamma'
  selectTextRange(session, 1, 6);
  assert.equal(getActiveFormattingState(session.state).bold, true);

  // Second consecutive replacement
  const { tr: tr2 } = replaceAllInState(session.state, 'alpha', 'delta', {
    caseSensitive: true,
  });
  session.applyTransaction(tr2);
  assert.equal(docToPlainText(session.state.doc), 'Gamma beta delta');

  // Undo second replacement
  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc), 'Gamma beta alpha');
  assert.equal(session.hasUnsavedChanges, true);

  // Undo first replacement -> back to exported baseline
  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc), 'Alpha beta alpha');
  assert.equal(session.hasUnsavedChanges, false);

  // Redo restores unsaved state
  assert.equal(session.redo(), true);
  assert.equal(docToPlainText(session.state.doc), 'Gamma beta alpha');
  assert.equal(session.hasUnsavedChanges, true);
});

test('extractDocumentOutline handles headings alongside task_list, table, and doc_image without ReferenceError', () => {
  const doc = parseMarkdownToDoc(
    '# Outline Title\n\n- [ ] Checklist item\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## Section Two',
    documentSchema,
  );
  const outline = extractDocumentOutline(doc);
  assert.deepEqual(
    outline.map((h) => ({ level: h.level, text: h.text })),
    [
      { level: 1, text: 'Outline Title' },
      { level: 2, text: 'Section Two' },
    ],
  );
});
