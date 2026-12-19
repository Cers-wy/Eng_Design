import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createIsolatedEditor } from '../src/documents/isolated-editor.js';
import { decodeImage } from '../src/documents/image-transfer.js';

function setup(t) {
  const messages = [], edits = [], errors = [];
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
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 300, height: 400 }),
  };
  const host = createIsolatedEditor(container, {
    initialValue: 'A', live: true, reading: false,
    onInput: text => edits.push(text),
    onImageData: () => image.promise,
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
  return { host, messages, image, receive, sent, edits, errors };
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
