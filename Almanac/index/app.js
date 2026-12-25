'use strict';

// Prevent platform menus; named application menus handle their own rows.
window.addEventListener('contextmenu', event => event.preventDefault(), { capture: true });

/**
 * 综合管理平台 · Linear 风格前端原型
 * 导航：主页 | 任务（列表/看板/甘特图） | 需求（需求池、需求：列表/看板/甘特图） | 发票
 * 按钮交互：纯图标按钮 + 鼠标悬停悬浮文字提示 (Tooltip)
 */

const RAW_ICONS = {
  home: '<svg class="ico" viewBox="0 0 24 24"><path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="M9.5 20.5v-6h5v6"/></svg>',
  tasks: document.querySelector('#sidebar-nav [data-nav="tasks"] svg').outerHTML,
  pool: '<svg class="ico" viewBox="0 0 24 24"><path d="M4 12 7 5h10l3 7v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zm0 0h4l1.5 2.5h5L16 12h4"/></svg>',
  req: '<svg class="ico" viewBox="0 0 24 24"><path d="m12 4 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5"/></svg>',
  invoice: '<svg class="ico" viewBox="0 0 24 24"><path d="M6 3.5h12v17l-2.5-1.6L13 20.5l-2.5-1.6L8 20.5 6 19.2z"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/></svg>',
  list: '<svg class="ico" viewBox="0 0 24 24"><path d="M4 5h16M4 10h16M4 15h16M4 20h16" stroke-width="2.4"/></svg>',
  board: '<svg class="ico" viewBox="0 0 24 24"><path d="M4 4h6v4H4zm10 0h6v4h-6zM4 10h6v4H4zm10 0h6v4h-6zM4 16h6v4H4zm10 0h6v4h-6z" fill="currentColor" stroke="none"/></svg>',
  gantt: '<svg class="ico" viewBox="0 0 24 24"><path d="M4 4h9v4H4zm4 6h12v4H8zm-2 6h10v4H6z" fill="currentColor" stroke="none"/></svg>',
  group: '<svg class="ico" viewBox="0 0 24 24"><rect x="3.5" y="4" width="17" height="5" rx="1.2"/><rect x="3.5" y="11" width="17" height="9" rx="1.2"/></svg>',
  arrowOut: '<svg class="ico" viewBox="0 0 24 24"><path d="M7 17 17 7M9 7h8v8"/></svg>',
  arrowIn: '<svg class="ico" viewBox="0 0 24 24"><path d="M17 7 7 17M15 17H7V9"/></svg>',
  status: '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 13.8 3.5-5.5 3.5 5.5"/></svg>',
  calendar: '<svg class="ico" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="3.5"/><path d="M4 10h16"/></svg>',
  plus: '<svg class="ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  search: '<svg class="ico" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.8"/><path d="m15 15 4.6 4.6"/></svg>',
  arrowRight: '<svg class="ico" viewBox="0 0 24 24"><path d="M5 12h14m-5-5 5 5-5 5"/></svg>',
  back: '<svg class="ico" viewBox="0 0 24 24"><path d="M19 12H5m5-5-5 5 5 5"/></svg>',
  chevDown: '<svg class="ico chev" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>',
};

const ICONS = (() => {
  const defs = [];
  const map = {};
  for (const [key, raw] of Object.entries(RAW_ICONS)) {
    const open = raw.match(/<svg\b([^>]*)>/);
    const body = raw.replace(/^[\s\S]*?<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
    const attrs = open ? open[1] : '';
    const viewBox = attrs.match(/\bviewBox="([^"]+)"/)?.[1] || '0 0 24 24';
    const cls = attrs.match(/\bclass="([^"]+)"/)?.[1] || 'ico';
    const keep = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']
      .map(name => {
        const m = attrs.match(new RegExp(`\\b${name}="([^"]+)"`));
        return m ? `${name}="${m[1]}"` : '';
      }).filter(Boolean).join(' ');
    defs.push(`<symbol id="alm-p-${key}" viewBox="${viewBox}"${keep ? ' ' + keep : ''}>${body}</symbol>`);
    map[key] = `<svg class="${cls}" viewBox="${viewBox}"${keep ? ' ' + keep : ''} aria-hidden="true"><use href="#alm-p-${key}"/></svg>`;
  }
  const host = document.createElement('div');
  host.innerHTML = `<svg id="almanac-proto-sprite" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"><defs>${defs.join('')}</defs></svg>`;
  document.body.prepend(host.firstElementChild);
  return map;
})();

const MODULES = {
  home: {
    title: '主页', icon: 'home', createLabel: '快速新建',
    views: [{ id: 'overview', label: '工作台视图', icon: 'home' }],
  },
  tasks: {
    title: '任务', icon: 'tasks', createLabel: '新建任务',
    views: [
      { id: 'board', label: '看板视图', icon: 'board' },
      { id: 'list', label: '列表视图', icon: 'list' },
      { id: 'gantt', label: '甘特图视图', icon: 'gantt' },
    ],
  },
  'req-pool': {
    title: '需求', icon: 'pool', createLabel: '录入需求',
    views: [
      { id: 'list', label: '全部需求', icon: 'list' },
      { id: 'source', label: '按来源分组', icon: 'group' },
    ],
  },
  requirements: {
    title: '需求', icon: 'req', createLabel: '新建需求',
    views: [
      { id: 'board', label: '阶段看板', icon: 'board' },
      { id: 'list', label: '列表视图', icon: 'list' },
      { id: 'gantt', label: '甘特图视图', icon: 'gantt' },
    ],
  },
  invoices: {
    title: '发票', icon: 'invoice', createLabel: '新增发票',
    views: [
      { id: 'all', label: '全部发票', icon: 'list' },
      { id: 'out', label: '销项发票', icon: 'arrowOut' },
      { id: 'in', label: '进项发票', icon: 'arrowIn' },
    ],
  },
};

let integration;

const COLOR_MAP = {
  '待开始': '#6f717a',
  '进行中': '#d8ab14',
  '已完成': '#6268d7',
  '待评估': '#d8ab14',
  '已采纳': '#48a66e',
  '暂缓': '#6f717a',
  '待排期': '#6f717a',
  '设计中': '#2e9cab',
  '开发中': '#d8ab14',
  '已上线': '#48a66e',
  '待审核': '#d8ab14',
  '已开具': '#48a66e',
  '已归档': '#6268d7',
  '紧急': '#db5460',
  '高': '#e2993b',
  '中': '#f1c015',
  '低': '#8f8f97',
};

const TODAY_ISO = '2026-12-02';
const GANTT_START_ISO = '2026-11-25';
const GANTT_DAYS = 26; // 2026-11-25 ~ 2026-12-20

const state = {
  activeNav: 'home',
  activeView: 'overview',
  sidebarCollapsed: false,
  inspectorOpen: true,
  filterValue: '全部',
  summaryTab: 'tasks',
  selected: null,

  tasks: [
    { id: 'TSK-101', title: '完成新版发票审批流接口联调', status: '进行中', priority: '高', reqId: 'REQ-201', owner: '陈明', startDate: '2026-11-30', endDate: '2026-12-06', desc: '对接财务系统发票校验接口，补齐异常重试与日志记录。' },
    { id: 'TSK-102', title: '梳理需求池评审评分维度与权限规则', status: '进行中', priority: '中', reqId: 'REQ-202', owner: '林雪', startDate: '2026-12-01', endDate: '2026-12-08', desc: '明确产品经理与业务方在需求池中的转入、驳回权限。' },
    { id: 'TSK-103', title: '修复多标签切换时筛选条件未重置的问题', status: '待开始', priority: '高', reqId: 'REQ-203', owner: '周航', startDate: '2026-12-05', endDate: '2026-12-11', desc: '切换不同模块标签时保持各自独立的筛选状态。' },
    { id: 'TSK-104', title: '导出 Q4 销项发票明细汇总表', status: '待开始', priority: '中', reqId: '-', owner: '苏晴', startDate: '2026-12-08', endDate: '2026-12-14', desc: '按客户维度汇总 Q4 已开具专票与普票金额。' },
    { id: 'TSK-105', title: '上线主页工作台关键指标卡片组件', status: '已完成', priority: '中', reqId: 'REQ-204', owner: '陈明', startDate: '2026-11-26', endDate: '2026-12-01', desc: '完成暗色主题指标卡与右侧趋势图联动。' },
  ],

  reqPool: [
    { id: 'POOL-011', title: '支持发票 PDF / OFD 批量上传并自动 OCR 识别抬头与税额', source: '财务部', priority: '紧急', status: '待评估', submitter: '苏晴', date: '12月02日', desc: '减少人工逐条录入发票信息的时间，提高月结对账效率。' },
    { id: 'POOL-012', title: '任务看板支持按负责人泳道分组展示', source: '研发团队', priority: '高', status: '待评估', submitter: '周航', date: '12月01日', desc: '方便周会快速查看每位成员当前在手任务负载。' },
    { id: 'POOL-013', title: '需求详情页支持关联多张合同与发票记录', source: '大客户部', priority: '高', status: '待评估', submitter: '林雪', date: '11月29日', desc: '打通从需求立项到回款开票的端到端追踪。' },
    { id: 'POOL-014', title: '工作台增加企业微信 / 飞书每日待办推送', source: '运营团队', priority: '中', status: '暂缓', submitter: '王磊', date: '11月26日', desc: '每日 9:30 自动推送当日到期任务与待审发票。' },
  ],

  requirements: [
    { id: 'REQ-201', title: '发票审批流与电子发票台账管理 V1.2', stage: '开发中', priority: '紧急', module: '财务模块', owner: '陈明', release: 'V2.4', progress: 72, startDate: '2026-11-27', endDate: '2026-12-09', desc: '实现销项/进项发票全生命周期管理、状态流转与金额汇总统计。' },
    { id: 'REQ-202', title: '需求池一键纳入迭代与来源追踪', stage: '设计中', priority: '高', module: '需求模块', owner: '林雪', release: 'V2.4', progress: 45, startDate: '2026-12-01', endDate: '2026-12-13', desc: '规范需求池到正式需求排期的流转闭环，保留原始提出人信息。' },
    { id: 'REQ-203', title: '任务中心支持列表/看板/甘特图三视图', stage: '待排期', priority: '中', module: '任务模块', owner: '周航', release: 'V2.5', progress: 15, startDate: '2026-12-07', endDate: '2026-12-18', desc: '提供高效键盘流与甘特排期视图，提升日常协作速度。' },
    { id: 'REQ-204', title: '综合管理平台主页驾驶舱与全局命令面板', stage: '已上线', priority: '高', module: '基础框架', owner: '陈明', release: 'V2.3', progress: 100, startDate: '2026-11-25', endDate: '2026-12-01', desc: '汇总任务、需求与发票核心指标，支持 Ctrl+K 快速跳转。' },
  ],

  invoices: [
    { id: 'INV-2026-089', title: '华东云计算平台年度服务费', company: '星辰云科技有限公司', direction: '销项', type: '专票', amount: 48600.00, taxRate: '6%', status: '已开具', date: '2026-12-01', taxNo: '' },
    { id: 'INV-2026-090', title: '企业级研发协作软件定制费（二期）', company: '远景智能装备集团', direction: '销项', type: '专票', amount: 125000.00, taxRate: '6%', status: '待审核', date: '2026-12-02', taxNo: '' },
    { id: 'INV-2026-091', title: '11月云服务器与 CDN 资源账单', company: '演示云计算有限公司', direction: '进项', type: '专票', amount: 14280.50, taxRate: '6%', status: '已归档', date: '2026-11-28', taxNo: '' },
    { id: 'INV-2026-092', title: '办公设备采购及差旅费用报销', company: '演示设备销售有限公司', direction: '进项', type: '普票', amount: 6850.00, taxRate: '13%', status: '待审核', date: '2026-12-02', taxNo: '' },
    { id: 'INV-2026-093', title: '年度安全渗透测试咨询服务', company: '磐石网络安全研究院', direction: '销项', type: '普票', amount: 32000.00, taxRate: '6%', status: '已开具', date: '2026-11-25', taxNo: '' },
  ],
};

// DOM 引用
const els = {
  shell: document.getElementById('app'),
  sidebarNav: document.getElementById('sidebar-nav'),
  locationIcon: document.getElementById('location-icon'),
  locationTitle: document.getElementById('location-title'),
  btnCreate: document.getElementById('btn-primary-create'),
  btnInspector: document.getElementById('btn-inspector'),
  btnFilter: document.getElementById('btn-filter'),
  btnDisplay: document.querySelector('[data-action="display-menu"]'),
  viewTabs: document.getElementById('view-tabs'),
  workspaceBody: document.getElementById('workspace-body'),
  mainCanvas: document.getElementById('main-canvas'),
  inspector: document.getElementById('inspector'),
  detailDrawer: document.getElementById('detail-drawer'),
  modal: document.getElementById('modal'),
  toast: document.getElementById('toast'),
};

let activeMenu = null;
let menuTrigger = null;
const navigationHistory = [{ nav: 'home', view: 'overview', filter: '全部' }];
let historyIndex = 0;
let toastTimer = null;

function esc(str) {
  return String(str).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtMoney(num) {
  return '¥' + Number(num || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtShortDate(iso) {
  if (!iso) return '-';
  const [, m, d] = iso.split('-');
  return `${Number(m)}月${Number(d)}日`;
}

function parseIsoDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function diffDays(aIso, bIso) {
  return Math.round((parseIsoDay(bIso) - parseIsoDay(aIso)) / 86400000);
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2400);
}

function closeMenu(restoreFocus = false) {
  if (!activeMenu) return;
  const trigger = menuTrigger;
  activeMenu.remove();
  activeMenu = null;
  menuTrigger = null;
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function openMenu(trigger, entries) {
  if (!trigger?.isConnected || !entries.length) return;
  if (activeMenu && menuTrigger === trigger) { closeMenu(true); return; }
  closeMenu();
  hideTooltip();
  const menu = document.createElement('div');
  menu.className = 'floating-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', trigger.getAttribute('aria-label') || '操作菜单');
  const items = entries.map(([label, onSelect, rightHint]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.tabIndex = -1;
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('aria-label', label);
    btn.innerHTML = `<span>${esc(label)}</span>${rightHint ? `<span class="muted">${esc(rightHint)}</span>` : ''}`;
    btn.addEventListener('click', () => { closeMenu(true); onSelect(); });
    menu.appendChild(btn);
    return btn;
  });
  menu.addEventListener('keydown', event => {
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    const target = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      items[target].focus();
    }
  });
  document.body.appendChild(menu);
  const rect = trigger.getBoundingClientRect();
  const top = rect.bottom + 6;
  const below = window.innerHeight - top - 8;
  const above = rect.top - 14;
  const openAbove = menu.scrollHeight > below && above > below;
  menu.style.maxHeight = `${Math.max(32, openAbove ? above : below)}px`;
  const left = trigger.id === 'btn-filter' ? rect.right - menu.offsetWidth : rect.left;
  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${openAbove ? rect.top - menu.offsetHeight - 6 : top}px`;
  activeMenu = menu;
  menuTrigger = trigger;
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'true');
  items[0].focus({ preventScroll: true });
}

/* ==========================================================================
   全局悬浮文字提示 (Tooltip)
   ========================================================================== */
const tooltipEl = document.createElement('div');
tooltipEl.className = 'floating-tooltip';
tooltipEl.setAttribute('role', 'tooltip');
document.body.appendChild(tooltipEl);

function hideTooltip() {
  tooltipEl.classList.remove('is-visible');
  if (tooltipEl.matches(':popover-open')) tooltipEl.hidePopover();
  if (tooltipEl.hasAttribute('popover')) {
    tooltipEl.removeAttribute('popover');
    document.body.appendChild(tooltipEl);
  }
}

function showTooltipFor(target) {
  const text = target.dataset.tooltip;
  if (!text) return;
  // 侧边栏展开时，导航项本身已有文字，不重复弹提示；折叠后才显示提示
  if (!state.sidebarCollapsed && (target.classList.contains('nav-item') || target.closest('.pref-rail'))) return;

  if (integration) {
    const layer = target.closest('dialog[open], .filter-popover, .picker');
    if (layer && tooltipEl.parentElement !== layer) {
      tooltipEl.popover = 'manual';
      layer.appendChild(tooltipEl);
      tooltipEl.showPopover();
    } else if (!layer && tooltipEl.hasAttribute('popover')) {
      hideTooltip();
    }
  }
  tooltipEl.textContent = text;
  tooltipEl.classList.add('is-visible');
  const rect = target.getBoundingClientRect();
  const tipRect = tooltipEl.getBoundingClientRect();
  const pos = target.dataset.tooltipPos || 'top';

  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  let top = rect.top - tipRect.height - 8;

  if (pos === 'bottom' || top < 8) {
    top = rect.bottom + 8;
  }
  if (pos === 'right') {
    left = rect.right + 10;
    top = rect.top + rect.height / 2 - tipRect.height / 2;
  }

  left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
  top = Math.max(8, Math.min(top, window.innerHeight - tipRect.height - 8));
  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top}px`;
}

document.addEventListener('mouseover', e => {
  const target = e.target.closest('[data-tooltip]');
  if (target) showTooltipFor(target);
  else hideTooltip();
});
document.addEventListener('mouseout', e => {
  if (!e.relatedTarget || !e.relatedTarget.closest?.('[data-tooltip]')) hideTooltip();
});
document.addEventListener('focusin', e => {
  const target = e.target.closest?.('[data-tooltip]');
  if (target) showTooltipFor(target);
});
document.addEventListener('focusout', hideTooltip);

/* ==========================================================================
   外壳状态渲染
   ========================================================================== */

let highlightedModule='home';
function renderSidebarState() {
  if(state.activeNav!=='settings') highlightedModule=state.activeNav;
  if (els.shell.classList.contains('sidebar-collapsed') !== state.sidebarCollapsed) {
    settleNavMotion();
    for (const group of els.sidebarNav.querySelectorAll('.nav-group')) {
      if (state.sidebarCollapsed) {
        group.toggleAttribute('data-restore-closed', !group.open);
        group.open = true;
      } else if (group.hasAttribute('data-restore-closed')) {
        group.open = !!group.querySelector(`[data-nav="${highlightedModule}"]`);
        group.removeAttribute('data-restore-closed');
      }
    }
    els.shell.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  }
  els.sidebarNav.parentElement.querySelectorAll('.nav-item').forEach(btn => {
    if (btn.dataset.nav === highlightedModule) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  const backBtn = document.querySelector('[data-action="nav-back"]');
  const fwdBtn = document.querySelector('[data-action="nav-forward"]');
  if (backBtn) backBtn.disabled = historyIndex <= 0;
  if (fwdBtn) fwdBtn.disabled = historyIndex >= navigationHistory.length - 1;
}

function renderOverviewVisibility() {
  const home = state.activeNav === 'home';
  const open = home && state.inspectorOpen;
  els.workspaceBody.classList.toggle('overview-layout', home);
  els.workspaceBody.classList.toggle('no-inspector', !open);
  els.inspector.hidden = !home;
  els.inspector.inert = !open;
  if (home) els.btnInspector.setAttribute('aria-pressed', String(open));
}

let headerModule;
const headerModuleCache = new Map();

function renderHeaderState() {
  const mod = MODULES[state.activeNav] || MODULES.home;
  els.shell.dataset.activeModule = state.activeNav;
  if (headerModule !== mod) {
    let cached = headerModuleCache.get(mod);
    if (!cached) {
      const iconHost = document.createElement('span');
      iconHost.innerHTML = ICONS[mod.icon];
      const tabsHost = document.createElement('div');
      tabsHost.innerHTML = mod.views.map(v =>
        `<button type="button" class="view-tab-icon" data-view="${v.id}" aria-pressed="false" aria-label="${esc(v.label)}" data-tooltip="${esc(v.label)}" data-tooltip-pos="bottom">${ICONS[v.icon]}</button>`
      ).join('');
      cached = { icon: [...iconHost.childNodes], tabs: [...tabsHost.children] };
      headerModuleCache.set(mod, cached);
    }
    els.locationIcon.replaceChildren(...cached.icon);
    els.locationTitle.textContent = mod.title;
    els.viewTabs.hidden = mod.views.length < 2;
    els.viewTabs.replaceChildren(...cached.tabs);
    headerModule = mod;
  }

  els.btnCreate.hidden = state.activeNav === 'home';
  els.btnCreate.setAttribute('aria-label', mod.createLabel);
  els.btnCreate.dataset.tooltip = `${mod.createLabel} (C)`;
  els.btnInspector.setAttribute('aria-pressed', String(state.inspectorOpen));

  // 在同模块内只更新选中态，保留原来的图标节点和键盘焦点。
  for (const tab of els.viewTabs.children) {
    const pressed = String(state.activeView === tab.dataset.view);
    if (tab.getAttribute('aria-pressed') !== pressed) tab.setAttribute('aria-pressed', pressed);
  }

  els.btnFilter.dataset.tooltip = `筛选：${state.filterValue}`;
  els.btnFilter.classList.toggle('has-filter', state.filterValue !== '全部');

  // 仅主页默认展示右侧概览面板；其余模块默认全宽展示，点击条目弹出右侧详情抽屉
  renderOverviewVisibility();

  const isHome = state.activeNav === 'home';
  els.btnFilter.hidden = isHome;
  const hasDrawer = Boolean(state.selected);
  els.btnInspector.hidden = !isHome && (!hasDrawer || state.activeView === 'calendar');
  els.btnInspector.setAttribute('aria-controls', isHome ? 'inspector' : 'detail-drawer');
  els.btnInspector.setAttribute('aria-pressed', String(isHome ? state.inspectorOpen : hasDrawer));
  els.btnInspector.dataset.tooltip = isHome
    ? '展开/收起右侧概览面板 ( ] )'
    : '关闭详情抽屉 (Esc)';
}

/* ==========================================================================
   通用甘特图渲染 (任务 & 需求)
   ========================================================================== */

function renderGanttView(items, type) {
  const dayWidth = 38;
  const date = integration?.timeline(items, type) || { start: GANTT_START_ISO, today: TODAY_ISO, days: GANTT_DAYS };
  const startDate = parseIsoDay(date.start);
  const weekNames = ['日', '一', '二', '三', '四', '五', '六'];
  const days = [];
  for (let i = 0; i < date.days; i++) {
    const d = new Date(startDate.getTime() + i * 86400000);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dow = d.getDay();
    days.push({
      iso,
      dayNum: d.getDate(),
      monthTag: d.getDate() === 1 || i === 0 ? `${d.getMonth() + 1}月` : weekNames[dow],
      isWeekend: dow === 0 || dow === 6,
      isToday: iso === date.today,
    });
  }

  const todayIdx = diffDays(date.start, date.today);
  const todayLeft = (todayIdx + 0.5) * dayWidth;
  const trackWidth = date.days * dayWidth;
  const weekendOffset = ((6 - startDate.getDay() + 7) % 7) * dayWidth;

  const renderRow = item => {
    if (item.group) return item.markup;
    const statusText = type === 'task' ? item.status : item.stage;
    const color = COLOR_MAP[statusText] || '#6268d7';
    const progress = type === 'req'
      ? item.progress
      : (item.status === '已完成' ? 100 : item.status === '进行中' ? 55 : 0);

    const startOffset = Math.max(0, diffDays(date.start, item.startDate || item.endDate || date.start));
    const endOffset = Math.min(date.days - 1, diffDays(date.start, item.endDate || item.startDate || date.start));
    const span = Math.max(1, endOffset - startOffset + 1);
    const barLeft = startOffset * dayWidth + 3;
    const barWidth = span * dayWidth - 6;
    const tip = type==='iteration' ? `${item.title} · ${item.startDate} 至 ${item.endDate}` : `${item.title} · ${statusText} · ${fmtShortDate(item.startDate)} ~ ${fmtShortDate(item.endDate)} (${progress}%)`;

    return `
      <div class="gantt-row ${isSelected(type, item.id) ? 'is-selected' : ''}">
        <button type="button" class="gantt-left-cell" data-select="${type}:${item.id}">
          <span class="dot" style="--dot:${color}"></span>
          <span class="gantt-title">${esc(item.title)}</span>
          ${type==='iteration' ? '' : `<span class="avatar-dot" data-tooltip="负责人：${esc(item.owner)}">${esc(item.owner[0])}</span>`}
        </button>
        <div class="gantt-track" style="width:${trackWidth}px;">
          ${item.startDate || item.endDate ? `<button type="button" class="gantt-bar" data-select="${type}:${item.id}" data-tooltip="${esc(tip)}" style="left:${barLeft}px;width:${barWidth}px;background:${color}38;border-color:${color}88;">
            <span class="gantt-bar-progress" style="width:${progress}%;background:${color}80;"></span>
            <span class="gantt-bar-label">${esc(item.title)}</span>
          </button>` : '<span class="muted">未排期</span>'}
        </div>
      </div>
    `;
  };
  const rowsHtml = integration?.virtualizeTimeline(items, renderRow) ?? items.map(renderRow).join('');

  const legendItems = integration?.legend(type) || (type === 'task'
    ? [['待开始', COLOR_MAP['待开始']], ['进行中', COLOR_MAP['进行中']], ['已完成', COLOR_MAP['已完成']]]
    : [['待排期', COLOR_MAP['待排期']], ['设计中', COLOR_MAP['设计中']], ['开发中', COLOR_MAP['开发中']], ['已上线', COLOR_MAP['已上线']]]);

  els.mainCanvas.innerHTML = `
    <div class="gantt-wrap">
      <div class="gantt-scroller" tabindex="0" role="region" aria-label="甘特图时间轴" data-days="${date.days}" style="--gantt-day-width:${dayWidth}px;--gantt-weekend-offset:${weekendOffset}px;">
        <div class="gantt-table">
          <div class="gantt-header">
            <div class="gantt-left-head">
              <span>${type === 'task' ? '任务名称' : type === 'iteration' ? '迭代计划' : '需求名称'} (${items.filter(item => !item.group).length})</span>
              <span class="muted">排期</span>
            </div>
            <div class="gantt-days-head" style="width:${trackWidth}px;">
              ${days.map(d => `
                <div class="gantt-day-cell ${d.isWeekend ? 'is-weekend' : ''} ${d.isToday ? 'is-today' : ''}" data-tooltip="${d.isToday ? '今天 (' + d.iso + ')' : d.iso}" data-tooltip-pos="bottom">
                  <span>${d.monthTag}</span>
                  <span class="day-num">${d.dayNum}</span>
                </div>
              `).join('')}
            </div>
          </div>
          <div class="gantt-body${items.some(item => item.group) ? ' has-groups' : ''}">
            ${todayIdx >= 0 && todayIdx < date.days ? `<div class="gantt-today-line" style="left:${270 + todayLeft}px;"></div>` : ''}
            ${rowsHtml || '<div style="padding:32px;color:var(--text-muted);">当前筛选条件下暂无排期记录</div>'}
          </div>
        </div>
      </div>
      <div class="gantt-legend">
        ${legendItems.map(([label, c]) => `<span class="gantt-legend-item"><span class="dot" style="--dot:${c}"></span>${label}</span>`).join('')}
        <span class="gantt-legend-item" style="margin-left:auto;"><span class="dot" style="--dot:var(--accent-indigo)"></span>竖线表示今日 (${fmtShortDate(date.today)})</span>
      </div>
    </div>
  `;
}

/* ==========================================================================
   五大业务页面渲染
   ========================================================================== */

let homeShell;

function renderHomePage() {
  const overview = integration?.overview?.();
  const activeTasks = overview?.recentTasks ?? state.tasks.filter(t => !(t.done ?? (t.status === '已完成')));
  const pendingPool = overview?.recentPool ?? state.reqPool.filter(p => p.status === '待评估');
  const activeReqs = state.requirements.filter(r => !(r.done ?? (r.stage === '已上线')));
  const pendingInvoices = state.invoices.filter(i => i.recognitionFailed ?? (i.status === '待审核'));
  const totalOutAmount = overview ? overview.outInvoiceCents / 100 : state.invoices.filter(i => i.direction === '销项').reduce((s, i) => s + (i.amount ?? 0), 0);

  if (!homeShell) {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="home-container">
        <div class="home-header">
          <div>
            <h1>工作台主页</h1>
            <p>统一管理日常任务、需求收集、迭代计划与财务发票台账</p>
          </div>
          <div class="quick-bar">
            <button type="button" class="icon-btn quiet-action" data-action="create-task" aria-label="新建任务" data-tooltip="新建任务">${ICONS.tasks}</button>
            <button type="button" class="icon-btn quiet-action" data-action="create-pool" aria-label="录入需求" data-tooltip="录入需求">${ICONS.pool}</button>
            <button type="button" class="icon-btn quiet-action" data-action="create-req" aria-label="新建迭代" data-tooltip="新建迭代">${ICONS.req}</button>
            <button type="button" class="icon-btn quiet-action" data-action="create-invoice" aria-label="新增发票" data-tooltip="新增发票">${ICONS.invoice}</button>
          </div>
        </div>
        <section class="kpi-grid">
          <button type="button" class="kpi-card" data-nav="tasks">
            <span class="kpi-label"><span>进行中 / 待办任务</span><span>${ICONS.tasks}</span></span>
            <span class="kpi-value" data-home-kpi="task-open"></span>
            <span class="kpi-foot" data-home-kpi="task-foot"></span>
          </button>
          <button type="button" class="kpi-card" data-nav="req-pool">
            <span class="kpi-label"><span>待纳入需求</span><span>${ICONS.pool}</span></span>
            <span class="kpi-value" data-home-kpi="pool-open"></span>
            <span class="kpi-foot">可纳入项目迭代</span>
          </button>
          <button type="button" class="kpi-card" data-nav="requirements">
            <span class="kpi-label"><span>项目迭代</span><span>${ICONS.req}</span></span>
            <span class="kpi-value" data-home-kpi="iter-count"></span>
            <span class="kpi-foot" data-home-kpi="iter-foot"></span>
          </button>
          <button type="button" class="kpi-card" data-nav="invoices">
            <span class="kpi-label"><span>销项发票总额</span><span>${ICONS.invoice}</span></span>
            <span class="kpi-value" style="font-size:18px;" data-home-kpi="inv-total"></span>
            <span class="kpi-foot" data-home-kpi="inv-foot"></span>
          </button>
        </section>
        <section class="home-split">
          <div class="panel-card">
            <div class="panel-head">
              <span>近期重点任务</span>
              <button type="button" class="icon-btn" data-nav="tasks" aria-label="查看全部任务" data-tooltip="查看全部任务">${ICONS.arrowRight}</button>
            </div>
            <div data-home-list="tasks"></div>
          </div>
          <div style="display:grid;gap:16px;">
            <div class="panel-card">
              <div class="panel-head">
                <span>需求待纳入</span>
                <button type="button" class="icon-btn" data-nav="req-pool" aria-label="进入需求" data-tooltip="进入需求">${ICONS.arrowRight}</button>
              </div>
              <div data-home-list="pool"></div>
            </div>
            <div class="panel-card">
              <div class="panel-head">
                <span>${integration ? '识别失败的发票' : '待审核发票'}</span>
                <button type="button" class="icon-btn" data-nav="invoices" aria-label="进入发票台账" data-tooltip="进入发票台账">${ICONS.arrowRight}</button>
              </div>
              <div data-home-list="invoices"></div>
            </div>
          </div>
        </section>
      </div>`;
    const root = host.firstElementChild;
    const q = sel => root.querySelector(sel);
    homeShell = {
      root,
      taskOpen: q('[data-home-kpi="task-open"]'),
      taskFoot: q('[data-home-kpi="task-foot"]'),
      poolOpen: q('[data-home-kpi="pool-open"]'),
      iterCount: q('[data-home-kpi="iter-count"]'),
      iterFoot: q('[data-home-kpi="iter-foot"]'),
      invTotal: q('[data-home-kpi="inv-total"]'),
      invFoot: q('[data-home-kpi="inv-foot"]'),
      tasksBox: q('[data-home-list="tasks"]'),
      poolBox: q('[data-home-list="pool"]'),
      invBox: q('[data-home-list="invoices"]'),
      lastTasks: '', lastPool: '', lastInv: '',
    };
  }

  homeShell.taskOpen.textContent = String(overview?.taskOpen ?? activeTasks.length);
  homeShell.taskFoot.textContent = `共 ${overview?.taskTotal ?? state.tasks.length} 项任务 · 支持甘特图`;
  homeShell.poolOpen.textContent = String(overview?.pendingPool ?? pendingPool.length);
  homeShell.iterCount.textContent = String(overview?.iterations ?? integration?.iterationCount() ?? activeReqs.length);
  homeShell.iterFoot.textContent = `已上线 ${overview?.releasedIterations ?? (integration ? integration.liveIterationCount() : state.requirements.length - activeReqs.length)} 个版本`;
  homeShell.invTotal.textContent = fmtMoney(totalOutAmount);
  homeShell.invFoot.textContent = integration
    ? `已识别 ${overview?.recognizedInvoices ?? state.invoices.filter(i => i.status === '已识别').length} 张`
    : `${pendingInvoices.length} 张发票待审核`;

  const tasksHtml = activeTasks.slice(0, 5).map(t => `
    <button type="button" class="compact-row recent-task-row" data-select="task:${t.id}">
      <span style="color:${COLOR_MAP[t.status]}">${ICONS.status}</span>
      <span class="issue-id">${esc(t.code || t.id)}</span>
      <span class="title">${esc(t.title)}</span>
      <span class="meta">${fmtShortDate(t.endDate)}</span>
      <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[t.priority]}"></span>${esc(t.priority)}</span>
    </button>
  `).join('');
  if (homeShell.lastTasks !== tasksHtml) {
    homeShell.tasksBox.innerHTML = tasksHtml;
    homeShell.lastTasks = tasksHtml;
  }

  const poolHtml = pendingPool.slice(0, 3).map(p => `
    <button type="button" class="compact-row" data-select="pool:${p.id}">
      <span class="dot" style="--dot:${COLOR_MAP[p.priority]}"></span>
      <span class="title">${esc(p.title)}</span>
      <span class="meta">${esc(p.source)}</span>
    </button>
  `).join('') || '<div style="padding:14px;color:var(--text-muted);font-size:var(--font-size-small);">暂无待评估需求</div>';
  if (homeShell.lastPool !== poolHtml) {
    homeShell.poolBox.innerHTML = poolHtml;
    homeShell.lastPool = poolHtml;
  }

  const invHtml = overview && overview.failedInvoices
    ? `<div style="padding:14px;color:var(--text-muted);font-size:var(--font-size-small);">${overview.failedInvoices} 张识别失败，进入发票台账查看</div>`
    : pendingInvoices.map(inv => `
      <button type="button" class="compact-row" data-select="invoice:${inv.id}">
        <span class="dot" style="--dot:var(--accent-gold)"></span>
        <span class="title">${esc(inv.company)} · ${esc(inv.title)}</span>
        <span class="meta" style="color:var(--text-bright)">${inv.amount == null ? "—" : fmtMoney(inv.amount)}</span>
      </button>
    `).join('') || `<div style="padding:14px;color:var(--text-muted);font-size:var(--font-size-small);">${integration ? '暂无识别失败的发票' : '暂无待处理发票'}</div>`;
  if (homeShell.lastInv !== invHtml) {
    homeShell.invBox.innerHTML = invHtml;
    homeShell.lastInv = invHtml;
  }

  if (homeShell.root.parentElement !== els.mainCanvas) els.mainCanvas.replaceChildren(homeShell.root);
}

function renderTasksPage() {
  const statuses = integration?.groups('task') || ['进行中', '待开始', '已完成'];
  const items = integration?.filterItems(state.tasks, 'tasks') || state.tasks;
  const list = state.filterValue === '全部'
    ? items
    : items.filter(t => t.status === state.filterValue);

  if (state.activeView === 'gantt') {
    return renderGanttView(integration?.groupTimeline(list, 'task') || list, 'task');
  }

  if (state.activeView === 'board') {
    els.mainCanvas.innerHTML = `<div class="board-view">
      ${statuses.map(status => {
        const cards = list.filter(t => t.status === status);
        return `
          <section class="board-col">
            <header class="board-col-head">
              <span style="color:${COLOR_MAP[status]}">${ICONS.status}</span>
              <span>${esc(status)}</span>
              <span class="list-group-count">${cards.length}</span>
            </header>
            ${cards.map(t => `
              <button type="button" class="board-card ${isSelected('task', t.id) ? 'is-selected' : ''}" data-select="task:${t.id}">
                <div class="board-card-top">
                  <span class="issue-id">${esc(t.code || t.id)}</span>
                  <span>${fmtShortDate(t.startDate)} - ${fmtShortDate(t.endDate)}</span>
                </div>
                <div class="board-card-title" title="${esc(t.title)}">${esc(t.title)}</div>
                <div class="board-card-foot">
                  <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[t.priority]}"></span>${esc(t.priority)} · ${esc(t.reqId)}</span>
                  <span class="avatar-dot" data-tooltip="负责人：${esc(t.owner)}">${esc(t.owner[0])}</span>
                </div>
              </button>
            `).join('')}
          </section>
        `;
      }).join('')}
    </div>`;
    return;
  }

  els.mainCanvas.innerHTML = `<div class="list-view">
    ${groupedList(list, statuses, 'status').map(({ label: status, rows, total }) => {
      if (!rows.length && (total || state.filterValue !== '全部')) return '';
      return `
        <div class="list-group-header">
          <span style="color:${COLOR_MAP[status]}">${ICONS.status}</span>
          <span>${esc(status)}</span>
          <span class="list-group-count">${total}</span>
        </div>
        ${rows.map(t => `
          <button type="button" class="issue-row task-issue-row ${isSelected('task', t.id) ? 'is-selected' : ''}" data-select="task:${t.id}">
            <span style="color:${COLOR_MAP[t.status]}">${ICONS.status}</span>
            <span class="issue-title">${esc(t.title)}</span>
            <time class="task-row-date" datetime="${esc(t.endDate || t.startDate || '')}">${fmtShortDate(t.endDate || t.startDate)}</time>
            <span class="task-row-owner" data-tooltip="负责人：${esc(t.owner || '未填写')}">${esc(t.owner || '—')}</span>
            <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[t.priority]}"></span>${esc(t.priority)}</span>
          </button>
        `).join('')}
      `;
    }).join('')}
  </div>`;
}

function renderReqPoolPage() {
  const items = integration?.filterItems(state.reqPool, 'req-pool') || state.reqPool;
  const list = state.filterValue === '全部'
    ? items
    : items.filter(p => p.status === state.filterValue);

  const groups = state.activeView === 'source'
    ? [...new Set(list.map(p => p.source))]
    : integration ? [...new Set(list.map(p => p.status))] : ['待评估', '已采纳', '暂缓'];

  els.mainCanvas.innerHTML = `<div class="list-view">
    ${groupedList(list, groups, state.activeView === 'source' ? 'source' : 'status').map(({ label: group, rows, total }) => {
      if (!rows.length) return '';
      const dotColor = COLOR_MAP[group] || '#6268d7';
      return `
        <div class="list-group-header">
          <span class="dot" style="--dot:${dotColor}"></span>
          <span>${esc(group)}</span>
          <span class="list-group-count">${total}</span>
        </div>
        ${rows.map(p => `
          <div class="pool-row ${isSelected(p.type || 'pool', p.id) ? 'is-selected' : ''}">
            <button type="button" class="pool-row-main" data-select="${p.type || 'pool'}:${esc(p.id)}">
              <span class="issue-id">${esc(p.id)}</span>
              <span class="issue-title">${esc(p.title)}</span>
              <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[p.priority]}"></span>${esc(p.priority)} · ${esc(p.source)}</span>
              <span class="issue-meta">
                <span>${esc(p.submitter)}</span>
                <span>${esc(p.date)}</span>
              </span>
            </button>
            ${p.type === 'req' ? `<span class="status-badge" title="${esc(p.release)}">${esc(p.release)}</span>` : p.status !== '已采纳'
              ? `<button type="button" class="icon-btn primary-icon-btn" data-promote-pool="${p.id}" aria-label="纳入迭代" data-tooltip="纳入迭代">${ICONS.arrowRight}</button>`
              : `<span class="status-badge" style="color:var(--accent-green)">已转入</span>`}
          </div>
        `).join('')}
      `;
    }).join('')}
  </div>`;
}

function renderRequirementsPage() {
  const stages = integration?.groups('req') || ['待排期', '设计中', '开发中', '已上线'];
  const items = integration?.filterItems(state.requirements, 'requirements') || state.requirements;
  const list = state.filterValue === '全部'
    ? items
    : items.filter(r => r.stage === state.filterValue);

  if (state.activeView === 'gantt') {
    return renderGanttView(integration?.groupTimeline(list, 'req') || list, 'req');
  }

  if (state.activeView === 'board') {
    els.mainCanvas.innerHTML = `<div class="board-view">
      ${stages.map(stage => {
        const cards = list.filter(r => r.stage === stage);
        return `
          <section class="board-col">
            <header class="board-col-head">
              <span style="color:${COLOR_MAP[stage]}">${ICONS.status}</span>
              <span>${stage}</span>
              <span class="list-group-count">${cards.length}</span>
            </header>
            ${cards.map(r => `
              <button type="button" class="board-card ${isSelected('req', r.id) ? 'is-selected' : ''}" data-select="req:${r.id}">
                <div class="board-card-top">
                  <span class="issue-id">${esc(r.id)}</span>
                  <span>${esc(r.release)}</span>
                </div>
                <div class="board-card-title" title="${esc(r.title)}">${esc(r.title)}</div>
                <div class="board-card-foot">
                  <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[r.priority]}"></span>${esc(r.module)}</span>
                  <span class="progress-mini"><span class="progress-track"><span class="progress-fill" style="width:${r.progress}%"></span></span>${r.progress}%</span>
                </div>
              </button>
            `).join('')}
          </section>
        `;
      }).join('')}
    </div>`;
    return;
  }

  els.mainCanvas.innerHTML = `<div class="list-view">
    ${groupedList(list, stages, 'stage').map(({ label: stage, rows, total }) => {
      if (!rows.length && (total || state.filterValue !== '全部')) return '';
      return `
        <div class="list-group-header">
          <span style="color:${COLOR_MAP[stage]}">${ICONS.status}</span>
          <span>${stage}</span>
          <span class="list-group-count">${total}</span>
        </div>
        ${rows.map(r => `
          <button type="button" class="issue-row ${isSelected('req', r.id) ? 'is-selected' : ''}" data-select="req:${r.id}">
            <span style="color:${COLOR_MAP[r.stage]}">${ICONS.status}</span>
            <span class="issue-title">${esc(r.title)}</span>
            <span class="tag-pill"><span class="dot" style="--dot:${COLOR_MAP[r.priority]}"></span>${esc(r.module)} · ${esc(r.release)}</span>
            <span class="issue-meta">
              <span class="progress-mini"><span class="progress-track"><span class="progress-fill" style="width:${r.progress}%"></span></span>${r.progress}%</span>
              <span class="avatar-dot" data-tooltip="负责人：${esc(r.owner)}">${esc(r.owner[0])}</span>
            </span>
          </button>
        `).join('')}
      `;
    }).join('')}
  </div>`;
}

function groupedList(items, labels, field) {
  const groups = new Map(labels.map(label => [label, []]));
  // Keep page boundaries stable when a later batch adds to an earlier group.
  const paged = integration?.pageBeforeGrouping();
  for (const item of paged ? integration.pageRows(items) : items) groups.get(item[field])?.push(item);
  if (paged) {
    const counts = integration.listGroupTotals(items);
    return [...groups].map(([label, rows]) => ({ label, rows, total: counts.get(label) ?? rows.length }));
  }
  const ordered = [...groups.values()].flat();
  const visible = new Set(integration?.pageRows(ordered) || ordered);
  return [...groups].map(([label, rows]) => ({ label, rows: rows.filter(row => visible.has(row)), total: rows.length }));
}

let invoiceShell;

function renderInvoicesPage(updateRowsOnly = false) {
  let list = integration?.filterItems(state.invoices, 'invoices') || state.invoices;
  if (state.activeView === 'out') list = list.filter(i => i.direction === '销项');
  if (state.activeView === 'in') list = list.filter(i => i.direction === '进项');
  if (state.filterValue !== '全部') list = list.filter(i => i.status === state.filterValue);

  const row = (inv, number = inv.id, idHint = '') => `
    <button type="button" class="invoice-row ${isSelected('invoice', inv.id) ? 'is-selected' : ''}" data-select="invoice:${esc(inv.id)}">
      <span class="issue-id"${idHint ? ` title="${esc(idHint)}"` : ''}>${esc(number)}</span>
      <span class="issue-title"><strong>${esc(inv.listCompany ?? inv.company)}</strong> <span class="muted">· ${esc(inv.title)}</span></span>
      <span class="tag-pill">${esc(inv.invoiceType || inv.type || '—')}</span>
      <span class="amount-cell">${inv.amount == null ? "—" : fmtMoney(inv.amount)}</span>
      <span class="status-badge" style="color:${COLOR_MAP[inv.status]}"><span class="dot" style="--dot:${COLOR_MAP[inv.status]}"></span>${esc(inv.status)}</span>
      <span class="muted" style="font-size:var(--font-size-small);">${esc(inv.date)}</span>
    </button>
  `;
  const pageItems = integration?.pageRows(list) || list;
  const rows = pageItems.map(inv =>
    integration ? integration.invoiceEntry(inv, row) : row(inv)
  ).join('') || '<div style="padding:28px;text-align:center;color:var(--text-muted);">当前筛选条件下暂无发票记录</div>';

  if (updateRowsOnly) {
    const box = els.mainCanvas.querySelector('[data-invoice-rows]');
    if (box && invoiceShell?.lastRows !== rows) {
      box.innerHTML = rows;
      if (invoiceShell) invoiceShell.lastRows = rows;
    }
    return;
  }

  const totals = integration?.invoiceTotals();
  const outTotal = totals?.out ?? state.invoices.filter(i => i.direction === '销项').reduce((s, i) => s + (i.amount ?? 0), 0);
  const inTotal = totals?.in ?? state.invoices.filter(i => i.direction === '进项').reduce((s, i) => s + (i.amount ?? 0), 0);
  const pendingTotal = state.invoices.filter(i => i.recognitionFailed ?? (i.status === '待审核')).reduce((s, i) => s + (i.amount ?? 0), 0);

  if (!invoiceShell) {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="invoice-summary">
        <div class="invoice-stat">
          <span>销项开票总额</span>
          <strong data-inv-stat="out"></strong>
        </div>
        <div class="invoice-stat">
          <span>进项收票总额</span>
          <strong data-inv-stat="in"></strong>
        </div>
        <div class="invoice-stat">
          <span>${integration ? '已识别发票' : '待审核发票金额'}</span>
          <strong style="color:var(--accent-gold)" data-inv-stat="third"></strong>
        </div>
      </div>
      <div class="invoice-table-scroll"><div class="invoice-table"><div class="invoice-head-row">
        <span>发票编号</span>
        <span>往来单位 / 摘要</span>
        <span>类型</span>
        <span style="text-align:right">含税金额</span>
        <span>状态</span>
        <span>日期</span>
      </div>
      <div data-invoice-rows></div></div></div>`;
    const summary = host.children[0];
    const scroll = host.children[1];
    invoiceShell = {
      summary,
      scroll,
      statOut: summary.querySelector('[data-inv-stat="out"]'),
      statIn: summary.querySelector('[data-inv-stat="in"]'),
      statThird: summary.querySelector('[data-inv-stat="third"]'),
      rowsBox: scroll.querySelector('[data-invoice-rows]'),
      footer: null,
      lastRows: '',
    };
  }

  invoiceShell.statOut.textContent = fmtMoney(outTotal);
  invoiceShell.statIn.textContent = fmtMoney(inTotal);
  invoiceShell.statThird.textContent = integration
    ? `${totals?.recognized ?? state.invoices.filter(i => i.status === '已识别').length} 张`
    : fmtMoney(pendingTotal);

  if (invoiceShell.lastRows !== rows) {
    invoiceShell.rowsBox.innerHTML = rows;
    invoiceShell.lastRows = rows;
  }

  const children = invoiceShell.footer
    ? [invoiceShell.summary, invoiceShell.scroll, invoiceShell.footer]
    : [invoiceShell.summary, invoiceShell.scroll];
  if (invoiceShell.summary.parentElement !== els.mainCanvas) els.mainCanvas.replaceChildren(...children);
}

function renderMainCanvas() {
  if (integration?.renderExtra()) return;
  switch (state.activeNav) {
    case 'tasks': return renderTasksPage();
    case 'req-pool': return renderReqPoolPage();
    case 'requirements': return renderRequirementsPage();
    case 'invoices': return renderInvoicesPage();
    default: return renderHomePage();
  }
}

/* ==========================================================================
   右侧详情与统计检查器
   ========================================================================== */

function isSelected(type, id) {
  return state.selected && state.selected.type === type && state.selected.id === id;
}

function getSelectedRecord() {
  if (!state.selected) return null;
  if (integration) return integration.selectedRecord();
  const { type, id } = state.selected;
  if (type === 'task') return { type, data: state.tasks.find(x => x.id === id) };
  if (type === 'pool') return { type, data: state.reqPool.find(x => x.id === id) };
  if (type === 'req') return { type, data: state.requirements.find(x => x.id === id) };
  if (type === 'invoice') return { type, data: state.invoices.find(x => x.id === id) };
  return null;
}

function renderInspector() {
  if (state.activeNav !== 'home') {
    if (els.inspector.firstChild) els.inspector.replaceChildren();
    return;
  }
  if (integration && !integration.isReady?.()) return;

  const summaryGroups = integration?.summary() || {
    tasks: [
      ['进行中', state.tasks.filter(t => t.status === '进行中').length, '#f1c015'],
      ['待开始', state.tasks.filter(t => t.status === '待开始').length, '#8f8f97'],
      ['已完成', state.tasks.filter(t => t.status === '已完成').length, '#7f86e8'],
    ],
    reqs: [
      ['需求待纳入', state.reqPool.filter(p => p.status === '待评估').length, '#36b5c4'],
      ['设计 / 开发中', state.requirements.filter(r => ['设计中', '开发中'].includes(r.stage)).length, '#f1c015'],
      ['已上线需求', state.requirements.filter(r => r.stage === '已上线').length, '#48a66e'],
    ],
    invoices: [
      ['待审核发票', state.invoices.filter(i => i.recognitionFailed ?? (i.status === '待审核')).length, '#f1c015'],
      ['已开具发票', state.invoices.filter(i => i.status === '已开具').length, '#48a66e'],
      ['已归档发票', state.invoices.filter(i => i.status === '已归档').length, '#7f86e8'],
    ],
  };

  const pendingText = `${state.tasks.filter(t => !(t.done ?? (t.status === '已完成'))).length + state.invoices.filter(i => i.recognitionFailed ?? (i.status === '待审核')).length} 项待处理`;
  const summaryHtml = (summaryGroups[state.summaryTab] || []).map(([name, count, color]) => `
    <div class="summary-row">
      <span class="dot" style="--dot:${color}"></span>
      <span>${esc(name)}</span>
      <span class="end">${count}</span>
    </div>
  `).join('');

  if (els.inspector.querySelector('.progress-chart')) {
    const pendingNode = els.inspector.querySelector('[data-inspector-pending]');
    if (pendingNode) pendingNode.textContent = pendingText;
    for (const tab of els.inspector.querySelectorAll('[data-summary]')) {
      tab.setAttribute('aria-pressed', String(state.summaryTab === tab.dataset.summary));
    }
    const list = els.inspector.querySelector('.summary-list');
    if (list) list.innerHTML = summaryHtml;
    return;
  }

  els.inspector.innerHTML = `
    <details class="inspector-section" open>
      <summary class="inspector-toggle"><span>平台概览</span>${ICONS.chevDown}</summary>
      <dl class="prop-grid">
        <dt>当前周期</dt><dd>${ICONS.calendar}&nbsp;2026 Q4</dd>
        <dt>活跃成员</dt><dd><span class="avatar-dot">陈</span>&nbsp;4 人协作中</dd>
        <dt>待办总数</dt><dd data-inspector-pending>${pendingText}</dd>
      </dl>
    </details>
    <details class="inspector-section" open>
      <summary class="inspector-toggle"><span>业务趋势</span>${ICONS.chevDown}</summary>
      <figure class="progress-chart">
        <svg viewBox="0 0 320 120" class="chart-svg" aria-label="业务趋势图">
          <defs>
            <linearGradient id="g-blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5b84d7" stop-opacity="0.45"/><stop offset="100%" stop-color="#5b84d7" stop-opacity="0.02"/></linearGradient>
            <linearGradient id="g-teal" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2ea8b8" stop-opacity="0.38"/><stop offset="100%" stop-color="#2ea8b8" stop-opacity="0.02"/></linearGradient>
            <linearGradient id="g-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#c8a832" stop-opacity="0.34"/><stop offset="100%" stop-color="#c8a832" stop-opacity="0.02"/></linearGradient>
          </defs>
          <path d="M0 115 C30 92, 52 78, 78 104 C108 112, 134 84, 162 90 C194 96, 214 66, 240 80 C266 92, 286 32, 320 14 L320 115 Z" fill="url(#g-blue)"/>
          <path d="M0 115 C30 92, 52 78, 78 104 C108 112, 134 84, 162 90 C194 96, 214 66, 240 80 C266 92, 286 32, 320 14" fill="none" stroke="#6d92e5" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M0 115 C28 98, 54 88, 82 108 C112 114, 140 94, 172 98 C202 102, 224 78, 254 86 C278 92, 294 58, 320 50 L320 115 Z" fill="url(#g-teal)"/>
          <path d="M0 115 C28 98, 54 88, 82 108 C112 114, 140 94, 172 98 C202 102, 224 78, 254 86 C278 92, 294 58, 320 50" fill="none" stroke="#36b5c4" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M0 115 C24 102, 46 95, 76 110 C106 115, 144 104, 176 106 C206 108, 230 90, 260 94 C282 98, 300 88, 320 92 L320 115 Z" fill="url(#g-gold)"/>
          <path d="M0 115 C24 102, 46 95, 76 110 C106 115, 144 104, 176 106 C206 108, 230 90, 260 94 C282 98, 300 88, 320 92" fill="none" stroke="#d5b33d" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>
          <line x1="0" y1="115" x2="320" y2="115" stroke="var(--separator-soft)" stroke-width="1"/>
        </svg>
        <figcaption><span>10月</span><span>12月</span></figcaption>
      </figure>
    </details>
    <div class="inspector-section status-summary">
      <div class="segmented-tabs" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <button type="button" data-summary="tasks" aria-pressed="${state.summaryTab === 'tasks'}" aria-label="任务统计" data-tooltip="任务统计">${ICONS.tasks}</button>
        <button type="button" data-summary="reqs" aria-pressed="${state.summaryTab === 'reqs'}" aria-label="需求统计" data-tooltip="需求统计">${ICONS.req}</button>
        <button type="button" data-summary="invoices" aria-pressed="${state.summaryTab === 'invoices'}" aria-label="发票统计" data-tooltip="发票统计">${ICONS.invoice}</button>
      </div>
      <div class="summary-list">
        ${summaryHtml}
      </div>
    </div>
  `;
}

let calendarDetailOrigin;
const calendarDrawerObserver = new ResizeObserver(([entry]) => positionCalendarDrawer(entry.target));

function positionCalendarDrawer(heading) {
  const top = heading.getBoundingClientRect().bottom - els.workspaceBody.getBoundingClientRect().top;
  els.detailDrawer.style.setProperty('--calendar-drawer-top', `${Math.ceil(top)}px`);
}

function renderDetailDrawer(origin) {
  if (origin) calendarDetailOrigin = origin;
  if (!state.selected || state.activeView !== 'calendar') calendarDetailOrigin = undefined;
  calendarDrawerObserver.disconnect();
  const calendarHeading = state.selected && els.mainCanvas.querySelector('.calendar-head');
  els.detailDrawer.classList.toggle('calendar-drawer', Boolean(calendarHeading));
  if (calendarHeading) {
    positionCalendarDrawer(calendarHeading);
    calendarDrawerObserver.observe(calendarHeading);
  }
  const sel = getSelectedRecord();
  if (!sel || !sel.data) {
    els.detailDrawer.hidden = true;
    els.detailDrawer.innerHTML = '';
    return;
  }

  const d = sel.data;
  const typeLabel = { task: '任务详情', pool: '需求详情', req: '需求详情', invoice: '发票详情' }[sel.type] || '详情';
  const closeBtn = `<button type="button" class="icon-btn" data-action="clear-selection" aria-label="关闭抽屉" data-tooltip="关闭抽屉 (Esc)" data-tooltip-pos="bottom">×</button>`;
  let extraAction = '';
  let bodyHtml = '';

  if (sel.type === 'task') {
    bodyHtml = `
      <div class="drawer-title">${esc(d.title)}</div>
      <div>
        <div class="drawer-section-label">任务说明</div>
        <div class="drawer-desc">${esc(d.desc || '暂无详细说明')}</div>
      </div>
      <dl class="prop-grid drawer-props">
        <dt>状态</dt><dd><button type="button" class="inline-chip" data-edit="task-status" data-tooltip="点击修改状态"><span style="color:${COLOR_MAP[d.status]}">${ICONS.status}</span> ${esc(d.status)}</button></dd>
        <dt>优先级</dt><dd><button type="button" class="inline-chip" data-edit="task-priority" data-tooltip="点击修改优先级"><span class="dot" style="--dot:${COLOR_MAP[d.priority]}"></span> ${esc(d.priority)}</button></dd>
        <dt>负责人</dt><dd><button type="button" class="inline-chip" data-edit="task-owner" data-tooltip="点击更换负责人"><span class="avatar-dot">${esc(d.owner[0])}</span> ${esc(d.owner)}</button></dd>
        <dt>排期范围</dt><dd>${ICONS.calendar}&nbsp;${fmtShortDate(d.startDate)} ~ ${fmtShortDate(d.endDate)}</dd>
        <dt>关联需求</dt><dd data-work-source><span class="issue-id">${esc(d.reqId)}</span></dd>
      </dl>`;
  } else if (sel.type === 'pool') {
    if (d.status !== '已采纳') {
      extraAction = `<button type="button" class="icon-btn primary-icon-btn" data-promote-pool="${d.id}" aria-label="纳入迭代" data-tooltip="纳入迭代" data-tooltip-pos="bottom">${ICONS.arrowRight}</button>`;
    }
    bodyHtml = `
      <div class="drawer-title">${esc(d.title)}</div>
      <div>
        <div class="drawer-section-label">需求背景</div>
        <div class="drawer-desc">${esc(d.desc || '暂无需求背景说明')}</div>
      </div>
      <dl class="prop-grid drawer-props">
        <dt>评估状态</dt><dd><button type="button" class="inline-chip" data-edit="pool-status" data-tooltip="点击修改状态"><span class="dot" style="--dot:${COLOR_MAP[d.status]}"></span> ${esc(d.status)}</button></dd>
        <dt>优先级</dt><dd><button type="button" class="inline-chip" data-edit="pool-priority" data-tooltip="点击修改优先级"><span class="dot" style="--dot:${COLOR_MAP[d.priority]}"></span> ${esc(d.priority)}</button></dd>
        <dt>需求来源</dt><dd>${esc(d.source)}</dd>
        <dt>提出人</dt><dd><span class="avatar-dot">${esc(d.submitter[0])}</span>&nbsp;${esc(d.submitter)}</dd>
        <dt>录入日期</dt><dd>${esc(d.date)}</dd>
      </dl>`;
  } else if (sel.type === 'req') {
    bodyHtml = `
      <div class="drawer-title">${esc(d.title)}</div>
      <div>
        <div class="drawer-section-label">需求说明</div>
        <div class="drawer-desc">${esc(d.desc || '暂无需求说明')}</div>
      </div>
      <dl class="prop-grid drawer-props">
        <dt>当前阶段</dt><dd><button type="button" class="inline-chip" data-edit="req-stage" data-tooltip="点击流转阶段"><span style="color:${COLOR_MAP[d.stage]}">${ICONS.status}</span> ${esc(d.stage)}</button></dd>
        <dt>优先级</dt><dd><button type="button" class="inline-chip" data-edit="req-priority" data-tooltip="点击修改优先级"><span class="dot" style="--dot:${COLOR_MAP[d.priority]}"></span> ${esc(d.priority)}</button></dd>
        <dt>负责人</dt><dd><button type="button" class="inline-chip" data-edit="req-owner" data-tooltip="点击更换负责人"><span class="avatar-dot">${esc(d.owner[0])}</span> ${esc(d.owner)}</button></dd>
        <dt>排期范围</dt><dd>${ICONS.calendar}&nbsp;${fmtShortDate(d.startDate)} ~ ${fmtShortDate(d.endDate)}</dd>
        <dt>所属模块</dt><dd data-work-version>${esc(d.module)} · ${esc(d.release)}</dd>
        <dt>推进进度</dt><dd><span class="progress-mini"><span class="progress-track"><span class="progress-fill" style="width:${d.progress}%"></span></span>${d.progress}%</span></dd>
      </dl>`;
  } else if (sel.type === 'invoice') {
    bodyHtml = `
      <div>
        <div class="drawer-title">${esc(d.company)}</div>
        <div class="muted" style="margin-top:4px;font-size:var(--font-size-small);">${esc(d.title)}</div>
      </div>
      <dl class="prop-grid drawer-props">
        <dt>发票状态</dt><dd><button type="button" class="inline-chip" data-edit="invoice-status" data-tooltip="点击修改发票状态"><span class="dot" style="--dot:${COLOR_MAP[d.status]}"></span> ${esc(d.status)}</button></dd>
        <dt>含税金额</dt><dd style="font-weight:600;color:var(--text-bright);font-size:15px;">${d.amount == null ? "—" : fmtMoney(d.amount)}</dd>
        <dt>票据类型</dt><dd>${esc(d.direction || (integration ? '未分类' : ''))} · ${esc(d.invoiceType || d.type)} (${esc(d.taxRate)})</dd>
        <dt>开票日期</dt><dd>${esc(d.date)}</dd>
        <dt>纳税人税号</dt><dd class="issue-id" style="font-size:var(--font-size-caption);word-break:break-all">${esc(d.taxNo)}</dd>
      </dl>`;
  }

  els.detailDrawer.innerHTML = `
    <header class="drawer-header">
      <div class="drawer-head-left">
        <span class="issue-id">${esc(d.id)}</span>
        <span class="drawer-type-tag">${typeLabel}</span>
      </div>
      <div class="drawer-head-actions">${extraAction}${closeBtn}</div>
    </header>
    <div class="drawer-body${['task', 'req', 'pool'].includes(sel.type) ? ' work-detail-body' : ''}">${bodyHtml}</div>
  `;
  els.detailDrawer.hidden = false;
  integration?.pagePane();
  if (calendarHeading && origin) {
    els.detailDrawer.querySelector('[data-action="clear-selection"]')?.focus({ preventScroll: true });
  }
}

// Motion follows user routes only. Refreshing data, typing filters and keyboard
// navigation keep their immediate rendering and existing scroll/focus behavior.
const reducedShellMotion = matchMedia('(prefers-reduced-motion: reduce)');
const shellMotionEase = 'cubic-bezier(.22, .7, .24, 1)';
let sidebarMotionTimer;
let routeMotion;
let routeMotionIsReusable = false;
let routeMotionRequested = false;
let paintedMotionRoute;

function useSidebarMotion(pointer) {
  clearTimeout(sidebarMotionTimer);
  els.shell.classList.toggle('sidebar-motion', pointer && !reducedShellMotion.matches);
  if (pointer && !reducedShellMotion.matches) {
    sidebarMotionTimer = setTimeout(() => els.shell.classList.remove('sidebar-motion'), 240);
  }
}

const navMotions = new Map();

function finishNavMotion(group) {
  const motion = navMotions.get(group);
  if (!motion) return;
  navMotions.delete(group);
  motion.animation.cancel();
  group.open = motion.open;
  motion.items.inert = false;
  delete group.dataset.navMotion;
}

function settleNavMotion() {
  for (const group of navMotions.keys()) finishNavMotion(group);
}

function toggleNavigationGroup(event, group) {
  if (event.defaultPrevented || event.detail === 0 || reducedShellMotion.matches) {
    finishNavMotion(group);
    return false;
  }
  const items = group.querySelector(':scope > .nav-group-items');
  if (!items?.animate) return false;
  const previous = navMotions.get(group);
  const open = !(previous?.open ?? group.open);
  const from = group.open ? items.getBoundingClientRect().height : 0;
  const opacity = from ? Number(getComputedStyle(items).opacity) : .65;
  event.preventDefault();
  previous?.animation.cancel();
  group.open = true;
  items.inert = !open;
  group.dataset.navMotion = open ? 'opening' : 'closing';
  const animation = items.animate([
    { height: from + 'px', opacity },
    { height: (open ? items.scrollHeight : 0) + 'px', opacity: open ? 1 : .65 },
  ], { duration: 160, easing: shellMotionEase, fill: 'both' });
  navMotions.set(group, { animation, open, items });
  animation.onfinish = () => {
    if (navMotions.get(group)?.animation === animation) finishNavMotion(group);
  };
  return true;
}

function signalRouteMotion(pointer) {
  routeMotionRequested = pointer && !reducedShellMotion.matches;
  queueMicrotask(() => { routeMotionRequested = false; });
}

function stopRouteMotion() {
  if (!routeMotion) return;
  routeMotion.cancel();
  if (routeMotionIsReusable) routeMotion.effect.target = null;
  else routeMotion = undefined;
}

function animateWorkspace(pane) {
  // Opacity-only fade avoids creating a temporary transform containing block
  // on #main-canvas, which would shift position:fixed overlays/flight layers.
  const keyframes = [{ opacity: .68 }, { opacity: 1 }];
  const timing = { duration: 145, easing: 'cubic-bezier(.22, 1, .36, 1)' };
  if (!routeMotion && globalThis.Animation && globalThis.KeyframeEffect) {
    const effect = new KeyframeEffect(null, keyframes, timing);
    routeMotion = new Animation(effect, document.timeline);
    routeMotionIsReusable = true;
    routeMotion.onfinish = () => {
      if (routeMotion.playState === 'finished') stopRouteMotion();
    };
  }
  if (routeMotionIsReusable) {
    routeMotion.effect.target = pane;
    routeMotion.play();
  } else routeMotion = pane.animate(keyframes, timing);
}

function finishWorkspaceMotion() {
  const section = els.mainCanvas.querySelector('[data-settings-group], [data-basic-group], [data-calendar-mode]');
  const part = section?.dataset;
  const location = [state.activeNav, state.activeView, part?.settingsGroup ?? part?.basicGroup ?? part?.calendarMode ?? ''].join(':');
  if (location === paintedMotionRoute) return;
  const before = paintedMotionRoute;
  paintedMotionRoute = location;
  stopRouteMotion();
  if (!before || !routeMotionRequested || !els.mainCanvas.animate) return;
  if (before.startsWith('tools:') && location.startsWith('tools:')) return;
  // Keep the toolbar, selection and scroll geometry fixed. A small fade of
  // the replaced pane is enough to bridge a fast, interactive route change.
  const pane = section ?? els.mainCanvas;
  animateWorkspace(pane);
}

reducedShellMotion.addEventListener('change', () => {
  if (!reducedShellMotion.matches) return;
  useSidebarMotion(false);
  settleNavMotion();
  stopRouteMotion();
});

function renderAll() {
  const focused = document.activeElement;
  const key = ['view', 'action', 'select', 'edit', 'summary'].find(name => focused?.dataset[name]);
  const scope = [els.viewTabs, els.mainCanvas, els.detailDrawer, els.inspector].find(node => node.contains(focused));
  const value = key && focused.dataset[key];
  saveLocation();
  if (activeMenu) closeMenu(true);
  integration?.beforeRender();
  // After capturing scroll and disposing listeners, release the outgoing heavy
  // tree explicitly. Replacing only its outer shell left DOM nodes allocated
  // across repeated native WebKit navigations.
  stopRouteMotion();
  if (state.activeNav !== 'invoices') invoiceShell = undefined;
  if (invoiceShell && !invoiceShell.footer) {
    const footer = els.mainCanvas.querySelector(':scope > .invoice-footer');
    if (footer) invoiceShell.footer = footer;
  }
  const outgoingView = els.mainCanvas.querySelector('.gantt-scroller, .time-calendar, .list-view, .pool-card-grid, .iteration-board-host');
  if (outgoingView) {
    // Break links within the removed view, not only at its outer boundary.
    const pending = [outgoingView];
    while (pending.length) {
      const element = pending.pop();
      for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
        if (child.firstChild) pending.push(child);
      }
      element.replaceChildren();
    }
  }
  hideTooltip();
  renderSidebarState();
  renderHeaderState();
  renderMainCanvas();
  renderInspector();
  renderDetailDrawer();
  integration?.afterRender();
  finishWorkspaceMotion();
  if (scope && key && !focused.isConnected && !els.modal.open) {
    [...scope.querySelectorAll('button:not(:disabled), [role="button"]')]
      .find(button => button.dataset[key] === value)?.focus({ preventScroll: true });
  }
}

function saveLocation() {
  navigationHistory[historyIndex] = { nav: state.activeNav, view: state.activeView, filter: state.filterValue };
}

function clearSelection() {
  const previous = state.selected;
  const origin = calendarDetailOrigin;
  state.selected = null;
  if (state.activeView === 'calendar') renderDetailDrawer();
  else renderAll();
  if (!previous) return;
  const key = `${previous.type}:${previous.id}`;
  const row = origin?.isConnected ? origin : [...els.mainCanvas.querySelectorAll('[data-select], [data-action^="work-open:"]')]
    .find(item => item.dataset.select === key || item.dataset.action === `work-open:${previous.id}`);
  if (row) row.focus({ preventScroll: true });
  else els.btnCreate.focus({ preventScroll: true });
}

function applyLocation(location) {
  settleNavMotion();
  const group = els.sidebarNav.querySelector(`[data-nav="${location.nav}"]`)?.closest('.nav-group');
  if (group) group.open = true;
  state.activeNav = location.nav;
  state.activeView = location.view;
  state.filterValue = location.filter;
  state.selected = null;
  renderAll();
}

function withNavigation(nav, proceed) {
  if (integration?.guardNavigation) integration.guardNavigation(nav, proceed);
  else proceed();
}

function navigateTo(nav, pushHistory = true, view, onNavigate) {
  if (!MODULES[nav]) return;
  withNavigation(nav, () => {
    saveLocation();
    const next = { nav, view: view || integration?.preferredView(nav) || MODULES[nav].views[0].id, filter: '全部' };
    const current = navigationHistory[historyIndex];
    if (pushHistory && (current.nav !== next.nav || current.view !== next.view)) {
      navigationHistory.splice(++historyIndex, navigationHistory.length, next);
      if (navigationHistory.length > 100) {
        const overflow = navigationHistory.length - 100;
        navigationHistory.splice(0, overflow);
        historyIndex = Math.max(0, historyIndex - overflow);
      }
    }
    applyLocation(next);
    if (onNavigate) {
      if (integration?.afterNavigation) integration.afterNavigation(onNavigate);
      else onNavigate();
    }
  });
}

function moveHistory(offset) {
  const index = historyIndex + offset;
  const target = navigationHistory[index];
  if (!target) return;
  withNavigation(target.nav, () => {
    saveLocation();
    historyIndex = index;
    applyLocation(target);
  });
}

function promotePoolItem(poolId) {
  if (integration) return integration.assign(poolId);
  const item = state.reqPool.find(p => p.id === poolId);
  if (!item || item.status === '已采纳') return;
  item.status = '已采纳';
  const nextId = `REQ-${201 + state.requirements.length}`;
  state.requirements.unshift({
    id: nextId,
    title: item.title,
    stage: '待排期',
    priority: item.priority,
    module: item.source,
    owner: item.submitter,
    release: 'V2.5',
    progress: 10,
    startDate: '2026-12-04',
    endDate: '2026-12-16',
    desc: item.desc,
  });
  showToast(`已将 ${item.id} 纳入迭代 ${nextId}`);
  renderAll();
}

function openCreateTaskModal(defaultStatus = '进行中') {
  if (integration) return integration.create('task', defaultStatus);
  els.modal.innerHTML = `
    <form method="dialog" id="m-form">
      <div class="modal-header"><span>新建任务</span><button type="button" class="icon-btn" data-close-modal aria-label="关闭" data-tooltip="关闭">×</button></div>
      <div class="modal-body">
        <label>任务标题<input name="title" required placeholder="输入任务内容…"></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <label>开始日期<input name="startDate" type="date" value="2026-12-02" required></label>
          <label>结束日期<input name="endDate" type="date" value="2026-12-09" required></label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <label>状态<select name="status">${['待开始', '进行中', '已完成'].map(s => `<option ${s === defaultStatus ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
          <label>优先级<select name="priority"><option>高</option><option selected>中</option><option>低</option><option>紧急</option></select></label>
        </div>
        <label>负责人<input name="owner" value="陈明"></label>
      </div>
      <div class="modal-footer"><button type="button" class="ghost-btn" data-close-modal>取消</button><button type="submit" class="primary-btn">创建任务</button></div>
    </form>`;
  els.modal.showModal();
  els.modal.querySelector('[name="title"]').focus();
  els.modal.querySelector('#m-form').addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = `TSK-${101 + state.tasks.length}`;
    state.tasks.unshift({
      id, title: String(fd.get('title')).trim(), status: String(fd.get('status')),
      priority: String(fd.get('priority')), reqId: '-', owner: String(fd.get('owner')) || '陈明',
      startDate: String(fd.get('startDate')) || '2026-12-02', endDate: String(fd.get('endDate')) || '2026-12-09', desc: '',
    });
    els.modal.close();
    showToast(`已创建任务 ${id}`);
    renderAll();
  });
}

function openCreatePoolModal() {
  if (integration) return integration.create('pool');
  els.modal.innerHTML = `
    <form method="dialog" id="m-form">
      <div class="modal-header"><span>录入需求</span><button type="button" class="icon-btn" data-close-modal aria-label="关闭" data-tooltip="关闭">×</button></div>
      <div class="modal-body">
        <label>原始需求标题<input name="title" required placeholder="描述业务诉求或客户反馈…"></label>
        <label>需求来源<select name="source"><option>大客户部</option><option>财务部</option><option>研发团队</option><option>运营团队</option></select></label>
        <label>优先级<select name="priority"><option>紧急</option><option selected>高</option><option>中</option><option>低</option></select></label>
        <label>补充说明<textarea name="desc" rows="3" placeholder="可选：背景与预期价值"></textarea></label>
      </div>
      <div class="modal-footer"><button type="button" class="ghost-btn" data-close-modal>取消</button><button type="submit" class="primary-btn">录入需求</button></div>
    </form>`;
  els.modal.showModal();
  els.modal.querySelector('[name="title"]').focus();
  els.modal.querySelector('#m-form').addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = `POOL-0${11 + state.reqPool.length}`;
    state.reqPool.unshift({
      id, title: String(fd.get('title')).trim(), source: String(fd.get('source')),
      priority: String(fd.get('priority')), status: '待评估', submitter: '当前用户', date: '今天', desc: String(fd.get('desc')).trim(),
    });
    els.modal.close();
    showToast(`已录入需求 ${id}`);
    renderAll();
  });
}

function openCreateReqModal(defaultStage = '待排期') {
  if (integration) return integration.create('req', defaultStage);
  els.modal.innerHTML = `
    <form method="dialog" id="m-form">
      <div class="modal-header"><span>新建正式需求</span><button type="button" class="icon-btn" data-close-modal aria-label="关闭" data-tooltip="关闭">×</button></div>
      <div class="modal-body">
        <label>需求标题<input name="title" required placeholder="输入立项需求名称…"></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <label>开始日期<input name="startDate" type="date" value="2026-12-03" required></label>
          <label>结束日期<input name="endDate" type="date" value="2026-12-15" required></label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <label>当前阶段<select name="stage">${['待排期', '设计中', '开发中', '已上线'].map(s => `<option ${s === defaultStage ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
          <label>所属模块<input name="module" value="基础框架"></label>
        </div>
        <label>负责人<input name="owner" value="林雪"></label>
      </div>
      <div class="modal-footer"><button type="button" class="ghost-btn" data-close-modal>取消</button><button type="submit" class="primary-btn">创建需求</button></div>
    </form>`;
  els.modal.showModal();
  els.modal.querySelector('[name="title"]').focus();
  els.modal.querySelector('#m-form').addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = `REQ-${201 + state.requirements.length}`;
    state.requirements.unshift({
      id, title: String(fd.get('title')).trim(), stage: String(fd.get('stage')), priority: '高',
      module: String(fd.get('module')) || '通用模块', owner: String(fd.get('owner')) || '林雪', release: 'V2.5', progress: 10,
      startDate: String(fd.get('startDate')) || '2026-12-03', endDate: String(fd.get('endDate')) || '2026-12-15', desc: '',
    });
    els.modal.close();
    showToast(`已创建需求 ${id}`);
    renderAll();
  });
}

function openCreateInvoiceModal() {
  if (integration) return integration.create('invoice');
  els.modal.innerHTML = `
    <form method="dialog" id="m-form">
      <div class="modal-header"><span>新增发票记录</span><button type="button" class="icon-btn" data-close-modal aria-label="关闭" data-tooltip="关闭">×</button></div>
      <div class="modal-body">
        <label>往来单位抬头<input name="company" required placeholder="如：某某科技有限公司"></label>
        <label>发票摘要<input name="title" required placeholder="如：技术服务费"></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <label>收支方向<select name="direction"><option value="销项">销项发票（开出）</option><option value="进项">进项发票（收到）</option></select></label>
          <label>发票类型<select name="type"><option>专票</option><option>普票</option></select></label>
        </div>
        <label>含税金额 (元)<input name="amount" type="number" step="0.01" required placeholder="10000.00"></label>
      </div>
      <div class="modal-footer"><button type="button" class="ghost-btn" data-close-modal>取消</button><button type="submit" class="primary-btn">保存发票</button></div>
    </form>`;
  els.modal.showModal();
  els.modal.querySelector('[name="company"]').focus();
  els.modal.querySelector('#m-form').addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = `INV-2026-0${89 + state.invoices.length}`;
    state.invoices.unshift({
      id, company: String(fd.get('company')).trim(), title: String(fd.get('title')).trim(),
      direction: String(fd.get('direction')), type: String(fd.get('type')),
      amount: parseFloat(String(fd.get('amount'))) || 0, taxRate: '6%', status: '待审核',
      date: '2026-12-02', taxNo: '',
    });
    els.modal.close();
    showToast(`已新增发票 ${id}`);
    renderAll();
  });
}

function openCommandPalette() {
  const commands = [
    { label: '前往：主页', hint: '导航', run: () => navigateTo('home') },
    { label: '前往：任务（甘特图）', hint: '甘特图', run: () => navigateTo('tasks', true, 'gantt') },
    { label: '前往：需求（甘特图）', hint: '甘特图', run: () => navigateTo('requirements', true, 'gantt') },
    { label: '前往：需求', hint: '需求', run: () => navigateTo('req-pool') },
    { label: '前往：发票', hint: '财务', run: () => navigateTo('invoices') },
    { label: '新建任务', hint: '创建', run: () => openCreateTaskModal() },
    { label: '录入需求', hint: '创建', run: () => openCreatePoolModal() },
    { label: '新建正式需求', hint: '创建', run: () => openCreateReqModal() },
    { label: '新增发票记录', hint: '创建', run: () => openCreateInvoiceModal() },
    { label: '折叠 / 展开左侧导航栏', hint: '[', run: () => { state.sidebarCollapsed = !state.sidebarCollapsed; renderSidebarState(); } },
    { label: '显示 / 隐藏右侧详情面板', hint: ']', run: () => { state.inspectorOpen = !state.inspectorOpen; renderHeaderState(); } },
  ];
  if (integration) commands.push(...integration.commands());

  els.modal.innerHTML = `
    <div class="cmd-input-wrap">${ICONS.search}<input type="search" id="cmd-input" placeholder="搜索页面、甘特图或操作…" autocomplete="off"><kbd>ESC</kbd></div>
    <div class="cmd-list" id="cmd-list"></div>`;
  els.modal.showModal();

  const input = els.modal.querySelector('#cmd-input');
  const list = els.modal.querySelector('#cmd-list');
  let idx = 0;
  let filtered = commands.filter(command => !command.result);

  const paint = () => {
    list.innerHTML = filtered.length
      ? filtered.map((c, i) => `<button type="button" class="cmd-item ${i === idx ? 'is-selected' : ''}" data-cmd-idx="${i}"><span>${esc(c.label)}</span><small>${esc(c.hint)}</small></button>`).join('')
      : '<div style="padding:14px;color:var(--text-muted);text-align:center;">无匹配项</div>';
  };
  paint();
  input.focus();

  let searchGeneration = 0;
  let searchTimer;
  els.modal.addEventListener('close', () => { searchGeneration++; clearTimeout(searchTimer); }, { once:true });
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    const thisSearch = ++searchGeneration;
    clearTimeout(searchTimer);
    filtered = commands.filter(c => q ? c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q) : !c.result).slice(0, 30);
    idx = 0;
    paint();
    if (!q || !integration?.searchCommands) return;
    searchTimer = setTimeout(async () => {
      try {
        const rows = await integration.searchCommands(q);
        if (thisSearch !== searchGeneration || !input.isConnected || !els.modal.open) return;
        filtered = [...filtered, ...rows].slice(0, 30);
        paint();
      } catch {
        // Navigation actions remain usable when local record search is unavailable.
      }
    }, 180);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); els.modal.close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); idx = (idx + 1) % Math.max(1, filtered.length); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); idx = (idx - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length); paint(); }
    else if (e.key === 'Enter' && filtered[idx]) { e.preventDefault(); els.modal.close(); filtered[idx].run(); }
  });
  list.addEventListener('click', e => {
    const btn = e.target.closest('[data-cmd-idx]');
    if (!btn) return;
    els.modal.close();
    filtered[Number(btn.dataset.cmdIdx)]?.run();
  });
}

/* ==========================================================================
   全局事件委托
   ========================================================================== */

const detailInteractive = 'button, a, input, select, textarea, summary, label, [role="button"], [contenteditable], ' +
  '[data-action], [data-nav], [data-view], [data-edit], [data-select], .work-card, .floating-menu, .filter-popover, .picker';

function dismissDetailOnBlank(target) {
  if (!state.selected || els.detailDrawer.hidden || els.modal.open ||
      !els.shell.contains(target) || els.detailDrawer.contains(target) ||
      target.closest(detailInteractive) || window.getSelection()?.toString()) return false;
  clearSelection();
  return true;
}

document.addEventListener('click', e => {
  hideTooltip();
  if (activeMenu && !e.target.closest('.floating-menu') && !menuTrigger?.contains(e.target)) closeMenu();
  const summary = e.target.closest('#sidebar-nav .nav-group > summary');
  if (summary && toggleNavigationGroup(e, summary.parentElement)) return;
  const routeControl = e.target.closest('[data-nav], [data-view], [data-action^="tool-open:"], [data-action^="settings-group:"], [data-action^="basic-group:"], [data-action^="cal-mode:"], [data-action="nav-back"], [data-action="nav-forward"]');
  if (routeControl) signalRouteMotion(e.detail > 0);
  if (dismissDetailOnBlank(e.target)) return;
  if (e.target.closest('[data-close-modal]')) { els.modal.close(); return; }

  const promoteBtn = e.target.closest('[data-promote-pool]');
  if (promoteBtn) {
    e.stopPropagation();
    promotePoolItem(promoteBtn.dataset.promotePool);
    return;
  }

  const navBtn = e.target.closest('[data-nav]');
  if (navBtn) {
    navigateTo(navBtn.dataset.nav);
    return;
  }

  const viewBtn = e.target.closest('[data-view]');
  if (viewBtn) {
    const view = viewBtn.dataset.view;
    if (view === state.activeView) return;
    if (state.activeNav === 'invoices' && integration && els.mainCanvas.querySelector('[data-invoice-rows]')) {
      state.activeView = view;
      saveLocation();
      for (const tab of els.viewTabs.querySelectorAll('[data-view]')) {
        tab.setAttribute('aria-pressed', String(tab === viewBtn));
      }
      integration.updateInvoiceView(() => renderInvoicesPage(true));
      finishWorkspaceMotion();
      return;
    }
    state.activeView = view;
    integration?.rememberView(state.activeNav, view);
    renderAll();
    return;
  }

  const sumBtn = e.target.closest('[data-summary]');
  if (sumBtn) {
    state.summaryTab = sumBtn.dataset.summary;
    renderInspector();
    return;
  }

  const iteration = e.target.closest('.iteration-board-card');
  if (iteration && !e.target.closest('button, a, .iteration-members-panel')) {
    iteration.querySelector('[data-action^="iteration-detail:"]').click();
    return;
  }
  const card = e.target.closest(':is(.board-host, .pool-card-grid) .work-card:not(.iteration-card)');
  if (card && !e.target.closest('button, a')) {
    card.querySelector('[data-action^="work-open:"]').click();
    return;
  }

  const selectEl = e.target.closest('[data-select]');
  if (selectEl) {
    const [type, id] = selectEl.dataset.select.split(':');
    if (type === 'iteration' && integration) {
      if(e.detail===2 || e.detail===0) integration.handle('iteration-detail:'+id,selectEl);
      return;
    }
    if (integration && state.activeNav === 'home') {
      const page = {task:'tasks',pool:'req-pool',req:'requirements',invoice:'invoices'}[type];
      if (page) return navigateTo(page, true, undefined, () => {
        if (type === 'invoice') integration.handle(`invoice-open:${id}`);
        else { state.selected = { type, id }; renderAll(); }
      });
    }
    if (type === 'invoice' && integration) return integration.handle(`invoice-open:${id}`, selectEl);
    state.selected = { type, id };
    renderAll();
    return;
  }

  const editBtn = e.target.closest('[data-edit]');
  if (editBtn) {
    const sel = getSelectedRecord();
    if (!sel || !sel.data) return;
    const d = sel.data;
    const field = editBtn.dataset.edit;
    const optionsMap = {
      'task-status': ['待开始', '进行中', '已完成'],
      'task-priority': ['紧急', '高', '中', '低'],
      'task-owner': ['陈明', '林雪', '周航', '苏晴'],
      'pool-status': ['待评估', '已采纳', '暂缓'],
      'pool-priority': ['紧急', '高', '中', '低'],
      'req-stage': ['待排期', '设计中', '开发中', '已上线'],
      'req-priority': ['紧急', '高', '中', '低'],
      'req-owner': ['陈明', '林雪', '周航', '苏晴'],
      'invoice-status': ['待审核', '已开具', '已归档'],
    };
    const keyMap = {
      'task-status': 'status', 'task-priority': 'priority', 'task-owner': 'owner',
      'pool-status': 'status', 'pool-priority': 'priority',
      'req-stage': 'stage', 'req-priority': 'priority', 'req-owner': 'owner',
      'invoice-status': 'status',
    };
    if (integration) return integration.editProperty(editBtn, sel);
    const opts = optionsMap[field] || [];
    const prop = keyMap[field];
    openMenu(editBtn, opts.map(v => [v, () => {
      d[prop] = v;
      if (field === 'req-stage') d.progress = v === '已上线' ? 100 : v === '开发中' ? 70 : v === '设计中' ? 40 : 15;
      renderAll();
      showToast(`已更新为：${v}`);
    }]));
    return;
  }

  const actionBtn = e.target.closest('[data-action]');
  if (!actionBtn) return;
  const action = actionBtn.dataset.action;
  if (action === 'toggle-sidebar') useSidebarMotion(e.detail > 0);
  if (integration?.handle(action, actionBtn)) return;

  switch (action) {
    case 'toggle-sidebar':
      state.sidebarCollapsed = !state.sidebarCollapsed;
      renderSidebarState();
      break;
    case 'toggle-inspector':
      if (state.activeNav === 'home') {
        state.inspectorOpen = !state.inspectorOpen;
        renderHeaderState();
      } else if (state.selected) clearSelection();
      break;
    case 'clear-selection':
      clearSelection();
      break;
    case 'nav-back':
      moveHistory(-1);
      break;
    case 'nav-forward':
      moveHistory(1);
      break;
    case 'create-task':
      openCreateTaskModal(actionBtn.dataset.defaultStatus || '进行中');
      break;
    case 'create-pool':
      openCreatePoolModal();
      break;
    case 'create-req':
      openCreateReqModal(actionBtn.dataset.defaultStage || '待排期');
      break;
    case 'create-invoice':
      openCreateInvoiceModal();
      break;
    case 'module-create':
      if (state.activeNav === 'tasks') openCreateTaskModal();
      else if (state.activeNav === 'req-pool') openCreatePoolModal();
      else if (state.activeNav === 'requirements') openCreateReqModal();
      else if (state.activeNav === 'invoices') openCreateInvoiceModal();
      else openMenu(actionBtn, [
        ['新建任务', () => openCreateTaskModal()],
        ['录入需求', () => openCreatePoolModal()],
        ['新建正式需求', () => openCreateReqModal()],
        ['新增发票记录', () => openCreateInvoiceModal()],
      ]);
      break;
    case 'filter-menu': {
      const filterOpts = {
        tasks: ['全部', '进行中', '待开始', '已完成'],
        'req-pool': ['全部', '待评估', '已采纳', '暂缓'],
        requirements: ['全部', '待排期', '设计中', '开发中', '已上线'],
        invoices: ['全部', '待审核', '已开具', '已归档'],
      }[state.activeNav] || ['全部'];
      openMenu(actionBtn, filterOpts.map(v => [
        v === state.filterValue ? `✓ ${v}` : v,
        () => { state.filterValue = v; renderAll(); },
      ]));
      break;
    }
  }
});

// 全局快捷键
document.addEventListener('keydown', e => {
  if (integration && (e.defaultPrevented || e.target.closest('.filter-popover, .picker, .almanac-dialog'))) return;
  const inEditable = e.target.matches('input, textarea, select, [contenteditable="true"]');
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const search = els.modal.querySelector('#cmd-input');
    if (els.modal.open && search) search.focus();
    else openCommandPalette();
    return;
  }
  if (e.key === 'Escape') {
    if (activeMenu) { closeMenu(true); hideTooltip(); return; }
    if (state.selected && !els.modal.open) { clearSelection(); return; }
    hideTooltip();
    return;
  }
  if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.metaKey || e.ctrlKey || inEditable || els.modal.open || activeMenu) return;

  if (e.key === '[') { state.sidebarCollapsed = !state.sidebarCollapsed; renderSidebarState(); }
  else if (e.key === ']') els.btnInspector.click();
  else if (e.key.toLowerCase() === 'c' && !els.btnCreate.hidden) { e.preventDefault(); els.btnCreate.click(); }
});

// 桌面入口绑定真实数据，独立打开时仍使用演示数据。
integration = window.bindAlmanac?.({ state, els, modules: MODULES, icons: ICONS, colors: COLOR_MAP,
  renderGanttView, renderAll, renderSidebarState, renderDetailDrawer, renderHeaderState, renderOverviewVisibility, renderInspector, navigateTo, openMenu, closeMenu, hideTooltip });
renderAll();
