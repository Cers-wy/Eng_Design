import assert from 'node:assert/strict';
import test from 'node:test';
import { completeTicket, extendedTicketFields, invoiceListCompany, invoiceRecognitionStatus, invoiceStatuses, legacyPartyRepair, mergeInvoiceReads, parseInvoicePage, textByPosition } from '../src/invoices/invoice-fields.js';

const header = '电子发票（普通发票）\n发票号码：２６３１２３４５６７８９０１２３４５６７\n开票日期：2026年12月3日';
const parties = [
  '购买方信息 销售方信息',
  '名 称：示例购买公司 名 称：示例销售公司',
  '统一社会信用代码/纳税人识别号：913100000000000001 统一社会信用代码/纳税人识别号：914400000000000002',
];

test('recognizes an electronic invoice with paired party columns', () => {
  const result = extendedTicketFields([header, ...parties, '合 计 ¥100.00 ¥13.00', '价税合计（大写）壹佰壹拾叁（小写）¥113.00'].join('\n'));
  assert.deepEqual(result, {
    title: '电子发票(普通发票)', number: '26312345678901234567', date: '2026-12-03',
    buyer: '示例购买公司', seller: '示例销售公司', buyerTax: '913100000000000001',
    sellerTax: '914400000000000002', netCents: 10000, taxCents: 1300, cents: 11300,
  });
  assert.equal(completeTicket(result), true);
});

test('keeps a blank buyer tax number empty and reads exempt totals', () => {
  const result = extendedTicketFields([
    header, ...parties.slice(0, 2),
    '统一社会信用代码/纳税人识别号： 统一社会信用代码/纳税人识别号：914400000000000002',
    '¥100.00 *', '价税合计（大写）壹佰元整（小写）¥100.00',
  ].join('\n'));
  assert.equal(result.buyerTax, '');
  assert.equal(result.sellerTax, '914400000000000002');
  assert.equal(result.netCents, 10000);
  assert.equal(result.taxCents, 0);
  assert.equal(completeTicket(result), false);
});

test('uses small-print total instead of a line item and rejects inconsistent aggregates', () => {
  const result = extendedTicketFields([
    header, ...parties, '项目名称：示例产品 税额13.00', '合计¥99.00¥13.00', '价税合计(小写)¥113.00',
  ].join('\n'));
  assert.equal(result.cents, 11300);
  assert.equal(result.taxCents, null);
  assert.equal(result.netCents, null);
  assert.equal(completeTicket(result), false);
});

test('reads a Windows OCR yen misread only in amount positions', () => {
  const ocr = [header, '购买 方 名 称 : 测试 Y100.00 单 位', '销售 方 名 称 : 测试乙单位',
    '合计 Y100.00 Y1.00', '价 税 合计 〈 小 写 ) Y101.00'].join('\n');
  const result = extendedTicketFields(ocr, { ocr: true });
  assert.equal(result.buyer, '测试Y100.00单位');
  assert.deepEqual([result.netCents, result.taxCents, result.cents], [10000, 100, 10100]);
  assert.equal(extendedTicketFields(ocr).cents, null);
  assert.equal(extendedTicketFields(header + '\n项目描述 Y101.00', { ocr: true }).cents, null);
});

test('validates a garbled small-print OCR caption against the independent tax row', () => {
  const transcript = '电子 发 票 《普通 发 票 )\n发 票 号 码 : 99000000000000123456\n开票 日 期 : 2026 年 12 月 02 日\n'
    + '购买 方 名 称 : 测试 甲 单 位\n销售 方 名 称 : 测试 乙 单位\n'
    + '合计 ¥100.00 ¥1.00\n价 税 合 计 (hE) ¥101.00';
  const result = extendedTicketFields(transcript, { ocr: true });
  assert.equal(result.title, '电子发票(普通发票)');
  assert.equal(result.buyer, '测试甲单位');
  assert.deepEqual([result.netCents, result.taxCents, result.cents], [10000, 100, 10100]);
  assert.equal(extendedTicketFields(transcript.replace('¥101.00', '¥103.00'), { ocr: true }).cents, null);
  assert.equal(extendedTicketFields(transcript.replace('合计 ¥100.00 ¥1.00\n', ''), { ocr: true }).cents, null);
  assert.equal(extendedTicketFields(transcript.replace('(hE)', '(大写)'), { ocr: true }).cents, null);
  assert.equal(extendedTicketFields(transcript).cents, null);
});

test('reconstructs rows and column order from shuffled text positions', () => {
  const text = textByPosition([
    { text: '名称：销售方示例', x: 290, y: 150, height: 20 },
    { text: '开票日期：2026年12月3日', x: 10, y: 230, height: 24 },
    { text: '名称：购买方示例', x: 10, y: 151, height: 20 },
  ]);
  assert.equal(text, '开票日期：2026年12月3日\n名称：购买方示例 名称：销售方示例');
  assert.equal(extendedTicketFields(text).buyer, '购买方示例');
});
test('ignores the vertical seller heading between buyer and seller names', () => {
  const result = extendedTicketFields('购 名称：示例购销 销 名称：示例卖方\n方 方');
  assert.equal(result.buyer, '示例购销');
  assert.equal(result.seller, '示例卖方');
});

test('hides the legacy PDF heading suffix only in eligible invoice list names', () => {
  const fields = { buyer: '示例公司销', seller: '示例销售方', title: '电子发票(普通发票)',
    recognition: '已通过PDF 文字层核对主要票面字段。' };
  assert.equal(invoiceListCompany(fields), '示例公司');
  assert.equal(invoiceListCompany({ ...fields, buyerNameVerified: true }), '示例公司销');
  assert.equal(invoiceListCompany({ ...fields, recognition: '' }), '示例公司销');
  assert.equal(invoiceListCompany({ ...fields, direction: '进项' }), '示例销售方');
});

test('retains the explicitly blank buyer code when the raw stream misassigns the seller code', () => {
  const buyerCode = '913100000000000001';
  const sellerCode = '914400000000000002';
  const raw = { number: '123', buyerTax: sellerCode, sellerTax: sellerCode };
  const paired = { number: '123', buyerTax: '', sellerTax: sellerCode };
  assert.deepEqual(mergeInvoiceReads(paired, raw), paired);
  assert.equal(mergeInvoiceReads({ number: '123', sellerTax: sellerCode }, { ...raw, buyerTax: buyerCode }).buyerTax, buyerCode);
});

test('only repairs a legacy name suffix and copied tax code when the matching original proves it', () => {
  const sellerTax = '914400000000000002';
  const parsed = { number: '123', buyer: '示例购销', buyerTax: '', sellerTax };
  const legacy = { number: '123', buyer: '示例购销销', sellerTax, buyerTax: sellerTax,
    title: '电子发票(普通发票)', recognition: '已通过PDF 文字层核对主要票面字段。' };
  assert.deepEqual(legacyPartyRepair(legacy, parsed), { buyer: '示例购销', buyerTax: '' });
  assert.deepEqual(legacyPartyRepair({ ...legacy, buyer: '手动改过的购方' }, parsed), {});
  assert.deepEqual(legacyPartyRepair({ ...legacy, buyerNameVerified: true }, parsed), {});
  assert.deepEqual(legacyPartyRepair(legacy, { ...parsed, number: '999' }), {});
  assert.deepEqual(legacyPartyRepair(legacy, { ...parsed, buyerTax: undefined }), { buyer: '示例购销' });
});

test('uses positional party labels instead of mixing the vertical heading into a genuine name ending in 销', () => {
  const cells = [
    ['名称：', 50, 100], ['示例购销', 80, 100], ['名称：', 320, 100], ['示例卖方', 355, 100],
    ['购', 35, 100], ['销', 310, 100],
    ['统一社会信用代码/纳税人识别号：', 50, 75], ['统一社会信用代码/纳税人识别号：', 320, 75],
    ['914400000000000002', 500, 75], ['信', 35, 75], ['信', 310, 75],
  ];
  const result = parseInvoicePage(cells.map(([str,x,y]) => ({str,transform:[1,0,0,1,x,y],height:12})));
  assert.equal(result.buyer, '示例购销');
  assert.equal(result.seller, '示例卖方');
  assert.equal(result.buyerTax, '');
  assert.equal(result.sellerTax, '914400000000000002');
});

test('legacy pending invoices map to a recognition result without treating empty fields as extracted', () => {
  assert.deepEqual(invoiceStatuses, ['待识别', '识别中', '已识别', '失败']);
  assert.equal(invoiceRecognitionStatus({ ocr: '待核对', buyer: '示例' }), '已识别');
  assert.equal(invoiceRecognitionStatus({ ocr: '待核对', cents: 0 }), '已识别');
  assert.equal(invoiceRecognitionStatus({ ocr: '待核对', title: '仅文件名', buyerTax: '' }), '失败');
  assert.equal(invoiceRecognitionStatus({ ocr: '失败', buyer: '已有值' }), '失败');
});
