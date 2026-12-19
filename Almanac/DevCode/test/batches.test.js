import test from 'node:test';
import assert from 'node:assert/strict';
import { readBatches } from '../src/core/batches.js';

function fixture(calls) {
  return async offset => {
    calls.push(offset);
    const records = Array.from({ length: Math.max(0, Math.min(20, 47 - offset)) }, (_, i) => offset + i);
    return { records, relatedSources: [offset], ...(offset ? {} : { total: 47 }) };
  };
}

test('first render and next page request only the requested batch', async () => {
  const calls = [];
  const load = fixture(calls);
  const first = await readBatches(load, () => true, 1);
  assert.equal(first.total, 47);
  assert.equal(first.records.length, 20);
  assert.deepEqual(calls, [0]);
  const second = await readBatches(load, () => true, 40, 20);
  assert.equal(second.records[0], 20);
  assert.equal(second.records.at(-1), 39);
  assert.deepEqual(calls, [0,20]);
});

test('cross-page reads preserve record order and related sources', async () => {
  const calls = [];
  const result = await readBatches(fixture(calls), () => true);
  assert.deepEqual(calls, [0,20,40]);
  assert.deepEqual(result.relatedSources, calls);
  assert.deepEqual(result.records, Array.from({length:47}, (_,i) => i));
});

test('stale loads discard partial data and stop fetching', async () => {
  const calls = [];
  const result = await readBatches(fixture(calls), () => calls.length < 2);
  assert.equal(result, undefined);
  assert.deepEqual(calls, [0,20]);
});

test('empty tail after deletion terminates a batch read', async () => {
  const result = await readBatches(async () => ({ records: [], total: 17 }), () => true, 41, 40);
  assert.equal(result.total, 17);
});
