import { skeleton } from './core/skeleton.js';
import { call, chooseFiles, fileName } from './core/api.js';
import { paginate, paginationControls } from './core/pagination.js';
import { workspaceSearch } from './core/workspace-search.js';
import { button, confirmDelete, dialogButton, esc, field, icon, openModal, problemText, say } from './core/ui.js';
import { groupFields, projectTitle, prototypeUrl } from './prototype-utils.js';
import './styles/prototypes.css';

const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const normalizeSearch = value => value.normalize('NFKC').toLocaleLowerCase();

function groupByProject(items) {
  const groups = new Map();
  for (const item of items) {
    const project = item.group.project || null;
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project).push(item);
  }
  return groups;
}

async function captureThumbnail(frame) {
  const { x, y, width, height } = frame.getBoundingClientRect();
  const bytes = await call('capture_prototype', { rect: { x, y, width, height } });
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(bitmap.width, 480);
    canvas.height = Math.max(1, Math.round(bitmap.height * canvas.width / bitmap.width));
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.78).split(',')[1];
    canvas.width = canvas.height = 0;
    return data;
  } finally {
    bitmap.close();
  }
}

export function prototypesWorkspace(store) {
  const root = document.createElement('section');
  root.className = 'prototypes-workspace';
  root.innerHTML = '<div class="prototype-results" aria-label="原型列表"></div><footer class="prototype-pagination"></footer>';
  const { element: searchBox, input: search } = workspaceSearch('prototype-search', '搜索原型');
  search.placeholder = '搜索原型名称';
  const results = root.querySelector('.prototype-results');
  const pager = root.querySelector('.prototype-pagination');
  let entries = [];
  let groupByProjectEnabled = false;
  let visiblePage = 0;
  let view = 'cards';
  let load;
  let mountGeneration = 0;
  let uploading = false;
  let rendered;
  const cards = new Map();

  const images = new IntersectionObserver(records => {
    for (const { target, isIntersecting } of records) {
      if (!isIntersecting) continue;
      const card = cards.get(target.dataset.prototypeCover);
      if (!card || card.cover !== target || card.requested) continue;
      card.requested = true;
      images.unobserve(target);
      void call('prototype_thumbnail', { id: card.item.id }).then(bytes => {
        if (cards.get(card.item.id) !== card) return;
        card.url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
        card.image.src = card.url;
        card.image.hidden = false;
      }).catch(() => {});
    }
  }, { root: results, rootMargin: '80px' });

  function discardCard(card) {
    if (card.cover) images.unobserve(card.cover);
    if (card.url) {
      card.image.removeAttribute('src');
      URL.revokeObjectURL(card.url);
    }
    cards.delete(card.item.id);
  }

  function clearCards() {
    images.disconnect();
    for (const card of cards.values()) discardCard(card);
    rendered = undefined;
  }

  function cardFor(item) {
    const existing = cards.get(item.id);
    if (existing?.item === item && existing.view === view) return existing.node;
    if (existing) discardCard(existing);
    const node = document.createElement('article');
    const updated = new Date(item.updatedAt * 1000);
    node.className = 'prototype-card';
    node.innerHTML = `
      <button class="prototype-open" type="button" data-prototype-open="${esc(item.id)}" aria-label="打开原型 ${esc(item.name)}">
        ${view === 'cards' ? `<span class="prototype-cover" aria-hidden="true">${icon('image')}
          ${item.hasThumbnail ? '<img alt="" hidden>' : ''}</span>` : ''}
        <span class="prototype-caption"><strong>${icon('file')}<span title="${esc(item.name)}">${esc(item.name)}</span></strong>
          <time datetime="${updated.toISOString()}">${formatDate.format(updated)}</time></span>
      </button>
      <div class="prototype-actions">
        ${button('prototype-edit:' + item.id, '编辑原型', 'edit', { plain: true })}
        ${button('prototype-delete:' + item.id, '删除原型', 'trash', { plain: true })}
      </div>`;
    const image = node.querySelector('.prototype-cover img');
    const cover = image?.parentElement;
    cards.set(item.id, { node, item, view, cover, image });
    if (cover) {
      cover.dataset.prototypeCover = item.id;
      images.observe(cover);
    }
    return node;
  }

  function renderRecords(items) {
    const grid = document.createElement('div');
    grid.className = 'prototype-records';
    grid.dataset.viewMode = view;
    grid.append(...items.map(cardFor));
    return grid;
  }

  function render() {
    const query = normalizeSearch(search.value).trim();
    const filtered = query ? entries.filter(item => item.searchName.includes(query)) : entries;
    const page = paginate(groupByProjectEnabled ? [...groupByProject(filtered).values()].flat() : filtered, visiblePage);
    visiblePage = page.page;
    const emptyMessage = page.rows.length ? '' : query ? '没有符合条件的原型' : '还没有上传原型';
    const unchanged = rendered && rendered.view === view && rendered.grouped === groupByProjectEnabled &&
      rendered.emptyMessage === emptyMessage && rendered.rows.length === page.rows.length &&
      rendered.rows.every((item, index) => item === page.rows[index]);
    const pageChanged = rendered?.page !== page.page || rendered.total !== page.total;
    if (unchanged && !pageChanged) return false;
    if (!unchanged) {
      const visible = new Set(page.rows.map(item => item.id));
      for (const card of cards.values()) if (!visible.has(card.item.id)) discardCard(card);
      if (emptyMessage) {
        results.innerHTML = `<p class="prototype-empty">${emptyMessage}</p>`;
      } else if (groupByProjectEnabled) {
        const sections = [...groupByProject(page.rows)].map(([project, items]) => {
          const section = document.createElement('section');
          section.className = 'prototype-folder';
          section.innerHTML = `<h2>${icon('folder-open')}${esc(projectTitle(store, project))}</h2>`;
          section.append(renderRecords(items));
          return section;
        });
        results.replaceChildren(...sections);
      } else {
        results.replaceChildren(renderRecords(page.rows));
      }
    }
    if (pageChanged) pager.innerHTML = paginationControls(page, 'prototype-page', '原型分页');
    rendered = { view, grouped: groupByProjectEnabled, emptyMessage, rows: page.rows, page: page.page, total: page.total };
    return true;
  }

  function refresh() {
    const generation = mountGeneration;
    const request = call('list_prototypes').then(items => {
      if (load !== request || generation !== mountGeneration || !root.isConnected) return;
      entries = items.map(item => ({ ...item, searchName: normalizeSearch(item.name) }));
      render();
    }).catch(error => {
      if (load !== request || generation !== mountGeneration || !root.isConnected) return;
      clearCards();
      pager.replaceChildren();
      results.innerHTML = `<p role="alert">${esc(problemText(error))}</p>${button('prototype-retry', '重新读取原型', 'reset', { text: true })}`;
    }).finally(() => { if (load === request) load = undefined; });
    load = request;
    return request;
  }

  async function upload(origin) {
    if (uploading || !root.isConnected) return;
    uploading = true;
    const generation = mountGeneration;
    let location;
    try {
      const [path] = await chooseFiles(['html', 'htm'], false, '选择本地 HTML 原型');
      if (!path || generation !== mountGeneration) return;
      location = await call('prepare_document_prototype', { path });
      if (generation !== mountGeneration) return;
      const token = location.token;
      const group = groupFields(store, entries);
      const win = openModal('上传原型', field('原型名称', 'name', fileName(path).replace(/\.html?$/i, ''), 'text', 'required maxlength="240"') +
        group.html + `<iframe class="prototype-upload-preview" title="待上传原型" sandbox="allow-scripts"
          referrerpolicy="no-referrer" src="${esc(prototypeUrl(location))}"></iframe>`, {
        origin, compact: true, closeLabel: '取消', onChange: group.onChange,
        actions: dialogButton('submit-modal', '上传', { primary: true, disabled: true }),
        async onSubmit(form, close) {
          let thumbnail;
          try { thumbnail = await captureThumbnail(frame); }
          catch { win.status('缩略图生成失败，正在保存原型'); }
          await call('save_prototype', { name: form.elements.name.value.trim(), group: group.read(form), token, thumbnail });
          close();
          await refresh();
          if (!thumbnail) say('原型已上传，缩略图暂不可用');
        },
      });
      const frame = win.form.querySelector('iframe');
      const submit = win.form.querySelector('button[type="submit"]');
      frame.addEventListener('load', () => { submit.disabled = false; }, { once: true, signal: win.signal });
      win.signal.addEventListener('abort', () => {
        frame.src = 'about:blank';
        void call('release_document_prototype', { token }).catch(() => {});
      }, { once: true });
      location = undefined;
    } finally {
      uploading = false;
      if (location) await call('release_document_prototype', { token: location.token });
    }
  }

  function edit(item, origin) {
    const group = groupFields(store, entries, item.group);
    let replacement;
    const win = openModal('编辑原型', field('原型名称', 'name', item.name, 'text', 'required maxlength="240" autofocus') + group.html +
      '<div data-replacement></div>', {
      origin, compact: true, closeLabel: '取消', onChange: group.onChange,
      actions: dialogButton('replace-file', '替换 HTML 文件') + dialogButton('submit-modal', '保存', { primary: true }),
      async onAction(key, form) {
        if (key !== 'replace-file') return;
        const [path] = await chooseFiles(['html', 'htm'], false, '选择替换原型');
        if (!path) return;
        replacement = await call('prepare_document_prototype', { path });
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        const frame = document.createElement('iframe');
        frame.className = 'prototype-upload-preview';
        frame.title = '待替换原型';
        frame.sandbox = 'allow-scripts';
        frame.referrerPolicy = 'no-referrer';
        frame.addEventListener('load', () => { submit.disabled = false; }, { once: true, signal: win.signal });
        frame.src = prototypeUrl(replacement);
        form.querySelector('[data-replacement]').replaceChildren(fileName(path), frame);
      },
      async onSubmit(form, close) {
        let thumbnail;
        if (replacement) {
          const frame = form.querySelector('iframe');
          frame.scrollIntoView({ block: 'nearest' });
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          try { thumbnail = await captureThumbnail(frame); }
          catch { win.status('缩略图生成失败，正在保存原型'); }
        }
        await call('update_prototype', { id: item.id, name: form.elements.name.value.trim(), group: group.read(form),
          token: replacement?.token, thumbnail });
        close();
        await refresh();
        if (replacement && !thumbnail) say('文件已替换，缩略图暂不可用');
      },
    });
    win.signal.addEventListener('abort', () => {
      if (replacement) void call('release_document_prototype', { token: replacement.token }).catch(() => {});
    }, { once: true });
  }

  function updateResults() {
    visiblePage = 0;
    if (!load && render()) results.scrollTop = 0;
  }

  search.addEventListener('input', updateResults);
  root.addEventListener('click', event => {
    const trigger = event.target.closest('button');
    const id = trigger?.dataset.prototypeOpen;
    if (id) void call('open_saved_prototype', { id }).catch(error => say(problemText(error)));
  });

  return {
    mount(canvas, mode, viewTabs) {
      const mounted = root.parentNode === canvas;
      const nextView = mode === 'list' ? 'list' : 'cards';
      const grouped = mode === 'grouped';
      const changed = view !== nextView || groupByProjectEnabled !== grouped;
      view = nextView;
      if (groupByProjectEnabled !== grouped) {
        groupByProjectEnabled = grouped;
        visiblePage = results.scrollTop = 0;
      }
      if (!mounted) {
        canvas.replaceChildren(root);
        viewTabs.before(searchBox);
        results.innerHTML = skeleton();
        void refresh();
      } else if (changed && !load) render();
    },
    unmount() {
      mountGeneration++;
      load = undefined;
      entries = [];
      clearCards();
      results.replaceChildren();
      pager.replaceChildren();
      searchBox.remove();
      root.remove();
    },
    upload,
    action(command, value, trigger) {
      if (command === 'prototype-retry') return refresh();
      if (command === 'prototype-page') {
        visiblePage += Number(value);
        results.scrollTop = 0;
        render();
        const buttons = [...pager.querySelectorAll('button')];
        const next = buttons[Number(value) === -1 ? 0 : 1];
        (next?.disabled ? buttons.find(button => !button.disabled) : next)?.focus();
        return;
      }
      const item = entries.find(entry => entry.id === value);
      if (!item) return;
      if (command === 'prototype-edit') edit(item, trigger);
      if (command === 'prototype-delete') confirmDelete(`确定删除「${item.name}」？`, async () => {
        await call('delete_prototype', { id: item.id });
        await refresh();
      }, { title: '删除原型' });
    },
  };
}
