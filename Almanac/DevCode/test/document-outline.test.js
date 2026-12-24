import test from 'node:test';
import assert from 'node:assert/strict';
import { documentHeadings } from '../src/documents/markdown.js';
import { jumpToHeading } from '../src/documents/heading-navigation.js';

test('大纲按最近的上级标题嵌套，支持跳级、行内格式与 Setext', () => {
  const source = '# **文档** [标题](https://example.org)\n\n### 一\n###### 深层\n\n二\n---\n\n# 结尾';
  const items = documentHeadings(source);
  assert.deepEqual(items.map(item => item.title), ['文档 标题', '一', '深层', '二', '结尾']);
  assert.deepEqual(items.filter(item => item.root).map(item => item.index), [0,4]);
  assert.deepEqual(items[0].children.map(item => item.index), [1,3]);
  assert.equal(items[1].children[0], items[2]);
  assert.equal(items[3].offset, source.indexOf('二'));
});

test('空文档、代码和普通段落不产生标题', () => {
  for (const source of ['', '说明', '    # 缩进代码', '```md\n# 示例\n```', '~~~mermaid\n## 图\n~~~']) {
    assert.deepEqual(documentHeadings(source), []);
  }
});

test('同名标题按位置跳转，源码偏移包含多字节字符与换行', () => {
  const source = '# 标题\n\n💡\n\n## 同名\n\n## 同名';
  const target = documentHeadings(source)[2];
  assert.equal(target.offset, source.lastIndexOf('##'));
  const pane = { scrollTop: 10, getBoundingClientRect: () => ({top: 50}),
    querySelectorAll: () => [70,120,820].map(top => ({ closest: () => null, getBoundingClientRect: () => ({top}) })) };
  jumpToHeading(pane, target);
  assert.equal(pane.scrollTop, 756);
});

import { readFileSync } from 'node:fs';

test('侧栏顶栏只有当前模式图标，底部固定新建与导入', () => {
  const source = readFileSync(new URL('../src/documents/workspace.js', import.meta.url), 'utf8');
  const actions = source.match(/class="document-library-actions"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.equal(actions.match(/control\(/g).length, 1);
  assert.match(actions, /control\('sidebar-mode'/);
  assert.match(source, /icon\(showOutline \? 'doc-outline' : 'doc-sidebar-list'\)/);
  assert.match(source, /sidebarMode\(outlinePane.hidden\)/);
  assert.match(source, /class="document-library-footer".*control\('new'.*control\('import'/);
});

test('新建直接聚焦空白文档，左下角新建、右下角导入', () => {
  const source = readFileSync(new URL('../src/documents/workspace.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/documents/workspace.css', import.meta.url), 'utf8');
  const create = source.slice(source.indexOf('async function create()'), source.indexOf('async function importDocument()'));
  assert.doesNotMatch(create, /chooseProject|openModal/);
  assert.match(create, /fresh\('untitled.md'\)[\s\S]*autoName = true[\s\S]*selectDraft\(record\)[\s\S]*editorHost\?\.focus/);
  assert.match(css, /\.document-library-footer\s*\{[^}]*justify-content: space-between/);
});

test('文档按钮提示仅显示目标功能名称', () => {
  const source = readFileSync(new URL('../src/documents/workspace.js', import.meta.url), 'utf8');
  assert.ok(source.includes("showOutline ? '列表' : '目录'"));
  assert.ok(source.includes("useSource ? '预览' : '源码'"));
  assert.doesNotMatch(source, /切换到文档|文档归属 · /);
});
