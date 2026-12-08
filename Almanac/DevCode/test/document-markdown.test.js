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

test('renders CJK bold, italic, strikethrough, task lists, and horizontal rules cleanly', () => {
  const cases = [
    ['**关键词**', '<strong>关键词</strong>'],
    ['这是**关键词**测试', '这是<strong>关键词</strong>测试'],
    ['这是**“关键词”**测试', '这是<strong>“关键词”</strong>测试'],
    ['这是**（关键词）**测试', '这是<strong>（关键词）</strong>测试'],
    ['这是**关键词：**测试', '这是<strong>关键词：</strong>测试'],
    ['**关键词：**说明文字', '<strong>关键词：</strong>说明文字'],
    ['这是**100%**测试', '这是<strong>100%</strong>测试'],
    ['前缀**「重要」**后缀', '前缀<strong>「重要」</strong>后缀'],
    ['前缀**【重要】**后缀', '前缀<strong>【重要】</strong>后缀'],
    ['这是*斜体*测试', '这是<em>斜体</em>测试'],
    ['这是***粗斜体***测试', '这是<em><strong>粗斜体</strong></em>测试'],
    ['这是~~删除线~~测试', '这是<s>删除线</s>测试'],
    ['这是~~（删除线）~~测试', '这是<s>（删除线）</s>测试'],
    ['`**代码内不加粗**`', '<code>**代码内不加粗**</code>'],
    ['\\*\\*转义不加粗\\*\\*', '**转义不加粗**'],
  ];
  for (const [source, expected] of cases) {
    const [block] = markdownBlocks(source);
    assert.ok(block.html.includes(expected), `expected ${source} -> ${expected}, got ${block.html}`);
  }

  const [tasks] = markdownBlocks('- [ ] 待办一\n- [x] 已完成二');
  assert.match(tasks.html, /<ul class="task-list">/);
  assert.match(tasks.html, /class="task-list-checkbox" type="checkbox" disabled/);
  assert.match(tasks.html, /class="task-list-checkbox" type="checkbox" checked disabled/);

  for (const rule of ['---', '***', '___']) {
    assert.equal(typedBlockMarkdown(rule), rule);
    assert.match(markdownBlocks(rule)[0].html, /^<hr\s*\/?>/);
  }
});

test('parses 3.0.3 mermaid blocks, GFM alert callouts, and display math blocks', () => {
  const mermaidSrc = '```mermaid\nflowchart LR\n  A --> B\n```';
  const [mermaidBlock] = markdownBlocks(mermaidSrc);
  assert.equal(mermaidBlock.mermaid, true);
  assert.equal(mermaidBlock.editable, false);
  assert.match(mermaidBlock.html, /class="document-mermaid"/);
  assert.match(mermaidBlock.html, /class="language-mermaid"/);
  assert.equal(typedBlockMarkdown(mermaidSrc), mermaidSrc);

  const alertSrc = '> [!NOTE]\n> 重要提示';
  const [alertBlock] = markdownBlocks(alertSrc);
  assert.equal(alertBlock.editable, true);
  assert.match(alertBlock.html, /class="markdown-alert markdown-alert-note"/);

  const mathSrc = '$$\nE = mc^2\n$$';
  const [mathBlock] = markdownBlocks(mathSrc);
  assert.equal(mathBlock.editable, true);
  assert.match(mathBlock.html, /class="markdown-math"/);
  assert.match(mathBlock.html, /E = mc\^2/);
  assert.equal(typedBlockMarkdown(mathSrc), mathSrc);
});
