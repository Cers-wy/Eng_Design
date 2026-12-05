import { button, esc } from './ui.js';

export const PAGE_SIZE = 20;

export function paginate(items, index = 0) {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.max(0, Math.min(index, pageCount - 1));
  return { page, pageCount, total, rows: items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
}

export function paginationControls({ page, pageCount, total }, action, label = '列表分页') {
  if (pageCount === 1) return '';
  return `<nav class="list-pagination" aria-label="${esc(label)}">
    ${button(action + ':-1', '上一页', 'left', { plain: true, disabled: page === 0 })}
    <span role="status">第 ${page + 1} / ${pageCount} 页 · 共 ${total} 条</span>
    ${button(action + ':1', '下一页', 'right', { plain: true, disabled: page + 1 === pageCount })}
  </nav>`;
}
