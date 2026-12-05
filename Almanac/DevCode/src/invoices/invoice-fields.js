export const invoiceDirections = ['销项', '进项'];
export const invoiceDirection = value => invoiceDirections.includes(value) ? value : invoiceDirections[0];
export const invoiceStatuses = ['待识别', '识别中', '已识别', '失败'];
const resultFields = ['number', 'date', 'buyer', 'seller', 'buyerTax', 'sellerTax', 'cents', 'netCents', 'taxCents'];
export const hasInvoiceRead = fields => resultFields.some(key => fields[key] != null && fields[key] !== '');
export function invoiceRecognitionStatus(fields) {
  if (fields.ocr === '待核对') return hasInvoiceRead(fields) ? '已识别' : '失败';
  return invoiceStatuses.includes(fields.ocr) ? fields.ocr : '待识别';
}

export function invoiceListCompany(fields) {
  const isBuyer = invoiceDirection(fields.direction) === '销项' && Boolean(fields.buyer);
  const company = (isBuyer ? fields.buyer : fields.seller) || fields.buyer;
  // Older text-layer reads could append the first glyph of the vertical seller label.
  const legacyBuyer = isBuyer && legacyInvoiceParty(fields);
  return (legacyBuyer ? company.replace(/\s*销\s*$/, '') : company) || '—';
}
export const legacyInvoiceParty = fields => !fields.buyerNameVerified &&
  fields.recognition === '已通过PDF 文字层核对主要票面字段。' &&
  /^电子发票[（(]/.test(fields.title || '');

export function legacyPartyRepair(fields, parsed) {
  if (!legacyInvoiceParty(fields) || !fields.number || parsed.number !== fields.number || !parsed.buyer) return {};
  const buyer = fields.buyer === parsed.buyer + '销' ? parsed.buyer : undefined;
  if (!buyer && fields.buyer !== parsed.buyer) return {};
  const clearBuyerTax = parsed.buyerTax === '' && Boolean(parsed.sellerTax) &&
    fields.buyerTax === parsed.sellerTax && fields.sellerTax === parsed.sellerTax;
  return { ...(buyer ? { buyer } : {}), ...(clearBuyerTax ? { buyerTax: '' } : {}) };
}

export const expenseMonth = date => /^\d{4,}-\d{2}-\d{2}$/.test(date || '') ? date.slice(0, date.lastIndexOf('-')) : '';

export function parseCents(text) {
  if (text == null || String(text).trim() === '') return null;
  const result = /^(-?)(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  if (!result) throw new Error('请输入有效金额，最多两位小数');
  const [, sign, units, fraction] = result;
  return (sign ? -1 : 1) * (Number(units) * 100 + Number((fraction || '').padEnd(2, '0')));
}

export const editableAmount = cents => cents == null ? '' : (cents / 100).toFixed(2);

const codeLabel = '(?:统一社会信用代码(?:/纳税人识别号)?|纳税人识别号|纳税人税号|社会信用代码)';
const sideLabel = '(?:购买方|购方|销售方|销方)';
const amountValue = '-?\\d[\\d,]{0,11}\\.\\d{2}(?![\\d.])';
const money = value => {
  const compact = value.replaceAll(',', '');
  return /^-?\d{1,10}\./.test(compact) ? parseCents(compact) : null;
};
const present = value => value != null && value !== '';

export function textByPosition(items) {
  const lines = [];
  for (const item of items.filter(item => item.text.trim()).sort((a, b) => b.y - a.y)) {
    const last = lines.at(-1);
    if (last && last.y - item.y <= Math.min(last.height, item.height) * .5) last.items.push(item);
    else lines.push({ y: item.y, height: item.height, items: [item] });
  }
  return lines.map(line => line.items.sort((a, b) => a.x - b.x).map(item => item.text).join(' ')).join('\n');
}

function parties(text) {
  const result = {};
  const headers = [...text.matchAll(new RegExp(`(${sideLabel})(?=信息|[:：]|名称|${codeLabel})`, 'g'))];
  const side = label => label.startsWith('购') ? 'buyer' : 'seller';
  const order = [...new Set(headers.map(header => side(header[1])))];
  const read = (label, value, suffix, flags = 'g', separator = '[:：]?') => {
    const matches = [...text.matchAll(new RegExp(`(?:(${sideLabel})(?:信息)?[:：]?)?${label}${separator}(?:[^\\S\\n]*(${value}))?`, flags))];
    const pair = order.length === 2 ? order : ['buyer', 'seller'];
    for (const [index, match] of matches.entries()) {
      const preceding = headers.findLast(header => header.index < match.index);
      const key = match[1] ? side(match[1]) :
        matches.length === 2 ? pair[index] : preceding && side(preceding[1]);
      if (!key) continue;
      if (match[2]) result[key + suffix] ||= suffix ? match[2].toUpperCase() : match[2];
      else if (suffix === 'Tax' && matches.length === 2 && !Object.hasOwn(result, key + suffix)) {
        // A blank side in a paired row is evidence, not an invitation to take the other side's code.
        result[key + suffix] = '';
      }
    }
  };
  const stop = `(?:${codeLabel}|${sideLabel}(?:信息|[:：]|名称)|名称[:：]|地址[、,]?(?:电话)?[:：]|开户行|项目名称|货物或应税|规格型号|发票号码|开票日期|备注)`;
  read('(?<!项目|商品|货物)名称', `(?!(?:${stop}|[:：]))[^\\n:¥]{2,80}?(?=${stop}|[:：¥\\n]|$)`, '', 'g', '[:：]');
  read(codeLabel, '[0-9A-Z]{15,20}(?![0-9A-Z])', 'Tax', 'gi');
  return result;
}

function amounts(text, ocr) {
  // The Windows OCR model can read the yen glyph as Y. Accept it only in
  // amount syntax, never by rewriting company names, tax IDs or raw PDF text.
  const currency = ocr ? '(?:¥|[Yy](?=-?\\d))' : '¥';
  const totalLabels = ['小写', '价税合计', '票价'];
  const valueAfter = label => text.match(new RegExp(`(?:${label})[()〈〉：:\\s]*${currency}?\\s*(${amountValue})`))?.[1];
  let total = totalLabels.map(valueAfter).find(present);
  let net = valueAfter('未税金额|不含税金额|金额合计');
  let tax = valueAfter('税额合计|合计税额');
  const rows = [...text.matchAll(new RegExp(`(?:(?<!价税|金额|税额)合计(?!税额|金额)[：:\\s]*${currency}?|(?:^|\\n)${currency})\\s*(${amountValue})[ \\t]*${currency}?\\s*(${amountValue})`, 'g'))];
  if (rows.length === 1) {
    net ||= rows[0][1];
    tax ||= rows[0][2];
  }
  // OCR sometimes garbles the caption inside parentheses, e.g. (小写) as (hE).
  // A visibly labelled total with a garbled caption is only safe to recover
  // when the separate net and tax amounts independently add up to it.
  if (ocr && !total && net && tax) {
    const alternate = text.match(new RegExp(
      `(?:^|\\n)价税合计[(〈《](?!大写)[^()〈〉《》\\n]{1,6}[)〉》][:：]*${currency}\\s*(${amountValue})[ \t]*(?=\\n|$)`,
    ))?.[1];
    const values = [net, tax, alternate].map(value => value ? money(value) : null);
    if (values.every(present) && values[0] + values[1] === values[2]) total = alternate;
  }
  // Exempt VAT invoices print stars in the tax column of the totals row.
  if (total && !net && !tax) {
    const exempt = text.match(new RegExp(`(?:^|\\n)(?:合计)?¥(${amountValue})(?:¥?\\*+|免税|不征税)\\s*(?:价税)?合计(?:[（(]?大写[）)])`));
    if (exempt && money(total) !== null && money(exempt[1]) === money(total)) {
      net = exempt[1];
      tax = '0.00';
    }
  }
  const result = { cents: total ? money(total) : null, netCents: net ? money(net) : null, taxCents: tax ? money(tax) : null };
  // Verify aggregate amounts before accepting them as invoice totals.
  if (Object.values(result).every(present) && result.netCents + result.taxCents !== result.cents) {
    result.netCents = null;
    result.taxCents = null;
  }
  return result;
}

export function extendedTicketFields(text, { ocr = false } = {}) {
  const normalized = text.normalize('NFKC');
  // The two vertical headings are separate glyphs before the two labels on the same row.
  const compact = normalized.replace(/(^[^\S\n]*(?:购[^\S\n]*)?名称:[^\n]*?)[^\S\n]+销[^\S\n]*名称:/gm, '$1 名称:')
    .replace(/[^\S\n]+|[\u200B-\u200D\uFEFF]/g, '').replace(/[−﹣]/g, '-').replace(/￥/g, '¥');
  const number = compact.match(/(?:发票号码|电子客票号码|电子客票号)[:：]?\s*(\d{20}|\d{13}|\d{8})(?!\d)/)?.[1] || '';
  const date = compact.match(/(?:开票日期|填开日期|填开时间)[:：]?\s*(\d{4})(?:年|[./-])(\d{1,2})(?:月|[./-])(\d{1,2})/);
  let issued = '';
  if (date) {
    const [, year, month, day] = date;
    const value = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
    const parsed = new Date(value + 'T00:00:00Z');
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)) issued = value;
  }
  const titleText = ocr ? compact.replace(/电子发票[《〈](?=(?:增值税)?(?:普通|专用)发票)/g, '电子发票(') : compact;
  const title = titleText.match(/电子发票\((?:增值税)?(?:专用|普通)发票\)|电子发票\((?:铁路电子客票|航空运输电子客票行程单)\)|增值税(?:电子)?(?:专用|普通)发票|铁路电子客票|航空运输电子客票行程单/)?.[0] || '';
  return { title, number, date: issued, ...parties(compact), ...amounts(compact, ocr) };
}

export function mergeInvoiceReads(primary, fallback) {
  if (primary.number && fallback.number && primary.number !== fallback.number) return primary;
  return { ...fallback, ...Object.fromEntries(Object.entries(primary).filter(([key, value]) =>
    present(value) || ((key === 'buyerTax' || key === 'sellerTax') && value === ''))) };
}

export function parseInvoicePage(items) {
  const textItems = items.filter(item => item.str?.trim());
  const positioned = textByPosition(textItems.map(item => ({
    text: item.str, x: item.transform[4], y: item.transform[5], height: Math.abs(item.height),
  })));
  const raw = textItems.map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('');
  return mergeInvoiceReads(extendedTicketFields(positioned), extendedTicketFields(raw));
}

export function ticketType(title) {
  return /专用发票/.test(title) ? '专票' : /普通发票/.test(title) ? '普票' :
    /铁路电子客票/.test(title) ? '铁路客票' : /航空运输电子客票/.test(title) ? '航空行程单' : '';
}

export function completeTicket(fields) {
  if (!fields.number || !fields.date || !present(fields.cents)) return false;
  if (/客票/.test(fields.title)) return true;
  return ['buyer', 'seller', 'buyerTax', 'sellerTax', 'netCents', 'taxCents'].every(key => present(fields[key])) &&
    fields.netCents + fields.taxCents === fields.cents;
}
