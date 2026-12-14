import { dependencyProblem } from './dependencies.js';
import { validateControl, problemText } from '../core/ui.js';
import DOMPurify from 'dompurify';
import { call, chooseFiles, readInput } from '../core/api.js';
import { attachmentEditor, fileType } from '../core/forms.js';
import { button, confirmDelete, dialogButton, esc, field, openModal, select, today } from '../core/ui.js';
import { choices, defaultStatus, nameOf, priorities, stageFor, stages } from './model.js';

export const sanitizeDetails = html => DOMPurify.sanitize(html || '', {
  ALLOWED_TAGS: ['p', 'div', 'br', 'b', 'i', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'a', 'img', 'span'],
  ALLOWED_ATTR: ['href', 'src', 'alt'], ALLOW_DATA_ATTR: false,
});
export function detailText(html) {
  const element = document.createElement('template');
  element.innerHTML = sanitizeDetails(html);
  return element.content.textContent.trim().replace(/\s+/g, ' ');
}

const formatting = [['bold', '加粗', 'bold'], ['italic', '斜体', 'italic'], ['underline', '下划线', 'underline'],
  ['insertUnorderedList', '项目符号', 'bullets'], ['insertOrderedList', '编号', 'numbering'],
  ['indent', '增加缩进', 'indent'], ['outdent', '减少缩进', 'outdent']];

function richEditor(html) {
  return `<section class="rich-field"><div class="section-head"><h3>详情</h3><div class="actions editor-actions">
    ${formatting.map(([command, label, glyph]) => button('format:' + command, label, glyph, { plain: true })).join('')}
    ${button('format-image', '插入图片', 'picture', { plain: true })}${button('format-link', '插入链接', 'link', { plain: true })}
    </div></div><div class="editor-link" hidden>${field('链接地址', 'editorLink', '', 'url')}
      ${button('apply-link', '插入链接', 'check')}</div>
    <div data-rich class="rich-content" contenteditable="true" role="textbox" aria-label="详情" aria-multiline="true">${sanitizeDetails(html)}</div></section>`;
}

function editDetails(form, signal) {
  const editor = form.querySelector('[data-rich]');
  const linkRow = form.querySelector('.editor-link');
  let selection;
  function insert(command, value) {
    editor.focus();
    if (selection && editor.contains(selection.commonAncestorContainer)) {
      const current = getSelection();
      current.removeAllRanges();
      current.addRange(selection);
    }
    document.execCommand(command, false, value);
    remember();
  }
  function remember() {
    const current = getSelection();
    if (current.rangeCount && editor.contains(current.anchorNode)) selection = current.getRangeAt(0).cloneRange();
  }
  document.addEventListener('selectionchange', remember, { signal });
  editor.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); }, { signal });
  editor.addEventListener('paste', event => {
    event.preventDefault();
    const image = [...event.clipboardData.items].find(item => ['image/png', 'image/jpeg', 'image/webp'].includes(item.type))?.getAsFile();
    if (image && image.size <= 2 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => { if (!signal.aborted) insert('insertImage', reader.result); };
      reader.readAsDataURL(image);
      return;
    }
    const markup = event.clipboardData.getData('text/html');
    if (markup) insert('insertHTML', sanitizeDetails(markup));
    else insert('insertText', event.clipboardData.getData('text/plain'));
  }, { signal });
  return {
    get html() { return sanitizeDetails(editor.innerHTML); },
    async action(action) {
      const [key, value] = action.split(':');
      if (key === 'format') insert(value);
      if (key === 'format-link') { linkRow.hidden = !linkRow.hidden; if (!linkRow.hidden) form.elements.editorLink.focus(); }
      if (key === 'apply-link') {
        const url = form.elements.editorLink.value.trim();
        if (!/^https?:\/\//i.test(url) || !form.elements.editorLink.checkValidity()) throw new Error('请输入有效的 HTTPS 或 HTTP 链接');
        if (!selection || selection.collapsed) insert('insertHTML', `<a href="${esc(url)}">${esc(url)}</a>`);
        else insert('createLink', url);
        linkRow.hidden = true;
        form.elements.editorLink.value = '';
      }
      if (key === 'format-image') {
        const [path] = await chooseFiles(['png', 'jpg', 'jpeg', 'webp'], false, '选择要插入的图片');
        if (!path || signal.aborted) return;
        const data = await readInput(path, false);
        if (data.length > 2 * 1024 * 1024) throw new Error('嵌入图片最大为 2 MB，可作为附件添加原图');
        const reader = new FileReader();
        const url = await new Promise((resolve, reject) => {
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(new Blob([data], { type: fileType(path) }));
        });
        if (!signal.aborted) insert('insertImage', url);
      }
    },
  };
}

function connectDependencyDisclosure(form, signal) {
  const disclosure = form.querySelector('.dependency-disclosure');
  const summary = disclosure.querySelector('summary');
  const content = disclosure.querySelector('.dependency-content');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let opening = disclosure.open;
  let motion;

  function settle() {
    motion?.cancel();
    motion = undefined;
    disclosure.open = opening;
    delete disclosure.dataset.animating;
  }

  summary.addEventListener('click', event => {
    event.preventDefault();
    opening = motion ? !opening : !disclosure.open;
    if (reducedMotion.matches || !content.animate) return settle();
    const from = disclosure.open ? content.getBoundingClientRect().height : 0;
    motion?.cancel();
    if (opening) disclosure.open = true;
    const to = opening ? content.getBoundingClientRect().height : 0;
    if (Math.abs(to - from) < 1) return settle();
    disclosure.dataset.animating = '';
    const animation = content.animate([{ height: from + 'px' }, { height: to + 'px' }], {
      duration: 205, easing: 'cubic-bezier(.22,.68,.27,1)', fill: 'both',
    });
    motion = animation;
    animation.finished.then(() => {
      if (motion === animation) settle();
    }, () => {});
  }, { signal });
  reducedMotion.addEventListener('change', () => { if (motion) settle(); }, { signal });
  signal.addEventListener('abort', () => motion?.cancel(), { once: true });
}

function dependencyField(label, key) {
  return `<div class="dependency-search" data-dependency-field="${key}">
    ${field(label, `${key}-query`, '', 'search', 'placeholder="按主题或编号搜索" autocomplete="off"')}
    <div class="dependency-selected" aria-label="已选${label}"></div>
    <div class="dependency-results" aria-label="${label}搜索结果" hidden></div>
  </div>`;
}

function connectDependencySearch(form, key, options, selectedIds, signal) {
  const group = form.querySelector(`[data-dependency-field="${key}"]`);
  const input = form.elements[`${key}-query`];
  const selected = new Set(selectedIds);
  const selectedList = group.querySelector('.dependency-selected');
  const results = group.querySelector('.dependency-results');
  const records = new Map(options.map(item => [item.id, item]));
  let matches = [];
  function paintSelected() {
    for (const node of form.querySelectorAll('[data-dependency-field] input[type=search]')) {
      node.setCustomValidity('');
      validateControl(node);
    }
    selectedList.innerHTML = [...selected].map(id => {
      const title = records.get(id)?.fields.title || id;
      return `<span class="dependency-chip">
        <span title="${esc(title)}">${esc(title)}</span>
        <button type="button" data-remove-dependency="${esc(id)}" aria-label="移除 ${esc(title)}">×</button>
        <input type="hidden" name="${key}" value="${esc(id)}">
      </span>`;
    }).join('');
  }
  function search() {
    const query = input.value.trim().toLocaleLowerCase();
    matches = query ? options.filter(item => !selected.has(item.id) &&
      [item.fields.title, item.id].some(value => String(value || '').toLocaleLowerCase().includes(query))).slice(0, 8) : [];
    results.hidden = !query;
    results.innerHTML = matches.length ? matches.map(item => `<button type="button" data-add-dependency="${esc(item.id)}">
      <span>${esc(item.fields.title)}</span><small>${esc(item.id.slice(0, 8))}</small>
    </button>`).join('') : '<p class="muted" role="status">没有匹配的记录</p>';
  }
  function add(id) {
    selected.add(id);
    input.value = '';
    paintSelected();
    search();
    input.focus();
  }
  input.addEventListener('input', search, { signal });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (matches[0]) add(matches[0].id);
    } else if (event.key === 'ArrowDown' && matches[0]) {
      event.preventDefault();
      results.querySelector('button').focus();
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      input.value = '';
      search();
    }
  }, { signal });
  group.addEventListener('click', event => {
    const candidate = event.target.closest('[data-add-dependency], [data-remove-dependency]');
    if (!candidate) return;
    if (candidate.dataset.addDependency) add(candidate.dataset.addDependency);
    else {
      selected.delete(candidate.dataset.removeDependency);
      paintSelected();
      search();
      input.focus();
    }
  }, { signal });
  paintSelected();
}

export function deleteWork(store, record) {
  const requirement = record.kind === 'requirement';
  const title = requirement ? '删除需求' : '删除任务';
  const scope = requirement ? '及其附件和由它转换的任务' : '及其附件';
  confirmDelete(`确定删除「${record.fields.title}」${scope}？`, () => store.remove([record.id]), { title });
}

export function editWork(store, { kind, record, status, start, direct = false, origin, onOpen, onClose, replaceDrawer = false }) {
  const requirement = kind === 'requirement';
  const existing = record?.fields || {};
  const versioned = direct || !!existing.version;
  const hasLegacyTimes = requirement && (existing.startTime || existing.endTime);
  const attachments = attachmentEditor(record?.files);
  const projects = choices(store, 'project');
  const statuses = store.all('status').filter(item => item.fields.enabled !== false || item.id === existing.status).map(item => [item.id, item.fields.title]);
  const converted = record && store.all('task').find(item => item.source === record.id);
  const dependencyOptions = store.all(kind).filter(item => item.id !== record?.id);
  const kindLabel = requirement ? '需求' : '任务';
  let details;
  const values = { priority: 'medium', owner: record ? '' : store.currentUser, status: status ?? (requirement ? '' : defaultStatus(store)), start, ...existing };
  const project = requirement && record && versioned ? field('项目','project-locked',nameOf(store,existing.project),'text','readonly') :
    select('项目', 'project', values.project, [['', '请选择'], ...projects], requirement ? 'required' : '');
  const category = select('分类', 'category', values.category, [['', '无'], ...choices(store, 'category')]);
  const priority = select('优先级', 'priority', values.priority, priorities);
  const statusField = requirement && !versioned ? field('状态', 'pending-status', '待分配', 'text', 'readonly') :
    select('状态', 'status', values.status, requirement ? [['','未开始'],...stages] : [['', '未分类'], ...statuses]);
  const dates = `${field('开始日期', 'start', values.start, 'date')}
    ${field('结束日期', 'end', values.end, 'date', `min="${esc(values.start)}"`)}`;
  const modal = openModal(`${record ? '编辑' : '新建'}${kindLabel}`, `
    ${field('主题', 'title', values.title, 'text', 'required maxlength="50"' + (record ? '' : ' autofocus'))}
    <div class="form-grid work-essential">${project}${priority}${category}${statusField}${dates}</div>
    ${versioned ? field('版本 / 迭代', 'version', values.version, 'text', record?'readonly':'required maxlength="50"') : ''}
    ${hasLegacyTimes ? `<div class="form-grid">
      ${field('开始时间', 'startTime', values.startTime, 'time')}${field('结束时间', 'endTime', values.endTime, 'time')}
    </div>` : ''}
    ${richEditor(values.description)}${attachments.markup}
    <div class="form-grid">${requirement ? `${field('提出人', 'proposer', values.proposer)}${field('来源', 'origin', values.origin)}
      ${record ? field('参与人', 'participants', values.participants) : ''}` : field('负责人', 'owner', values.owner, 'text', 'maxlength="120"')}</div>
    <details class="dependency-disclosure"><summary>${versioned ? '阶段日期与依赖关系' : '依赖关系'}</summary>
      <div class="dependency-content">
      ${versioned ? `<div class="form-grid">${stages.map(([id, title]) =>
        field(title + '日期', 'stage-' + id, values.stageDates?.[id], 'date')).join('')}</div>` : ''}
      <div class="dependency-grid">
        ${dependencyField(`前置${kindLabel}`, 'dependencies')}
        ${dependencyField(`后置${kindLabel}`, 'successors')}
      </div>
      </div>
    </details>
    ${record?.source ? `<div class="file-row"><span>来源需求</span><button type="button" class="link-button" data-action="related:${record.source}">${esc(store.get(record.source)?.fields.title)}</button></div>` : ''}
    `, {
    origin, drawer: true, replaceDrawer, onClose, closeLabel: replaceDrawer ? '返回详情' : '取消',
    actions: (record ? button('delete-work', '删除', 'trash', { plain: true }) : '') +
      (record && versioned ? button('convert', converted ? '查看关联任务' : '转为任务', 'arrow') : '') +
      button('submit-modal', '保存', 'save', { primary: true }),
    onChange(event, form) {
      if (event.target !== form.elements.start) return;
      form.elements.end.min = event.target.value;
      form.elements.end.dispatchEvent(new Event('change', { bubbles: true }));
    },
    async onAction(action, _form, close) {
      if (action === 'delete-work') {
        close();
        deleteWork(store, record);
      } else if (action === 'convert') {
        const origin = store.requestedScope;
        const id = converted?.id || await call('convert_requirement', { id: record.id });
        await store.loadIfActive(origin);
        close();
        if (store.requestedScope === origin) onOpen(id);
      } else if (action.startsWith('related:')) {
        close();
        onOpen(action.slice(8));
      } else if (!(await attachments.action(action))) await details.action(action);
    },
    async onSubmit(form, close) {
      const data = new FormData(form);
      const keys = ['title', 'project', 'priority', 'category', 'status', 'start', 'end'];
      if (requirement) keys.push('proposer', 'origin');
      else keys.push('owner');
      if (requirement && record) keys.push('participants');
      if (hasLegacyTimes) keys.push('startTime', 'endTime');
      if (versioned) keys.push('version');
      const fields = { ...existing, ...Object.fromEntries(keys.map(key => [key, String(data.get(key) || '').trim()])) };
      if(requirement&&record&&versioned){fields.project=existing.project;fields.version=existing.version;}
      fields.description = details.html;
      fields.dependencies = data.getAll('dependencies');
      fields.successors = data.getAll('successors');
      if (versioned) {
        if (!fields.version) throw new Error('请输入版本或迭代名称');
        fields.stageDates = Object.fromEntries(stages.map(([id]) => [id, data.get('stage-' + id)]).filter(([, value]) => value));
        if (fields.status !== existing.status && !fields.stageDates[fields.status]) fields.stageDates[fields.status] = today();
      }
      function report(key, message) {
        const input = form.elements.namedItem(key + '-query') || form.elements.namedItem(key);
        if (!input) throw new Error(message);
        const disclosure = input.closest('details');
        if (disclosure) disclosure.open = true;
        input.setCustomValidity(message);
        const invalid = validateControl(input);
        invalid?.control.focus();
        input.closest('.field').scrollIntoView({ block: 'center' });
      }
      const issue = dependencyProblem(dependencyOptions, record?.id, fields.dependencies, fields.successors);
      if (issue) return report(...issue);
      try {
        await store.save(kind, fields, record?.id, attachments.paths, attachments.removals);
      } catch (failure) {
        const message = problemText(failure);
        const key = [['前置','dependencies'], ['后置','successors'], ['所属项目','project'], ['结束日期','end'], ['名称不能为空','title']]
          .find(([prefix]) => message.includes(prefix))?.[1];
        if (!key) throw failure;
        return report(key, message);
      }
      close();
    },
  });
  for (const type of ['input','change']) modal.form.addEventListener(type, ({ target }) => {
    if (target.matches('input, select') && !target.closest('.dependency-search')) target.setCustomValidity('');
  }, { capture: true, signal: modal.signal });
  connectDependencyDisclosure(modal.form, modal.signal);
  connectDependencySearch(modal.form, 'dependencies', dependencyOptions, values.dependencies || [], modal.signal);
  connectDependencySearch(modal.form, 'successors', dependencyOptions,
    record ? dependencyOptions.filter(item => item.fields.dependencies?.includes(record.id)).map(item => item.id) : [], modal.signal);
  details = editDetails(modal.form, modal.signal);
  attachments.connect(modal.form);
}

export function assignIteration(store, record) {
  openModal('分配迭代', field('版本 / 迭代', 'version', record.fields.version, 'text', 'required maxlength="50"'), {
    compact: true,
    closeLabel: '取消',
    actions: dialogButton('submit-modal', '确认', { primary: true }),
    async onSubmit(form, close) {
      const version = form.elements.version.value.trim();
      if (!version) throw new Error('请输入版本或迭代名称');
      await store.save('requirement', stageFor('requirement', 'plan', today(), { ...record.fields, version }), record.id);
      close();
    },
  });
}
