import { openFilter, matches, textFilter } from '../core/forms.js';
import { PAGE_SIZE, paginate, paginationControls } from '../core/pagination.js';
import { button, checkbox, confirmDelete, esc, field, icon, openModal, tag } from '../core/ui.js';

const groups = [['project', '项目', 'folder'], ['status', '任务状态', 'task'], ['category', '任务分类', 'sliders']];
const conditions = [textFilter('title', '名称'), textFilter('code', '编码')];

export function basicSettings(store, redraw) {
  const filters = new Map();
  let selected;
  let group = groups[0][0];
  const pages = new Map();
  const current = () => groups.find(([kind]) => kind === group);
  const activeFilter = () => filters.get(group) || {};

  function markSelected(id) {
    selected = id;
    for (const row of document.querySelectorAll('.basic-list .basic-row')) {
      const active = Boolean(id) && row.dataset.action === 'basic-edit:' + id;
      row.classList.toggle('is-selected', active);
      row.setAttribute('aria-expanded', String(active));
      row.closest('.basic-entry')?.classList.toggle('is-selected', active);
    }
  }

  function edit(kind, id, origin) {
    const record = id && store.get(id);
    const data = record?.fields || {};
    const label = groups.find(([key]) => key === kind)?.[1];
    if (!label) return;
    openModal(record ? label + '详情' : '新增' + label, `
      ${field('编码', 'code', data.code || '自动生成', 'text', 'readonly')}
      ${field('名称', 'title', data.title, 'text', 'required maxlength="50"')}
      <label class="field"><span>备注</span><textarea name="note" rows="3">${esc(data.note)}</textarea></label>
      ${checkbox('启用状态', 'enabled', data.enabled !== false)}`, {
      origin, drawer: true, closeLabel: '取消', onClose: () => markSelected(undefined),
      actions: (record ? button('basic-remove', '删除' + label, 'trash', { plain: true }) : '') +
        button('submit-modal', '保存', 'save', { primary: true }),
      onAction(action, _form, close) {
        if (action !== 'basic-remove') return;
        close();
        confirmDelete(`确定删除「${data.title}」？`, () => store.remove([id]), { title: `删除${label}` });
      },
      async onSubmit(form, close) {
        const values = { ...data, title: form.elements.title.value.trim(), note: form.elements.note.value };
        values.enabled = form.elements.enabled.checked;
        await store.save(kind, values, id);
        close();
      },
    });
    markSelected(record?.id);
  }

  return {
    get page() { return pages.get(group) ?? 0; },
    get group() { return group; },
    get label() { return current()[1]; },
    get keyword() { return activeFilter().title || ''; },
    get hasMoreFilters() { return Boolean(activeFilter().code); },
    setKeyword(value) {
      if (value === this.keyword) return false;
      filters.set(group, { ...activeFilter(), title: value });
      pages.delete(group);
      return true;
    },
    render() {
      const [, label, glyph] = current();
      const filter = activeFilter();
      const page = paginate(store.all(group).filter(item => matches(item, conditions, filter)), pages.get(group), store.hasMore ? store.total : undefined);
      pages.set(group, page.page);
      const rows = page.rows.map(({ id, fields }) => {
        const disabled = fields.enabled === false;
        return `<div class="basic-entry${selected === id ? ' is-selected' : ''}"${disabled ? ' data-disabled' : ''}><button type="button" class="issue-row basic-row${selected === id ? ' is-selected' : ''}" data-action="basic-edit:${esc(id)}"
          aria-expanded="${selected === id}" aria-controls="modal" title="${esc(fields.title)}">
          <span class="basic-row-icon">${icon(glyph)}</span>
          <span class="basic-name"><span class="issue-title">${esc(fields.title)}</span>
            ${disabled ? tag('已停用', 'amber') : ''}</span>
          <span class="basic-row-code">${esc(fields.code || '—')}</span>
        </button>
        <button type="button" class="basic-toggle" data-action="basic-toggle:${esc(id)}" data-state="${disabled ? 'disabled' : 'enabled'}"
          aria-label="${disabled ? '启用' : '停用'}${esc(fields.title)}">${disabled ? '启用' : '停用'}</button></div>`;
      }).join('');
      return `<div class="settings-layout basic-layout">
        <nav class="settings-nav" aria-label="字典分类">
          <div class="basic-nav-caption">字典分类</div>
          ${groups.map(([kind, name, groupIcon]) => `<button type="button" data-action="basic-group:${kind}" ${kind === group ? 'class="active" aria-current="true"' : ''}>${icon(groupIcon)}<span>${name}</span></button>`).join('')}
        </nav>
        <section class="list-view basic-list" data-basic-group="${group}" aria-label="${label}资料列表">
          <div class="basic-table">
            <div class="basic-list-columns" aria-hidden="true"><span></span><span>名称</span><span>编码</span><span class="basic-col-action">操作</span></div>
            <div class="basic-table-body">${rows || '<p class="muted section-note">' + (Object.values(filter).some(Boolean) ? '没有符合筛选条件的记录' : '暂无' + label) + '</p>'}</div>
          </div>
          ${paginationControls(page, 'basic-page:' + group, label + '分页')}
        </section>
      </div>`;
    },
    action(key, value, origin) {
      if (key === 'basic-toggle') {
        const record = store.get(value);
        if (!record || record.kind !== group) return;
        origin.disabled = true;
        return store.save(group, { ...record.fields, enabled: record.fields.enabled === false }, value)
          .finally(() => { origin.disabled = false; });
      }
      if (key === 'basic-group' && group !== value && groups.some(([kind]) => kind === value)) {
        group = value;
        markSelected(undefined);
        redraw();
      }
      if (key === 'basic-search') {
        const kind = group;
        openFilter(origin, '更多筛选', conditions.filter(condition => condition.key !== 'title'), activeFilter(), next => {
          filters.set(kind, { ...next, title: filters.get(kind)?.title || '' });
          pages.delete(kind);
          redraw();
        }, { more: true });
      }
      if (key === 'basic-page') {
        const [kind, delta] = value.split(':');
        const next = (pages.get(kind) || 0) + Number(delta);
        if (store.hasMore && next * PAGE_SIZE >= store.loaded) {
          return store.extend((next + 1) * PAGE_SIZE).then(ok => {
            if (ok && group === kind) { pages.set(kind, next); redraw(); }
          });
        }
        pages.set(kind, next);
        redraw();
      }
      if (key === 'basic-add') edit(value || group, undefined, origin);
      if (key === 'basic-edit') {
        const record = store.get(value);
        if (record) edit(record.kind, record.id, origin);
      }
    },
  };
}
