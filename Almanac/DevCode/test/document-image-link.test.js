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
