import { taskBoardCache } from './work/board-cache.js';
import { readBatches } from './core/batches.js';
import { skeleton } from './core/skeleton.js';
import './styles/prototype-integration.css';
import 'virtual:scoped-legacy.css';
import './styles/popovers.css';
import './styles/tools.css';
import { call, native } from './core/api.js';
import { createStore } from './core/store.js';
import { closeFilter, matches, openFilter } from './core/forms.js';
import { installPickers } from './core/pickers.js';
import { PAGE_SIZE, paginate, paginationControls } from './core/pagination.js';
import { workspaceSearch } from './core/workspace-search.js';
import { button, checkbox, dialogButton, esc, field, icon, openModal, problemText, say, select, today, toDate } from './core/ui.js';
import { ledger, invoiceFilters } from './invoices/ledger.js';
import { about, getMode, getPalette, settingsWorkspace } from './settings.js';
import { toolsWorkspace } from './tools.js';
import { trendPath } from './work/trend-path.js';
import { basicSettings } from './work/basic.js';
import { deleteWork, editWork } from './work/editor.js';
import { iterationWorkspace } from './work/iterations.js';
import { iterationStages } from './work/iteration-model.js';
import { connectGantt } from './work/gantt.js';
import { connectGanttRows, planGanttRows } from './work/gantt-window.js';
import { daysBetween, defaultStatus, isDone, nameOf, priorities, shiftDay, stageFor, stages } from './work/model.js';
import { workWorkspace } from './work/workspace.js';
import { invoiceStatuses } from './invoices/invoice-fields.js';
import { describeRecord, statusLabel, unclassified } from './prototype-records.js';

const pages = { tasks: 'task', 'req-pool': 'reqpool', requirements: 'req' };
const savedViews = { tasks: 'taskView', requirements:'iterationPlanView' };
const ganttSettingsKeys = { task: 'taskGanttSettings', req: 'requirementGanttSettings', iteration:'iterationGanttSettings' };
const defaultGanttGroup = { task: 'project', req: 'version', iteration:'' };
const ganttChoices = type => [['', '不分组'], ['status', '按状态'], ['project', '按项目'],
  type === 'task' ? ['category', '按分类'] : ['version', '按迭代']];
const savedFilters = { 'req-pool': 'reqPoolFilters', tasks: 'taskFilters', requirements: 'iterationPlanFilters', invoices: 'invoiceFilters' };
const materialsPage = ['materials', '灵感', 'sun'];
const toolPages = [['prototypes', '原型', 'prototype-layout'], ['documents', '文档', 'document-book'], ['basic', '字典', 'basic-settings'],
  ['tools', '工具', 'tools'], ['settings', '设置', 'settings']];
import { drawNavigation } from './core/nav-icons.js';
const ganttVirtualizationThreshold = 160;
const innerScroller = '.board-view, .gantt-scroller, .invoice-table-scroll';

export function bindAlmanac(ui) {
  const { state, els, modules, icons, colors, renderAll, renderDetailDrawer, renderOverviewVisibility, navigateTo, openMenu, hideTooltip } = ui;
  const keywords = new Map();
  const pendingSearches = new Map();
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
  let ganttPlan;
  let ganttWindow;
  let scheduling = false;
  let hydrated = false;
  const taskBoard = taskBoardCache();
  function markupSignature(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    return `${text.length}:${h1 >>> 0}:${h2 >>> 0}`;
  }
  let previousLocation = '';
  const positions = new Map();
  const listPages = new Map();
  let renderedPage;
  const inspectorGroups = new Map();
  let defaultOrigin;
  const dataScope = () => {
    if (state.activeNav === 'tasks' && state.activeView === 'board') return 'task-board';
    if (state.activeNav === 'basic') return 'basic-' + basic.group;
    if (state.activeNav === 'prototypes') return 'documents';
    if (state.activeNav === 'req-pool') {
      const range = store.preferences.reqPoolFilters?.assignment;
      const scope = range === 'assigned' ? 'req-pool-assigned' : range === 'all' ? 'req-pool-all' : 'req-pool';
      return keywordFor('req-pool') ? scope + ':search' : scope;
    }
    if (state.activeNav === 'tasks' && state.activeView === 'calendar') {
      const range = typeof work !== 'undefined' ? work?.calendarRange('task') : null;
      return range ? `task-calendar:${range[0]}:${range[1]}` : 'task-calendar';
    }
    return state.activeNav;
  };
  let attemptedScope;
  let pendingLoad;
  const store = createStore(() => {

    const scope = store.scope;
    // Only materialize view-model wrappers for the active scope's actual consumers.
    state.tasks = scope === 'tasks'
      ? records('tasks').map(record => describeRecord(store, record)) : [];
    state.reqPool = scope.startsWith('req-pool')
      ? records('req-pool').map(record => describeRecord(store, record)) : [];
    state.requirements = [];
    state.invoices = scope === 'invoices'
      ? records('invoices').map(record => describeRecord(store, record)) : [];
    ready = true;
    error = undefined;
    renderAll();
  }, dataScope);
  const labelId=id=>store.get(id)?.fields.code||'—';
  let documents;
  let documentsLoading;
  let prototypes;
  let prototypesLoading;
  let inspiration;
  let inspirationLoading;
  let pendingIterationDocument;
  const documentLinks={findIteration:(project,version)=>iterations.find(project,version),openIteration:openVersionBoard};
  const iterations = iterationWorkspace(store, {
    statusLabel: record => statusLabel(store,record),
    goIterations: () => go('requirements'),
    openDocument(item) {
      navigateTo('documents', true, undefined, () => {
        if (documents) run(() => documents.openIteration(item));
        else pendingIterationDocument = item;
      });
    },
  });
  const invoices = ledger(store, renderAll, updateInvoiceProgress);
  const basic = basicSettings(store, renderAll);
  const settings = settingsWorkspace(store, renderAll, () => documents?.invalidate());
  const tools = toolsWorkspace(renderAll, {
    number:key=>store.preferences.businessNumbers?.[key]||'',
    navigateTool: key => navigateTo('tools', true, 'tool:' + key),
  });
  const work = workWorkspace(store, renderAll, page => go(page === 'basic' ? page : 'tasks', page === 'task' ? 'calendar' : undefined));
  const modulesForTools = { basic, settings, tools };

  const locationLeft = document.querySelector('.location-left');
  const locationRight = document.querySelector('.location-right');
  locationRight.insertAdjacentHTML('beforeend', button('toggle-temporary-theme', '临时深色模式', 'sun', {
    plain: true, quiet: true, pressed: false,
  }));
  const themeToggle = locationRight.querySelector('[data-action="toggle-temporary-theme"]');
  themeToggle.dataset.tooltipPos = 'bottom';
  const themeIcons = { light: icon('sun', 'ico'), dark: icon('moon', 'ico') };

  const viewTools = document.getElementById('view-tools');
  const headerSearch = workspaceSearch('workspace-keyword', '搜索名称');
  const filterHome = els.btnFilter.parentElement;
  const searchLabels = { tasks: '搜索任务主题', 'req-pool': '搜索需求主题或内容', requirements: '搜索版本编号或目标',
    invoices: '搜索发票名称', basic: '搜索资料名称' };
  els.btnFilter.setAttribute('data-tauri-drag-region', 'false');
  els.btnFilter.setAttribute('aria-haspopup', 'dialog');
  els.btnFilter.setAttribute('aria-expanded', 'false');
  els.btnFilter.dataset.tooltipPos = 'bottom';
  viewTools.insertAdjacentHTML('beforeend', action('almanac-gantt-options', '甘特图分组与日期', 'calendar') +
    `<div class="invoice-toolbar-actions" role="group" aria-label="发票批量操作" hidden>
      ${action('invoice-recognize', '识别选中发票', 'scan')}
      ${action('invoice-delete', '删除选中发票', 'trash')}
      ${action('invoice-xlsx','导出','download')}
      ${action('invoice-print', '打印', 'print')}
    </div>`);
  const ganttOptionsButton = viewTools.querySelector('[data-action="almanac-gantt-options"]');
  const invoiceActions = viewTools.querySelector('.invoice-toolbar-actions');
  const selectedActions = invoiceActions.querySelectorAll('[data-action="invoice-xlsx"], [data-action="invoice-recognize"], [data-action="invoice-delete"]');

  for (const [key, title, glyph] of [...toolPages, materialsPage]) {
    icons[glyph] = icon(glyph, 'ico');
    modules[key] = { title, icon: glyph, createLabel: key === 'basic' ? '新增基础资料' : '快速新建',
      views: [{ id: 'overview', label: title, icon: glyph }] };
  }
  icons.calendar ||= icon('calendar', 'ico');
  icons.cards = icon('cards', 'ico');
  modules.tasks.views.push({ id: 'calendar', label: '日历视图', icon: 'calendar' });
  modules['req-pool'].views = [
    { id: 'cards', label: '卡片视图', icon: 'cards' },
    { id: 'source', label: '按来源分组', icon: 'group' },
  ];
  Object.assign(modules.requirements, { title:'迭代', createLabel:'新建迭代',
    views:[{id:'board',label:'看板视图',icon:'board'},{id:'list',label:'列表视图',icon:'list'},{id:'gantt',label:'甘特图视图',icon:'gantt'}] });
  for (const key of ['req-pool','requirements']) {
    const nav=Array.from(els.sidebarNav.querySelectorAll('[data-nav]')).find(item=>item.dataset.nav===key);
    nav.querySelector('.nav-label').textContent=modules[key].title;
    nav.dataset.tooltip=modules[key].title;
  }
  modules.invoices.createLabel = '导入发票';
  icons['project-groups'] = icon('project-groups', 'ico');
  Object.assign(modules.prototypes, { createLabel: '上传原型',
    views: [{ id: 'cards', label: '平铺卡片', icon: 'cards' },
      { id: 'grouped', label: '项目分组', icon: 'project-groups' }, { id: 'list', label: '列表视图', icon: 'list' }] });
  Object.assign(colors, { 待识别: '#8d8d91', 识别中: '#6268d7', 已识别: '#48a66e', 失败: '#db5460',
    策划: '#8d8d91', 评审: '#2e9cab', 开发: '#d8ab14', 测试: '#36b5c4', 上线: '#6268d7', 完成: '#48a66e', 关闭: '#8d8d91' });

  installPickers();

  for (const item of els.sidebarNav.querySelectorAll('[data-nav]')) {
    item.setAttribute('aria-label', item.querySelector('.nav-label').textContent);
    item.querySelector('svg')?.setAttribute('aria-hidden', 'true');
  }
  const navItem = ([page, label, glyph]) => `<button type="button" class="nav-item"
      data-nav="${page}" aria-label="${label}" data-tooltip="${label}" data-tooltip-pos="right">
      ${icons[glyph] || icon(glyph, 'ico')}<span class="nav-label">${label}</span></button>`;
  const navGroup = (title, items) => `<details class="nav-group" open>
    <summary aria-label="${title}"><span class="nav-group-title">${title}</span>${icons.chevDown}</summary>
    <div class="nav-group-items">${items.map(navItem).join('')}</div>
  </details>`;
  const requirementsNav = els.sidebarNav.querySelector('[data-nav="requirements"]');
  requirementsNav.closest('.nav-group').insertAdjacentHTML('beforebegin',
    navGroup('素材', [['materials', '灵感', 'sun']]));
  requirementsNav.insertAdjacentHTML('afterend', toolPages.slice(0, 2).map(navItem).join(''));
  els.sidebarNav.insertAdjacentHTML('beforeend', navGroup('管理', toolPages.slice(2, -1)));
  els.sidebarNav.insertAdjacentHTML('afterend', `<footer class="sidebar-settings">${navItem(toolPages.at(-1))}</footer>`);
  drawNavigation(els.sidebarNav.parentElement,modules,icons);
  const sidebarToggle = document.querySelector('[data-action="toggle-sidebar"]');
  let sidebarPersisted = false;
  let sidebarSave = Promise.resolve();

  function run(operation) {
    try { void Promise.resolve(operation()).catch(problem => say(problemText(problem))); }
    catch (problem) { say(problemText(problem)); }
  }

  function load(force = false) {
    const target = dataScope();
    if (!force && attemptedScope === target) return pendingLoad;
    if (attemptedScope !== target) {
      for (const key of listPages.keys()) if (key.startsWith(state.activeNav + ':')) listPages.delete(key);
      state.tasks = [];
      state.reqPool = [];
      state.requirements = [];
      state.invoices = [];
      if (target !== 'requirements' && !target.startsWith('req-pool')) iterations.clearCache();
    }
    attemptedScope = target;
    ready = store.scope === target && !error;
    error = undefined;
    const request = store.load().catch(problem => {
      if (pendingLoad === request && dataScope() === target) { ready = false; error = problemText(problem); renderAll(); }
    });
    return pendingLoad = request;
  }

  function go(page, view, selected) {
    navigateTo(page, true, view, selected ? () => {
      state.selected = selected;
      renderAll();
    } : undefined);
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
    const records = store.all(kind).filter(record => page !== 'requirements' || Boolean(record.fields.version));
    return records;
  }

  function filterDefinitions(page) {
    if (page === 'invoices') return invoiceFilters.map(definition => definition.choices ?
      { ...definition, multiple: true } :
      definition);
    if (page === 'requirements') return iterations.listFilters();
    const type = pages[page];
    if (!type) return [];
    const definitions = work.definitions(type);
    if (type === 'reqpool') return definitions.map(definition => definition.choices && definition.key !== 'assignment' ? { ...definition, multiple: true } : definition);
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
    if (!preference) return {};
    const saved = store.preferences[preference] || {};
    return Object.fromEntries(definitions.flatMap(({ key, choices, multiple }) => {
      const value = key === 'title' && keywords.has(page) ? keywords.get(page) : saved[key];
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
    const palette = getPalette(store.preferences);
    document.documentElement.classList.toggle('almanac-light', !dark);
    if (document.documentElement.dataset.themePalette !== palette) {
      document.documentElement.dataset.themePalette = palette;
    }
    if (themeToggle.dataset.theme !== current) {
      themeToggle.innerHTML = themeIcons[current];
      themeToggle.dataset.theme = current;
      themeToggle.setAttribute('aria-pressed', String(dark));
      themeToggle.dataset.tooltip = dark ? '临时切换为浅色' : '临时切换为深色';
    }
  }

  // Grouped timelines, filters and dependency editing need a complete index.
  // Ordinary lists keep just the pages requested so far.
  function needsIndex() {
    const page = state.activeNav;
    if (page === 'basic') return basic.keyword || basic.hasMoreFilters;
    if (page === 'invoices' && state.activeView !== 'all') return true;
    if (['gantt','source'].includes(state.activeView)) return true;
    return state.filterValue !== '全部' || Object.keys(activeFilters(page)).some(key => key !== 'assignment');
  }

  function completeIndex(through) {
    const target = dataScope();
    ready = false;
    const request = store.extend(through).catch(problem => {
      if (pendingLoad === request && target === dataScope()) { error = problemText(problem); renderAll(); }
    });
    pendingLoad = request;
  }

  function beforeRender() {
    if (attemptedScope !== dataScope()) void load();
    if (ready && store.hasMore) {
      if (needsIndex()) completeIndex();
      else if (state.activeNav === 'basic' && basic.page * PAGE_SIZE >= store.loaded) completeIndex((basic.page + 1) * PAGE_SIZE);
    }
    els.workspaceBody.classList.remove('overview-motion');
    renderedPage = undefined;
    const location = state.activeNav + ':' + state.activeView;
    const previousPage = previousLocation.split(':')[0];
    const pageChanged = previousPage !== state.activeNav;
    if (defaultOrigin && !defaultOrigin.isConnected) defaultOrigin = undefined;
    if (pageChanged && previousPage === 'documents') documents?.unmountToolbar();
    if (pageChanged && previousPage === 'settings') settings.unmount();
    if (pageChanged && previousPage === 'prototypes') prototypes?.unmount();
    if (pageChanged) {
      if (state.activeNav !== 'tasks') state.tasks = [];
      if (state.activeNav !== 'req-pool') state.reqPool = [];
      if (state.activeNav !== 'invoices') state.invoices = [];
    }
    if ((previousLocation === 'tasks:calendar' || previousLocation === 'tasks:gantt') && location !== previousLocation) {
      // Tear down giant calendar/gantt DOM & GPU layers before loading the next scope.
      els.mainCanvas.replaceChildren();
    }
    if (positions.size > 32) {
      const oldest = positions.keys().next().value;
      if (oldest !== undefined) positions.delete(oldest);
    }
    if (previousLocation) {
      const canvas = els.mainCanvas;
      const scroll = canvas.querySelector(innerScroller);
      positions.set(previousLocation, { main: [canvas.scrollLeft, canvas.scrollTop], inner: scroll && [scroll.scrollLeft, scroll.scrollTop] });
      work.capture(canvas);
    }
    if (pageChanged && previousPage === 'materials') inspiration?.unmount();
    if (previousLocation === 'tasks:board' && (location !== previousLocation || !ready)) taskBoard.leave();
    previousLocation = location;
    tools.setToolRoute(state.activeNav === 'tools' && state.activeView.startsWith('tool:')
      ? state.activeView.slice(5) : undefined);
    ganttDisconnect?.();
    ganttDisconnect = undefined;
    ganttWindow?.dispose();
    ganttWindow = undefined;
    ganttPlan = undefined;
    closeFilter();
    applyTheme();
    if (ready && !hydrated) {
      sidebarPersisted = Boolean(store.preferences.collapsed);
      hydrated = true;
    }
    state.sidebarCollapsed = compactSidebar.matches || sidebarPersisted;
    state.inspectorOpen = overviewModes[narrowWorkspace.matches ? 'narrow' : 'wide'];
    if (pageChanged && state.activeNav !== 'requirements') iterations.clearLocation();

    if (ready && state.selected && !store.get(state.selected.id) && store.hasMore && state.activeNav !== 'invoices') {
      completeIndex();
    }
    if (ready && state.selected) {
      const record=store.get(state.selected.id);
      if(!record || (record.kind==='requirement'&&
        state.activeNav==='requirements'&&state.selected.type==='req'&&!record.fields.version)) state.selected=null;
      else if (record.kind==='requirement') state.selected.type=record.fields.version?'req':'pool';
    }
  }

  function renderExtra() {
    const { activeNav: page, activeView: view } = state;
    const canvas = els.mainCanvas;
    locationLeft.querySelector('#json-title')?.remove();
    locationRight.querySelector('.json-toolbar')?.remove();
    if (page !== 'documents') pendingIterationDocument = undefined;
    canvas.classList.remove('almanac-view');
    canvas.classList.toggle('json-canvas', ready && page === 'tools');
    canvas.removeAttribute('data-work-page');
    if (!ready) {
      if (page === 'materials') inspiration?.unmount();
      canvas.innerHTML = error ? `<div class="slot-page"><p role="alert">${esc(error)}</p>
        ${action('almanac-retry', '重新读取', 'reset')}</div>` : skeleton();
      return true;
    }
    if (page === 'materials') {
      if (inspiration) inspiration.mount(canvas, view);
      else {
        canvas.innerHTML = skeleton();
        inspirationLoading ||= import('./inspiration.js').then(({ inspirationWorkspace }) => {
          inspiration = inspirationWorkspace({ invoke: native ? call : null, navigate: next => go('materials', next), title: els.locationTitle, tabs: els.viewTabs, locationRight });
          if (state.activeNav === 'materials') renderAll();
        }).catch(problem => {
          if (state.activeNav === 'materials') canvas.innerHTML = `<p role="alert">${esc(problemText(problem))}</p>`;
        }).finally(() => { inspirationLoading = undefined; });
      }
      return true;
    }
    if (page === 'prototypes') {
      canvas.classList.add('almanac-view');
      if (prototypes) prototypes.mount(canvas, view, els.viewTabs);
      else {
        canvas.innerHTML = skeleton();
        prototypesLoading ||= import('./prototypes.js').then(({ prototypesWorkspace }) => {
          prototypes = prototypesWorkspace(store);
          if (state.activeNav === 'prototypes') renderAll();
        }).catch(problem => {
          prototypesLoading = undefined;
          if (state.activeNav === 'prototypes') canvas.innerHTML = `<p role="alert">${esc(problemText(problem))}</p>
            ${action('prototype-retry', '重新读取原型', 'reset')}`;
        });
      }
      return true;
    }
    if (page === 'documents') {
      if (documents) documents.mount(canvas, locationLeft, themeToggle);
      else {
        canvas.innerHTML = skeleton();
        documentsLoading ||= import('./documents/workspace.js').then(({ documentsWorkspace }) => {
          documents = documentsWorkspace(store, documentLinks);
          run(() => documents.installCloseGuard());
          if (state.activeNav === 'documents') {
            renderAll();
            const target = pendingIterationDocument;
            pendingIterationDocument = undefined;
            if (target) run(() => documents.openIteration(target));
          }
        }).catch(problem => {
          documentsLoading = undefined;
          if (state.activeNav === 'documents') canvas.innerHTML = `<div class="slot-page"><p role="alert">${esc(problemText(problem))}</p>
            ${action('document-retry', '重新读取', 'reset')}</div>`;
        });
      }
      return true;
    }
    if (page === 'requirements') {
      canvas.classList.add('almanac-view');
      if(view==='gantt'){
        const rows=iterations.timeline(activeFilters(page));
        ui.renderGanttView(groupTimeline(rows,'iteration'),'iteration');
        return true;
      }
      canvas.innerHTML = view==='board' ? iterations.board(activeFilters(page),work.renderBoard) :
        iterations.summary(activeFilters(page),pageRows);
      return true;
    }
    if (modulesForTools[page]) {
      canvas.classList.add('almanac-view');
      if (page === 'tools') {
        const focused = canvas.contains(document.activeElement) && document.activeElement.matches('.cm-content');
        canvas.innerHTML = tools.render();
        tools.connect(canvas, focused);
        const toolbar = canvas.querySelector('.json-toolbar');
        if (toolbar) {
          locationLeft.append(toolbar.querySelector('#json-title'));
          themeToggle.before(toolbar);
        }
      } else if (page === 'settings') settings.mount(canvas);
      else canvas.innerHTML = `<div class="slot-page settings-page-shell">${basic.render()}</div>`;
      return true;
    }
    if (view === 'board' && (page === 'tasks' || page === 'requirements')) {
      canvas.classList.add('almanac-view');
      const type = pages[page];
      const items = filtered(page).filter(item => state.filterValue === '全部' || statusLabel(store, item) === state.filterValue);
      const markup = `<div class="board-host">${work.renderBoard(type, items, {
        columns: type === 'req' ? statuses(type) : undefined,
        selectedId: state.selected?.id,
        addRequirements: true,
      })}</div>`;
      if (page === 'tasks') taskBoard.render(canvas, markup, markupSignature(markup));
      else canvas.innerHTML = markup;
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
        <span>需求</span><span class="list-group-count">${store.hasMore ? store.total : items.length}</span></header>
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
    const scope = type === 'task' ? state.tasks : items;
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
      const fields = type==='iteration'?item:store.get(item.id).fields;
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
      reqs: [['需求待纳入',store.overview?.pendingPool ?? state.reqPool.length,'#36b5c4'],
        ...iterationStages.map(([id,label])=>['迭代·'+label,store.overview?.iterationStages?.[id] ?? 0,colors[label]||'#8d8d91'])],
      invoices: count('invoices', invoiceStatuses.filter(value => value !== '识别中')),
    };
  }

  function openVersionBoard(item, selectedRecord) {
    if (!item) { say('未找到对应迭代'); return; }
    navigateTo('requirements', true, 'board', () => {
      iterations.locate(item);
      if (selectedRecord) state.selected={type:'req',id:selectedRecord.id};
      renderAll();
      const card=[...els.mainCanvas.querySelectorAll('.iteration-board-card')].find(node=>node.dataset.dragId===encodeURIComponent(item.key));
      if (card) {
        card.scrollIntoView({block:'nearest',inline:'nearest'});
        if (!selectedRecord) card.querySelector('.iteration-members-toggle')?.focus({preventScroll:true});
      }
    });
  }

  function openRecordDetail(record) {
    if (!record) return;
    if (record.kind==='task') return go('tasks',undefined,{type:'task',id:record.id});
    if (record.kind!=='requirement') return;
    if (record.fields.version) {
      const item=iterations.find(record.fields.project,record.fields.version);
      if (!item && store.scope !== 'requirements') {
        return navigateTo('requirements', true, undefined, () => openRecordDetail(store.get(record.id)));
      }
      return openVersionBoard(item,record);
    }
    go('req-pool',undefined,{type:'pool',id:record.id});
  }

  function pagePane() {
    const selected = state.selected && store.get(state.selected.id);
    if (!selected) return;
    const header = els.detailDrawer.querySelector('.drawer-head-actions');
    if (!header) return;
    const id = selected.id;
    const completion = selected.kind === 'task' ?
      action(`work-complete:${id}`, isDone(selected) ? '恢复为待办' : '标记完成', 'check-circle') : '';
    const linkedTask=selected.kind==='requirement' && store.taskFor(id);
    const markup = action(`almanac-edit:${id}`, '编辑详情', 'edit') + completion +
      (selected.kind === 'requirement' && (selected.fields.version || linkedTask)
        ? action(`almanac-convert:${id}`, linkedTask?'查看关联任务':'转为任务', 'arrow') : '') +
      action(`almanac-delete:${id}`, '删除记录', 'trash');
    header.insertAdjacentHTML('afterbegin', markup);
    const props = els.detailDrawer.querySelector('.work-detail-body .drawer-props');
    if (props) {
      const f = selected.fields;
      const summary = document.createElement('dl');
      summary.className = 'work-detail-grid';
      for (const [label, value, selector] of [
        ['项目', nameOf(store, f.project)], ['优先级', '', '[data-edit$="-priority"]'],
        ['分类', nameOf(store, f.category)], ['状态', '', '[data-edit$="-status"], [data-edit="req-stage"]'],
        ['开始日期', f.start], ['结束日期', f.end],
      ]) {
        const pair = document.createElement('div');
        pair.innerHTML = `<dt>${label}</dt><dd>${esc(value || '—')}</dd>`;
        const chip = selector && props.querySelector(selector);
        if (chip) {
          const cell = chip.parentElement;
          pair.lastChild.replaceChildren(chip);
          cell.previousElementSibling.remove();
          cell.remove();
        }
        summary.append(pair);
      }
      for (const term of props.querySelectorAll('dt')) {
        if (term.textContent === '排期范围') { term.nextElementSibling.remove(); term.remove(); }
      }
      els.detailDrawer.querySelector('.drawer-title').after(summary);
      const attachments = selected.files?.map(file => esc(file.name)).join('、') || '—';
      props.insertAdjacentHTML('afterbegin', `<dt>附件</dt><dd>${attachments}</dd>`);
      if (f.version && selected.kind === 'requirement') {
        props.insertAdjacentHTML('beforeend', `<dt>提出人</dt><dd>${esc(f.proposer||'—')}</dd><dt>来源</dt><dd>${esc(f.origin||'—')}</dd>`);
      }
      const names = ids => ids.map(key => nameOf(store,key) || key).join('、') || '—';
      const next = store.all(selected.kind).filter(item => item.fields.dependencies?.includes(id)).map(item => item.id);
      props.insertAdjacentHTML('beforeend', `<dt>前置依赖</dt><dd>${esc(names(f.dependencies || []))}</dd><dt>后置依赖</dt><dd>${esc(names(next))}</dd>`);
      if (store.hasMore) {
        const following = props.lastElementChild;
        const previous = following.previousElementSibling.previousElementSibling;
        following.textContent = '读取中…';
        const current = () => following.isConnected && state.selected?.id === id;
        void readBatches(offset => call('work_links', { id, offset }), current).then(batch => {
          if (!batch || !current()) return;
          const links = new Map(batch.records.map(link => [link.id, link.title]));
          previous.textContent = (f.dependencies || []).map(key => links.get(key) || key).join('、') || '—';
          following.textContent = batch.records.filter(link => link.following).map(link => link.title).join('、') || '—';
        }).catch(() => { if (current()) following.textContent = '读取失败，请重新打开'; });
      }
    }
    const related = selected.kind === 'task' ? store.get(selected.source) : undefined;
    const sourceSlot = els.detailDrawer.querySelector('[data-work-source]');
    if (sourceSlot && related?.kind==='requirement') {
      sourceSlot.innerHTML = `<button type="button" class="link-button" data-action="almanac-source:${esc(related.id)}">${esc(related.fields.title || '查看来源需求')}</button>`;
    }
    const versionSlot = els.detailDrawer.querySelector('[data-work-version]');
    if (versionSlot && selected.kind==='requirement' && selected.fields.version) {
      versionSlot.innerHTML = `${esc(nameOf(store,selected.fields.project) || '—')} · <button type="button" class="link-button"
        data-action="almanac-version:${esc(id)}" title="定位到所属迭代">${esc(selected.fields.version)}</button>`;
    }
    const key = els.detailDrawer.querySelector('.drawer-head-left .issue-id');
    if (key) {
      key.textContent = labelId(id);
      key.title = id;
    }
    if (selected.fields?._slimDescription) {
      const description = els.detailDrawer.querySelector('.drawer-desc');
      if (description) description.innerHTML = skeleton();
      void store.hydrate(id).then(full => {
        if (state.selected?.id !== id) return;
        const desc = els.detailDrawer.querySelector('.drawer-desc');
        if (desc) desc.textContent = full && !full.fields._slimDescription ? describeRecord(store, full).desc || '—' : '详情读取失败，请重新打开';
      });
    }
  }

  function virtualizeTimeline(items, renderRow) {
    if (items.length <= ganttVirtualizationThreshold) return;
    ganttPlan = { ...planGanttRows(items), renderRow };
    return ganttPlan.markup;
  }

  function bindTimeline(scroller) {
    scroller.style.setProperty('--gantt-label-width', '270px');
    const barAnchors = new Map();
    const type = state.activeNav === 'tasks' ? 'task' : 'iteration';
    const items = type === 'task' ? state.tasks : iterations.timeline(activeFilters('requirements'));
    const versions=new Map(type==='iteration'?items.map(item=>[item.id,item]):[]);
    const window = timeline(items, type);
    const last = today(shiftDay(toDate(window.start), window.days - 1));
    const body = scroller.querySelector('.gantt-body');
    const gridWidth = Number(scroller.dataset.days) * 38;
    const visibleBars = new Map();
    function rangeFor(id) {
      const version=versions.get(id);
      if(version)return [version.startDate,version.endDate];
      const { fields } = store.get(id);
      return [fields.start || fields.end, fields.end || fields.start];
    }
    function decorate(bar) {
      if (!bar) return;
      const id = bar.dataset.select.split(':')[1];
      const [start, end] = rangeFor(id);
      if (start > last || end < window.start) {
        bar.replaceWith(Object.assign(document.createElement('span'), { className: 'muted gantt-outside', textContent: '排期在当前日期范围外' }));
        return;
      }
      Object.assign(bar.dataset, { workCard: id, start, end });
      bar.title = `${versions.get(id)?.title || store.get(id).fields.title} · ${start} 至 ${end}`;
      bar.setAttribute('aria-description', '拖动或按左右方向键调整排期');
      if (!ganttPlan) visibleBars.set(id, bar);
    }
    if (ganttPlan) {
      ganttWindow = connectGanttRows(scroller, ganttPlan, decorate);
      ganttWindow.rows.forEach(({id}, index) => {
        const [start,end] = rangeFor(id);
        if (start && start <= last && end >= window.start) visibleBars.set(id, index);
      });
    } else {
      for (const bar of scroller.querySelectorAll('.gantt-bar')) decorate(bar);
    }
    // Only produce connector geometry for endpoints that have actual links.
    const edges = type==="iteration"?[]:items.flatMap(({ id }) => visibleBars.has(id) ?
      (store.get(id).fields.dependencies || []).filter(parent => visibleBars.has(parent)).map(parent => [parent, id]) : []);
    const endpointIds = new Set(edges.flat());
    for (const id of endpointIds) {
      const endpoint = visibleBars.get(id);
      if (ganttWindow) {
        const [first, end] = rangeFor(id);
        const col = Math.max(0, daysBetween(window.start, first));
        const lastCol = Math.min(window.days - 1, daysBetween(window.start, end));
        barAnchors.set(id, { start: col * 38 + 3, end: (lastCol + 1) * 38 - 3, y: ganttWindow.rowCenter(endpoint) });
      } else {
        const row = endpoint.closest('.gantt-row');
        const start = endpoint.offsetLeft;
        barAnchors.set(id, { start, end: start + endpoint.offsetWidth, y: row.offsetTop + row.offsetHeight / 2 });
      }
    }
    let maxLinkY = 0;
    const links = edges.map(([parent, id]) => {
      const from = barAnchors.get(parent);
      const to = barAnchors.get(id);
      const turn = (to.y + from.y) / 2;
      if (from.y > maxLinkY) maxLinkY = from.y;
      if (to.y > maxLinkY) maxLinkY = to.y;
      return `<path d="M${from.end} ${from.y}H${from.end + 6}V${turn}H${to.start - 6}V${to.y}H${to.start}" marker-end="url(#schedule-arrow)"/>`;
    });
    if (links.length) body.insertAdjacentHTML('beforeend',
      `<svg class="prototype-dependencies" width="${gridWidth}" height="${Math.min(body.offsetHeight, Math.ceil(maxLinkY + 24))}" aria-hidden="true">
        <defs><marker id="schedule-arrow" markerWidth="5" markerHeight="5" refX="4" refY="2" orient="auto">
          <path d="M0 0 5 2 0 4z" fill="currentColor" stroke="none"/></marker></defs>${links.join('')}</svg>`);
    ganttDisconnect = connectGantt(scroller, () => scheduling, async (id, days) => {
      scheduling = true;
      const origin = store.requestedScope;
      try {
        if(type==='iteration') {await iterations.shift(id,days);say('已更新迭代计划日期');return;}
        const changed = await call('move_schedule', { id, days });
        await store.loadIfActive(origin);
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
      if (!section.dataset.toggleBound) {
        section.dataset.toggleBound = '1';
        section.addEventListener('toggle', () => inspectorGroups.set(key, section.open));
      }
    }
    const values = panel.querySelectorAll('dl dd');
    if (values.length < 3) return;
    const now = new Date();
    const months = Array.from({ length: 3 }, (_, index) => new Date(now.getFullYear(), now.getMonth() - 2 + index, 1));
    values[0].innerHTML = `${icons.calendar}&nbsp;${now.getFullYear()} Q${Math.floor(now.getMonth() / 3) + 1}`;
    const people = new Set([...store.all('task'), ...store.all('requirement')]
      .flatMap(({ fields }) => [fields.owner, fields.proposer, ...String(fields.participants || '').split(/[,，、]/)])
      .map(value => String(value || '').trim()).filter(Boolean));
    values[1].textContent = `${store.overview?.people ?? people.size} 人协作中`;
    const chart = panel.querySelector('.progress-chart');
    if (!chart) return;
    const series = [
      ['task', store.all('task'), '#6d92e5', 'g-blue', '任务'],
      ['requirement', store.all('requirement'), '#36b5c4', 'g-teal', '需求'],
      ['invoice', store.all('invoice'), '#d5b33d', 'g-gold', '发票'],
    ].map(([kind, rows, color, gradient, label]) => ({
      color, gradient, label,
      values: months.map(month => {
        const key = today(month).slice(0, 7);
        if (store.overview?.monthly) return store.overview.monthly[kind]?.[key] ?? 0;
        return rows.filter(({ fields }) => (fields.date || fields.start || fields.end || '').startsWith(key)).length;
      }),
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

  function listGroupTotals(items) {
    const counts = new Map();
    if (store.hasMore && store.statusCounts) {
      const kind = state.activeNav === 'tasks' ? 'task' : 'requirement';
      for (const [status, count] of Object.entries(store.statusCounts)) {
        const label = statusLabel(store, { kind, fields: { status, version: status !== '__pool' } });
        counts.set(label, (counts.get(label) || 0) + count);
      }
    } else {
      for (const item of items) counts.set(item.status, (counts.get(item.status) || 0) + 1);
    }
    return counts;
  }

  function pageRows(items) {
    const key = state.activeNav + ':' + state.activeView;
    const { rows, ...page } = paginate(items, listPages.get(key), store.hasMore ? store.total : undefined);
    listPages.set(key, page.page);
    renderedPage = page;
    return rows;
  }

  function resetListPages(page) {
    for (const key of listPages.keys()) if (key.startsWith(page + ':')) listPages.delete(key);
    if (state.activeNav === page) els.mainCanvas.scrollTo(0, 0);
  }

  function invoiceEntry(item, renderRow) {
    const { id } = item;
    const record = store.get(id);
    const control = checkbox('选择 ' + record.fields.title, '', invoices.isSelected(id), {
      iconOnly: true, attrs: `data-invoice-selection="${esc(id)}"`,
    });
    return `<div class="invoice-select-row">${control}${renderRow(item, record.fields.number || labelId(id), id)}</div>`;
  }

  let lastInvoicePagination = '';
  function invoiceControls() {
    const canvas = els.mainCanvas;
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
      lastInvoicePagination = '';
    }
    const pagerHtml = paginationControls(renderedPage, 'almanac-list-page', '发票分页');
    if (pagerHtml !== lastInvoicePagination) {
      canvas.querySelector('[data-invoice-pagination]').innerHTML = pagerHtml;
      lastInvoicePagination = pagerHtml;
    }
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
    if (store.hasMore) return renderAll();
    closeFilter();
    previousLocation = state.activeNav + ':' + state.activeView;
    renderRows();
    invoiceControls();
  }

  function afterRender() {
    const canvas = els.mainCanvas;
    const { activeNav: page, activeView: view } = state;
    syncHeaderSearch(page);
    els.shell.classList.toggle('compact-workspace', narrowWorkspace.matches);
    syncSidebarControls();
    if (['tools', 'settings', 'documents', 'materials'].includes(page)) els.btnCreate.hidden = true;
    if (page === 'basic') {
      const label = '新增' + basic.label;
      els.btnCreate.setAttribute('aria-label', label);
      els.btnCreate.dataset.tooltip = label + ' (C)';
    }
    els.btnDisplay.hidden = true;
    ganttOptionsButton.hidden = page !== 'tasks' && page!=='requirements';
    els.btnDisplay.disabled = !ready || view !== 'board';
    ganttOptionsButton.disabled = !ready || view !== 'gantt';
    invoiceActions.hidden = page !== 'invoices';
    canvas.classList.toggle('invoice-canvas', ready && page === 'invoices');
    if (ready && page === 'home') renderOverview();
    if (ready && page === 'invoices') invoiceControls();
    if (renderedPage && page !== 'invoices') canvas.insertAdjacentHTML('beforeend', paginationControls(renderedPage, 'almanac-list-page'));
    if (ready && canvas.querySelector('.board-host [data-board]')) work.connect(canvas, {
      inspector:false, onBoardMove:page==='requirements'?iterations.move:undefined });
    if (ready && view === 'calendar' && pages[page]) work.connect(canvas, { inspector: false, calendarOnly: true });
    const timelineView = canvas.querySelector('.gantt-scroller');
    if (ready && timelineView) bindTimeline(timelineView);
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
    ganttWindow?.paint();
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
    const page = {task:'tasks',pool:'req-pool',req:'requirements',invoice:'invoices'}[type];
    if (page && page !== state.activeNav) return navigateTo(page,true,undefined,()=>create(type,status));
    if (type !== 'invoice' && store.hasMore) {
      run(async () => { if (await store.extend()) create(type, status); });
      return;
    }
    const origin = recordOrigin();
    if (type === 'invoice') {
      dismissWorkDetail();
      run(() => invoices.action('invoice-import', undefined, origin));
      return;
    }
    const kind = type === 'task' ? 'task' : 'requirement';
    if (kind === 'requirement' && !store.all('project').some(item => item.fields.enabled !== false)) {
      go('basic');
      say('请先在字典中创建或启用项目');
      return;
    }
    if (type === 'req') { dismissWorkDetail(); run(() => iterations.create(origin, status)); return; }
    const direct = false;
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
    if (ready && record?.kind === 'requirement' && !record.fields.version) run(() => iterations.assign(record, recordOrigin()));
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
          origin: trigger, compact: true, closeLabel: '取消', actions: dialogButton('submit-modal', '保存', { primary: true }),
          async onSubmit(form, close) {
            const current = store.get(record.id);
            if (!current) return close();
            await store.save(record.kind, { ...current.fields, [property]: form.elements[property].value.trim() }, record.id);
            close();
          },
        });
    }
  }

  function keywordFor(page) {
    return page === 'basic' ? basic.keyword : keywords.get(page) ?? store.preferences[savedFilters[page]]?.title ?? '';
  }

  function syncHeaderSearch(page) {
    const label = searchLabels[page];
    els.btnFilter.hidden = !label;
    if (!label) {
      if (els.btnFilter.parentElement !== filterHome) filterHome.prepend(els.btnFilter);
      headerSearch.element.remove();
      return;
    }
    const { element, input } = headerSearch;
    if (!element.isConnected) {
      els.viewTabs.before(element);
      element.append(els.btnFilter);
    }
    if (element.dataset.module !== page || document.activeElement !== input) input.value = keywordFor(page);
    element.dataset.module = page;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.disabled = !ready;
    els.btnFilter.disabled = !ready;
    const hasMore = page === 'basic' ? basic.hasMoreFilters : Object.keys(activeFilters(page)).some(key => key !== 'title');
    els.btnFilter.classList.toggle('has-filter', hasMore);
    els.btnFilter.setAttribute('aria-label', '更多筛选');
    els.btnFilter.dataset.tooltip = hasMore ? '更多筛选 · 已应用条件' : '更多筛选';
  }

  function saveFilters(page, change, redraw = false) {
    const preference = savedFilters[page];
    const save = filterSave.then(async () => {
      const saved = store.preferences[preference] || {};
      const next = change(saved);
      if(page==='invoices' && next && invoices.selected().length){
        invoices.clearSelection();say('筛选已更改，已清空发票选择');
        if(state.activeNav===page)updateInvoiceSelection();
      }
      if (next) await store.preference(preference, next, { refresh: false });
      if (redraw && state.activeNav === page) renderAll();
    });
    filterSave = save.catch(() => {});
    run(() => save);
  }

  function applySearch(page) {
    const pending = pendingSearches.get(page);
    if (!pending) return;
    clearTimeout(pending);
    pendingSearches.delete(page);
    resetListPages(page);
    if (page === 'requirements') iterations.clearLocation();
    if (savedFilters[page]) {
      saveFilters(page, saved => {
        const title = keywordFor(page);
        if (title === (saved.title || '')) return;
        const next = { ...saved };
        if (title) next.title = title;
        else delete next.title;
        return next;
      });
    }
    if (state.activeNav === page) renderAll();
  }

  function updateKeyword() {
    const page = state.activeNav;
    if (!searchLabels[page] || !ready) return;
    const value = headerSearch.input.value.trim();
    if (page === 'basic') {
      if (!basic.setKeyword(value)) return;
    } else {
      if (value === keywordFor(page)) return;
      keywords.set(page, value);
    }
    clearTimeout(pendingSearches.get(page));
    pendingSearches.set(page, setTimeout(() => applySearch(page), 220));
  }

  headerSearch.input.addEventListener('input', event => { if (!event.isComposing) updateKeyword(); });
  headerSearch.input.addEventListener('compositionend', updateKeyword);
  headerSearch.input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    applySearch(state.activeNav);
  });

  function showFilter(trigger) {
    if (!ready) return;
    const page = state.activeNav;
    applySearch(page);
    if (page === 'basic') basic.action('basic-search', undefined, trigger);
    else if (savedFilters[page]) {
      const sections = { dateMin: '开票日期', dateMax: '开票日期', minimum: '发票金额', maximum: '发票金额' };
      const definitions = filterDefinitions(page).filter(definition => definition.key !== 'title')
        .map(definition => ({ ...definition, section: sections[definition.key] }));
      const current = activeFilters(page, definitions);
      const board = page === 'tasks' && state.activeView === 'board';
      if (board) {
        definitions.push({ key: 'visibleColumns', label: '看板列', multiple: true, choices: work.taskStatuses(), emptyLabel: '不显示任何列' });
        current.visibleColumns = work.selectedColumnIds('task');
      }
      openFilter(trigger, '更多筛选', definitions, current, ({ visibleColumns = [], ...value }) => {
        if (board) run(async () => {
          await work.setTaskColumns(visibleColumns);
          if (state.activeNav === page) renderAll();
        });
        resetListPages(page);
        if (page === 'requirements') iterations.clearLocation();
        saveFilters(page, () => {
          const title = keywordFor(page);
          return title ? { ...value, title } : value;
        }, true);
      }, { more: true });
    }
  }

  function ganttOptions(trigger) {
    const page = state.activeNav;
    const type = page === 'tasks' ? 'task' : 'iteration';
    const { group, date } = ganttSettings(type);
    openModal('甘特图分组与日期', select('分组方式', 'group', group, ganttChoices(type)) +
      field('定位日期', 'date', date, 'date', 'max="9999-12-31"'), {
        origin: trigger, compact: true, closeLabel: '取消', actions: dialogButton('submit-modal', '保存', { primary: true }),
        async onSubmit(form, close) {
          await store.preference(ganttSettingsKeys[type], { group: form.elements.group.value, date: form.elements.date.value }, { refresh: false });
          renderAll();
          positions.delete(page + ':gantt');
          els.mainCanvas.querySelector('.gantt-scroller')?.scrollTo(0, 0);
          close();
        },
      });
  }

  function addMenu(trigger) {
    const quick = [['新建任务', () => create('task')], ['新建需求', () => create('pool')],
      ['新建迭代', () => create('req')], ['导入发票', () => create('invoice')]];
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
    ui.renderSidebarState();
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
    if (key === 'document-retry') { renderAll(); return true; }
    if (key === 'prototype-retry' && !prototypes) { renderAll(); return true; }
    if (key === 'almanac-retry') { load(true); return true; }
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
      if (state.activeNav === 'tasks') showFilter(els.btnFilter);
      return true;
    }
    if (key === 'almanac-gantt-options') {
      if (!ganttOptionsButton.hidden && !ganttOptionsButton.disabled) ganttOptions(trigger);
      return true;
    }
    if ((key === 'module-create' && state.activeNav === 'requirements') || key === 'create-req') {
      create('req');
      return true;
    }
    if (key === 'module-create' && state.activeNav === 'basic') {
      if (ready) basic.action('basic-add', undefined, trigger);
      return true;
    }
    if (key === 'module-create' && state.activeNav === 'prototypes') {
      if (prototypes) run(() => prototypes.upload(trigger));
      return true;
    }
    if (key === 'module-create' && state.activeNav === 'materials') return true;
    if (key === 'module-create' && !pages[state.activeNav] && state.activeNav !== 'invoices') {
      addMenu(trigger);
      return true;
    }
    const separator = key.indexOf(':');
    const command = separator < 0 ? key : key.slice(0, separator);
    const value = separator < 0 ? undefined : key.slice(separator + 1);
    if (command.startsWith('prototype-') && prototypes) {
      run(() => prototypes.action(command, value, trigger));
      return true;
    }
    if (command.startsWith('iteration-')) {
      if (command === 'iteration-detail' || command === 'iteration-edit') dismissWorkDetail();
      if(ready) run(() => iterations.action(command, value, trigger, renderAll));
      return true;
    }
    if (command === 'invoice-open' && ready && store.hasMore && !store.get(value)) {
      run(async () => { if (await store.extend()) handle(key, trigger); });
      return true;
    }
    if (command.startsWith('invoice-')) {
      if (command === 'invoice-open' || command === 'invoice-import') dismissWorkDetail();
      if (ready) run(() => invoices.action(command, value, trigger));
      return true;
    }
    if (command === 'almanac-list-page') {
      const key = state.activeNav + ':' + state.activeView;
      const next = (listPages.get(key) || 0) + Number(value);
      if (store.hasMore && next * PAGE_SIZE >= store.loaded) {
        trigger.disabled = true;
        run(async () => {
          try {
            if (await store.extend((next + 1) * PAGE_SIZE) && key === state.activeNav + ':' + state.activeView) {
              listPages.set(key, next);
              const scroll = els.mainCanvas.querySelector('.invoice-table-scroll') ?? els.mainCanvas;
              scroll.scrollTo(0, 0);
              renderAll();
            }
          } finally { trigger.disabled = false; }
        });
        return true;
      }
      listPages.set(key, next);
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
    if (store.hasMore && command === 'almanac-edit') {
      run(async () => { if (await store.extend()) handle(key, trigger); });
      return true;
    }
    if (command === 'almanac-edit') { editFromDetail(value, trigger); return true; }
    if (command === 'almanac-source') { openRecordDetail(store.get(value)); return true; }
    if (command === 'almanac-version') {
      const record=store.get(value);
      if(record)openVersionBoard(iterations.find(record.fields.project,record.fields.version),record);
      return true;
    }
    if (command === 'almanac-convert') {
      const linked=store.taskFor(value);
      if(linked) { openRecordDetail(linked); return true; }
      run(async () => {
        const origin = dataScope();
        const id = await call('convert_requirement', { id: value });
        if (origin === dataScope()) go('tasks', undefined, { type:'task',id });
      });
      return true;
    }
    if (command === 'settings-mode' || command === 'settings-palette') {
      themeModeSave = themeModeSave.catch(() => {}).then(async () => {
        await settings.action(command, value, trigger, { refresh: false });
        if (command === 'settings-mode') temporaryTheme = undefined;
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
      ...[materialsPage, ...toolPages].map(([page, title]) => ({ label: `前往：${title}`, hint: '导航', run: () => go(page) })),
      { label: '前往：任务日历', hint: '日历', run: () => go('tasks', 'calendar') },
      { label: '前往：迭代', hint: '版本', run: () => go('requirements') },
      { label: '发票合并打印与导出 PDF', hint: '财务', run: () => navigateTo('invoices',true,undefined,()=>run(() => invoices.action('invoice-print'))) },
      { label: '关于 EngDesign', hint: '帮助', run: about },
    ];
  }

  async function searchCommands(query) {
    if (!query.trim()) return [];
    return (await call('search_workspace_records',{query})).map(record => {
      const page = record.kind === 'task' ? 'tasks' : record.kind === 'invoice' ? 'invoices'
        : record.fields.version ? 'requirements' : 'req-pool';
      return {label:record.fields.title,hint:modules[page].title,result:true,
        run:()=> {
          if (record.kind !== 'invoice') { openRecordDetail(record); return; }
          navigateTo('invoices',true,undefined,()=>{
            const row=[...els.mainCanvas.querySelectorAll('.invoice-row')].find(item=>item.dataset.select===`invoice:${record.id}`);
            run(()=>invoices.action('invoice-open',record.id,row));
          });
        }};
    });
  }

  els.mainCanvas.addEventListener('toggle', event => {
    if(event.target.dataset?.iterationKey) iterations.toggle(event.target);
  },true);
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
  void Promise.resolve().then(() => load());
  return {
    pagePane, beforeRender, afterRender, renderExtra, timeline, groupTimeline, virtualizeTimeline, summary, handle, create, assign, editProperty, commands, searchCommands,
    pageRows, updateInvoiceView, preferredView,
    listGroupTotals,
    pageBeforeGrouping: () => state.activeView === 'list' && state.activeNav === 'tasks',
    isReady: () => ready,
    overview: () => store.overview,
    invoiceTotals: () => store.invoiceTotals,
    afterNavigation(callback) {
      const target = dataScope();
      if (ready && store.scope === target) callback();
      else run(async () => {
        let previous;
        while (!ready && dataScope() === target && pendingLoad && previous !== pendingLoad) {
          previous = pendingLoad;
          await previous;
        }
        if (dataScope() === target && ready && store.scope === target) callback();
      });
    }, rememberView, iterationCount: () => iterations.all().length,
    liveIterationCount: () => iterations.all().filter(x=>x.stage==='release').length,
    guardNavigation(nav, proceed) {
      if (documents && state.activeNav === 'documents' && nav !== 'documents') documents.guard(proceed);
      else proceed();
    },
    invoiceEntry,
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
    legend: type => (type==="iteration"?iterationStages:statuses(type)).map(([, label]) => [label, colors[label] || '#8d8d91']),
  };
}
