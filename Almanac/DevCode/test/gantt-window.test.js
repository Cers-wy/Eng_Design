import assert from 'node:assert/strict';
import test from 'node:test';
import { ganttRowHeight, planGanttRows } from '../src/work/gantt-window.js';

test('Gantt windows reserve all rows in original grouped order', () => {
  const task = id => ({ id });
  const header = label => ({ group: true, markup: `<div>${label}</div>` });
  const plan = planGanttRows([header('A'),task('1'),task('2'),header('B'),task('3')]);
  assert.equal(ganttRowHeight, 44);
  assert.deepEqual(plan.rows.map(row=>row.id), ['1','2','3']);
  assert.deepEqual(plan.groups.map(({ first, count }) => [first,count]), [[0,2],[2,1]]);
  assert.match(plan.markup, /A<\/div><div[^>]+height:88px/);
  assert.match(plan.markup, /B<\/div><div[^>]+height:44px/);
  assert.equal(planGanttRows([task('0')]).groups[0].header, '');
});
