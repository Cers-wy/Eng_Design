import { invoiceDirection, invoiceListCompany, invoiceRecognitionStatus, ticketType } from './invoices/invoice-fields.js';
import { detailText } from './work/editor.js';
import { isDone, nameOf, priorities, stages } from './work/model.js';

export const unclassified = '未分类';

export function statusLabel(store, record) {
  const { fields } = record;
  if (record.kind === 'task') return nameOf(store, fields.status) || unclassified;
  if (record.kind === 'requirement') {
    return fields.version ? stages.find(([id]) => id === fields.status)?.[1] || unclassified : '待评估';
  }
  return invoiceRecognitionStatus(fields);
}

export function describeRecord(store, record) {
  const { fields, id, kind, source } = record;
  const title = fields.title || '未命名';
  const type = kind === 'task' ? 'task' : kind === 'invoice' ? 'invoice' : fields.version ? 'req' : 'pool';
  const status = statusLabel(store, record);
  const stageIndex = stages.findIndex(([key]) => key === fields.status);
  const project = nameOf(store, fields.project) || '—';
  const direction = kind === 'invoice' ? invoiceDirection(fields.direction) : '';
  const party = direction === '销项' ? fields.buyer : fields.seller;
  return {
    id, type, title, status, stage: status, done: isDone(record),
    owner: fields.owner || fields.participants || '—', get desc() { return detailText(fields.description); },
    priority: priorities.find(([key]) => key === fields.priority)?.[1] || '中',
    startDate: fields.start || '', endDate: fields.end || '', module: project,
    reqId: source && store.get(source) ? (store.get(source).fields.title || source) : '—',
    source: fields.origin || '未填写', submitter: fields.proposer || '—',
    release: fields.version || '—', progress: Math.max(0, Math.min(100, stageIndex * 20)),
    recognitionFailed: status === '失败',
    amount: Number.isFinite(fields.cents) ? fields.cents / 100 : null,
    direction,
    company: party || fields.seller || fields.buyer || '—',
    listCompany: kind === 'invoice' ? invoiceListCompany(fields) : '',
    invoiceNumber: fields.number || '', taxNo: (direction === '销项' ? fields.buyerTax : fields.sellerTax) || '—',
    invoiceType: fields.type || ticketType(title), taxRate: fields.rate || '—', date: fields.date || '—',
  };
}
