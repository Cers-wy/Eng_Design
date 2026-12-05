import './styles/prototype-integration.css';
import legacyApp from './styles/app.css?raw';
import legacyWork from './styles/work.css?raw';
import legacyInvoices from './styles/invoices.css?raw';
import legacyPickers from './styles/pickers.css?raw';
import './styles/popovers.css';
import './styles/tools.css';
import { call } from './core/api.js';
import { createStore } from './core/store.js';
import { closeFilter, matches, openFilter } from './core/forms.js';
import { installPickers } from './core/pickers.js';
import { paginate, paginationControls } from './core/pagination.js';
import { button, checkbox, esc, field, icon, openModal, problemText, say, select, today, toDate } from './core/ui.js';
import { ledger, invoiceFilters } from './invoices/ledger.js';
import { about, getMode, settingsWorkspace } from './settings.js';
import { toolsWorkspace } from './tools.js';
import { trendPath } from './work/trend-path.js';
import { basicSettings } from './work/basic.js';
import { assignIteration, deleteWork, editWork } from './work/editor.js';
import { connectGantt } from './work/gantt.js';
import { daysBetween, defaultStatus, isDone, nameOf, priorities, shiftDay, stageFor, stages } from './work/model.js';
import { workWorkspace } from './work/workspace.js';
import { invoiceStatuses } from './invoices/invoice-fields.js';
import { describeRecord, statusLabel, unclassified } from './prototype-records.js';

const pages = { tasks: 'task', 'req-pool': 'reqpool', requirements: 'req' };
const savedViews = { tasks: 'taskView', requirements: 'requirementView' };
const ganttSettingsKeys = { task: 'taskGanttSettings', req: 'requirementGanttSettings' };
const defaultGanttGroup = { task: 'project', req: 'version' };
const ganttChoices = type => [['', '不分组'], ['status', '按状态'], ['project', '按项目'],
  type === 'task' ? ['category', '按分类'] : ['version', '按迭代']];
const savedFilters = { 'req-pool': 'reqPoolFilters', tasks: 'taskFilters', requirements: 'requirementFilters', invoices: 'invoiceFilters' };
const toolPages = [['basic', '基础设置', 'basic-settings'], ['tools', '拓展工具', 'tools'], ['settings', '设置', 'settings']];
const labelId = id => String(id).slice(0, 8);
const innerScroller = '.board-view, .gantt-scroller, .invoice-table-scroll';

export function bindAlmanac(ui) {
  const { state, els, modules, icons, colors, renderAll, renderDetailDrawer, renderOverviewVisibility, navigateTo, openMenu, hideTooltip } = ui;
  const filters = new Map();
  let filterSave = Promise.resolve();
  const pendingViews = new Map();
  let viewSave = Promise.resolve();
  const screenScheme = matchMedia('(prefers-color-scheme: dark)');
  let temporaryTheme;
  let themeModeSave = Promise.resolve();
  const narrowWorkspace = matchMedia('(max-width: 960px)');
  const compactSidebar = matchMedia('(max-width: 680px)');
  const overviewModes = { narrow: false, wide: true };
  let ready = false;
  let error;
  let ganttDisconnect;
  let scheduling = false;
  let hydrated = false;
  let previousLocation = '';
  const positions = new Map();
  const listPages = new Map();
  let renderedPage;
  const inspectorGroups = new Map();
  let defaultOrigin;
  const store = createStore(() => {
    for (const [key, page] of [['tasks', 'tasks'], ['reqPool', 'req-pool'], ['requirements', 'requirements'], ['invoices', 'invoices']]) {
      state[key] = records(page).map(record => describeRecord(store, record));
    }
    ready = true;
    error = undefined;
    renderAll();
  });
  const invoices = ledger(store, renderAll, updateInvoiceProgress);
  const basic = basicSettings(store, renderAll);
  const settings = settingsWorkspace(store, renderAll);
  const tools = toolsWorkspace(renderAll, {
    navigateTool: key => navigateTo('tools', true, 'tool:' + key),
  });
  const work = workWorkspace(store, renderAll, page => go(page === 'basic' ? page : 'tasks', page === 'task' ? 'calendar' : undefined));
  const modulesForTools = { basic, settings, tools };

  const locationRight = document.querySelector('.location-right');
  locationRight.insertAdjacentHTML('beforeend', button('toggle-temporary-theme', '临时深色模式', 'sun', {
    plain: true, quiet: true, pressed: false,
  }));
  const themeToggle = locationRight.querySelector('[data-action="toggle-temporary-theme"]');
  themeToggle.dataset.tooltipPos = 'bottom';
  const themeIcons = { light: icon('sun', 'ico'), dark: icon('moon', 'ico') };

  const viewTools = document.getElementById('view-tools');
  viewTools.insertAdjacentHTML('beforeend', action('almanac-gantt-options', '甘特图分组与日期', 'calendar') +
    `<div class="invoice-toolbar-actions" role="group" aria-label="发票批量操作" hidden>
      ${action('invoice-recognize', '识别选中发票', 'scan')}
      ${action('invoice-delete', '删除选中发票', 'trash')}
      ${action('invoice-print', '合并打印 / 导出 PDF', 'print')}
    </div>`);
  const ganttOptionsButton = viewTools.querySelector('[data-action="almanac-gantt-options"]');
  const invoiceActions = viewTools.querySelector('.invoice-toolbar-actions');
  const selectedActions = invoiceActions.querySelectorAll('[data-action="invoice-recognize"], [data-action="invoice-delete"]');

  for (const [key, title, glyph] of toolPages) {
    icons[glyph] = icon(glyph, 'ico');
    modules[key] = { title, subtitle: 'Almanac', icon: glyph, createLabel: key === 'basic' ? '新增基础资料' : '快速新建',
      views: [{ id: 'overview', label: title, icon: glyph }] };
  }
  icons.calendar ||= icon('calendar', 'ico');
  icons.cards = icon('cards', 'ico');
  modules.tasks.views.push({ id: 'calendar', label: '日历视图', icon: 'calendar' });
  modules.requirements.views.push({ id: 'calendar', label: '日历视图', icon: 'calendar' });
  modules['req-pool'].views.push({ id: 'cards', label: '卡片视图', icon: 'cards' });
  modules.invoices.createLabel = '导入发票';
  Object.assign(colors, { 待识别: '#8d8d91', 识别中: '#6268d7', 已识别: '#48a66e', 失败: '#db5460',
    策划: '#8d8d91', 评审: '#2e9cab', 开发: '#d8ab14', 测试: '#36b5c4', 上线: '#6268d7', 完成: '#48a66e', 关闭: '#8d8d91' });

  const legacyStyles = document.createElement('style');
  legacyStyles.textContent = `@scope (.almanac-view, #modal.almanac-dialog, .picker, .filter-popover) {
    ${[legacyApp, legacyWork, legacyInvoices, legacyPickers].join('\n')}
  }`;
  document.head.append(legacyStyles);
  installPickers();

  for (const item of els.sidebarNav.querySelectorAll('[data-nav]')) {
    item.setAttribute('aria-label', item.querySelector('.nav-label').textContent);
    item.querySelector('svg')?.setAttribute('aria-hidden', 'true');
  }
  const managementNav = document.createElement('details');
  managementNav.className = 'nav-group';
  managementNav.open = true;
  const navItem = ([page, label, glyph]) => `<button type="button" class="nav-item"
      data-nav="${page}" aria-label="${label}" data-tooltip="${label}" data-tooltip-pos="right">
      ${icons[glyph]}<span class="nav-label">${label}</span></button>`;
  managementNav.innerHTML = `<summary aria-label="管理"><span class="nav-group-title">管理</span>${icons.chevDown}</summary>
    <div class="nav-group-items">${toolPages.slice(0, -1).map(navItem).join('')}</div>`;
  const navItems = document.createElement('div');
  navItems.className = 'sidebar-nav-items';
  navItems.append(...els.sidebarNav.children, managementNav);
  els.sidebarNav.append(navItems);
  els.sidebarNav.insertAdjacentHTML('beforeend', `<div class="sidebar-settings">${navItem(toolPages.at(-1))}</div>`);
  const sidebarToggle = document.querySelector('[data-action="toggle-sidebar"]');
  let sidebarPersisted = false;
  let sidebarSave = Promise.resolve();

  function run(operation) {
    try { void Promise.resolve(operation()).catch(problem => say(problemText(problem))); }
    catch (problem) { say(problemText(problem)); }
  }

  function load() {
    void store.load().catch(problem => { error = problemText(problem); renderAll(); });
  }

  function go(page, view, selected) {
    navigateTo(page, true, view);
    if (selected) state.selected = selected;
    if (selected) renderAll();
  }

  function preferredView(page) {
    const key = savedViews[page];
    if (!key) return;
    const view = pendingViews.get(page)?.view ?? store.preferences[key];
    return modules[page].views.some(item => item.id === view) ? view : undefined;
  }

  function rememberView(page, view) {
    const key = savedViews[page];
    if (!key || preferredView(page) === view) return;
    const pending = { view };
    pendingViews.set(page, pending);
    const save = viewSave.then(() => store.preference(key, view, { refresh: false }));
    viewSave = save.catch(problem => say(problemText(problem)));
    void viewSave.finally(() => {
      if (pendingViews.get(page) === pending) pendingViews.delete(page);
    });
  }

  function records(page) {
    const kind = page === 'tasks' ? 'task' : page === 'invoices' ? 'invoice' : 'requirement';
    const records = store.all(kind).filter(record => kind !== 'requirement' || Boolean(record.fields.version) === (page === 'requirements'));
    return kind === 'invoice' ? records.reverse() : records;
  }

  function filterDefinitions(page) {
    if (page === 'invoices') return invoiceFilters.map(definition => definition.choices ?
      { ...definition, multiple: true } :
      definition);
    const type = pages[page];
    if (!type) return [];
    const definitions = work.definitions(type);
    if (type === 'reqpool') return definitions.map(definition => definition.choices ? { ...definition, multiple: true } : definition);
    if (!savedFilters[page]) return definitions;
    const statusChoices = statuses(type).filter(([id]) => !id || type === 'req' || nameOf(store, id));
    const statusIds = new Set(statusChoices.map(([id]) => id));
    return definitions.map(definition => {
      if (!definition.choices) return definition;
      if (definition.key !== 'status') return { ...definition, multiple: true };
      return { ...definition, choices: statusChoices, multiple: true,
        test: ({ fields }, value) => (statusIds.has(fields.status) ? fields.status : '') === value };
    });
  }

  function activeFilters(page, definitions = filterDefinitions(page)) {
    const preference = savedFilters[page];
    if (!preference) return filters.get(page) || {};
    const saved = store.preferences[preference] || {};
    return Object.fromEntries(definitions.flatMap(({ key, choices, multiple }) => {
      const value = saved[key];
      if (!multiple) return typeof value === 'string' && value ? [[key, value]] : [];
      const available = new Set(choices.map(([id]) => id));
      const selected = (Array.isArray(value) ? value : [value]).filter(id => available.has(id));
      return selected.length ? [[key, selected]] : [];
    }));
  }

  function filtered(page) {
    const definitions = filterDefinitions(page);
    const active = activeFilters(page, definitions);
    return records(page).filter(record => matches(record, definitions, active));
  }

  function statuses(type) {
    if (type === 'req') {
      const missing = store.all('requirement').some(item => item.fields.version && statusLabel(store, item) === unclassified);
      return missing ? [...stages, ['', unclassified]] : stages;
    }
    const active = new Map(work.taskStatuses());
    for (const record of store.all('task')) {
      const id = record.fields.status || '';
      if (!active.has(id)) active.set(id, statusLabel(store, record));
    }
    return [...active];
  }

  function preferredTheme() {
    const mode = getMode(store.preferences);
    return mode === 'system' ? (screenScheme.matches ? 'dark' : 'light') : mode;
  }

  function applyTheme() {
    const current = temporaryTheme ?? preferredTheme();
    const dark = current === 'dark';
    document.documentElement.classList.toggle('almanac-light', !dark);
    if (themeToggle.dataset.theme !== current) {
      themeToggle.innerHTML = themeIcons[current];
      themeToggle.dataset.theme = current;
      themeToggle.setAttribute('aria-pressed', String(dark));
      themeToggle.dataset.tooltip = dark ? '临时切换为浅色' : '临时切换为深色';
    }
  }

  function beforeRender() {
    els.workspaceBody.classList.remove('overview-motion');
    renderedPage = undefined;
    const location = state.activeNav + ':' + state.activeView;
    const pageChanged = previousLocation.split(':')[0] !== state.activeNav;
    if (previousLocation) {
      const canvas = els.mainCanvas;
      const scroll = canvas.querySelector(innerScroller);
      positions.set(previousLocation, { main: [canvas.scrollLeft, canvas.scrollTop], inner: scroll && [scroll.scrollLeft, scroll.scrollTop] });
      work.capture(canvas);
    }
    previousLocation = location;
    tools.setToolRoute(state.activeNav === 'tools' && state.activeView.startsWith('tool:')
      ? state.activeView.slice(5) : undefined);
    ganttDisconnect?.();
    ganttDisconnect = undefined;
    closeFilter();
    applyTheme();
    if (ready && !hydrated) {
      sidebarPersisted = Boolean(store.preferences.collapsed);
      hydrated = true;
    }
    state.sidebarCollapsed = compactSidebar.matches || sidebarPersisted;
    state.inspectorOpen = overviewModes[narrowWorkspace.matches ? 'narrow' : 'wide'];
    if (pageChanged) {
      const item = [...els.sidebarNav.querySelectorAll('[data-nav]')].find(button => button.dataset.nav === state.activeNav);
      const group = item?.closest('details');
      if (group) group.open = true;
    }

    if (state.selected && !store.get(state.selected.id)) state.selected = null;
  }

  function renderExtra() {
    const { activeNav: page, activeView: view } = state;
    const canvas = els.mainCanvas;
    canvas.classList.remove('almanac-view');
    canvas.classList.toggle('json-canvas', ready && page === 'tools');
    canvas.removeAttribute('data-work-page');
    if (!ready) {
      canvas.innerHTML = `<div class="slot-page"><p role="status">${esc(error || '正在读取本地数据…')}</p>
        ${error ? action('almanac-retry', '重新读取', 'reset') : ''}</div>`;
      return true;
    }
    if (modulesForTools[page]) {
      canvas.classList.add('almanac-view');
      if (page === 'tools') {
        const focused = canvas.contains(document.activeElement) && document.activeElement.matches('.cm-content');
        canvas.innerHTML = tools.render();
        tools.connect(canvas, focused);
      } else {
        canvas.innerHTML = `<div class="slot-page settings-page-shell">${modulesForTools[page].render()}</div>`;
        if (page === 'settings') settings.connect(canvas);
      }
      return true;
    }
    if (view === 'board' && (page === 'tasks' || page === 'requirements')) {
      canvas.classList.add('almanac-view');
      const type = pages[page];
      const items = filtered(page).filter(item => state.filterValue === '全部' || statusLabel(store, item) === state.filterValue);
      canvas.innerHTML = `<div class="board-host">${work.renderBoard(type, items, {
        columns: type === 'req' ? statuses(type) : undefined,
        selectedId: state.selected?.id,
        addRequirements: true,
      })}</div>`;
      return true;
    }
    if (view === 'calendar' && pages[page]) {
      canvas.classList.add('almanac-view');
      canvas.dataset.workPage = pages[page];
      const items = filtered(page);
      if (page === 'tasks') {
        const definitions = work.definitions('task');
        const active = activeFilters(page);
        items.push(...records('requirements').filter(item => matches(item, definitions, active)));
      }
      canvas.innerHTML = `<div class="calendar-host">${work.renderCalendar(pages[page], items)}</div>`;
      return true;
    }
    if (page === 'req-pool' && view === 'cards') {
      canvas.classList.add('almanac-view');
      const items = filtered(page).filter(item => state.filterValue === '全部' || statusLabel(store, item) === state.filterValue);
      canvas.innerHTML = `<section class="pool-card-view"><header class="board-col-head">
        <span>需求池</span><span class="list-group-count">${items.length}</span>
        ${action('create-pool', '录入需求池', 'plus', 'add-inline quiet-action')}</header>
        <div class="pool-card-grid">${pageRows(items).map(item => work.renderCard(item, state.selected?.id)).join('')}</div></section>`;
      return true;
    }
    return false;
  }

  function action(key, label, glyph, className = '') {
    return `<button type="button" class="icon-btn ${className}" data-action="${esc(key)}" aria-label="${esc(label)}" data-tooltip="${esc(label)}">${icon(glyph, 'ico')}</button>`;
  }

  function ganttSettings(type) {
    const saved = store.preferences[ganttSettingsKeys[type]];
    const group = ganttChoices(type).some(([value]) => value === saved?.group) ? saved.group : defaultGanttGroup[type];
    const date = saved?.date;
    return { group, date: /^\d{4}-\d{2}-\d{2}$/.test(date) && today(toDate(date)) === date ? date : '' };
  }

  function timeline(items, type) {
    const now = today();
    const scope = type === 'task' ? state.tasks : state.requirements;
    const range = (scope.length ? scope : items).flatMap(item => [item.startDate, item.endDate]).filter(Boolean).sort();
    const { date } = ganttSettings(type);
    const anchor = date || range.at(0) || now;
    const first = shiftDay(toDate(anchor), -6);
    const start = first.getFullYear() > 0 ? today(first) : '0001-01-01';
    const through = date || range.at(-1) || now;
    return { start, today: now, days: Math.min(120, daysBetween(start, '9999-12-31') + 1, Math.max(26, daysBetween(start, through) + 7)) };
  }

  function groupTimeline(items, type) {
    const { group: by } = ganttSettings(type);
    if (!by) return items;
    const buckets = new Map();
    for (const item of items) {
      const fields = store.get(item.id).fields;
      const label = by === 'status' ? item.status : by === 'version' ? item.release :
        nameOf(store, fields[by]) || unclassified;
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push(item);
    }
    return [...buckets].flatMap(([label, entries]) => [{
      group: true,
      markup: `<div class="list-group-header gantt-section"><div class="gantt-section-label">
        <span class="dot" aria-hidden="true"></span><span class="gantt-section-name" title="${esc(label)}">${esc(label)}</span>
        <span class="list-group-count">${entries.length}</span></div></div>`,
    }, ...entries]);
  }

  function summary() {
    const count = (page, keys) => keys.map(key => [key,
      records(page).filter(record => statusLabel(store, record) === key).length, colors[key] || '#8d8d91']);
    return {
      tasks: count('tasks', statuses('task').map(([, label]) => label)),
      reqs: [['需求池待分配', records('req-pool').length, '#36b5c4'], ...count('requirements', stages.map(([, label]) => label))],
      invoices: count('invoices', invoiceStatuses.filter(value => value !== '识别中')),
    };
  }

  function pagePane() {
    const selected = state.selected && store.get(state.selected.id);
    if (!selected) return;
    const header = els.detailDrawer.querySelector('.drawer-head-actions');
    if (!header) return;
    const id = selected.id;
    const completion = selected.kind === 'task' ?
      action(`work-complete:${id}`, isDone(selected) ? '恢复为待办' : '标记完成', 'check-circle') : '';
    const markup = action(`almanac-edit:${id}`, '编辑详情', 'edit') + completion +
      (selected.kind === 'requirement' && selected.fields.version ? action(`almanac-convert:${id}`, '转为任务或查看关联任务', 'arrow') : '') +
      action(`almanac-delete:${id}`, '删除记录', 'trash');
    header.insertAdjacentHTML('afterbegin', markup);
    const key = els.detailDrawer.querySelector('.drawer-head-left .issue-id');
    if (key) {
      key.textContent = labelId(id);
      key.title = id;
    }
  }

  function bindTimeline(scroller) {
    scroller.style.setProperty('--gantt-label-width', '270px');
    const barAnchors = new Map();
    const type = state.activeNav === 'tasks' ? 'task' : 'req';
    const items = type === 'task' ? state.tasks : state.requirements;
    const window = timeline(items, type);
    const last = today(shiftDay(toDate(window.start), window.days - 1));
    const body = scroller.querySelector('.gantt-body');
    const gridWidth = Number(scroller.dataset.days) * 38;
    const scheduledBars = [];
    for (const bar of scroller.querySelectorAll('.gantt-bar')) {
      const id = bar.dataset.select.split(':')[1];
      const { fields } = store.get(id);
      const start = fields.start || fields.end;
      const end = fields.end || fields.start;
      if (start > last || end < window.start) {
        bar.replaceWith(Object.assign(document.createElement('span'), { className: 'muted gantt-outside', textContent: '排期在当前日期范围外' }));
        continue;
      }
      Object.assign(bar.dataset, { workCard: id, start, end });
      bar.title = `${fields.title} · ${start} 至 ${end}`;
      bar.setAttribute('aria-description', '拖动或按左右方向键调整排期');
      scheduledBars.push([id, bar]);
    }
    // Most rows don't link to another visible bar. Measure only real dependency endpoints.
    const visibleBars = new Map(scheduledBars);
    const edges = items.flatMap(({ id }) => visibleBars.has(id) ?
      (store.get(id).fields.dependencies || []).filter(parent => visibleBars.has(parent)).map(parent => [parent, id]) : []);
    const endpointIds = new Set(edges.flat());
    for (const id of endpointIds) {
      const bar = visibleBars.get(id);
      const row = bar.closest('.gantt-row');
      const start = bar.offsetLeft;
      barAnchors.set(id, { start, end: start + bar.offsetWidth, y: row.offsetTop + row.offsetHeight / 2 });
    }
    const links = edges.map(([parent, id]) => {
      const from = barAnchors.get(parent);
      const to = barAnchors.get(id);
      const turn = (to.y + from.y) / 2;
      return `<path d="M${from.end} ${from.y}H${from.end + 6}V${turn}H${to.start - 6}V${to.y}H${to.start}" marker-end="url(#schedule-arrow)"/>`;
    });
    if (links.length) body.insertAdjacentHTML('beforeend',
      `<svg class="prototype-dependencies" width="${gridWidth}" height="${body.offsetHeight}" aria-hidden="true">
        <defs><marker id="schedule-arrow" markerWidth="5" markerHeight="5" refX="4" refY="2" orient="auto">
          <path d="M0 0 5 2 0 4z" fill="currentColor" stroke="none"/></marker></defs>${links.join('')}</svg>`);
    ganttDisconnect = connectGantt(scroller, () => scheduling, async (id, days) => {
      scheduling = true;
      try {
        const changed = await call('move_schedule', { id, days });
        await store.load();
        say(changed > 1 ? `已调整 ${changed} 项排期` : changed ? '已更新排期' : '排期受前置依赖限制');
      } catch (problem) { say(problemText(problem)); }
      finally { scheduling = false; }
    });
  }

  function renderOverview() {
    const panel = els.inspector;
    for (const section of panel.querySelectorAll('details')) {
      const key = section.querySelector('summary')?.textContent;
      if (inspectorGroups.has(key)) section.open = inspectorGroups.get(key);
      section.addEventListener('toggle', () => inspectorGroups.set(key, section.open));
    }
    const values = panel.querySelectorAll('dl dd');
    if (values.length < 3) return;
    const now = new Date();
    const months = Array.from({ length: 3 }, (_, index) => new Date(now.getFullYear(), now.getMonth() - 2 + index, 1));
    values[0].innerHTML = `${icons.calendar}&nbsp;${now.getFullYear()} Q${Math.floor(now.getMonth() / 3) + 1}`;
    const people = new Set([...store.all('task'), ...store.all('requirement')]
      .flatMap(({ fields }) => [fields.owner, fields.proposer, ...String(fields.participants || '').split(/[,，、]/)])
      .map(value => String(value || '').trim()).filter(Boolean));
    values[1].textContent = `${people.size} 人协作中`;
    const chart = panel.querySelector('.progress-chart');
    if (!chart) return;
    const series = [
      [store.all('task'), '#6d92e5', 'g-blue', '任务'],
      [store.all('requirement'), '#36b5c4', 'g-teal', '需求'],
      [store.all('invoice'), '#d5b33d', 'g-gold', '发票'],
    ].map(([rows, color, gradient, label]) => ({
      color, gradient, label,
      values: months.map(month => rows.filter(({ fields }) => (fields.date || fields.start || fields.end || '').startsWith(today(month).slice(0, 7))).length),
    }));
    const max = Math.max(1, ...series.flatMap(row => row.values));
    const chartSvg = chart.querySelector('svg');
    chartSvg.setAttribute('aria-label', series.map(row => `${row.label}近三个月记录数 ${row.values.join('、')}`).join('，'));
    const curves = series.map(row => trendPath(row.values, max));
    chartSvg.querySelectorAll('path').forEach((path, index) => {
      const d = curves[Math.floor(index / 2)];
      path.setAttribute('d', index % 2 ? d : d + ' L320 115 L0 115 Z');
    });
    const caption = chart.querySelectorAll('figcaption span');
    if (caption.length === 2) {
      caption[0].textContent = `${months[0].getMonth() + 1}月`;
      caption[1].textContent = `${now.getMonth() + 1}月`;
    }
  }

  function pageRows(items) {
    const key = state.activeNav + ':' + state.activeView;
    const { rows, ...page } = paginate(items, listPages.get(key));
    listPages.set(key, page.page);
    renderedPage = page;
    return rows;
  }

  function resetListPages(page) {
    for (const key of listPages.keys()) if (key.startsWith(page + ':')) listPages.delete(key);
    if (state.activeNav === page) els.mainCanvas.scrollTo(0, 0);
  }

  function invoiceControls() {
    const canvas = els.mainCanvas;
    for (const row of canvas.querySelectorAll('.invoice-row')) {
      const id = row.dataset.select.slice('invoice:'.length);
      const record = store.get(id);
      const number = row.querySelector('.issue-id');
      number.textContent = record.fields.number || labelId(id);
      number.title = id;
      const wrapper = document.createElement('div');
      wrapper.className = 'invoice-select-row';
      wrapper.innerHTML = checkbox('选择 ' + record.fields.title, '', invoices.isSelected(id), {
        iconOnly: true, attrs: `data-invoice-selection="${esc(id)}"`,
      });
      row.replaceWith(wrapper);
      wrapper.append(row);
    }
    const heading = canvas.querySelector('.invoice-head-row');
    if (!heading.parentElement.matches('.invoice-batch-heading')) {
      const wrapper = document.createElement('div');
      wrapper.className = 'invoice-select-row invoice-batch-heading';
      wrapper.innerHTML = checkbox('选择当前页', '', false, {
        iconOnly: true, attrs: 'data-invoice-selection="page"',
      });
      heading.replaceWith(wrapper);
      wrapper.append(heading);
      canvas.insertAdjacentHTML('beforeend', `<footer class="invoice-footer">
        <span role="status" data-selected-invoices></span>
        <div class="invoice-progress" hidden><span role="status" data-recognition-progress></span>
          ${action('invoice-cancel', '取消剩余识别', 'close')}</div>
        <div data-invoice-pagination></div>
      </footer>`);
    }
    canvas.querySelector('[data-invoice-pagination]').innerHTML = paginationControls(renderedPage, 'almanac-list-page', '发票分页');
    updateInvoiceSelection();
    updateInvoiceProgress();
  }

  function updateInvoiceSelection() {
    const canvas = els.mainCanvas;
    const page = canvas.querySelector('[data-invoice-selection="page"]');
    const selected = invoices.selected().length;
    for (const control of selectedActions) control.disabled = !selected || invoices.busy;
    if (!page) return;
    const checks = [...canvas.querySelectorAll('[data-invoice-rows] [data-invoice-selection]')];
    let checked = 0;
    for (const control of checks) {
      control.checked = invoices.isSelected(control.dataset.invoiceSelection);
      if (control.checked) checked++;
    }
    page.disabled = !checks.length;
    page.checked = checked > 0 && checked === checks.length;
    page.indeterminate = checked > 0 && checked < checks.length;
    canvas.querySelector('[data-selected-invoices]').textContent = `已选 ${selected} 张`;
  }

  function updateInvoiceProgress() {
    if (state.activeNav !== 'invoices') return;
    const status = els.mainCanvas.querySelector('[data-recognition-progress]');
    const progress = invoices.queueState();
    for (const control of selectedActions) control.disabled = !!progress || !invoices.selected().length;
    if (!status) return;
    status.parentElement.hidden = !progress;
    status.textContent = progress ? `正在识别 ${progress.done} / ${progress.total}` : '';
  }

  function updateInvoiceView(renderRows) {
    closeFilter();
    previousLocation = state.activeNav + ':' + state.activeView;
    renderRows();
    invoiceControls();
  }

  function afterRender() {
    const canvas = els.mainCanvas;
    const { activeNav: page, activeView: view } = state;
    const hasFilter = page === 'basic' ? basic.hasFilter : Object.keys(activeFilters(page)).length > 0;
    if (hasFilter) {
      els.btnFilter.classList.add('has-filter');
      els.btnFilter.dataset.tooltip = '已应用筛选，点击调整';
    }
    els.shell.classList.toggle('compact-workspace', narrowWorkspace.matches);
    syncSidebarControls();
    els.btnFilter.hidden = ['home', 'tools', 'settings'].includes(page);
    if (['tools', 'settings'].includes(page)) els.btnCreate.hidden = true;
    if (page === 'basic') {
      const label = '新增' + basic.label;
      els.btnCreate.setAttribute('aria-label', label);
      els.btnCreate.dataset.tooltip = label + ' (C)';
      els.btnFilter.setAttribute('aria-label', '筛选基础资料');
      if (!hasFilter) els.btnFilter.dataset.tooltip = '筛选基础资料';
    } else {
      els.btnFilter.setAttribute('aria-label', '筛选');
    }
    const hasViewSettings = page === 'tasks' || page === 'requirements';
    els.btnDisplay.hidden = !hasViewSettings;
    els.btnDisplay.setAttribute('aria-haspopup', 'dialog');
    els.btnDisplay.setAttribute('aria-label', '显示看板列');
    els.btnDisplay.dataset.tooltip = '显示看板列';
    ganttOptionsButton.hidden = !hasViewSettings;
    els.btnDisplay.disabled = view !== 'board';
    ganttOptionsButton.disabled = view !== 'gantt';
    invoiceActions.hidden = page !== 'invoices';
    canvas.classList.toggle('invoice-canvas', ready && page === 'invoices');
    if (ready && page === 'home') renderOverview();
    if (ready && page === 'invoices') invoiceControls();
    if (renderedPage && page !== 'invoices') canvas.insertAdjacentHTML('beforeend', paginationControls(renderedPage, 'almanac-list-page'));
    if (ready && canvas.querySelector('.board-host [data-board]')) work.connect(canvas, { inspector: false });
    if (ready && view === 'calendar' && pages[page]) work.connect(canvas, { inspector: false, calendarOnly: true });
    const timelineView = canvas.querySelector('.gantt-scroller');
    if (ready && timelineView) bindTimeline(timelineView);
    pagePane();
    for (const element of canvas.querySelectorAll('[data-select] .issue-id')) {
      const [, id] = element.closest('[data-select]').dataset.select.split(':');
      if (element.textContent === id) { element.textContent = labelId(id); element.title = id; }
    }
    const position = positions.get(page + ':' + view);
    if (position) {
      canvas.scrollTo(...position.main);
      const scroll = canvas.querySelector(innerScroller);
      if (scroll && position.inner) scroll.scrollTo(...position.inner);
    } else canvas.scrollTo(0, 0);
  }

  function recordOrigin() {
    if (defaultOrigin?.isConnected) return defaultOrigin;
    return els.btnCreate;
  }

  function dismissWorkDetail() {
    if (!state.selected) return;
    state.selected = null;
    renderAll();
  }

  function editFromDetail(id, trigger) {
    work.open(id, trigger, {
      replaceDrawer: true,
      onClose(outsideTarget) {
        if (!outsideTarget || state.selected?.id !== id) return;
        if (outsideTarget.closest('[data-select], [data-action^="work-open:"]')) return;
        dismissWorkDetail();
      },
    });
  }

  function create(type, status) {
    if (!ready) return;
    const origin = recordOrigin();
    if (type === 'invoice') {
      dismissWorkDetail();
      run(() => invoices.action('invoice-import', undefined, origin));
      return;
    }
    const kind = type === 'task' ? 'task' : 'requirement';
    if (kind === 'requirement' && !store.all('project').length) {
      go('basic');
      say('请先在基础设置创建项目');
      return;
    }
    const direct = type === 'req';
    const statusesForCreate = type === 'task' ? work.taskStatuses() : stages;
    const defaultStage = type === 'task' ? defaultStatus(store) : direct ? 'plan' : '';
    const selectedStatus = statusesForCreate.find(([id, label]) => id === status || label === status)?.[0] ?? defaultStage;
    const start = state.activeView === 'calendar' && pages[state.activeNav] ?
      els.mainCanvas.querySelector('[name="calendar-date"]')?.value : undefined;
    dismissWorkDetail();
    editWork(store, { kind, status: selectedStatus, start, direct, origin, onOpen: work.open });
  }

  function assign(id) {
    const record = store.get(id);
    if (ready && record?.kind === 'requirement' && !record.fields.version) assignIteration(store, record);
  }

  function editProperty(trigger, selected) {
    const record = store.get(selected.data.id);
    if (!record) return;
    const key = trigger.dataset.edit;
    const choices = key.endsWith('priority') ? priorities : key === 'task-status' ? work.taskStatuses() :
      key === 'req-stage' ? stages : null;
    if (choices) {
      const property = key.endsWith('priority') ? 'priority' : 'status';
      openMenu(trigger, choices.map(([value, label]) => [label, () => run(async () => {
        const current = store.get(record.id);
        if (!current) return;
        const fields = property === 'status' ? stageFor(current.kind, value, today(), current.fields) : { ...current.fields, [property]: value };
        await store.save(record.kind, fields, record.id);
      })]));
    } else if (key === 'pool-status') {
      openMenu(trigger, [['分配迭代', () => assign(record.id)]]);
    } else if (key.endsWith('owner')) {
      const property = record.kind === 'requirement' ? 'participants' : 'owner';
      openModal('编辑' + (property === 'participants' ? '参与人' : '负责人'),
        field(property === 'participants' ? '参与人' : '负责人', property, record.fields[property], 'text', 'maxlength="120"'), {
          origin: trigger, actions: button('submit-modal', '保存', 'save', { primary: true }),
          async onSubmit(form, close) {
            const current = store.get(record.id);
            if (!current) return close();
            await store.save(record.kind, { ...current.fields, [property]: form.elements[property].value.trim() }, record.id);
            close();
          },
        });
    }
  }

  function advanced(trigger, page) {
    const definitions = filterDefinitions(page);
    openFilter(trigger, '筛选条件', definitions, activeFilters(page, definitions), value => {
      resetListPages(page);
      const preference = savedFilters[page];
      if (preference) {
        const save = filterSave.then(() => store.preference(preference, value));
        filterSave = save.catch(() => {});
        run(() => save);
        return;
      }
      filters.set(page, value);
      state.filterValue = '全部';
      positions.delete(page + ':' + state.activeView);
      renderAll();
    });
  }

  function showFilter(trigger) {
    if (!ready) return;
    const page = state.activeNav;
    if (page === 'basic') basic.action('basic-search', undefined, trigger);
    else if (savedFilters[page]) advanced(trigger, page);
  }

  function ganttOptions(trigger) {
    const page = state.activeNav;
    const type = page === 'tasks' ? 'task' : 'req';
    const { group, date } = ganttSettings(type);
    openModal('甘特图分组与日期', select('分组方式', 'group', group, ganttChoices(type)) +
      field('定位日期', 'date', date, 'date', 'max="9999-12-31"'), {
        origin: trigger, actions: button('submit-modal', '保存设置', 'save', { primary: true }),
        async onSubmit(form, close) {
          await store.preference(ganttSettingsKeys[type], { group: form.elements.group.value, date: form.elements.date.value });
          positions.delete(page + ':gantt');
          els.mainCanvas.querySelector('.gantt-scroller')?.scrollTo(0, 0);
          close();
        },
      });
  }

  function addMenu(trigger) {
    const quick = [['新建任务', () => create('task')], ['录入需求池', () => create('pool')],
      ['新建正式需求', () => create('req')], ['导入发票', () => create('invoice')]];
    openMenu(trigger, quick);
  }

  function syncSidebarControls() {
    const label = compactSidebar.matches ? '工作区导航' : state.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏';
    sidebarToggle.setAttribute('aria-label', label);
    sidebarToggle.dataset.tooltip = label;
    sidebarToggle.setAttribute('aria-controls', 'sidebar');
    if (compactSidebar.matches) sidebarToggle.removeAttribute('aria-expanded');
    else sidebarToggle.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
  }

  function toggleSidebar() {
    if (compactSidebar.matches) {
      openMenu(sidebarToggle, Object.entries(modules).map(([page, module]) => [module.title, () => go(page)]));
      return;
    }
    const collapsed = !sidebarPersisted;
    sidebarPersisted = state.sidebarCollapsed = collapsed;
    els.shell.classList.toggle('sidebar-collapsed', collapsed);
    hideTooltip();
    closeFilter();
    syncSidebarControls();
    sidebarSave = sidebarSave.then(() => store.preference('collapsed', collapsed, { refresh: false }))
      .catch(error => say(problemText(error)));
  }

  function toggleOverview() {
    const key = narrowWorkspace.matches ? 'narrow' : 'wide';
    overviewModes[key] = !overviewModes[key];
    state.inspectorOpen = overviewModes[key];
    if (!state.inspectorOpen && els.inspector.contains(document.activeElement)) els.btnInspector.focus();
    els.workspaceBody.classList.add('overview-motion');
    renderOverviewVisibility();
  }

  function handle(key, trigger) {
    defaultOrigin = trigger;
    if (key === 'almanac-retry') { load(); return true; }
    if (key === 'toggle-temporary-theme') {
      const preferred = preferredTheme();
      const next = (temporaryTheme ?? preferred) === 'dark' ? 'light' : 'dark';
      temporaryTheme = next === preferred ? undefined : next;
      applyTheme();
      return true;
    }
    if (key === 'toggle-sidebar') { toggleSidebar(); return true; }
    if (key === 'toggle-inspector' && state.activeNav === 'home') { toggleOverview(); return true; }
    if (key === 'filter-menu') {
      if (trigger.matches('[aria-expanded="true"]')) closeFilter();
      else showFilter(trigger);
      return true;
    }
    if (key === 'display-menu' || key === 'work-columns') {
      if (!els.btnDisplay.hidden && !els.btnDisplay.disabled) {
        const type = pages[state.activeNav];
        work.configureColumns(type, type === 'req' ? statuses(type) : undefined, trigger);
      }
      return true;
    }
    if (key === 'almanac-gantt-options') {
      if (!ganttOptionsButton.hidden && !ganttOptionsButton.disabled) ganttOptions(trigger);
      return true;
    }
    if (key === 'module-create' && state.activeNav === 'basic') {
      if (ready) basic.action('basic-add', undefined, trigger);
      return true;
    }
    if (key === 'module-create' && !pages[state.activeNav] && state.activeNav !== 'invoices') {
      addMenu(trigger);
      return true;
    }
    const separator = key.indexOf(':');
    const command = separator < 0 ? key : key.slice(0, separator);
    const value = separator < 0 ? undefined : key.slice(separator + 1);
    if (command.startsWith('invoice-')) {
      if (command === 'invoice-open' || command === 'invoice-import') dismissWorkDetail();
      if (ready) run(() => invoices.action(command, value, trigger));
      return true;
    }
    if (command === 'almanac-list-page') {
      const key = state.activeNav + ':' + state.activeView;
      listPages.set(key, (listPages.get(key) || 0) + Number(value));
      if (state.activeNav === 'invoices') els.mainCanvas.querySelector('.invoice-table-scroll')?.scrollTo({ top: 0 });
      else els.mainCanvas.scrollTo(0, 0);
      renderAll();
      return true;
    }
    if (command.startsWith('cal-') && pages[state.activeNav]) {
      work.calendarAction(pages[state.activeNav], command, value, trigger);
      return true;
    }
    if (command === 'work-add') {
      const type = state.activeNav === 'tasks' ? 'task' : 'req';
      create(type, value);
      return true;
    }
    if (['work-complete', 'work-more', 'work-convert'].includes(command)) {
      run(() => work.action(command, value, pages[state.activeNav], trigger));
      return true;
    }
    if (command === 'work-assign') { assign(value); return true; }
    if (command === 'work-open') {
      const record = store.get(value);
      if (record) {
        state.selected = { type: describeRecord(store, record).type, id: value };
        if (state.activeView === 'calendar') renderDetailDrawer(trigger);
        else renderAll();
      }
      return true;
    }
    if (command === 'work-delete' || command === 'almanac-delete') {
      const record = store.get(value);
      if (record) deleteWork(store, record);
      return true;
    }
    if (command === 'almanac-edit') { editFromDetail(value, trigger); return true; }
    if (command === 'almanac-convert') {
      run(async () => {
        const id = await call('convert_requirement', { id: value });
        await store.load();
        work.open(id, trigger);
      });
      return true;
    }
    if (command === 'settings-mode') {
      themeModeSave = themeModeSave.catch(() => {}).then(async () => {
        await settings.action(command, value, trigger, { refresh: false });
        temporaryTheme = undefined;
        applyTheme();
        settings.refreshThemeSwitch(els.mainCanvas);
      });
      run(() => themeModeSave);
      return true;
    }
    if (/^(basic|settings|tool)-/.test(command)) {
      const page = command.startsWith('basic') ? basic : command.startsWith('settings') ? settings : tools;
      run(() => page.action(command, value, trigger));
      return true;
    }
    return false;
  }

  function commands() {
    return [
      ...toolPages.map(([page, title]) => ({ label: `前往：${title}`, hint: '导航', run: () => go(page) })),
      { label: '前往：任务日历', hint: '日历', run: () => go('tasks', 'calendar') },
      { label: '前往：需求日历', hint: '日历', run: () => go('requirements', 'calendar') },
      { label: '发票合并打印与导出 PDF', hint: '财务', run: () => run(() => invoices.action('invoice-print')) },
      { label: '关于 Almanac', hint: '帮助', run: about },
      ...['tasks', 'req-pool', 'requirements', 'invoices'].flatMap(page => records(page).map(record => {
        const data = describeRecord(store, record);
        return { label: data.title, hint: `${modules[page].title} ${data.invoiceNumber}`,
          result: true, run: () => {
            if (page !== 'invoices') return go(page, undefined, { type: data.type, id: record.id });
            go(page);
            const row = [...els.mainCanvas.querySelectorAll('.invoice-row')].find(item => item.dataset.select === `invoice:${record.id}`);
            run(() => invoices.action('invoice-open', record.id, row));
          } };
      })),
    ];
  }

  els.mainCanvas.addEventListener('change', event => {
    const element = event.target;
    if (element.dataset.change === 'cal-date' && pages[state.activeNav]) {
      work.calendarAction(pages[state.activeNav], 'cal-date', element.value, element);
    } else if (element.dataset.invoiceSelection) {
      const id = element.dataset.invoiceSelection;
      const ids = id === 'page' ? [...els.mainCanvas.querySelectorAll('.invoice-row')].map(row => row.dataset.select.split(':')[1]) : [id];
      invoices.select(ids, element.checked);
      updateInvoiceSelection();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || els.modal.open ||
      document.querySelector('.picker:popover-open, .filter-popover:popover-open') || event.target.matches('input, select, textarea, [contenteditable]')) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      document.querySelector(`[data-action="${event.key === 'ArrowLeft' ? 'nav-back' : 'nav-forward'}"]`).click();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === '[' && !document.querySelector('.floating-menu')) {
      event.preventDefault(); event.stopImmediatePropagation();
      els.shell.classList.remove('sidebar-motion');
      toggleSidebar();
    }
    if (event.key === ']' && !document.querySelector('.floating-menu')) {
      event.preventDefault(); event.stopImmediatePropagation(); els.btnInspector.click();
    }
  }, true);
  screenScheme.addEventListener('change', applyTheme);
  narrowWorkspace.addEventListener('change', renderAll);
  compactSidebar.addEventListener('change', renderAll);
  document.addEventListener('close', event => {
    if (event.target === els.modal && !els.modal.open) els.modal.removeAttribute('aria-labelledby');
  }, true);
  void Promise.resolve().then(load);
  return {
    beforeRender, afterRender, renderExtra, timeline, groupTimeline, summary, handle, create, assign, editProperty, commands,
    pageRows, updateInvoiceView, preferredView, rememberView,
    filterItems(items, page) {
      const definitions = filterDefinitions(page);
      const active = activeFilters(page, definitions);
      return Object.keys(active).length ? items.filter(item => matches(store.get(item.id), definitions, active)) : items;
    },
    selectedRecord() {
      const record = store.get(state.selected.id);
      return record ? { type: state.selected.type, data: describeRecord(store, record) } : null;
    },
    groups: type => statuses(type).map(([, label]) => label),
    legend: type => statuses(type).map(([, label]) => [label, colors[label] || '#8d8d91']),
  };
}
