import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extension, fileSuffix } from '../src/core/file-formats.js';

test('only the final extension determines file type, including literal eng prefixes', () => {
  for (const [name, suffix] of [
    ['文档.MD', 'md'], ['图像.PNG', 'png'], ['file.engine', 'engine'],
    ['file.engpdf', 'engpdf'], ['archive.tar.gz', 'gz'], ['file.engpdf.exe', 'exe'],
    ['.engpdf', ''], ['README', ''], ['C:\\folder.with.dot\\name', '']
  ]) assert.equal(extension(name), suffix);
});

test('preserve case when saving files and inserting named images', () => {
  assert.equal(fileSuffix('照片.JpEg'), 'JpEg');
  assert.equal(fileSuffix('archive.tar.GZ'), 'GZ');
  assert.equal(fileSuffix('model.ENGstep'), 'ENGstep');
  assert.equal(fileSuffix('README'), '');
});
