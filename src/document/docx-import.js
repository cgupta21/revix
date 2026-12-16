import { strFromU8 } from 'fflate';
import {
  DEFAULT_HEADER_FOOTER,
  DEFAULT_PAGE_SETTINGS,
  normalizePageSettings,
} from './layout.js';
import { DOCUMENT_LIMITS, validateDocumentTree } from './limits.js';
import { documentSchema } from './schema.js';
import { sanitizeSafeUrl } from './security.js';
import {
  findXmlChild,
  findXmlChildren,
  getXmlText,
  parseXmlBounded,
  validateAndUnpackDocxZip,
} from './xml-security.js';

const HIGHLIGHT_COLOR_MAP = Object.freeze({
  yellow: '#ffc93c',
  green: '#8ce99a',
  cyan: '#66d9e8',
  magenta: '#eebefa',
  blue: '#a5d8ff',
  red: '#ffa8a8',
  darkBlue: '#748ffc',
  darkCyan: '#3bc9db',
  darkGreen: '#69db7c',
  darkMagenta: '#da77f2',
  darkRed: '#ff8787',
  darkYellow: '#ffd43b',
  darkGray: '#adb5bd',
  lightGray: '#e9ecef',
});

function twipsToPt(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n / 20 : 0;
}

function twipsToPx(val) {
  return Math.round((twipsToPt(val) * 96) / 72);
}

function emuToPx(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.max(24, Math.round(n / 9525)) : 320;
}

function resolveAttr(attrs, name) {
  if (!attrs) return undefined;
  return attrs[name] ?? attrs[`w:${name}`] ?? attrs[`r:${name}`];
}

function parseRelationships(entries, relPath, warnings) {
  const map = new Map();
  if (!entries[relPath]) return map;
  const xml = parseXmlBounded(strFromU8(entries[relPath]), DOCUMENT_LIMITS.maxXmlDepth);
  for (const rel of findXmlChildren(xml, 'Relationship')) {
    const id = rel.attrs.Id;
    const type = rel.attrs.Type || '';
    const target = rel.attrs.Target || '';
    const mode = rel.attrs.TargetMode || '';
    if (!id) continue;

    if (mode.toLowerCase() === 'external') {
      if (type.endsWith('/hyperlink')) {
        const safe = sanitizeSafeUrl(target);
        if (safe) {
          map.set(id, { kind: 'hyperlink', target: safe });
        } else {
          warnings.push(`Blocked unsafe external hyperlink target: ${target}`);
        }
      } else {
        warnings.push(
          `Blocked external relationship (${type.split('/').pop() || 'unknown'}) to prevent remote fetches.`,
        );
      }
      continue;
    }

    const cleanTarget = target.replace(/^\/+/, '').replace(/\\/g, '/');
    const fullPath = cleanTarget.startsWith('word/')
      ? cleanTarget
      : `word/${cleanTarget}`;
    map.set(id, { kind: type.split('/').pop() || 'part', target: fullPath });
  }
  return map;
}

function parseStylesMap(entries) {
  const headingMap = new Map();
  if (!entries['word/styles.xml']) return headingMap;
  const xml = parseXmlBounded(
    strFromU8(entries['word/styles.xml']),
    DOCUMENT_LIMITS.maxXmlDepth,
  );
  for (const st of findXmlChildren(xml, 'style')) {
    const id = resolveAttr(st.attrs, 'styleId');
    const nameEl = findXmlChild(st, 'name');
    const name = resolveAttr(nameEl?.attrs, 'val') || id || '';
    const match = /^heading\s*([1-6])$/i.exec(name) || /^Heading([1-6])$/i.exec(id || '');
    if (id && match) {
      headingMap.set(id, Number(match[1]));
    }
  }
  return headingMap;
}

function parseNumberingMap(entries) {
  const abstractFormats = new Map();
  const numToAbstract = new Map();
  if (!entries['word/numbering.xml']) return { isOrdered: () => false };
  const xml = parseXmlBounded(
    strFromU8(entries['word/numbering.xml']),
    DOCUMENT_LIMITS.maxXmlDepth,
  );
  for (const abs of findXmlChildren(xml, 'abstractNum')) {
    const absId = resolveAttr(abs.attrs, 'abstractNumId');
    const lvl = findXmlChild(abs, 'lvl');
    const numFmt = findXmlChild(lvl, 'numFmt');
    const val = resolveAttr(numFmt?.attrs, 'val') || 'bullet';
    if (absId) abstractFormats.set(absId, val !== 'bullet');
  }
  for (const num of findXmlChildren(xml, 'num')) {
    const numId = resolveAttr(num.attrs, 'numId');
    const absRef = findXmlChild(num, 'abstractNumId');
    const absId = resolveAttr(absRef?.attrs, 'val');
    if (numId && absId) numToAbstract.set(numId, Boolean(abstractFormats.get(absId)));
  }
  return {
    isOrdered: (numId) => Boolean(numToAbstract.get(String(numId))),
  };
}

function extractMarksFromRPr(rPr, schema) {
  if (!rPr) return [];
  const marks = [];
  const b = findXmlChild(rPr, 'b');
  if (
    b &&
    resolveAttr(b.attrs, 'val') !== '0' &&
    resolveAttr(b.attrs, 'val') !== 'false'
  ) {
    marks.push(schema.marks.strong.create());
  }
  const i = findXmlChild(rPr, 'i');
  if (
    i &&
    resolveAttr(i.attrs, 'val') !== '0' &&
    resolveAttr(i.attrs, 'val') !== 'false'
  ) {
    marks.push(schema.marks.em.create());
  }
  const u = findXmlChild(rPr, 'u');
  if (u && resolveAttr(u.attrs, 'val') !== 'none') {
    marks.push(schema.marks.underline.create());
  }
  const strike = findXmlChild(rPr, 'strike') || findXmlChild(rPr, 'dstrike');
  if (strike && resolveAttr(strike.attrs, 'val') !== '0') {
    marks.push(schema.marks.strike.create());
  }
  const vert = findXmlChild(rPr, 'vertAlign');
  const vertVal = resolveAttr(vert?.attrs, 'val');
  if (vertVal === 'superscript') marks.push(schema.marks.superscript.create());
  if (vertVal === 'subscript') marks.push(schema.marks.subscript.create());

  const rFonts = findXmlChild(rPr, 'rFonts');
  const fontName =
    resolveAttr(rFonts?.attrs, 'ascii') || resolveAttr(rFonts?.attrs, 'hAnsi');
  if (fontName) {
    marks.push(schema.marks.font_family.create({ family: fontName }));
  }
  const sz = findXmlChild(rPr, 'sz');
  const szHalfPt = Number(resolveAttr(sz?.attrs, 'val'));
  if (Number.isFinite(szHalfPt) && szHalfPt > 0) {
    const px = Math.max(8, Math.min(96, Math.round(((szHalfPt / 2) * 96) / 72)));
    marks.push(schema.marks.font_size.create({ size: `${px}px` }));
  }
  const color = findXmlChild(rPr, 'color');
  const colorVal = resolveAttr(color?.attrs, 'val');
  if (colorVal && colorVal !== 'auto' && /^[0-9a-f]{6}$/i.test(colorVal)) {
    marks.push(schema.marks.text_color.create({ color: `#${colorVal.toLowerCase()}` }));
  }
  const hl = findXmlChild(rPr, 'highlight');
  const hlVal = resolveAttr(hl?.attrs, 'val');
  if (hlVal && hlVal !== 'none') {
    const hex = HIGHLIGHT_COLOR_MAP[hlVal] || (hlVal.startsWith('#') ? hlVal : '#ffc93c');
    marks.push(schema.marks.highlight.create({ color: hex }));
  }
  return marks;
}

function scanUnsupportedFeatures(node, warningsSet) {
  if (!node || node.tag === '#text') return;
  if (node.tag.endsWith(':txbxContent') || node.tag === 'txbxContent') {
    warningsSet.add('Text boxes were detected and flattened/omitted where unsupported.');
  } else if (
    node.tag.endsWith(':footnoteReference') ||
    node.tag.endsWith(':endnoteReference')
  ) {
    warningsSet.add('Footnotes or endnotes are not natively editable in REVIX.');
  } else if (
    node.tag.endsWith(':ins') ||
    node.tag.endsWith(':del') ||
    node.tag.endsWith(':trackRevisions')
  ) {
    warningsSet.add(
      'Tracked changes / revisions were detected; revision metadata is not preserved.',
    );
  } else if (node.tag.endsWith(':oMath') || node.tag.endsWith(':oMathPara')) {
    warningsSet.add('Office Math equations are not natively supported.');
  } else if (node.tag.endsWith(':sdt')) {
    warningsSet.add('Content controls (SDT) were unwrapped to standard text.');
  }
  for (const ch of node.children || []) {
    scanUnsupportedFeatures(ch, warningsSet);
  }
}

export function importDocxBytes(
  bytes,
  { fileName = 'Imported.docx', schema = documentSchema, assetStore } = {},
) {
  const unpacked = validateAndUnpackDocxZip(bytes, fileName);
  if (!unpacked.ok) {
    return { ok: false, error: unpacked.error };
  }

  const { entries } = unpacked;
  const warnings = [];
  const warningSet = new Set();

  let docXml;
  try {
    docXml = parseXmlBounded(
      strFromU8(entries['word/document.xml']),
      DOCUMENT_LIMITS.maxXmlDepth,
    );
  } catch (err) {
    return { ok: false, error: err?.message || 'Malformed word/document.xml.' };
  }

  scanUnsupportedFeatures(docXml, warningSet);

  const rels = parseRelationships(entries, 'word/_rels/document.xml.rels', warnings);
  const headingMap = parseStylesMap(entries);
  const numbering = parseNumberingMap(entries);

  const body = findXmlChild(docXml, 'body');
  if (!body) {
    return { ok: false, error: 'DOCX document body is missing.' };
  }

  const sectPrs = findXmlChildren(body, 'sectPr');
  if (sectPrs.length > 1) {
    warningSet.add(
      'Multiple Word sections detected; normalized to a single page layout.',
    );
  }
  const sectPr = sectPrs[sectPrs.length - 1] || null;
  const pgSz = findXmlChild(sectPr, 'pgSz');
  const pgMar = findXmlChild(sectPr, 'pgMar');
  const titlePg = findXmlChild(sectPr, 'titlePg');

  const rawW = twipsToPt(resolveAttr(pgSz?.attrs, 'w')) || DEFAULT_PAGE_SETTINGS.widthPt;
  const rawH = twipsToPt(resolveAttr(pgSz?.attrs, 'h')) || DEFAULT_PAGE_SETTINGS.heightPt;
  const orientation =
    resolveAttr(pgSz?.attrs, 'orient') === 'landscape' || rawW > rawH
      ? 'landscape'
      : 'portrait';

  const pageSettings = normalizePageSettings({
    preset: 'Custom',
    orientation,
    unit: 'mm',
    widthPt: Math.min(rawW, rawH),
    heightPt: Math.max(rawW, rawH),
    marginPreset: 'custom',
    marginTopPt: twipsToPt(resolveAttr(pgMar?.attrs, 'top')) || 72,
    marginBottomPt: twipsToPt(resolveAttr(pgMar?.attrs, 'bottom')) || 72,
    marginLeftPt: twipsToPt(resolveAttr(pgMar?.attrs, 'left')) || 72,
    marginRightPt: twipsToPt(resolveAttr(pgMar?.attrs, 'right')) || 72,
  });

  // Extract header / footer if present
  const headerFooter = {
    ...DEFAULT_HEADER_FOOTER,
    differentFirstPage: Boolean(titlePg),
  };
  for (const [entryName, data] of Object.entries(entries)) {
    if (/^word\/header\d*\.xml$/i.test(entryName)) {
      const hXml = parseXmlBounded(strFromU8(data), DOCUMENT_LIMITS.maxXmlDepth);
      const txt = getXmlText(hXml).trim();
      if (txt && !headerFooter.headerText) headerFooter.headerText = txt;
    } else if (/^word\/footer\d*\.xml$/i.test(entryName)) {
      const fXml = parseXmlBounded(strFromU8(data), DOCUMENT_LIMITS.maxXmlDepth);
      const txt = getXmlText(fXml).trim();
      if (txt && !headerFooter.footerText) {
        headerFooter.footerText = txt;
      }
    }
  }

  function parseParagraph(pNode) {
    const pPr = findXmlChild(pNode, 'pPr');
    const pStyle = resolveAttr(findXmlChild(pPr, 'pStyle')?.attrs, 'val');
    const headingLevel = pStyle ? headingMap.get(pStyle) || 0 : 0;

    const jcVal = resolveAttr(findXmlChild(pPr, 'jc')?.attrs, 'val');
    const align =
      jcVal === 'both'
        ? 'justify'
        : ['left', 'center', 'right', 'justify'].includes(jcVal)
          ? jcVal
          : 'left';
    const indLeft = twipsToPx(resolveAttr(findXmlChild(pPr, 'ind')?.attrs, 'left'));
    const indent = Math.max(0, Math.min(8, Math.round(indLeft / 24)));

    const spacing = findXmlChild(pPr, 'spacing');
    const spaceBefore = Math.max(
      0,
      Math.min(48, twipsToPx(resolveAttr(spacing?.attrs, 'before'))),
    );
    const spaceAfterRaw = resolveAttr(spacing?.attrs, 'after');
    const spaceAfter =
      spaceAfterRaw !== undefined
        ? Math.max(0, Math.min(48, twipsToPx(spaceAfterRaw)))
        : 8;
    const lineRaw = Number(resolveAttr(spacing?.attrs, 'line'));
    const lineHeight =
      Number.isFinite(lineRaw) && lineRaw > 0
        ? Math.max(1, Math.min(3, Number((lineRaw / 240).toFixed(2))))
        : 1.5;

    const shdFill = resolveAttr(findXmlChild(pPr, 'shd')?.attrs, 'fill');
    const shading =
      shdFill && shdFill !== 'auto' && /^[0-9a-f]{6}$/i.test(shdFill)
        ? `#${shdFill.toLowerCase()}`
        : '';

    const numPr = findXmlChild(pPr, 'numPr');
    const numId = resolveAttr(findXmlChild(numPr, 'numId')?.attrs, 'val');
    const ilvl = Number(resolveAttr(findXmlChild(numPr, 'ilvl')?.attrs, 'val')) || 0;

    const inlineNodes = [];
    const extraBlocks = [];

    function processRun(rNode, extraMarks = []) {
      const rPr = findXmlChild(rNode, 'rPr');
      const marks = [...extractMarksFromRPr(rPr, schema), ...extraMarks];

      for (const ch of rNode.children || []) {
        if (ch.tag.endsWith(':t') || ch.tag === 't') {
          const text = getXmlText(ch);
          if (text) inlineNodes.push(schema.text(text, marks));
        } else if (ch.tag.endsWith(':tab') || ch.tag === 'tab') {
          inlineNodes.push(schema.text('\t', marks));
        } else if (ch.tag.endsWith(':br') || ch.tag === 'br') {
          if (resolveAttr(ch.attrs, 'type') === 'page') {
            extraBlocks.push(schema.nodes.page_break.create());
          } else {
            inlineNodes.push(schema.nodes.hard_break.create());
          }
        } else if (ch.tag.endsWith(':drawing') || ch.tag === 'drawing') {
          const imgBlock = parseDrawingToImage(ch);
          if (imgBlock) extraBlocks.push(imgBlock);
        }
      }
    }

    function parseDrawingToImage(drawingNode) {
      let blipId = null;
      let cx = 0;
      let cy = 0;
      let alt = '';
      function walk(n) {
        if (!n || n.tag === '#text') return;
        if (n.tag.endsWith(':blip') || n.tag === 'blip') {
          blipId = resolveAttr(n.attrs, 'embed') || n.attrs['r:embed'];
        } else if (n.tag.endsWith(':extent') || n.tag === 'extent') {
          cx = n.attrs.cx || cx;
          cy = n.attrs.cy || cy;
        } else if (n.tag.endsWith(':docPr') || n.tag === 'docPr') {
          alt = n.attrs.descr || n.attrs.title || n.attrs.name || alt;
        }
        for (const c of n.children || []) walk(c);
      }
      walk(drawingNode);
      if (!blipId || !assetStore) return null;
      const rel = rels.get(blipId);
      if (!rel || rel.kind === 'hyperlink') return null;
      const imgBytes = entries[rel.target];
      if (!imgBytes) return null;
      const added = assetStore.addBytes(imgBytes, {
        fileName: rel.target.split('/').pop(),
      });
      if (!added.ok) {
        warningSet.add(
          `Skipped unsupported or oversized embedded image (${added.error}).`,
        );
        return null;
      }
      const w = cx ? emuToPx(cx) : Math.min(480, added.width);
      const h = cy ? emuToPx(cy) : Math.min(360, added.height);
      return schema.nodes.doc_image.create({
        assetId: added.assetId,
        width: w,
        height: h,
        naturalWidth: added.width,
        naturalHeight: added.height,
        aspectLocked: true,
        align: 'center',
        alt,
        caption: '',
      });
    }

    for (const ch of pNode.children || []) {
      if (ch.tag.endsWith(':r') || ch.tag === 'r') {
        processRun(ch);
      } else if (ch.tag.endsWith(':hyperlink') || ch.tag === 'hyperlink') {
        const rId = resolveAttr(ch.attrs, 'id') || ch.attrs['r:id'];
        const rel = rId ? rels.get(rId) : null;
        const linkMarks =
          rel?.kind === 'hyperlink'
            ? [schema.marks.link.create({ href: rel.target, title: '' })]
            : [];
        for (const run of findXmlChildren(ch, 'r')) {
          processRun(run, linkMarks);
        }
      }
    }

    const attrs = {
      align,
      indent,
      lineHeight,
      spaceBefore,
      spaceAfter,
      shading,
      border: '',
    };
    const block =
      headingLevel >= 1 && headingLevel <= 6
        ? schema.nodes.heading.create({ ...attrs, level: headingLevel }, inlineNodes)
        : schema.nodes.paragraph.create(attrs, inlineNodes);

    return {
      block,
      extraBlocks,
      listInfo: numId ? { ordered: numbering.isOrdered(numId), ilvl } : null,
    };
  }

  function parseTable(tblNode) {
    const trNodes = findXmlChildren(tblNode, 'tr');
    const rowNodes = [];
    for (const tr of trNodes) {
      const trPr = findXmlChild(tr, 'trPr');
      const isHeaderRow = Boolean(findXmlChild(trPr, 'tblHeader'));
      const cells = [];
      for (const tc of findXmlChildren(tr, 'tc')) {
        const tcPr = findXmlChild(tc, 'tcPr');
        const gridSpan = Math.max(
          1,
          Math.min(
            DOCUMENT_LIMITS.maxCellSpan,
            Number(resolveAttr(findXmlChild(tcPr, 'gridSpan')?.attrs, 'val')) || 1,
          ),
        );
        const shdFill = resolveAttr(findXmlChild(tcPr, 'shd')?.attrs, 'fill');
        const background =
          shdFill && shdFill !== 'auto' && /^[0-9a-f]{6}$/i.test(shdFill)
            ? `#${shdFill.toLowerCase()}`
            : null;

        const cellBlocks = [];
        for (const child of tc.children || []) {
          if (child.tag.endsWith(':p') || child.tag === 'p') {
            cellBlocks.push(parseParagraph(child).block);
          }
        }
        const cellType = isHeaderRow
          ? schema.nodes.table_header
          : schema.nodes.table_cell;
        cells.push(
          cellType.create(
            { colspan: gridSpan, rowspan: 1, background },
            cellBlocks.length ? cellBlocks : [schema.nodes.paragraph.create()],
          ),
        );
      }
      if (cells.length) {
        rowNodes.push(schema.nodes.table_row.create(null, cells));
      }
    }
    return rowNodes.length ? schema.nodes.table.create(null, rowNodes) : null;
  }

  const blocks = [];
  let listRun = null;

  const flushList = () => {
    if (!listRun) return;
    const listType = listRun.ordered
      ? schema.nodes.ordered_list
      : schema.nodes.bullet_list;
    blocks.push(
      listType.create(
        null,
        listRun.items.map((p) => schema.nodes.list_item.create(null, [p])),
      ),
    );
    listRun = null;
  };

  for (const child of body.children || []) {
    if (child.tag.endsWith(':p') || child.tag === 'p') {
      const parsed = parseParagraph(child);
      if (parsed.listInfo) {
        if (!listRun || listRun.ordered !== parsed.listInfo.ordered) {
          flushList();
          listRun = { ordered: parsed.listInfo.ordered, items: [] };
        }
        listRun.items.push(parsed.block);
      } else {
        flushList();
        blocks.push(parsed.block);
      }
      for (const extra of parsed.extraBlocks) {
        flushList();
        blocks.push(extra);
      }
    } else if (child.tag.endsWith(':tbl') || child.tag === 'tbl') {
      flushList();
      const tbl = parseTable(child);
      if (tbl) blocks.push(tbl);
    }
  }
  flushList();

  const doc = schema.nodes.doc.create(
    null,
    blocks.length ? blocks : [schema.nodes.paragraph.create()],
  );
  const treeCheck = validateDocumentTree(doc);
  if (!treeCheck.valid) {
    return { ok: false, error: treeCheck.error };
  }

  for (const w of warningSet) warnings.push(w);
  return {
    ok: true,
    doc,
    pageSettings,
    headerFooter,
    warnings,
  };
}
