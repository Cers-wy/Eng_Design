import './styles/theme.css';
import './styles/app.css';
import './styles/work.css';
import './styles/invoices.css';
import './styles/tools.css';
import './styles/pickers.css';
import './styles/popovers.css';
import './styles/motion.css';

import { native } from './core/api.js';
import { installSpotlights, moveNavHighlight } from './core/motion.js';
import { createStore } from './core/store.js';
import { closeFilter } from './core/forms.js';
import { installTooltips } from './core/tooltips.js';
import { installPickers } from './core/pickers.js';
import { button, esc, head, icon, openModal, problemText, restoreControlFocus, say } from './core/ui.js';
import { dashboard } from './dashboard.js';
import { ledger } from './invoices/ledger.js';
import { about, getMode, settingsWorkspace } from './settings.js';
import { basicSettings } from './work/basic.js';
import { workWorkspace } from './work/workspace.js';
import { toolsWorkspace } from './tools.js';

const root = document.querySelector('#content');
const chrome = document.querySelector('#chrome-actions');
const chromeNav = document.querySelector('#chrome-navigation');
const workspaceTabs = document.querySelector('#workspace-tabs');
const footerContext = document.querySelector('#footer-context');
const side = document.querySelector('#side');
const scheme = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const store = createStore(redraw);
const invoices = ledger(store, redraw);
const work = workWorkspace(store, redraw, navigate);
const basic = basicSettings(store, redraw);
const settings = settingsWorkspace(store, redraw);
const tools = toolsWorkspace(redraw);
let view = 'dash';
let subnav = true;
let overviewOpen = true;
let tabs = ['dash'];
let history = ['dash'];
let historyIndex = 0;
const pagesMeta = {
  dash: ['主页', 'home', '工作台总览'],
  task: ['任务', 'tasks', '执行追踪与排期'],
  reqpool: ['需求池', 'requirement-pool', '收集与分配需求'],
  req: ['需求管理', 'requirement-management', '迭代与交付进度'],
  inv: ['发票', 'invoices', '发票台账与报销'],
  basic: ['基础设置', 'basic-settings'],
  tools: ['拓展工具', 'tools'],
  set: ['设置', 'settings'],
};
const closedNavGroups = new Set();
let renderedView;
let pageAnimation;
const hideTooltip = installTooltips();

const mac = navigator.platform.includes('Mac');
const footerSearch = document.querySelector('#footer-search');
footerSearch.innerHTML = button('shell-search', `查找记录（${mac ? '⌘ K' : 'Ctrl K'}）`, 'search', { plain: true });
footerSearch.firstElementChild.setAttribute('aria-keyshortcuts', 'Control+k Meta+k');
if (native && mac) document.body.classList.add('native-mac');

function darkMode() {
  const mode = getMode(store.preferences);
  return mode === 'dark' || (mode === 'system' && scheme.matches);
}

function useTheme() {
  const prefs = store.preferences;
  const dark = darkMode();
  document.body.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  chrome.innerHTML = button('shell-mode', dark ? '切换到浅色主题' : '切换到深色主题', dark ? 'sun' : 'moon', { plain: true }) +
    button('shell-about', '关于 Almanac', 'about', { plain: true });
}

function navItem(id, label, glyph) {
  return `<button type="button" class="nav-item" data-action="navigate:${id}" aria-label="${label}" title="${label}">${icon(glyph)}
    <span class="nav-label">${label}</span><span class="count" hidden aria-hidden="true"></span></button>`;
}

function navigation() {
  const collapsed = Boolean(store.preferences.collapsed);
  const reqActive = view === 'req' || view === 'reqpool';
  if (!side.firstElementChild) {
    side.innerHTML = `<span class="nav-highlight" aria-hidden="true" hidden></span>
    <div class="brand"><span class="logo">${icon('logo')}</span><span class="brand-name">Almanac</span>
      <div class="brand-actions">${button('shell-search', '查找记录', 'search', { plain: true })}
        ${button('shell-new-task', '快速新建任务', 'plus')}</div></div>
    <nav id="main-nav" aria-label="主导航">
      <div class="nav-section">
      ${navItem('dash', '主页', 'home')}${navItem('task', '任务', 'tasks')}</div>
      <div class="nav-branch">
        <button type="button" class="nav-item" data-action="shell-requirements" aria-label="需求"
          aria-expanded="false" aria-controls="requirements-nav" title="需求"><span class="nav-label">需求</span><span class="chevron">${icon('right')}</span></button>
        <div class="subnav" id="requirements-nav"><div class="subnav-items">
          ${navItem('reqpool', '需求池', 'requirement-pool')}${navItem('req', '需求管理', 'requirement-management')}
        </div></div>
      </div>
      ${button('shell-nav-group:finance', '财务', 'down', { plain: true, text: true, className: 'nav-caption', controls: 'nav-finance' })}
      <div id="nav-finance" class="nav-section">${navItem('inv', '发票', 'invoices')}</div>
      ${button('shell-nav-group:manage', '管理', 'down', { plain: true, text: true, className: 'nav-caption', controls: 'nav-manage' })}
      <div id="nav-manage" class="nav-section">${navItem('basic', '基础设置', 'basic-settings')}${navItem('tools', '拓展工具', 'tools')}</div>
    </nav>
    <nav class="nav-bottom" aria-label="软件设置">${navItem('set', '设置', 'settings')}</nav>`;
    chromeNav.innerHTML = button('shell-collapse', '收起导航', 'sidebar-collapse', { plain: true, controls: 'main-nav' }) +
      button('shell-history:-1', '后退', 'left', { plain: true }) +
      button('shell-history:1', '前进', 'right', { plain: true }) +
      `<div class="actions collapsed-tools" hidden>${button('shell-search', '查找记录', 'search', { plain: true })}
        ${button('shell-new-task', '快速新建任务', 'plus', { plain: true })}</div>`;
  }
  const previous = side.querySelector('.nav-item.active');
  side.classList.toggle('collapsed', collapsed);
  chromeNav.querySelector('.collapsed-tools').hidden = !collapsed;
  for (const id of ['finance', 'manage']) {
    const group = side.querySelector(`#nav-${id}`);
    const expanded = collapsed || !closedNavGroups.has(id);
    group.hidden = !expanded;
    side.querySelector(`[aria-controls="nav-${id}"]`).setAttribute('aria-expanded', String(expanded));
  }
  const toggle = chromeNav.firstElementChild;
  if (toggle.getAttribute('aria-expanded') !== String(!collapsed)) {
    const label = collapsed ? '展开导航' : '收起导航';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.innerHTML = icon(collapsed ? 'sidebar-expand' : 'sidebar-collapse');
  }
  const requirements = store.all('requirement');
  const assigned = requirements.filter(item => item.fields.version).length;
  const counts = { inv: store.all('invoice').length, task: store.all('task').length, req: assigned, reqpool: requirements.length - assigned };
  for (const item of side.querySelectorAll('[data-action^="navigate:"]')) {
    const id = item.dataset.action.slice('navigate:'.length);
    item.classList.toggle('active', view === id);
    if (view === id) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
    const count = item.querySelector('.count');
    count.hidden = !counts[id];
    count.textContent = counts[id] || '';
  }
  const branch = side.querySelector('[data-action="shell-requirements"]');
  branch.classList.toggle('branch-active', reqActive && (collapsed || subnav));
  branch.classList.toggle('active', reqActive && !collapsed && !subnav);
  branch.setAttribute('aria-expanded', String(collapsed || subnav));
  side.querySelector('.subnav').inert = !collapsed && !subnav;
  const next = side.querySelector('.nav-item.active');
  moveNavHighlight(side, previous, next);
}

const viewScopes = ['data-work-view', 'data-calendar-mode', 'data-settings-group', 'data-basic-group'];

function animateView(element, moduleChanged) {
  const start = moduleChanged && pageAnimation?.playState === 'running' ? Number(getComputedStyle(root).opacity) : .72;
  if (moduleChanged) pageAnimation?.cancel();
  if (reducedMotion.matches) return;
  const animation = element.animate([{ opacity: start }, { opacity: 1 }], {
    duration: moduleChanged ? 200 : 160, easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
  });
  if (moduleChanged) pageAnimation = animation;
}

function renderTabs() {
  workspaceTabs.innerHTML = tabs.map(page => {
    const [title, glyph] = pagesMeta[page];
    return `<div class="workspace-tab${view === page ? ' active' : ''}">
      <button type="button" class="workspace-tab-label" data-action="navigate:${page}" title="${title}" ${view === page ? 'aria-current="page"' : ''}>
        ${icon(glyph)}<span>${title}</span></button>
      ${page === 'dash' ? '' : button('shell-close-tab:' + page, '关闭' + title + '标签', 'close', { plain: true })}
    </div>`;
  }).join('');
  workspaceTabs.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  chromeNav.querySelector('[data-action="shell-history:-1"]').disabled = historyIndex === 0;
  chromeNav.querySelector('[data-action="shell-history:1"]').disabled = historyIndex === history.length - 1;
  footerContext.textContent = pagesMeta[view][0];
}

function redraw() {
  const before = viewScopes.map(attribute => root.querySelector(`[${attribute}]`)?.getAttribute(attribute));
  const scroll = root.scrollTop;
  const focus = document.activeElement;
  work.capture(root);
  closeFilter();
  hideTooltip();
  useTheme();
  navigation();
  renderTabs();
  const pages = { dash: () => dashboard(store, overviewOpen), task: () => work.render(view), reqpool: () => work.render(view),
    req: () => work.render(view), inv: invoices.render, basic: basic.render, tools: tools.render, set: settings.render };
  root.dataset.page = view;
  root.innerHTML = pages[view]();
  const [, glyph, description] = pagesMeta[view];
  const heading = root.querySelector('.page-head');
  if (heading) {
    heading.insertAdjacentHTML('afterbegin', `<span class="page-glyph">${icon(glyph)}</span>`);
    if (description) heading.querySelector('.actions')?.insertAdjacentHTML('beforebegin', `<span class="page-description">${description}</span>`);
  }
  root.scrollTop = scroll;
  work.connect(root);
  if (view === 'inv') invoices.connect(root);
  if (view === 'set') settings.connect(root);
  if (view === 'tools') tools.connect(root, focus?.matches('.cm-content'));
  if (renderedView && renderedView !== view) animateView(root, true);
  else {
    for (const [index, attribute] of viewScopes.entries()) {
      const element = root.querySelector(`[${attribute}]`);
      if (element && before[index] && before[index] !== element.getAttribute(attribute)) {
        animateView(element, false);
        break;
      }
    }
  }
  renderedView = view;
  if (focus && !focus.isConnected && !document.querySelector('dialog').open) restoreControlFocus(focus);
}

function navigate(page, remember = true) {
  if (!Object.hasOwn(pagesMeta, page)) return;
  if (remember && page !== view) {
    history = [...history.slice(0, historyIndex + 1), page];
    historyIndex = history.length - 1;
  }
  if (!tabs.includes(page)) tabs.push(page);
  view = page;
  if (page === 'basic' || page === 'tools') closedNavGroups.delete('manage');
  if (page === 'inv') closedNavGroups.delete('finance');
  if (page === 'req' || page === 'reqpool') subnav = true;
  root.scrollTop = 0;
  redraw();
  root.focus({ preventScroll: true });
}

function closeTab(page) {
  const index = tabs.indexOf(page);
  if (index < 1) return;
  tabs.splice(index, 1);
  if (view === page) navigate(tabs[index - 1]);
  else {
    renderTabs();
    workspaceTabs.querySelector('[aria-current]')?.focus({ preventScroll: true });
  }
}

function searchWorkspace() {
  const entries = [['task', '任务', 'tasks'], ['requirement', '需求', 'requirements'], ['invoice', '发票', 'invoices']];
  const search = openModal('查找记录', `<div class="field">
    <label class="field-label" for="workspace-search">标题或发票号码</label>
    <input id="workspace-search" type="search" autocomplete="off" autofocus>
    </div><div class="workspace-search-results" aria-live="polite"></div>`, {
    compact: true,
    onAction(action, _form, close) {
      if (!action.startsWith('show-result:')) return;
      const id = action.slice('show-result:'.length);
      const record = store.get(id);
      if (!record) return;
      close();
      if (record.kind === 'invoice') {
        navigate('inv');
        return invoices.action('invoice-open', id);
      }
      navigate(record.kind === 'task' ? 'task' : record.fields.version ? 'req' : 'reqpool');
      work.open(id);
    },
  });
  const input = search.form.querySelector('input');
  const results = search.form.querySelector('.workspace-search-results');
  input.addEventListener('input', () => {
    const query = input.value.trim().toLocaleLowerCase();
    const matches = query ? entries.flatMap(([kind, label, glyph]) => store.all(kind)
      .filter(record => [record.fields.title, record.fields.number].some(value =>
        String(value ?? '').toLocaleLowerCase().includes(query)))
      .map(record => ({ record, label, glyph }))).slice(0, 10) : [];
    results.innerHTML = matches.length ? matches.map(({ record, label, glyph }) =>
      `<button type="button" class="workspace-search-result" data-action="show-result:${esc(record.id)}">
        ${icon(glyph)}<span>${esc(record.fields.title)}</span><small>${label}</small></button>`).join('') :
      query ? '<p class="muted">没有找到匹配的记录</p>' : '';
  }, { signal: search.signal });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      search.close();
      return;
    }
    if (!['Enter', 'ArrowDown'].includes(event.key)) return;
    const first = results.firstElementChild;
    if (!first?.matches('button')) return;
    event.preventDefault();
    if (event.key === 'Enter') first.click();
    else first.focus();
  }, { signal: search.signal });
}

async function action(key, value, trigger) {
  if (key === 'navigate') return navigate(value);
  if (key === 'shell-close-tab') return closeTab(value);
  if (key === 'shell-history') {
    const next = historyIndex + Number(value);
    if (next >= 0 && next < history.length) {
      historyIndex = next;
      navigate(history[historyIndex], false);
    }
    return;
  }
  if (key === 'shell-overview') {
    overviewOpen = !overviewOpen;
    redraw();
    return;
  }
  if (key === 'shell-about') return about();
  if (key === 'shell-search') return searchWorkspace();
  if (key === 'shell-new-task') return work.createTask(trigger);
  if (key === 'shell-new-requirement') return work.action('work-add', undefined, 'reqpool', trigger);
  if (key === 'shell-nav-group') {
    if (closedNavGroups.has(value)) closedNavGroups.delete(value);
    else closedNavGroups.add(value);
    navigation();
    return;
  }
  if (key === 'shell-requirements') { subnav = !subnav; navigation(); return; }
  if (key === 'shell-collapse') return store.preference('collapsed', !store.preferences.collapsed);
  if (key === 'shell-mode') return store.preference('mode', darkMode() ? 'light' : 'dark');
  if (key.startsWith('work-') || key.startsWith('cal-')) return work.action(key, value, view, trigger);
  if (key.startsWith('invoice-')) return invoices.action(key, value, trigger);
  if (key.startsWith('basic-')) return basic.action(key, value, trigger);
  if (key.startsWith('tool-')) return tools.action(key, value, trigger);
  if (key.startsWith('settings-')) return settings.action(key, value, trigger);
}

document.addEventListener('click', event => {
  const target = event.target.closest('button[data-action]');
  if (!target || target.disabled || target.closest('dialog, .filter-popover')) return;
  const [key, ...rest] = target.dataset.action.split(':');
  if (key === 'work-open' && event.detail !== 0 && target.closest('[data-work-card]:not(.work-card)')) return;
  void action(key, rest.length ? rest.join(':') : undefined, target).catch(error => say(problemText(error)));
});
root.addEventListener('dblclick', event => {
  const card = event.target.closest('[data-work-card]');
  const target = event.target.closest('button');
  if (!card || (target && (card.matches('.work-card') || !target.dataset.action?.startsWith('work-open:')))) return;
  work.open(card.dataset.workCard, target || card.querySelector('[data-action^="work-open:"]'));
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || event.isComposing || document.querySelector('dialog').open || document.querySelector('.filter-popover')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    searchWorkspace();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.isContentEditable ||
    event.target.matches('input, select, textarea')) return;
  if (event.key === '[') chromeNav.querySelector('[data-action="shell-collapse"]')?.click();
  if (event.key === ']') root.querySelector('[data-action="shell-overview"], [data-action="work-close-inspector"]')?.click();
  if (event.key.toLowerCase() === 'c') {
    root.querySelector('.page-head [data-action="work-add"], .page-head [data-action="shell-new-task"], .page-head [data-action="invoice-import"]')?.click();
  }
});
root.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], .filter-popover') && work.closeInspector()) {
    event.preventDefault();
  }
});
root.addEventListener('click', event => { if (view === 'inv') invoices.click(event); });
root.addEventListener('change', event => {
  if (event.target.matches('[data-work-property]')) {
    void work.changeProperty(event.target).catch(error => say(problemText(error)));
  }
  if ((view === 'task' || view === 'req') && event.target.dataset.change === 'cal-date') {
    void work.action('cal-date', event.target.value, view).catch(error => say(problemText(error)));
  }
  if (view === 'inv' && event.target.dataset.change) invoices.change(event.target);
});
scheme.addEventListener('change', redraw);
installPickers();
installSpotlights(root);

root.innerHTML = head('Almanac') + '<p class="section-note" role="status">正在读取本地数据…</p>';
if (native) {
  void store.load().catch(error => {
    root.innerHTML = head('Almanac') + `<p class="inline-error" role="alert">${esc(problemText(error))}</p>`;
  });
} else redraw();
