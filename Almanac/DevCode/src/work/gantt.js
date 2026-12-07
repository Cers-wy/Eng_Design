import { button, esc, today, toDate } from '../core/ui.js';
import { daysBetween, deleteWorkButton, isDone, isLate, nameOf, shiftDay, stages } from './model.js';

export function gantt(items, store, group, task, windowDates) {
  const dated = items.filter(record => record.fields.start || record.fields.end);
  const controls = `<div class="gantt-controls">${button('work-group', '设置甘特图分组', 'layers',
    { plain: true, popup: 'dialog', expanded: false, pressed: group !== 'none' })}</div>`;
  if (!items.length) return controls + '<div class="empty">暂无排期</div>';
  const boundaries = dated.flatMap(record => [record.fields.start, record.fields.end].filter(Boolean)).sort();
  const lower = boundaries[0] || today();
  const upper = boundaries.at(-1) || today();
  const first = shiftDay(toDate(lower), -7);
  const start = first.getFullYear() < 1 ? toDate('0001-01-01') : first;
  if (!windowDates.start || lower < today(windowDates.start)) windowDates.start = start;
  const origin = windowDates.start;
  const minimum = Math.max(14, daysBetween(origin, upper) + 8);
  if (!windowDates.end || upper > today(windowDates.end)) {
    windowDates.end = shiftDay(origin, Math.min(daysBetween(origin, '9999-12-31'), minimum - 1));
  }
  const days = daysBetween(origin, windowDates.end) + 1;
  const ticks = Math.min(days, 8);
  const groups = new Map();
  for (const item of items) {
    const label = group === 'status' ? item.fields.status || '' :
      group === 'project' ? nameOf(store, item.fields.project) || '无项目' :
      group === 'category' ? nameOf(store, item.fields.category) || '未分类' :
      group === 'version' ? item.fields.version || '无版本' : '';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  const rows = [];
  const anchors = new Map();
  const rowHeight = 50;
  for (const [key, records] of groups) {
    const label = group === 'status' ? (task ? nameOf(store, key) : stages.find(([id]) => id === key)?.[1]) || '未分类' : key;
    if (label) rows.push(`<div class="gantt-group" ${group === 'status' ? `data-status="${esc(key)}"` : ''}>
      <span title="${esc(label)}">${esc(label)}</span><span class="gantt-group-count">${records.length}</span></div>`);
    for (const record of records) {
      const { fields } = record;
      let bar = '';
      if (fields.start || fields.end) {
        const left = daysBetween(origin, fields.start || fields.end) * 100 / days;
        const right = (daysBetween(origin, fields.end || fields.start) + 1) * 100 / days;
        const date = fields.start && fields.end && fields.start !== fields.end ? `${fields.start} 至 ${fields.end}` : fields.start || fields.end;
        let label = `${fields.title}，${date}`;
        let style = `left:${left}%;width:${right - left}%`;
        let state = '';
        anchors.set(record.id, { left, right, y: rows.length * rowHeight + rowHeight / 2 });
        if (task) {
          label += `，${nameOf(store, fields.status) || '未分类'}`;
          state = isLate(record) ? ' late' : isDone(record) ? ' done' : '';
        } else {
          const index = stages.findIndex(([id]) => id === fields.status);
          const progress = Math.max(0, Math.min(100, index * 20));
          label += `，进度 ${progress}%`;
          style += `;--progress:${progress}%`;
        }
        bar = `<button class="gantt-bar${state}" type="button" style="${style}"
          data-action="work-open:${record.id}" data-work-card="${esc(record.id)}" data-start="${esc(fields.start || fields.end)}"
          data-end="${esc(fields.end || fields.start)}" aria-description="拖动或按方向键左右移动日期，双击打开详情"
          aria-label="${esc(label)}" title="${esc(label)}">${esc(fields.title)}</button>`;
      }
      rows.push(`<div class="gantt-row"><div class="gantt-label"><button type="button" class="link-button" data-action="work-open:${record.id}" title="${esc(fields.title)}">${esc(fields.title)}</button>
        ${deleteWorkButton(record)}</div>
        <div class="gantt-track">${bar || '<span class="muted">未排期</span>'}</div></div>`);
    }
  }
  const lines = items.flatMap(record => (record.fields.dependencies || []).flatMap(id => {
    const from = anchors.get(id);
    const to = anchors.get(record.id);
    if (!from || !to) return [];
    const turn = (from.y + to.y) / 2;
    return `<path d="M${from.right} ${from.y}H${from.right + 1}V${turn}H${to.left - 1}V${to.y}H${to.left}"
      vector-effect="non-scaling-stroke" marker-end="url(#dependency-end)"/>`;
  })).join('');
  const dependencies = lines ? `<div class="gantt-lines">
    <svg viewBox="0 0 100 ${rows.length * rowHeight}" preserveAspectRatio="none" aria-hidden="true"><defs>
      <marker id="dependency-end" markerWidth="4" markerHeight="4" refX="3" refY="2" orient="auto"><path d="m0 0 4 2-4 2z" fill="currentColor"/></marker>
      </defs>${lines}</svg></div>` : '';
  return controls + `<div class="gantt" data-days="${days}"><div class="gantt-chart" style="--timeline-min:${Math.min(3200, days * 16)}px"><div class="gantt-head"><b>主题</b><div>${Array.from({ length: ticks }, (_, index) => {
    const offset = Math.floor(index * days / ticks);
    const date = shiftDay(origin, offset);
    return `<time datetime="${today(date)}" style="left:${offset * 100 / days}%">${date.getMonth() + 1}/${date.getDate()}</time>`;
  }).join('')}</div></div><div class="gantt-body">${rows.join('')}${dependencies}</div></div></div>`;
}

export function connectGantt(timeline, saving, move) {
  let drag;
  let frame = 0;
  let preview;
  const abort = new AbortController();
  const options = { signal: abort.signal };

  function cancel(release = true) {
    if (!drag) return;
    const { id, bar } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    frame = 0;
    bar.style.transform = '';
    bar.classList.remove('dragging');
    preview?.remove();
    preview = null;
    if (release && timeline.hasPointerCapture(id)) timeline.releasePointerCapture(id);
  }

  function offset(x = drag.x) {
    return x - drag.origin + timeline.scrollLeft - drag.scroll;
  }

  function paint() {
    const { bar, unit, x, y } = drag;
    const delta = offset();
    const days = Math.round(delta / unit);
    const start = today(shiftDay(toDate(bar.dataset.start), days));
    const end = today(shiftDay(toDate(bar.dataset.end), days));
    bar.style.transform = `translateX(${delta}px)`;
    preview.textContent = start === end ? start : `${start} 至 ${end}`;
    preview.style.left = `${Math.max(8, Math.min(x + 12, window.innerWidth - preview.offsetWidth - 8))}px`;
    preview.style.top = `${Math.max(8, y - 34)}px`;
  }

  function scrollAtEdge() {
    frame = 0;
    if (!drag?.active) return;
    const { left, right } = timeline.getBoundingClientRect();
    const labelWidth = Number.parseFloat(getComputedStyle(timeline).getPropertyValue('--gantt-label-width'));
    const edge = 36;
    const speed = (Math.max(0, edge - (right - drag.x)) - Math.max(0, edge - (drag.x - left - labelWidth))) / 4;
    const before = timeline.scrollLeft;
    timeline.scrollLeft += speed;
    if (before === timeline.scrollLeft) return;
    paint();
    frame = requestAnimationFrame(scrollAtEdge);
  }

  timeline.addEventListener('keydown', event => {
    if (event.target !== timeline || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    const next = timeline.scrollLeft + (event.key==='ArrowRight'?1:-1)*(event.shiftKey?190:38);
    timeline.scrollLeft=next;
    event.preventDefault();
  }, options);

  timeline.addEventListener('pointerdown', event => {
    const bar = event.target.closest('.gantt-bar');
    if (!bar || drag || saving() || event.button !== 0 || !event.isPrimary) return;
    const unit = bar.parentElement.clientWidth / Number(timeline.dataset.days);
    if (unit > 0) drag = { id: event.pointerId, type: event.pointerType, bar, unit, origin: event.clientX, scroll: timeline.scrollLeft };
  }, options);
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active) {
      if (Math.abs(drag.x - drag.origin) < 5) return;
      drag.active = true;
      drag.bar.classList.add('dragging');
      timeline.setPointerCapture(drag.id);
      preview = document.createElement('div');
      preview.className = 'gantt-drag-date';
      preview.setAttribute('aria-hidden', 'true');
      document.body.append(preview);
    }
    paint();
    if (!frame) frame = requestAnimationFrame(scrollAtEdge);
  }, options);
  function finish(event) {
    const delta = offset(event.clientX);
    const distance = drag.active && Math.abs(delta) < 5 ? offset() : delta;
    const days = Math.abs(distance) >= 5 ? Math.round(distance / drag.unit) : 0;
    const id = drag.bar.dataset.workCard;
    cancel(false);
    if (days) void move(id, days);
  }
  window.addEventListener('pointerup', event => {
    if (event.pointerId === drag?.id) finish(event);
  }, options);
  window.addEventListener('mouseup', event => {
    if (event.button === 0 && drag?.type === 'mouse') finish(event);
  }, options);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    timeline.addEventListener(type, event => { if (event.pointerId === drag?.id) cancel(false); }, options);
  }
  window.addEventListener('blur', cancel, options);
  window.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); }, options);
  timeline.addEventListener('keydown', event => {
    const bar = event.target.closest('.gantt-bar');
    if (!bar || drag || saving() || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    void move(bar.dataset.workCard, event.key === 'ArrowLeft' ? -1 : 1);
  }, options);
  return () => { cancel(); abort.abort(); };
}
