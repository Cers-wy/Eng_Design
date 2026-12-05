import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, defaultLayout } from '../src/invoices/layout.js';

const mm = value => value * 72 / 25.4;
const receipt = { width: 500, height: 180 };
const tall = { width: 490, height: 800 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≈ ${expected}`);

test('Space defaults use margin, top alignment, automatic gap and stable scale across sheets', () => {
  const [full, last] = arrange([receipt, receipt, receipt], [], defaultLayout());
  close(full.width, mm(210));
  close(full.placements[0].x, mm(10));
  close(full.placements[0].y + full.placements[0].height, mm(297 - 10));
  close(full.placements[1].y, mm(10));
  assert.equal(full.lines.length, 1);
  assert.equal(full.placements[0].scale, last.placements[0].scale);
  assert.deepEqual(last.lines, []);
});

test('four-up landscape places a two-by-two grid and attachments on their own sheet', () => {
  const [four, attachment] = arrange(Array(4).fill(receipt), [tall], {
    ...defaultLayout(), direction: 'landscape', perPage: 4, autoGap: false, top: 7, bottom: 12, left: 15, right: 9, gap: 8,
  });
  close(four.width, mm(297));
  close(four.height, mm(210));
  assert.equal(four.placements.length, 4);
  assert.equal(four.lines.length, 2);
  assert.ok(four.placements[0].x < four.placements[1].x);
  assert.ok(four.placements[0].y > four.placements[2].y);
  assert.equal(attachment.placements[0].source, tall);
  assert.ok(attachment.placements[0].scale > four.placements[0].scale / 2);
  assert.deepEqual(attachment.lines, []);
});

test('two copies of each source stay together and an invalid layout rejects cleanly', () => {
  const result = arrange([receipt, tall], [], { ...defaultLayout(), copies: true, cut: false, perPage: 4 });
  assert.deepEqual(result.map(page => page.placements.map(slot => slot.source)), [[receipt, receipt], [tall, tall]]);
  assert.ok(result.every(page => page.lines.length === 1));
  assert.throws(() => arrange([receipt], [], { ...defaultLayout(), top: 295 }), /边距/);
  assert.throws(() => arrange([receipt], [], { ...defaultLayout(), autoGap: false, gap: '' }), /间距/);
});
