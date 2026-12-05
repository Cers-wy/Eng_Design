import { invoiceRecognitionStatus } from './invoices/invoice-fields.js';
import { button, esc, head, icon, money, tag, today } from './core/ui.js';
import { isDone, nameOf, scheduleStartTime, shiftDay } from './work/model.js';

const fullDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
const shortDay = new Intl.DateTimeFormat('zh-CN', { day: 'numeric' });

function coversDay({ fields }, date) {
  const start = fields.start || fields.end;
  const end = fields.end || fields.start;
  return Boolean(start && start <= date && date <= end);
}

export function weeklySchedule(work, now) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = shiftDay(now, index);
    const date = today(day);
    return { date, day, count: work.filter(record => coversDay(record, date)).length };
  });
  const highest = Math.max(1, ...days.map(day => day.count));
  return `<section class="brief-week" aria-labelledby="brief-week-title"><h2 id="brief-week-title">未来七天</h2>
    <ol class="brief-week-bars">${days.map(({ date, day, count }, index) =>
      `<li aria-label="${fullDate.format(day)}，${count} 项排期"${index === 0 ? ' aria-current="date"' : ''}>
        <span class="brief-bar-count" aria-hidden="true">${count}</span>
        <span class="brief-bar" aria-hidden="true"><i style="--fill:${count / highest * 100}%"></i></span>
        <time datetime="${date}" aria-hidden="true">${index === 0 ? '今天' : shortDay.format(day)}</time>
      </li>`).join('')}</ol></section>`;
}

export function scheduleSummary(store, now = new Date()) {
  const date = today(now);
  const horizon = today(shiftDay(now, 7));
  const tasks = store.all('task').filter(item => !isDone(item));
  const requirements = store.all('requirement').filter(item => item.fields.version && !isDone(item));
  const work = [...tasks, ...requirements];
  const due = tasks.filter(item => item.fields.end && item.fields.end <= horizon)
    .sort((a, b) => a.fields.end.localeCompare(b.fields.end));
  const agenda = work.filter(item => coversDay(item, date));
  const upcoming = work.filter(({ fields }) => {
    const start = fields.start || fields.end;
    const end = fields.end || fields.start;
    return start && end >= date && start <= horizon;
  }).sort((a, b) => (a.fields.start || a.fields.end).localeCompare(b.fields.start || b.fields.end) ||
    scheduleStartTime(a).localeCompare(scheduleStartTime(b)));
  const todayTasks = due.filter(item => item.fields.end <= date && !agenda.some(event => event.id === item.id)).length;
  const total = todayTasks + agenda.length;
  return { now, date, tasks, requirements, work, due, agenda, upcoming, todayTasks, total };
}

export function dashboard(store, overviewOpen) {
  const { now, date, tasks, requirements, work, due, agenda, upcoming, todayTasks, total } = scheduleSummary(store);
  const pool = store.all('requirement').filter(item => !item.fields.version);
  const invoiceRecords = store.all('invoice');
  const failedInvoices = invoiceRecords.filter(({ fields }) => invoiceRecognitionStatus(fields) === '失败');
  const currentInvoices = invoiceRecords.filter(item => item.fields.date?.startsWith(date.slice(0, 7)));
  const amount = currentInvoices.reduce((sum, item) => sum + (item.fields.cents || 0), 0);
  const overview = [
    ['task', '待办任务', tasks.length, 'task', 'amber', `共 ${store.all('task').length} 项任务`],
    ['reqpool', '待分配需求', pool.length, 'requirement-pool', 'blue', '查看需求池'],
    ['req', '推进中需求', requirements.length, 'layers', 'violet', '查看迭代进度'],
    ['inv', '本月发票金额', money(amount), 'file', 'green', `本月 ${currentInvoices.length} 张发票`],
  ];
  return `<div class="home-workspace">` + head('主页', null,
    button('shell-new-task', '新建任务', 'plus', { quiet: true }) +
    button('shell-overview', overviewOpen ? '收起工作概况' : '展开工作概况', 'inspector',
      { plain: true, expanded: overviewOpen, controls: 'home-overview' })) +
    `<div class="dash-layout${overviewOpen ? '' : ' overview-closed'}"><div class="dash-main">
      <section class="focus-panel">
        <div class="focus-read"><h2>工作台主页</h2><time datetime="${date}">${fullDate.format(now)}</time>
          <p><strong class="brief-total">${total} 项待处理</strong><span>${todayTasks} 项待办 · ${agenda.length} 项日程</span></p>
        </div><div class="actions home-quick-actions" role="group" aria-label="工作台快捷操作">
          ${button('work-calendar', '打开日历', 'calendar', { plain: true })}
          ${button('shell-new-requirement', '录入需求池', 'requirement-pool', { plain: true })}
          ${button('invoice-import', '导入发票', 'folder-open', { plain: true, quiet: true })}
        </div>
      </section>
      <div class="dash-summary">${overview.map(([view, label, value, glyph, color, detail]) =>
        `<button class="panel summary-tile" type="button" data-action="navigate:${view}"><span>${label}</span>
          <span class="symbol ${color}">${icon(glyph)}</span><strong title="${esc(value)}">${esc(value)}</strong>
          <small>${detail}</small></button>`).join('')}</div>
      <div class="dash-split"><section class="panel dash-list"><header class="section-head"><h3>近期任务</h3>
        <div class="actions">${button('navigate:task', '打开任务', 'right', { plain: true })}</div></header>
        ${due.slice(0, 6).map(item => `<div class="dash-row">${button('work-complete:' + item.id, '标记完成', 'check-circle', { plain: true })}
          <button type="button" class="link-button" data-action="work-open:${item.id}">${esc(item.fields.title)}</button>
          ${tag(nameOf(store, item.fields.category), 'violet')}<time>${esc(item.fields.end)}</time></div>`).join('') || '<p class="section-note muted">暂无到期任务</p>'}</section>
        <div class="dash-queue"><section class="panel dash-list"><header class="section-head"><h3>待分配需求</h3>
          ${button('navigate:reqpool', '查看需求池', 'right', { plain: true })}</header>
          ${pool.slice(0, 4).map(item => `<div class="dash-row"><span class="dash-dot" aria-hidden="true"></span>
            <button type="button" class="link-button" data-action="work-open:${esc(item.id)}">${esc(item.fields.title)}</button>
            <span class="muted">${esc(item.fields.origin || '—')}</span></div>`).join('') ||
            '<p class="section-note muted">暂无待分配需求</p>'}</section>
        <section class="panel dash-list"><header class="section-head"><h3>识别失败的发票</h3>
          ${button('navigate:inv', '查看发票台账', 'right', { plain: true })}</header>
          ${failedInvoices.slice(0, 4).map(item => `<div class="dash-row"><span class="dash-dot" aria-hidden="true"></span>
            <button type="button" class="link-button" data-action="invoice-open:${esc(item.id)}">${esc(item.fields.title)}</button>
            <span class="muted">${esc(money(item.fields.cents))}</span></div>`).join('') ||
            '<p class="section-note muted">暂无识别失败的发票</p>'}</section></div></div>
      </div><aside class="dash-insights" id="home-overview" aria-label="日程与工作概况"${overviewOpen ? '' : ' hidden'}>
        <section class="dash-overview"><h2>工作概况</h2><dl>
          <div><dt>今日待办</dt><dd>${todayTasks}</dd></div>
          <div><dt>今日日程</dt><dd>${agenda.length}</dd></div>
          <div><dt>识别失败的发票</dt><dd>${failedInvoices.length}</dd></div>
        </dl></section>
        ${weeklySchedule(work, now)}
        <section class="panel dash-list"><header class="section-head"><h3>接下来</h3><div class="actions">
          ${button('work-calendar', '打开日历', 'right', { plain: true })}</div></header>
          ${upcoming.slice(0, 6).map(item => `<div class="dash-row"><time>${esc(item.fields.start || item.fields.end)}${item.kind === 'requirement' ? ' · ' + esc(scheduleStartTime(item) || '全天') : ''}</time>
            <button class="link-button" type="button" data-action="work-open:${item.id}">${esc(item.fields.title)}</button></div>`).join('') ||
            '<p class="section-note muted">暂无日程</p>'}</section>
      </aside></div></div>`;
}
