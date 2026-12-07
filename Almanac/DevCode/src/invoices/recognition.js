import { call, extension, readAttachment } from '../core/api.js';
import { problemText } from '../core/ui.js';
import { completeTicket, extendedTicketFields, hasInvoiceRead, legacyPartyRepair, mergeInvoiceReads, parseInvoicePage, textByPosition, ticketType } from './invoice-fields.js';

const hasValue = value => value != null && value !== '';
const fill = (fields, extra) => {
  if (fields.number && extra.number && fields.number !== extra.number) return fields;
  return { ...extra, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => hasValue(value))) };
};

function bestCandidate(pages, number) {
  return pages.filter(page => !number || !page.number || page.number === number)
    .reduce((best, page) => {
      const score = fields => (completeTicket(fields) ? 100 : 0) + (fields.number ? 10 : 0) +
        Object.values(fields).filter(hasValue).length;
      return score(page) > score(best) ? page : best;
    }, {});
}

async function readTextLayer(id, signal) {
  const { loadPdf } = await import('./pdf-view.js');
  const data = await readAttachment(id);
  signal.throwIfAborted();
  const pdf = await loadPdf(data);
  const stop = () => { void pdf.destroy().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  const pages = [];
  try {
    for (let i = 1; i <= Math.min(4, pdf.numPages); i++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        pages.push(parseInvoicePage(content.items));
      } finally {
        page.cleanup();
      }
      if (completeTicket(pages.at(-1))) break;
    }
    return pages;
  } finally {
    signal.removeEventListener('abort', stop);
    await pdf.destroy();
  }
}

async function recognize(record, signal) {
  const original = record.files.find(file => file.original);
  if (!original) return { ocr: '失败', recognition: '找不到发票原件。' };
  const filename = original.name.replace(/\.[^.]+$/, '');
  const existing = { ...record.fields };
  if (existing.title === filename) delete existing.title;
  let parsed = {};
  let issue;
  let source = 'PDF 文字层';
  if (extension(original.name) === 'pdf') {
    try { parsed = bestCandidate(await readTextLayer(original.id, signal), existing.number); }
    catch (error) { issue = problemText(error); }
  }
  const repair = legacyPartyRepair(existing, parsed);
  if (!completeTicket(fill(existing, parsed))) {
    signal.throwIfAborted();
    try {
      let images;
      if (__ALMANAC_LOCAL_OCR__ && /Windows/i.test(navigator.userAgent)) {
        const { recognizeLocalInvoice } = await import('./local-ocr.js');
        images = await recognizeLocalInvoice(original, signal);
      } else {
        images = await call('recognize_invoice_image', { id: original.id });
      }
      const imageFields = bestCandidate(images.map(items => extendedTicketFields(textByPosition(items), { ocr: true })), existing.number || parsed.number);
      if (Object.values(imageFields).some(hasValue)) {
        parsed = mergeInvoiceReads(parsed, imageFields);
        source = '票面文字';
        issue = undefined;
      }
    } catch (error) { issue ||= problemText(error); }
  }
  const effective = fill(existing, parsed);
  if ([effective.netCents, effective.taxCents, effective.cents].every(hasValue) &&
    effective.netCents + effective.taxCents !== effective.cents) {
    delete parsed.netCents;
    delete parsed.taxCents;
  }
  const complete = completeTicket({ ...fill(existing, parsed), ...repair });
  const recognized = complete || hasInvoiceRead(parsed);
  parsed.type = ticketType(parsed.title || existing.title);
  for (const key of Object.keys(parsed)) if (hasValue(existing[key])) delete parsed[key];
  return {
    ...parsed, ...repair,
    ...(parsed.buyer || repair.buyer ? { buyerNameVerified: true } : {}),
    ...(Object.hasOwn(repair, 'buyerTax') ? { clearBuyerTax: true } : {}),
    ocr: recognized ? '已识别' : '失败',
    recognition: recognized ? `已从${source}读取${complete ? '主要' : '部分'}票面字段。` :
      issue || '未读取到有效票面字段。',
  };
}

const batchSize = 10;

export function recognitionQueue(store, onProgress) {
  let active;
  return {
    get active() { return active; },
    cancel() { active?.controller.abort(); },
    async run(items) {
      if (!items.length) return;
      if (active) {
        if (active.controller.signal.aborted) return;
        for (const item of items) {
          if (active.known.has(item.id)) continue;
          active.pending.push(item);
          active.known.add(item.id);
        }
        active.total = active.pending.length;
        onProgress();
        return;
      }
      const controller = new AbortController();
      const { signal } = controller;
      const pending = [...items];
      active = { controller, done: 0, total: pending.length, pending, known: new Set(pending.map(item => item.id)) };
      onProgress();
      let cursor = 0;
      const failures = [];
      const processor = async limit => {
        while (!signal.aborted && cursor < limit) {
          const index = cursor++;
          const record = pending[index];
          try {
            let result;
            try { result = await recognize(record, signal); }
            catch (error) { result = { ocr: '失败', recognition: problemText(error) }; }
            if (signal.aborted) return;
            try { await call('save_recognition', { id: record.id, before: record.fields, result }); }
            catch (error) { failures.push(problemText(error)); }
          } finally {
            // The write is settled (or cancelled). Keep only progress, not the processed record.
            pending[index] = undefined;
          }
          active.done++;
          onProgress();
        }
      };
      try {
        do {
          while (!signal.aborted && cursor < pending.length) {
            const limit = Math.min(cursor + batchSize, pending.length);
            await Promise.all(Array.from({ length: 2 }, () => processor(limit)));
          }
          await store.loadIfActive('invoices');
        } while (!signal.aborted && cursor < pending.length);
        if (failures.length) throw new Error(failures.join('；'));
      } finally {
        pending.length = 0;
        active.known.clear();
        active = undefined;
        onProgress();
      }
    },
  };
}
