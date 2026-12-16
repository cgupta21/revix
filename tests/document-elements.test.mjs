import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { DocumentAssetStore } from '../src/document/assets.js';
import {
  addTableColAfter,
  addTableRowAfter,
  clearParagraphFormatting,
  deleteCurrentTable,
  deleteSelectedImage,
  deleteTableCol,
  deleteTableRow,
  getActiveFormattingState,
  insertDocumentImage,
  insertTable,
  mergeTableCells,
  removeDocumentLink,
  setBlockAttrs,
  setDocumentLink,
  setTableCellAlign,
  setTableCellBackground,
  splitTableCell,
  toggleTableHeaderRow,
  toggleTaskItemChecked,
  toggleTaskList,
  updateSelectedImageAttrs,
} from '../src/document/commands.js';
import { DOCUMENT_LIMITS, validateDocumentTree } from '../src/document/limits.js';
import { sanitizeHtmlAllowlist, sanitizeSafeUrl } from '../src/document/security.js';
import { docToPlainText, docToStandaloneHtml } from '../src/document/serialize.js';
import { DocumentSession } from '../src/document/session.js';

function makeValidPngHeaderBytes(width = 16, height = 8) {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk length = 13
  bytes[11] = 13;
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function makeValidWebpVp8lBytes(width = 20, height = 10) {
  const bytes = new Uint8Array(32);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  bytes[21] = bits & 0xff;
  bytes[22] = (bits >> 8) & 0xff;
  bytes[23] = (bits >> 16) & 0xff;
  bytes[24] = (bits >> 24) & 0xff;
  return bytes;
}

function runCmd(session, cmd) {
  return cmd(session.state, (tr) => session.applyTransaction(tr));
}

test('Tables: insertion, row/col ops, merge/split, styling, and invalid limit rejection', () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'TableDoc.html' });

  // Reject oversized table
  assert.equal(runCmd(session, insertTable(DOCUMENT_LIMITS.maxTableRows + 1, 2)), false);
  assert.equal(runCmd(session, insertTable(2, DOCUMENT_LIMITS.maxTableCols + 1)), false);

  // Insert 3x3 table
  assert.equal(runCmd(session, insertTable(3, 3, true)), true);
  let tableNode = null;
  let tablePos = 0;
  session.state.doc.descendants((node, pos) => {
    if (!tableNode && node.type.name === 'table') {
      tableNode = node;
      tablePos = pos;
      return false;
    }
    return true;
  });
  assert.ok(tableNode);
  assert.equal(tableNode.childCount, 3);

  // Place cursor inside first cell's paragraph (tablePos + 4)
  const firstCellPos = tablePos + 4;
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, firstCellPos)),
  );
  assert.equal(getActiveFormattingState(session.state).inTable, true);

  assert.equal(runCmd(session, addTableRowAfter), true);
  assert.equal(runCmd(session, addTableColAfter), true);
  assert.equal(runCmd(session, setTableCellBackground('#fff9db')), true);
  assert.equal(runCmd(session, setTableCellAlign('center')), true);
  assert.equal(runCmd(session, toggleTableHeaderRow), true);

  // Verify 4 rows x 4 cols
  tableNode = session.state.doc.nodeAt(tablePos);
  assert.equal(tableNode.childCount, 4);
  assert.equal(tableNode.firstChild.childCount, 4);

  // Merge first two cells in first row using CellSelection
  const row0 = tableNode.firstChild;
  const c1Pos = tablePos + 2;
  const c2Pos = c1Pos + row0.firstChild.nodeSize;
  session.applyTransaction(
    session.state.tr.setSelection(CellSelection.create(session.state.doc, c1Pos, c2Pos)),
  );
  assert.equal(runCmd(session, mergeTableCells), true);
  assert.equal(session.state.doc.nodeAt(c1Pos).attrs.colspan, 2);

  // Split cell back
  assert.equal(runCmd(session, splitTableCell), true);
  assert.equal(session.state.doc.nodeAt(c1Pos).attrs.colspan, 1);

  assert.equal(runCmd(session, deleteTableRow), true);
  assert.equal(runCmd(session, deleteTableCol), true);
  assert.equal(runCmd(session, deleteCurrentTable), true);

  // Undo restores deleted table
  assert.equal(session.undo(), true);
  let restored = false;
  session.state.doc.descendants((n) => {
    if (n.type.name === 'table') restored = true;
  });
  assert.equal(restored, true);
});

test('Images: validation, dimension limits, asset lifecycle, resize, delete, and undo/redo', () => {
  const store = new DocumentAssetStore();

  // Reject invalid signature
  const bad = store.addBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
  assert.equal(bad.ok, false);

  // Reject oversized dimensions
  const huge = store.addBytes(
    makeValidPngHeaderBytes(DOCUMENT_LIMITS.maxImageDimension + 1, 10),
  );
  assert.equal(huge.ok, false);

  // Accept valid PNG and WebP
  const pngRes = store.addBytes(makeValidPngHeaderBytes(32, 16), {
    fileName: 'logo.png',
    declaredMime: 'image/png',
  });
  assert.equal(pngRes.ok, true);
  assert.equal(pngRes.width, 32);
  assert.equal(pngRes.height, 16);

  const webpRes = store.addBytes(makeValidWebpVp8lBytes(40, 20), {
    fileName: 'photo.webp',
    declaredMime: 'image/webp',
  });
  assert.equal(webpRes.ok, true);
  assert.equal(webpRes.width, 40);
  assert.equal(webpRes.height, 20);

  // Data URL generation for standalone HTML export
  assert.equal(
    store.getDataUrl(pngRes.assetId).startsWith('data:image/png;base64,'),
    true,
  );

  // Release unused releases webpRes if only pngRes retained
  const released = store.releaseUnused(new Set([pngRes.assetId]));
  assert.equal(released, 1);
  assert.equal(store.get(webpRes.assetId), null);

  // Session image insert, resize, delete, undo/redo
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Images.html' });
  const asset = session.assetStore.addBytes(makeValidPngHeaderBytes(100, 50), {
    fileName: 'pic.png',
  });
  assert.equal(asset.ok, true);
  assert.equal(
    runCmd(
      session,
      insertDocumentImage({
        assetId: asset.assetId,
        width: 100,
        height: 50,
        naturalWidth: 100,
        naturalHeight: 50,
        alt: 'Sample pic',
        caption: 'Figure 1',
      }),
    ),
    true,
  );

  let imgPos = -1;
  session.state.doc.descendants((n, pos) => {
    if (n.type.name === 'doc_image') {
      imgPos = pos;
      return false;
    }
    return true;
  });
  assert.notEqual(imgPos, -1);

  session.applyTransaction(
    session.state.tr.setSelection(NodeSelection.create(session.state.doc, imgPos)),
  );
  assert.equal(
    runCmd(session, updateSelectedImageAttrs({ width: 200, height: 100, align: 'left' })),
    true,
  );
  assert.equal(session.state.doc.nodeAt(imgPos).attrs.width, 200);

  assert.equal(runCmd(session, deleteSelectedImage), true);
  assert.equal(docToPlainText(session.state.doc).includes('Figure 1'), false);

  assert.equal(session.undo(), true);
  assert.equal(docToPlainText(session.state.doc).includes('Figure 1'), true);
});

test('Hyperlinks: safe protocol allowlist, obfuscation rejection, and link commands', () => {
  assert.equal(
    sanitizeSafeUrl('https://revix-app.pages.dev/'),
    'https://revix-app.pages.dev/',
  );
  assert.equal(sanitizeSafeUrl('mailto:team@example.com'), 'mailto:team@example.com');
  assert.equal(sanitizeSafeUrl('#section-1'), '#section-1');
  assert.equal(sanitizeSafeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeSafeUrl('java\tscript:alert(1)'), null);
  assert.equal(sanitizeSafeUrl('&#x6a;avascript:alert(1)'), null);
  assert.equal(sanitizeSafeUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeSafeUrl('data:text/html,<script>alert(1)</script>'), null);

  const session = new DocumentSession();
  session.openFromText({ text: 'Visit REVIX', fileName: 'Links.txt', ext: 'txt' });
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, 7, 12)),
  );

  assert.equal(runCmd(session, setDocumentLink({ href: 'javascript:alert(1)' })), false);
  assert.equal(
    runCmd(session, setDocumentLink({ href: 'https://revix-app.pages.dev/' })),
    true,
  );
  assert.equal(
    getActiveFormattingState(session.state).linkHref,
    'https://revix-app.pages.dev/',
  );

  assert.equal(runCmd(session, removeDocumentLink), true);
  assert.equal(getActiveFormattingState(session.state).linkHref, '');
});

test('Checklists, advanced paragraph formatting, and serialization', () => {
  const session = new DocumentSession();
  session.openFromText({ text: 'Task one', fileName: 'Tasks.txt', ext: 'txt' });
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, 1, 5)),
  );

  assert.equal(runCmd(session, toggleTaskList), true);
  assert.equal(getActiveFormattingState(session.state).inTaskList, true);

  let taskItemPos = -1;
  session.state.doc.descendants((n, pos) => {
    if (n.type.name === 'task_item') {
      taskItemPos = pos;
      return false;
    }
    return true;
  });
  assert.notEqual(taskItemPos, -1);
  assert.equal(runCmd(session, toggleTaskItemChecked(taskItemPos)), true);
  assert.equal(session.state.doc.nodeAt(taskItemPos).attrs.checked, true);
  assert.equal(docToPlainText(session.state.doc).includes('[x] Task one'), true);

  // Undo toggles checkbox back
  assert.equal(session.undo(), true);
  assert.equal(session.state.doc.nodeAt(taskItemPos).attrs.checked, false);

  // Paragraph shading, border, spaceBefore, clearParagraphFormatting
  assert.equal(
    runCmd(
      session,
      setBlockAttrs({ spaceBefore: 12, shading: '#fff9db', border: '1px solid #d0d7de' }),
    ),
    true,
  );
  const html = docToStandaloneHtml(session.state.doc, {
    title: 'Checklist',
    assetStore: session.assetStore,
  });
  assert.equal(html.includes('data-type="task-list"'), true);
  assert.equal(html.includes('background-color: #fff9db'), true);

  assert.equal(runCmd(session, clearParagraphFormatting), true);
  assert.equal(getActiveFormattingState(session.state).shading, '');
});

test('Clipboard allowlist sanitizer blocks unsafe tags, remote images, and CSS url()', () => {
  const dirty = `
    <p style="color: #111; background: url(https://evil.example/track.png)">Safe</p>
    <script>alert(1)</script>
    <iframe src="https://evil.example"></iframe>
    <img src="https://evil.example/pixel.png" onerror="alert(1)">
    <a href="javascript:alert(1)">bad</a>
    <a href="https://example.com" onclick="steal()">good</a>
  `;
  const clean = sanitizeHtmlAllowlist(dirty);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('<iframe'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('evil.example'), false);
  assert.equal(clean.includes('href="https://example.com/"'), true);
});

test('Stale async image import is rejected after document switch or close', async () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Doc1.html' });

  const slowImg = {
    name: 'slow.png',
    type: 'image/png',
    size: 32,
    async arrayBuffer() {
      await new Promise((r) => setTimeout(r, 25));
      return makeValidPngHeaderBytes(16, 16).buffer;
    },
  };

  const pending = session.addImageFile(slowImg);
  // Switch to new blank document immediately
  session.createBlank({ fileName: 'Doc2.html' });
  const result = await pending;
  assert.equal(result.stale, true);
  assert.equal(session.assetStore.assets.size, 0);
});

test('Table tree validation enforces maxCellSpan', () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Span.html' });
  const { table, table_row, table_cell, paragraph } = session.schema.nodes;
  const badTable = table.create(null, [
    table_row.create(null, [
      table_cell.create({ colspan: DOCUMENT_LIMITS.maxCellSpan + 1 }, paragraph.create()),
    ]),
  ]);
  const badDoc = session.schema.nodes.doc.create(null, [badTable]);
  const check = validateDocumentTree(badDoc);
  assert.equal(check.valid, false);
});

test('Mixed safe/malicious HTML import preserves safe text and replaces document cleanly', async () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Initial.html' });
  session.applyTransaction(session.state.tr.insertText('Original content', 1));
  assert.equal(session.hasUnsavedChanges, true);

  const mixedHtml =
    '<p>Clean</p><custom-widget>Harmless inner text</custom-widget>' +
    '<img src="https://evil.example/tracker.png" onerror="window.__xss=1">' +
    '<script>window.__xss=2</script>';
  const sanitized = sanitizeHtmlAllowlist(mixedHtml);
  assert.equal(sanitized.includes('Clean'), true);
  assert.equal(sanitized.includes('Harmless inner text'), true);
  assert.equal(sanitized.includes('evil.example'), false);
  assert.equal(sanitized.includes('<script'), false);

  const imported = session.openFromText({
    text: mixedHtml,
    fileName: 'malicious.html',
    ext: 'html',
  });
  assert.equal(imported.ok, true);
  assert.equal(session.fileName, 'malicious.html');
  assert.equal(session.hasUnsavedChanges, false);
  assert.equal(docToPlainText(session.state.doc).includes('Clean'), true);
  assert.equal(docToPlainText(session.state.doc).includes('Original content'), false);

  // Failed import via separate incoming session leaves existing session intact
  const incoming = new DocumentSession();
  const badRes = await incoming.openFromFile({
    name: 'bad.exe',
    size: 10,
    async arrayBuffer() {
      return new Uint8Array([1, 2, 3]).buffer;
    },
  });
  assert.equal(badRes.ok, false);
  incoming.close();
  assert.equal(docToPlainText(session.state.doc).includes('Clean'), true);
});
