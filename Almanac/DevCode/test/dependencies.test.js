import test from 'node:test';
import assert from 'node:assert/strict';
import {dependencyProblem} from '../src/work/dependencies.js';

const records = ['a','b','c'].map((id,i) => ({id, fields: { dependencies: i ? ['abc'[i-1]] : [] }}));
test('前后置联动校验覆盖跨记录环、自身、无效记录和正常顺序', () => {
  assert.equal(dependencyProblem(records, 'new', ['c'], ['a'])[0], 'successors');
  assert.equal(dependencyProblem(records, 'new', ['a'], ['a'])[0], 'successors');
  assert.equal(dependencyProblem(records, 'new', ['new'], [])[0], 'dependencies');
  assert.equal(dependencyProblem(records, 'new', ['removed'], [])[0], 'dependencies');
  assert.equal(dependencyProblem(records, 'new', ['a'], ['c']), undefined);
});
