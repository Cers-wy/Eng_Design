import test from 'node:test';
import assert from 'node:assert/strict';
import { taskBoardCache } from '../src/work/board-cache.js';

function harness(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = taskBoardCache();
  const canvas = {
    set innerHTML(count) {
      this.firstElementChild = { parentElement: this, querySelectorAll: () => ({ length: count }) };
    },
    replaceChildren(node) {
      if (this.firstElementChild) this.firstElementChild.parentElement = null;
      this.firstElementChild = node;
      if (node) node.parentElement = this;
    },
  };
  const render = (key, count = 100) => {
    cache.render(canvas, count, key);
    return canvas.firstElementChild;
  };
  const leave = () => { cache.leave(); canvas.replaceChildren(); };
  return { render, leave };
}

test('quick return cancels eviction, but unrelated renders cannot postpone expiry', t => {
  const { render, leave } = harness(t);
  const first = render('a');
  leave();
  t.mock.timers.tick(800);
  assert.equal(render('a'), first);
  t.mock.timers.tick(1500);
  assert.equal(render('a'), first);
  leave();
  t.mock.timers.tick(1000);
  leave();
  t.mock.timers.tick(200);
  assert.notEqual(render('a'), first);
});

test('changed boards replace cached nodes and large boards are never held', t => {
  const { render, leave } = harness(t);
  const a = render('a');
  leave();
  const b = render('b');
  assert.notEqual(a, b);
  t.mock.timers.tick(1500);
  assert.equal(render('b'), b);
  const large = render('large', 161);
  leave();
  assert.notEqual(render('large', 161), large);
});
