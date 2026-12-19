import test from 'node:test';
import assert from 'node:assert/strict';
import DOMPurify from 'dompurify';
import { detailText } from '../src/work/details.js';

test('literal task summaries and truncated paragraphs need no DOM', () => {
  assert.equal(detailText(null), '');
  assert.equal(detailText('  a  > b '), 'a > b');
  assert.equal(detailText('<p>一段\n文字</p>'), '一段 文字');
  assert.equal(detailText('<p>未结束的段落'), '未结束的段落');
});

test('formatted and encoded summaries use the sanitized tree', t => {
  const inputs = [];
  DOMPurify.sanitize = (html, options) => {
    assert.equal(options.RETURN_DOM, true);
    inputs.push(html);
    return { textContent: ' 安全  文本 ' };
  };
  t.after(() => { delete DOMPurify.sanitize; });
  const samples = ['<p>1 &amp; 2</p>', '<p><b>text</b></p>', '<script>unsafe</script>', '<p><img src=x'];
  for (const sample of samples) assert.equal(detailText(sample), '安全 文本');
  assert.deepEqual(inputs, samples);
});
