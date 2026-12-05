import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extendedTicketFields, textByPosition } from '../src/invoices/invoice-fields.js';
import { localOcrPositions } from '../src/invoices/ocr-positions.js';

const line = (y0, ...words) => ({ words: words.map(([x0, text]) => ({
  text, bbox: { x0, x1: x0 + text.length * 20, y0, y1: y0 + 18 },
})) });

test('OCR maps top-left words into invoice rows without changing long numbers', () => {
  const fields = extendedTicketFields(textByPosition(localOcrPositions([{ paragraphs: [{ lines: [
    line(160, [500, '125.60'], [50, '价税合计:'], [480, '¥']),
    line(20, [200, '12345678901234567890'], [5, '发票号码:']),
    line(85, [100, '2026年12月4日'], [5, '开票日期:']),
  ] }] }], 400)));
  assert.equal(fields.number, '12345678901234567890');
  assert.equal(fields.date, '2026-12-04');
  assert.equal(fields.cents, 12560);
  assert.deepEqual(localOcrPositions(undefined, 200), []);
});
