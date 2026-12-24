import { documentHeadings } from './markdown.js';
import { esc, icon } from '../core/ui.js';

export function documentOutline(pane, jump) {
  let headings = [], selected = 0, timer, documentId;
  const folded = new Set();
  const key = item => item.index + ':' + item.title;

  function row(item) {
    const { index, title, children } = item;
    const expanded = !folded.has(key(item));
    const toggle = children.length ? `<button type="button" data-fold="${index}" aria-expanded="${expanded}"
      aria-label="折叠或展开 ${esc(title)}">${icon('chevron-right')}</button>` : '';
    return `<li><div class="outline-row">${toggle}
      <button type="button" data-heading="${index}" title="${esc(title)}"
        ${selected === index ? 'aria-current="location"' : ''}>${esc(title)}</button></div>
      ${children.length ? `<ul ${expanded ? '' : 'hidden'}>${children.map(row).join('')}</ul>` : ''}</li>`;
  }

  function select(index) {
    selected = index;
    if (pane.hidden) return;
    const next = pane.querySelector(`[data-heading="${index}"]`);
    if (!next || next.hasAttribute('aria-current')) return;
    pane.querySelector('[aria-current]')?.removeAttribute('aria-current');
    next.setAttribute('aria-current', 'location');
    if (next.getClientRects().length) next.scrollIntoView({ block: 'nearest' });
  }

  function render(record) {
    clearTimeout(timer);
    if (record?.id !== documentId) {
      documentId = record?.id;
      folded.clear();
      selected = 0;
      pane.scrollTop = 0;
    }
    if (pane.hidden) return;
    headings = record ? documentHeadings(record.markdown) : [];
    selected = Math.max(0, Math.min(selected, headings.length - 1));
    const previous = pane.scrollTop;
    pane.innerHTML = headings.length ? `<ul>${headings.filter(item => item.root).map(row).join('')}</ul>`
      : `<p>${record ? '当前文档暂无标题' : '打开文档后查看大纲'}</p>`;
    pane.scrollTop = previous;
  }

  pane.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-fold')) {
      const id = key(headings[Number(button.dataset.fold)]);
      const close = button.getAttribute('aria-expanded') === 'true';
      if (close) folded.add(id);
      else folded.delete(id);
      button.setAttribute('aria-expanded', String(!close));
      button.parentElement.nextElementSibling.hidden = close;
      return;
    }
    const { index, offset, title } = headings[Number(button.dataset.heading)];
    select(index);
    jump({ index, offset, title });
  });
  return {
    render, select,
    update(record) {
      clearTimeout(timer);
      if (!pane.hidden) timer = setTimeout(() => render(record), 180);
    },
    release() {
      clearTimeout(timer);
      headings = [];
      pane.replaceChildren();
    },
  };
}
