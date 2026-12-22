import { esc } from './core/ui.js';
import { inlineIcon as icon } from './core/icons.js';

export const workOrders = [
  ['WO-202612-001', '一号线巡检', '陈佳', '进行中'],
  ['WO-202612-002', '泵站例行保养', '李明', '已完成'],
  ['WO-202612-003', '仓储区设备检查', '王宁', '待处理'],
  ['WO-202612-004', '冷却管路复核', '赵琳', '待处理'],
];
const glyph = name => icon(name, 'ico');
const button = (text, style = '', action = '') => `<button type="button" class="td-button ${style}" data-demo="${action}">${text}</button>`;
export const filterChip = (label, value, key) => `<span class="td-filter-chip"><b>${label}</b><span>${esc(value)}<button type="button" data-demo="remove-filter" data-key="${key}" aria-label="移除${label}">${glyph('close')}</button></span></span>`;
const state = (text, tone) => `<span class="td-state ${tone}">${text}</span>`;

function unifiedSearch() {
  return `<div class="td-unified-search">
    ${glyph('search')}<span class="td-filter-chips">${filterChip('状态', '进行中', 'status')}<button type="button" class="td-filter-more" data-demo="filters" aria-label="查看其他筛选条件">+2</button></span>
    <input class="td-search-term" data-demo-input="search" aria-label="搜索工单" placeholder="工单名称或编号">
    <button type="button" class="td-filter-trigger" data-demo="filters" aria-label="高级筛选">${glyph('filter')}</button>
  </div>`;
}

export function workOrderRows(records, selected = new Set([workOrders[0][0]])) {
  return records.map(([number, title, owner, status]) => `<tr${selected.has(number) ? ' class="td-selected-row"' : ''}>
    <td class="td-check-cell"><input type="checkbox" data-demo-input="row-check" value="${esc(number)}" aria-label="选择${esc(title)}" ${selected.has(number) ? 'checked' : ''}></td>
    <td>${esc(number)}</td><td>${esc(title)}</td><td>${esc(owner)}</td>
    <td>${state(esc(status), status === '进行中' ? 'active' : status === '已完成' ? 'success' : 'neutral')}</td>
    <td><button type="button" class="td-link" data-demo="detail" data-number="${esc(number)}">详情</button><button type="button" class="td-row-more" data-demo="row-more" data-number="${esc(number)}" aria-label="${esc(title)}更多操作">${glyph('chevron-down')}</button></td>
  </tr>`).join('');
}

function table() {
  return `<div class="td-table-scroll"><table class="td-table">
    <thead><tr><th class="td-check-cell"><input type="checkbox" data-demo-input="all-check" aria-label="选择本页"></th>
      <th>工单编号</th><th>工单名称</th><th>负责人</th><th>状态</th><th>操作</th></tr></thead>
    <tbody>${workOrderRows(workOrders)}</tbody>
  </table></div>`;
}

function pager() {
  return `<div class="td-pager"><span data-demo-count>共 48 条</span>
    <div><button type="button" class="td-page-size" data-demo="page-size">20 条/页 ${glyph('chevron-down')}</button>
    <span data-demo-pages><span class="td-page-active">1</span>　2　3</span>
    <span>前往</span><input class="td-page-number" data-demo-input="page" aria-label="跳到页码" inputmode="numeric" value="1"><span>页</span></div>
  </div>`;
}

function listPage() {
  return `<div class="td-page">
    <div class="td-page-header"><strong>设备工单</strong>${unifiedSearch()}${button('新建', 'primary', 'new')}</div>
    <div class="td-tabs-line">${['全部','待处理','已完成'].map((text,index) => `<button type="button" data-demo="tab" aria-pressed="${index === 0}" class="${index === 0 ? 'active' : ''}">${text}</button>`).join('')}</div>
    ${table()}${pager()}
  </div>`;
}

function formField(label, value, options = {}) {
  const { readonly = false, control = '', span = '', key = '', required = false } = options;
  return `<div class="td-field ${span}"><span>${label}</span>
    ${readonly ? `<span class="td-input readonly">${esc(value)}</span>` : control ?
      `<button type="button" class="td-input" data-demo="field" data-key="${key}" aria-label="${label}"><span>${esc(value)}</span>${glyph(control)}</button>` :
      `<input class="td-input" name="${key}" aria-label="${label}" value="${esc(value)}" ${required ? 'required' : ''}>`}
  </div>`;
}

export function formPage(editable, record, values = {}) {
  const [number, name, owner, status] = record ?? workOrders[0];
  const title = editable && !record ? '新建设备工单' : name;
  return `<div class="td-page">
    <div class="td-detail-header">
      <div class="td-detail-header__left"><button type="button" data-demo="back">← 返回</button><i></i><strong>${esc(title)}</strong>
        ${editable ? '' : state(esc(status), 'active')}</div>
      <div class="td-actions">${editable ? button('取消', '', 'back') + button('保存', 'primary', 'save') : button('编辑', '', 'edit')}</div>
    </div>
    <section class="td-form">
      <h3 class="td-section-title">基本信息</h3>
      <div class="td-form-grid">
        ${editable && !record ? '' : formField('工单编号', number, {readonly:true})}
        ${formField('工单名称', editable && !record ? '' : name, {readonly:!editable,key:'name',required:true})}
        ${formField('工单类型', values.type ?? '例行巡检', {readonly:!editable,control:'chevron-down',key:'type'})}
        ${formField('负责人', owner, {readonly:!editable,control:'search',key:'owner'})}
        ${formField('计划开始', values.start ?? '2026-12-22', {readonly:!editable,control:'calendar',key:'start'})}
        ${formField('计划结束', values.end ?? '2026-12-24', {readonly:!editable,control:'calendar',key:'end'})}
        ${formField('备注', values.note ?? (editable && !record ? '' : '核对设备运行状态及巡检记录。'), {readonly:!editable,span:'td-span-all',key:'note'})}
        ${editable ? `<div class="td-field td-attachments"><span>附件</span>${button('上传附件', '', 'attach')}<input type="file" data-demo-input="files" multiple hidden><span data-demo-files></span></div>` : ''}
      </div>
      <p data-demo-message role="status"></p>
    </section>
  </div>`;
}

export function filterPanel() {
  return `<div class="td-filter-overlay">
    <div class="td-filter-columns">
      <div class="td-filter-options"><strong>筛选</strong>${[['workshop','所属车间'],['status','工单状态'],['owner','负责人'],['date','计划时间']].map(([key,label],index) => `<button type="button" data-demo="filter-group" data-key="${key}" class="${index === 0 ? 'active' : ''}">${label}</button>`).join('')}</div>
      <div class="td-filter-tree">
        <div class="td-input">${glyph('search')} 搜索车间</div>
        <div class="td-tree-item">⌄ <i class="td-check checked"></i>生产运营中心</div>
        <div class="td-tree-item nested">⌄ <i class="td-check checked"></i>设备运维部</div>
        <div class="td-tree-item leaf"><i class="td-check checked"></i>一号线</div>
        <div class="td-tree-item leaf"><i class="td-check"></i>二号线</div>
      </div>
    </div>
    <div class="td-filter-footer"><button type="button" class="td-link" data-demo="reset-filters">重置筛选条件</button>
      <div class="td-actions">${button('取消', 'muted', 'cancel-filters')}${button('确定', 'primary', 'apply-filters')}</div>
    </div>
  </div>`;
}

function lookup() {
  return `<div class="td-example-stack">
    <div class="td-field"><span>负责人</span><div class="td-lookup"><input data-demo-input="owner" aria-label="搜索负责人" value="陈"><button type="button" data-demo="lookup" aria-label="搜索人员">${glyph('search')}</button></div>
      <ul class="td-lookup-popper" data-lookup-items><li><button type="button" data-demo="choose-owner">陈佳</button></li><li><button type="button" data-demo="choose-owner">陈玮</button></li><li><button type="button" data-demo="choose-owner">陈宁</button></li></ul>
    </div>
    <div class="td-field"><span>已选负责人</span><div class="td-lookup"><output data-demo-owner>陈佳</output><button type="button" data-demo="clear-owner" aria-label="清除负责人">${glyph('close')}</button></div></div>
  </div>`;
}

function confirmDialog() {
  return `<div class="td-dialog-scrim"><div class="td-confirm">
    <div class="td-confirm-head"><strong>确认完工</strong><button type="button" data-demo="dismiss" aria-label="关闭确认">${glyph('close')}</button></div>
    <div class="td-confirm-body">确认将该工单标记为已完成？</div>
    <div class="td-confirm-footer">${button('取消', '', 'dismiss')}${button('确定', 'primary', 'confirm')}</div>
  </div></div>`;
}

export const inspirationSamples = [
  { id:'list', kind: '页面', title: '设备工单列表', description: '页头同排筛选、页内标签、表格与分页', render: listPage },
  { id:'form', kind: '页面', title: '新建工单表单', description: '顶栏保存、三列字段和独立附件行', render: () => formPage(true) },
  { id:'detail', kind: '页面', title: '工单只读详情', description: '返回与状态、只读值块和编辑入口', render: () => formPage(false) },
  { id:'table', kind: '组件', title: '数据表格与分页', description: '表头、行选择、状态与详情操作', render: () => `<div class="td-table-example">${table()}${pager()}</div>` },
  { id:'search', kind: '组件', title: '一体式筛选', description: '搜索、条件标签、+2 和漏斗', compact: true, render: () => `<div class="td-search-example">${unifiedSearch()}</div>` },
  { id:'filters', kind: '组件', title: '双栏筛选面板', description: '分类、组织树、重置与确定', render: filterPanel },
  { id:'lookup', kind: '组件', title: '人员搜索选择', description: '关键词匹配、右侧搜索与已选值清除', compact: true, render: lookup },
  { id:'confirm', kind: '组件', title: '确认弹窗', description: '确认消息、关闭、取消与确定', render: confirmDialog },
];
