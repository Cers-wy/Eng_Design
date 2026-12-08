import { getCurrentWindow } from '@tauri-apps/api/window';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { call, chooseFiles, fileName } from '../core/api.js';
import { button, dialogButton, esc, field, icon, openModal, problemText, select } from '../core/ui.js';
import { blockMarkdown, clipboardMarkdown, embeddedImage, imageDestination, imageFolder, imageReferences, imageType, markdownBlocks, markdownFragment, markdownWithImage, recoverPastedMarkdown, renderMarkdown, renderTypedInline, typedBlockMarkdown } from './markdown.js';
import { cleanupMermaid, hydrateMermaid } from './mermaid-render.js';
import { iterationDocumentId } from '../work/iteration-model.js';
import { groupFields, prototypeUrl } from '../prototype-utils.js';
import './workspace.css';

const control = (action, label, glyph, text = false) => button('doc-' + action, label, glyph, {
  text, quiet: true,
});
const bytes = raw => new Uint8Array(raw);
const emptyGroup = { project: null, iteration: null };
const sameGroup = (first, second) => first.project === second.project && first.iteration === second.iteration;
const nameOrder = new Intl.Collator('zh-CN', { numeric: true });
const imageRef = (id, name) => imageFolder(id) + '/' + name;

function dataUrl(data, mime) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取图片'));
    reader.readAsDataURL(new Blob([data], { type: mime }));
  });
}

const INSERT_SNIPPETS = {
  table: '| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |',
  ol: '1. 列表项 1\n2. 列表项 2',
  ul: '- 列表项 1\n- 列表项 2',
  code: '```text\n代码内容\n```',
  callout: '> [!NOTE]\n> 提示内容',
  math: '$$\nE = mc^2\n$$',
  task: '- [ ] 待办事项 1\n- [ ] 待办事项 2',
  quote: '> 引用内容',
};

export function documentsWorkspace(store, links = {}) {
  const root = document.createElement('section');
  root.className = 'document-workspace';
  root.innerHTML = `<aside id="document-library" class="document-library" aria-label="文档列表">
    <div class="document-list"></div>
    <div class="document-context-menu" popover="manual" role="menu" aria-label="文档右键菜单">
      <button type="button" role="menuitem" data-document-command="rename" tabindex="-1">${icon('edit')}重命名</button>
      <button type="button" role="menuitem" data-document-command="folder" tabindex="-1">${icon('folder-open')}在文件夹中打开</button>
      <button type="button" role="menuitem" data-document-command="delete" tabindex="-1">${icon('trash')}删除</button>
    </div>
  </aside>
  <button type="button" class="document-library-toggle" data-action="doc-toggle-library" aria-controls="document-library" aria-expanded="true" aria-label="收起文档列表" data-tooltip="收起文档列表">${icon('chevron-left')}</button>
  <section class="document-detail" aria-label="文档内容">
    <div class="document-start" hidden><p>还没有打开文档</p>
      ${control('new', '新建文档', 'plus', true)}
      ${control('import', '导入 Markdown', 'folder-open', true)}</div>
    <div class="document-panes">
      <div class="document-main">
        <div class="document-scroll"><article class="document-markdown document-visual" aria-label="可编辑 Markdown 预览"></article></div>
        <div class="document-source" hidden></div>
      </div>
      <section class="document-prototype" aria-label="关联原型" hidden>
        <header class="document-bar"><strong data-prototype-name></strong><div>
          ${control('capture', '截图并插入', 'image')}
          ${control('bind', '更换原型', 'folder-open')}
          ${control('unlink', '解除关联', 'link')}
          ${control('hide', '收起原型', 'close')}
        </div></header>
        <iframe title="本地 HTML 原型" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
      </section>
    </div>
    <div class="document-context-menu document-insert-menu" popover="manual" role="menu" aria-label="快捷插入">
      <button type="button" role="menuitem" data-insert-block="table" tabindex="-1">表格</button>
      <button type="button" role="menuitem" data-insert-block="ol" tabindex="-1">有序列表</button>
      <button type="button" role="menuitem" data-insert-block="ul" tabindex="-1">无序列表</button>
      <button type="button" role="menuitem" data-insert-block="code" tabindex="-1">代码块</button>
      <button type="button" role="menuitem" data-insert-block="callout" tabindex="-1">警示框</button>
      <button type="button" role="menuitem" data-insert-block="math" tabindex="-1">公式块</button>
      <button type="button" role="menuitem" data-insert-block="task" tabindex="-1">任务列表</button>
      <button type="button" role="menuitem" data-insert-block="quote" tabindex="-1">引用</button>
    </div>
    <p class="document-notice" role="status" hidden></p>
  </section>`;
  const titleContext = document.createElement('div');
  titleContext.className = 'document-title-context';
  titleContext.innerHTML = `
    <div class="document-library-actions" role="group" aria-label="文档列表操作">
      ${control('new', '新建文档', 'add')}${control('import', '导入 Markdown', 'folder-open')}
    </div>
    <div class="document-identity" hidden>
      ${control('exit', '退出当前文档', 'doc-gg-close')}
      <span class="document-filename" data-document-name></span>
      <span class="document-state" role="status"></span>
    </div>`;
  const identity = titleContext.querySelector('.document-identity');
  const fileState = identity.querySelector('.document-state');
  const titleTools = document.createElement('div');
  titleTools.className = 'document-title-tools';
  titleTools.setAttribute('role', 'group');
  titleTools.setAttribute('aria-label', '文档操作');
  titleTools.hidden = true;
  titleTools.innerHTML = `
    ${control('mode', '切换到 Markdown 源码', 'doc-gg-code-slash')}
    ${control('group', '文档归属', 'doc-gg-git-fork')}
    ${control('prototype', '关联原型', 'doc-gg-link')}
    ${control('iteration', '定位所属迭代', 'doc-gg-arrow-top-right')}`;
  const find = selector => root.querySelector(selector);
  const visual = find('.document-visual');
  const scroller = find('.document-scroll');
  const source = find('.document-source');
  const frame = find('iframe');
  const name = identity.querySelector('[data-document-name]');
  const list = find('.document-list');
  const contextMenu = find('.document-context-menu:not(.document-insert-menu)');
  const contextItems = [...contextMenu.querySelectorAll('button')];
  const insertMenu = find('.document-insert-menu');
  const insertItems = [...insertMenu.querySelectorAll('button')];
  const libraryToggle = find('.document-library-toggle');
  let context;
  let insertContext;
  let libraryCollapsed = false;
  let mermaidGeneration = 0;

  function closeInsertMenu(restoreFocus = false) {
    if (!insertContext) return;
    const { controller, origin } = insertContext;
    insertContext = undefined;
    controller.abort();
    insertMenu.hidePopover();
    if (restoreFocus && origin?.isConnected) origin.focus({ preventScroll: true });
  }

  function openInsertMenu(point, origin, insertOffset) {
    if (!draft || useSource || busy) return;
    closeContext();
    closeInsertMenu();
    const controller = new AbortController();
    const { signal } = controller;
    insertContext = { controller, origin, insertOffset };
    insertMenu.showPopover();
    const { width, height } = insertMenu.getBoundingClientRect();
    insertMenu.style.left = Math.max(8, Math.min(point.x, document.documentElement.clientWidth - width - 8)) + 'px';
    insertMenu.style.top = Math.max(8, Math.min(point.y, document.documentElement.clientHeight - height - 8)) + 'px';
    insertItems[0]?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', event => {
      if (!insertMenu.contains(event.target)) closeInsertMenu();
    }, { signal, capture: true });
    window.addEventListener('resize', () => closeInsertMenu(true), { signal, passive: true });
    window.addEventListener('blur', () => closeInsertMenu(), { signal });
    scroller.addEventListener('scroll', () => closeInsertMenu(), { signal, passive: true });
    insertMenu.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        closeInsertMenu(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = insertItems.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? insertItems.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + insertItems.length) % insertItems.length;
      insertItems[next]?.focus({ preventScroll: true });
    }, { signal });
  }

  function insertBlockSnippet(kind, offset) {
    const snippet = INSERT_SNIPPETS[kind];
    if (!snippet || !draft) return;
    const previous = { text: draft.markdown, position };
    const at = Math.max(0, Math.min(offset ?? position ?? draft.markdown.length, draft.markdown.length));
    const before = draft.markdown.slice(0, at);
    const after = draft.markdown.slice(at);
    const leading = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const trailing = !after ? '' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    const insertedStart = before.length + leading.length;
    const insertedEnd = insertedStart + snippet.length;
    replaceText(before + leading + snippet + trailing + after, insertedEnd);
    localUndo = previous;
    visualCaret = undefined;
    paintVisual();
    const targetIndex = blocks.findIndex(item => item.from <= insertedStart && item.to >= insertedStart);
    const target = visual.querySelector(`[data-block="${targetIndex}"]`) || visual.querySelector('.document-append');
    if (target) {
      target.focus({ preventScroll: true });
      const selection = window.getSelection();
      const caretNode = target.querySelector('td, th, li, code, p') || target;
      selection?.collapse(caretNode, caretNode.childNodes.length);
      target.scrollIntoView({ block: 'nearest' });
      rememberVisual();
    }
  }

  insertMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-insert-block]');
    if (!item || !insertContext || busy) return;
    event.stopPropagation();
    const { insertOffset } = insertContext;
    closeInsertMenu();
    insertBlockSnippet(item.dataset.insertBlock, insertOffset);
  });

  scroller.addEventListener('contextmenu', event => {
    if (!draft || useSource || busy) return;
    if (event.target.closest('.document-table-actions')) return;
    event.preventDefault();
    const container = event.target.closest('.document-block, .document-append');
    let insertOffset = draft.markdown.length;
    if (container?.hasAttribute('data-block')) {
      const block = blocks[Number(container.dataset.block)];
      if (block) insertOffset = block.to;
    } else if (container?.hasAttribute('data-between')) {
      insertOffset = precedingBlock(container)?.to ?? draft.markdown.length;
    } else if (position !== undefined) {
      insertOffset = position;
    }
    openInsertMenu({ x: event.clientX, y: event.clientY }, container || visual.querySelector('.document-append'), insertOffset);
  });

  function closeContext(restoreFocus = false) {
    if (!context) return;
    const { controller, origin } = context;
    context = undefined;
    controller.abort();
    contextMenu.hidePopover();
    if (restoreFocus && origin.isConnected) origin.focus({ preventScroll: true });
  }

  function openContext(row, point) {
    if (!row || busy) return;
    const id = row.dataset.documentId;
    const entry = id === draft?.id ? draft : entries.find(item => item.id === id);
    if (!entry) return;
    closeContext();
    const controller = new AbortController();
    const { signal } = controller;
    context = { entry, controller, origin: row };
    contextItems[1].disabled = !entries.some(item => item.id === id);
    contextMenu.showPopover();
    const { width, height } = contextMenu.getBoundingClientRect();
    contextMenu.style.left = Math.max(8, Math.min(point.x, document.documentElement.clientWidth - width - 8)) + 'px';
    contextMenu.style.top = Math.max(8, Math.min(point.y, document.documentElement.clientHeight - height - 8)) + 'px';
    contextItems[0].focus({ preventScroll: true });
    document.addEventListener('pointerdown', event => {
      if (!contextMenu.contains(event.target)) closeContext();
    }, { signal, capture: true });
    window.addEventListener('resize', () => closeContext(true), { signal, passive: true });
    window.addEventListener('blur', () => closeContext(), { signal });
    list.addEventListener('scroll', () => closeContext(true), { signal, passive: true });
    contextMenu.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        closeContext(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = contextItems.filter(item => !item.disabled);
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus({ preventScroll: true });
    }, { signal });
  }

  list.addEventListener('contextmenu', event => {
    const row = event.target.closest('[data-document-id]');
    if (!row) return;
    event.preventDefault();
    openContext(row, { x: event.clientX, y: event.clientY });
  });
  list.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const row = event.target.closest('[data-document-id]');
    if (!row) return;
    event.preventDefault();
    const rect = row.getBoundingClientRect();
    openContext(row, { x: rect.left + 12, y: rect.bottom + 4 });
  });
  const action = key => titleTools.querySelector(`[data-action="doc-${key}"]`) || titleContext.querySelector(`[data-action="doc-${key}"]`) || find(`[data-action="doc-${key}"]`);
  const notice = find('.document-notice');
  const prototypePane = find('.document-prototype');
  let entries = [];
  let projectSignature;
  const collapsedGroups = new Set();
  let draft;
  let editor;
  let sourceSnapshot;
  let listLoaded = false;
  let listLoad;
  let busy = false;
  let autoSaveTimer;
  let saving;
  let navigationRequest = 0;
  let useSource = false;
  let visualScroll = 0;
  const libraryActions = titleContext.querySelector('.document-library-actions');
  const detail = find('.document-detail');
  const library = find('.document-library');
  function alignTitleToDetail() {
    if (!titleContext.isConnected || !root.isConnected) return;
    if (libraryCollapsed) {
      titleContext.style.setProperty('--document-library-offset', '0px');
      titleContext.setAttribute('data-docked-alignment', '');
      return;
    }
    const gap = parseFloat(getComputedStyle(titleContext).columnGap) || 0;
    const actionsWidth = libraryActions.getBoundingClientRect().width;
    const contextLeft = titleContext.getBoundingClientRect().left;
    const targetRight = detail.getBoundingClientRect().left - gap;
    const offset = Math.max(0, targetRight - actionsWidth - contextLeft);
    titleContext.style.setProperty('--document-library-offset', offset + 'px');
    titleContext.setAttribute('data-docked-alignment', '');
  }
  // Measure the actual body columns, not an independent guessed title-bar width.
  const titleResize = new ResizeObserver(alignTitleToDetail);
  let prototypeOpen = false;
  let frameReady = false;
  let frameToken;
  let prototypeGeneration = 0;
  let prototypeLoad;
  let imageGeneration = 0;
  let blocks = [];
  let position;
  let visualCaret;
  let inlineBoundary;
  let localUndo;
  let tableCell;
  const urls = new Map();

  const imageSource = (record, src) => {
    if (embeddedImage(src)) return Promise.resolve(src);
    const prefix = imageFolder(record.id) + '/';
    if (!src?.startsWith(prefix)) return Promise.resolve(null);
    const name = src.slice(prefix.length);
    if (!record.images.has(name) && !record.pending.has(name)) return Promise.resolve(null);
    if (!urls.has(name)) {
      const source = record.pending.get(name) ?? call('document_image', { id: record.id, name }).then(bytes);
      const generation = imageGeneration;
      const pendingUrl = Promise.resolve(source).then(data =>
        generation === imageGeneration ? dataUrl(data, imageType(name)) : null
      ).catch(() => {
        if (generation === imageGeneration && urls.get(name) === pendingUrl) urls.delete(name);
        return null;
      });
      urls.set(name, pendingUrl);
    }
    return urls.get(name);
  };

  function hydrateImages(target) {
    const record = draft;
    const generation = imageGeneration;
    for (const image of target.querySelectorAll('img')) {
      const src = image.dataset.originalSrc || image.getAttribute('src');
      image.removeAttribute('src');
      image.dataset.originalSrc = src || '';
      void imageSource(record, src).then(url => {
        if (generation !== imageGeneration || record !== draft || !image.isConnected) return;
        if (url) image.src = url;
        else image.alt = image.alt || '图片不可用';
      });
    }
  }

  function releaseImages() {
    imageGeneration++;
    urls.clear();
    // Keep the editable nodes and their undo history. Drop the decoded assets.
    for (const image of visual.querySelectorAll('img[data-original-src]')) {
      image.src = '';
      image.removeAttribute('src');
    }
  }

  function status(message = '', failure = false) {
    notice.hidden = !message;
    notice.textContent = message;
    notice.toggleAttribute('data-error', failure);
  }

  function dirty() {
    return Boolean(draft && (!draft.saved || draft.markdown !== draft.saved.markdown ||
      draft.name !== draft.saved.name || !sameGroup(draft.group, draft.saved.group) || draft.prototypeToken !== null));
  }

  function paintSaveState({ schedule = true } = {}) {
    const changed = dirty();
    const stateText = changed ? '未保存' : '已保存';
    if (fileState.textContent !== stateText) fileState.textContent = stateText;
    fileState.toggleAttribute('data-dirty', changed);
    if (schedule && !busy) scheduleAutoSave(changed);
  }

  function paintControls() {
    const current = Boolean(draft);
    find('.document-start').hidden = current;
    identity.hidden = !current;
    titleTools.hidden = !current;
    find('.document-panes').hidden = !current;
    root.toggleAttribute('data-prototype-open', current && prototypeOpen);
    root.toggleAttribute('data-library-collapsed', libraryCollapsed);
    library.inert = libraryCollapsed;
    const toggleLabel = libraryCollapsed ? '展开文档列表' : '收起文档列表';
    libraryToggle.setAttribute('aria-expanded', String(!libraryCollapsed));
    if (libraryToggle.getAttribute('aria-label') !== toggleLabel) {
      libraryToggle.setAttribute('aria-label', toggleLabel);
      libraryToggle.dataset.tooltip = toggleLabel;
      libraryToggle.innerHTML = icon(libraryCollapsed ? 'chevron-right' : 'chevron-left');
    }
    const mode = action('mode');
    const modeLabel = useSource ? '返回正文编辑' : '切换到 Markdown 源码';
    mode.setAttribute('aria-pressed', String(useSource));
    if (mode.getAttribute('aria-label') !== modeLabel) {
      mode.setAttribute('aria-label', modeLabel);
      mode.dataset.tooltip = useSource ? '切换到可编辑预览' : modeLabel;
      mode.innerHTML = icon(useSource ? 'doc-gg-eye' : 'doc-gg-code-slash');
    }
    action('prototype').setAttribute('aria-pressed', String(prototypeOpen));
    const fileTitle = draft?.name ?? '';
    if (name.textContent !== fileTitle) name.textContent = fileTitle;
    name.title = fileTitle;
    const group = draft?.group;
    action('iteration').hidden = !group?.iteration || !links.findIteration?.(group.project,group.iteration);
    action('group').dataset.tooltip = group?.project
      ? '文档归属 · ' + projectName(group.project) + ' / ' + (group.iteration || '未分配迭代')
      : '文档归属 · 未分组';
    find('.document-main').inert = busy;
    for (const scope of [root, titleContext, titleTools]) for (const control of scope.querySelectorAll('button')) control.disabled = busy;
    paintSaveState();
    action('capture').disabled ||= !frameReady;
    action('unlink').hidden = !draft?.prototype;
    prototypePane.hidden = !current || !prototypeOpen;
    source.hidden = !useSource;
    scroller.hidden = useSource;
    if (useSource && !source.hidden) editor?.requestMeasure();
  }

  function projectName(id) {
    if (!id) return '未分组';
    const project = store.get(id);
    return project?.kind === 'project' ? project.fields.title : '项目已移除';
  }

  const projectKey = project => JSON.stringify([project]);
  const iterationKey = (project, iteration) => JSON.stringify([project, iteration]);
  const row = (entry, depth = 1) => `<button type="button" class="document-row" data-depth="${depth}" aria-haspopup="menu" data-document-id="${esc(entry.id)}"
    ${entry.id === draft?.id ? 'aria-current="true"' : ''} title="${esc(entry.name)}"><span class="document-row-label">${esc(entry.name)}</span></button>`;
  const section = (key, label, count, contents, depth = 0) => `<details class="document-group" data-depth="${depth}" data-group-key="${esc(key)}"
    ${collapsedGroups.has(key) ? '' : 'open'}><summary title="${esc(label)}"><span class="document-group-label">${esc(label)}</span>
    <span class="document-group-count">${count}</span></summary><div class="document-group-items">${contents}</div></details>`;

  function expand(group) {
    collapsedGroups.delete(projectKey(group.project));
    collapsedGroups.delete(iterationKey(group.project, group.iteration));
  }

  function paintList() {
    closeContext();
    const listed = entries.map(item => item.id === draft?.id ? draft : item);
    if (draft && !entries.some(item => item.id === draft.id)) listed.unshift(draft);
    const projects = new Map();
    for (const entry of listed) {
      const { project, iteration } = entry.group ?? emptyGroup;
      if (!projects.has(project)) projects.set(project, new Map());
      const iterations = projects.get(project);
      if (!iterations.has(iteration)) iterations.set(iteration, []);
      iterations.get(iteration).push(entry);
    }
    const byName = ([left], [right], label = value => value) => {
      if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left));
      return nameOrder.compare(label(left), label(right));
    };
    list.innerHTML = [...projects].sort((a, b) => byName(a, b, projectName)).map(([project, iterations]) => {
      const contents = [...iterations].sort((a, b) => byName(a, b)).map(([iteration, items]) =>
        project ? section(iterationKey(project, iteration), iteration || '未分配迭代', items.length, items.map(item => row(item, 2)).join(''), 1)
          : items.map(item => row(item, 1)).join('')).join('');
      const count = [...iterations.values()].reduce((total, items) => total + items.length, 0);
      return section(projectKey(project), projectName(project), count, contents, 0);
    }).join('');
  }

  function editGroup(origin) {
    const record = draft;
    const group = groupFields(store, entries, record.group);
    openModal('文档归属', group.html, {
      origin, compact: true, closeLabel: '取消',
      actions: dialogButton('submit-modal', '确认', { primary: true }),
      onChange: group.onChange,
      async onSubmit(form, close) {
        record.group = group.read(form);
        expand(record.group);
        paintList();
        paintControls();
        close();
        await allowChange();
      },
    });
  }

  function loadList() {
    if (listLoaded) return Promise.resolve();
    if (listLoad) return listLoad;
    const request = call('list_documents').then(items => {
      if (listLoad !== request) return;
      entries = items;
      listLoaded = true;
      paintList();
    }).catch(error => {
      if (listLoad === request) throw error;
    }).finally(() => {
      if (listLoad === request) listLoad = undefined;
    });
    listLoad = request;
    return request;
  }

  function renderMermaid() {
    const generation = ++mermaidGeneration;
    const record = draft;
    if (!record || useSource || !visual.querySelector('.document-mermaid')) return;
    void hydrateMermaid(visual, () => generation === mermaidGeneration && record === draft && !useSource && root.isConnected);
  }

  function paintVisual() {
    const scroll = scroller.scrollTop;
    clearInlineBoundary();
    mermaidGeneration++;
    cleanupMermaid(visual);
    blocks = markdownBlocks(draft.markdown);
    visual.replaceChildren();
    blocks.forEach((block, ix) => {
      const element = document.createElement('div');
      element.className = 'document-block';
      element.dataset.block = ix;
      element.contentEditable = block.editable ? 'true' : 'false';
      if (block.editable) element.setAttribute('spellcheck', 'false');
      element.append(markdownFragment(block.html));
      visual.append(element);
    });
    const append = document.createElement('div');
    append.className = 'document-append';
    append.contentEditable = 'true';
    if (!blocks.length) append.dataset.placeholder = '开始编写文档';
    visual.append(append);
    hydrateImages(visual);
    renderMermaid();
    scroller.scrollTop = scroll;
    tableCell = undefined;
    find('.document-table-actions')?.remove();
  }

  function replaceText(text, nextPosition) {
    const changed = draft.markdown !== text;
    draft.markdown = text;
    position = nextPosition;
    if (changed) paintSaveState();
  }

  function suspendSource(restore = false) {
    if (!editor) {
      if (!restore) sourceSnapshot = undefined;
      return;
    }
    // Retain editor data, not its live DOM, observers, and input listeners.
    sourceSnapshot = restore ? {
      state: editor.state, scrollTo: editor.scrollSnapshot(),
      scrollTop: editor.scrollDOM.scrollTop, scrollLeft: editor.scrollDOM.scrollLeft,
    } : undefined;
    const view = editor;
    editor = undefined;
    view.destroy();
  }

  function connectSource() {
    if (editor || !draft) return;
    if (sourceSnapshot) {
      const { state, scrollTo, scrollTop, scrollLeft } = sourceSnapshot;
      sourceSnapshot = undefined;
      const before = state.doc.toString();
      const after = draft.markdown;
      const anchor = Math.min(position ?? 0, after.length);
      if (before !== after || anchor !== state.selection.main.head) {
        let from = 0;
        let to = before.length;
        let end = after.length;
        while (from < Math.min(to, end) && before[from] === after[from]) from++;
        while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
        const transaction = state.update({
          changes: before === after ? undefined : { from, to, insert: after.slice(from, end) },
          selection: { anchor },
        });
        editor = new EditorView({ parent: source, state: transaction.state });
        editor.dispatch({ effects: EditorView.scrollIntoView(anchor) });
        return;
      }
      const view = editor = new EditorView({ parent: source, state, scrollTo });
      // Apply the exact offset after CodeMirror lays out the reattached view.
      view.requestMeasure({
        read: () => view.scrollDOM.scrollHeight,
        write: (_height, active) => {
          if (editor === active) active.scrollDOM.scrollTo(scrollLeft, scrollTop);
        },
      });
      return;
    }
    editor = new EditorView({ parent: source, state: EditorState.create({
      doc: draft.markdown,
      selection: { anchor: Math.min(position ?? 0, draft.markdown.length) },
      extensions: [
        history(), EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Markdown 源码编辑器', spellcheck: 'false' }),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of(update => {
          if (!draft || !useSource) return;
          position = update.state.selection.main.head;
          if (update.docChanged) {
            localUndo = undefined;
            replaceText(update.state.doc.toString(), position);
          }
        }),
      ],
    }) });
  }

  function selectDraft(next, { recover = false } = {}) {
    suspendSource();
    draft = next;
    expand(draft.group);
    const recovered = recover ? recoverPastedMarkdown(draft.markdown) : undefined;
    if (recovered !== undefined) draft.markdown = recovered;
    useSource = prototypeOpen = frameReady = false;
    localUndo = tableCell = undefined;
    releaseImages();
    position = visualCaret = undefined;
    releasePrototype();
    status();
    scroller.scrollTop = visualScroll = 0;
    paintVisual();
    paintList();
    paintControls();
    if (recovered !== undefined) status('已恢复粘贴的 Markdown 排版，保存后会更新文档。');
  }

  function precedingBlock(element) {
    return blocks[Number(element.previousElementSibling?.dataset.block)];
  }

  function writeFollowingBlock(element, next, table, fromInput) {
    const previous = precedingBlock(element);
    if (!previous || !next) return;
    const boundary = previous.to;
    const tail = draft.markdown.slice(boundary);
    const leading = '\n\n';
    const trailing = tail.startsWith('\n\n') || !tail ? '' : tail.startsWith('\n') ? '\n' : '\n\n';
    const start = boundary + leading.length;
    const end = start + next.length;
    const ix = blocks.indexOf(previous) + 1;
    const size = leading.length + next.length + trailing.length;
    for (let i = ix; i < blocks.length; i++) {
      blocks[i].from += size;
      blocks[i].to += size;
    }
    for (let current = element.nextElementSibling; current; current = current.nextElementSibling) {
      if (current.hasAttribute('data-block')) current.dataset.block = Number(current.dataset.block) + 1;
    }
    blocks.splice(ix, 0, { from: start, to: end, editable: true, table });
    delete element.dataset.between;
    element.dataset.block = ix;
    if (fromInput) localUndo = undefined;
    replaceText(draft.markdown.slice(0, boundary) + leading + next + trailing + tail, end);
  }

  function replaceBlock(element, fromInput = false, typed) {
    const index = Number(element.dataset.block);
    const block = blocks[index];
    const original = block ? draft.markdown.slice(block.from, block.to) : '';
    const next = typed ?? (block ? blockMarkdown(element, original) : blockMarkdown(element).trim());
    const table = Boolean(element.querySelector(':scope > table'));
    if (element.hasAttribute('data-between')) return writeFollowingBlock(element, next, table, fromInput);
    if (!block) {
      if (!next) return;
      const separator = !draft.markdown || draft.markdown.endsWith('\n\n') ? '' : draft.markdown.endsWith('\n') ? '\n' : '\n\n';
      const start = draft.markdown.length + separator.length;
      element.dataset.block = blocks.length;
      blocks.push({ from: start, to: start + next.length, editable: true, table });
      element.classList.replace('document-append', 'document-block');
      const append = document.createElement('div');
      append.className = 'document-append';
      append.contentEditable = 'true';
      visual.append(append);
      replaceText(draft.markdown + separator + next, start + next.length);
      return;
    }
    const change = next.length - (block.to - block.from);
    const text = draft.markdown.slice(0, block.from) + next + draft.markdown.slice(block.to);
    block.to += change;
    block.table = table;
    for (const following of blocks.slice(index + 1)) {
      following.from += change;
      following.to += change;
    }
    if (fromInput) localUndo = undefined;
    replaceText(text, block.to);
  }

  function rememberVisual() {
    const selected = window.getSelection();
    const anchor = selected?.anchorNode;
    const element = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
    const container = element?.closest('.document-block, .document-append, [data-block]');
    if (!container || !visual.contains(container) || !container.isContentEditable) return;
    const range = document.createRange();
    range.setStart(anchor, selected.anchorOffset);
    range.collapse(true);
    visualCaret = { container, range };
    const block = blocks[Number(container.dataset.block)];
    if (!block) { position = container.hasAttribute('data-between') ? precedingBlock(container)?.to ?? draft.markdown.length : draft.markdown.length; return; }
    // A visual screenshot is a block. For a caret inside a paragraph use
    // a plain-text source offset when it maps exactly, otherwise its boundary.
    if (!block.table && container.firstElementChild?.matches('p') && selected.anchorNode?.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(container.firstElementChild);
      range.setEnd(selected.anchorNode, selected.anchorOffset);
      const prefix = range.toString();
      const raw = draft.markdown.slice(block.from, block.to);
      if (raw.startsWith(prefix) && !/[\[\]*_~`\\<>]/.test(raw)) {
        position = block.from + prefix.length;
        return;
      }
    }
    position = block.to;
  }

  function tableTools(cell) {
    if (tableCell === cell && find('.document-table-actions')) return;
    find('.document-table-actions')?.remove();
    tableCell = cell;
    if (!cell) return;
    const block = cell.closest('.document-block');
    const tools = document.createElement('div');
    tools.className = 'document-table-actions';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', '表格操作');
    tools.innerHTML = [['row-add','＋ 行'], ['column-add','＋ 列'], ['row-remove','− 行'],
      ['column-remove','− 列'], ['table-remove','删除表格']].map(([key, label]) =>
      `<button type="button" data-action="doc-${key}">${label}</button>`).join('');
    block.before(tools);
  }

  function changeTable(key) {
    const cell = tableCell;
    const table = cell?.closest('table');
    if (!table) return;
    const block = table.closest('.document-block');
    const previous = { text: draft.markdown, position };
    const rows = [...table.rows];
    const index = cell.cellIndex;
    const row = cell.parentElement;
    if (key === 'row-add') {
      const body = table.tBodies[0] || table.createTBody();
      const newRow = body.insertRow(row.parentElement === body ? row.sectionRowIndex + 1 : 0);
      for (let i = 0; i < row.cells.length; i++) newRow.insertCell();
    } else if (key === 'column-add') {
      for (const current of rows) {
        const next = document.createElement(current === rows[0] ? 'th' : 'td');
        current.cells[index].after(next);
      }
    } else if (key === 'row-remove') {
      if (row === rows[0]) throw new Error('请选中表头下方需要删除的行');
      row.remove();
    } else if (key === 'column-remove') {
      if (row.cells.length <= 1) throw new Error('表格至少保留一列');
      for (const current of rows) current.deleteCell(index);
    } else table.remove();
    replaceBlock(block);
    localUndo = previous;
    if (key === 'table-remove') paintVisual();
  }

  function scheduleAutoSave(changed) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    if (saving || !changed || !draft.name.trim()) return;
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = undefined;
      if (dirty() && !busy) {
        void save().catch(() => {});
      }
    }, 800);
  }

  function save() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    if (saving) return saving;
    saving = persistDraft().then(() => {
      saving = undefined;
      paintSaveState();
    }, error => {
      saving = undefined;
      paintSaveState({ schedule: false });
      status(`保存失败，草稿已保留。${problemText(error)}`, true);
      throw error;
    });
    return saving;
  }

  async function persistDraft() {
    if (!dirty()) return;
    const record = draft;
    const { markdown, group, prototype, prototypeToken, saved } = record;
    const nameAtSave = record.name;
    const title = nameAtSave.trim();
    if (!title) throw new Error('请输入文档文件名');
    const pending = [...record.pending];
    const images = await Promise.all(pending.map(async ([name, data]) => ({
      name, data: (await dataUrl(data, imageType(name))).split(',')[1],
    })));
    await call('save_document', { draft: { id: record.id, name: title, markdown,
      images, group, original: saved ?? null, prototypeToken } });
    if (record.name === nameAtSave && nameAtSave !== title) {
      record.name = title;
      name.textContent = name.title = title;
    }
    record.saved = { name: title, markdown, prototype, group };
    if (record.prototypeToken === prototypeToken) record.prototypeToken = null;
    for (const [key, data] of pending) {
      record.images.add(key);
      if (record.pending.get(key) === data) record.pending.delete(key);
    }
    const previous = entries.find(item => item.id === record.id);
    if (!previous || previous.name !== title || !sameGroup(previous.group ?? emptyGroup, group)) {
      entries = [{ id: record.id, name: title, group }, ...entries.filter(item => item.id !== record.id)];
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.documentId : undefined;
      paintList();
      if (focused) list.querySelector(`[data-document-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    if (notice.hasAttribute('data-error')) status();
  }

  function clearDraft() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    closeInsertMenu();
    mermaidGeneration++;
    cleanupMermaid(visual);
    suspendSource();
    clearInlineBoundary();
    releaseImages();
    releasePrototype();
    draft = undefined;
    position = visualCaret = localUndo = tableCell = undefined;
    useSource = prototypeOpen = false;
    blocks = [];
    visual.replaceChildren();
    find('.document-table-actions')?.remove();
  }

  async function exitDocument() {
    if (!draft || busy) return;
    if (!await allowChange()) return;
    clearDraft();
    paintList();
    paintControls();
    status();
  }

  async function allowChange() {
    if (busy) return false;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    try {
      if (saving) await saving;
      while (dirty()) await save();
      return true;
    } catch {
      return false;
    }
  }

  function focusDocument(id) {
    requestAnimationFrame(() => {
      if (!root.isConnected) return;
      const row = list.querySelector('[data-document-id="' + CSS.escape(id) + '"]');
      (row ?? list.querySelector('[data-document-id]') ?? titleContext.querySelector('[data-action=doc-new]')).focus({ preventScroll: true });
    });
  }

  function renameDocument(entry, origin) {
    const id = entry.id;
    openModal('重命名文档', field('文档文件名', 'rename', entry.name, 'text', 'required maxlength="240" autofocus'), {
      origin, compact: true, closeLabel: '取消',
      actions: dialogButton('submit-modal', '确认', { primary: true }),
      onSubmit(form, close) {
        return run(async () => {
          const value = form.elements.rename.value.trim();
          if (draft?.id === id && saving) await saving.catch(() => {});
          const persisted = entries.find(item => item.id === id);
          const title = persisted ? await call('rename_document', { id, name: value }) : value;
          if (persisted) persisted.name = title;
          if (draft?.id === id) {
            draft.name = title;
            if (draft.saved) draft.saved.name = title;
          }
          paintList();
          close(false);
          focusDocument(id);
          status('文档已重命名');
        });
      },
    });
  }

  function deleteDocument(entry, origin) {
    const id = entry.id;
    const note = draft?.id === id && dirty() ? '未保存的修改也会丢失。' : '删除后无法撤销。';
    openModal('删除文档', `<p id="modal-confirmation-message">确定删除「${esc(entry.name)}」？${note}</p>`, {
      origin, compact: true, closeLabel: '取消', confirmation: true,
      actions: dialogButton('confirm-document-delete', '确认', { danger: true }),
      onAction(key, _form, close) {
        if (key !== 'confirm-document-delete') return;
        return run(async () => {
          if (draft?.id === id && saving) await saving.catch(() => {});
          if (entries.some(item => item.id === id)) await call('delete_document', { id });
          entries = entries.filter(item => item.id !== id);
          if (draft?.id === id) clearDraft();
          paintList();
          close(false);
          focusDocument(id);
          status('文档已删除');
        });
      },
    });
  }

  contextMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-document-command]');
    if (!item || !context || busy) return;
    event.stopPropagation();
    const { entry, origin } = context;
    closeContext(true);
    if (item.dataset.documentCommand === 'rename') renameDocument(entry, origin);
    else if (item.dataset.documentCommand === 'delete') deleteDocument(entry, origin);
    else report(run(async () => {
      await call('open_document_folder', { id: entry.id });
      status('已打开 Markdown 副本所在文件夹，副本内容以最近一次保存为准');
    }));
  });

  async function openDocument(id) {
    if (id === draft?.id || !await allowChange()) return;
    await run(async () => {
      const stored = await call('read_document', { id });
      const group = stored.group ?? emptyGroup;
      selectDraft({ id, ...stored, group, saved: { ...stored, group },
        images: new Set(stored.images), pending: new Map(), prototypeToken: null }, { recover: true });
    });
  }

  function fresh(file = '未命名.md', markdown = '') {
    return { id: crypto.randomUUID(), name: file, markdown, group: emptyGroup, images: new Set(), pending: new Map(), prototypeToken: null };
  }

  async function create() {
    if (!await allowChange()) return;
    selectDraft(fresh());
    visual.querySelector('.document-append').focus({ preventScroll: true });
  }

  async function importDocument() {
    if (!await allowChange()) return;
    const [path] = await chooseFiles(['md', 'markdown'], false);
    if (!path) return;
    await run(async () => {
      const markdown = (await call('load_document_source', { path })).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const record = fresh(fileName(path), markdown);
      let missing = 0;
      for (const src of imageReferences(markdown)) {
        const destination = imageDestination(src);
        if (!destination.test(record.markdown)) { missing++; continue; }
        try {
          const data = bytes(await call('load_document_image', { path, reference: src }));
          const asset = crypto.randomUUID() + '.' + src.split('.').at(-1).toLowerCase();
          record.pending.set(asset, data);
          record.markdown = record.markdown.replace(destination, (_match, prefix) => prefix + imageRef(record.id, asset));
        } catch { missing++; }
      }
      selectDraft(record);
      await save();
      if (missing) status(`已导入文档，${missing} 张本地图片保留原引用`);
    });
  }

  function releasePrototypeToken(token) {
    if (token) report(call('release_document_prototype', { token }));
  }

  function releasePrototype() {
    prototypeGeneration++;
    frame.removeAttribute('src');
    frameReady = false;
    releasePrototypeToken(frameToken);
    frameToken = undefined;
  }

  async function loadPrototype(record) {
    const generation = ++prototypeGeneration;
    const previous = prototypeLoad;
    const current = () => generation === prototypeGeneration && draft === record && root.isConnected;
    const request = (async () => {
      // The native preview holds one token. Let a retired read settle before replacing it.
      if (previous) await previous.catch(() => {});
      if (!current()) return;
      const location = await call('open_document_prototype', { id: record.id });
      if (!current()) {
        releasePrototypeToken(location.token);
        return;
      }
      showPrototype(location);
      paintControls();
    })();
    prototypeLoad = request;
    try {
      await request;
    } catch (error) {
      if (current()) throw error;
    } finally {
      if (prototypeLoad === request) prototypeLoad = undefined;
    }
  }

  function showPrototype(location) {
    frameReady = false;
    frameToken = location.token;
    frame.src = prototypeUrl(location);
    find('[data-prototype-name]').textContent = location.entry;
    prototypeOpen = true;
  }

  async function bindPrototype() {
    const [path] = await chooseFiles(['html', 'htm'], false);
    if (!path) return;
    if (prototypeLoad) await prototypeLoad.catch(() => {});
    const location = await call('prepare_document_prototype', { path });
    showPrototype(location);
    draft.prototypeToken = location.token;
    draft.prototype = location.entry;
  }

  async function choosePrototype(origin) {
    const record = draft;
    if (!await allowChange() || record !== draft || !root.isConnected) return;
    const items = await call('list_prototypes');
    if (record !== draft || !root.isConnected) return;
    if (!items.length) return run(bindPrototype);
    const options = items.map(item => [item.id, item.name]);
    openModal('关联原型', select('原型', 'prototype', '', [['', '请选择'], ...options], 'required'), {
      origin, compact: true, closeLabel: '取消',
      actions: dialogButton('choose-local-prototype', '从本地选择') + dialogButton('submit-modal', '关联', { primary: true }),
      async onAction(key, _form, close) {
        if (key !== 'choose-local-prototype') return;
        await run(bindPrototype);
        close();
      },
      async onSubmit(form, close) {
        await run(async () => {
          if (prototypeLoad) await prototypeLoad.catch(() => {});
          const location = await call('preview_saved_prototype', { id: form.elements.prototype.value });
          showPrototype(location);
          record.prototypeToken = location.token;
          record.prototype = location.entry;
        });
        close();
      },
    });
  }

  async function openPrototype(origin) {
    if (!draft.prototype) return choosePrototype(origin);
    if (frame.hasAttribute('src')) prototypeOpen = !prototypeOpen;
    else await loadPrototype(draft);
    paintControls();
  }

  async function capture() {
    if (!frameReady || position === undefined || (!useSource && !visualCaret?.container.isConnected)) {
      throw new Error('先在文档中定位插入位置，再截图');
    }
    const rect = frame.getBoundingClientRect();
    const before = draft.markdown;
    const offset = position;
    const data = bytes(await call('capture_prototype', {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    }));
    if (draft.markdown !== before) throw new Error('文档已有变化，请重新定位后截图');
    if (data[0] !== 137 || data[1] !== 80 || data[2] !== 78 || data[3] !== 71 || data.length > 32 * 1024 * 1024) {
      throw new Error('无法插入截图，请缩小原型区域后重试');
    }
    const asset = crypto.randomUUID() + '.png';
    const src = imageRef(draft.id, asset);
    draft.pending.set(asset, data);
    if (useSource) {
      const insert = markdownWithImage(before, offset, src);
      const length = insert.text.length - before.length;
      editor.dispatch({ changes: { from: offset, insert: insert.text.slice(offset, offset + length) },
        selection: { anchor: insert.caret }, scrollIntoView: true });
      return () => editor.focus();
    }
    const { container, range } = visualCaret;
    const image = document.createElement('img');
    image.alt = '原型截图';
    image.dataset.originalSrc = src;
    range.insertNode(image);
    const caret = document.createRange();
    caret.setStartAfter(image);
    caret.collapse(true);
    visualCaret.range = caret;
    replaceBlock(container);
    localUndo = { text: before, position: offset, asset };
    image.src = await imageSource(draft, src);
    status('已插入原型截图');
    return () => {
      container.focus({ preventScroll: true });
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(caret);
      image.scrollIntoView({ block: 'nearest' });
    };
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    paintControls();
    root.toggleAttribute('aria-busy', true);
    status();
    try { return await operation(); }
    catch (error) { status(problemText(error), true); throw error; }
    finally {
      busy = false;
      root.removeAttribute('aria-busy');
      paintControls();
    }
  }

  function report(promise) {
    void promise.catch(error => status(problemText(error), true));
  }

  function keyed(key, origin) {
    if (key === 'new') return create();
    if (key === 'import') return importDocument();
    if (key === 'exit') return exitDocument();
    if (key === 'toggle-library') {
      closeContext();
      libraryCollapsed = !libraryCollapsed;
      paintControls();
      requestAnimationFrame(alignTitleToDetail);
      return;
    }
    if (key === 'group') return editGroup(origin);
    if (key === 'iteration') {
      const group=draft?.group;
      const item=group?.iteration && links.findIteration?.(group.project,group.iteration);
      if (item) links.openIteration?.(item);
      return;
    }
    if (key === 'mode') {
      closeInsertMenu();
      useSource = !useSource;
      visualCaret = undefined;
      if (useSource) {
        visualScroll = scroller.scrollTop;
        // Source mode already rebuilds the visual editor from Markdown on exit.
        // The hidden editable duplicate, including images, need not survive.
        clearInlineBoundary();
        mermaidGeneration++;
        cleanupMermaid(visual);
        visual.replaceChildren();
        blocks = [];
        tableCell = undefined;
        connectSource();
      } else {
        suspendSource(true);
        paintVisual();
      }
      paintControls();
      if (useSource) editor?.focus();
      else {
        scroller.scrollTop = visualScroll;
        const previous = visualCaret?.container.isConnected ? visualCaret : undefined;
        const index = blocks.findIndex(block => block.editable && position >= block.from && position <= block.to);
        const target = previous?.container || visual.querySelector(`[contenteditable="true"][data-block="${index}"]`) ||
          visual.querySelector('[contenteditable="true"]');
        target.focus({ preventScroll: true });
        const selection = window.getSelection();
        if (previous) {
          selection.removeAllRanges();
          selection.addRange(previous.range);
        } else selection.collapse(target, 0);
        rememberVisual();
        target.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (key === 'hide') { prototypeOpen = false; paintControls(); return; }
    if (key === 'save') return allowChange();
    if (key === 'capture') return run(capture).then(focus => {
      focus?.();
      if (useSource) status('已插入原型截图');
    });
    if (key === 'bind') return choosePrototype(origin);
    if (key === 'prototype') return openPrototype(origin);
    if (key === 'unlink') {
      draft.prototype = null;
      draft.prototypeToken = '';
      releasePrototype();
      frameReady = prototypeOpen = false;
      paintControls();
      return;
    }
    changeTable(key);
  }

  list.addEventListener('toggle', event => {
    const group = event.target;
    if (!group.isConnected || !group.dataset.groupKey) return;
    if (group.open) collapsedGroups.delete(group.dataset.groupKey);
    else collapsedGroups.add(group.dataset.groupKey);
  }, true);
  function handleDocumentClick(event) {
    const link = event.target.closest('a[href]');
    if (link) {
      event.preventDefault();
      if ((event.ctrlKey || event.metaKey) && event.button === 0 && visual.contains(link)) {
        const href = link.getAttribute('href')?.trim();
        if (href && /^(?:https?:|mailto:)/i.test(href)) {
          event.stopPropagation();
          report(call('open_external_url', { url: href }));
        }
      }
      return;
    }
    const target = event.target.closest('button');
    if (!target || busy) return;
    const key = target.dataset.action;
    if (!key?.startsWith('doc-') && !target.dataset.documentId) return;
    event.stopPropagation();
    if (target.dataset.documentId) report(openDocument(target.dataset.documentId));
    else report(Promise.resolve().then(() => keyed(key.slice(4), target)));
  }
  root.addEventListener('click', handleDocumentClick);
  titleContext.addEventListener('click', handleDocumentClick);
  titleTools.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target || busy || !draft) return;
    event.stopPropagation();
    report(Promise.resolve().then(() => keyed(target.dataset.action.slice(4), target)));
  });
  const richMarkdown = 'h1,h2,h3,h4,h5,h6,ul,ol,table,blockquote,pre,hr,strong,em,s,del,code,a,img';
  function clearInlineBoundary() {
    if (!inlineBoundary) return;
    if (inlineBoundary.data.startsWith('\u200b')) inlineBoundary.deleteData(0, 1);
    inlineBoundary = undefined;
  }

  function applyTypedMarkdown(container) {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    if (!selection?.isCollapsed || !anchor || !container.contains(anchor)) return false;
    const previous = { text: draft.markdown, position };
    if (!container.querySelector(richMarkdown)) {
      const typed = typedBlockMarkdown(container.innerText);
      if (typed) {
        const fragment = renderMarkdown(typed);
        const last = fragment.lastElementChild;
        const caret = last?.querySelector('td:last-child, th:last-child, li:last-child, code, p:last-child') ?? last;
        container.replaceChildren(fragment);
        if (container.querySelector('.document-mermaid')) {
          container.contentEditable = 'false';
          renderMermaid();
        } else if (caret) {
          selection.collapse(caret, caret.childNodes.length);
        }
        replaceBlock(container, false, typed);
        localUndo = previous;
        return true;
      }
    }
    if (anchor.nodeType !== Node.TEXT_NODE || anchor.parentElement.closest('pre,code')) return false;
    const prefix = anchor.data.slice(0, selection.anchorOffset);
    const rendered = renderTypedInline(prefix);
    if (!rendered) return false;
    const parent = anchor.parentNode;
    const boundary = document.createTextNode(anchor.data.slice(selection.anchorOffset));
    anchor.replaceWith(rendered, boundary);
    selection.collapse(boundary, 0);
    hydrateImages(parent);
    replaceBlock(container);
    localUndo = previous;
    if (!boundary.length) {
      // A real caret position after the inline tag keeps the next input
      // outside its style in both WebKit and Chromium.
      boundary.data = '\u200b';
      inlineBoundary = boundary;
      selection.collapse(boundary, 1);
    }
    return true;
  }

  function syncVisual(event) {
    const container = event.target.closest('.document-block, .document-append');
    if (!container) return;
    if (event.isComposing) return;
    clearInlineBoundary();
    if (!applyTypedMarkdown(container)) replaceBlock(container, true);
    rememberVisual();
    tableTools(window.getSelection()?.anchorNode?.parentElement?.closest('td,th') || null);
  }

  visual.addEventListener('dblclick', event => {
    const mermaidHost = event.target.closest('.document-mermaid');
    if (!mermaidHost || !draft || useSource || busy) return;
    const blockEl = mermaidHost.closest('[data-block]');
    const block = blockEl ? blocks[Number(blockEl.dataset.block)] : undefined;
    if (block) position = block.from;
    keyed('mode');
  });
  visual.addEventListener('compositionend', syncVisual);
  visual.addEventListener('input', syncVisual);
  visual.addEventListener('pointerdown', clearInlineBoundary);
  visual.addEventListener('copy', clearInlineBoundary);
  visual.addEventListener('cut', clearInlineBoundary);
  visual.addEventListener('focusout', event => {
    clearInlineBoundary();
    const between = event.target.closest('[data-between]');
    if (between && !between.contains(event.relatedTarget) && !between.textContent.trim()) between.remove();
  });
  const textBlock = 'p,h1,h2,h3,h4,h5,h6';

  function backspaceBlock(event, container, selection) {
    const before = document.createRange();
    before.selectNodeContents(container);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    if (before.toString().replaceAll('\u200b', '') || before.cloneContents().querySelector('img, hr, table')) return;
    let previous = container.previousElementSibling;
    if (previous?.matches('.document-table-actions')) previous = previous.previousElementSibling;
    if (!previous?.isContentEditable || !previous.hasAttribute('data-block')) return;

    const index = Number(container.dataset.block);
    const block = blocks[index];
    const previousBlock = blocks[Number(previous.dataset.block)];
    const inlineBody = element => {
      const child = element.firstElementChild;
      if (child?.matches(textBlock) && element.childElementCount === 1 &&
          [...element.childNodes].every(node => node === child || !node.textContent.trim())) return child;
      if (!element.querySelector(`div,pre,ul,ol,table,blockquote,hr,${textBlock}`)) return element;
      return null;
    };
    const currentContent = inlineBody(container);
    const previousContent = inlineBody(previous);
    const empty = !container.textContent.replaceAll('\u200b', '').trim() &&
      !container.querySelector('pre,ul,ol,table,blockquote,hr,img');
    event.preventDefault();
    clearInlineBoundary();
    if (!block || (!empty && (!currentContent || !previousContent))) {
      const end = [...previous.querySelectorAll('td, th, li, code, p, h1, h2, h3, h4, h5, h6')].at(-1)
        || previous;
      previous.focus({ preventScroll: true });
      selection.collapse(end, end.childNodes.length);
      rememberVisual();
      return;
    }

    const text = draft.markdown;
    localUndo = { text, position };
    const body = previousContent || previous;
    const last = body.lastChild;
    const offset = body.childNodes.length;
    if (!empty) body.append(...currentContent.childNodes);
    const original = text.slice(previousBlock.from, previousBlock.to);
    const markdown = empty ? original : blockMarkdown(previous, original);
    const delta = previousBlock.from + markdown.length - block.to;
    previousBlock.to = block.to + delta;
    blocks.splice(index, 1);
    for (let i = index; i < blocks.length; i++) {
      blocks[i].from += delta;
      blocks[i].to += delta;
    }
    for (let sibling = container.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      if (sibling.hasAttribute('data-block')) sibling.dataset.block = Number(sibling.dataset.block) - 1;
    }
    container.remove();
    replaceText(text.slice(0, previousBlock.from) + markdown + text.slice(block.to), previousBlock.to);
    // Keep untouched blocks and decoded images mounted during a local merge.
    previous.focus({ preventScroll: true });
    if (last?.nodeType === Node.TEXT_NODE) selection.collapse(last, last.length);
    else selection.collapse(body, offset);
    rememberVisual();
  }

  visual.addEventListener('keydown', event => {
    if (!['Enter', 'Backspace'].includes(event.key) || event.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const container = event.target.closest('.document-block, .document-append');
    if (!container) return;
    const selection = window.getSelection();
    if (event.key === 'Backspace') {
      if (selection?.isCollapsed && selection.anchorNode && container.contains(selection.anchorNode)) {
        backspaceBlock(event, container, selection);
      }
      return;
    }
    if (!container.querySelector(richMarkdown) &&
        /^ {0,3}(?:\|[^\n]*|`{3,}[^\n]*|~{3,}[^\n]*)/.test(container.innerText)) {
      event.preventDefault();
      document.execCommand('insertLineBreak');
      return;
    }
    const content = container.firstElementChild;
    if (!container.dataset.block || !selection?.isCollapsed || !selection.rangeCount ||
        !selection.anchorNode || !container.contains(selection.anchorNode) ||
        (content && !content.matches(textBlock))) return;
    const after = document.createRange();
    after.selectNodeContents(container);
    after.setStart(selection.anchorNode, selection.anchorOffset);
    if (after.toString().replaceAll('\u200b', '').trim() || after.cloneContents().querySelector('img')) return;
    // The browser's default Enter stays inside the same contenteditable host.
    // Move to a fresh block so heading/paragraph syntax is parsed independently.
    event.preventDefault();
    clearInlineBoundary();
    let next = container.nextElementSibling;
    if (!next?.matches('.document-append, [data-between]')) {
      next = document.createElement('div');
      next.className = 'document-block';
      next.dataset.between = '';
      next.contentEditable = 'true';
      next.spellcheck = false;
      container.after(next);
    }
    next.focus({ preventScroll: true });
    selection.collapse(next, 0);
    next.scrollIntoView({ block: 'nearest' });
    rememberVisual();
  });
  visual.addEventListener('focusin', event => {
    if (!event.target.closest('.document-table-actions, .document-block:has(> table)')) tableTools(null);
  });
  visual.addEventListener('pointerup', event => {
    if (event.target.closest('.document-table-actions')) return;
    rememberVisual();
    tableTools(event.target.closest('td,th') || null);
  });
  visual.addEventListener('keyup', event => {
    if (event.target.closest('.document-table-actions')) return;
    rememberVisual();
    tableTools(window.getSelection()?.anchorNode?.parentElement?.closest('td,th') || null);
  });
  visual.addEventListener('paste', event => {
    const container = event.target.closest('.document-block, .document-append');
    if (!container?.isContentEditable || !event.clipboardData) return;
    clearInlineBoundary();
    event.preventDefault();
    const clipboard = event.clipboardData.getData('text/plain');
    const parsed = clipboardMarkdown(clipboard);
    const selected = window.getSelection();
    const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
    if (!parsed || !range || !container.contains(range.commonAncestorContainer)) {
      document.execCommand('insertText', false, clipboard);
      return;
    }

    const previous = { text: draft.markdown, position };
    const block = blocks[Number(container.dataset.block)];
    if (!parsed.blocks && block) {
      const rendered = renderMarkdown(parsed.text).firstElementChild;
      if (rendered?.matches('p')) {
        const inline = document.createDocumentFragment();
        inline.append(...rendered.childNodes);
        const end = inline.lastChild;
        if (!end) return;
        range.deleteContents();
        range.insertNode(inline);
        selected.collapse(end.parentNode, [...end.parentNode.childNodes].indexOf(end) + 1);
        hydrateImages(container);
        replaceBlock(container);
        localUndo = previous;
        rememberVisual();
        return;
      }
    }

    let from = block?.to ?? (container.hasAttribute('data-between') ? precedingBlock(container)?.to : undefined) ?? draft.markdown.length;
    let to = from;
    let prefix = '';
    let suffix = '';
    const paragraph = container.firstElementChild;
    if (block && paragraph?.matches('p,h1,h2,h3,h4,h5,h6') &&
        paragraph.contains(range.startContainer) && paragraph.contains(range.endContainer)) {
      const before = document.createRange();
      before.selectNodeContents(paragraph);
      before.setEnd(range.startContainer, range.startOffset);
      const after = document.createRange();
      after.selectNodeContents(paragraph);
      after.setStart(range.endContainer, range.endOffset);
      const serialize = fragment => {
        const copy = paragraph.cloneNode(false);
        copy.append(fragment);
        return copy.textContent.trim() || copy.querySelector('img') ? blockMarkdown(copy) : '';
      };
      prefix = serialize(before.cloneContents());
      suffix = serialize(after.cloneContents());
      from = block.from;
      to = block.to;
    }
    const before = draft.markdown.slice(0, from);
    const after = draft.markdown.slice(to);
    const preceding = prefix ? before + prefix : before;
    const following = suffix ? suffix + after : after;
    const leading = !preceding || preceding.endsWith('\n\n') ? '' : preceding.endsWith('\n') ? '\n' : '\n\n';
    const trailing = !following || following.startsWith('\n\n') ? '' : following.startsWith('\n') ? '\n' : '\n\n';
    const inserted = parsed.text.trimEnd();
    const caret = preceding.length + leading.length + inserted.length;
    replaceText(preceding + leading + inserted + trailing + following, caret);
    localUndo = previous;
    visualCaret = undefined;
    paintVisual();
    const nextIndex = blocks.findIndex(item => item.from >= caret && item.editable);
    const next = visual.querySelector(`[data-block="${nextIndex}"]`) || visual.querySelector('.document-append');
    next.focus({ preventScroll: true });
    selected.collapse(next, 0);
    rememberVisual();
  });
  function documentSaveShortcut(event) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && draft && root.isConnected) {
      event.preventDefault();
      report(allowChange());
    }
  }
  let mountAbort;
  const themeObserver = new MutationObserver(() => {
    if (root.isConnected && draft && !useSource && visual.querySelector('.document-mermaid')) {
      renderMermaid();
    }
  });
  root.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key.toLowerCase() === 'z' && !useSource && localUndo && !event.shiftKey) {
      event.preventDefault();
      const previous = localUndo;
      localUndo = undefined;
      if (previous.asset) {
        draft.pending.delete(previous.asset);
        urls.delete(previous.asset);
      }
      replaceText(previous.text, previous.position);
      paintVisual();
    }
  });
  frame.addEventListener('load', () => {
    frameReady = frame.hasAttribute('src');
    paintControls();
  });

  return {
    async openIteration(item) {
      await loadList();
      if (!root.isConnected) return;
      const id=await iterationDocumentId(item.project,item.version);
      if (!root.isConnected) return;
      if(draft?.id===id)return;
      if(entries.some(entry=>entry.id===id)) return openDocument(id);
      if(!await allowChange())return;
      const label=item.version.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
      const record=fresh(label+' 版本需求.md','# '+label+' 版本需求\n\n## 版本目标\n\n'+(item.goal||'')+'\n\n## 交付范围\n\n以该迭代中的关联需求为准。\n\n## 验收口径\n\n');
      record.id=id;
      record.group={project:item.project||null,iteration:item.project?item.version:null};
      selectDraft(record);
      visual.querySelector('[contenteditable=true]').focus({ preventScroll: true });
    },
    mount(canvas, titleLeft, toolbarAnchor) {
      const returning = root.parentNode !== canvas;
      if (returning) {
        canvas.replaceChildren(root);
        mountAbort?.abort();
        mountAbort = new AbortController();
        document.addEventListener('keydown', documentSaveShortcut, { signal: mountAbort.signal });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        if (draft && !useSource) {
          if (!visual.childNodes.length) paintVisual();
          else { hydrateImages(visual); renderMermaid(); }
        }
        if (draft?.prototype && prototypeOpen && !frameToken) report(loadPrototype(draft));
      }
      if (titleContext.parentNode !== titleLeft) {
        titleLeft.append(titleContext);
        for (const element of [titleContext, libraryActions, detail, library]) titleResize.observe(element);
      }
      if (titleTools.parentNode !== toolbarAnchor.parentNode) toolbarAnchor.before(titleTools);
      if (useSource) connectSource();
      const signature = JSON.stringify(store.all('project').map(item => [item.id, item.fields.title]));
      if (signature !== projectSignature || (returning && listLoaded && !list.childNodes.length)) {
        projectSignature = signature;
        paintList();
      }
      report(loadList());
      paintControls();
    },
    unmountToolbar() {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = undefined;
      listLoad = undefined;
      mountAbort?.abort();
      mountAbort = undefined;
      themeObserver.disconnect();
      closeContext();
      closeInsertMenu();
      titleResize.disconnect();
      titleContext.remove();
      titleTools.remove();
      clearInlineBoundary();
      mermaidGeneration++;
      cleanupMermaid(visual);
      releaseImages();
      releasePrototype();
      suspendSource(Boolean(draft));
      if (!dirty()) {
        blocks = [];
        visualCaret = tableCell = undefined;
        visual.replaceChildren();
        list.replaceChildren();
      }
    },
    guard(proceed) {
      const request = ++navigationRequest;
      if (!dirty() && !saving && !busy) { proceed(); return; }
      report(allowChange().then(leave => { if (leave && request === navigationRequest) proceed(); }));
    },
    invalidate() {
      if (dirty() || busy) return;
      clearDraft();
      listLoaded = false;
      listLoad = undefined;
      entries = [];
      paintList();
      paintControls();
      if (root.isConnected) {
        report(loadList());
      }
    },
    installCloseGuard() {
      const appWindow = getCurrentWindow();
      return appWindow.onCloseRequested(async event => {
        if (!root.isConnected || (!dirty() && !saving && !busy)) return;
        if (!await allowChange()) event.preventDefault();
      });
    },
  };
}
