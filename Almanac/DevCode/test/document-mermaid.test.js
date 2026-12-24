import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { hasLeadingChart, chartObserver, hydrateMermaid, bindEditorCharts, renderEditorCharts } from '../src/documents/mermaid-render.js';

const pane = { getBoundingClientRect: () => ({ top: 0, bottom: 600 }) };
const offscreen = { getBoundingClientRect: () => ({ top: 2000, bottom: 2200, width: 500 }) };

function observerFixture(t) {
  const targets = new Set();
  let callback;
  class Observer {
    constructor(handle) { callback = handle; }
    observe(target) { targets.add(target); }
    unobserve(target) { targets.delete(target); }
    disconnect() { targets.clear(); }
  }
  const controller = new AbortController();
  globalThis.IntersectionObserver = Observer;
  t.after(() => {
    controller.abort();
    delete globalThis.IntersectionObserver;
  });
  return {
    controller, targets,
    change: (target, isIntersecting) => callback([{ target, isIntersecting }]),
  };
}

test('plain reading creates no observer and needs no Mermaid runtime', () => {
  const root = { querySelectorAll: () => [] };
  hydrateMermaid(root, () => true, new AbortController().signal);
});

test('only the latest chart request renders once on intersection', t => {
  const { controller, targets, change } = observerFixture(t);
  const charts = chartObserver(pane, controller.signal);
  const target = { ...offscreen, isConnected: true };
  const calls = [];
  charts.observe(target, () => calls.push('old'));
  charts.observe(target, () => calls.push('new'));
  change(target, false);
  assert.deepEqual(calls, []);
  assert.equal(targets.size, 1);
  change(target, true);
  change(target, true);
  assert.deepEqual(calls, ['new']);
  assert.equal(targets.size, 0);
});

test('removed chart previews and closed documents ignore queued callbacks', t => {
  const { controller, targets, change } = observerFixture(t);
  const charts = chartObserver(pane, controller.signal);
  const first = { ...offscreen, isConnected: false }, second = { isConnected: true };
  charts.observe(first, assert.fail);
  charts.observe(second, assert.fail);
  charts.prune();
  assert.deepEqual([...targets], [second]);
  change(first, true);
  controller.abort();
  change(second, true);
  charts.observe(second, assert.fail);
  assert.equal(targets.size, 0);
});

test('IR adapter ignores stale source text and clears offscreen previews on close', async t => {
  const { controller, targets, change } = observerFixture(t);
  const container = pane;
  bindEditorCharts(container, controller.signal);
  const target = { ...offscreen, isConnected: true, textContent: 'flowchart LR\nA-->B', closest: () => container };
  const panel = { querySelectorAll: () => [target] };
  renderEditorCharts(panel, 'dark');
  await setImmediate();
  assert.equal(targets.size, 1);
  target.textContent = 'sequenceDiagram';
  change(target, true);
  await setImmediate();
  assert.equal(target.innerHTML, undefined);
  renderEditorCharts(panel, 'classic');
  controller.abort();
  await setImmediate();
  assert.equal(targets.size, 0);
});

test('without IntersectionObserver the fallback still requests rendering', () => {
  const charts = chartObserver(pane, new AbortController().signal);
  let renders = 0;
  charts.observe({}, () => renders++);
  assert.equal(renders, 1);
});


test('preload only the first leading Mermaid fence and skip examples inside code', () => {
  assert.ok(hasLeadingChart('# 标题\n\n```mermaid\nflowchart LR'));
  assert.ok(hasLeadingChart('  ~~~mermaid\r\nsequenceDiagram'));
  for (const plain of ['Mermaid', '    ```mermaid', '````markdown\n```mermaid', '```mermaid-example',
    '\n'.repeat(12) + '```mermaid', '正文'.repeat(300) + '\n```mermaid']) {
    assert.equal(hasLeadingChart(plain), false);
  }
});

test('a visible first chart is scheduled without waiting for a WebKit intersection callback', t => {
  const { controller, targets } = observerFixture(t);
  const charts = chartObserver(pane, controller.signal);
  let renders = 0;
  charts.observe({ getBoundingClientRect: () => ({ top: 120, bottom: 280, width: 500 }) }, () => renders++);
  charts.observe(offscreen, assert.fail);
  assert.equal(renders, 1);
  assert.deepEqual([...targets], [offscreen]);
});

test('opening or switching documents starts the first two charts before scrolling and defers distant charts', t => {
  const {controller, targets, change} = observerFixture(t);
  const charts = chartObserver(pane, controller.signal);
  const calls = [];
  for (const file of ['first','second']) {
    charts.startDocument();
    assert.equal(targets.size, 0);
    for (let i = 0; i < 3; i++) charts.observe({ ...offscreen }, () => calls.push(file + i));
    assert.deepEqual(calls.slice(-2), [file+'0', file+'1']);
    assert.equal(targets.size, 1);
  }
  change([...targets][0], true);
  assert.deepEqual(calls, ['first0','first1','second0','second1','second2']);
});
