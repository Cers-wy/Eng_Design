import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { decorateBareLinks } from '../src/documents/bare-links.js';
import { bindMarkdownLinks } from '../src/documents/links.js';
import { installIRCompatibility, refreshAllFolds, refreshChangedFolds, toggleFold } from '../src/documents/ir-compatibility.js';

// Exercise the same bundled Lute parser used by the Vditor IR and reading views.
// This runs without a browser, network access or a business database.
const require = createRequire(import.meta.url);
require('vditor/dist/js/lute/lute.min.js');
const sample = readFileSync(new URL('../../Markdown全元素编辑测试.md', import.meta.url), 'utf8');
const lute = globalThis.Lute.New();
lute.SetSanitize(true);
lute.SetFootnotes(true);
lute.SetToC(true);
const doc = require('@mixmark-io/domino').createDocument();
const root = doc.createElement('div');
root.innerHTML = lute.Md2VditorIRDOM(sample);
installIRCompatibility(lute, root, sample);
refreshAllFolds(root);
const ir = root.innerHTML;
const roundTrip = lute.VditorIRDOM2Md(ir);
const reading = lute.Md2HTML(sample);
const reopened = lute.Md2HTML(roundTrip);

test('all-element fixture retains headings, math, footnotes, folds and image references after IR serialization', () => {
  for (const html of [reading, reopened]) {
    for (let n = 1; n <= 6; n++) assert.match(html, new RegExp(`<h${n}[^>]*>[^<]*级标题甲</h${n}>`));
    assert.match(html, /<mark>标记甲<\/mark>.*<sub>2<\/sub>.*<sup>2<\/sup>/);
    assert.match(html, /<span class="language-math">x_1 \+ y_1 = z_1<\/span>/);
    assert.match(html, /<div class="language-math">\\Gamma\(2\)/);
    assert.match(html, /class="footnotes-defs-ol"[\s\S]*脚注正文甲/);
    assert.match(html, /<details>[\s\S]*<summary>折叠标题甲<\/summary>[\s\S]*折叠正文甲[\s\S]*<\/details>/);
    assert.match(html, /硬换行上甲<br\s*\/?>\s*硬换行下甲/);
    for (const alt of ['内嵌图片甲', '引用式图片甲', '可点击图片甲']) assert.ok(html.includes(`alt="${alt}"`));
  }
});

test('IR provides the formula source and preview nodes, including display math', () => {
  assert.match(ir, /data-type="math-inline">x_1 \+ y_1 = z_1<\/code>/);
  assert.match(ir, /class="vditor-ir__preview"[^>]*><span class="language-math">x_1/);
  assert.match(ir, /class="vditor-ir__preview"[^>]*><div data-type="math-block" class="language-math">\\Gamma\(2\)/);
});

test('reference link title survives IR serialization', () => {
  assert.ok(reopened.includes('title="引用式链接标题">引用式链接甲'), 'reference link title is missing after round trip');
});

test('reference image title survives IR serialization without appearing in the document body', () => {
  assert.ok(reopened.includes('alt="引用式图片甲" title="同一张图的引用写法"'), 'reference image title is missing after round trip');
  assert.ok(!reopened.includes('&quot;同一张图的引用写法&quot;'), 'reference image title leaked into visible text');
});


test('rendered inline HTML remains editable and serializes with original tag pairs', () => {
  const element = doc.createElement('div');
  element.innerHTML = lute.Md2VditorIRDOM('H<sub>2</sub>O <mark>**重点**<sup>3</sup></mark>');
  assert.equal(element.querySelector('[data-md-inline-style="sub"]').textContent, '2');
  assert.equal(element.querySelector('[data-md-inline-style="mark"] strong').textContent, '重点');
  assert.equal(element.querySelector('[data-md-inline-style="sup"]').textContent, '3');
  element.querySelector('[data-md-inline-style="sub"]').textContent = '4';
  element.querySelector('[data-md-inline-style="mark"] strong').textContent = '修改';
  const serialized = lute.VditorIRDOM2Md(lute.SpinVditorIRDOM(element.innerHTML));
  assert.ok(serialized.includes('H<sub>4</sub>O <mark>**修改**<sup>3</sup></mark>'));
  assert.ok(!serialized.includes('data-md-inline-style'));
  const raw = lute.Md2VditorIRDOM('`<mark>代码</mark>`\n\n<sub>未闭合');
  assert.ok(!raw.includes('data-md-inline-style'));
});

test('reference definitions retain edited titles through repeated block spins, including inline image titles', () => {
  const element = doc.createElement('div');
  element.innerHTML = lute.Md2VditorIRDOM('普通段落甲 · [引用式链接甲][reference-link] · ![引用式图片甲][fixture-image] · ![内嵌图片甲](https://example.org/direct.png "自带的三色 PNG")\n\n[reference-link]: https://example.org/ "引用式链接标题"\n[fixture-image]: https://example.org/image.png "同一张图的引用写法"');
  const refs = Array.from(element.querySelectorAll('[data-type="link-ref-defs-block"]'));
  const ref = refs.find(node => node.textContent.includes('[reference-link]:'));
  ref.textContent = ref.textContent.replace('引用式链接标题', '更新标题');
  const paragraph = Array.from(element.querySelectorAll('p')).find(node => node.textContent.includes('普通段落甲'));
  paragraph.textContent = paragraph.textContent.replace('普通段落甲', '普通段落乙');
  for (let i = 0; i < 3; i++) element.innerHTML = lute.SpinVditorIRDOM(element.innerHTML);
  const result = lute.Md2HTML(lute.VditorIRDOM2Md(element.innerHTML));
  assert.ok(result.includes('title="更新标题">引用式链接甲'));
  assert.ok(result.includes('普通段落乙'));
  assert.ok(result.includes('alt="内嵌图片甲" title="自带的三色 PNG"'));
  assert.ok(result.includes('alt="引用式图片甲" title="同一张图的引用写法"'));
  assert.ok(!result.includes('&quot;同一张图的引用写法&quot;'));
});

test('fold toggle hides and restores the complete editable sibling range without changing Markdown', () => {
  const element = doc.createElement('div');
  const input = '<details>\n<summary>折叠标题</summary>\n\n正文甲\n\n- 子项\n\n</details>\n\n折叠之后';
  element.innerHTML = lute.Md2VditorIRDOM(input);
  refreshAllFolds(element);
  const hidden = () => Array.from(element.querySelectorAll('[data-md-fold-hidden]'));
  assert.equal(hidden().length, 2);
  assert.ok(hidden()[0].textContent.includes('正文甲'));
  assert.ok(hidden()[1].textContent.includes('子项'));
  const summary = element.querySelector('[data-md-fold-start] summary');
  const before = lute.VditorIRDOM2Md(element.innerHTML);
  const event = { target: summary, preventDefault() {}, stopPropagation() {} };
  toggleFold(event, element);
  assert.equal(hidden().length, 0);
  assert.equal(lute.VditorIRDOM2Md(element.innerHTML), before);
  const body = Array.from(element.children).find(node => node.textContent === '正文甲');
  body.textContent = '正文乙';
  toggleFold(event, element);
  assert.equal(hidden().length, 2);
  assert.ok(lute.VditorIRDOM2Md(element.innerHTML).includes('正文乙'));
  const extra = doc.createElement('p');
  extra.textContent = '新增段落';
  element.insertBefore(extra, element.querySelector('[data-md-fold-end]'));
  refreshChangedFolds([{ type: 'childList', target: element, addedNodes: [extra], removedNodes: [] }], element);
  assert.equal(hidden().length, 3);
  const closing = element.querySelector('[data-md-fold-end]');
  closing.remove();
  refreshChangedFolds([{ type: 'childList', target: element, addedNodes: [], removedNodes: [closing] }], element);
  assert.equal(hidden().length, 0, 'unfinished folds must not hide arbitrary content');
});

test('shortcut and collapsed image references preserve definition titles, not body text', () => {
  const input = '![图][] ![图] [链接][] [链接]\n\n[图]: https://example.org/a.png "图标题"\n[链接]: https://example.org "链标题"';
  const element = doc.createElement('div');
  element.innerHTML = lute.Md2VditorIRDOM(input);
  const md = lute.VditorIRDOM2Md(lute.SpinVditorIRDOM(element.innerHTML));
  const html = lute.Md2HTML(md);
  assert.equal((html.match(/alt="图" title="图标题"/g) || []).length, 2);
  assert.equal((html.match(/title="链标题">链接/g) || []).length, 2);
  assert.ok(!html.includes('&quot;图标题&quot;'));
});

test('nested folds retain independent visibility and respect explicitly open markup', () => {
  const element = doc.createElement('div');
  element.innerHTML = lute.Md2VditorIRDOM('<details open>\n<summary>外层</summary>\n\n外层正文\n\n<details>\n<summary>内层</summary>\n\n内层正文\n\n</details>\n\n外层结尾\n\n</details>\n\n外部正文');
  refreshAllFolds(element);
  const starts = Array.from(element.querySelectorAll('[data-md-fold-start]'));
  assert.equal(starts.length, 2);
  const hidden = () => Array.from(element.querySelectorAll('[data-md-fold-hidden]'));
  assert.equal(hidden().length, 1);
  assert.equal(hidden()[0].textContent, '内层正文');
  const click = node => toggleFold({ target: node.querySelector('summary'), preventDefault() {}, stopPropagation() {} }, element);
  click(starts[0]);
  assert.ok(hidden().length > 1);
  assert.ok(!hidden().some(node => node.textContent === '外部正文'));
  click(starts[0]);
  assert.equal(hidden().length, 1);
  click(starts[1]);
  assert.equal(hidden().length, 0);
});

test('bare URLs after Chinese punctuation stay clickable without rewriting Markdown', () => {
  const parser = globalThis.Lute.New();
  parser.SetGFMAutoLink(false);
  const line = '- 裸链接自动识别：https://tauri.app/';
  const source = line + '\n- 另见：https://example.org/a?b=1&c=2#d，后文';
  const element = doc.createElement('div');
  element.innerHTML = parser.Md2VditorIRDOM(source);
  installIRCompatibility(parser, element, source);
  for (const html of [element.innerHTML, parser.Md2VditorIRDOM(source), parser.SpinVditorIRDOM(element.innerHTML)]) {
    element.innerHTML = html;
    const links = [...element.querySelectorAll('[data-md-url]')];
    assert.deepEqual(links.map(link => link.getAttribute('data-md-url')), ['https://tauri.app/', 'https://example.org/a?b=1&c=2#d']);
    assert.equal(links[0].textContent, 'https://tauri.app/');
    assert.equal(parser.VditorIRDOM2Md(html).trim(), source);
  }
});

test('reading and editable bare links use the same destination and skip existing links and code', () => {
  const parser = globalThis.Lute.New();
  parser.SetGFMAutoLink(false);
  const source = '裸链接自动识别：https://tauri.app/。 [https://label.org](https://dest.org) `https://code.org`\n\n```\nhttps://block.org\n```';
  for (const reading of [true, false]) {
    const element = doc.createElement('div');
    element.innerHTML = reading ? parser.Md2HTML(source) : parser.Md2VditorIRDOM(source);
    decorateBareLinks(element, reading);
    decorateBareLinks(element, reading);
    assert.equal(element.querySelectorAll('a,[data-md-url],[data-type="a"]').length, 2);
    const target = element.querySelector('a,[data-md-url]');
    const handlers = {}, opened = [];
    bindMarkdownLinks({ addEventListener(type, fn) { handlers[type] = fn; } }, url => opened.push(url));
    for (const key of ['metaKey', 'ctrlKey']) {
      const event = { target, [key]: true, button: 0, detail: 1, preventDefault() {}, stopPropagation() {} };
      handlers.mousedown(event);
      handlers.click(event);
    }
    assert.deepEqual(opened, ['https://tauri.app/', 'https://tauri.app/']);
  }
});

test('Lute pairs Chinese punctuation across the whole syntax fixture in reading, IR and repeated edits', async () => {
  const { strongBoundaries } = await import('../src/documents/cjk-strong.js');
  const text = readFileSync(new URL('../../Markdown语法测试.md', import.meta.url), 'utf8')
    .split(/\r?\n/).find(line => line.startsWith('- 普通加粗'));
  const expected = ['核心关键词','“重点内容”','（括号加粗）','关键词：','100%'];
  const parser = globalThis.Lute.New();
  const element = doc.createElement('div');
  const check = html => {
    element.innerHTML = html;
    assert.deepEqual(Array.from(element.querySelectorAll('strong')).map(el => el.textContent), expected);
    assert.ok(!html.includes('※⁂※'));
  };
  const prepared = strongBoundaries(text);
  check(prepared.restore(parser.Md2HTML(prepared.text)));
  assert.ok(!element.textContent.includes('**'));
  installIRCompatibility(parser, element, text);
  let ir = parser.Md2VditorIRDOM(text);
  for (let i = 0; i < 3; i++) {
    check(ir);
    assert.equal(parser.VditorIRDOM2Md(ir).trim(), text);
    ir = parser.SpinVditorIRDOM(ir);
  }
});

test('temporary CJK boundaries preserve code, literal marks, escaped stars and links', async () => {
  const { strongBoundaries } = await import('../src/documents/cjk-strong.js');
  const text = '※⁂※ 这是**“内容”**示例 `这是**“内容”**示例` \\*\\*原样\\*\\* [链接](https://example.com/这是**“内容”**示例)\n\n```txt\n这是**“内容”**示例\n```';
  const prepared = strongBoundaries(text);
  const parser = globalThis.Lute.New();
  const element = doc.createElement('div');
  element.innerHTML = prepared.restore(parser.Md2HTML(prepared.text));
  assert.equal(element.querySelectorAll('strong').length, 1);
  assert.ok(element.textContent.includes('※⁂※'));
  assert.ok(element.textContent.includes('**原样**'));
  assert.equal(decodeURIComponent(element.querySelector('a').getAttribute('href')), 'https://example.com/这是**“内容”**示例');
  for (const code of Array.from(element.querySelectorAll('code'))) assert.equal(code.textContent.trim(), '这是**“内容”**示例');
});

test('reading.css keeps collapsed inline IR markers inline and strokes dark Mermaid transitions without filling them', () => {
  const css = readFileSync(new URL('../src/documents/reading.css', import.meta.url), 'utf8');
  assert.match(css, /\.vditor-ir__node:not\(\.vditor-ir__node--expand\)\s*>\s*span\.vditor-ir__marker\s*\{[^}]*display:\s*inline;[^}]*font-size:\s*0;/);
  const fillRule = css.match(/& :is\([^)]+\)\s*\{\s*fill:\s*var\(--diagram-text\)\s*!important;\s*\}/);
  const strokeRule = css.match(/& :is\([^)]+\)\s*\{\s*stroke:\s*var\(--diagram-line\)\s*!important;\s*\}/);
  assert.ok(fillRule && !fillRule[0].includes('.transition'));
  assert.ok(strokeRule && strokeRule[0].includes('.transition,'));
});
