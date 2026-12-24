import test from 'node:test';
import assert from 'node:assert/strict';
import { destroyIR, releaseParser, retainParser } from '../src/documents/editor-lifetime.js';

test('IR disposal clears timers, selection, history and document references', () => {
  const calls = [];
  const ir = {
    element: { replaceChildren() { calls.push('clear'); } },
    range: {}, processTimeoutId: setTimeout(assert.fail, 100),
    hlToolbarTimeoutId: setTimeout(assert.fail, 100),
  };
  const options = { value: 'draft', input() {}, upload: { handler() {} } };
  const undo = { clearStack(state) { assert.equal(state.ir, ir); calls.push('undo'); } };
  const vditor = { ir, undo, options, lute: {} };
  destroyIR({ vditor, destroy() { calls.push('destroy'); } });
  assert.deepEqual(calls, ['destroy', 'clear', 'undo']);
  assert.equal(options.value, '');
  for (const ref of [ir.range, vditor.lute, options.input, options.upload.handler]) assert.equal(ref, undefined);
});

test('parser is shared during rapid switches, released on idle and reloadable after failure', async t => {
  const frames = [];
  globalThis.window = {};
  globalThis.document = {
    body: { append(frame) { frames.push(frame); } },
    createElement(tag) {
      assert.equal(tag, 'iframe');
      const frame = {
        setAttribute() {}, remove() { this.removed = true; },
        contentWindow: { Lute: {} },
        contentDocument: { createElement: () => ({}), head: { append(script) { frame.script = script; } } },
      };
      return frame;
    },
  };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cdn = 'https://example.org/vditor';
  const first = retainParser(cdn);
  assert.equal(first, retainParser(cdn));
  assert.equal(frames[0].script.src, cdn + '/dist/js/lute/lute.min.js');
  frames[0].script.onload();
  await first;
  assert.equal(frames[0].id, 'vditorLuteScript');
  assert.equal(frames[0].script.onload, null);
  assert.equal(frames[0].script.onerror, null);
  releaseParser();
  t.mock.timers.tick(4900);
  await retainParser(cdn);
  t.mock.timers.tick(5000);
  assert.equal(window.Lute, frames[0].contentWindow.Lute);
  releaseParser();
  t.mock.timers.tick(5000);
  assert.ok(frames[0].removed);
  assert.equal(window.Lute, undefined);
  const failed = retainParser(cdn);
  frames[1].script.onerror();
  await assert.rejects(failed);
  assert.ok(frames[1].removed);
  const next = retainParser(cdn);
  frames[2].script.onload();
  await next;
  assert.equal(window.Lute, frames[2].contentWindow.Lute);
  releaseParser();
  t.mock.timers.tick(5000);

  const loading = retainParser(cdn);
  const canceled = assert.rejects(loading, /已取消加载/);
  releaseParser();
  t.mock.timers.tick(5000);
  await canceled;
  assert.ok(frames[3].removed);
  assert.equal(frames[3].script.onload, null);
  assert.equal(frames[3].script.onerror, null);
  assert.equal(window.Lute, undefined);

  const replacement = retainParser(cdn);
  frames[4].script.onload();
  await replacement;
  assert.equal(window.Lute, frames[4].contentWindow.Lute);
  releaseParser();
  t.mock.timers.tick(5000);
});

test('Vditor unbind releases the module callback in dev and production', async () => {
  const { default: config } = await import('../vite.config.js');
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const id = createRequire(import.meta.url).resolve('vditor');
  const plugin = config.plugins.find(p => p.name === 'vditor-integration');
  assert.ok(config.optimizeDeps.rolldownOptions.plugins.includes(plugin));
  const code = plugin.transform(readFileSync(id, 'utf8'), id);
  assert.match(code, /function UIUnbindListener\(\)\s*\{\s*window.removeEventListener\("resize", resizeCb\);\s*resizeCb = undefined;/);
  assert.match(code, /mermaidRender.render\(element, theme\)/);
  assert.doesNotMatch(code, /vditorMermaidScript/);
  assert.equal(plugin.transform('unchanged', '/src/index.js'), undefined);
});
