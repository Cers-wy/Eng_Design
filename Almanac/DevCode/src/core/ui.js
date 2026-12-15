import { icon } from './icons.js';
import { dialogMotion } from './motion.js';

export { icon };

export const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

export function button(action, label, glyph, options = {}) {
  const { plain, primary, danger, className, pressed, expanded, controls, popup, disabled, text, quiet } = options;
  const classes = [plain ? 'icon-btn' : 'btn-icon', primary && 'primary', danger && 'danger', quiet && 'quiet-action', className].filter(Boolean).join(' ');
  return `<button type="${action === 'submit-modal' ? 'submit' : 'button'}" class="${classes}"
    data-action="${esc(action)}" data-tooltip="${esc(label)}" aria-label="${esc(label)}"
    ${pressed === undefined ? '' : `aria-pressed="${!!pressed}"`}
    ${popup ? `aria-haspopup="${popup}"` : ''} ${expanded === undefined ? '' : `aria-expanded="${!!expanded}"`}${controls ? ` aria-controls="${esc(controls)}"` : ''}
    ${disabled ? 'disabled' : ''}>${icon(glyph)}${text ? `<span>${esc(label)}</span>` : ''}</button>`;
}

export function head(title, count, actions = '') {
  return `<header class="page-head"><h1>${esc(title)}</h1>${count == null ? '' : `<span class="count">${count}</span>`}<div class="actions">${actions}</div></header>`;
}

export const tag = (label, color = '') => label ? `<span class="tag ${color}">${esc(label)}</span>` : '';
export const empty = (label, action = '') => `<div class="empty"><p>${esc(label)}</p>${action}</div>`;
export const dateLabel = value => value || '—';
export const today = (value = new Date()) => {
  const pad = n => String(n).padStart(2, '0');
  return `${String(value.getFullYear()).padStart(4, '0')}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
};
export const toDate = value => new Date(value + 'T00:00:00');
export const money = cents => cents == null ? '—' : new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY',
}).format(cents / 100);

let fieldNumber = 0;
const nextFieldId = () => `almanac-field-${++fieldNumber}`;
const fieldLabel = (label, id) => `<label class="field-label" for="${id}"><span>${esc(label)}</span><span class="required-mark" aria-hidden="true">*</span></label>`;
const fieldError = id => `<span id="${id}-error" class="field-error" hidden></span>`;
const requiredLabel = (label, attrs) => /(?:^|\s)required(?:\s|$)/.test(attrs) ? `${label}（必填）` : label;
const fieldControl = input => input.closest('.field')?.querySelector('[data-picker]') || input;

export function restoreControlFocus(previous, root = document) {
  if (!previous) return;
  let control = previous;
  if (!previous.isConnected) {
    if (previous.dataset.action) {
      const matches = [...root.querySelectorAll('button[data-action]:enabled')].filter(button => button.dataset.action === previous.dataset.action);
      control = matches.find(button => button.className === previous.className) || matches[0];
    } else if (previous.dataset.select) {
      control = [...root.querySelectorAll('button[data-select]:enabled')]
        .find(button => button.dataset.select === previous.dataset.select && button.className === previous.className);
    } else {
      const source = previous.matches('[data-picker]') ? previous.closest('.field')?.querySelector('input, select') : previous;
      if (!source?.matches('input, select, textarea') || !(source.name || source.dataset.change)) return;
      const match = [...root.querySelectorAll(':is(input, select, textarea):enabled')].find(input =>
        input.name === source.name && input.dataset.change === source.dataset.change && input.type === source.type &&
        (!source.matches('[type="radio"], [type="checkbox"]') || input.value === source.value));
      control = match && fieldControl(match);
    }
  }
  control?.focus({ preventScroll: true });
}

export function field(label, name, value = '', type = 'text', attrs = '') {
  const id = nextFieldId();
  const calendar = type === 'date' || type === 'month';
  const input = `<input id="${calendar ? `${id}-value` : id}" name="${esc(name)}" type="${type}"
    value="${esc(value)}" ${calendar ? 'hidden' : ''} ${attrs}>`;
  if (type === 'time') return `<div class="field time-field">
    ${fieldLabel(label, id)}
    <div class="time-control" ${value ? '' : 'data-empty'}>${input}<span aria-hidden="true">输入时间</span></div>
    ${fieldError(id)}</div>`;
  if (!calendar) return `<div class="field">${fieldLabel(label, id)}${input}${fieldError(id)}</div>`;
  const placeholder = type === 'month' ? '选择月份' : '选择日期';
  return `<div class="field date-field">
    ${fieldLabel(label, id)}${input}
    <button id="${id}" class="date-trigger" type="button" data-picker="date" data-label="${esc(label)}"
      data-placeholder="${placeholder}" ${value ? '' : 'data-empty'} aria-haspopup="dialog" aria-expanded="false"
      aria-label="${esc(`${requiredLabel(label, attrs)}，${value || placeholder}`)}" ${/(?:^|\s)disabled(?:\s|$)/.test(attrs) ? 'disabled' : ''}>
      <span>${esc(value || placeholder)}</span>${icon('calendar')}
    </button>${fieldError(id)}
  </div>`;
}

export function select(label, key, value, entries, attrs = '', emptyLabel = '不限') {
  const id = nextFieldId();
  const multiple = Array.isArray(value);
  const current = multiple ? entries.filter(([id]) => value.includes(String(id))) :
    [entries.find(([id]) => String(value ?? '') === String(id)) || entries[0]].filter(Boolean);
  const selected = new Set(current.map(([id]) => id));
  const caption = current.map(([, title]) => title).join('、') || (multiple ? emptyLabel : '');
  // Keep form values and validation in a hidden control. Only the themed trigger is interactive.
  return `<div class="field select-field">
    ${fieldLabel(label, id)}
    <select name="${esc(key)}" hidden ${multiple ? 'multiple' : ''} ${attrs}>${entries.map(([id, title, historical]) =>
      `<option${historical === true ? ' hidden' : ''} value="${esc(id)}"${selected.has(id) ? ' selected' : ''}>${esc(title)}</option>`).join('')}</select>
    <button id="${id}" class="select-trigger" type="button" data-picker="select" data-label="${esc(label)}"
      aria-label="${esc(`${requiredLabel(label, attrs)}，${caption}`)}" aria-haspopup="listbox" aria-expanded="false"
      ${multiple ? `data-placeholder="${esc(emptyLabel)}"` : ''} ${/(?:^|\s)disabled(?:\s|$)/.test(attrs) ? 'disabled' : ''}>
      <span>${esc(caption)}</span>${icon('chevron-down')}
    </button>
    ${fieldError(id)}
  </div>`;
}

export function checkbox(label, name, checked, { attrs = '', iconOnly = false } = {}) {
  return `<label class="check${iconOnly ? ' check-only' : ''}">
    <input type="checkbox"${name ? ` name="${esc(name)}"` : ''}${checked ? ' checked' : ''} ${attrs}>
    <span class="check-mark" aria-hidden="true"></span><span${iconOnly ? ' class="sr-only"' : ''}>${esc(label)}</span>
  </label>`;
}

export function table(columns, rows, rowIds) {
  return `<div class="table-wrap"><table><thead><tr>${columns.map(column => `<th scope="col">${column}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((row, index) => `<tr${rowIds ? ` data-record-id="${esc(rowIds[index])}"` : ''}>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function optionButtons(values, current, action, label) {
  const group = label ? ` role="group" aria-label="${esc(label)}"` : '';
  return `<div class="segments${label ? ' joined' : ''}"${group}>${values.map(([value, label, glyph]) =>
    button(`${action}:${value}`, label, glyph, { pressed: current === value, plain: true })).join('')}</div>`;
}

let toastTimer;
export function say(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}
export function problemText(problem) {
  const message = problem?.message || String(problem);
  if (/\p{Script=Han}/u.test(message)) return message;
  if (/permission denied|operation not permitted|access is denied/i.test(message)) return '访问被拒绝，请检查文件或文件夹的权限';
  if (/no such file or directory|cannot find the (file|path) specified/i.test(message)) return '找不到文件或文件夹，请重新选择';
  if (/no space left|not enough space|disk full|database or disk is full/i.test(message)) return '磁盘空间不足，请释放空间后重试';
  if (/database is (locked|busy)/i.test(message)) return '本地数据库正忙，请稍后重试';
  if (/invalid pdf|missing pdf|failed to parse pdf|no pdf header found/i.test(message)) return '无法读取 PDF，请检查文件是否完整';
  if (/passwordexception|password required|password is required|incorrect password|encrypted pdf/i.test(message) ||
      problem?.name === 'PasswordException') return 'PDF 受密码保护，请使用已解锁的文件';
  console.error('操作失败', problem);
  return '操作失败，请检查相关文件或设置后重试';
}

function fieldProblem(input, label) {
  if (!input.willValidate) return '';
  const { validity, type, value } = input;
  if (validity.customError) return input.validationMessage;
  if (validity.badInput) return `请输入有效的${label}`;
  if (validity.valueMissing || (input.required && !value.trim())) {
    return input.matches('select, [type="date"], [type="month"]') ? `请选择${label}` : `请输入${label}`;
  }
  if (validity.rangeUnderflow) return `${label}须大于或等于 ${input.min}`;
  if (validity.rangeOverflow) return `${label}须小于或等于 ${input.max}`;
  if (validity.tooLong) return `${label}不能超过 ${input.maxLength} 个字符`;
  if (validity.tooShort) return `${label}至少需要 ${input.minLength} 个字符`;
  if (validity.typeMismatch && type === 'url') return '请输入完整的网址，例如 https://example.com';
  if (validity.stepMismatch) return `${label}须以 ${input.step || 1} 为步长`;
  return validity.valid ? '' : `请输入有效的${label}`;
}

export function validateControl(input) {
  const field = input.closest('.field');
  const error = field?.querySelector('.field-error');
  const control = fieldControl(input);
  const label = input.labels?.[0]?.textContent || input.name;
  const message = fieldProblem(input, control.dataset.label || field?.querySelector('.field-label > span')?.textContent || label);
  if (error) {
    error.textContent = message;
    error.hidden = !message;
    if (message) {
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', error.id);
    } else {
      control.removeAttribute('aria-invalid');
      control.removeAttribute('aria-describedby');
    }
  }
  return message ? { control, error, message } : null;
}

export function dialogButton(action, label, { primary = false, danger = false, submit = action === 'submit-modal', disabled = false } = {}) {
  const classes = ['dialog-button', primary && 'is-primary', danger && 'is-destructive'].filter(Boolean).join(' ');
  return `<button type="${submit ? 'submit' : 'button'}" class="${classes}" data-action="${esc(action)}"${disabled ? ' disabled' : ''}>${esc(label)}</button>`;
}

export function openModal(title, body, { actions = '', titleActions = '', wide = false, compact = false, sheet = false, drawer = false, replaceDrawer = false,
  origin, returnFocus = origin, closeLabel = '关闭', closeGlyph = 'close', confirmation = false, iconActions = false, explicitEscape = false,
  onAction, onClose, onChange, onSubmit } = {}) {
  const dialog = document.getElementById('modal');
  if (dialog.open) {
    dialog.close();
    dialog.dispatchEvent(new Event('almanac:close'));
  }
  const focus = returnFocus || document.activeElement;
  const abort = new AbortController();
  const { signal } = abort;
  let motion;
  let closing;
  let restoreFocus = true;
  let outsideTarget;
  const finish = () => {
    if (signal.aborted) return;
    abort.abort();
    motion?.cancel();
    closing?.cancel();
    delete dialog.dataset.originMotion;
    delete dialog.dataset.motionClosing;
    dialog.classList.remove('almanac-dialog', 'nonmodal-drawer', 'delete-confirmation', 'compact-icon-actions');
    if (confirmation) dialog.removeAttribute('aria-describedby');
    try {
      onClose?.(outsideTarget);
    } finally {
      // Keep the shared dialog host, not its closed form or preview nodes.
      if (!dialog.open && dialog.firstElementChild === form) dialog.replaceChildren();
    }
    if (restoreFocus) restoreControlFocus(focus);
  };
  const failure = error => {
    if (signal.aborted) return;
    const element = dialog.querySelector('.modal-error');
    element.textContent = problemText(error);
    element.hidden = false;
  };
  const status = message => {
    if (signal.aborted) return;
    const element = dialog.querySelector('.modal-status');
    element.textContent = message;
    element.hidden = !message;
  };
  let busy = false;
  async function run(fn) {
    if (busy || closing || signal.aborted) return;
    dialog.querySelector('.modal-error').hidden = true;
    status('');
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    try { await fn(); } catch (error) { failure(error); }
    finally {
      busy = false;
      if (!signal.aborted) dialog.removeAttribute('aria-busy');
    }
  }
  const close = (restore = true) => {
    if (signal.aborted || closing) return;
    restoreFocus = restore;
    const dismiss = () => {
      if (signal.aborted) return;
      dialog.close();
      finish();
    };
    closing = motion?.close();
    if (!closing) return dismiss();
    dialog.dataset.motionClosing = '';
    void closing.finished.then(dismiss, dismiss);
  };
  dialog.classList.toggle('almanac-dialog', Boolean(document.querySelector('#app.app-shell')));
  dialog.classList.toggle('delete-confirmation', confirmation);
  dialog.classList.toggle('compact-icon-actions', iconActions);
  dialog.classList.toggle('wide', wide);
  dialog.classList.toggle('compact', compact);
  dialog.classList.toggle('side-sheet', sheet || drawer);
  dialog.classList.toggle('nonmodal-drawer', drawer);
  dialog.toggleAttribute('data-origin-motion', !!origin);
  dialog.removeAttribute('aria-busy');
  dialog.innerHTML = `<form novalidate>
    <header class="modal-head"><h2 id="modal-title" tabindex="-1">${esc(title)}</h2>${titleActions ? `<div class="actions">${titleActions}</div>` : ''}</header>
    <div class="modal-body">${body}</div>
    <p class="modal-error" role="alert" hidden></p>
    <p class="modal-status" role="status" hidden></p>
    <footer class="modal-foot"><div class="actions">
      ${drawer || iconActions ? button('close-modal', closeLabel, closeGlyph) :
        `<button type="button" class="dialog-button" data-action="close-modal">${esc(closeLabel)}</button>`}${actions}
    </div></footer></form>`;
  const form = dialog.querySelector('form');
  const heading = form.querySelector('#modal-title');
  if (confirmation || !form.querySelector('[autofocus]')) heading.autofocus = true;
  dialog.addEventListener('almanac:close', finish, { signal });
  dialog.addEventListener('close', () => { if (!dialog.open) finish(); }, { signal });
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) close(); }, { signal });
  dialog.addEventListener('pointerdown', event => {
    if (event.target !== dialog && !event.target.closest('[data-action="close-modal"]')) motion?.cancel();
  }, { signal });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') motion?.cancel();
    if (closing) event.preventDefault();
    if (confirmation && event.target === heading && event.key === 'Enter') event.preventDefault();
    if (!(explicitEscape || compact) || event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || busy || closing) return;
    // An open picker consumes Escape before the event reaches the dialog.
    event.preventDefault();
    event.stopPropagation();
    close();
  }, { signal });
  let submitted = false;
  const refreshError = event => {
    const input = event.target;
    if (!input.matches('input, select, textarea') || !input.closest('.field') || input.parentElement.closest('[hidden]')) return;
    if (submitted || input.closest('.field').querySelector('.field-error:not([hidden])') ||
      (event.type === 'change' && input.value)) validateControl(input);
  };
  form.addEventListener('input', refreshError, { signal });
  form.addEventListener('change', refreshError, { signal });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!onSubmit || busy || closing) return;
    submitted = true;
    const invalid = [...form.elements].filter(input => input.matches('input, select, textarea') && !input.parentElement.closest('[hidden]'))
      .map(validateControl).find(Boolean);
    if (invalid) {
      const details = invalid.control.closest('details');
      if (details) details.open = true;
      invalid.control.focus();
      if (invalid.error) invalid.control.closest('.field').scrollIntoView({ block: 'center' });
      else failure(invalid.message);
      return;
    }
    void run(() => onSubmit(form, close));
  }, { signal });
  dialog.addEventListener('click', event => {
    if (sheet && event.target === dialog) {
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      if (!busy && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom)) close();
      return;
    }
    const action = event.target.closest('button[data-action]');
    if (!action) return;
    const key = action.dataset.action;
    if (key === 'close-modal') { if (!busy) close(); }
    else if (key !== 'submit-modal' && onAction) void run(() => onAction(key, form, close, action));
  }, { signal });
  if (onChange) dialog.addEventListener('change', event => {
    Promise.resolve(onChange(event, form)).catch(failure);
  }, { signal });
  dialog.setAttribute('aria-labelledby', 'modal-title');
  if (confirmation) dialog.setAttribute('aria-describedby', 'modal-confirmation-message');
  if (drawer) {
    dialog.show();
    const closeFromOutside = event => {
      if (busy || closing || event.composedPath().includes(dialog)) return;
      outsideTarget = event.target;
      close(false);
    };
    document.addEventListener('click', closeFromOutside, { signal, capture: true });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || busy) return;
      event.preventDefault();
      close();
    }, { signal });
  } else dialog.showModal();
  if (!replaceDrawer) motion = dialogMotion(dialog, origin, drawer);
  return { dialog, form, close, failure, status, signal };
}

export function confirmDelete(message, remove, { title = '确认删除' } = {}) {
  openModal(title, `<p id="modal-confirmation-message">${esc(message)}</p>`, {
    compact: true, confirmation: true,
    closeLabel: '取消',
    actions: dialogButton('confirm', '确认', { danger: true }),
    async onAction(action, _form, close) {
      if (action !== 'confirm') return;
      await remove();
      close();
    },
  });
}
