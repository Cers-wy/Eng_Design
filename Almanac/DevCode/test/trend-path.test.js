import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trendPath } from '../src/work/trend-path.js';

test('smooth trend curve preserves all samples including a trough, a peak and flat runs', () => {
  for (const values of [[0, 10, 0], [9, 0, 7], [2, 4, 9], [9, 8, 0], [0, 0, 3], [3, 0, 0], [0, 0, 0]]) {
    const [start, ...curves] = trendPath(values, 10).split(' C');
    const y = values.map(v => 113 - v * 9.6);
    assert.equal(start, 'M0 ' + Number(y[0].toFixed(4)));
    assert.equal(curves.length, 2);
    for (const [i, curve] of curves.entries()) {
      const [cx1, cy1, cx2, cy2, x, end] = curve.split(' ').map(Number);
      assert.ok(i * 160 < cx1 && cx1 < cx2 && cx2 < x);
      assert.equal(x, (i + 1) * 160);
      assert.ok(Math.abs(end - y[i + 1]) < .001);
      const lo = Math.min(y[i], y[i + 1]) - .001;
      const hi = Math.max(y[i], y[i + 1]) + .001;
      assert.ok([cy1, cy2].every(value => lo <= value && value <= hi));
    }
  }
  assert.equal(trendPath([], 1), '');
  assert.equal(trendPath([0], 1), 'M0 113');
});
