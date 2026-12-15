import { button, today, toDate } from '../core/ui.js';

export const priorities = [['high', '高'], ['medium', '中'], ['low', '低']];
export const stages = [['plan', '策划'], ['review', '评审'], ['develop', '开发'], ['test', '测试'], ['release', '上线'], ['done', '完成'], ['closed', '关闭']];
export const stageFor = (kind, value, date, fields) => kind === 'requirement' && value !== fields.status ?
  { ...fields, status: value, stageDates: { ...fields.stageDates, [value]: date } } : { ...fields, status: value };

export const isDone = record => ['done', 'closed'].includes(record.fields.status);
export const isLate = record => Boolean(record.fields.end && record.fields.end < today() && !isDone(record));
export const scheduleStartTime = record => record.kind === 'requirement' ? record.fields.startTime || '' : '';
export const deleteWorkButton = record => button('work-delete:' + record.id,
  record.kind === 'task' ? '删除任务' : '删除需求', 'trash', { plain: true, danger: true });
export const activeStatuses = store => store.all('status').filter(record => record.fields.enabled !== false);
export const nameOf = (store, id) => store.get(id)?.fields.title || '';
// Keep historical values in the form submission, but omit them from the picker.
export const referenceChoices = (store, kind, current) => store.all(kind)
  .filter(item => item.fields.enabled !== false || item.id === current)
  .map(item => [item.id, item.fields.title, item.fields.enabled === false]);
export const choices = (store, kind) => store.all(kind).map(record => [record.id, record.fields.title]);
export const defaultStatus = store => activeStatuses(store).find(record => record.id === 'todo')?.id || activeStatuses(store)[0]?.id || '';
export const shiftDay = (date, offset) => {
  const next = new Date(date);
  next.setDate(next.getDate() + offset);
  return next;
};
export const weekStart = date => shiftDay(date, -((date.getDay() + 6) % 7));
export const daysBetween = (a, b) => {
  const utc = value => {
    const date = typeof value === 'string' ? toDate(value) : value;
    return new Date(0).setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  };
  return (utc(b) - utc(a)) / 86400000;
};
