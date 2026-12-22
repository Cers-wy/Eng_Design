import { button, esc, openModal, say } from './core/ui.js';
import { designAnalysis, copyAnalysisText } from './inspiration-analysis.js';
import { inlineIcon as icon } from './core/icons.js';
import { inspirationSamples } from './inspiration-samples.js';
import { mountSampleInteraction } from './inspiration-interactions.js';
import './styles/inspiration.css';
import './styles/inspiration-samples.css';

const catalogRoute = 'overview';
const sampleFor = view => inspirationSamples.find(sample => view === 'preview:' + sample.id);

export function inspirationWorkspace({ navigate, title, tabs, locationRight, openDrawer = openModal, copyText = copyAnalysisText, notify = say }) {
  let category = '全部', keyword = '', previousSample;
  let page, toolbar, analysisButton, analysisModal, route, disposePreview, listeners;

  function unmount() {
    disposePreview?.();
    disposePreview = undefined;
    listeners?.abort();
    listeners = undefined;
    toolbar?.remove();
    analysisModal?.close(false);
    analysisModal = undefined;
    analysisButton?.remove();
    page?.remove();
    page = toolbar = analysisButton = route = undefined;
  }

  function mountCatalog(canvas) {
    page.className = 'inspiration';
    page.setAttribute('aria-label', '灵感');
    page.innerHTML = `<div class="inspiration-header">
      <div class="inspiration-filters" role="group" aria-label="素材类型">
        ${['全部', '页面', '组件'].map(label =>
          `<button type="button" aria-pressed="${label === category}">${label}</button>`).join('')}
      </div>
      <span class="inspiration-result" role="status"></span>
    </div>
    <div class="inspiration-grid">${inspirationSamples.map(({ id, title, kind, description, compact, render }) =>
      `<article class="inspiration-card">
        <div class="inspiration-preview">
          <div class="inspiration-artboard td-example${compact ? ' compact' : ''}" aria-hidden="true" inert>${render()}</div>
        </div>
        <header><div><h2>${esc(title)}</h2><p>${esc(description)}</p></div><span>${esc(kind)}</span></header>
        <button type="button" data-inspiration-preview="${esc(id)}" aria-label="查看${esc(title)}"></button>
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
    const filters = page.querySelector('.inspiration-filters');
    const grid = page.querySelector('.inspiration-grid');
    const cards = grid.querySelectorAll('.inspiration-card');
    const search = toolbar.querySelector('input');
    const clear = toolbar.querySelector('button');
    const count = page.querySelector('.inspiration-result');
    const empty = page.querySelector('.inspiration-empty');
    const options = { signal: listeners.signal };
    search.value = keyword;

    function filter() {
      const words = keyword.normalize('NFKC').trim().toLowerCase().split(/\s+/);
      let matches = 0;
      cards.forEach((card, index) => {
        const { kind, title, description } = inspirationSamples[index];
        const content = `${kind} ${title} ${description}`.toLowerCase();
        card.hidden = (category !== '全部' && category !== kind) || !words.every(word => content.includes(word));
        if (!card.hidden) matches++;
      });
      clear.hidden = keyword.length === 0;
      empty.hidden = matches > 0;
      count.textContent = `${matches} 项`;
    }

    filters.addEventListener('click', event => {
      const active = event.target.closest('button');
      if (!active) return;
      filters.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
      active.setAttribute('aria-pressed', 'true');
      category = active.textContent;
      filter();
      canvas.scrollTo(0, 0);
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
    disposePreview = mountSampleInteraction(page.firstElementChild, sample);
    const host = document.createElement('span');
    host.innerHTML = button('inspiration-analysis', '解析', 'scan', { plain: true, quiet: true, expanded: false });
    analysisButton = host.firstElementChild;
    analysisButton.innerHTML = icon('scan', 'ico');
    analysisButton.setAttribute('data-tauri-drag-region', 'false');
    analysisButton.setAttribute('data-tooltip-pos', 'bottom');
    analysisButton.setAttribute('aria-haspopup', 'dialog');
    locationRight.prepend(analysisButton);
    const trigger = analysisButton;
    trigger.addEventListener('click', () => {
      if (analysisModal) { analysisModal.close(); return; }
      const analysis = designAnalysis(sample);
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-pressed', 'true');
      analysisModal = openDrawer('设计解析', analysis.html, {
        drawer: true, origin: trigger, returnFocus: trigger,
        actions: button('inspiration-copy-analysis', '复制设计解析', 'copy', { plain: true }),
        onClose() {
          if (analysisButton === trigger) analysisModal = undefined;
          trigger.setAttribute('aria-expanded', 'false');
          trigger.setAttribute('aria-pressed', 'false');
        },
        async onAction(action) {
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

  return {
    mount(canvas, view) {
      const sample = sampleFor(view);
      const next = sample ? view : catalogRoute;
      title.textContent = sample ? sample.title : '灵感';
      if (route === next && page?.parentElement === canvas) return;
      unmount();
      route = next;
      page = document.createElement('section');
      listeners = new AbortController();
      if (sample) mountPreview(canvas, sample);
      else mountCatalog(canvas);
    },
    unmount,
  };
}
