import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { documentImageUploads } from '../src/documents/image-uploads.js';

const id = '62a17ea8-80cf-4fd5-a21c-5600972aa721';
const name = '9df6ffcb-4aa3-42a1-9875-8ebb81874520.png';
const local = 'almanac-images-' + id + '/' + name;
const url = 'https://raw.githubusercontent.com/owner/images/main/file.png';
const draft = () => ({
  id, markdown: '![](' + local + ')',
  images: new Set([name]), uploads: new Map([[name, null]]), uploadFailures: new Set(),
});

test('starts immediately when the pasted image is persisted, and waits for cleanup before completion', async () => {
  const record = draft();
  const uploaded = Promise.withResolvers(), saved = Promise.withResolvers();
  const requests = [];
  const manager = documentImageUploads(() => record, async (current, asset, from, to) => {
    assert.equal(current, record);
    assert.deepEqual([asset, from, to], [name, local, url]);
    current.markdown = current.markdown.replace(from, to);
    await saved.promise;
    current.images.delete(asset);
  }, () => {}, (command, args) => {
    requests.push([command, args]);
    return uploaded.promise;
  });
  manager.start();
  assert.deepEqual(requests, [['upload_document_image', {id, name}]]);
  assert.equal(manager.status(record), 'uploading');
  uploaded.resolve(url);
  await setImmediate();
  assert.equal(record.markdown, '![](' + url + ')');
  assert.equal(manager.status(record), 'uploading');
  assert.ok(record.images.has(name));
  saved.resolve();
  await setImmediate();
  assert.equal(manager.status(record), 'complete');
  assert.equal(record.images.size, 0);
  manager.start();
  assert.equal(requests.length, 1);
});

test('network failure retains the original and retry publishes it', async () => {
  const record = draft();
  let attempts = 0;
  const manager = documentImageUploads(() => record, async (current, asset, from, to) => {
    current.markdown = current.markdown.replace(from, to);
    current.images.delete(asset);
  }, () => {}, async () => {
    if (++attempts === 1) throw new Error('offline');
    return url;
  });
  manager.start();
  await setImmediate();
  assert.equal(manager.status(record), 'retry');
  assert.ok(record.images.has(name));
  assert.match(record.markdown, /almanac-images-/);
  manager.start(true);
  await setImmediate();
  assert.equal(manager.status(record), 'complete');
  assert.equal(attempts, 2);
});

test('when leaving the document, finish the persisted reference and cleanup in the background', async () => {
  let active = draft();
  const uploaded = Promise.withResolvers();
  const requests = [];
  const manager = documentImageUploads(() => active, () => assert.fail('inactive draft must not be edited'), () => {},
    (command, args) => {
      requests.push([command, args]);
      return command === 'upload_document_image' ? uploaded.promise : Promise.resolve();
    });
  manager.start();
  active = undefined;
  uploaded.resolve(url);
  await setImmediate();
  assert.deepEqual(requests, [['upload_document_image', {id, name}], ['finalize_document_image', {id, name}]]);
});

function fakeClock() {
  let now = 0, next = 0;
  const timers = new Map();
  return {
    setTimeout(fn, delay) { timers.set(++next, { fn, time: now + delay }); return next; },
    clearTimeout(id) { timers.delete(id); },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.time <= target).sort((a,b) => a[1].time - b[1].time)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.time;
        timers.delete(id);
        timer.fn();
        await setImmediate();
      }
      now = target;
      await setImmediate();
    },
    get size() { return timers.size; },
  };
}
const applyImage = async (record, asset, from, to) => {
  record.markdown = record.markdown.replace(from, to);
  record.images.delete(asset);
};

test('automatically retries at five-second intervals, at most three times per failure cycle', async () => {
  const record = draft(), clock = fakeClock();
  let attempts = 0;
  const manager = documentImageUploads(() => record, applyImage, () => {}, async () => {
    attempts++;
    throw new Error('offline');
  }, clock);
  manager.start();
  await setImmediate();
  await clock.advance(4999);
  assert.equal(attempts, 1);
  await clock.advance(1);
  assert.equal(attempts, 2);
  await clock.advance(5000);
  assert.equal(attempts, 3);
  await clock.advance(5000);
  assert.equal(attempts, 4);
  await clock.advance(60000);
  assert.equal(attempts, 4);
  assert.equal(clock.size, 0);
  assert.equal(manager.status(record), 'retry');
  assert.ok(record.images.has(name));
});

test('save retries immediately and cancels the scheduled retry; concurrent recovery never duplicates an upload', async () => {
  const record = draft(), clock = fakeClock(), upload = Promise.withResolvers();
  let attempts = 0;
  const manager = documentImageUploads(() => record, applyImage, () => {}, async () => {
    if (++attempts === 1) throw new Error('offline');
    return upload.promise;
  }, clock);
  manager.start();
  await setImmediate();
  await clock.advance(1000);
  manager.start(true);
  assert.equal(attempts, 2);
  manager.retryOnline();
  manager.start(true);
  await clock.advance(10000);
  assert.equal(attempts, 2);
  upload.resolve(url);
  await setImmediate();
  assert.equal(manager.status(record), 'complete');
  assert.equal(clock.size, 0);
});

test('network recovery resumes exhausted retries even after switching documents', async () => {
  let record = draft();
  const clock = fakeClock();
  let attempts = 0;
  const calls = [];
  const manager = documentImageUploads(() => record, applyImage, () => {}, async (command, args) => {
    calls.push([command, args]);
    if (command === 'finalize_document_image') return;
    if (++attempts <= 4) throw new Error('offline');
    return url;
  }, clock);
  manager.start();
  await setImmediate();
  record = undefined;
  await clock.advance(15000);
  assert.equal(attempts, 4);
  manager.retryOnline();
  await setImmediate();
  assert.equal(attempts, 5);
  assert.deepEqual(calls.at(-1), ['finalize_document_image', { id, name }]);
  manager.retryOnline();
  await clock.advance(10000);
  assert.equal(attempts, 5);
});

test('deleting a document removes its retry timer', async () => {
  let record = draft(), attempts = 0;
  const clock = fakeClock();
  const manager = documentImageUploads(() => record, applyImage, () => {}, async () => {
    attempts++;
    throw new Error('offline');
  }, clock);
  manager.start();
  await setImmediate();
  record = undefined;
  manager.forget(id);
  await clock.advance(60000);
  manager.retryOnline();
  assert.equal(attempts, 1);
  assert.equal(clock.size, 0);
});
