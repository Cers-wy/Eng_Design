// The time grid keeps its full logical width and unchanged overlap lanes, while
// wide schedules create cards only in and near the visible horizontal band.
export function connectTimedWindow(scroller, layout, markup) {
  const days = [...scroller.querySelectorAll('.time-day')];
  const byDay = new Map(days.map((day, index) => [day, index]));
  const entries = layout.flatMap((plan, day) => plan.map(item => ({ ...item, day })));
  const active = new Map();
  const abort = new AbortController();
  const margin = 180;

  function bounds(item, boxes) {
    const box = boxes[item.day];
    const width = box.width / item.count;
    return [box.left + item.index * width, box.left + (item.index + 1) * width];
  }

  function mount(index) {
    if (active.has(index)) return active.get(index);
    const item = entries[index];
    if (!item) return;
    const day = days[item.day];
    const template = document.createElement('template');
    template.innerHTML = markup(item);
    const node = template.content.firstElementChild;
    node.dataset.timedIndex = index;
    const next = [...day.children].find(child => child.matches('.now-marker') || Number(child.dataset.timedIndex) > index);
    day.insertBefore(node, next || null);
    active.set(index, node);
    return node;
  }

  function paint() {
    const view = scroller.getBoundingClientRect();
    const boxes = days.map(day => day.getBoundingClientRect());
    const want = new Set();
    for (const [index, item] of entries.entries()) {
      const [left, right] = bounds(item, boxes);
      if (left < view.right + margin && right > view.left - margin) want.add(index);
    }
    const focus = document.activeElement;
    for (const [index, node] of active) {
      if (want.has(index) || node.contains(focus) || node.classList.contains('calendar-dragging')) continue;
      node.remove();
      active.delete(index);
    }
    for (const index of want) mount(index);
  }

  function onTab(event) {
    if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const current = event.target.closest('[data-timed-index]');
    if (!current) return;
    const next = Number(current.dataset.timedIndex) + (event.shiftKey ? -1 : 1);
    if (active.has(next) || !entries[next]) return;
    mount(next).querySelector('.event-title').focus();
    if (current !== document.activeElement.closest('[data-timed-index]')) event.preventDefault();
  }

  scroller.addEventListener('scroll', paint, { signal: abort.signal, passive: true });
  scroller.addEventListener('keydown', onTab, { signal: abort.signal });
  const resize = new ResizeObserver(paint);
  resize.observe(scroller);
  paint();
  return {
    intervals(day, id) {
      return layout[byDay.get(day)].filter(item => item.record.id !== id).map(({start,end}) => [start,end]);
    },
    dispose() { abort.abort(); resize.disconnect(); active.clear(); },
  };
}
