import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import {
  cellMarkdownToEditableText,
  collectMathBlocks,
  createBlockWidgetsField,
  escapeTableCell,
  parseGfmTable,
  serializeGfmTable,
} from '../src/documents/cm-live-markdown.js';

test('parses and round-trips GFM tables with alignments, <br> multiline cells, escaped pipes, and rich inline syntax', () => {
  const raw = [
    '| 字段 | 内容 | 状态 |',
    '| :--- | :---: | ---: |',
    '| 负责人 | 吴炎 | 正常 |',
    '| 多行内容 | 第一行<br>第二行 | 待验收 |',
    '| 转义管道 | a \\| b | **加粗** 与 [链接](https://codemirror.net/) |',
  ].join('\n');

  const model = parseGfmTable(raw);
  assert.ok(model);
  assert.deepEqual(model.headers, ['字段', '内容', '状态']);
  assert.deepEqual(model.alignments, ['left', 'center', 'right']);
  assert.equal(model.rows.length, 3);
  assert.equal(model.rows[1][1], '第一行<br>第二行');
  assert.equal(cellMarkdownToEditableText(model.rows[1][1]), '第一行\n第二行');
  assert.equal(model.rows[2][1], 'a | b');

  const serialized = serializeGfmTable(model);
  const reparsed = parseGfmTable(serialized);
  assert.deepEqual(reparsed, model);
});

test('supports table row/column additions, deletions, and multiline cell escaping', () => {
  const model = parseGfmTable('| 列 1 | 列 2 |\n| --- | --- |\n| A | B |');
  assert.ok(model);

  // Add column
  model.headers.splice(1, 0, '新列');
  model.alignments.splice(1, 0, 'none');
  for (const row of model.rows) row.splice(1, 0, '');

  // Add row with multiline + pipe input
  model.rows.push(['行1\n行2', 'x | y', 'C']);

  const md = serializeGfmTable(model);
  assert.match(md, /\| 列 1 \| 新列 \| 列 2 \|/);
  assert.match(md, /\| 行1<br>行2 \| x \\\| y \| C \|/);

  // Remove row and column
  model.rows.splice(0, 1);
  model.headers.splice(1, 1);
  model.alignments.splice(1, 1);
  for (const row of model.rows) row.splice(1, 1);

  const afterRemove = parseGfmTable(serializeGfmTable(model));
  assert.deepEqual(afterRemove.headers, ['列 1', '列 2']);
  assert.equal(afterRemove.rows.length, 1);
  assert.equal(escapeTableCell('第一行\n第二行\n'), '第一行<br>第二行');
});

test('collects multiline and single-line display math blocks cleanly', () => {
  const state = EditorState.create({
    doc: [
      '# 公式测试',
      '',
      '$$',
      'E = mc^2, \\quad \\sum_{i=1}^{n} i = \\frac{n(n + 1)}{2}',
      '$$',
      '',
      '单行公式：',
      '$$a^2 + b^2 = c^2$$',
      '',
      '未闭合：',
      '$$',
      'x + y',
    ].join('\n'),
  });

  const blocks = collectMathBlocks(state.doc);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0].formula, /\\frac\{n\(n \+ 1\)\}\{2\}/);
  assert.equal(blocks[1].formula, 'a^2 + b^2 = c^2');
});

test('parses full Markdown语法测试.md document into complete CM6 Lezer syntax tree', () => {
  const samplePath = new URL('../../Markdown语法测试.md', import.meta.url);
  const content = readFileSync(samplePath, 'utf8');
  const state = EditorState.create({
    doc: content,
    extensions: [markdown({ base: markdownLanguage })],
  });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  assert.ok(tree, 'expected complete Lezer syntax tree');

  const counts = new Map();
  let mermaidCount = 0;
  tree.iterate({
    enter(node) {
      counts.set(node.name, (counts.get(node.name) || 0) + 1);
      if (node.name === 'FencedCode') {
        const firstLine = state.doc.lineAt(node.from).text.trim();
        if (/^`{3,}\s*mermaid\b/i.test(firstLine)) mermaidCount++;
      }
    },
  });

  assert.ok((counts.get('ATXHeading1') || 0) >= 1, 'should parse H1');
  assert.ok((counts.get('ATXHeading2') || 0) >= 8, 'should parse H2 sections');
  assert.ok((counts.get('Table') || 0) >= 2, 'should parse GFM tables');
  assert.ok((counts.get('TaskMarker') || 0) >= 6, 'should parse GFM task checkboxes');
  assert.ok((counts.get('Blockquote') || 0) >= 6, 'should parse blockquotes and GFM alerts');
  assert.ok((counts.get('FencedCode') || 0) >= 7, 'should parse fenced code blocks');
  assert.equal(mermaidCount, 2, 'should detect both Mermaid diagram blocks');
  assert.ok((counts.get('Link') || 0) >= 4, 'should parse markdown links');
  assert.ok((counts.get('URL') || 0) >= 1, 'should parse bare URLs');
  assert.ok((counts.get('HorizontalRule') || 0) >= 3, 'should parse horizontal rules');
  assert.equal(collectMathBlocks(state.doc).length, 1, 'should collect display math block');
});

test('createBlockWidgetsField immediately builds Table and Mermaid block decorations on initial state', () => {
  const samplePath = new URL('../../Markdown语法测试.md', import.meta.url);
  const content = readFileSync(samplePath, 'utf8');
  const blockField = createBlockWidgetsField();
  const state = EditorState.create({
    doc: content,
    extensions: [markdown({ base: markdownLanguage }), blockField],
  });
  const { decorations } = state.field(blockField);
  const widgetNames = [];
  decorations.between(0, state.doc.length, (_from, _to, value) => {
    const name = value.spec?.widget?.constructor?.name;
    if (name) widgetNames.push(name);
  });
  assert.equal(widgetNames.filter(n => n === 'TableWidget').length, 2, 'should create 2 TableWidget decorations');
  assert.equal(widgetNames.filter(n => n === 'MermaidWidget').length, 2, 'should create 2 MermaidWidget decorations');
  assert.equal(widgetNames.filter(n => n === 'MathBlockWidget').length, 1, 'should create 1 MathBlockWidget decoration');
});
