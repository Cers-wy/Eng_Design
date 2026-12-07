export const dayStart = 8 * 60;
export const dayEnd = 20 * 60;
export const pixelsPerMinute = 52 / 60;
export const minDuration = 30;
const step = 15;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const snap = delta => Math.round(delta / step) * step;
const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export const timeText = (start, end) => end === undefined ? clock(start) : `${clock(start)} – ${clock(end)}`;

function adjustTime(start, end, delta, resize) {
  if (resize === 'start') return [clamp(start + delta, dayStart, end - minDuration), end];
  if (resize === 'end') return [start, clamp(end + delta, start + minDuration, dayEnd)];
  const next = clamp(start + delta, dayStart, dayEnd - (end - start));
  return [next, next + (end - start)];
}

export function connectCalendar(calendar, canMove, save, virtual) {
  const scroll = calendar.querySelector('.time-scroll');
  const grid = scroll.querySelector('.time-grid');
  const days = [...grid.querySelectorAll('.time-day')];
  const abort = new AbortController();
  const options = { signal: abort.signal };
  let drag;
  let frame = 0;

  function endDrag() {
    if (!drag) return;
    const { card, preview, targetDay, pointerId } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    frame = 0;
    if (scroll.hasPointerCapture(pointerId)) scroll.releasePointerCapture(pointerId);
    card.classList.remove('calendar-dragging');
    targetDay?.classList.remove('calendar-drop-day');
    preview?.remove();
  }

  function dropLane(day, x, card, start, end) {
    const intervals = virtual ? virtual.intervals(day, card.dataset.calendarTask)
      : [...day.children].filter(element => element !== card).map(element => [Number(element.dataset.start), Number(element.dataset.end)]);
    const overlaps = intervals.filter(([from, to]) => from < end && to > start);
    if (!overlaps.length) return undefined;
    const points = overlaps.flatMap(([from, to]) => [
      [Math.max(start, from), 1], [Math.min(end, to), -1],
    ]).sort(([a, changeA], [b, changeB]) => a - b || changeA - changeB);
    let active = 1;
    let lanes = 1;
    for (const [, change] of points) {
      active += change;
      lanes = Math.max(lanes, active);
    }
    const { left, width } = day.getBoundingClientRect();
    return clamp(Math.floor((x - left) / width * lanes), 0, lanes - 1);
  }

  function updatePreview() {
    const { card, resize, day, x, y, initialX, initialY, baseLeft, baseTop, start, end, width, preview } = drag;
    const bounds = grid.getBoundingClientRect();
    const dx = x - initialX + baseLeft - bounds.left;
    const dy = y - initialY + baseTop - bounds.top;
    const [rawStart, rawEnd] = adjustTime(start, end, dy / pixelsPerMinute, resize);
    const [nextStart, nextEnd] = adjustTime(start, end, snap(dy / pixelsPerMinute), resize);
    const { left, top, right, bottom } = scroll.getBoundingClientRect();
    const viewport = calendar.getBoundingClientRect();
    const visibleLeft = Math.max(left, viewport.left);
    const visibleRight = Math.min(right, viewport.right);
    const pointedDay = x >= visibleLeft && x < visibleRight && y >= top && y < bottom &&
      days.find(column => {
        const { left, right } = column.getBoundingClientRect();
        return x >= left && x < right;
      });
    const targetDay = pointedDay ? (resize ? day : pointedDay) : null;
    if (targetDay !== drag.targetDay) {
      drag.targetDay?.classList.remove('calendar-drop-day');
      if (targetDay !== day) targetDay?.classList.add('calendar-drop-day');
      drag.targetDay = targetDay;
    }
    const currentLane = Number(card.dataset.lane);
    let lane = !resize && targetDay && (Math.abs(dx) >= 5 || targetDay !== day) ? dropLane(targetDay, x, card, nextStart, nextEnd) : undefined;
    const timeChanged = nextStart !== start || nextEnd !== end;
    if (targetDay === day && timeChanged) lane ??= currentLane;
    if (targetDay === day && !timeChanged && lane === currentLane) lane = undefined;
    drag.slot = targetDay && { day: targetDay.dataset.day, start: nextStart, end: nextEnd, lane };
    const positionX = drag.cardX + (resize ? 0 : dx);
    const positionY = (rawStart - dayStart) * pixelsPerMinute;
    preview.style.transform = `translate3d(${positionX}px, ${positionY}px, 0)`;
    preview.style.height = `${(rawEnd - rawStart) * pixelsPerMinute}px`;
    preview.style.width = `${width}px`;
    preview.classList.toggle('short-event', nextEnd - nextStart < 60);
    const label = preview.querySelector('.calendar-drag-time');
    label.textContent = timeText(nextStart, nextEnd);
    const labelX = clamp(x + 12, visibleLeft, visibleRight - 108) - bounds.left - positionX;
    const labelY = clamp(y - 34, top, bottom - 26) - bounds.top - positionY;
    label.style.transform = `translate3d(${labelX}px, ${labelY}px, 0)`;
  }

  function scrollAtEdge() {
    frame = 0;
    const { x, y } = drag;
    const horizontal = calendar.getBoundingClientRect();
    const vertical = scroll.getBoundingClientRect();
    if (x < horizontal.left || x >= horizontal.right || y < vertical.top || y >= vertical.bottom) return;
    const edgeSpeed = (point, low, high) => (Math.max(0, point - high + 32) - Math.max(0, low + 32 - point)) / 3;
    const before = [calendar.scrollLeft, scroll.scrollTop];
    if (!drag.resize) calendar.scrollLeft += edgeSpeed(x, horizontal.left, horizontal.right);
    scroll.scrollTop += edgeSpeed(y, vertical.top, vertical.bottom);
    if (calendar.scrollLeft === before[0] && scroll.scrollTop === before[1]) return;
    updatePreview();
    frame = requestAnimationFrame(scrollAtEdge);
  }

  scroll.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0 || !event.isPrimary || event.target.closest('.icon-btn')) return;
    const card = event.target.closest('[data-calendar-task]');
    if (!card || !canMove(card.dataset.calendarTask)) return;
    const { left: baseLeft, top: baseTop } = grid.getBoundingClientRect();
    const { left, width } = card.getBoundingClientRect();
    drag = { card, width, baseLeft, baseTop, cardX: left - baseLeft, day: card.parentElement,
      start: Number(card.dataset.start), end: Number(card.dataset.end), resize: event.target.dataset.resize,
      pointerId: event.pointerId, initialX: event.clientX, initialY: event.clientY };
  }, options);
  scroll.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!(event.buttons & 1)) return endDrag();
    const { clientX: x, clientY: y } = event;
    if (!drag.preview) {
      if (Math.hypot(x - drag.initialX, y - drag.initialY) < 5) return;
      scroll.setPointerCapture(event.pointerId);
      const preview = drag.card.cloneNode(true);
      preview.classList.add('calendar-drag-preview');
      preview.removeAttribute('data-calendar-task');
      preview.inert = true;
      const label = document.createElement('span');
      label.className = 'calendar-drag-time';
      preview.append(label);
      grid.append(preview);
      drag.card.classList.add('calendar-dragging');
      drag.preview = preview;
    }
    Object.assign(drag, { x, y });
    updatePreview();
    if (!frame) frame = requestAnimationFrame(scrollAtEdge);
  }, options);
  scroll.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.preview) {
      Object.assign(drag, { x: event.clientX, y: event.clientY });
      updatePreview();
      const { slot, card, day, preview, start, end } = drag;
      if (slot && (slot.day !== day.dataset.day || slot.start !== start || slot.end !== end || slot.lane !== undefined)) {
        drag.preview = null;
        endDrag();
        card.classList.add('calendar-dragging');
        void save(card.dataset.calendarTask, day.dataset.day, slot).finally(() => {
          preview.remove();
          card.classList.remove('calendar-dragging');
        });
        return;
      }
    }
    endDrag();
  }, options);
  for (const name of ['pointercancel', 'lostpointercapture']) {
    scroll.addEventListener(name, event => { if (event.pointerId === drag?.pointerId) endDrag(); }, options);
  }
  scroll.addEventListener('pointerleave', () => { if (!drag?.preview) endDrag(); }, options);
  window.addEventListener('blur', endDrag, options);
  window.addEventListener('keydown', event => { if (event.key === 'Escape') endDrag(); }, options);

  scroll.addEventListener('keydown', event => {
    const card = event.target.closest('.event-title')?.closest('[data-calendar-task]');
    const direction = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!card || !direction || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const id = card.dataset.calendarTask;
    if (drag || !canMove(id)) return;
    const day = card.parentElement;
    const slot = { day: day.dataset.day, start: Number(card.dataset.start), end: Number(card.dataset.end) };
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const [start, end] = adjustTime(slot.start, slot.end, direction * step, event.shiftKey ? 'end' : '');
      if (start === slot.start && end === slot.end) return;
      Object.assign(slot, { start, end, lane: Number(card.dataset.lane) });
    } else if (days.length > 1 && !event.altKey) {
      const target = days[days.indexOf(day) + direction];
      if (!target) return;
      slot.day = target.dataset.day;
    } else {
      const lane = Number(card.dataset.lane) + direction;
      if (lane < 0 || lane >= Number(card.dataset.lanes)) return;
      slot.lane = lane;
    }
    void save(id, day.dataset.day, slot);
  }, options);

  return () => { endDrag(); abort.abort(); };
}
