import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  findUndeclaredIdentifiers,
  scanDirectoryForUndeclared,
} from '../scripts/check-undeclared.mjs';

test('static analyzer detects known undeclared identifiers (blocks, dispData) and passes clean src/', async () => {
  const sampleIssues = findUndeclaredIdentifiers(
    'export function bad(x) { blocks.push(x); return dispData; }',
    'synthetic.js',
  );
  assert.deepEqual(
    sampleIssues.map((i) => i.name),
    ['blocks', 'dispData'],
  );

  const srcResult = await scanDirectoryForUndeclared(path.resolve(process.cwd(), 'src'));
  assert.ok(srcResult.fileCount >= 104);
  assert.deepEqual(srcResult.issues, []);
});
