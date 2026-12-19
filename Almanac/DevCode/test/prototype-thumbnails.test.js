import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { coverEdge, thumbnailQueue } from '../src/prototype-thumbnails.js';

function harness(t) {
  const frames = new Map();
  let next = 0;
  const reads = [];
  const revoked = [];
  globalThis.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  t.mock.method(URL, 'createObjectURL', () => 'blob:' + next);
  const queue = thumbnailQueue(id => {
    const read = Promise.withResolvers();
    reads.push({ id, ...read });
    return read.promise;
  });
  function tick() {
    const batch = [...frames.values()];
    frames.clear();
    batch.forEach(fn => fn());
  }
  function add(id) {
    const decoding = Promise.withResolvers();
    const image = {
      hidden: true,
      decode: () => decoding.promise,
      removeAttribute(name) { delete this[name]; },
    };
    const card = { item: { id }, image, decoding };
    queue.visibility(card, true);
    return card;
  }
  return { queue, add, tick, reads, revoked, frames };
}

test('starts one thumbnail per frame and holds both slots through decode', async t => {
  const { add, tick, reads, queue } = harness(t);
  const a = add('a');
  queue.visibility(a, true);
  const b = add('b');
  add('c');
  tick();
  assert.equal(reads.length, 1);
  tick();
  for (const read of reads) read.resolve(new ArrayBuffer(1));
  await setImmediate();
  tick();
  assert.deepEqual(reads.map(r => r.id), ['a','b']);
  assert.ok(a.image.src && b.image.src);
  assert.ok(a.image.hidden);
  b.decoding.resolve();
  await setImmediate();
  assert.equal(b.image.hidden, false);
  tick();
  assert.equal(reads[2].id, 'c');
});

test('drops offscreen work and cancels the final frame on unmount', t => {
  const { add, queue, tick, reads, frames } = harness(t);
  const card = add('a');
  queue.visibility(card, false);
  assert.equal(frames.size, 0);
  queue.visibility(card, true);
  queue.discard(card);
  queue.visibility(card, true);
  tick();
  assert.equal(reads.length, 0);
});

test('a remount with the same id ignores late reads and revokes a decoding URL once', async t => {
  const { add, queue, tick, reads, revoked } = harness(t);
  const a = add('a');
  const b = add('b');
  tick();
  tick();
  reads[1].resolve([1]);
  await setImmediate();
  const url = b.image.src;
  queue.discard(a);
  queue.discard(b);
  const replacement = add('a');
  tick();
  assert.equal(reads.length, 2);
  reads[0].resolve([2]);
  b.decoding.reject(new Error('removed'));
  await setImmediate();
  assert.equal(a.image.src, undefined);
  assert.equal(b.image.src, undefined);
  assert.deepEqual(revoked, [url]);
  tick();
  reads[2].resolve([3]);
  await setImmediate();
  replacement.decoding.resolve();
  await setImmediate();
  assert.equal(replacement.image.hidden, false);
  queue.discard(replacement);
  assert.equal(revoked.length, 2);
});

test('read and decode failures free slots and preserve placeholders', async t => {
  const { add, tick, reads, revoked } = harness(t);
  const a = add('a');
  const b = add('b');
  add('c');
  tick();
  tick();
  reads[0].reject(new Error('missing'));
  reads[1].resolve([1]);
  await setImmediate();
  b.decoding.reject(new Error('corrupt'));
  await setImmediate();
  assert.equal(revoked.length, 1);
  assert.ok(a.image.hidden && b.image.hidden);
  tick();
  assert.equal(reads[2].id, 'c');
});

test('discard disconnects both pending reads and decodes from their old cards', async t => {
  const { add, queue, tick, reads, revoked } = harness(t);
  const reading = add('reading');
  const decoding = add('decoding');
  tick();
  tick();
  reads[1].resolve(new Uint8Array([1, 2]));
  await setImmediate();
  const requests = [reading.request, decoding.request];
  const url = decoding.image.src;
  assert.ok(url);
  queue.discard(reading);
  queue.discard(decoding);
  for (const request of requests) assert.equal(request.card, undefined);
  reads[0].resolve([3]);
  decoding.decoding.resolve();
  await setImmediate();
  assert.equal(reading.image.src, undefined);
  assert.equal(decoding.image.hidden, true);
  assert.deepEqual(revoked, [url]);
});

test('card resolution follows physical width and defaults to full quality without a layout', () => {
  assert.equal(coverEdge(258, 1), 320);
  assert.equal(coverEdge(320, 1), 320);
  assert.equal(coverEdge(320.1, 1), 480);
  assert.equal(coverEdge(258, 2), 480);
  assert.equal(coverEdge(0, 1), 480);
});
