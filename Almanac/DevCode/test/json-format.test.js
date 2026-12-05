import test from 'node:test';
import assert from 'node:assert/strict';
import { formatJson } from '../src/work/json-format.js';

test('formatting preserves key order, duplicate keys, large numbers and string tokens', () => {
  const quoted = JSON.stringify(' a b "quoted" 中文😀 ');
  const source = '{"z":9223372036854775807,"a":' + quoted + ',"z":1e+300}';
  assert.equal(formatJson(source), '{\n  "z": 9223372036854775807,\n  "a": ' + quoted + ',\n  "z": 1e+300\n}');
});

test('formatting accepts a BOM, empty containers and root values; rejects malformed input', () => {
  assert.equal(formatJson('\uFEFF {"a":[[],{}]}'), '{\n  "a": [\n    [],\n    {}\n  ]\n}');
  assert.equal(formatJson(' \nnull\n'), 'null');
  assert.throws(() => formatJson('{"cut":}'), /JSON 格式不正确/);
  assert.throws(() => formatJson('   '), /请先输入 JSON/);
});
