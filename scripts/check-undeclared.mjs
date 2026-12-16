import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { parseAst } = require('rolldown/parseAst');

const KNOWN_GLOBALS = new Set([
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'screen',
  'self',
  'globalThis',
  'console',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'Promise',
  'Array',
  'Object',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'BigInt',
  'Math',
  'Date',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Uint8Array',
  'Uint16Array',
  'Uint32Array',
  'Int8Array',
  'Int16Array',
  'Int32Array',
  'Float32Array',
  'Float64Array',
  'Uint8ClampedArray',
  'ArrayBuffer',
  'DataView',
  'Blob',
  'File',
  'FileReader',
  'URL',
  'URLSearchParams',
  'Response',
  'Request',
  'Headers',
  'fetch',
  'AbortController',
  'AbortSignal',
  'TextEncoder',
  'TextDecoder',
  'CompressionStream',
  'DecompressionStream',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'MessageChannel',
  'BroadcastChannel',
  'Worker',
  'caches',
  'indexedDB',
  'crypto',
  'performance',
  'queueMicrotask',
  'structuredClone',
  'atob',
  'btoa',
  'isNaN',
  'isFinite',
  'parseInt',
  'parseFloat',
  'encodeURIComponent',
  'decodeURIComponent',
  'encodeURI',
  'decodeURI',
  'JSON',
  'Reflect',
  'Proxy',
  'Intl',
  'WebAssembly',
  'Image',
  'ImageData',
  'createImageBitmap',
  'Path2D',
  'OffscreenCanvas',
  'HTMLElement',
  'HTMLCanvasElement',
  'SVGElement',
  'Element',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'DragEvent',
  'MutationObserver',
  'ResizeObserver',
  'IntersectionObserver',
  'DOMParser',
  'XMLSerializer',
  'Node',
  'NodeFilter',
  'Range',
  'Selection',
  'getComputedStyle',
  'matchMedia',
  'alert',
  'confirm',
  'prompt',
  'localStorage',
  'sessionStorage',
  'clients',
  'skipWaiting',
  'undefined',
  'NaN',
  'Infinity',
  'arguments',
  'eval',
  'process',
  'Buffer',
  '__REVIX_OFFLINE_MANIFEST__',
  'importScripts',
]);

function collectPatternBindings(pat, scope) {
  if (!pat) return;
  if (pat.type === 'Identifier') scope.add(pat.name);
  else if (pat.type === 'ObjectPattern') {
    for (const p of pat.properties || []) {
      if (p.type === 'Property') collectPatternBindings(p.value, scope);
      else if (p.type === 'RestElement') collectPatternBindings(p.argument, scope);
    }
  } else if (pat.type === 'ArrayPattern') {
    for (const el of pat.elements || []) collectPatternBindings(el, scope);
  } else if (pat.type === 'AssignmentPattern') {
    collectPatternBindings(pat.left, scope);
  } else if (pat.type === 'RestElement') {
    collectPatternBindings(pat.argument, scope);
  }
}

function hoistVarAndFunc(node, scope) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((n) => hoistVarAndFunc(n, scope));
    return;
  }
  if (node.type === 'FunctionDeclaration' && node.id) scope.add(node.id.name);
  if (node.type === 'ClassDeclaration' && node.id) scope.add(node.id.name);
  if (node.type === 'VariableDeclaration') {
    for (const d of node.declarations || []) collectPatternBindings(d.id, scope);
  }
  if (node.type === 'ImportDeclaration') {
    for (const s of node.specifiers || []) if (s.local) scope.add(s.local.name);
  }
  if (
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionDeclaration'
  ) {
    return;
  }
  for (const k of Object.keys(node)) {
    if (k === 'parent' || k === 'span') continue;
    hoistVarAndFunc(node[k], scope);
  }
}

export function findUndeclaredIdentifiers(code, fileLabel = '<source>') {
  const program = parseAst(code);
  const rootScope = new Set(KNOWN_GLOBALS);
  hoistVarAndFunc(program, rootScope);
  const issues = [];

  function visit(node, scopes) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, scopes));
      return;
    }

    let nextScopes = scopes;
    if (
      node.type === 'BlockStatement' ||
      node.type === 'ForStatement' ||
      node.type === 'ForOfStatement' ||
      node.type === 'ForInStatement'
    ) {
      const s = new Set();
      hoistVarAndFunc(node, s);
      if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
        collectPatternBindings(node.left, s);
      }
      nextScopes = [...scopes, s];
    } else if (node.type === 'CatchClause') {
      const s = new Set();
      if (node.param) collectPatternBindings(node.param, s);
      nextScopes = [...scopes, s];
    } else if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      const s = new Set();
      if (node.id) s.add(node.id.name);
      for (const p of node.params || []) collectPatternBindings(p, s);
      hoistVarAndFunc(node.body, s);
      nextScopes = [...scopes, s];
    }

    const checkRef = (expr) => {
      if (!expr || expr.type !== 'Identifier') return;
      if (!nextScopes.some((s) => s.has(expr.name))) {
        issues.push({ file: fileLabel, name: expr.name, start: expr.start });
      }
    };

    if (node.type === 'MemberExpression') {
      visit(node.object, nextScopes);
      if (node.object?.type === 'Identifier') checkRef(node.object);
      if (node.computed) {
        visit(node.property, nextScopes);
        if (node.property?.type === 'Identifier') checkRef(node.property);
      }
      return;
    }
    if (node.type === 'Property') {
      if (node.computed) {
        visit(node.key, nextScopes);
        if (node.key?.type === 'Identifier') checkRef(node.key);
      }
      if (node.shorthand && node.value?.type === 'Identifier') checkRef(node.value);
      else visit(node.value, nextScopes);
      if (!node.shorthand && node.value?.type === 'Identifier') checkRef(node.value);
      return;
    }
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      visit(node.callee, nextScopes);
      if (node.callee?.type === 'Identifier') checkRef(node.callee);
      for (const a of node.arguments || []) {
        visit(a, nextScopes);
        if (a?.type === 'Identifier') checkRef(a);
      }
      return;
    }
    if (
      node.type === 'BinaryExpression' ||
      node.type === 'LogicalExpression' ||
      node.type === 'AssignmentExpression'
    ) {
      if (node.type !== 'AssignmentExpression') {
        visit(node.left, nextScopes);
        if (node.left?.type === 'Identifier') checkRef(node.left);
      } else if (node.left?.type === 'Identifier') {
        checkRef(node.left);
      } else {
        visit(node.left, nextScopes);
      }
      visit(node.right, nextScopes);
      if (node.right?.type === 'Identifier') checkRef(node.right);
      return;
    }
    if (node.type === 'UnaryExpression' && node.operator !== 'typeof') {
      visit(node.argument, nextScopes);
      if (node.argument?.type === 'Identifier') checkRef(node.argument);
      return;
    }
    if (node.type === 'ReturnStatement' && node.argument?.type === 'Identifier') {
      checkRef(node.argument);
    }
    if (node.type === 'ArrayExpression') {
      for (const el of node.elements || []) {
        if (el?.type === 'Identifier') checkRef(el);
        else visit(el, nextScopes);
      }
      return;
    }
    if (node.type === 'TemplateLiteral') {
      for (const ex of node.expressions || []) {
        if (ex?.type === 'Identifier') checkRef(ex);
        else visit(ex, nextScopes);
      }
      return;
    }

    for (const k of Object.keys(node)) {
      if (k === 'parent' || k === 'span') continue;
      visit(node[k], nextScopes);
    }
  }

  visit(program, [rootScope]);
  return issues;
}

async function walkJs(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkJs(full)));
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

export async function scanDirectoryForUndeclared(srcDir) {
  const files = await walkJs(srcDir);
  const issues = [];
  for (const file of files) {
    const code = await fs.readFile(file, 'utf8');
    issues.push(...findUndeclaredIdentifiers(code, path.relative(process.cwd(), file)));
  }
  return { fileCount: files.length, issues };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srcDir = path.resolve(process.cwd(), 'src');
  const result = await scanDirectoryForUndeclared(srcDir);
  console.log(
    JSON.stringify({
      fileCount: result.fileCount,
      issueCount: result.issues.length,
      issues: result.issues,
    }),
  );
  if (result.issues.length > 0) process.exit(1);
}
