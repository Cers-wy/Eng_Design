import { call, chooseFiles, invoiceExtensions } from '../core/api.js';
import { openFilter, exactFilter, matches, rangeFilter, textFilter } from '../core/forms.js';
import { PAGE_SIZE } from '../core/pagination.js';
import { button, checkbox, confirmDelete, empty, esc, head, money, table, tag } from '../core/ui.js';
import { invoiceRecognitionStatus, invoiceStatuses, parseCents } from './invoice-fields.js';
import { invoiceDetail } from './detail.js';
import { openPrint } from './print-dialog.js';
import { recognitionQueue } from './recognition.js';

export const invoiceFilters = [
  textFilter('title', '发票名称'), textFilter('number', '发票号码'), textFilter('seller', '开票方'),
  rangeFilter('dateMin', '最早开票日', 'date', 'date', 'min'), rangeFilter('dateMax', '最晚开票日', 'date', 'date', 'max'),
  rangeFilter('minimum', '最低金额', 'cents', 'number', 'min', parseCents),
  rangeFilter('maximum', '最高金额', 'cents', 'number', 'max', parseCents),
  textFilter('project', '报销项目'),
  { ...exactFilter('reimbursed', '报销状态', [['true', '已报销'], ['false', '未报销']]),
    test: ({ fields }, value) => Boolean(fields.reimbursed) === (value === 'true') },
  { ...exactFilter('ocr', '识别状态', invoiceStatuses.map(value => [value, value])),
    test: ({ fields }, value) => invoiceRecognitionStatus(fields) === value },
];
const pageSize = PAGE_SIZE;
const cell = (value, className = '') => `<span class="invoice-cell-text ${className}">${esc(value)}</span>`;

export function ledger(store, redraw, onProgress = redraw) {
  const selection = new Set();
  let filter = {};
  let page = 0;
  const queue = recognitionQueue(store, onProgress);
  const records = () => store.all('invoice');
  const selected = () => records().filter(item => selection.has(item.id));
  const filtered = () => records().filter(item => matches(item, invoiceFilters, filter)).reverse();

  function render() {
    const rows = filtered();
    const total = Math.max(1, Math.ceil(rows.length / pageSize));
    page = Math.min(page, total - 1);
    const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
    const queueState = queue.active;
    const count = selected().length;
    return '<div class="invoice-ledger">' + head('发票', rows.length,
      button('invoice-import', '导入发票', 'folder-open', { quiet: true })) +
      '<div class="view-toolbar"><span class="view-label">台账</span><div class="actions" role="group" aria-label="发票视图操作">' +
      button('invoice-search', '筛选发票', 'filter', { plain: true, popup: 'dialog', expanded: false, pressed: !!Object.keys(filter).length }) +
      button('invoice-recognize', '识别选中发票', 'scan', { disabled: !count || !!queueState }) +
      button('invoice-delete', '删除选中发票', 'trash', { disabled: !count || !!queueState }) +
      button('invoice-print', '打印', 'print', { plain: true }) + '</div></div>' +
      (queueState ? `<div class="inline-status" role="status"><span>批量识别 ${queueState.done} / ${queueState.total}</span>
        <progress max="${queueState.total}" value="${queueState.done}"></progress>${button('invoice-cancel', '取消剩余识别', 'close')}</div>` : '') +
      (visible.length ? table([
        checkbox('选择当前页', '', visible.every(item => selection.has(item.id)), { iconOnly: true, attrs: 'data-change="all-invoices"' }),
        '发票名称', '发票号码', '开票日期', '开票方', '<span class="num">金额</span>', '报销', '识别状态', '识别结果', '报销项目', '<span class="sr-only">操作</span>',
      ], visible.map(record => {
        const f = record.fields;
        const status = invoiceRecognitionStatus(f);
        return [
          checkbox('选择 ' + f.title, '', selection.has(record.id), { iconOnly: true, attrs: `data-change="invoice-selection" value="${esc(record.id)}"` }),
          `<span class="invoice-title" title="${esc(f.title)}">${cell(f.title)}</span>`,
          `<code>${cell(f.number || '—')}</code>`, cell(f.date || '—'), cell(f.seller || '—'), `<span class="num">${cell(money(f.cents))}</span>`,
          tag(f.reimbursed ? '已报销' : '未报销', (f.reimbursed ? 'green' : 'amber') + ' invoice-cell-text'),
          tag(status, (status === '已识别' ? 'green' : status === '失败' ? 'red' : 'violet') + ' invoice-cell-text'),
          `<span class="recognition-result" title="${esc(f.recognition)}">${cell(f.recognition || '—')}</span>`, cell(f.project || '—'),
          button('invoice-open:' + record.id, '查看发票详情', 'right', { plain: true }),
        ];
      }), visible.map(item => item.id)) : empty(Object.keys(filter).length ? '没有匹配的发票' : '暂无发票',
        button(Object.keys(filter).length ? 'invoice-search' : 'invoice-import', Object.keys(filter).length ? '调整筛选条件' : '导入发票',
          Object.keys(filter).length ? 'filter' : 'folder-open', Object.keys(filter).length ? { popup: 'dialog', expanded: false } : {}))) +
      (count || total > 1 ? `<footer class="invoice-list-foot"><span role="status">${count ? `已选 ${count} 张` : ''}</span>
        ${total > 1 ? `<div class="pager">${button('invoice-page:-1', '上一页', 'left', { disabled: page === 0 })}
        ${page + 1} / ${total}${button('invoice-page:1', '下一页', 'right', { disabled: page + 1 === total })}</div>` : ''}</footer>` : '') + '</div>';
  }

  function remove(ids) {
    if (!ids.length) return;
    confirmDelete(`删除选中的 ${ids.length} 张发票及其附件？`, async () => {
      await store.remove(ids);
      ids.forEach(id => selection.delete(id));
      redraw();
    }, { title: '删除发票' });
  }

  function open(id, origin, returnFocus = origin) {
    const record = store.get(id);
    if (record) invoiceDetail(store, record, queue, remove, { origin, returnFocus });
  }

  return {
    render,
    get busy() { return Boolean(queue.active); },
    queueState() { return queue.active; },
    selected,
    clearSelection(){selection.clear();},
    isSelected(id) { return selection.has(id); },
    select(ids, checked) {
      for (const id of ids) checked ? selection.add(id) : selection.delete(id);
    },
    connect(root) {
      const selectPage = root.querySelector('[data-change="all-invoices"]');
      if (selectPage && !selectPage.checked) {
        selectPage.indeterminate = !!root.querySelector('[data-change="invoice-selection"]:checked');
      }
    },
    click(event) {
      const row = event.target.closest('[data-record-id]');
      if (!row || event.target.closest('button, input, label')) return;
      const text = getSelection();
      if (text && !text.isCollapsed && text.containsNode(row, true)) return;
      open(row.dataset.recordId, event.target.closest('td'), row.querySelector('[data-action^="invoice-open:"]'));
    },
    change(input) {
      if (input.dataset.change === 'all-invoices') {
        for (const item of filtered().slice(page * pageSize, (page + 1) * pageSize)) {
          if (input.checked) selection.add(item.id); else selection.delete(item.id);
        }
      } else if (input.checked) selection.add(input.value); else selection.delete(input.value);
      redraw();
    },
    async action(key, value, origin) {
      if (key === 'invoice-search') openFilter(origin, '筛选发票', invoiceFilters, filter, next => { filter = next; page = 0; redraw(); });
      if (key === 'invoice-page') { page += Number(value); redraw(); }
      if (key === 'invoice-open') open(value, origin);
      if (key === 'invoice-xlsx') (await import('./export-dialog.js')).exportDialog(selected(),origin,store);
      if (key === 'invoice-print') openPrint(selected());
      if (key === 'invoice-cancel') queue.cancel();
      if (key === 'invoice-recognize') await queue.run(selected());
      if (key === 'invoice-import') {
        const paths = await chooseFiles(invoiceExtensions, true, '选择要导入的发票');
        if (!paths.length) return;
        const imported = await call('import_invoices', { paths });
        await store.loadIfActive('invoices');
        await queue.run(imported);
      }
      if (key === 'invoice-delete') remove(selected().map(item => item.id));
    },
  };
}
