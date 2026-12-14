// The existing Gantt rows are exactly 44 CSS px; group headers remain in normal
// flow and retain their natural heights, including settings and font overrides.
export const ganttRowHeight = 44;
const overscan = 12;

export function planGanttRows(items) {
  const rows = [];
  const groups = [];
  let current;
  for (const item of items) {
    if (item.group || !current) {
      current = { header: item.group ? item.markup : '', first: rows.length, count: 0 };
      groups.push(current);
    }
    if (item.group) continue;
    rows.push(item);
    current.count++;
  }
  const markup = groups.map(({header, count}, index) =>
    header + `<div class="gantt-row-window" data-gantt-window="${index}" style="height:${count * ganttRowHeight}px"></div>`).join('');
  return { rows, groups, markup };
}

export function connectGanttRows(scroller, {rows, groups, renderRow}, decorate) {
  const abort = new AbortController();
  const body = scroller.querySelector('.gantt-body');
  const blocks = [...body.querySelectorAll('[data-gantt-window]')];
  const rowToBlock = [];
  const active = new Map();
  for (const [index, group] of groups.entries()) {
    for (let i = 0; i < group.count; i++) rowToBlock[group.first + i] = index;
  }

  function mount(index) {
    if (active.has(index)) return active.get(index);
    const block = blocks[rowToBlock[index]];
    if (!block) return;
    const template = document.createElement('template');
    template.innerHTML = renderRow(rows[index]);
    const row = template.content.firstElementChild;
    row.dataset.ganttIndex = index;
    row.style.top = `${(index - groups[rowToBlock[index]].first) * ganttRowHeight}px`;
    decorate(row.querySelector('.gantt-bar'));
    // Keep DOM and sequential focus order identical to the full timeline.
    const next = [...block.children].find(node => Number(node.dataset.ganttIndex) > index);
    block.insertBefore(row, next || null);
    active.set(index, row);
    return row;
  }

  function paint() {
    const want = new Set();
    const top = scroller.scrollTop - body.offsetTop;
    const bottom = top + scroller.clientHeight;
    for (const [index, { first, count }] of groups.entries()) {
      const start = blocks[index].offsetTop;
      if (start > bottom + overscan * ganttRowHeight) break;
      const low = Math.max(0, Math.floor((top - start) / ganttRowHeight) - overscan);
      const high = Math.min(count, Math.ceil((bottom - start) / ganttRowHeight) + overscan);
      for (let i = low; i < high; i++) want.add(first + i);
    }
    const focused = document.activeElement;
    for (const [index, row] of active) {
      if (want.has(index) || row.contains(focused) || row.querySelector('.dragging')) continue;
      row.remove();
      active.delete(index);
    }
    // A single visible cursor represents the scroll position, not a growing cache.
    for (const index of want) mount(index);
  }

  function locate(index, part) {
    const block = blocks[rowToBlock[index]];
    if (!block) return false;
    const row = mount(index);
    const control = row.querySelector(part) || row.querySelector('.gantt-left-cell');
    control.focus({ preventScroll: true });
    const header = scroller.querySelector('.gantt-header').offsetHeight;
    const y = body.offsetTop + block.offsetTop + row.offsetTop;
    if (y < scroller.scrollTop + header) scroller.scrollTop = y - header;
    if (y + ganttRowHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = y + ganttRowHeight - scroller.clientHeight;
    }
    return true;
  }

  function onKey(event) {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const row = event.target.closest('[data-gantt-index]');
    if (!row) return;
    const index = Number(row.dataset.ganttIndex);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (locate(index + (event.key === 'ArrowUp' ? -1 : 1), event.target.matches('.gantt-bar') ? '.gantt-bar' : '.gantt-left-cell')) event.preventDefault();
    }
    if (event.key !== 'Tab') return;
    // Within a fully mounted row the browser preserves ordinary Tab order.
    if (event.shiftKey && event.target.matches('.gantt-bar')) return;
    if (!event.shiftKey && event.target.matches('.gantt-left-cell') && row.querySelector('.gantt-bar')) return;
    const next = index + (event.shiftKey ? -1 : 1);
    if (!active.has(next) && locate(next, event.shiftKey ? '.gantt-bar' : '.gantt-left-cell')) event.preventDefault();
  }

  scroller.addEventListener('scroll', paint, { signal: abort.signal, passive: true });
  scroller.addEventListener('keydown', onKey, { signal: abort.signal });
  const resize = new ResizeObserver(paint);
  resize.observe(scroller);
  paint();
  return {
    paint,
    rows,
    rowCenter(index) {
      const blockId = rowToBlock[index];
      return blocks[blockId].offsetTop + (index - groups[blockId].first + .5) * ganttRowHeight;
    },
    dispose() { abort.abort(); resize.disconnect(); active.clear(); },
  };
}
