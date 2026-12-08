import { paginate, paginationControls } from '../core/pagination.js';
import { button, esc, field, optionButtons, today, toDate } from '../core/ui.js';
import { dayEnd, dayStart, minDuration, pixelsPerMinute, timeText } from './calendar-drag.js';
import { isLate, scheduleStartTime, shiftDay, weekStart } from './model.js';
import { connectTimedWindow } from './calendar-window.js';

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const modes = [['day', '日视图', 'day'], ['week', '周视图', 'week'], ['month', '月视图', 'calendar-month']];
const periodLabels = { day: ['上一天', '下一天'], week: ['上一周', '下一周'], month: ['上个月', '下个月'] };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const minute = (time, fallback) => {
  if (!/^\d{2}:\d{2}/.test(time || '')) return fallback;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
};
const hours = Array.from({ length: (dayEnd - dayStart) / 60 + 1 }, (_, index) => dayStart + index * 60);
const supportedDate = date => date.getFullYear() >= 1 && date.getFullYear() <= 9999;
function shiftMonth(date, step) {
  const first = shiftDay(date, 1 - date.getDate());
  first.setMonth(first.getMonth() + step);
  return first;
}
const dateRange = record => [record.fields.start || record.fields.end, record.fields.end || record.fields.start];
const onDay = (record, day) => {
  const [start, end] = dateRange(record);
  return Boolean(start && start <= day && day <= end);
};
const typeOf = record => isLate(record) ? 'late' : record.kind === 'requirement' ? 'requirement' : record.fields.category === 'life' ? 'life' : 'task';
const event = (record, meta = '', draggable = false) => `<div class="calendar-event ${typeOf(record)}" data-work-card="${esc(record.id)}">
  <button type="button" class="event-title" data-action="work-open:${esc(record.id)}" title="${esc([record.fields.title, meta].filter(Boolean).join(' · '))}"
    ${draggable ? 'aria-describedby="calendar-card-keys"' : ''}><span class="event-name">${esc(record.fields.title)}</span>${meta ? `<span class="event-meta">${esc(meta)}</span>` : ''}</button>
    ${draggable ? '<span class="event-grip" data-resize="start" aria-hidden="true"></span><span class="event-grip" data-resize="end" aria-hidden="true"></span>' : ''}</div>`;

function taskSlot(record) {
  const slot = record.fields.calendarSlot;
  if (Number.isInteger(slot?.start) && Number.isInteger(slot?.end) &&
    slot.start >= dayStart && slot.end <= dayEnd && slot.end - slot.start >= minDuration) return [slot.start, slot.end];
  return [9 * 60, 10 * 60];
}

function eventHoursOnDay(record, date) {
  if (record.kind === 'task') return taskSlot(record);
  if ((record.fields.start || record.fields.end) !== date || !scheduleStartTime(record)) return null;
  const start = minute(scheduleStartTime(record), dayStart);
  const end = Math.max(start + 30, minute(record.fields.endTime, start + 60));
  return [start, end];
}

function agendaTime(record, date) {
  const slot = eventHoursOnDay(record, date);
  return slot ? timeText(...slot) : '全天';
}

function dayLayout(scoped, date) {
  // Daily timed and all-day lists share one pass over the visible date range.
  const events = [], allDay = [];
  for (const record of scoped) {
    if (!onDay(record, date)) continue;
    const hours = eventHoursOnDay(record, date);
    if (!hours) { allDay.push(record); continue; }
    const start = Math.max(dayStart, hours[0]);
    const end = Math.min(dayEnd, hours[1]);
    if (end > start) events.push({ record, start, end });
  }
  events.sort((a, b) => a.start - b.start);
  const clusters = [];
  for (const item of events) {
    let group = clusters.at(-1);
    if (!group || item.start >= group.end) {
      group = { end: 0, lanes: [], events: [] };
      clusters.push(group);
    }
    let lane = group.lanes.findIndex(end => end <= item.start);
    if (lane === -1) lane = group.lanes.length;
    group.lanes[lane] = item.end;
    group.end = Math.max(group.end, item.end);
    group.events.push({ ...item, lane });
  }
  const minWidth = Math.max(88, ...clusters.map(group => group.lanes.length * 88));
  const placed = clusters.flatMap(group => {
    // Reorder the lanes after packing the events, keeping the same number of lanes.
    const count = group.lanes.length;
    const positions = new Map();
    const open = Array.from({ length: count }, (_, index) => index);
    const preferred = group.events.filter(({ record }) => Number.isInteger(record.fields.calendarSlot?.lane))
      .sort((a, b) => (b.record.fields.calendarSlot.placedAt || 0) - (a.record.fields.calendarSlot.placedAt || 0));
    for (const { lane, record } of preferred) {
      const index = open.indexOf(Math.max(0, Math.min(count - 1, record.fields.calendarSlot.lane)));
      if (positions.has(lane) || index === -1) continue;
      positions.set(lane, open.splice(index, 1)[0]);
    }
    group.lanes.forEach((_, lane) => {
      if (!positions.has(lane)) positions.set(lane, open.shift());
    });
    return group.events.map(({ record, start, end, lane }) => {
      return { record, start, end, index:positions.get(lane), count };
    });
  });
  return { minWidth, placed, allDay };
}

function timedMarkup({record, start, end, index, count}) {
  const draggable = record.kind === 'task';
  return `<div class="timed-event${end - start < 60 ? ' short-event' : ''}" data-start="${start}" data-end="${end}" data-lane="${index}" data-lanes="${count}"
        ${draggable ? `data-calendar-task="${esc(record.id)}"` : ''} style="--event-y:${(start - dayStart) * pixelsPerMinute}px;--event-height:${(end - start) * pixelsPerMinute}px;
        --event-x:${index * 100 / count}%;--event-width:${100 / count}%">${event(record, timeText(start, end), draggable)}</div>`;
}

export function createCalendar(redraw, requirementsOnly = false) {
  let mode = 'week';
  let current = today();
  let selected = current;
  let agendaDate = selected;
  const agendaPages = new Map();
  let windowModel;

  function interval() {
    const anchor = toDate(current);
    if (mode === 'day') return [anchor, anchor];
    if (mode === 'week') {
      const start = weekStart(anchor);
      const end = shiftDay(start, 6);
      return [start, supportedDate(end) ? end : toDate('9999-12-31')];
    }
    return [shiftMonth(anchor, 0), shiftDay(shiftMonth(anchor, 1), -1)];
  }

  function stepDate(step) {
    const date = toDate(current);
    if (mode === 'month') return shiftMonth(date, step);
    const next = shiftDay(date, step * (mode === 'week' ? 7 : 1));
    if (mode === 'week' && !supportedDate(next) && supportedDate(weekStart(next))) return toDate('9999-12-31');
    return next;
  }

  function render(events) {
    windowModel = undefined;
    const anchor = toDate(current);
    const [start, end] = interval();
    const startValue = today(start);
    const endValue = today(end);
    const scoped = events.filter(item => {
      const [a, b] = dateRange(item);
      return a && a <= endValue && b >= startValue;
    });
    const title = mode === 'week' ? `${start.getFullYear()} 年 ${dateFormat.format(start)} – ${end.getFullYear() === start.getFullYear() ? '' : `${end.getFullYear()} 年 `}${dateFormat.format(end)}` :
      mode === 'day' ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full' }).format(anchor) :
        new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' }).format(anchor);
    const controls = `<div class="calendar-head"><div class="calendar-heading"><h2 aria-live="polite">${title}</h2>
      <span class="muted" aria-label="本期日程数量">${scoped.length} 项</span></div>
      <div class="actions calendar-actions">
        ${button('cal-today', '回到今天', 'calendar-today')}
        <div class="actions calendar-navigation">
          ${button('cal-shift:-1', periodLabels[mode][0], 'left', { disabled: !supportedDate(stepDate(-1)) })}
          ${field('跳转到日期', 'calendar-date', selected, 'date', 'data-change="cal-date" data-no-clear max="9999-12-31"')}
          ${button('cal-shift:1', periodLabels[mode][1], 'right', { disabled: !supportedDate(stepDate(1)) })}
        </div>${optionButtons(modes, mode, 'cal-mode', '日历视图')}</div></div>`;
    const onSelected = events.filter(item => onDay(item, selected));
    const label = requirementsOnly ? '需求' : '任务';
    const unscheduled = events.filter(item => item.kind === (requirementsOnly ? 'requirement' : 'task') && !dateRange(item)[0]);
    if (agendaDate !== selected) {
      agendaPages.delete('scheduled');
      agendaDate = selected;
    }
    const scheduledPage = paginate(onSelected, agendaPages.get('scheduled'));
    const unscheduledPage = paginate(unscheduled, agendaPages.get('unscheduled'));
    agendaPages.set('scheduled', scheduledPage.page);
    agendaPages.set('unscheduled', unscheduledPage.page);
    const sidebar = `<aside class="agenda"><h3>${selected === today() ? '今日日程' : dateFormat.format(toDate(selected)) + '日程'}</h3>
      <div class="agenda-cards">${scheduledPage.rows.map(item => event(item, agendaTime(item, selected))).join('') || '<p class="muted">暂无日程</p>'}</div>
      ${paginationControls(scheduledPage, 'cal-agenda-page:scheduled', '日程分页')}
      <h3>未排期${label}</h3><div class="agenda-cards">${unscheduledPage.rows.map(item => event(item)).join('') || `<p class="muted">暂无未排期${label}</p>`}</div>
      ${paginationControls(unscheduledPage, 'cal-agenda-page:unscheduled', '未排期分页')}</aside>`;
    if (mode === 'month') {
      const first = weekStart(start);
      const last = shiftDay(weekStart(end), 6);
      const cells = [];
      for (let date = first; date <= last; date = shiftDay(date, 1)) {
        if (!supportedDate(date)) { cells.push('<div class="month-day outside" aria-hidden="true"></div>'); continue; }
        const value = today(date);
        const items = events.filter(item => onDay(item, value));
        cells.push(`<div class="month-day ${date.getMonth() !== anchor.getMonth() ? 'outside' : ''} ${value === selected ? 'selected' : ''}">
          <button type="button" class="date-button ${value === today() ? 'current' : ''}" data-action="cal-select:${value}"
            aria-label="${value}" aria-pressed="${value === selected}" ${value === today() ? 'aria-current="date"' : ''}>${date.getDate()}</button>
          ${items.slice(0, 3).map(item => event(item)).join('')}${items.length > 3 ? `<small>另有 ${items.length - 3} 项</small>` : ''}</div>`);
      }
      return controls + `<div class="calendar-split" data-calendar-mode="${mode}"><div class="month"><div class="month-grid month-head">${weekdays.map(day => `<span>${day}</span>`).join('')}</div>
        <div class="month-grid">${cells.join('')}</div></div>${sidebar}</div>`;
    }

    const dates = [];
    for (let date = start; date <= end; date = shiftDay(date, 1)) dates.push(date);
    const layouts = dates.map(date => dayLayout(scoped, today(date)));
    if (layouts.reduce((count, day) => count + day.placed.length, 0) > 200) windowModel = layouts.map(day => day.placed);
    const columns = layouts.map(({ minWidth }) => `minmax(${minWidth}px, 1fr)`).join(' ');
    const width = layouts.reduce((total, layout) => total + layout.minWidth, 58);
    const now = new Date();
    const nowMinute = now.getHours() * 60 + now.getMinutes();
const allDayLimit = 6;
    return controls + `<div class="calendar-split" data-calendar-mode="${mode}">
      ${requirementsOnly ? '' : '<p id="calendar-card-keys" class="sr-only">上下方向键调整时间，Shift 加上下方向键调整结束时间。左右方向键调整位置，周视图中使用 Option 或 Alt 加左右方向键调整重叠卡片顺序。</p>'}
      <div class="time-calendar" style="--time-columns:${columns};--time-width:${width}px;--hour-height:${60 * pixelsPerMinute}px">
        <div class="time-head"><span>全天</span>${dates.map((date, index) => {
          const day = today(date);
          const { allDay } = layouts[index];
          return `<div class="${day === today() ? 'current-day' : ''}"><button type="button" class="week-date" data-action="cal-select:${day}"
            aria-pressed="${day === selected}">${dateFormat.format(date)} ${weekdays[(date.getDay() + 6) % 7]}</button>${allDay.slice(0, allDayLimit).map(item => event(item)).join('')}${allDay.length > allDayLimit ? `<button type="button" class="week-date all-day-more" data-action="cal-select:${day}">另有 ${allDay.length - allDayLimit} 项</button>` : ''}</div>`;
        }).join('')}</div>
        <div class="time-scroll"><div class="time-grid"><div class="time-labels">${hours.map(hour => `<span>${timeText(hour)}</span>`).join('')}</div>
        ${dates.map((date, index) => `<div class="time-day" data-day="${today(date)}">${windowModel ? '' : layouts[index].placed.map(timedMarkup).join('')}
          ${today(date) === today() && nowMinute >= dayStart && nowMinute <= dayEnd ? `<i class="now-marker" style="top:${(nowMinute - dayStart) * pixelsPerMinute}px"></i>` : ''}</div>`).join('')}
        </div></div></div>${sidebar}</div>`;
  }

  return {
    render,
    visibleRange() {
      const [start, end] = interval();
      if (mode === 'month') {
        const first = weekStart(start);
        const last = shiftDay(weekStart(end), 6);
        return [today(supportedDate(first) ? first : start), today(supportedDate(last) ? last : end)];
      }
      return [today(start), today(end)];
    },
    connectWindow(scroller) {
      return windowModel && connectTimedWindow(scroller, windowModel, timedMarkup);
    },
    disconnect() { windowModel = undefined; },
    get selected() { return selected; },
    action(key, value) {
      if (key === 'cal-mode') {
        if (mode === value || !modes.some(([id]) => id === value)) return;
        if (value !== 'month') current = selected;
        mode = value;
      }
      if (key === 'cal-agenda-page') {
        const [group, delta] = value.split(':');
        agendaPages.set(group, (agendaPages.get(group) || 0) + Number(delta));
      }
      if (key === 'cal-select') selected = value;
      if (key === 'cal-date' && value && supportedDate(toDate(value))) { current = value; selected = value; }
      if (key === 'cal-today') { current = today(); selected = current; }
      if (key === 'cal-shift') {
        const date = stepDate(Number(value));
        if (!supportedDate(date)) return;
        current = today(date);
        selected = current;
      }
      redraw();
    },
  };
}
