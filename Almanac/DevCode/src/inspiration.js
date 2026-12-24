import { button, confirmDelete, esc, openModal, problemText, say } from './core/ui.js';
import { designAnalysis, copyAnalysisText } from './inspiration-analysis.js';
import { inlineIcon as icon } from './core/icons.js';
import { inspirationSamples } from './inspiration-samples.js';
import { mountSampleInteraction } from './inspiration-interactions.js';
import { analysisView, editInspiration, previewFrame } from './inspiration-editor.js';
import './styles/inspiration.css';
import './styles/inspiration-samples.css';

const catalogRoute = 'overview';
const action = (key, label, glyph) =>
  `<button type="button" class="icon-btn quiet-action" data-${key} aria-label="${label}" data-tooltip="${label}" data-tooltip-pos="bottom" data-tauri-drag-region="false">${icon(glyph, 'ico')}</button>`;

export function inspirationWorkspace({ invoke, navigate, title, tabs, locationRight, openDrawer = openModal, copyText = copyAnalysisText, notify = say }) {
  let category = '全部', keyword = '', previousSample;
  let page, filters, toolbar, analysisButton, analysisModal, route, disposePreview, listeners;

  let rows = invoke ? [] : inspirationSamples, samples = rows, trash = false, editor, detailActions;
  let currentCanvas, currentView, generation = 0, timer;
  function prepare(row) {
    const original = inspirationSamples.find(s => s.id === row.id);
    const live = original && original.render() === row.html;
    return { ...row, compact: original?.compact, render: live ? original.render : null,
      customAnalysis: !original || row.analysis !== designAnalysis(original).markdown };
  }

  async function refresh(force = false) {
    if (!currentCanvas || !invoke) return;
    const ticket = ++generation;
    const known = Object.fromEntries(rows.map(r => [r.id, r.revision]));
    const { items } = await invoke('inspiration', { action: 'sync', args: known });
    if (ticket !== generation) return;
    const previous = new Map(rows.map(row => [row.id, row]));
    const next = items.map(item => typeof item === 'string' ? previous.get(item) : prepare(item));
    if (page && !force && next.length === rows.length && next.every((row, i) => row === rows[i])) return;
    const active = rows.find(r => 'preview:' + r.id === currentView);
    rows = next;
    if (!force && active && rows.includes(active)) return;
    if (active && !rows.some(r => !r.deleted && r.id === active.id)) {
      currentView = catalogRoute;
      navigate(catalogRoute);
    }
    render(true);
  }

  function checkChanges() {
    if (editor?.signal.aborted) editor = undefined;
    if (!editor && !analysisModal && !document.hidden && !toolbar?.contains(document.activeElement))
      refresh().catch(e => { clearInterval(timer); notify(problemText(e)); });
  }

  async function save(action, args) {
    await invoke('inspiration', { action, args });
    if (action === 'create_inspiration') { category = '全部'; keyword = ''; trash = false; }
    await refresh(true).catch(e => notify('已保存，刷新失败 ' + problemText(e)));
  }

  function edit(row, analysisOnly = false) {
    editor = editInspiration(row, save, analysisOnly);
  }

  function remove(row) {
    confirmDelete(`将「${row.title}」及设计解析移入回收站？可以随时恢复。`,
      () => save('delete_inspiration', { id: row.id, revision: row.revision }));
  }

  function clearPage() {
    detailActions?.remove();
    detailActions = undefined;
    disposePreview?.();
    disposePreview = undefined;
    listeners?.abort();
    listeners = undefined;
    toolbar?.remove();
    filters?.remove();
    filters = undefined;
    analysisModal?.close(false);
    analysisModal = undefined;
    analysisButton?.remove();
    page?.remove();
    page = toolbar = analysisButton = route = undefined;
  }

  function unmount() {
    generation++;
    clearInterval(timer);
    if (invoke) window.removeEventListener('focus', checkChanges);
    editor?.close(false);
    editor = currentCanvas = undefined;
    if (invoke) rows = [];
    trash = false;
    clearPage();
  }

  function mountCatalog(canvas) {
    page.className = 'inspiration';
    page.setAttribute('aria-label', '灵感');
    filters = document.createElement('div');
    filters.className = 'inspiration-filters';
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '素材类型');
    filters.setAttribute('data-tauri-drag-region', 'false');
    filters.innerHTML = ['全部', '页面', '组件'].map(label =>
      `<button type="button" aria-pressed="${label === category}">${label}</button>`).join('');
    tabs.before(filters);
    detailActions = document.createElement('div');
    detailActions.className = 'inspiration-controls';
    detailActions.setAttribute('data-tauri-drag-region', 'false');
    detailActions.innerHTML = `<span class="inspiration-result" role="status"></span>${invoke ?
      (trash ? action('trash', '返回灵感库', 'left') : action('trash', '回收站', 'trash') + action('create', '新建灵感', 'plus')) : ''}`;
    locationRight.prepend(detailActions);
    page.innerHTML = `<div class="inspiration-grid">${samples.map(({ id, title, kind, description, compact, render }) =>
      `<article class="inspiration-card">
        <div class="inspiration-preview">
          <div class="inspiration-artboard td-example${compact ? ' compact' : ''}" aria-hidden="true" inert>${render?.() || ''}</div>
        </div>
        <header><div><h2>${esc(title)}</h2><p>${esc(description)}</p></div><span>${esc(kind)}</span></header>
        ${invoke ? `<div class="inspiration-card-actions">${trash ? '<button type="button" data-restore>恢复</button>' :
          action('edit', '编辑', 'edit') + action('remove', '删除', 'trash')}</div>` : ''}
        <button type="button" ${trash ? 'disabled' : ''} data-inspiration-preview="${esc(id)}" aria-label="查看${esc(title)}"></button>
      </article>`).join('')}</div>
    <p class="inspiration-empty" hidden>没有匹配的灵感</p>`;

    toolbar = document.createElement('div');
    toolbar.className = 'workspace-search inspiration-lookup';
    toolbar.setAttribute('role', 'search');
    toolbar.setAttribute('data-tauri-drag-region', 'false');
    toolbar.innerHTML = `<div class="workspace-search-input">${icon('search')}
      <input type="search" aria-label="搜索灵感" placeholder="搜索页面或组件" data-tauri-drag-region="false"></div>
      <button type="button" aria-label="清空搜索" data-tauri-drag-region="false" hidden>${icon('close')}</button>`;
    tabs.before(toolbar);
    const grid = page.querySelector('.inspiration-grid');
    const cards = grid.querySelectorAll('.inspiration-card');
    const search = toolbar.querySelector('input');
    const clear = toolbar.querySelector('button');
    const count = detailActions.querySelector('.inspiration-result');
    const empty = page.querySelector('.inspiration-empty');
    const options = { signal: listeners.signal };
    search.value = keyword;
    detailActions.querySelector('[data-create]')?.addEventListener('click', () => edit(), options);
    detailActions.querySelector('[data-trash]')?.addEventListener('click', () => {
      trash = !trash;
      category = '全部';
      keyword = '';
      render(true);
    }, options);
    cards.forEach((card, index) => {
      const row = samples[index];
      if (!row.render) card.querySelector('.inspiration-artboard').appendChild(previewFrame(row.html, row.title, true));
      card.querySelector('[data-edit]')?.addEventListener('click', () => edit(row), options);
      card.querySelector('[data-remove]')?.addEventListener('click', () => remove(row), options);
      card.querySelector('[data-restore]')?.addEventListener('click', async () => {
        try { await save('restore_inspiration', { id: row.id, revision: row.revision }); notify('已恢复灵感'); }
        catch (e) { notify(problemText(e)); }
      }, options);
    });

    // A shorter grid can make WebKit clamp scrollTop during layout. Keep only
    // enough trailing space for the current offset, then release it on scroll up.
    let retainedOffset = 0;
    function retainOffset(offset) {
      retainedOffset = offset;
      page.style.minHeight = offset ? `calc(100% + ${offset}px)` : '';
    }
    canvas.addEventListener('scroll', () => {
      if (retainedOffset && canvas.scrollTop < retainedOffset) retainOffset(Math.max(0, canvas.scrollTop));
    }, options);

    function filter(keepPosition = false) {
      const offset = keepPosition ? canvas.scrollTop : 0;
      retainOffset(0);
      const words = keyword.normalize('NFKC').trim().toLowerCase().split(/\s+/);
      let matches = 0;
      cards.forEach((card, index) => {
        const { kind, title, description } = samples[index];
        const content = `${kind} ${title} ${description}`.toLowerCase();
        const hidden = (category !== '全部' && category !== kind) || !words.every(word => content.includes(word));
        if (card.hidden !== hidden) card.hidden = hidden;
        if (!hidden) matches++;
      });
      if (offset > 0 && matches && page.offsetHeight < canvas.clientHeight + offset) {
        // Never leave the user below the final row when narrowing a long list.
        const last = Array.from(cards).reverse().find(card => !card.hidden);
        const row = last.getBoundingClientRect();
        const maxOffset = row.top - page.getBoundingClientRect().top + row.height / 2;
        const target = Math.min(offset, Math.floor(maxOffset));
        retainOffset(target);
        canvas.scrollTop = target;
      }
      clear.hidden = keyword.length === 0;
      empty.hidden = matches > 0;
      count.textContent = `${matches} 项`;
    }

    filters.addEventListener('click', event => {
      const active = event.target.closest('button');
      if (!active || active.textContent === category) return;
      filters.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
      active.setAttribute('aria-pressed', 'true');
      category = active.textContent;
      filter(true);
    }, options);
    search.addEventListener('input', () => {
      keyword = search.value;
      filter();
      canvas.scrollTo(0, 0);
    }, options);
    clear.addEventListener('click', () => {
      search.value = keyword = '';
      filter();
      canvas.scrollTo(0, 0);
      search.focus();
    }, options);
    grid.addEventListener('click', event => {
      const trigger = event.target.closest('[data-inspiration-preview]');
      if (!trigger) return;
      navigate('preview:' + trigger.dataset.inspirationPreview);
    }, options);
    filter();
    canvas.replaceChildren(page);
    if (previousSample) {
      const origin = page.querySelector(`[data-inspiration-preview="${previousSample}"]`);
      if (origin && !origin.closest('.inspiration-card').hidden) origin.focus({ preventScroll: true });
      previousSample = undefined;
    }
  }

  function mountPreview(canvas, sample) {
    previousSample = sample.id;
    page.className = 'inspiration-detail';
    page.dataset.kind = sample.kind === '页面' ? 'page' : 'component';
    page.dataset.sample = sample.id;
    page.setAttribute('aria-label', sample.title);
    page.innerHTML = '<div class="inspiration-live-example td-example"></div>';
    canvas.replaceChildren(page);
    if (sample.render) disposePreview = mountSampleInteraction(page.firstElementChild, sample);
    else page.firstElementChild.appendChild(previewFrame(sample.html, sample.title));
    if (invoke) {
      detailActions = document.createElement('span');
      detailActions.className = 'inspiration-controls';
      detailActions.innerHTML = action('edit', '编辑', 'edit') + action('remove', '删除', 'trash');
      detailActions.firstElementChild.onclick = () => edit(sample);
      detailActions.lastElementChild.onclick = () => remove(sample);
      locationRight.prepend(detailActions);
    }
    const host = document.createElement('span');
    host.innerHTML = button('inspiration-analysis', '解析', 'design-analysis', { plain: true, quiet: true, expanded: false });
    analysisButton = host.firstElementChild;
    analysisButton.innerHTML = icon('design-analysis', 'ico');
    analysisButton.setAttribute('data-tauri-drag-region', 'false');
    analysisButton.setAttribute('data-tooltip-pos', 'bottom');
    analysisButton.setAttribute('aria-haspopup', 'dialog');
    locationRight.prepend(analysisButton);
    const trigger = analysisButton;
    trigger.addEventListener('click', () => {
      if (analysisModal) { analysisModal.close(); return; }
      const analysis = sample.customAnalysis ? analysisView(sample.analysis) : designAnalysis(sample);
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-pressed', 'true');
      analysisModal = openDrawer('设计解析', analysis.html, {
        drawer: true, origin: trigger, returnFocus: trigger,
        actions: (invoke ? button('edit-analysis', '编辑解析', 'edit', { plain: true }) : '') + button('inspiration-copy-analysis', '复制设计解析', 'copy', { plain: true }),
        onClose() {
          if (analysisButton === trigger) analysisModal = undefined;
          trigger.setAttribute('aria-expanded', 'false');
          trigger.setAttribute('aria-pressed', 'false');
        },
        async onAction(action) {
          if (action === 'edit-analysis') return edit(sample, true);
          if (action !== 'inspiration-copy-analysis') return;
          try {
            await copyText(analysis.markdown);
            notify('已复制设计解析，可直接发送给 AI');
          } catch {
            throw new Error('复制失败，请检查剪贴板权限后重试');
          }
        },
      });
    }, { signal: listeners.signal });
  }

  function render(force = false) {
    const sample = rows.find(row => !row.deleted && currentView === 'preview:' + row.id);
    const next = sample ? currentView : catalogRoute;
    title.textContent = sample ? sample.title : trash ? '灵感回收站' : '灵感';
    if (!force && route === next && page?.parentElement === currentCanvas) return;
    clearPage();
    route = next;
    samples = rows.filter(row => !!row.deleted === trash);
    page = document.createElement('section');
    listeners = new AbortController();
    if (sample) mountPreview(currentCanvas, sample);
    else mountCatalog(currentCanvas);
  }

  return {
    mount(canvas, view) {
      const first = !currentCanvas;
      currentCanvas = canvas;
      currentView = view;
      if (first && invoke) {
        window.addEventListener('focus', checkChanges);
        timer = setInterval(checkChanges, 4000);
        return refresh().catch(e => {
          if (currentCanvas === canvas && !page) canvas.innerHTML = `<p role="alert">${esc(problemText(e))}</p>`;
        });
      }
      if (!invoke || page) render();
    },
    unmount,
  };
}
