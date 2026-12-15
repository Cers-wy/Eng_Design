import { esc, icon, today } from './ui.js';

const pickerId = 'almanac-picker';
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const dateValue = value => today(value).padStart(10, '0');

function makeDate(year, month, day = 1) {
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(12, 0, 0, 0);
  return date;
}

function calendarView(popup, input, month, focusValue) {
  const year = month.getFullYear();
  const index = month.getMonth();
  const monthOnly = input.type === 'month';
  const selected = input.value;
  const now = today().slice(0, monthOnly ? 7 : 10);
  const unit = monthOnly ? '月份' : '日期';
  const title = monthOnly ? `${year} 年` : `${year} 年 ${index + 1} 月`;
  const start = 1 - (month.getDay() + 6) % 7;
  const days = makeDate(year, index + 1, 0).getDate();
  const count = monthOnly ? 12 : Math.ceil((1 - start + days) / 7) * 7;
  const choices = Array.from({ length: count }, (_, offset) => {
    const date = monthOnly ? makeDate(year, offset) : makeDate(year, index, start + offset);
    const value = dateValue(date).slice(0, monthOnly ? 7 : 10);
    const label = monthOnly ? `${offset + 1} 月` : date.getDate();
    const outside = !monthOnly && date.getMonth() !== index;
    const disabled = date.getFullYear() < 1 || date.getFullYear() > 9999 ||
      (input.min && value < input.min) || (input.max && value > input.max);
    return `<button type="button" tabindex="-1" data-value="${value}" aria-label="${value}" aria-pressed="${value === selected}"
      ${value === now ? 'aria-current="date"' : ''} ${outside ? 'data-outside' : ''} ${disabled ? 'disabled' : ''}>${label}</button>`;
  }).join('');
  popup.innerHTML = `
    <div class="picker-heading">
      <button type="button" data-step="-1" aria-label="${monthOnly ? '上一年' : '上个月'}" data-tooltip="${monthOnly ? '上一年' : '上个月'}"
        ${year === 1 && (monthOnly || index === 0) ? 'disabled' : ''}>${icon('chevron-left')}</button>
      <b aria-live="polite">${title}</b>
      <button type="button" data-step="1" aria-label="${monthOnly ? '下一年' : '下个月'}" data-tooltip="${monthOnly ? '下一年' : '下个月'}"
        ${year === 9999 && (monthOnly || index === 11) ? 'disabled' : ''}>${icon('chevron-right')}</button>
    </div>
    ${monthOnly ? '' : `<div class="picker-weekdays" aria-hidden="true">${weekdays.map(day => `<span>${day}</span>`).join('')}</div>`}
    <div class="picker-dates${monthOnly ? ' picker-months' : ''}">${choices}</div>
    <div class="picker-footer">
      ${input.required || input.hasAttribute('data-no-clear') ? '' : `<button type="button" data-value="" aria-label="清除${unit}" data-tooltip="清除${unit}">${icon('reset')}</button>`}
      <button type="button" class="picker-today" data-value="${now}" aria-label="${monthOnly ? '本月' : '今天'}" data-tooltip="${monthOnly ? '本月' : '今天'}"
        ${(input.min && now < input.min) || (input.max && now > input.max) ? 'disabled' : ''}>${icon('calendar-today')}</button>
    </div>
    <div class="picker-entry">
      <input type="text" aria-label="输入${unit}，${monthOnly ? '年和月' : '年、月和日'}" aria-describedby="${pickerId}-entry-error"
        spellcheck="false" placeholder="${monthOnly ? '年-月' : '年-月-日'}" value="${esc(selected)}">
      <button type="button" data-apply-date aria-label="应用日期" data-tooltip="应用日期">${icon('confirm')}</button>
    </div>
    <p id="${pickerId}-entry-error" class="field-error" role="status" hidden></p>`;
  const buttons = [...popup.querySelectorAll('.picker-dates button:enabled')];
  const focus = buttons.find(button => button.dataset.value === focusValue) ||
    buttons.find(button => button.dataset.value === selected) ||
    buttons.find(button => button.dataset.value === now) ||
    buttons.find(button => !button.hasAttribute('data-outside')) || buttons[0];
  if (focus) focus.tabIndex = 0;
  return focus || popup.querySelector('button:enabled');
}

function syncPicker(input) {
  const trigger = input.closest('.field')?.querySelector('[data-picker]');
  if (!trigger) return;
  const select = input.matches('select');
  const value = select ? [...input.selectedOptions].map(option => option.textContent).join('、') : input.value;
  const caption = value || trigger.dataset.placeholder || '';
  trigger.querySelector('span').textContent = caption;
  trigger.setAttribute('aria-label', `${trigger.dataset.label}${input.required ? '（必填）' : ''}，${caption}`);
  trigger.toggleAttribute('data-empty', !select && !value);
  trigger.disabled = input.disabled || input.readOnly;
}

export function installPickers() {
  let active;

  function close(restoreFocus = false) {
    if (!active) return;
    const { popup, trigger } = active;
    active = undefined;
    popup.remove();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  function place() {
    if (!active) return;
    const { popup, trigger, select } = active;
    if (!trigger.isConnected || trigger.closest('dialog:not([open])')) return close();
    const anchor = trigger.getBoundingClientRect();
    const viewport = document.documentElement;
    const scroller = trigger.closest('.filter-fields, .modal-body, .main-canvas, .content');
    const clip = scroller?.getBoundingClientRect();
    if (clip && (anchor.top < clip.top - 1 || anchor.bottom > clip.bottom + 1)) return close();
    const padding = 8;
    const width = Math.min(viewport.clientWidth - padding * 2, select ? Math.max(anchor.width, 152) : 320);
    const left = Math.min(Math.max(padding, anchor.left), viewport.clientWidth - width - padding);
    popup.style.width = `${width}px`;
    // Keep configuration actions clickable while the multiple-choice list is open.
    const verticalAnchor = trigger.closest('.filter-config')?.getBoundingClientRect() ?? anchor;
    const below = viewport.clientHeight - verticalAnchor.bottom - padding * 2;
    const above = verticalAnchor.top - padding * 2;
    const openAbove = popup.scrollHeight > below && above > below;
    popup.style.maxHeight = `${Math.max(1, openAbove ? above : below)}px`;
    popup.style.left = `${left}px`;
    popup.style.top = `${openAbove ? verticalAnchor.top - popup.offsetHeight - padding : verticalAnchor.bottom + padding}px`;
  }

  function notifyChange(input) {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function commit(value) {
    const { input } = active;
    input.value = value;
    close(true);
    notifyChange(input);
  }

  function open(trigger) {
    if (active?.trigger === trigger) return close(true);
    close();
    const select = trigger.dataset.picker === 'select';
    const input = trigger.closest('.field').querySelector(select ? 'select' : 'input');
    if (input.disabled || input.readOnly) return;
    const popup = document.createElement('div');
    popup.id = pickerId;
    popup.className = select ? 'picker picker-select' : 'picker picker-calendar';
    popup.popover = 'manual';
    popup.setAttribute('role', select ? 'listbox' : 'dialog');
    if (input.multiple) popup.setAttribute('aria-multiselectable', 'true');
    popup.setAttribute('aria-label', trigger.dataset.label || trigger.getAttribute('aria-label'));
    (trigger.closest('.filter-popover, dialog') || document.body).append(popup);
    active = { popup, trigger, input, select };
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', pickerId);
    let month;
    let focus;
    if (select) {
      popup.innerHTML = Array.from(input.options, (option, index) => option.hidden ? '' :
        `<button type="button" role="option" tabindex="-1" data-index="${index}" aria-selected="${option.selected}"
          ${option.disabled ? 'disabled' : ''}><span>${esc(option.textContent)}</span>${option.selected ? icon('confirm') : ''}</button>`).join('');
      focus = popup.querySelector('[aria-selected="true"]:enabled') || popup.querySelector('button:enabled');
    } else {
      const [year, index] = (input.value || today()).split('-').map(Number);
      month = makeDate(year, index - 1);
      focus = calendarView(popup, input, month);
    }

    function applyDate() {
      const editor = popup.querySelector('.picker-entry input');
      const value = editor.value.trim();
      const copy = input.cloneNode();
      copy.value = value;
      if (copy.value === value && copy.validity.valid) return commit(value);
      const error = popup.querySelector('.field-error');
      const monthOnly = input.type === 'month';
      const sample = today().slice(0, monthOnly ? 7 : 10);
      error.textContent = copy.validity.rangeUnderflow ? `请选择 ${input.min} 或之后的${monthOnly ? '月份' : '日期'}` :
        copy.validity.rangeOverflow ? `请选择 ${input.max} 或之前的${monthOnly ? '月份' : '日期'}` :
          `请输入有效的${monthOnly ? '月份' : '日期'}，例如 ${sample}`;
      error.hidden = false;
      editor.setAttribute('aria-invalid', 'true');
      place();
      editor.focus();
      error.scrollIntoView({ block: 'nearest' });
    }

    // WebKit can move focus to the enclosing modal before a pointer click fires.
    // Keep focus in the date input until the existing click handler commits it.
    popup.addEventListener('pointerdown', event => {
      if (event.button === 0 && event.target.closest('[data-apply-date]')) event.preventDefault();
    });
    popup.addEventListener('click', event => {
      const choice = event.target.closest('button');
      if (!choice) return;
      if (select) {
        const option = input.options[Number(choice.dataset.index)];
        if (!input.multiple) return commit(option.value);
        option.selected = !option.selected;
        choice.setAttribute('aria-selected', String(option.selected));
        if (option.selected) choice.insertAdjacentHTML('beforeend', icon('confirm'));
        else choice.querySelector('svg')?.remove();
        notifyChange(input);
      } else if ('value' in choice.dataset) commit(choice.dataset.value);
      else if ('applyDate' in choice.dataset) applyDate();
      else {
        const step = Number(choice.dataset.step);
        month = makeDate(month.getFullYear(), month.getMonth() + step * (input.type === 'month' ? 12 : 1));
        focus = calendarView(popup, input, month);
        place();
        const control = popup.querySelector(`[data-step="${step}"]:enabled`) || focus;
        control?.focus({ preventScroll: true });
      }
    });

    let prefix = '';
    let lastKey = 0;
    popup.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        return close(true);
      }
      if (!select) {
        if (event.key === 'Tab') {
          const stops = [...popup.querySelectorAll('button:enabled:not([tabindex="-1"]), input')];
          if (event.target === (event.shiftKey ? stops[0] : stops.at(-1))) close(true);
          return;
        }
        if (event.target.matches('.picker-entry input') && event.key === 'Enter') {
          event.preventDefault();
          applyDate();
          return;
        }
        const date = event.target.closest('.picker-dates [data-value]');
        const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: input.type === 'month' ? -3 : -7, ArrowDown: input.type === 'month' ? 3 : 7 };
        if (!date || !(event.key in offsets)) return;
        event.preventDefault();
        const [year, index, day] = date.dataset.value.split('-').map(Number);
        const offset = offsets[event.key];
        const next = input.type === 'month' ? makeDate(year, index - 1 + offset) : makeDate(year, index - 1, day + offset);
        const value = dateValue(next).slice(0, input.type === 'month' ? 7 : 10);
        if (next.getFullYear() < 1 || next.getFullYear() > 9999 ||
          (input.min && value < input.min) || (input.max && value > input.max)) return;
        month = makeDate(next.getFullYear(), next.getMonth());
        focus = calendarView(popup, input, month, value);
        place();
        focus?.focus({ preventScroll: true });
        return;
      }
      if (event.key === 'Tab') return close(true);
      const options = [...popup.querySelectorAll('button:enabled')];
      const index = options.indexOf(document.activeElement);
      const movement = { ArrowUp: Math.max(0, index - 1), ArrowDown: Math.min(options.length - 1, index + 1), Home: 0, End: options.length - 1 };
      let next = options[movement[event.key]];
      if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const now = Date.now();
        prefix = (now - lastKey < 650 ? prefix : '') + event.key.toLocaleLowerCase();
        lastKey = now;
        next = options.find(option => option.textContent.trim().toLocaleLowerCase().startsWith(prefix));
      }
      if (next) {
        event.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest' });
      }
    });
    popup.addEventListener('input', event => {
      if (!event.target.matches('.picker-entry input')) return;
      event.target.removeAttribute('aria-invalid');
      popup.querySelector('.field-error').hidden = true;
    });
    popup.showPopover();
    place();
    if (!active) return;
    focus?.focus({ preventScroll: true });
    if (select) focus?.scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-picker]');
    if (trigger) open(trigger);
  });
  document.addEventListener('keydown', event => {
    const trigger = event.target.closest('[data-picker]');
    if (trigger && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      open(trigger);
    }
  });
  document.addEventListener('input', event => {
    if (event.target.matches('.date-field input, .select-field select')) syncPicker(event.target);
    if (event.target.matches('.time-control input')) event.target.parentElement.toggleAttribute('data-empty', !event.target.value);
  });
  document.addEventListener('pointerdown', event => {
    if (active && !active.popup.contains(event.target) && !active.trigger.contains(event.target)) close();
  });
  document.addEventListener('focusin', event => {
    if (active && !active.popup.contains(event.target) && event.target !== active.trigger) close();
  });
  document.addEventListener('close', event => {
    if (active && event.target.contains(active.popup)) close();
  }, true);
  document.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
}
