import { scopeIncludes } from './iteration-model.js';
import { call } from '../core/api.js';
import { includes, openFilter, exactFilter, matches, rangeFilter, textFilter } from '../core/forms.js';
import { PAGE_SIZE } from '../core/pagination.js';
import { button, empty, esc, head, icon, optionButtons, problemText, say, select, table, tag, today, toDate } from '../core/ui.js';
import { connectBoardResize } from './board-resize.js';
import { createCalendar } from './calendar.js';
import { connectCalendar, timeText } from './calendar-drag.js';
import { assignIteration, deleteWork, detailText, editWork } from './editor.js';
import { connectGantt, gantt } from './gantt.js';
import { activeStatuses, choices, daysBetween, defaultStatus, deleteWorkButton, isDone, isLate, nameOf, priorities, shiftDay, stageFor, stages } from './model.js';

const workViews = name => [['list', name + '列表', 'list'], ['board', name + '看板', 'board'],
  ['gantt', name + '甘特图', 'gantt'], ['calendar', name + '日历', 'calendar']];
const taskViews = workViews('任务');
const requirementViews = workViews('需求');
const poolViews = [['cards', '需求池卡片', 'cards'], ['list', '需求池列表', 'list']];
const optionsFor = page => page === 'task' ? taskViews : page === 'reqpool' ? poolViews : requirementViews;
const byStart = (a, b) => (a.fields.start || '9999').localeCompare(b.fields.start || '9999');
const defaultColumns = ['todo', 'doing', 'week', 'done', 'paused', ''];

export function workWorkspace(store, redraw, navigate) {
  const calendars = { task: createCalendar(redraw), req: createCalendar(redraw, true) };
  const filters = { task: {}, reqpool: {}, req: {} };
  const views = { task: 'board', reqpool: 'cards', req: 'board' };
  const shown = new Map();
  const boardItems = new Map();
  const scroll = new Map();
  const moving = new Set();
  const groups = { task: 'none', req: 'none' };
  const timelineDates = { task: {}, req: {} };
  const inspected = new Map();
  let timelineScroll = [0, 0];
  let scheduling = false;
  let cancelDrag;
  let boardSave = Promise.resolve();
  let savingColumnWidth = false;

  function kindOf(page) { return page === 'task' ? 'task' : 'requirement'; }

  function definitions(page) {
    const task = page === 'task';
    return [page === 'reqpool' ? {
      key: 'title', label: '主题或内容',
      test: ({ fields }, value) => includes(fields.code,value) || includes(fields.title, value) || includes(fields.summary, value) ||
        includes(detailText(fields.description), value),
    } : textFilter('title', '主题'), exactFilter('project', '项目', choices(store, 'project')),
      ...(page === 'reqpool' ? [
        { key:'assignment', label:'迭代分配', emptyLabel:'未分配迭代',
          choices:[['assigned','已分配迭代'],['all','全部']], test:scopeIncludes },
        textFilter('origin', '来源'), textFilter('proposer', '提出人')] : [
        exactFilter('status', '状态', task ? choices(store, 'status') : stages),
        ...(task ? [exactFilter('category', '分类', choices(store, 'category')), exactFilter('priority', '优先级', priorities)] :
          [textFilter('version', '版本'), textFilter('participants', '参与人')]),
        rangeFilter('startMin', '最早开始日', 'start', 'date', 'min'),
        rangeFilter('endMax', '最晚结束日', 'end', 'date', 'max'),
        { key: 'late', label: '逾期状态', choices: [['true', '已逾期'], ['false', '未逾期']],
          test: (record, value) => isLate(record) === (value === 'true') },
      ]),
    ];
  }

  function records(page) {
    const fields = definitions(page);
    return store.all(kindOf(page)).filter(record => page === 'task' || (page === 'reqpool' ? scopeIncludes(record, filters[page].assignment) : !!record.fields.version))
      .filter(record => matches(record, fields, filters[page])).sort(byStart);
  }

  function card(record, selectedId) {
    const f = record.fields;
    const task = record.kind === 'task';
    const pending = !task && !f.version;
    const project = nameOf(store, f.project) || '无项目';
    const category = nameOf(store, f.category);
    const date = esc(f.end || f.start || '');
    const poolInfo = pending ? [f.origin, f.proposer].filter(Boolean).join(' · ') : '';
    const title = esc(f.title || '未命名');
    const action = task ? button('work-complete:' + record.id, isDone(record) ? '恢复为待办' : '标记完成', 'check-circle',
      { plain: true, pressed: isDone(record) }) : pending ? button('work-assign:' + record.id, '分配迭代', 'arrow', { plain: true }) :
      button('work-convert:' + record.id, '转为任务或查看关联任务', 'arrow', { plain: true });
    return `<article class="work-card ${task ? '' : 'requirement-card'}" ${pending ? '' : 'data-movable'} data-drag-id="${esc(record.id)}" data-work-card="${esc(record.id)}" ${record.id === selectedId ? 'data-inspected' : ''}>
      <div class="card-project">${icon('folder')}<span class="project-name" title="${esc(project)}">${esc(project)}</span>
        ${f.version ? `<span class="tag violet" title="${esc(f.version)}">${esc(f.version)}</span>` : pending ? tag('待分配', 'violet') : ''}
        ${record.files.length ? `<span class="file-count" title="${record.files.length} 个附件">${icon('clip')}${record.files.length}</span>` : ''}</div>
      <div class="card-title"><button type="button" class="link-button" data-action="work-open:${esc(record.id)}" title="${title}">${title}</button>
        <span class="priority ${esc(f.priority || 'medium')}" title="${priorities.find(([id]) => id === f.priority)?.[1] || '中'}优先级">${icon('flag')}</span></div>
      <p class="card-summary">${esc(detailText(f.description))}</p>
      <div class="card-footer">${category ? `<span class="tag ${f.category === 'life' ? 'amber' : 'blue'}" title="${esc(category)}">${esc(category)}</span>` : ''}
        ${poolInfo ? `<span class="card-participants" title="${esc([f.origin && '来源：' + f.origin, f.proposer && '提出人：' + f.proposer].filter(Boolean).join(' · '))}">${esc(poolInfo)}</span>` : ''}
        ${!task && !poolInfo && f.participants ? `<span class="card-participants" title="${esc(f.participants)}">${esc(f.participants)}</span>` : ''}
        <time class="${isLate(record) ? 'overdue' : ''}" title="${date}">${date}</time>
        ${action}${deleteWorkButton(record)}</div></article>`;
  }

  function taskStatuses() {
    return [...activeStatuses(store).map(record => [record.id, record.fields.title]), ['', '未分类']];
  }

  function columnWidths(page, board = store.preferences.board || {}) {
    if (page === 'iteration') return board.iterationWidths ?? {};
    return (page === 'req' ? board.requirementWidths : undefined) ?? board.widths ?? {};
  }

  function selectedColumnIds(page, statuses) {
    const config = store.preferences.board;
    return page === 'req' ? config?.requirementColumns ?? statuses.map(([id]) => id) : config?.columns ?? defaultColumns;
  }

  function saveBoard(update, options) {
    const save = boardSave.then(() => store.preference('board', update(store.preferences.board || {}), options));
    boardSave = save.catch(() => {});
    return save;
  }

  async function saveColumnWidth(page, id, width, minimum) {
    savingColumnWidth = true;
    try {
      await saveBoard(config => {
        const widths = { ...columnWidths(page, config), [id]: width };
        const minimums = { ...config.minimums, [page]: { ...config.minimums?.[page], [id]: minimum } };
        if (page === 'iteration') return { ...config, iterationWidths: widths, minimums };
        return page === 'task'
          ? { ...config, widths, minimums, requirementWidths: columnWidths('req', config) }
          : { ...config, requirementWidths: widths, minimums };
      });
    } catch (error) {
      redraw();
      say(problemText(error));
    } finally {
      savingColumnWidth = false;
    }
  }

  const lanePalette = ['blue', 'violet', 'teal', 'amber', 'rose', 'green'];
  const knownLaneTones = new Map(Object.entries({
    todo: 'blue', doing: 'violet', week: 'teal', paused: 'amber', done: 'green',
    plan: 'blue', review: 'violet', develop: 'teal', test: 'amber', release: 'green', closed: 'rose',
  }));

  function board(page, items, { columns = stages, selectedId, addRequirements = false, fixed = false, renderCard = card, addLabel } = {}) {
    boardItems.clear();
    const config = store.preferences.board || {};
    const available = page === 'task' ? taskStatuses() : columns;
    if (page === 'task') {
      const used = new Set(items.map(item => item.fields.status));
      for (const item of store.all('status')) {
        if (item.fields.enabled === false && used.has(item.id)) available.push([item.id, item.fields.title]);
      }
    }
    const picked = fixed ? available.map(([id])=>id) : selectedColumnIds(page, available);
    const order = new Map(available.map(([id], index) => [id, index]));
    const statuses = available.filter(([id]) => picked.includes(id));
    if (!statuses.length) return empty('暂无显示的看板列', button('work-columns', '显示看板列', 'sliders'));
    const widths = columnWidths(page, config);
    const itemsByStatus = new Map(statuses.map(([id]) => [id, []]));
    for (const item of items) itemsByStatus.get(item.fields.status || '')?.push(item);
    // Keep automatic columns sized independently when a neighbor is resized.
    // Iterations use the task board's natural card width, but retain separate custom widths.
    const taskColumnCount = page === 'iteration' ? taskStatuses().filter(([id]) => selectedColumnIds('task').includes(id)).length : 0;
    const widthCount = taskColumnCount || statuses.length;
    const autoWidth = `calc((100% - ${widthCount - 1} * var(--board-gap)) * 1.15 / ${widthCount})`;
    return `<div class="board" data-board="${page}" style="--auto-col-width:${autoWidth}">${statuses.map(([id, label]) => {
      const groupItems = itemsByStatus.get(id);
      const tone = knownLaneTones.get(id) || lanePalette[order.get(id) % lanePalette.length];
      const key = page + ':' + id;
      const limit = Math.min(shown.get(key) || PAGE_SIZE, Math.max(PAGE_SIZE, groupItems.length));
      shown.set(key, limit);
      const count = page === 'task' && store.hasMore ? store.columnTotal(id) ?? groupItems.length : groupItems.length;
      boardItems.set(key, { records: groupItems, selectedId, renderCard });
      const width = Number(widths[id]);
      const columnStyle = Number.isFinite(width) && width > 0 ? ` style="--col-width:${width}px"` : '';
      const minimum = Number(config.minimums?.[page]?.[id]) || 0;
      return `<section class="board-column" data-column="${esc(id)}" data-lane-tone="${tone}"${columnStyle}>
        <header class="board-column-head">
          <h3 title="${esc(label)}">${esc(label)}</h3><span class="count">${count}</span>
          <button type="button" class="board-column-resize" data-action="work-resize:${esc(id)}" data-min-width="${minimum}"
            title="拖动调整列宽" aria-label="调整「${esc(label)}」列宽" aria-keyshortcuts="ArrowLeft ArrowRight"></button>
        </header>
        <div class="column-scroll" data-column-scroll="${esc(key)}" data-remaining="${Math.max(0, count - limit)}">
          ${groupItems.length ? groupItems.slice(0, limit).map(item => renderCard(item, selectedId)).join('') : '<p class="column-empty">暂无卡片</p>'}
          ${count > limit ? button('work-more:' + key, '加载更多卡片', 'down') : ''}
        </div></section>`;
    }).join('')}</div>`;
  }

  function appendColumnCards(column) {
    const key = column?.dataset.columnScroll;
    const items = boardItems.get(key);
    const more = column?.querySelector('[data-action^="work-more:"]');
    if (!items || !more) return;
    const start = shown.get(key) || PAGE_SIZE;
    if (key.startsWith('task:') && store.hasMore && items.records.length <= start) {
      if (more.disabled) return;
      more.disabled = true;
      const id = key.slice(5);
      shown.set(key, start + PAGE_SIZE);
      void store.extendColumn(id, start + PAGE_SIZE).catch(error => {
        more.disabled = false;
        shown.set(key, start);
        say(problemText(error));
      });
      return;
    }
    const end = Math.min(start + PAGE_SIZE, items.records.length);
    const previous = more.previousElementSibling;
    more.insertAdjacentHTML('beforebegin', items.records.slice(start, end).map(item => items.renderCard(item, items.selectedId)).join(''));
    shown.set(key, end);
    const count = key.startsWith('task:') && store.hasMore ? store.columnTotal(key.slice(5)) : undefined;
    const remaining = (count ?? items.records.length) - end;
    column.dataset.remaining = remaining;
    if (document.activeElement === more) previous?.nextElementSibling?.querySelector('.link-button')?.focus({ preventScroll: true });
    if (!remaining) more.remove();
  }

  function pool(view, items) {
    if (!items.length) return Object.keys(filters.reqpool).length
      ? empty('没有匹配的需求', button('work-search', '调整筛选条件', 'filter', { popup: 'dialog', expanded: false }))
      : empty('需求池暂无记录', button('work-add', '新建需求', 'plus', { quiet: true }));
    if (view === 'cards') return `<div class="pool-cards">${items.map(item => card(item)).join('')}</div>`;
    return table(['主题', '项目', '来源', '提出人', '状态', '操作'], items.map(item => {
      const f = item.fields;
      const title = `<button type="button" class="link-button" data-action="work-open:${item.id}">${esc(f.title)}</button>`;
      const project = esc(nameOf(store, f.project));
      return [title, project, esc(f.origin || '—'), esc(f.proposer || '—'), tag('待分配', 'violet'),
        `<div class="actions">${button('work-assign:' + item.id, '分配迭代', 'arrow', { plain: true })}${deleteWorkButton(item)}</div>`];
    }));
  }

  function workList(page, items) {
    if (!items.length) {
      const filtered = Object.keys(filters[page]).length > 0;
      return filtered ? empty('没有匹配的记录', button('work-search', '调整筛选条件', 'filter', { popup: 'dialog', expanded: false })) :
        empty('暂无记录', button('work-add', page === 'task' ? '新建任务' : '新建需求', 'plus', { quiet: true }));
    }
    const task = page === 'task';
    const statuses = task ? taskStatuses() : stages;
    return table(['主题', '状态', '优先级', task ? '项目' : '迭代', '开始日期', '结束日期'], items.map(({ id, fields }) => [
      `<button type="button" class="link-button" data-action="work-open:${esc(id)}" title="${esc(fields.title)}">${esc(fields.title)}</button>`,
      tag(statuses.find(([key]) => key === (fields.status || ''))?.[1] || nameOf(store, fields.status) || '未分类'),
      esc(priorities.find(([key]) => key === fields.priority)?.[1] || '中'),
      esc((task ? nameOf(store, fields.project) : fields.version) || '—'),
      esc(fields.start || '—'), esc(fields.end || '—'),
    ]));
  }

  function render(page) {
    const items = records(page);
    const view = views[page];
    const title = { task: '任务', req: '需求管理', reqpool: '需求池' }[page];
    return `<div class="work-page" data-work-page="${page}">` + head(title, items.length,
      button('work-add', page === 'task' ? '新建任务' : '新建需求', 'plus', { quiet: true })) +
      `<div class="view-toolbar">` +
      optionButtons(optionsFor(page), view, 'work-view', `${title}视图`) +
      `<div class="actions work-actions" role="group" aria-label="视图操作">` +
      button('work-search', '筛选' + title, 'filter', {
        plain: true, popup: 'dialog', expanded: false, pressed: !!Object.keys(filters[page]).length,
      }) +
      (page !== 'reqpool' ? button('work-columns', '显示看板列', 'sliders', {
        plain: true, disabled: view !== 'board',
      }) : '') +
      `</div></div><div class="work-body"><div class="work-view" data-work-view="${view}">` +
      (view === 'board' ? board(page, items) : view === 'calendar' ? calendars[page].render(page === 'task' ? [...items, ...calendarRequirements()] : items) :
        view === 'gantt' ? gantt(items, store, groups[page], page === 'task', timelineDates[page]) : page === 'reqpool' ? pool(view, items) : workList(page, items)) +
      '</div><aside class="work-inspector" id="work-inspector" aria-labelledby="work-inspector-heading" hidden></aside></div></div>';
  }

  function calendarRequirements() {
    const fields = definitions('task');
    return store.all('requirement').filter(record => record.fields.version && matches(record, fields, filters.task));
  }

  function open(id, origin, options) {
    const record = store.get(id);
    if (!record) return;
    if (record.fields?._slimDescription) {
      void store.hydrate(id).then(full => {
        if (full) editWork(store, { kind: full.kind, record: full, origin, onOpen: open, ...options });
      });
      return;
    }
    editWork(store, { kind: record.kind, record, origin, onOpen: open, ...options });
  }

  function inspectorSelect(record, property, label, options, current) {
    return `<div class="inspector-property inspector-select"><span>${label}</span>
      ${select(label, `inspector-${property}`, current, options, `data-work-property="${property}" data-record="${esc(record.id)}"`)}</div>`;
  }

  function renderInspector(workPage) {
    const page = workPage.dataset.workPage;
    const panel = workPage.querySelector('.work-inspector');
    const record = store.get(inspected.get(page));
    if (!record) inspected.delete(page);
    panel.hidden = !record;
    for (const control of workPage.querySelectorAll('button[data-action^="work-open:"]')) {
      const active = control.dataset.action === 'work-open:' + record?.id;
      control.setAttribute('aria-controls', panel.id);
      control.setAttribute('aria-expanded', String(active));
      control.closest('.work-card')?.toggleAttribute('data-inspected', active);
    }
    if (!record) { panel.replaceChildren(); return; }
    const f = record.fields;
    const task = record.kind === 'task';
    const kind = task ? '任务' : '需求';
    const statuses = task ? taskStatuses() : stages;
    const current = f.status || '';
    const statusChoices = statuses.some(([value]) => value === current) ? statuses :
      [...statuses, [current, nameOf(store, current) || '未分类', task]];
    const properties = [['项目', nameOf(store, f.project)], ['分类', nameOf(store, f.category)],
      ['开始日期', f.start], ['结束日期', f.end]];
    if (!task && f.version) properties.push(['版本 / 迭代', f.version]);
    if (!task && f.proposer) properties.push(['提出人', f.proposer]);
    const notes = detailText(f.description);
    panel.innerHTML = `<header class="inspector-heading"><h2 id="work-inspector-heading">${kind}详情</h2>
      <div class="actions">${button('work-edit:' + record.id, '编辑' + kind, 'edit', { plain: true })}
      ${button('work-close-inspector', '收起详情', 'close', { plain: true })}</div></header>
      <div class="inspector-body"><h3>${esc(f.title)}</h3>
        <div class="inspector-properties">
          ${task || f.version ? inspectorSelect(record, 'status', '状态', statusChoices, current) :
            '<div class="inspector-property"><span>状态</span><span>待分配</span></div>'}
          ${inspectorSelect(record, 'priority', '优先级', priorities, f.priority || 'medium')}
          ${properties.map(([label, value]) => `<div class="inspector-property"><span>${label}</span>
            <span>${esc(value || '—')}</span></div>`).join('')}
        </div>
        <section class="inspector-section"><h4>说明</h4><p>${esc(notes || '暂无说明')}</p></section>
        ${record.files.length ? `<section class="inspector-section"><h4>附件 · ${record.files.length}</h4>
          <ul>${record.files.map(file => `<li>${esc(file.name)}</li>`).join('')}</ul></section>` : ''}
      </div>`;
  }

  function closeInspector() {
    const workPage = document.querySelector('.work-page');
    if (!workPage || !inspected.has(workPage.dataset.workPage)) return false;
    const id = inspected.get(workPage.dataset.workPage);
    inspected.delete(workPage.dataset.workPage);
    renderInspector(workPage);
    (workPage.querySelector(`button[data-action="work-open:${CSS.escape(id)}"]`) ||
      workPage.querySelector('[data-action="work-add"]')).focus({ preventScroll: true });
    return true;
  }

  async function changeProperty(control) {
    const { record: id, workProperty: key } = control.dataset;
    const item = store.get(id);
    if (!item || moving.has(id)) return;
    const value = control.value;
    const next = key === 'status' ? stageFor(item.kind, value, today(), item.fields) : { ...item.fields, priority: value };
    moving.add(id);
    control.closest('.inspector-properties').setAttribute('aria-busy', 'true');
    for (const field of control.closest('.inspector-properties').querySelectorAll('select')) field.disabled = true;
    try { await store.save(item.kind, next, id); }
    finally {
      moving.delete(id);
      const workPage = document.querySelector('.work-page');
      if (workPage && inspected.get(workPage.dataset.workPage) === id &&
        workPage.querySelector('.inspector-properties[aria-busy]')) {
        renderInspector(workPage);
      }
    }
  }

  function configureColumns(page, requirementStatuses = stages, origin) {
    const statuses = page === 'task' ? taskStatuses() : requirementStatuses;
    const columns = selectedColumnIds(page, statuses);
    const preference = page === 'task' ? 'columns' : 'requirementColumns';
    openFilter(origin, '显示看板列', [
      { key: 'visibleColumns', label: '看板列', choices: statuses, multiple: true, checkboxes: true },
    ], { visibleColumns: columns }, ({ visibleColumns = [] }) =>
      saveBoard(config => ({ ...config, [preference]: visibleColumns }), { refresh: false }), {
        saveLabel: '保存配置',
        afterSave() { redraw(); say('已保存看板列配置'); },
      });
  }

  function calendarScroll(root, restore = false) {
    const split = root.querySelector('[data-calendar-mode]');
    if (!split) return;
    const key = split.closest('[data-work-page]').dataset.workPage + ':' + split.dataset.calendarMode;
    for (const [index, area] of [...split.querySelectorAll('.time-calendar, .time-head, .time-scroll, .month, .agenda')].entries()) {
      const position = `${key}:${index}`;
      if (restore) area.scrollTo(...(scroll.get(position) || [0, 0]));
      else scroll.set(position, [area.scrollLeft, area.scrollTop]);
    }
  }

  async function saveCalendarSlot(id, origin, next) {
    const record = store.get(id);
    if (record?.kind !== 'task' || moving.has(id)) return;
    const fields = { ...record.fields };
    const offset = daysBetween(origin, next.day);
    const slot = offset ? {} : { ...fields.calendarSlot };
    for (const key of ['start', 'end']) {
      if (!offset || !fields[key]) continue;
      const date = shiftDay(toDate(fields[key]), offset);
      if (!(date.getFullYear() >= 1 && date.getFullYear() <= 9999)) {
        say('移动后的日期超出有效范围');
        return;
      }
      fields[key] = today(date);
    }
    fields.calendarSlot = { ...slot, start: next.start, end: next.end };
    if (next.lane !== undefined) Object.assign(fields.calendarSlot, { lane: next.lane, placedAt: Date.now() });
    moving.add(id);
    try {
      await store.save('task', fields, id);
      if (document.activeElement.closest('[data-calendar-task]')?.dataset.calendarTask === id) {
        document.querySelector(`[data-day="${next.day}"] [data-calendar-task="${CSS.escape(id)}"] .event-title`)?.focus({ preventScroll: true });
      }
      say(`已更新排期 · ${next.day} ${timeText(next.start, next.end)}`);
    } catch (error) { say(problemText(error)); }
    finally { moving.delete(id); }
  }

  function capture(root) {
    cancelDrag?.();
    cancelDrag = null;
    boardItems.clear();
    for (const calendar of Object.values(calendars)) calendar.disconnect();
    calendarScroll(root);
    const timeline = root.querySelector('.gantt');
    timelineScroll = timeline ? [timeline.scrollLeft, timeline.scrollTop] : [0, 0];
    const board = root.querySelector('[data-board]');
    if (!board) return;
    scroll.set(board.dataset.board, board.scrollLeft);
    for (const col of board.querySelectorAll('[data-column-scroll]')) scroll.set(col.dataset.columnScroll, col.scrollTop);
  }

  function connect(root, { inspector = true, calendarOnly = false, onBoardMove } = {}) {
    const workPage = root.querySelector('.work-page');
    if (workPage && inspector) renderInspector(workPage);
    calendarScroll(root, true);
    const calendar = root.querySelector('[data-work-page="task"] .time-calendar');
    if (calendar) {
      calendar.addEventListener('wheel', event => {
        if (!event.shiftKey || event.ctrlKey || event.defaultPrevented || !event.cancelable) return;
        const deltaMode = event.deltaMode;
        let distance = event.deltaX || event.deltaY;
        if (!distance || calendar.scrollWidth <= calendar.clientWidth) return;
        if (deltaMode === WheelEvent.DOM_DELTA_LINE) distance *= 16;
        if (deltaMode === WheelEvent.DOM_DELTA_PAGE) distance *= calendar.clientWidth;
        event.preventDefault();
        calendar.scrollLeft += distance;
      }, { passive: false });
      const virtual = calendars[calendar.closest('[data-work-page]').dataset.workPage].connectWindow(calendar);
      const disableDrag = calendar.querySelector('[data-calendar-task]') || virtual
        ? connectCalendar(calendar, id => !moving.has(id), saveCalendarSlot, virtual) : undefined;
      cancelDrag = () => { disableDrag?.(); virtual?.dispose(); };
      return;
    }
    if (calendarOnly) return;
    const timeline = root.querySelector('.gantt');
    if (timeline) {
      timeline.scrollTo(...timelineScroll);
      cancelDrag = connectGantt(timeline, () => scheduling, async (id, days) => {
        scheduling = true;
        const origin = store.requestedScope;
        try {
          const changed = await call('move_schedule', { id, days });
          await store.loadIfActive(origin);
          say(changed > 1 ? `已调整 ${changed} 项排期` : changed ? '已更新排期' : '排期受前置依赖限制');
        } catch (error) { say(problemText(error)); }
        finally { scheduling = false; }
      });
    }
    const board = root.querySelector('[data-board]');
    if (!board) return;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let drag;
    let targetColumn;
    let scrollFrame = 0;

    function columnAt(x, y) {
      const column = document.elementFromPoint(x, y)?.closest('[data-column]');
      return board.contains(column) && column !== drag.card.closest('[data-column]') ? column : null;
    }

    function highlight(target) {
      if (target === targetColumn) return;
      targetColumn?.classList.remove('drop-target');
      targetColumn = target;
      targetColumn?.classList.add('drop-target');
    }

    function scrollBoard() {
      scrollFrame = 0;
      const { x, y } = drag;
      const { left, right, top, bottom } = board.getBoundingClientRect();
      if (x < left || x >= right || y < top || y >= bottom) return;
      const edge = 48;
      const speed = (Math.max(0, edge - (right - x)) - Math.max(0, edge - (x - left))) / 3;
      const before = board.scrollLeft;
      board.scrollLeft += speed;
      if (before === board.scrollLeft) return;
      highlight(columnAt(x, y));
      scrollFrame = requestAnimationFrame(scrollBoard);
    }

    function endDrag() {
      highlight(null);
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      drag?.abort?.abort();
      drag?.preview?.remove();
      drag?.card.classList.remove('dragging');
      drag = null;
    }

    const cancelResize = connectBoardResize(board, () => !!drag || savingColumnWidth,
      (id, width, minimum) => saveColumnWidth(board.dataset.board, id, width, minimum));
    cancelDrag = () => { listeners.abort(); endDrag(); cancelResize(); };
    board.scrollLeft = scroll.get(board.dataset.board) || 0;
    for (const col of board.querySelectorAll('[data-column-scroll]')) {
      col.scrollTop = scroll.get(col.dataset.columnScroll) || 0;
      col.addEventListener('scroll', () => {
        if (!drag?.preview && !board.classList.contains('resizing-columns') && Number(col.dataset.remaining) && col.scrollTop > 0 && col.scrollHeight - col.clientHeight - col.scrollTop < 96) {
          appendColumnCards(col);
        }
      }, { ...options, passive: true });
    }
    board.addEventListener('pointerdown', event => {
      if (drag || board.classList.contains('resizing-columns') || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return;
      const card = event.target.closest('[data-movable]');
      if (!card || moving.has(card.dataset.dragId) || event.target.closest('.iteration-members-panel, summary, button:not(.link-button, .board-card)')) return;
      drag = { card, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
    }, options);
    board.addEventListener('pointerleave', () => {
      if (drag && !drag.preview) endDrag();
    }, options);
    board.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.pointerId) return;
      if (!(event.buttons & 1)) return endDrag();
      const x = event.clientX;
      const y = event.clientY;
      if (!drag.preview) {
        if (Math.hypot(x - drag.startX, y - drag.startY) < 5) return;
        board.setPointerCapture(event.pointerId);
        const bounds = drag.card.getBoundingClientRect();
        const preview = drag.card.cloneNode(true);
        preview.classList.add('drag-preview');
        preview.removeAttribute('data-drag-id');
        preview.removeAttribute('data-movable');
        preview.setAttribute('aria-hidden', 'true');
        preview.inert = true;
        preview.style.width = `${bounds.width}px`;
        root.append(preview);
        drag.card.classList.add('dragging');
        const abort = new AbortController();
        window.addEventListener('blur', endDrag, { signal: abort.signal });
        window.addEventListener('keydown', event => {
          if (event.key === 'Escape') endDrag();
        }, { signal: abort.signal });
        Object.assign(drag, { preview, abort, offsetX: drag.startX - bounds.left, offsetY: drag.startY - bounds.top });
      }
      drag.x = x;
      drag.y = y;
      drag.preview.style.transform = `translate3d(${x - drag.offsetX}px, ${y - drag.offsetY}px, 0)`;
      highlight(columnAt(x, y));
      if (!scrollFrame) scrollFrame = requestAnimationFrame(scrollBoard);
    }, options);
    board.addEventListener('lostpointercapture', event => {
      if (event.pointerId === drag?.pointerId) endDrag();
    }, options);
    board.addEventListener('pointercancel', event => {
      if (event.pointerId === drag?.pointerId) endDrag();
    }, options);
    board.addEventListener('pointerup', event => {
      if (event.pointerId !== drag?.pointerId) return;
      const column = drag.preview && columnAt(event.clientX, event.clientY);
      const id = drag.card.dataset.dragId;
      endDrag();
      if (!column) return;
      if (onBoardMove) {
        moving.add(id);
        void Promise.resolve().then(() => onBoardMove(id, column.dataset.column, column.querySelector('.board-column-head button')))
          .catch(error => say(problemText(error))).finally(() => moving.delete(id));
        return;
      }
      const item = store.get(id);
      if (!item || (item.fields.status || '') === column.dataset.column) return;
      if (item.kind === 'task' && store.get(column.dataset.column)?.fields.enabled === false) return;
      const next = stageFor(item.kind, column.dataset.column, today(), item.fields);
      moving.add(id);
      void store.save(item.kind, next, id).catch(error => say(problemText(error))).finally(() => moving.delete(id));
    }, options);
  }

  return {
    render, open, capture, connect, closeInspector, changeProperty, definitions, taskStatuses,
    calendarRange(page = 'task') { return calendars[page]?.visibleRange(); },
    taskStatuses, selectedColumnIds,
    setTaskColumns: columns => saveBoard(config => ({ ...config, columns }), { refresh: false }),
    configureColumns, columnWidths, renderCard: card, renderBoard: board, renderCalendar(page, items) { return calendars[page].render(items); },
    calendarAction(page, key, value, origin) { return calendars[page].action(key, value, origin); },
    createTask(origin) { editWork(store, { kind: 'task', origin, onOpen: open }); },
    async action(key, value, page, origin) {
      if (key.startsWith('cal-') && views[page] === 'calendar') return calendars[page].action(key, value, origin);
      if (key === 'work-view') {
        if (value !== views[page] && optionsFor(page).some(([id]) => id === value)) { views[page] = value; redraw(); }
      }
      if (key === 'work-calendar') { views.task = 'calendar'; navigate('task'); }
      if (key === 'work-group') {
        const choices = [['status', '按状态'], ['project', '按项目'], page === 'task' ? ['category', '按分类'] : ['version', '按版本']];
        return openFilter(origin, '甘特图分组', [{ key: 'group', label: '分组方式', emptyLabel: '不分组', choices }],
          { group: groups[page] === 'none' ? '' : groups[page] }, next => { groups[page] = next.group || 'none'; redraw(); });
      }
      if (key === 'work-search') openFilter(origin, '筛选条件', definitions(page), filters[page], next => {
        filters[page] = next;
        timelineDates[page] = {};
        redraw();
      });
      if (key === 'work-add') {
        const kind = kindOf(page);
        if (kind === 'requirement' && !store.all('project').some(item => item.fields.enabled !== false)) {
          navigate('basic');
          say('请先在字典中创建或启用项目');
          return;
        }
        const start = views[page] === 'calendar' ? calendars[page].selected : undefined;
        editWork(store, { kind, status: value, start, origin, onOpen: open });
      }
      if (key === 'work-open') {
        const workPage = origin?.closest('.work-page');
        if (!workPage) return open(value, origin);
        inspected.set(page, value);
        renderInspector(workPage);
      }
      if (key === 'work-edit') open(value, origin);
      if (key === 'work-close-inspector') closeInspector();
      if (key === 'work-delete' && store.get(value)) deleteWork(store, store.get(value));
      if (key === 'work-assign') assignIteration(store, store.get(value));
      if (key === 'work-columns' && views[page] === 'board') configureColumns(page, undefined, origin);
      if (key === 'work-more') appendColumnCards(origin?.closest('[data-column-scroll]'));
      if (key === 'work-convert') {
        const origin = store.requestedScope;
        const id = await call('convert_requirement', { id: value });
        await store.loadIfActive(origin);
        if (store.requestedScope === origin) open(id);
      }
      if (key === 'work-complete') {
        const item = store.get(value);
        if (!isDone(item) && !activeStatuses(store).some(status => status.id === 'done')) {
          throw new Error('请先在字典启用「已完成」状态');
        }
        await store.save('task', { ...item.fields, status: isDone(item) ? defaultStatus(store) : 'done' }, value);
      }
    },
  };
}
