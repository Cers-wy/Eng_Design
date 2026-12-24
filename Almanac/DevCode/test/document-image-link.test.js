import test from 'node:test';
import assert from 'node:assert/strict';
import { imageDestination, rewriteImageLinks } from '../src/documents/image-reference.js';

const local = 'almanac-images-62a17ea8-80cf-4fd5-a21c-5600972aa721/9df6ffcb-4aa3-42a1-9875-8ebb81874520.png';
const remote = 'https://raw.githubusercontent.com/owner/images/main/file.png';

test('publishing keeps alt text, titles and neighboring content intact', () => {
  const source = `改动\n!\[表\\]格\](<${local}> "标题")\n[普通链接](${local})`;
  const published = rewriteImageLinks(source, new Map([[local, remote]]));
  assert.equal(published, `改动\n!\[表\\]格\](<${remote}> "标题")\n[普通链接](${local})`);
  assert.equal([...source.matchAll(imageDestination(local))].length, 1);
});

import { externalImagePath, stageReferencedImages } from '../src/documents/image-reference.js';
import { readFileSync } from 'node:fs';

test('document toolbar has no save action and keyboard save still retries uploads', () => {
  const workspace = readFileSync(new URL('../src/documents/workspace.js', import.meta.url), 'utf8');
  assert.doesNotMatch(workspace, /control\(['"]save|doc-ant-save|保存文档/);
  assert.match(workspace, /event\.metaKey \|\| event\.ctrlKey/);
  assert.match(workspace, /event\.key\.toLowerCase\(\) === 's'[\s\S]*?manualSave\(\)/);
  assert.match(workspace, /await allowChange\(true\)/);
});

test('local path review excludes remote, network and traversal references', () => {
  assert.equal(externalImagePath('/Users/a/.gemini/a%20b.png'), '/Users/a/.gemini/a b.png');
  assert.equal(externalImagePath('C:/test.png'), 'C:/test.png');
  for (const value of [remote, '//server/a.png', '/tmp/%2e%2e/a.png', 'a.png', 'data:image/png;base64,aaa']) {
    assert.equal(externalImagePath(value), null);
  }
});

test('approved references share one upload, preserve missing images and skip ordinary links', async () => {
  const path = '/Users/a/.gemini/images/04_vehicle_transfer_modal.png';
  const src = 'almanac-images-ab/ab.png';
  const record = { id: 'ab', markdown: `![车辆部门转移弹窗](${path}) ![重复](${path}) [链接](${path}) ![旧图](${src}) ![缺失](/missing.png)` };
  const result = await stageReferencedImages(record, [{ src: path, path }, { src, asset: 'ab.png' }, {src:'/missing.png',path:'/missing.png'}], async path => {
    if (path === '/missing.png') throw Error();
    return new Uint8Array([1]);
  });
  assert.equal(result.pending.size, 2);
  assert.equal(result.missing, 1);
  const ref = 'almanac-images-ab/' + [...result.pending.keys()][0];
  assert.equal(result.markdown, `![车辆部门转移弹窗](${ref}) ![重复](${ref}) [链接](${path}) ![旧图](${src}) ![缺失](/missing.png)`);
});
