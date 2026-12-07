import { chooseFiles, extension, fileName, readAttachment, saveBytes } from './api.js';
import { button, checkbox, esc, field, problemText, select, validateControl } from './ui.js';

let activeFilter;

export function closeFilter() {
  activeFilter?.();
}

export function openFilter(trigger, title, definitions, current, update, { saveLabel, afterSave, more = false } = {}) {
  const sameTrigger = trigger.getAttribute('aria-expanded') === 'true';
  closeFilter();
  if (sameTrigger) return;

  const panel = document.createElement('section');
  panel.id = 'filter-popover';
  panel.className = saveLabel ? 'filter-popover filter-config' : 'filter-popover';
  panel.classList.toggle('filter-more', more);
  panel.popover = 'manual';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'filter-heading');
  const controls = definitions.map(({ key, label, choices, type, attrs, multiple, emptyLabel, checkboxes }) => {
      if (!choices) return field(label, key, current[key], type, attrs);
      if (checkboxes) return `<div class="filter-checkboxes" role="group" aria-label="${esc(label)}">
        ${choices.map(([value, name]) => checkbox(name, key, current[key]?.includes(value), {
          attrs: `value="${esc(value)}"`,
        })).join('')}
      </div>`;
      return multiple ? select(label, key, current[key] || [], choices, attrs, emptyLabel) :
        select(label, key, current[key], [['', emptyLabel || '不限'], ...choices]);
  });
  const sections = new Map();
  if (more) definitions.forEach((definition, index) => {
    const label = definition.section || definition.label;
    if (!sections.has(label)) sections.set(label, []);
    sections.get(label).push(index);
  });
  const fieldsMarkup = more ? `<div class="filter-more-layout">
    <div class="filter-sections" role="tablist" aria-label="筛选条件" aria-orientation="vertical">${[...sections.keys()].map((label, index) =>
      `<button type="button" role="tab" id="filter-tab-${index}" aria-controls="filter-section-${index}"
        data-filter-tab="${index}">${esc(label)}</button>`).join('')}</div>
    <div class="filter-fields">${[...sections.values()].map((indices, index) => `<section role="tabpanel" id="filter-section-${index}"
      aria-labelledby="filter-tab-${index}" hidden>${indices.map(i => controls[i]).join('')}</section>`).join('')}</div>
    </div>` : `<div class="filter-fields">${controls.join('')}</div>`;
  panel.innerHTML = `<form novalidate>
    <h2 id="filter-heading">${esc(title)}</h2>
    ${fieldsMarkup}
    <p class="field-error filter-error" role="alert" hidden></p>
    <footer class="actions">${more ? `
      <button class="dialog-button" type="button" data-action="reset-filter">重置条件</button>
      <button class="dialog-button" type="button" data-filter-cancel>取消</button>
      <button class="dialog-button is-primary" type="submit">确定</button>` : `
      ${button('reset-filter', saveLabel ? '取消' : '清空筛选', saveLabel ? 'close' : 'reset', { plain: true })}
      ${button('submit-modal', saveLabel || '应用筛选', saveLabel ? 'save' : 'confirm', { primary: true })}`}
    </footer>
  </form>`;
  const form = panel.querySelector('form');
  const error = panel.querySelector('.filter-error');
  const fields = panel.querySelector('.filter-fields');
  const reset = form.querySelector('[data-action="reset-filter"]');
  const submit = form.querySelector('button[type="submit"]');
  let saving = false;
  const abort = new AbortController();
  const { signal } = abort;
  const tabs = [...panel.querySelectorAll('[data-filter-tab]')];
  const fieldPanels = [...fields.querySelectorAll('[role="tabpanel"]')];
  const sectionIndices = [...sections.values()];
  function selectSection(index, focus = false) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      fieldPanels[i].hidden = i !== index;
    });
    if (focus) tabs[index]?.focus({ preventScroll: true });
  }
  function markSections() {
    const data = new FormData(form);
    tabs.forEach((tab, index) => tab.toggleAttribute('data-filter-filled', sectionIndices[index].some(i =>
      data.getAll(definitions[i].key).some(value => value.trim()))));
  }
  if (more) {
    markSections();
    selectSection(Math.max(0, tabs.findIndex(tab => tab.hasAttribute('data-filter-filled'))));
    panel.querySelector('[data-filter-cancel]').addEventListener('click', () => close(true), { signal });
    panel.addEventListener('click', event => {
      const tab = event.target.closest('[data-filter-tab]');
      if (tab) selectSection(Number(tab.dataset.filterTab));
    }, { signal });
    panel.addEventListener('keydown', event => {
      const index = tabs.indexOf(event.target);
      if (index < 0) return;
      const next = { ArrowDown: (index + 1) % tabs.length, ArrowUp: (index - 1 + tabs.length) % tabs.length,
        Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      selectSection(next, true);
    }, { signal });
    fields.addEventListener('input', markSections, { signal });
    fields.addEventListener('change', markSections, { signal });
  }
  function close(restore = false) {
    if (signal.aborted) return;
    abort.abort();
    activeFilter = undefined;
    panel.remove();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
  }
  function place() {
    if (!trigger.isConnected) return close();
    const anchor = trigger.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const clip = trigger.closest('.main-canvas, .content')?.getBoundingClientRect();
    if (clip && (anchor.top < clip.top || anchor.bottom > clip.bottom)) return close();
    const gap = 8;
    const edge = 8;
    const below = clientHeight - anchor.bottom - gap - edge;
    const above = anchor.top - gap - edge;
    const fullHeight = form.offsetHeight - fields.clientHeight + fields.scrollHeight;
    const openAbove = fullHeight > below && above > below;
    panel.style.left = `${Math.max(edge, Math.min(anchor.right - panel.offsetWidth, clientWidth - panel.offsetWidth - edge))}px`;
    panel.style.setProperty('--filter-max-height', `${Math.max(0, openAbove ? above : below)}px`);
    panel.style.top = `${openAbove ? anchor.top - panel.offsetHeight - gap : anchor.bottom + gap}px`;
  }
  async function apply(values) {
    if (!saveLabel) {
      close(true);
      update(values);
      return;
    }
    if (saving) return;
    saving = true;
    reset.disabled = submit.disabled = true;
    fields.inert = true;
    form.setAttribute('aria-busy', 'true');
    error.hidden = true;
    try {
      await update(values);
    } catch (problem) {
      error.textContent = problemText(problem);
      error.hidden = false;
      if (!signal.aborted) place();
      return;
    } finally {
      saving = false;
      reset.disabled = submit.disabled = false;
      fields.inert = false;
      form.removeAttribute('aria-busy');
    }
    close(true);
    afterSave?.();
  }
  panel.addEventListener('toggle', () => { if (!panel.matches(':popover-open')) close(); }, { signal });
  document.addEventListener('pointerdown', event => {
    if (!saving && !panel.contains(event.target) && !trigger.contains(event.target)) close();
  }, { signal });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    if (!saving) close(true);
  }, { signal });
  reset.addEventListener('click', () => {
    if (!more) return saveLabel ? close(true) : apply({});
    for (const control of form.elements) {
      if (!control.name) continue;
      if (control.multiple) control.selectedIndex = -1;
      else if (control.type === 'checkbox') control.checked = false;
      else control.value = '';
      if (control.matches('.date-field input, .select-field select')) {
        control.dispatchEvent(new Event('input', { bubbles: true }));
      }
      validateControl(control);
    }
    error.hidden = true;
    markSections();
  }, { signal });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (saving) return;
    const invalid = [...form.elements].filter(control => control.matches('input, select')).map(validateControl).find(Boolean);
    if (invalid) {
      if (more) selectSection(fieldPanels.indexOf(invalid.control.closest('[role="tabpanel"]')));
      invalid.control.focus();
      return;
    }
    const formData = new FormData(form);
    const data = Object.fromEntries(definitions.flatMap(({ key, multiple }) => {
      const value = multiple ? formData.getAll(key) : formData.get(key)?.trim();
      return (multiple ? value.length : value) ? [[key, value]] : [];
    }));
    try {
      for (const { key, validate } of definitions) if (data[key]) validate?.(data[key]);
    } catch (problem) {
      error.textContent = problemText(problem);
      error.hidden = false;
      return;
    }
    apply(data);
  }, { signal });
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', panel.id);
  trigger.insertAdjacentElement('afterend', panel);
  activeFilter = close;
  panel.showPopover();
  place();
  window.addEventListener('scroll', place, { signal, capture: true, passive: true });
  window.addEventListener('resize', place, { signal });
  panel.querySelector(more ? '[role="tab"][aria-selected="true"]' :
    '.field :is(input:not([hidden]), [data-picker]), .filter-checkboxes input')?.focus({ preventScroll: true });
}

export function matches(record, definitions, filter) {
  return definitions.every(def => {
    const value = filter[def.key];
    return Array.isArray(value) ? !value.length || value.some(option => def.test(record, option)) : !value || def.test(record, value);
  });
}

export const includes = (value, filter) => String(value ?? '').toLocaleLowerCase().includes(filter.toLocaleLowerCase());
export const textFilter = (key, label) => ({ key, label, test: ({ fields }, value) => includes(fields[key], value) });
export const exactFilter = (key, label, choices) => ({ key, label, choices, test: ({ fields }, value) => String(fields[key] ?? '') === value });
export const rangeFilter = (key, label, fieldKey, type, boundary, convert = value => value) => ({
  key, label, type, attrs: type === 'number' ? 'step="0.01"' : '',
  validate: convert,
  test: ({ fields }, value) => fields[fieldKey] != null && fields[fieldKey] !== '' &&
    (boundary === 'min' ? fields[fieldKey] >= convert(value) : fields[fieldKey] <= convert(value)),
});

export function attachmentEditor(files = []) {
  const added = [];
  const removed = new Set();
  let container;
  function paint() {
    if (!container) return;
    const rows = files.filter(file => !file.original && !removed.has(file.id)).map(file =>
      [file.name, button('file-save:' + file.id, '另存附件', 'download', { plain: true }) +
        button('file-remove:' + file.id, '移除附件', 'close', { plain: true })]);
    added.forEach((path, index) => rows.push([fileName(path), button('file-undo:' + index, '移除待上传附件', 'close', { plain: true })]));
    container.innerHTML = rows.map(([name, actions]) =>
      `<div class="file-row"><span>${esc(name)}</span><div class="actions">${actions}</div></div>`).join('');
  }
  return {
    get paths() { return [...added]; },
    get removals() { return [...removed]; },
    get entries() {
      return [...files.filter(file => !removed.has(file.id)),
        ...added.map((path, index) => ({ path, name: fileName(path), id: String(index) }))];
    },
    markup: `<section class="attachments"><div class="section-head"><h3>附件</h3>${button('file-add', '添加附件', 'clip', { quiet: true })}</div><div data-files></div></section>`,
    connect(form) { container = form.querySelector('[data-files]'); paint(); },
    async action(action) {
      const [key, value] = action.split(':');
      if (key === 'file-add') {
        const paths = await chooseFiles(undefined, true, '选择要添加的附件');
        added.push(...paths.filter(path => !added.includes(path)));
      } else if (key === 'file-remove') removed.add(value);
      else if (key === 'file-undo') added.splice(Number(value), 1);
      else if (key === 'file-save') {
        const file = files.find(file => file.id === value);
        await saveBytes(await readAttachment(file.id), file.name);
      } else return false;
      paint();
      return true;
    },
  };
}

export const fileType = name => ({
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
})[extension(name)];
