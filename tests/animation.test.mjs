import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { frameAt, CYCLE, DOCUMENTS } from '../src/animation.js';

test('four pages advance in order and loop', () => {
  for (let index = 0; index <= 8; index++) {
    assert.equal(frameAt(index * CYCLE).index, index % 4);
  }
});

test('page is stationary while laser is active', () => {
  for (let time = 1320; time < 4500; time += 20) {
    const frame = frameAt(time);
    assert.equal(frame.offset, 0);
    assert.equal(frame.beam, true);
    assert.equal(frame.rail, frame.scan * 232);
  }
});

test('transformation completes before exit', () => {
  const frame = frameAt(4800);
  assert.equal(frame.scan, 1);
  assert.equal(frame.beam, false);
  assert.equal(frame.offset, 0);
});

test('page is offstage at cycle boundaries', () => {
  assert.equal(frameAt(0).offset, -560);
  assert.equal(frameAt(5999).offset, 560);
});

test('all document assets exist', async () => {
  for (const item of DOCUMENTS) {
    for (const state of ['before', 'after']) {
      const url = new URL(
        `../assets/documents/${item.file}-${state}.svg`,
        import.meta.url,
      );
      assert.match(await readFile(url, 'utf8'), /<svg/);
    }
  }
});
