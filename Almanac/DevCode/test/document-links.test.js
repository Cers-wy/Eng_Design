import test from 'node:test';
import assert from 'node:assert/strict';
import { bindMarkdownLinks, followAnchor, markdownTarget } from '../src/documents/links.js';

test('external links keep query strings and fragments intact', () => {
  for (const url of ['https://example.org/a?b=1&c=2#d', 'http://example.org', 'mailto:test@example.org']) {
    assert.deepEqual(markdownTarget(url), { url });
  }
});

test('resolve local Markdown names and Chinese heading fragments', () => {
  assert.deepEqual(markdownTarget('../docs/历史%20PRD.md?view=1#%E6%A6%82%E8%BF%B0'), { name: '历史 PRD.md', anchor: '概述' });
  assert.deepEqual(markdownTarget('#改动概览'), { name: '', anchor: '改动概览' });
  assert.deepEqual(markdownTarget('./demo.html'), { name: 'demo.html', anchor: '' });
});

test('unsupported protocols and invalid escapes do not launch external apps', () => {
  for (const href of ['file:///tmp/a.md', 'javascript:void(0)', '//host/path', '#%EF']) {
    assert.throws(() => markdownTarget(href));
  }
});

test('short punctuation slugs find equivalent Vditor headings', t => {
  const previous = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  t.after(() => { if (previous) globalThis.CSS = previous; else delete globalThis.CSS; });
  const hits = [];
  const heading = { id: 'ir-07---数学公式_17', innerText: '07 · 数学公式', scrollIntoView: () => hits.push('heading') };
  const exact = { scrollIntoView: () => hits.push('exact') };
  const pane = { querySelector: value => value.startsWith('#exact') ? exact : null, querySelectorAll: () => [heading] };
  followAnchor(pane, '07--数学公式');
  followAnchor(pane, 'exact');
  assert.deepEqual(hits, ['heading','exact']);
});

test('modified link presses open before click, once per gesture, including macOS contextmenu', () => {
  const handlers = new Map();
  const container = { addEventListener: (type, handler) => handlers.set(type, handler) };
  const link = { closest: () => link, matches: selector => selector === 'a', getAttribute: () => 'https://example.org' };
  const opened = [];
  bindMarkdownLinks(container, href => opened.push(href), new AbortController().signal);
  function send(type, modifiers = {}) {
    handlers.get(type)({ target: link, button: 0, detail: 1, preventDefault() {}, stopPropagation() {}, ...modifiers });
  }
  send('mousedown', { metaKey: true });
  assert.equal(opened.length, 1);
  send('click', { metaKey: true });
  assert.equal(opened.length, 1);
  send('mousedown', { ctrlKey: true });
  send('contextmenu', { ctrlKey: true, button: 2 });
  assert.equal(opened.length, 2);
  send('click', { ctrlKey: true });
  assert.equal(opened.length, 2);
  send('mousedown', { button: 2 });
  send('contextmenu', { button: 2 });
  assert.equal(opened.length, 2);
  send('mousedown');
  send('click');
  assert.deepEqual(opened, Array(3).fill('https://example.org'));
});
