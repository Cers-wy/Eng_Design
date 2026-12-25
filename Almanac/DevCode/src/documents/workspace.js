import { readBatches } from '../core/batches.js';
import { connectGroupDrag } from './group-drag.js';
import { skeleton } from '../core/skeleton.js';
import { markdownTarget } from './links.js';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { native, call, chooseFiles, fileName, readInput } from '../core/api.js';
import { extension, fileSuffix } from '../core/file-formats.js';
import { button, dialogButton, esc, field, icon, openModal, problemText, say, select } from '../core/ui.js';
import { embeddedImage, imageDestination, imageFolder, imageReferences, imageType, markdownWithImage, recoverPastedMarkdown } from './markdown.js';
import { createIsolatedEditor } from './isolated-editor.js';
import { createLiveMarkdownEditor } from './ir-editor.js';
import { documentOutline } from './outline.js';
import { documentImageUploads } from './image-uploads.js';
import { externalImagePath, stageReferencedImages, rawImage, rewriteImageLinks } from './image-reference.js';
import { iterationDocumentId } from '../work/iteration-model.js';
import { groupFields, prototypeUrl } from '../prototype-utils.js';
import './workspace.css';
import './reading.css';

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

function imageExtension(file) {
  const fromName = extension(file.name);
  if (fromName && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(fromName)) {
    return fileSuffix(file.name);
  }
  const fromType = file.type?.split('/')[1]?.toLowerCase();
  if (fromType === 'jpeg') return 'jpg';
  if (fromType === 'svg+xml') return 'svg';
  return fromType || 'png';
}

const INSERT_SNIPPETS = {
  table: '\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n',
  ol: '\n1. 列表项 1\n2. 列表项 2\n',
  ul: '\n- 列表项 1\n- 列表项 2\n',
  code: '\n```javascript\n// 代码内容\n```\n',
  mermaid: '\n```mermaid\nflowchart LR\n  A[开始] --> B[处理] --> C[完成]\n```\n',
  callout: '\n> [!NOTE]\n> 提示内容\n',
  math: '\n$$\nE = mc^2\n$$\n',
  task: '\n- [ ] 待办事项 1\n- [ ] 待办事项 2\n',
  quote: '\n> 引用内容\n',
};

export function documentsWorkspace(store, links = {}) {
  const root = document.createElement('section');
  root.className = 'document-workspace';
  root.innerHTML = `<aside id="document-library" class="document-library" aria-label="文档列表">
    <div class="document-list"></div>
    <nav class="document-outline" aria-label="当前文档大纲" hidden></nav>
    <div class="document-library-footer" role="group" aria-label="文档操作">${control('new', '新建', 'add')}${control('import', '导入', 'folder-open')}</div>
    <div class="document-context-menu" popover="manual" role="menu" aria-label="文档右键菜单">
      <button type="button" role="menuitem" data-document-command="rename" tabindex="-1">${icon('edit')}重命名</button>
      <button type="button" role="menuitem" data-document-command="folder" tabindex="-1">${icon('folder-open')}在文件夹中打开</button>
      <button type="button" role="menuitem" data-document-command="move" tabindex="-1">${icon('doc-gg-git-fork')}移动到项目</button>
      <button type="button" role="menuitem" data-document-command="delete" tabindex="-1">${icon('trash')}删除</button>
    </div>
  </aside>
  <button type="button" class="document-library-toggle" data-action="doc-toggle-library" aria-controls="document-library" aria-expanded="true" aria-label="收起" data-tooltip="收起">${icon('chevron-left')}</button>
  <section class="document-detail" aria-label="文档内容" data-doc-state="empty">
    <div class="document-start"></div>
    <div class="document-loading" role="status" aria-label="正在加载文档" aria-hidden="true">
      <div class="document-loading-sheet">
        <div class="document-loading-title"></div>
        <div class="document-loading-rule"></div>
        <div class="document-loading-line" style="--w: 94%"></div>
        <div class="document-loading-line" style="--w: 88%"></div>
        <div class="document-loading-line" style="--w: 70%"></div>
        <div class="document-loading-block"></div>
        <div class="document-loading-line" style="--w: 91%"></div>
        <div class="document-loading-line" style="--w: 62%"></div>
      </div>
    </div>
    <div class="document-panes">
      <div class="document-main">
        <div class="document-editor-shell"><div class="document-editor-host"></div></div>
      </div>
      <section class="document-prototype" aria-label="关联原型" hidden>
        <header class="document-bar"><strong data-prototype-name></strong><div>
          ${control('capture', '截图', 'image')}
          ${control('bind', '更换', 'folder-open')}
          ${control('unlink', '解绑', 'link')}
          ${control('hide', '收起', 'close')}
        </div></header>
        <iframe title="本地 HTML 原型" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
      </section>
    </div>
    <div class="document-context-menu document-insert-menu" popover="manual" role="menu" aria-label="快捷插入">
      <button type="button" role="menuitem" data-insert-block="table" tabindex="-1">表格</button>
      <button type="button" role="menuitem" data-insert-block="mermaid" tabindex="-1">Mermaid 图表</button>
      <button type="button" role="menuitem" data-insert-block="code" tabindex="-1">代码块</button>
      <button type="button" role="menuitem" data-insert-block="ol" tabindex="-1">有序列表</button>
      <button type="button" role="menuitem" data-insert-block="ul" tabindex="-1">无序列表</button>
      <button type="button" role="menuitem" data-insert-block="task" tabindex="-1">任务列表</button>
      <button type="button" role="menuitem" data-insert-block="callout" tabindex="-1">警示框</button>
      <button type="button" role="menuitem" data-insert-block="quote" tabindex="-1">引用</button>
      <button type="button" role="menuitem" data-insert-block="math" tabindex="-1">公式块</button>
    </div>
  </section>`;

  const titleContext = document.createElement('div');
  titleContext.className = 'document-title-context';
  titleContext.innerHTML = `
    <div class="document-library-actions" role="group" aria-label="文档列表操作">
      ${control('sidebar-mode', '目录', 'doc-sidebar-list')}
    </div>
    <div class="document-identity" hidden>

      <span class="document-filename" data-document-name></span>
      <span class="document-upload-indicator" role="img" hidden></span>
      <span class="document-state" role="status"></span>
    </div>`;
  const identity = titleContext.querySelector('.document-identity');
  const fileState = identity.querySelector('.document-state');
  const uploadIndicator = identity.querySelector('.document-upload-indicator');

  const titleTools = document.createElement('div');
  titleTools.className = 'document-title-tools';
  titleTools.setAttribute('role', 'group');
  titleTools.setAttribute('aria-label', '文档操作');
  titleTools.hidden = true;
  titleTools.innerHTML = `
    ${control('mode', '源码', 'doc-gg-code-slash')}
    ${control('group', '归属', 'doc-gg-git-fork')}
    ${control('prototype', '原型', 'doc-gg-link')}
    ${control('iteration', '迭代', 'doc-gg-arrow-top-right')}
    ${control('exit', '关闭', 'doc-gg-close')}`;

  const find = selector => root.querySelector(selector);
  const editorShell = find('.document-editor-shell');
  const editorContainer = find('.document-editor-host');
  const frame = find('iframe');
  const name = identity.querySelector('[data-document-name]');
  const list = find('.document-list');
  const outlinePane = find('.document-outline');
  const outline = documentOutline(outlinePane, target => editorHost?.jump(target));
  const contextMenu = find('.document-context-menu:not(.document-insert-menu)');
  const contextItems = [...contextMenu.querySelectorAll('button')];
  const insertMenu = find('.document-insert-menu');
  const insertItems = [...insertMenu.querySelectorAll('button')];
  const libraryToggle = find('.document-library-toggle');
  const action = key => titleTools.querySelector(`[data-action="doc-${key}"]`) || titleContext.querySelector(`[data-action="doc-${key}"]`) || find(`[data-action="doc-${key}"]`);
  const prototypePane = find('.document-prototype');
  const libraryActions = titleContext.querySelector('.document-library-actions');
  const detail = find('.document-detail');
  const startPane = find('.document-start');
  const loadingPane = find('.document-loading');
  const panes = find('.document-panes');
  const library = find('.document-library');

  let context;
  let insertContext;
  let libraryCollapsed = false;
  let entries = [];
  let projectCatalog = new Map();
  const collapsedGroups = new Set();
  let draft;
  let editorHost;
  let listLoaded = false;
  let listTotal = 0;
  let restoreCount = 1;
  let listLoad;
  let busy = false;
  let openRequest = 0;
  let loadingTimer;
  let docState = 'empty';
  let loadingTargetId = null;
  let emptySignature = '';
  let autoSaveTimer;
  let saving;
  let navigationRequest = 0;
  let useSource = false;
  let reading = false;
  let prototypeOpen = false;
  let frameReady = false;
  let frameToken;
  let prototypeGeneration = 0;
  let prototypeLoad;
  let imageGeneration = 0;
  let position = 0;
  const urls = new Map();
  const revocableUrls = new Set();
  const uploads = documentImageUploads(() => draft, async (record, asset, local, remote) => {
    if (record !== draft) return;
    if (root.isConnected) {
      // Canonicalize the parent draft immediately without resetting editor undo.
      replaceText(record.markdown);
      editorHost?.linkImage(local, remote);
      if (saving) await saving;
      if (record !== draft) return;
      if (dirty() && root.isConnected) await save();
      if (record !== draft) return;
    }
    if (!root.isConnected) {
      // Navigation already saved the draft. Reconcile its retained metadata
      // with the SQLite update so remounting cannot restore the local link.
      await call('finalize_document_image', { id: record.id, name: asset });
      const links = new Map([[local, remote]]);
      record.markdown = rewriteImageLinks(record.markdown, links);
      if (record.saved) record.saved.markdown = rewriteImageLinks(record.saved.markdown, links);
      record.images.delete(asset);
      record.pending.delete(asset);
      if (record === draft && root.isConnected) {
        editorHost?.linkImage(local, remote);
        releaseImage(asset);
        paintSaveState();
      }
      return;
    }
    if (record.saved?.markdown.includes(local)) throw Error('图片链接尚未保存');
    // Idempotent: also clears a successful image removed during the upload.
    await call('finalize_document_image', { id: record.id, name: asset });
    record.images.delete(asset);
    record.pending.delete(asset);
    if (record === draft && root.isConnected) releaseImage(asset);
  }, paintUploads);
  // The document workspace is retained for the lifetime of the application;
  // recover queued uploads even when another module is currently visible.
  window.addEventListener('online', uploads.retryOnline);

  function paintUploads() {
    const state = uploads.status(draft);
    const label = { uploading: '图片正在上传', complete: '图片已上传', retry: '图片待重试，自动重试或保存时继续' }[state];
    uploadIndicator.hidden = !state;
    if (state) {
      uploadIndicator.dataset.state = state;
      uploadIndicator.title = label;
      uploadIndicator.setAttribute('aria-label', label);
    }
  }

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
  const titleResize = new ResizeObserver(alignTitleToDetail);

  const imageSource = (record, src, transfer = false) => {
    if (embeddedImage(src)) return Promise.resolve(src);
    const prefix = imageFolder(record.id) + '/';
    const assetName = src?.startsWith(prefix) ? src.slice(prefix.length) : null;
    // Once published, resolve the actual remote address rather than the
    // former local attachment. The isolated view loads raw URLs directly.
    if (!assetName) return Promise.resolve(!transfer && rawImage(src) ? src : null);
    const published = record.uploads.get(assetName);
    if (published) return Promise.resolve(transfer ? null : published);
    if (!record.images.has(assetName) && !record.pending.has(assetName)) return Promise.resolve(null);
    const read = () => record.pending.get(assetName) ?? call('document_image', { id: record.id, name: assetName }).then(bytes);
    // The isolated editor caches its own URLs. Do not retain a second copy here.
    if (transfer) return Promise.resolve(read()).then(data => dataUrl(data, imageType(assetName)));
    if (!urls.has(assetName)) {
      const pending = read();
      const generation = imageGeneration;
      const pendingUrl = Promise.resolve(pending).then(data => {
        if (generation !== imageGeneration) return null;
        const objectUrl = URL.createObjectURL(new Blob([data], { type: imageType(assetName) }));
        revocableUrls.add(objectUrl);
        return objectUrl;
      }).catch(() => {
        if (generation === imageGeneration && urls.get(assetName) === pendingUrl) urls.delete(assetName);
        return null;
      });
      urls.set(assetName, pendingUrl);
    }
    return urls.get(assetName);
  };

  function releaseImage(asset) {
    const pending = urls.get(asset);
    urls.delete(asset);
    pending?.then(url => {
      if (url && revocableUrls.delete(url)) URL.revokeObjectURL(url);
    });
  }

  function releaseImages() {
    imageGeneration++;
    urls.clear();
    for (const objectUrl of revocableUrls) {
      URL.revokeObjectURL(objectUrl);
    }
    revocableUrls.clear();
  }

  function status(message = '', failure = false) {
    if (failure && message) {
      fileState.textContent = message;
      fileState.title = message;
      fileState.setAttribute('data-error', '');
      return;
    }
    if (fileState.hasAttribute('data-error')) {
      fileState.removeAttribute('data-error');
      fileState.removeAttribute('title');
      paintSaveState({ schedule: false });
    }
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

  function replaceText(text, nextPosition) {
    if (!draft) return;
    if (draft.uploads.size) {
      const published = new Map([...draft.uploads].filter(([, url]) => url)
        .map(([asset, url]) => [imageRef(draft.id, asset), url]));
      text = rewriteImageLinks(text, published);
    }
    const changed = draft.markdown !== text;
    draft.markdown = text;
    if (nextPosition !== undefined) position = nextPosition;
    if (changed) {
      paintSaveState();
      outline.update(draft);
      if (draft.uploads.size) paintUploads();
    }
  }

  async function uploadEditorImage(file) {
    const record = draft;
    if (!record || !file) return '';
    const generation = imageGeneration;
    const pendingBytes = [...record.pending.values()].reduce((sum, data) => sum + data.byteLength, 0);
    if (file.size > 32 * 1024 * 1024 || pendingBytes + file.size > 48 * 1024 * 1024) {
      status('图片超过本次保存容量，请先保存已有图片', true);
      return '';
    }
    const data = new Uint8Array(await file.arrayBuffer());
    if (record !== draft || generation !== imageGeneration || !root.isConnected) return '';
    const asset = crypto.randomUUID() + '.' + imageExtension(file);
    const src = imageRef(record.id, asset);
    record.pending.set(asset, data);
    record.uploads.set(asset, null);
    status('已插入图片');
    return src;
  }

  async function openMarkdownLink(href) {
    if (!draft || busy) return;
    const { url, name, anchor } = markdownTarget(href);
    if (url) return call('open_external_url', { url });
    if (!name || name.normalize() === draft.name.normalize()) return editorHost.jump(anchor);
    if (['html', 'htm'].includes(extension(name))) {
      if (!draft.prototype || fileName(draft.prototype) !== name) throw new Error('请先关联此 HTML 原型');
      if (!prototypeOpen) await openPrototype();
      return;
    }
    if (!['md', 'markdown'].includes(extension(name))) throw new Error('不支持此文件类型');
    const source = draft;
    await completeList();
    if (source !== draft || !root.isConnected) return;
    const matches = entries.filter(item => item.name.normalize() === name.normalize());
    if (!matches.length) throw new Error('请先将「' + name + '」导入文档库');
    if (matches.length > 1) throw new Error('存在同名文档，请从文档库选择');
    await openDocument(matches[0].id, anchor);
  }

  function hideLoadingLayer() {
    clearTimeout(loadingTimer);
    loadingTimer = undefined;
    loadingPane.removeAttribute('data-visible');
    loadingPane.setAttribute('aria-hidden', 'true');
  }

  function showLoadingLayer() {
    loadingPane.setAttribute('data-visible', '');
    loadingPane.setAttribute('aria-hidden', 'false');
  }

  function setDocState(next) {
    docState = next;
    detail.dataset.docState = next;
    startPane.inert = next !== 'empty';
    startPane.setAttribute('aria-hidden', String(next !== 'empty'));
    panes.inert = next === 'empty';
    if (next !== 'loading') hideLoadingLayer();
  }

  function beginDocumentLoad(cold, targetId = null) {
    clearTimeout(loadingTimer);
    loadingTimer = undefined;
    loadingTargetId = targetId;
    if (cold) {
      setDocState('loading');
      loadingTimer = setTimeout(() => {
        loadingTimer = undefined;
        if (docState === 'loading') showLoadingLayer();
      }, 60);
    } else {
      loadingTimer = setTimeout(() => {
        loadingTimer = undefined;
        if (loadingTargetId === targetId && docState !== 'empty') showLoadingLayer();
      }, 120);
    }
  }

  function finishDocumentLoad() {
    loadingTargetId = null;
    hideLoadingLayer();
    setDocState(draft ? 'ready' : 'empty');
  }

  function paintEmptyState() {
    const hasDocs = listLoaded && entries.length > 0;
    const isEmptyLibrary = listLoaded && entries.length === 0;
    const signature = `${listLoaded ? 1 : 0}|${hasDocs ? 1 : 0}`;
    if (signature === emptySignature) return;
    emptySignature = signature;

    const title = hasDocs ? '选择文档开始阅读或编辑' : isEmptyLibrary ? '还没有文档' : '选择或新建文档';
    startPane.innerHTML = `<div class="document-start-inner">
      <div class="document-start-visual" aria-hidden="true">
        <svg viewBox="0 0 56 48" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="17" y="4" width="27" height="34" rx="5" class="doc-art-back"/>
          <rect x="11" y="9" width="28" height="35" rx="5" class="doc-art-front"/>
          <path d="M17.5 18.5h13" class="doc-art-heading"/>
          <path d="M17.5 24.5h15.5M17.5 29.5h10.5" class="doc-art-line"/>
        </svg>
      </div>
      <p class="document-start-title">${title}</p>
      <div class="document-start-actions">
        <button type="button" class="document-start-btn" data-action="doc-new">${icon('add')}<span>新建文档</span></button>
        <button type="button" class="document-start-btn" data-action="doc-import">${icon('folder-open')}<span>导入 Markdown</span></button>
      </div>
    </div>`;
  }

  let isolate = native && /Macintosh/.test(navigator.userAgent);
  function ensureEditor(initialMarkdown = '') {
    if (editorHost) return editorHost;
    const createEditor = isolate ? createIsolatedEditor : createLiveMarkdownEditor;
    editorHost = createEditor(editorContainer, {
      initialValue: initialMarkdown,
      live: !useSource,
      reading,
      onInput(value, cursor) {
        if (!draft) return;
        replaceText(value, cursor);
      },
      onHeading: outline.select,
      onCursor(cursor) {
        position = cursor;
      },
      async onResolveImage(url) {
        if (!draft) return url;
        return imageSource(draft, url);
      },
      onUploadImage: uploadEditorImage,
      onImageData: path => draft ? imageSource(draft, path, true) : null,
      onMenu: point => openInsertMenu(point, editorContainer),
      onRendered: finishDocumentLoad,
      onFailure() {
        isolate = false;
        destroyEditor();
        if (draft && root.isConnected) {
          beginDocumentLoad(true, draft.id);
          ensureEditor(draft.markdown);
          status('独立编辑器不可用，已载入最近同步的草稿，请核对最后的输入', true);
        }
      },
      onError: message => status(message, true),
      onOpenLink: href => report(openMarkdownLink(href)),
    });
    return editorHost;
  }

  function destroyEditor() {
    if (!editorHost) return;
    const host = editorHost;
    editorHost = undefined;
    host.destroy();
  }

  function syncEditorFromDraft(anchor) {
    if (!draft) return;
    if (!editorHost) {
      ensureEditor(draft.markdown);
    } else {
      editorHost.setValue(draft.markdown, !useSource, reading, anchor);
    }
  }

  function closeInsertMenu(restoreFocus = false) {
    if (!insertContext) return;
    const { controller, origin } = insertContext;
    insertContext = undefined;
    controller.abort();
    insertMenu.hidePopover();
    if (restoreFocus && origin?.isConnected) origin.focus({ preventScroll: true });
  }

  function openInsertMenu(point, origin) {
    if (!draft || busy) return;
    closeContext();
    closeInsertMenu();
    const controller = new AbortController();
    const { signal } = controller;
    insertContext = { controller, origin };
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

  function insertBlockSnippet(kind) {
    const snippet = INSERT_SNIPPETS[kind];
    if (!snippet || !draft || !editorHost) return;
    editorHost.focus();
    editorHost.insertValue(snippet);
  }

  insertMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-insert-block]');
    if (!item || !insertContext || busy) return;
    event.stopPropagation();
    closeInsertMenu();
    insertBlockSnippet(item.dataset.insertBlock);
  });

  editorShell.addEventListener('contextmenu', event => {
    if (!draft || busy) return;
    event.preventDefault();
    if (reading || (event.ctrlKey && event.target.closest('.cm-md-link, a[href]'))) return;
    openInsertMenu({ x: event.clientX, y: event.clientY }, event.target);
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
    openRequest++;
    const id = row.dataset.documentId;
    const entry = id === draft?.id ? draft : entries.find(item => item.id === id);
    if (!entry) return;
    closeContext();
    const controller = new AbortController();
    const { signal } = controller;
    context = { entry, controller, origin: row };
    contextItems[1].disabled = !entries.some(item => item.id === id);
    contextItems[2].disabled = !entries.some(item => item.id === id);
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

  function sidebarMode(showOutline) {
    closeContext();
    list.hidden = showOutline;
    outlinePane.hidden = !showOutline;
    const toggle = action('sidebar-mode');
    toggle.innerHTML = icon(showOutline ? 'doc-outline' : 'doc-sidebar-list');
    toggle.dataset.tooltip = showOutline ? '列表' : '目录';
    toggle.setAttribute('aria-label', toggle.dataset.tooltip);
    toggle.setAttribute('aria-controls', 'document-library');
    library.setAttribute('aria-label', showOutline ? '文档大纲' : '文档列表');
    if (showOutline) outline.render(draft);
    else outline.release();
  }

  sidebarMode(false);
  paintEmptyState();
  setDocState('empty');

  function paintControls() {
    const current = Boolean(draft);
    if (!current && docState === 'ready') setDocState('empty');
    identity.hidden = !current;
    titleTools.hidden = !current;
    root.toggleAttribute('data-prototype-open', current && prototypeOpen);
    root.toggleAttribute('data-library-collapsed', libraryCollapsed);
    library.inert = libraryCollapsed;
    const toggleLabel = libraryCollapsed ? '展开' : '收起';
    libraryToggle.setAttribute('aria-expanded', String(!libraryCollapsed));
    if (libraryToggle.getAttribute('aria-label') !== toggleLabel) {
      libraryToggle.setAttribute('aria-label', toggleLabel);
      libraryToggle.dataset.tooltip = toggleLabel;
      libraryToggle.innerHTML = icon(libraryCollapsed ? 'chevron-right' : 'chevron-left');
    }
    const mode = action('mode');
    const modeLabel = useSource ? '预览' : '源码';
    mode.dataset.tooltip = modeLabel;
    if (mode.getAttribute('aria-label') !== modeLabel) {
      mode.setAttribute('aria-label', modeLabel);
      mode.innerHTML = icon(useSource ? 'doc-gg-eye' : 'doc-gg-code-slash');
    }
    action('prototype').setAttribute('aria-pressed', String(prototypeOpen));
    const fileTitle = draft?.name ?? '';
    if (name.textContent !== fileTitle) name.textContent = fileTitle;
    name.title = fileTitle;
    const group = draft?.group;
    action('iteration').hidden = !group?.iteration || !links.findIteration?.(group.project, group.iteration);
    paintSaveState();
    paintUploads();
    action('capture').disabled = busy || !frameReady || reading;
    action('unlink').hidden = !draft?.prototype;
    prototypePane.hidden = !current || !prototypeOpen;
    editorShell.toggleAttribute('data-source-mode', useSource);
    editorHost?.requestMeasure();
  }

  const row = entry => `<button type="button" class="document-row" aria-haspopup="menu" data-document-id="${esc(entry.id)}"
    ${entry.id === draft?.id ? 'aria-current="true"' : ''} title="${esc(entry.name)}">${icon('document-book')}<span class="document-row-label">${esc(entry.name)}</span></button>`;

  function expand(project = draft?.group?.project) {
    collapsedGroups.delete(project || '');
  }

  function paintList() {
    closeContext();
    const folders = new Map([...projectCatalog].map(([id, fields]) =>
      [id, { title: fields.title, enabled: fields.enabled !== false, items: [] }]));
    const unfiled = { title: '未分类', enabled: true, items: [] };
    const listed = entries.map(item => item.id === draft?.id ? { ...item, ...draft } : item);
    if (draft && !entries.some(item => item.id === draft.id)) listed.unshift(draft);
    for (const entry of listed) {
      const project = entry.group?.project;
      (folders.get(project) ?? unfiled).items.push(entry);
    }
    const sorted = [...folders].sort((a,b) => nameOrder.compare(a[1].title, b[1].title));
    function tree(key, { title, enabled, items }) {
      items.sort((a,b) => nameOrder.compare(a.name,b.name));
      return `<details class="document-group" data-group-key="${esc(key)}" ${enabled ? `data-project-target="${esc(key)}"` : ''}
        ${collapsedGroups.has(key) ? '' : 'open'}>
        <summary title="${esc(title)}">${icon(key ? 'folder-open' : 'document-book')}<span class="document-group-label">${esc(title)}</span></summary>
        <div class="document-group-items">${items.map(row).join('')}</div></details>`;
    }
    list.innerHTML = sorted.map(([key, folder]) => tree(key, folder)).join('') + tree('', unfiled) + (entries.length < listTotal
      ? '<button class="link-button document-more" data-action="doc-more">加载更多文档（' + entries.length + ' / ' + listTotal + '）</button>' : '');
    paintEmptyState();
  }

  const cancelGroupDrag = connectGroupDrag(list, (id, project) => report(moveDocument(id, project)));

  async function moveDocument(id, project) {
    if (!await allowChange()) return;
    const entry = entries.find(item => item.id === id);
    if (!entry || entry.group?.project === project) return;
    await run(async () => {
      const group = await call('move_document_project', { id, from: entry.group?.project ?? null, project });
      Object.assign(entry, { group, folder: null });
      if (draft?.id === id) {
        Object.assign(draft, { group, folder: null, saved: { ...draft.saved, group } });
      }
      expand(project);
      paintList();
      focusDocument(id);
    });
  }

  function chooseProject(title, origin, project, onSelect) {
    const options = [...projectCatalog].filter(([,fields]) => fields.enabled !== false)
      .sort((a,b) => nameOrder.compare(a[1].title,b[1].title));
    if (!options.length && !project) return onSelect(null);
    openModal(title, select('项目', 'project', project ?? '', [['', '未分类'], ...options.map(([id,fields]) => [id, fields.title])]), {
      origin, compact: true, closeLabel: '取消', actions: dialogButton('submit-modal', '确认', { primary: true }),
      async onSubmit(form, close) {
        const selected = form.elements.project.value || null;
        close(false);
        await onSelect(selected);
      },
    });
  }

  async function editGroup(origin) {
    const record = draft;
    const groups = await call('document_iteration_choices');
    if (draft !== record || !root.isConnected) return;
    const catalog = [...projectCatalog].filter(([id,fields]) => fields.enabled || id === record.group.project)
      .map(([id,fields]) => [id, fields.title]);
    const group = groupFields(store, groups.map(group => ({ group })), record.group, catalog);
    openModal('文档归属', group.html, {
      origin: isolate ? undefined : origin, returnFocus: origin, compact: true, closeLabel: '取消',
      actions: dialogButton('submit-modal', '确认', { primary: true }),
      onChange: group.onChange,
      async onSubmit(form, close) {
        record.group = group.read(form);
        record.folder = entries.find(item => item.group?.project === record.group.project)?.folder;
        expand();
        paintList();
        paintControls();
        close();
        await allowChange();
      },
    });
  }

  async function completeList() {
    await loadList();
    if (root.isConnected && entries.length < listTotal) await loadList(true, Infinity);
  }

  function loadList(append = false, count = 1) {
    if (listLoaded && !append) return listLoad ?? Promise.resolve();
    if (listLoad) return listLoad;
    if (!entries.length && !draft) list.innerHTML = skeleton();
    const offset = append ? entries.length : 0;
    const request = readBatches(start => call('list_documents', { offset: start }),
      () => listLoad === request, offset + count, offset).then(batch => {
      if (listLoad !== request) return;
      listTotal = batch.total;
      if (batch.projects) projectCatalog = new Map(batch.projects.map(([id,title,enabled]) => [id, {title,enabled}]));
      entries = append ? entries.concat(batch.records) : batch.records;
      listLoaded = true;
      paintList();
    }).catch(error => {
      if (listLoad === request) { paintList(); throw error; }
    }).finally(() => {
      if (listLoad === request) listLoad = undefined;
    });
    listLoad = request;
    return request;
  }

  function selectDraft(next, { recover = false, anchor } = {}) {
    openRequest++;
    const cold = !editorHost;
    if (cold && docState !== 'loading') beginDocumentLoad(true, next.id);
    else if (!cold) loadingTargetId = next.id;
    const selected = recover && list.querySelector('[data-document-id="' + CSS.escape(next.id) + '"]');
    draft = next;
    expand();
    const recovered = recover ? recoverPastedMarkdown(draft.markdown) : undefined;
    if (recovered !== undefined) draft.markdown = recovered;
    reading = useSource = prototypeOpen = frameReady = false;
    releaseImages();
    position = 0;
    releasePrototype();
    status();
    if (selected) {
      closeContext();
      list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
      selected.setAttribute('aria-current', 'true');
      for (let group = selected.closest('details'); group; group = group.parentElement.closest('details')) {
        if (!group.open) group.open = true;
      }
    } else paintList();
    paintControls();
    outline.render(draft);
    syncEditorFromDraft(anchor);
    uploads.start();
    if (recovered !== undefined) status('已恢复粘贴的 Markdown 排版，保存后会更新文档。');
  }

  function scheduleAutoSave(changed) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    if (saving || !changed || !draft.name.trim()) return;
    // An untouched blank draft receives its number on explicit save or leave.
    if (draft.autoName && !draft.markdown && !draft.group.project && draft.prototypeToken === null) return;
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = undefined;
      if (dirty() && !busy) {
        void save(true).catch(() => {});
      }
    }, [...draft.pending.keys()].some(name => draft.uploads.has(name) && draft.markdown.includes(imageRef(draft.id, name))) ? 0 : 800);
  }

  function save(retryImages = false) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    if (saving) return saving;
    saving = persistDraft().then(() => {
      saving = undefined;
      paintSaveState();
      uploads.start(retryImages);
    }, error => {
      saving = undefined;
      paintSaveState({ schedule: false });
      status(`保存失败，草稿已保留。${problemText(error)}`, true);
      throw error;
    });
    return saving;
  }

  async function persistDraft() {
    if (!dirty() && !draft?.pending.size) return;
    const record = draft;
    const { markdown, group, prototype, prototypeToken, saved } = record;
    const nameAtSave = record.name;
    const title = nameAtSave.trim();
    if (!title) throw new Error('请输入文档文件名');
    const pending = [...record.pending].filter(([assetName]) => markdown.includes(imageRef(record.id, assetName)));
    const images = [];
    for (const [assetName, data] of pending) {
      images.push({
        name: assetName, data: data.toBase64?.() ?? (await dataUrl(data, imageType(assetName))).split(',')[1],
        upload: record.uploads.has(assetName),
      });
    }
    const savedTitle = await call('save_document', { draft: { id: record.id, name: title, markdown,
      images, group, autoName: Boolean(record.autoName && !saved), meeting: Boolean(record.meeting), original: saved ?? null, prototypeToken } });
    record.autoName = false;
    if (record.name === nameAtSave && nameAtSave !== savedTitle) {
      record.name = savedTitle;
      name.textContent = name.title = savedTitle;
    }
    record.saved = { name: savedTitle, markdown, prototype, group, meeting: Boolean(record.meeting) };
    if (record.prototypeToken === prototypeToken) record.prototypeToken = null;
    for (const [key, data] of pending) {
      record.images.add(key);
      if (record.pending.get(key) === data) record.pending.delete(key);
    }
    const previous = entries.find(item => item.id === record.id);
    if (!previous || previous.name !== savedTitle || !sameGroup(previous.group ?? emptyGroup, group)) {
      listLoad = undefined;
      listLoaded = false;
      await loadList(false, Math.max(1, entries.length));
      if (record.group === group) record.folder = entries.find(item => item.id === record.id)?.folder;
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.documentId : undefined;
      paintList();
      if (focused) list.querySelector(`[data-document-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    if (fileState.hasAttribute('data-error')) status();
  }

  function clearDraft() {
    openRequest++;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = undefined;
    closeInsertMenu();
    releaseImages();
    releasePrototype();
    draft = undefined;
    sidebarMode(false);
    position = 0;
    reading = useSource = prototypeOpen = false;
    destroyEditor();
    finishDocumentLoad();
  }

  async function exitDocument() {
    if (!draft || busy) return;
    if (!await allowChange()) return;
    clearDraft();
    paintList();
    paintControls();
    status();
  }

  async function allowChange(retryImages = false) {
    if (busy) return false;
    const record = draft;
    try {
      while (true) {
        if (await editorHost?.flush() === false || record !== draft || busy) return false;
        clearTimeout(autoSaveTimer);
        autoSaveTimer = undefined;
        if (saving) await saving;
        else if (dirty()) {
          await save(retryImages);
          retryImages = false;
        }
        else {
          if (retryImages) uploads.start(true);
          return true;
        }
      }
    } catch {
      return false;
    }
  }

  function focusDocument(id) {
    requestAnimationFrame(() => {
      if (!root.isConnected) return;
      const item = list.querySelector('[data-document-id="' + CSS.escape(id) + '"]');
      (item ?? list.querySelector('[data-document-id]') ?? action('new')).focus({ preventScroll: true });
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
            draft.autoName = false;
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
          if (entries.some(item => item.id === id)) listTotal--;
          entries = entries.filter(item => item.id !== id);
          if (draft?.id === id) clearDraft();
          uploads.forget(id);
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
    else if (item.dataset.documentCommand === 'move') {
      report(Promise.resolve(chooseProject('移动到项目', origin, entry.group?.project, project => moveDocument(entry.id, project))));
    }
    else if (item.dataset.documentCommand === 'delete') deleteDocument(entry, origin);
    else report(run(async () => {
      await call('open_document_folder', { id: entry.id });
      status('已打开标准 Markdown 副本；如有本地图片，请连同图片文件夹一起分享');
    }));
  });

  async function openDocument(id, anchor) {
    const request = ++openRequest;
    if (id === draft?.id || busy) return;
    // Read without disabling the toolbar. Later clicks supersede slow reads.
    const cold = !draft || !editorHost;
    beginDocumentLoad(cold, id);
    let stored;
    try {
      await uploads.finalizing(id)?.catch(() => {});
      stored = await call('read_document', { id });
      const finalizing = uploads.finalizing(id);
      if (finalizing) {
        await finalizing.catch(() => {});
        if (request !== openRequest) return;
        stored = await call('read_document', { id });
      }
    } catch (error) {
      if (request === openRequest) {
        finishDocumentLoad();
        throw error;
      }
      return;
    }
    // Flush after the read so edits made while waiting are included.
    if (request !== openRequest) return;
    if (!await allowChange()) {
      if (request === openRequest) finishDocumentLoad();
      return;
    }
    if (request !== openRequest || !root.isConnected) return;
    const group = stored.group ?? emptyGroup;
    const uploaded = new Map(Object.entries(stored.uploads ?? {}));
    const published = new Map([...uploaded].filter(([,url]) => url).map(([name,url]) => [imageRef(id, name), url]));
    const markdown = rewriteImageLinks(stored.markdown, published);
    selectDraft({ id, ...stored, markdown, group, saved: { ...stored, group },
      uploads: uploaded,
      uploadFailures: new Set([...uploaded].filter(([,url]) => !url).map(([name]) => name)),
      images: new Set(stored.images), pending: new Map(), prototypeToken: null }, { recover: true, anchor });
  }

  function fresh(file, markdown = '') {
    return { id: crypto.randomUUID(), name: file, markdown, group: emptyGroup, images: new Set(), pending: new Map(),
      uploads: new Map(), uploadFailures: new Set(), prototypeToken: null };
  }

  async function create() {
    if (!await allowChange() || !root.isConnected) return;
    const record = fresh('untitled.md');
    record.autoName = true;
    selectDraft(record);
    list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    editorHost?.focus();
  }

  async function importDocument() {
    if (!await allowChange()) return;
    await loadList();
    const [path] = await chooseFiles(['md', 'markdown'], false);
    if (!path) return;
    return chooseProject('导入 Markdown', document.activeElement, draft?.group.project, project => run(async () => {
      const markdown = (await call('load_document_source', { path })).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const record = fresh(fileName(path), markdown);
      record.group = { project, iteration: null };
      let missing = 0;
      for (const src of imageReferences(markdown)) {
        const destination = imageDestination(src);
        if (!destination.test(record.markdown)) { missing++; continue; }
        try {
          const data = bytes(await call('load_document_image', { path, reference: src }));
          const asset = crypto.randomUUID() + '.' + fileSuffix(src);
          record.pending.set(asset, data);
          record.markdown = record.markdown.replace(destination, (_match, prefix) => prefix + imageRef(record.id, asset));
        } catch { missing++; }
      }
      selectDraft(record);
      await save();
      if (missing) say(`已导入文档，${missing} 张本地图片保留原引用`);
      offerImageUpload(record);
    }));
  }

  function releasePrototypeToken(token) {
    if (token) report(call('release_document_prototype', { token }));
  }

  function releasePrototype() {
    prototypeGeneration++;
    if (frame.hasAttribute('src')) {
      frame.src = 'about:blank';
      frame.removeAttribute('src');
    }
    frameReady = false;
    releasePrototypeToken(frameToken);
    frameToken = undefined;
  }

  async function loadPrototype(record) {
    const generation = ++prototypeGeneration;
    const previous = prototypeLoad;
    const current = () => generation === prototypeGeneration && draft === record && root.isConnected;
    const request = (async () => {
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
    const batch = await readBatches(offset => call('list_prototypes', { offset }),
      () => record === draft && root.isConnected);
    if (!batch) return;
    const items = batch.records;
    if (record !== draft || !root.isConnected) return;
    if (!items.length) return run(bindPrototype);
    const options = items.map(item => [item.id, item.name]);
    openModal('关联原型', select('原型', 'prototype', '', [['', '请选择'], ...options], 'required'), {
      origin: isolate ? undefined : origin, returnFocus: origin, compact: true, closeLabel: '取消',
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
    if (!frameReady || !draft) {
      throw new Error('原型尚未加载完成，请稍后重试');
    }
    if (await editorHost?.flush() === false) return;
    const rect = frame.getBoundingClientRect();
    const before = draft.markdown;
    const offset = editorHost?.getCursor() ?? position ?? before.length;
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
    draft.uploads.set(asset, null);
    const insert = markdownWithImage(before, offset, src);
    const inserted = insert.text.slice(offset, offset + (insert.text.length - before.length));
    if (editorHost) {
      editorHost.insertValue(inserted);
    } else {
      replaceText(insert.text, insert.caret);
      syncEditorFromDraft();
    }
    status('已插入原型截图');
    return () => editorHost?.focus();
  }

  async function run(operation) {
    if (busy) return;
    openRequest++;
    busy = true;
    for (const scope of [root, titleContext, titleTools]) scope.inert = true;
    paintControls();
    root.toggleAttribute('aria-busy', true);
    status();
    try { return await operation(); }
    catch (error) { status(problemText(error), true); throw error; }
    finally {
      busy = false;
      for (const scope of [root, titleContext, titleTools]) scope.inert = false;
      root.removeAttribute('aria-busy');
      paintControls();
    }
  }

  function report(promise) {
    void promise.catch(error => status(problemText(error), true));
  }

  async function keyed(key, origin) {
    if (key === 'sidebar-mode') {
      if (libraryCollapsed) {
        libraryCollapsed = false;
        paintControls();
        requestAnimationFrame(alignTitleToDetail);
      }
      sidebarMode(outlinePane.hidden);
      return;
    }
    if (key === 'more') return loadList(true);
    openRequest++;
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
      const group = draft?.group;
      const item = group?.iteration && links.findIteration?.(group.project, group.iteration);
      if (item) links.openIteration?.(item);
      return;
    }
    if (key === 'mode' || key === 'preview') {
      closeInsertMenu();
      reading = key === 'preview' && !reading;
      useSource = key === 'mode' && !useSource;
      editorHost?.setMode(!useSource, reading);
      paintControls();
      editorHost?.focus();
      return;
    }
    if (key === 'hide') { prototypeOpen = false; paintControls(); return; }
    if (key === 'capture') return run(capture).then(focus => focus?.());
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
  }

  list.addEventListener('toggle', event => {
    const group = event.target;
    if (!group.isConnected || !group.hasAttribute('data-group-key')) return;
    if (group.open) collapsedGroups.delete(group.dataset.groupKey);
    else collapsedGroups.add(group.dataset.groupKey);
  }, true);

  function handleDocumentClick(event) {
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
    const key = target.dataset.action.slice(4);
    report(keyed(key === 'mode' && event.shiftKey ? 'preview' : key, target));
  });

  async function manualSave() {
    const record = draft;
    if (await allowChange(true) && record === draft) offerImageUpload(record);
  }

  function offerImageUpload(record) {
    if (!record || record !== draft || !root.isConnected) return;
    const modal = document.getElementById('modal');
    if (modal?.open) {
      if (modal.hasAttribute('data-motion-closing')) {
        modal.addEventListener('close', () => offerImageUpload(record), { once: true });
      }
      return;
    }
    const prefix = imageFolder(record.id) + '/';
    const references = [];
    for (const src of imageReferences(record.markdown, imageType)) {
      const asset = src.startsWith(prefix) ? src.slice(prefix.length) : null;
      const path = externalImagePath(src);
      if (!path && (!asset || !record.images.has(asset) || record.uploads.has(asset))) continue;
      if (imageDestination(src).test(record.markdown)) references.push({ src, path, asset });
    }
    if (!references.length) return;
    const remote = store.preferences.imageHostRemote;
    if (!remote) return say('文档已保存。请先在设置中配置文档图床，再用快捷键上传本地图片。');
    const paths = references.map(({ src, path }) => esc(path || src)).join('<br>');
    openModal('上传文档图片', `<p>将以下 ${references.length} 张图片上传至 ${esc(remote)} 并替换正文链接。公开仓库中的图片可被任何人查看。</p>
      <div style="max-height:35vh;overflow:auto;overflow-wrap:anywhere">${paths}</div>`, {
      closeLabel: '取消', actions: dialogButton('submit-modal', '上传', { primary: true }),
      async onSubmit(_form, close) {
        if (record !== draft || remote !== store.preferences.imageHostRemote || !root.isConnected) return close();
        await run(async () => {
          if (saving) await saving;
          const before = record.markdown;
          const result = await stageReferencedImages(record, references, async (path, asset) => {
            const data = asset ? bytes(await call('document_image', { id: record.id, name: asset }))
              : await readInput(path, false);
            const bitmap = await createImageBitmap(new Blob([data]));
            bitmap.close();
            return data;
          });
          if (record.markdown !== before) throw Error('文档已更新，请重新保存并确认图片');
          for (const [asset, data] of result.pending) {
            record.pending.set(asset, data);
            record.uploads.set(asset, null);
          }
          if (result.markdown !== before) {
            replaceText(result.markdown);
            syncEditorFromDraft();
          }
          await save();
          close();
          if (result.missing) say(`${result.missing} 张图片无法读取或超出大小限制，已保留原引用`);
        });
      },
    });
  }

  function documentSaveShortcut(event) {
    if (!(event.metaKey || event.ctrlKey) || !draft || !root.isConnected) return;
    if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!event.repeat) report(manualSave());
    } else if (event.key === '/' || event.code === 'Slash') {
      event.preventDefault();
      if (!busy && !event.repeat) report(keyed(event.shiftKey ? 'preview' : 'mode'));
    }
  }

  let mountAbort;
  const themeObserver = new MutationObserver(() => {
    if (root.isConnected && editorHost) {
      editorHost.refreshTheme();
    }
  });

  frame.addEventListener('load', () => {
    frameReady = frame.hasAttribute('src');
    paintControls();
  });

  return {
    async openIteration(item) {
      const legacy = await iterationDocumentId(item.project, item.version);
      const [matched, occupied] = await call('find_iteration_document', { project: item.project, version: item.version, legacy });
      if (!root.isConnected) return;
      if (matched) return openDocument(matched);
      const id = occupied ? crypto.randomUUID() : legacy;
      if (draft?.id === id) return;
      if (!await allowChange()) return;
      if (store.get(item.project)?.fields.enabled === false) throw new Error('该项目已停用，无法新建版本文档');
      const label = item.version.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
      const record = fresh(label + ' 版本需求.md', '# ' + label + ' 版本需求\n\n## 版本目标\n\n' + (item.goal || '') + '\n\n## 交付范围\n\n以该迭代中的关联需求为准。\n\n## 验收口径\n\n');
      record.id = id;
      record.group = { project: item.project || null, iteration: item.project ? item.version : null };
      selectDraft(record);
      editorHost?.focus();
    },
    mount(canvas, titleLeft, toolbarAnchor) {
      const returning = root.parentNode !== canvas;
      if (returning) {
        canvas.replaceChildren(root);
        mountAbort?.abort();
        mountAbort = new AbortController();
        document.addEventListener('keydown', documentSaveShortcut, { capture: true, signal: mountAbort.signal });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme-palette'] });
        outline.render(draft);
        if (draft) {
          if (!editorHost) beginDocumentLoad(true, draft.id);
          else setDocState('ready');
          syncEditorFromDraft();
        } else {
          setDocState('empty');
        }
        if (draft?.prototype && prototypeOpen && !frameToken) report(loadPrototype(draft));
      }
      if (titleContext.parentNode !== titleLeft) {
        titleLeft.append(titleContext);
        for (const element of [titleContext, libraryActions, detail, library]) titleResize.observe(element);
      }
      if (titleTools.parentNode !== toolbarAnchor.parentNode) toolbarAnchor.before(titleTools);
      report(loadList(false, restoreCount));
      paintControls();
    },
    unmountToolbar() {
      outline.release();
      cancelGroupDrag();
      openRequest++;
      hideLoadingLayer();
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
      releaseImages();
      releasePrototype();
      if (isolate || !dirty()) destroyEditor();
      if (!dirty()) {
        // An insertion followed by undo can leave large unsaved image buffers
        // even when the markdown matches the saved document.
        if (!saving && !busy) draft?.pending.clear();
        if (listLoaded) restoreCount = Math.max(1, entries.length);
        entries = [];
        projectCatalog.clear();
        listLoaded = false;
        listTotal = 0;
        list.replaceChildren();
      }
    },
    guard(proceed) {
      const request = ++navigationRequest;
      if (!editorHost && !dirty() && !saving && !busy) { proceed(); return; }
      report(allowChange().then(leave => { if (leave && request === navigationRequest) proceed(); }));
    },
    invalidate() {
      if (dirty() || busy) return;
      clearDraft();
      restoreCount = 1;
      listLoaded = false;
      listLoad = undefined;
      entries = [];
      projectCatalog.clear();
      listTotal = 0;
      paintList();
      paintControls();
      if (root.isConnected) {
        report(loadList());
      }
    },
    installCloseGuard() {
      const appWindow = getCurrentWindow();
      return appWindow.onCloseRequested(async event => {
        if (!root.isConnected || (!editorHost && !dirty() && !saving && !busy)) return;
        if (!await allowChange()) event.preventDefault();
      });
    },
  };
}
