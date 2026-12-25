import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createIsolatedEditor } from '../src/documents/isolated-editor.js';
import { decodeImage } from '../src/documents/image-transfer.js';

function setup(t) {
  const uploads = [], messages = [], edits = [], errors = [];
  let renders = 0;
  const image = Promise.withResolvers();
  const view = new EventTarget();
  view.__TAURI_INTERNALS__ = {
    invoke(command, { message }) {
      assert.equal(command, 'editor_message');
      messages.push(JSON.parse(message));
    },
  };
  globalThis.window = view;
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { classList: { contains: () => false } },
    querySelector: () => null, querySelectorAll: () => [],
  });
  globalThis.ResizeObserver = globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  const container = {
    closest: () => null,
    getBoundingClientRect: () => ({ x: 10, y: 20, left: 10, top: 20, right: 310, bottom: 420, width: 300, height: 400 }),
  };
  const host = createIsolatedEditor(container, {
    initialValue: 'A', live: true, reading: false,
    onInput: text => edits.push(text),
    onImageData: () => image.promise,
    onUploadImage: file => { uploads.push(file); return "local"; },
    onRendered: () => { renders++; },
    onFailure: () => errors.push('failed'),
    onError: error => errors.push(error),
  });
  t.after(async () => {
    host.destroy();
    await setImmediate();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.ResizeObserver;
    delete globalThis.MutationObserver;
  });
  const receive = (...packet) => view.receiveDocumentMessage([messages[0][0], packet]);
  const sent = () => messages.filter(([, command]) => command === 'send').map(([, , packet]) => packet);
  return { host, messages, image, receive, sent, edits, errors, uploads, renders: () => renders };
}

test('waits for ready, sends the draft first and only confirms matching flush requests', async t => {
  const { host, sent, receive, edits } = setup(t);
  host.focus();
  const flush = host.flush();
  await setImmediate();
  assert.deepEqual(sent(), []);
  receive('ready');
  await setImmediate();
  assert.deepEqual(sent(), [['load', 1, 'A', true, false, false], ['focus', 1], ['flush', 1, 1]]);
  window.receiveDocumentMessage(['old', ['input', 1, 'wrong session']]);
  receive('input', 1, 'last edit');
  receive('flushed', 1, 1, 8);
  assert.equal(await flush, true);
  assert.deepEqual(edits, ['last edit']);
  assert.equal(host.getCursor(), 8);
});

test('switching files ignores stale text and late image replies, closing cancels pending saves', async t => {
  const { host, messages, image, receive, sent, edits } = setup(t);
  await setImmediate();
  receive('ready');
  receive('image', 1, 10, 'a.png');
  host.setValue('B', true, false);
  receive('input', 1, 'stale');
  receive('input', 2, 'current');
  image.resolve('old image data');
  const result = host.flush();
  host.destroy();
  host.destroy();
  assert.equal(await result, false);
  await setImmediate();
  assert.deepEqual(edits, ['current']);
  assert.equal(sent().some(packet => packet[0] === 'reply'), false);
  assert.equal(messages.filter(([, command]) => command === 'close').length, 1);
  assert.equal(window.receiveDocumentMessage, undefined);
});

test('a missing acknowledgement blocks navigation, and a terminated view requests recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, receive, errors } = setup(t);
  await setImmediate();
  receive('ready');
  const flush = host.flush();
  t.mock.timers.tick(12000);
  assert.equal(await flush, false);
  assert.match(errors[0], /未响应/);
  receive('failed');
  assert.equal(errors[1], 'failed');
  assert.equal(await host.flush(), false);
});

test('image transfer preserves MIME type and binary bytes', async () => {
  const blob = decodeImage('data:image/png;base64,iVBORw==');
  assert.equal(blob.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [137, 80, 78, 71]);
});

test('macOS editor retains named image suffixes and accepts unnamed clipboard data', async t => {
  const { receive, uploads, errors } = setup(t);
  await setImmediate();
  receive('ready');
  const url = 'data:image/jpeg;base64,/9j/';
  for (const name of ['原图.JpEg', '图片.JPG', '']) receive('upload', 1, 12, { url, name });
  await setImmediate();
  assert.deepEqual(uploads.map(file => file.name), ['原图.JpEg', '图片.JPG', undefined]);
  for (const file of uploads) {
    assert.equal(file.type, 'image/jpeg');
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [255, 216, 255]);
  }
  assert.deepEqual(errors, []);
  receive('upload', 1, 13, { url: 'data:text/plain;base64,QQ==', name: 'fake.jpg' });
  assert.deepEqual(errors, ['无效的图片']);
});

test('modal and overflowing picker have disjoint native cutouts that clear on close', async t => {
  const { host, messages } = setup(t);
  const layer = (left, top, width, height) => ({
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
  });
  const dialog = layer(40, 80, 200, 160);
  const picker = layer(60, 180, 200, 180);
  document.querySelector = selector => selector === 'dialog[open]' ? dialog : picker;
  document.querySelectorAll = () => [picker];
  host.requestMeasure();
  await setImmediate();
  assert.deepEqual(messages.at(-1)[2], [10, 20, 300, 400, true, true,
    30, 60, 200, 160, 50, 220, 200, 120, 230, 160, 20, 60]);
  document.querySelector = () => null;
  document.querySelectorAll = () => [];
  host.requestMeasure();
  await setImmediate();
  assert.deepEqual(messages.at(-1)[2], [10, 20, 300, 400, false, false]);
});

test('reveals native view once on first matching render and ignores stale rendered packets', async t => {
  const { host, messages, receive, renders } = setup(t);
  await setImmediate();
  receive('ready');
  assert.equal(messages.some(([, command]) => command === 'reveal'), false);
  receive('rendered', 2);
  assert.equal(messages.some(([, command]) => command === 'reveal'), false);
  assert.equal(renders(), 0);
  receive('rendered', 1);
  await setImmediate();
  assert.deepEqual(messages.filter(([, command]) => command === 'reveal').map(([, , payload]) => payload), [true]);
  assert.equal(renders(), 1);
  host.setValue('B', true, false);
  receive('rendered', 1);
  assert.equal(renders(), 1);
  receive('rendered', 2);
  await setImmediate();
  assert.equal(messages.filter(([, command]) => command === 'reveal').length, 1);
  assert.equal(renders(), 2);
});
