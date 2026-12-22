import { test } from 'node:test';
import assert from 'node:assert/strict';
import registry from '../src/core/file-formats.json' with { type: 'json' };
import { extension, rawExtension, compatibleExtensions, standardName } from '../src/core/file-formats.js';

test('standard and EngDesign aliases resolve to the same known format', () => {
  for (const format of registry) {
    assert.equal(extension('样例.' + format), format);
    assert.equal(extension('样例.ENG' + format.toUpperCase()), format);
    assert.equal(standardName('样例.eng' + format), '样例.' + format);
  }
});

test('decode arbitrary aliases and preserve extensionless or unrelated suffixes', () => {
  for (const file of ['file.engpdf.exe', '.engpdf', 'no-extension', 'file.PDF']) {
    assert.equal(standardName(file), file);
  }
  assert.equal(extension('C:\\folder.with.dot\\name'), '');
  assert.equal(rawExtension('file.engmd'), 'engmd');
  assert.equal(extension('file.engpdf.exe'), 'exe');
  for (const ext of ['step', 'dwg', 'psd', 'odt', 'custom42', 'parquet', '未知格式', 'eng']) {
    assert.equal(extension('file.eng' + ext), ext);
    assert.equal(standardName('file.eng' + ext), 'file.' + ext);
  }
  assert.equal(standardName('archive.tar.enggz'), 'archive.tar.gz');
  assert.equal(standardName('file.ENGCUSTOM'), 'file.custom');
});

test('open filters retain standard extensions and add aliases for every requested extension', () => {
  assert.deepEqual(compatibleExtensions(['md', 'PDF', 'md', 'custom']), ['md', 'engmd', 'pdf', 'engpdf', 'custom', 'engcustom']);
  assert.deepEqual(compatibleExtensions(['engdwg', 'dwg']), ['dwg', 'engdwg']);
});
