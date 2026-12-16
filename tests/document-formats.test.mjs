import test from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import {
  insertDocumentImage,
  insertPageBreak,
  insertTable,
  setDocumentBlockType,
  setDocumentLink,
  toggleDocumentMark,
} from '../src/document/commands.js';
import { DOCX_MIME } from '../src/document/docx-export.js';
import {
  fromPoints,
  paginateDocument,
  toPoints,
  validatePageSettings,
} from '../src/document/layout.js';
import { DOCUMENT_LIMITS } from '../src/document/limits.js';
import {
  DocumentSession,
  resolveDocumentExportFilename,
} from '../src/document/session.js';
import { docToPlainText } from '../src/document/serialize.js';
import {
  parseXmlBounded,
  validateAndUnpackDocxZip,
} from '../src/document/xml-security.js';
import { TextSelection } from 'prosemirror-state';

function makeValidPng1x1() {
  // Valid 1x1 RGBA PNG
  return new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  );
}

function runCmd(session, cmd) {
  return cmd(session.state, (tr) => session.applyTransaction(tr));
}

test('DOCX security: rejects .doc, .docm, path traversal, XXE, external image rels, and deep XML', () => {
  // OLE2 .doc
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  assert.equal(validateAndUnpackDocxZip(ole2, 'legacy.doc').ok, false);

  // .docm
  const validZip = zipSync({
    '[Content_Types].xml': strToU8('<Types></Types>'),
    '_rels/.rels': strToU8('<Relationships></Relationships>'),
    'word/document.xml': strToU8(
      '<w:document><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  assert.equal(validateAndUnpackDocxZip(validZip, 'macro.docm').ok, false);

  // Path traversal
  const traversalZip = zipSync({
    '../evil.xml': strToU8('<evil/>'),
    '[Content_Types].xml': strToU8('<Types/>'),
    '_rels/.rels': strToU8('<Relationships/>'),
    'word/document.xml': strToU8('<w:document><w:body/></w:document>'),
  });
  assert.equal(validateAndUnpackDocxZip(traversalZip, 'bad.docx').ok, false);

  // XXE
  const xxeZip = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    '_rels/.rels': strToU8('<Relationships/>'),
    'word/document.xml': strToU8(
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:body/></w:document>',
    ),
  });
  assert.equal(validateAndUnpackDocxZip(xxeZip, 'xxe.docx').ok, false);

  // Deep XML nesting
  const depth = DOCUMENT_LIMITS.maxXmlDepth + 5;
  const deepXml = '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth);
  assert.throws(
    () => parseXmlBounded(deepXml, DOCUMENT_LIMITS.maxXmlDepth),
    /nesting depth/i,
  );
});

test('DOCX export & round-trip: generates valid WordprocessingML package and detects unsupported features', async () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Proposal.html' });

  session.applyTransaction(session.state.tr.insertText('Executive Summary', 1));
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, 1, 18)),
  );
  runCmd(session, setDocumentBlockType('heading', { level: 1 }));
  runCmd(session, toggleDocumentMark('strong'));
  const endPos = session.state.doc.content.size - 1;
  session.applyTransaction(
    session.state.tr.setSelection(TextSelection.create(session.state.doc, endPos)),
  );

  const pngRes = session.assetStore.addBytes(makeValidPng1x1(), {
    fileName: 'dot.png',
    declaredMime: 'image/png',
  });
  assert.equal(pngRes.ok, true);
  runCmd(
    session,
    insertDocumentImage({
      assetId: pngRes.assetId,
      width: 64,
      height: 64,
      naturalWidth: 1,
      naturalHeight: 1,
      alt: 'Brand dot',
      caption: 'Figure A',
    }),
  );

  const afterImgPos = session.state.doc.content.size;
  session.applyTransaction(
    session.state.tr.insert(afterImgPos, session.schema.nodes.paragraph.create()),
  );
  session.applyTransaction(
    session.state.tr.setSelection(
      TextSelection.create(session.state.doc, afterImgPos + 1),
    ),
  );
  runCmd(session, insertTable(2, 2, true));
  session.setPageSettings({
    preset: 'Letter',
    orientation: 'landscape',
    marginPreset: 'narrow',
  });
  session.setHeaderFooter({
    headerText: 'REVIX Confidential',
    footerText: 'Draft',
    showPageNumbers: true,
  });

  const exp = await session.exportDocx({});
  assert.equal(exp.ok, true);
  assert.equal(exp.mime, DOCX_MIME);
  assert.equal(exp.fileName, 'Proposal.docx');

  // Independent ZIP & XML inspection
  const entries = unzipSync(exp.bytes);
  assert.ok(entries['[Content_Types].xml']);
  assert.ok(entries['word/document.xml']);
  const docXmlStr = strFromU8(entries['word/document.xml']);
  assert.equal(docXmlStr.includes('Executive Summary'), true);
  assert.equal(
    Object.keys(entries).some((k) => k.includes('media/')),
    true,
  );

  // Semantic round-trip import into fresh session
  const reimported = new DocumentSession();
  const impRes = await reimported.openFromDocxBytes(exp.bytes, {
    fileName: 'Proposal.docx',
  });
  assert.equal(impRes.ok, true);
  assert.equal(docToPlainText(reimported.state.doc).includes('Executive Summary'), true);
  assert.equal(reimported.pageSettings.orientation, 'landscape');
  assert.equal(reimported.assetStore.assets.size >= 1, true);

  // Unsupported Word feature detection (w:txbxContent + external image rel)
  const warnDocx = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    '_rels/.rels': strToU8('<Relationships/>'),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.example/a.png" TargetMode="External"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></w:p></w:body></w:document>',
    ),
  });
  const warnRes = await reimported.openFromDocxBytes(warnDocx, { fileName: 'Warn.docx' });
  assert.equal(warnRes.ok, true);
  assert.equal(warnRes.warnings.length >= 2, true);
});

test('Page layout conversions, validation, pagination, page breaks, and layout undo/redo', () => {
  assert.equal(Math.round(toPoints(1, 'in')), 72);
  assert.equal(Math.round(fromPoints(72, 'in')), 1);
  assert.equal(Math.round(toPoints(25.4, 'mm')), 72);

  // Reject margins leaving insufficient printable area
  const bad = validatePageSettings({
    preset: 'A5',
    marginPreset: 'custom',
    marginLeftPt: 200,
    marginRightPt: 200,
  });
  assert.equal(bad.valid, false);

  const session = new DocumentSession();
  session.createBlank({ fileName: 'Paged.html' });
  session.applyTransaction(session.state.tr.insertText('Page One', 1));
  runCmd(session, insertPageBreak);
  session.applyTransaction(
    session.state.tr.insertText('Page Two', session.state.doc.content.size - 1),
  );

  const setRes = session.setPageSettings({ preset: 'Letter', orientation: 'portrait' });
  assert.equal(setRes.ok, true);
  session.setHeaderFooter({
    headerText: 'Header',
    footerText: 'Footer',
    showPageNumbers: true,
    differentFirstPage: true,
  });

  const pag = paginateDocument(
    session.state.doc,
    session.pageSettings,
    session.headerFooter,
  );
  assert.equal(pag.pageCount, 2);
  assert.equal(pag.pages[0].headerText, '');
  assert.equal(pag.pages[1].headerText, 'Header');
  assert.equal(pag.pages[1].footerText.includes('Page 2 of 2'), true);

  // Undo header/footer & page settings
  assert.equal(session.undo(), true);
  assert.equal(session.headerFooter.headerText, '');
  assert.equal(session.undo(), true);
  assert.equal(session.pageSettings.preset, 'A4');
  assert.equal(session.redo(), true);
  assert.equal(session.pageSettings.preset, 'Letter');
});

test('Paginated PDF export supports Extended Latin Unicode and blocks lossy complex scripts', async () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Report.html' });
  session.applyTransaction(
    session.state.tr.insertText('Searchable Title Café naïve e\u0301 €100', 1),
  );
  runCmd(session, insertPageBreak);
  session.applyTransaction(
    session.state.tr.insertText('Second Page Body', session.state.doc.content.size - 1),
  );

  session.setPageSettings({ preset: 'Letter', orientation: 'portrait' });
  const pdfRes = await session.exportPdf({});
  assert.equal(pdfRes.ok, true);
  assert.equal(pdfRes.fileName, 'Report.pdf');
  assert.equal(pdfRes.mime, 'application/pdf');
  assert.equal(pdfRes.pageCount, 2);

  const loaded = await PDFDocument.load(pdfRes.bytes);
  assert.equal(loaded.getPageCount(), 2);
  const { width, height } = loaded.getPage(0).getSize();
  assert.equal(Math.round(width), 612);
  assert.equal(Math.round(height), 792);

  // Verify extractable searchable Unicode text using pdfjs-dist
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: pdfRes.bytes, disableWorker: true });
  const docProxy = await task.promise;
  const page1 = await docProxy.getPage(1);
  const textContent = await page1.getTextContent();
  const joined = textContent.items.map((it) => it.str).join(' ');
  assert.equal(joined.includes('Café'), true);
  assert.equal(joined.includes('naïve'), true);
  await task.destroy();

  // Complex scripts (Devanagari, Kannada, CJK, Arabic, Emoji) must be blocked rather than silently replaced
  for (const sample of ['नमस्ते', 'ನಮಸ್ಕಾರ', '日本語', 'مرحبا', '🚀']) {
    const s2 = new DocumentSession();
    s2.createBlank({ fileName: 'Script.html' });
    s2.applyTransaction(s2.state.tr.insertText(`Test ${sample}`, 1));
    const blocked = await s2.exportPdf({});
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blockedByScript, true);
    assert.equal(blocked.unsupportedScripts.length >= 1, true);
  }
});

test('Markdown export bundles embedded images into ZIP and warns on layout/span loss', () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Guide.html' });
  session.applyTransaction(session.state.tr.insertText('Intro', 1));
  const pngRes = session.assetStore.addBytes(makeValidPng1x1(), {
    fileName: 'icon.png',
    declaredMime: 'image/png',
  });
  runCmd(
    session,
    insertDocumentImage({
      assetId: pngRes.assetId,
      width: 32,
      height: 32,
      naturalWidth: 1,
      naturalHeight: 1,
      alt: 'Icon',
    }),
  );

  const mdZip = session.exportMarkdown({});
  assert.equal(mdZip.ok, true);
  assert.equal(mdZip.fileName, 'Guide.zip');
  assert.equal(mdZip.mime, 'application/zip');
  assert.equal(mdZip.warnings.length >= 1, true);

  const entries = unzipSync(mdZip.bytes);
  assert.ok(entries['Guide.md']);
  assert.equal(strFromU8(entries['Guide.md']).includes('Intro'), true);
  assert.equal(
    Object.keys(entries).some((k) => k.startsWith('assets/')),
    true,
  );

  assert.equal(resolveDocumentExportFilename('Doc.docx', 'pdf'), 'Doc.pdf');
});

test('Independent WordprocessingML DOCX fixture imports headings, merged table, hyperlink, and landscape layout', async () => {
  const independentDocx = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://revix-app.pages.dev/" TargetMode="External"/></Relationships>',
    ),
    'word/styles.xml': strToU8(
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Independent Doc</w:t></w:r></w:p>' +
        '<w:p><w:hyperlink r:id="rLink1"><w:r><w:t>REVIX Link</w:t></w:r></w:hyperlink></w:p>' +
        '<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Merged Header</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr>' +
        '</w:body></w:document>',
    ),
  });

  const session = new DocumentSession();
  const res = await session.openFromDocxBytes(independentDocx, {
    fileName: 'external.docx',
  });
  assert.equal(res.ok, true);
  assert.equal(session.pageSettings.orientation, 'landscape');
  const txt = docToPlainText(session.state.doc);
  assert.equal(txt.includes('Independent Doc'), true);
  assert.equal(txt.includes('REVIX Link'), true);
  assert.equal(txt.includes('Merged Header'), true);
});

test('Asset lifecycle gcAssets preserves undoable assets and stale async export is rejected', async () => {
  const session = new DocumentSession();
  session.createBlank({ fileName: 'Lifecycle.html' });
  const pngRes = session.assetStore.addBytes(makeValidPng1x1(), {
    fileName: 'dot.png',
    declaredMime: 'image/png',
  });
  runCmd(
    session,
    insertDocumentImage({
      assetId: pngRes.assetId,
      width: 32,
      height: 32,
      naturalWidth: 1,
      naturalHeight: 1,
    }),
  );
  // Delete image (still undoable!)
  session.applyTransaction(session.state.tr.delete(0, session.state.doc.content.size));
  assert.equal(session.gcAssets(), 0);
  assert.ok(session.assetStore.get(pngRes.assetId));

  // Stale async export rejected when document changes mid-export
  const pdfPromise = session.exportPdf({});
  session.applyTransaction(session.state.tr.insertText('Mutated mid-export', 1));
  const staleRes = await pdfPromise;
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.stale, true);
});
