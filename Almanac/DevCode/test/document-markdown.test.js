import assert from 'node:assert/strict';
import test from 'node:test';
import { clipboardMarkdown, markdownBlocks, recoverPastedMarkdown, typedBlockMarkdown } from '../src/documents/markdown.js';

test('detects pasted Markdown and renders smart-dash table delimiters', () => {
  const source = '# 评审稿\r\n\r\n| 字段 | 内容 |\r\n| :—— | :－－－ |\r\n| **负责人** | 一行<br>二行 |';
  const pasted = clipboardMarkdown(source);
  assert.equal(pasted.blocks, true);
  assert.match(pasted.text, /\| :--- \| :--- \|/);
  const [heading, table] = markdownBlocks(pasted.text);
  assert.match(heading.html, /<h1>评审稿<\/h1>/);
  assert.match(table.html, /<strong>负责人<\/strong>/);
  assert.match(table.html, /一行<br>二行/);
  assert.equal(clipboardMarkdown('仍是一行纯文字。'), undefined);
});

test('recognizes completed typed Markdown blocks and leaves unfinished delimiters editable', () => {
  for (const [text, tag] of [
    ['## 标题', 'h2'], ['- 条目', 'ul'], ['> 引用', 'blockquote'],
    ['| 主题 | 状态 |\n| --- | --- |', 'table'],
    ['```js\nconst n = 1;\n```', 'pre'],
  ]) {
    assert.equal(typedBlockMarkdown(text), text);
    assert.ok(markdownBlocks(text)[0].html.startsWith('<' + tag));
  }
  for (const unfinished of ['## ', '\\# 普通文字', '```js\nconst n = 1;', '| 主题 | 状态 |\n| --- | ---']) {
    assert.equal(typedBlockMarkdown(unfinished), null);
  }
});

test('recovers the previous pasted-document format without changing intentional escapes', () => {
  const previous = '\\# 评审稿\n\n| 字段 | 内容 |\n\n| :--- | :—— |\n\n| \\*\\*负责人\\*\\* | 一行<br>二行 |';
  const recovered = recoverPastedMarkdown(previous);
  assert.equal(recovered, '# 评审稿\n\n| 字段 | 内容 |\n| :--- | :--- |\n| **负责人** | 一行<br>二行 |');
  assert.equal(recoverPastedMarkdown('\\# 按字面显示标题\n\n只说明如何转义。'), undefined);
});
