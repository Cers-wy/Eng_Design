import { esc } from './core/ui.js';
import { inlineIcon as icon } from './core/icons.js';
import { filterChip, filterPanel, formPage, inspirationSamples, workOrderRows, workOrders } from './inspiration-samples.js';

const groups = {
  workshop: ['所属车间', ['一号线', '二号线']],
  status: ['工单状态', ['待处理', '进行中', '已完成']],
  owner: ['负责人', ['陈佳', '陈玮', '陈宁', '李明', '王宁', '赵琳']],
  date: ['计划时间', ['2026-12-22', '2026-12-24']],
};

export function mountSampleInteraction(root, sample) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const records = Array.from({ length: 24 }, (_, index) => {
    const [, title, owner, status] = workOrders[index % workOrders.length];
    return [`WO-202612-${String(index + 1).padStart(3, '0')}`, index < 4 ? title : `${title} · ${index + 1}`, owner, status];
  });
  const selected = new Set([workOrders[0][0]]);
  const details = new Map();
  let active = sample.id, tab = '全部', page = 1, pageSize = 20, search = '';
  let filters = sample.id === 'search' ? {status:['进行中'], workshop:['一号线'], owner:['陈佳']} : {};
  let staged, filterGroup = 'workshop', filterText = '', filterOpen = false;
  let record = records[0], popup, popupOwner, calendarMonth, listScroll = 0;

  function popupClose() {
    if (!popup) return;
    popupOwner?.closest('tr')?.classList.remove('td-menu-row');
    popup.remove();
    popup = popupOwner = undefined;
  }

  function showPopup(anchor, html, style = '', focus = true) {
    popupClose();
    const layer = document.createElement('div');
    layer.className = `td-demo-popup ${style}`;
    layer.setAttribute('popover', 'auto');
    layer.innerHTML = html;
    root.append(layer);
    popup = layer;
    popupOwner = anchor;
    anchor.closest('tr')?.classList.add('td-menu-row');
    layer.addEventListener('toggle', event => {
      if (event.newState === 'closed' && popup === layer) popupClose();
    }, options);
    layer.showPopover();
    const box = anchor.getBoundingClientRect();
    const { width, height } = layer.getBoundingClientRect();
    layer.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
    layer.style.top = `${box.bottom + height + 12 <= innerHeight ? box.bottom + 4 : Math.max(8, box.top - height - 4)}px`;
    if (focus) layer.querySelector('input,button')?.focus({ preventScroll: true });
    return layer;
  }

  function showMessage(text) {
    root.innerHTML = `<div class="td-demo-feedback"><p role="status">${esc(text)}</p><button type="button" class="td-button primary" data-demo="restart">重新演示</button></div>`;
    root.querySelector('button').focus();
  }

  function recordMatches(row) {
    const [, , owner, status] = row;
    const workshop = Number(row[0].slice(-3)) % 2 ? '一号线' : '二号线';
    const date = details.get(row[0])?.start ?? (workshop === '一号线' ? '2026-12-22' : '2026-12-24');
    const values = {workshop, status, owner, date};
    return (tab === '全部' || status === tab) && row.join(' ').toLowerCase().includes(search.toLowerCase()) &&
      Object.entries(filters).every(([key, choices]) => !choices.length || choices.includes(values[key]));
  }

  function updateList() {
    const body = root.querySelector('.td-table tbody');
    const visible = records.filter(recordMatches);
    const pages = Math.max(1, Math.ceil(visible.length / pageSize));
    page = Math.min(page, pages);
    if (body) {
      const rows = visible.slice((page - 1) * pageSize, page * pageSize);
      body.innerHTML = rows.length ? workOrderRows(rows, selected) : '<tr><td colspan="6" class="td-no-matches">无匹配工单</td></tr>';
      const all = root.querySelector('[data-demo-input="all-check"]');
      const checked = rows.filter(row => selected.has(row[0])).length;
      all.checked = rows.length > 0 && checked === rows.length;
      all.indeterminate = checked > 0 && checked < rows.length;
      all.disabled = rows.length === 0;
      root.querySelector('[data-demo-count]').textContent = `共 ${visible.length} 条${selected.size ? ` · 已选 ${selected.size} 条` : ''}`;
      root.querySelector('[data-demo-pages]').innerHTML = Array.from({length:pages}, (_, i) =>
        `<button type="button" data-demo="page" data-key="${i+1}" ${i+1 === page ? 'aria-current="page" class="td-page-active"' : ''}>${i+1}</button>`).join('');
      root.querySelector('[data-demo-input="page"]').value = page;
      root.querySelector('[data-demo="page-size"]').firstChild.textContent = `${pageSize} 条/页 `;
    }
    const chips = root.querySelector('.td-filter-chips');
    if (chips) {
      const entries = Object.entries(filters).filter(([, values]) => values.length);
      chips.innerHTML = entries.slice(0, 1).map(([key, values]) => filterChip(groups[key][0], values.join('、'), key)).join('') +
        (entries.length > 1 ? `<button type="button" class="td-filter-more" data-demo="filters" aria-label="查看其他筛选条件">+${entries.length - 1}</button>` : '');
    }
    const total = root.querySelector('[data-demo-search-total]');
    if (total) total.textContent = `匹配 ${visible.length} 条工单`;
  }

  function updateFilterPanel() {
    const panel = root.querySelector('.td-filter-overlay');
    panel.querySelectorAll('[data-demo="filter-group"]').forEach(item => {
      item.classList.toggle('active', item.dataset.key === filterGroup);
    });
    const editor = panel.querySelector('.td-filter-tree');
    if (!editor.querySelector('input[type="search"]')) {
      editor.innerHTML = '<input class="td-input" type="search" data-demo-input="filter-text" aria-label="搜索筛选选项"><div data-demo-filter-options></div>';
    }
    const input = editor.querySelector('input');
    input.placeholder = '搜索' + groups[filterGroup][0];
    if (input.value !== filterText) input.value = filterText;
    const choices = groups[filterGroup][1].filter(label => label.includes(filterText));
    const rows = choices.map(label => `<label class="td-tree-item ${filterGroup === 'workshop' ? 'leaf' : ''}"><input type="checkbox" data-demo-input="filter-option" value="${label}" ${staged[filterGroup]?.includes(label) ? 'checked' : ''}>${label}</label>`).join('');
    editor.querySelector('[data-demo-filter-options]').innerHTML = (filterGroup === 'workshop' && choices.length ?
      '<div class="td-tree-item">⌄ 生产运营中心</div><div class="td-tree-item nested">⌄ 设备运维部</div>' : '') + (rows || '<p>没有匹配项</p>');
  }

  function openFilters() {
    staged = structuredClone(filters);
    filterGroup = 'workshop';
    filterText = '';
    filterOpen = true;
    if (!root.querySelector('.td-filter-overlay')) {
      const wrap = document.createElement('div');
      wrap.className = 'td-demo-filter-layer';
      wrap.innerHTML = filterPanel();
      root.append(wrap);
    }
    updateFilterPanel();
    root.querySelector('[data-demo-input="filter-text"]').focus({preventScroll:true});
  }

  function closeFilters(apply) {
    if (apply) {
      filters = staged;
      selected.clear();
      page = 1;
    }
    filterOpen = false;
    if (sample.id === 'filters') showMessage(apply ? '已应用筛选条件' : '已取消筛选');
    else {
      root.querySelector('.td-demo-filter-layer').remove();
      updateList();
      root.querySelector('.td-filter-trigger')?.focus();
    }
  }

  function render(next = sample.id) {
    const table = root.querySelector('.td-table-scroll');
    if (table) listScroll = table.scrollTop;
    popupClose();
    active = next;
    filterOpen = false;
    const renderSample = inspirationSamples.find(item => item.id === next);
    root.innerHTML = next === 'detail' ? formPage(false, record, details.get(record[0])) :
      next === 'edit' ? formPage(true, record, details.get(record[0])) : renderSample.render();
    if (next === 'filters') openFilters();
    if (next === 'search') root.insertAdjacentHTML('beforeend', '<p class="td-demo-feedback-count" data-demo-search-total role="status"></p>');
    if (['list','table','search'].includes(next)) {
      const input = root.querySelector('[data-demo-input="search"]');
      if (input) input.value = search;
      root.querySelectorAll('[data-demo="tab"]').forEach(item => {
        const on = item.textContent === tab;
        item.classList.toggle('active', on);
        item.setAttribute('aria-pressed', String(on));
      });
      updateList();
      const table = root.querySelector('.td-table-scroll');
      if (table) table.scrollTop = listScroll;
    }
  }

  function back() {
    if (active === 'edit') render('detail');
    else if (['list','table'].includes(sample.id)) render();
    else showMessage('已返回');
  }

  function lookupItems(text) {
    return groups.owner[1].filter(name => name.includes(text.trim()))
      .map(name => `<li><button type="button" data-demo="choose-owner">${name}</button></li>`).join('') || '<li>没有匹配人员</li>';
  }

  function setField(anchor, value) {
    anchor.querySelector('span').textContent = value;
    popupClose();
    anchor.focus();
  }

  function lookupPopover(input) {
    root.querySelector('[data-lookup-items]').hidden = true;
    showPopup(input.closest('.td-lookup'), `<ul class="td-demo-choices">${lookupItems(input.value)}</ul>`, 'lookup', false);
  }

  function calendarMarkup() {
    const year = calendarMonth.getUTCFullYear(), month = calendarMonth.getUTCMonth();
    const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const prefix = `${year}-${String(month+1).padStart(2,'0')}-`;
    const offset = (calendarMonth.getUTCDay() + 6) % 7;
    return `<div class="td-demo-calendar-head"><button type="button" data-demo="month" data-key="-1" aria-label="上个月">${icon('chevron-left')}</button>
      <strong>${year} 年 ${month+1} 月</strong><button type="button" data-demo="month" data-key="1" aria-label="下个月">${icon('chevron-right')}</button></div>
      <div class="td-demo-calendar">${[...'一二三四五六日'].map(day => `<span>${day}</span>`).join('')}${'<i></i>'.repeat(offset)}
      ${Array.from({length:count},(_,index) => `<button type="button" data-demo="field-value" data-key="${prefix}${String(index+1).padStart(2,'0')}">${index+1}</button>`).join('')}</div>`;
  }

  root.addEventListener('input', event => {
    const input = event.target;
    if (input.dataset.demoInput === 'search') {
      search = input.value;
      selected.clear();
      page = 1;
      updateList();
    }
    if (input.dataset.demoInput === 'filter-text') { filterText = input.value; updateFilterPanel(); }
    if (input.dataset.demoInput === 'owner') {
      lookupPopover(input);
    }
    if (input.dataset.demoInput === 'field-owner') {
      const query = input.value.trim();
      popup.querySelector('[data-demo-owner-options]').innerHTML = groups.owner[1].filter(value => value.includes(query))
        .map(value => `<button type="button" data-demo="field-value" data-key="${value}">${value}</button>`).join('') || '<span>没有匹配人员</span>';
    }
  }, options);

  root.addEventListener('change', event => {
    const input = event.target;
    switch (input.dataset.demoInput) {
      case 'row-check': {
        if (input.checked) selected.add(input.value); else selected.delete(input.value);
        updateList();
        root.querySelector(`[data-demo-input="row-check"][value="${CSS.escape(input.value)}"]`)?.focus({preventScroll:true});
        break;
      }
      case 'all-check':
        for (const row of root.querySelectorAll('[data-demo-input="row-check"]')) {
          if (input.checked) selected.add(row.value); else selected.delete(row.value);
        }
        updateList();
        break;
      case 'filter-option': {
        const values = new Set(staged[filterGroup] ?? []);
        if (input.checked) values.add(input.value); else values.delete(input.value);
        staged[filterGroup] = [...values];
        break;
      }
      case 'page': {
        const wanted = Number(input.value);
        if (Number.isInteger(wanted) && wanted >= 1 && wanted <= Math.ceil(records.filter(recordMatches).length / pageSize)) page = wanted;
        updateList();
        break;
      }
      case 'files':
        root.querySelector('[data-demo-files]').textContent = [...input.files].map(file => file.name).join('、');
        break;
    }
  }, options);

  root.addEventListener('click', event => {
    const action = event.target.closest('[data-demo]');
    if (!action) return;
    const { demo, key, number } = action.dataset;
    switch (demo) {
      case 'restart':
        selected.clear(); filters = {}; tab = '全部'; search = ''; page = 1; listScroll = 0;
        render();
        break;
      case 'tab':
        if (tab === action.textContent) break;
        tab = action.textContent;
        selected.clear();
        page = 1;
        root.querySelectorAll('[data-demo="tab"]').forEach(item => {
          item.classList.toggle('active', item === action);
          item.setAttribute('aria-pressed', String(item === action));
        });
        updateList();
        break;
      case 'page':
        page = Number(key);
        updateList();
        root.querySelector('[data-demo-pages] [aria-current="page"]')?.focus();
        break;
      case 'page-size':
        showPopup(action, [20,40].map(size => `<button type="button" data-demo="set-size" data-key="${size}">${size} 条/页</button>`).join(''));
        break;
      case 'set-size': pageSize = Number(key); page = 1; popupClose(); updateList(); break;
      case 'detail': record = records.find(row => row[0] === number); render('detail'); break;
      case 'row-more':
        showPopup(action, `<button type="button" data-demo="edit-row" data-number="${number}">编辑</button>`);
        break;
      case 'edit-row': record = records.find(row => row[0] === number); render('edit'); break;
      case 'new': render('form'); break;
      case 'edit': render('edit'); break;
      case 'back': back(); break;
      case 'attach': root.querySelector('[data-demo-input="files"]').click(); break;
      case 'save': {
        const name = root.querySelector('[name="name"]');
        name.setCustomValidity(name.value.trim() ? '' : '请输入工单名称');
        if (!name.reportValidity()) { name.focus(); break; }
        const getField = field => root.querySelector(`[data-key="${field}"] span`).textContent;
        if (getField('end') <= getField('start')) {
          root.querySelector('[data-demo-message]').textContent = '计划结束必须晚于计划开始';
          const end = root.querySelector('[data-key="end"]');
          end.setAttribute('aria-invalid','true');
          end.focus();
          break;
        }
        const next = [active === 'edit' ? record[0] : `WO-202612-${String(records.length + 1).padStart(3,'0')}`,name.value.trim(),getField('owner'),active === 'edit' ? record[3] : '待处理'];
        if (active === 'edit') records[records.indexOf(record)] = next;
        else records.unshift(next);
        details.set(next[0], { type:getField('type'), start:getField('start'), end:getField('end'), note:root.querySelector('[name="note"]').value });
        record = next;
        render('detail');
        root.querySelector('[data-demo-message]').textContent = '已保存演示工单';
        break;
      }
      case 'field': {
        if (key === 'type' || key === 'owner') {
          const values = key === 'type' ? ['例行巡检','设备保养','故障处理'] : groups.owner[1];
          const choices = values.map(value => `<button type="button" data-demo="field-value" data-key="${value}">${value}</button>`).join('');
          showPopup(action, key === 'type' ? choices :
            `<input class="td-input" type="search" data-demo-input="field-owner" aria-label="搜索负责人" placeholder="搜索负责人"><div data-demo-owner-options>${choices}</div>`);
        } else {
          const value = action.querySelector('span').textContent;
          calendarMonth = new Date(value.slice(0,7) + '-01T00:00:00Z');
          showPopup(action, calendarMarkup(), 'calendar');
        }
        break;
      }
      case 'month':
        calendarMonth.setUTCMonth(calendarMonth.getUTCMonth() + Number(key));
        popup.innerHTML = calendarMarkup();
        popup.querySelector(`[data-key="${key}"]`).focus();
        break;
      case 'field-value':
        popupOwner.removeAttribute('aria-invalid');
        setField(popupOwner, key);
        break;
      case 'filters': if (!filterOpen) openFilters(); break;
      case 'remove-filter': delete filters[key]; selected.clear(); page = 1; updateList(); break;
      case 'filter-group': filterGroup = key; filterText = ''; updateFilterPanel(); break;
      case 'reset-filters': staged = {}; filterText = ''; updateFilterPanel(); break;
      case 'cancel-filters': closeFilters(false); break;
      case 'apply-filters': closeFilters(true); break;
      case 'lookup': {
        const input = root.querySelector('[data-demo-input="owner"]');
        input.focus(); lookupPopover(input); break;
      }
      case 'choose-owner': {
        root.querySelector('[data-demo-owner]').textContent = action.textContent;
        const input = root.querySelector('[data-demo-input="owner"]');
        input.value = action.textContent;
        root.querySelector('[data-lookup-items]').hidden = true;
        popupClose();
        input.focus();
        break;
      }
      case 'clear-owner': {
        root.querySelector('[data-demo-owner]').textContent = '未选择';
        const input = root.querySelector('[data-demo-input="owner"]');
        input.value = '';
        popupClose();
        input.focus();
        break;
      }
      case 'dismiss': showMessage('已取消，工单仍为进行中'); break;
      case 'confirm': showMessage('工单已完成'); break;
    }
  }, options);
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && filterOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeFilters(false);
    }
  }, options);
  render();
  return () => { popupClose(); listeners.abort(); root.replaceChildren(); };
}
