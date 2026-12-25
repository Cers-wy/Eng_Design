import { strongBoundaries } from './cjk-strong.js';
import { jumpToHeading, trackHeadings } from './heading-navigation.js';
import { bindMarkdownLinks, followAnchor } from './links.js';
import { destroyIR, releaseParser, retainParser } from './editor-lifetime.js';
import { imageDestination, rawImage, rewriteImageLinks } from './image-reference.js';
import { decorateMarkdownBlocks, decorateMarkdownChanges } from './render-blocks.js';
import { installIRCompatibility, refreshAllFolds, refreshChangedFolds, toggleFold } from './ir-compatibility.js';

const cdn = new URL('/vditor', document.baseURI).href;
const dark = () => !document.documentElement.classList.contains('almanac-light');
const theme = () => dark() ? ['dark', 'dark', 'github-dark'] : ['classic', 'light', 'github'];
const themePath = cdn + '/dist/css/content-theme';
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const nextFrame = fn => typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : queueMicrotask(fn);

export function createLiveMarkdownEditor(container, options) {
  let text = options.initialValue, live = options.live, instance, source, selection, pending = false;
  let reading = options.reading, page;
  let generation = 0, charts, observer, listeners, focusWhenReady = false;
  let revision = 0, pendingHeading;
  let previous, pristine = false;
  let switchMotion, hasRenderedOnce = false;
  let imageReads = Promise.resolve();
  let queuedImageBytes = 0;
  const paths = new Map();
  const imageLinks = new Map();
  function resolveImages() {
    for (const img of container.querySelectorAll('img[src^="almanac-images-"], img[src^="https://raw.githubusercontent.com/"], img[src^="https://github.com/"]')) {
      const path = img.getAttribute('src');
      if (!path.startsWith('almanac-images-') && !rawImage(path)) continue;
      options.onResolveImage(path).then(url => {
        if (!url || url === path || !container.contains(img) || img.getAttribute('src') !== path) return;
        paths.set(url, path);
        img.src = url;
      });
    }
  }
  function update(value) {
    for (const [url, path] of paths) value = value.replaceAll(url, path);
    value = rewriteImageLinks(value, imageLinks);
    pending = false;
    if (value !== text) {
      pristine = false;
      text = value;
      options.onInput(text, source?.selectionStart);
    }
  }
  function flush() {
    if (pending && instance) update(instance.getValue());
  }
  function pulseEnter(element) {
    switchMotion?.cancel();
    switchMotion = undefined;
    if (!element || typeof element.animate !== 'function' || reducedMotion()) return;
    const animation = element.animate(
      [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 150, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    );
    switchMotion = animation;
    const clear = () => { if (switchMotion === animation) switchMotion = undefined; };
    animation.onfinish = clear;
    animation.oncancel = clear;
  }
  function finishRender(ticket, expectedRevision, element, animate = false) {
    if (animate && hasRenderedOnce) pulseEnter(element);
    nextFrame(() => {
      if (generation !== ticket || revision !== expectedRevision) return;
      hasRenderedOnce = true;
      options.onRendered?.();
    });
  }
  function dispose() {
    generation++;
    switchMotion?.cancel();
    switchMotion = undefined;
    previous = undefined;
    pristine = false;
    listeners?.abort();
    observer?.disconnect();
    observer = listeners = undefined;
    selection = source = page = undefined;
    pending = false;
    if (instance) {
      destroyIR(instance);
      instance = undefined;
    }
    paths.clear();
    container.replaceChildren();
    releaseParser();
  }
  function focus() {
    if (page) return page.focus({ preventScroll: true });
    if (source) return source.focus();
    if (!instance) { focusWhenReady = true; return; }
    instance.focus();
    if (selection && container.contains(selection.startContainer)) {
      const current = getSelection();
      current.removeAllRanges();
      current.addRange(selection);
    }
  }
  async function mount(scrollRatio = 0, anchor) {
    dispose();
    const ticket = generation;
    const startRevision = revision;
    listeners = new AbortController();
    const { signal } = listeners;
    let editingAlert;
    bindMarkdownLinks(container, options.onOpenLink, signal);
    function restore(element) {
      if (generation !== ticket) return;
      if (element !== source && options.onHeading) trackHeadings(element, signal, options.onHeading);
      if (pendingHeading) {
        const target = pendingHeading;
        pendingHeading = undefined;
        try { jumpToHeading(element, target); } catch (error) { options.onError?.(error.message); }
        return;
      }
      if (anchor) {
        try { followAnchor(element, anchor); } catch (error) { options.onError?.(error.message); }
        return;
      }
      if (scrollRatio && generation === ticket) element.scrollTop = scrollRatio * (element.scrollHeight - element.clientHeight);
    }
    function mountSource(readOnly = false) {
      source = document.createElement('textarea');
      source.className = 'document-source';
      source.setAttribute('aria-label', 'Markdown 源码');
      source.spellcheck = false;
      source.readOnly = readOnly;
      source.value = text;
      source.addEventListener('input', () => update(source.value), { signal });
      source.addEventListener('paste', async event => {
        const files = [...event.clipboardData.files].filter(file => /^image\/(png|jpeg|gif|webp)$/i.test(file.type));
        if (readOnly || !files.length) return;
        event.preventDefault();
        await insertImages(files, ticket);
      }, { signal });
      container.append(source);
      restore(source);
      if (focusWhenReady) { focusWhenReady = false; focus(); }
      finishRender(ticket, startRevision, source, true);
    }
    // Opening the library or using plain source does not need Vditor or Lute.
    if (!reading && !live) return mountSource();
    // Load the independent parser and renderer in parallel. Only a leading
    // diagram fence warrants fetching Mermaid before layout is available.
    const rendererReady = import('./document-renderer.js');
    const parserReady = Promise.resolve().then(() => ticket === generation && retainParser(cdn)).catch(() => {
      // Vditor can fall back to the same packaged script in the main page.
    });
    let renderer;
    try {
      renderer = await rendererReady;
    } catch {
      if (ticket !== generation) return;
      releaseParser();
      mountSource(reading);
      options.onError?.('Markdown 渲染组件加载失败，已显示原文');
      return;
    }
    if (ticket !== generation) return;
    renderer.warmLeadingChart(text);
    await parserReady;
    if (ticket !== generation) return;
    const { Vditor, renderReading } = renderer;
    if (reading) {
      page = document.createElement('article');
      page.className = 'md-reading vditor-reset';
      page.tabIndex = 0;
      page.setAttribute('aria-label', 'Markdown 阅读预览');
      container.append(page);
      if (focusWhenReady) { focusWhenReady = false; focus(); }
      const target = page;
      renderReading(target, text, cdn, theme(), options.onResolveImage, () => generation === ticket, signal)
        .then(() => {
          restore(target);
          finishRender(ticket, startRevision, target, true);
        }).catch(() => {
          if (generation !== ticket) return;
          target.textContent = text;
          target.style.whiteSpace = 'pre-wrap';
          options.onError?.('预览加载失败，已显示 Markdown 原文');
          finishRender(ticket, startRevision, target, true);
        });
      return;
    }
    const element = document.createElement('div');
    container.append(element);
    const [style, content, code] = theme();
    charts = renderer.bindEditorCharts(container, signal);
    charts.startDocument();
    const editor = new Vditor(element, {
      cdn, lang: 'zh_CN', mode: 'ir', theme: style, value: text, icon: '',
      link: { isOpen: false }, toolbar: [], height: '100%', width: '100%', cache: { enable: false },
      resize: { enable: false }, counter: { enable: false },
      preview: { mode: 'editor', theme: { current: content, path: themePath },
        markdown: { gfmAutoLink: false, toc: true, sanitize: true, mathBlockPreview: true, codeBlockPreview: true },
        math: { engine: 'KaTeX' }, hljs: { enable: true, style: code } },
      input(value) { if (ticket === generation) update(value); },
      upload: { handler: files => insertImages(files, ticket) },
      after() {
        if (ticket !== generation) { destroyIR(editor); return; }
        instance = editor;
        pristine = true;
        const root = editor.vditor.ir.element;
        root.setAttribute('aria-label', 'Markdown 即时渲染');
        const repaired = installIRCompatibility(editor.vditor.lute, root, text);
        // The initial value was parsed before the per-editor adapter was installed.
        if (strongBoundaries(text)) editor.setValue(text, true);
        else if (repaired) editor.clearStack();
        // Catch previews generated before Vditor attached them to this editor.
        for (const panel of root.querySelectorAll('.vditor-ir__preview:has(> .language-mermaid)')) {
          editor.constructor.mermaidRender(panel, cdn, style);
        }
        refreshAllFolds(root);
        root.addEventListener('click', event => toggleFold(event, root), { signal, capture: true });
        observer = new MutationObserver(changes => {
          if (changes.some(change => change.removedNodes.length)) charts.prune();
          if (changes.some(change => change.type !== 'characterData')) resolveImages();
          decorateMarkdownChanges(changes, root, getSelection());
          refreshChangedFolds(changes, root);
        });
        observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['src'] });
        resolveImages();
        decorateMarkdownBlocks(editor.vditor.ir.element);
        if (focusWhenReady) { focusWhenReady = false; focus(); }
        restore(editor.vditor.ir.element);
        finishRender(ticket, startRevision, editor.vditor.ir.element, true);
      },
    });
    const markEdited = () => { pending = true; pristine = false; };
    element.addEventListener('input', markEdited, { signal, capture: true });
    element.addEventListener('change', event => {
      if (event.target.matches('input[type=checkbox]')) markEdited();
    }, { signal, capture: true });
    document.addEventListener('selectionchange', () => {
      const current = getSelection();
      if (current.rangeCount && element.contains(current.anchorNode)) selection = current.getRangeAt(0).cloneRange();
      const point = current.anchorNode;
      const alert = (point?.nodeType === Node.ELEMENT_NODE ? point : point?.parentElement)?.closest('blockquote[data-md-alert]');
      const active = alert && element.contains(alert) ? alert : undefined;
      if (active === editingAlert) return;
      if (editingAlert) {
        editingAlert.removeAttribute('data-md-alert-editing');
        decorateMarkdownChanges([{ target: editingAlert, addedNodes: [] }], element, current);
      }
      active?.setAttribute('data-md-alert-editing', '');
      editingAlert = active;
    }, { signal });
  }
  function insertImages(files, ticket) {
    if (files.some(file => !/^image\/(png|jpeg|gif|webp)$/i.test(file.type))) return '请选择图片';
    const size = files.reduce((total, file) => total + file.size, 0);
    if (queuedImageBytes + size > 48 * 1024 * 1024) {
      options.onError?.('待插入图片超过本次保存容量');
      return;
    }
    const startRevision = revision;
    const current = () => ticket === generation && revision === startRevision;
    queuedImageBytes += size;
    imageReads = imageReads.then(async () => {
      try {
        for (const file of files) {
          if (!current()) break;
          const path = await options.onUploadImage(file);
          if (path && current()) insertValue('![](' + path + ')');
        }
      } catch (error) {
        if (current()) options.onError?.(error.message);
      }
    }).finally(() => { queuedImageBytes -= size; });
    return imageReads;
  }
  // Vditor.setTheme changes the editor palette but leaves generated SVGs intact.
  // Swap only the preview node so stale render promises cannot repaint the new theme.
  function refreshCharts(editor, style) {
    const root = editor.vditor.ir.element;
    for (const chart of root.querySelectorAll('.vditor-ir__preview > .language-mermaid')) {
      const panel = chart.parentElement;
      const code = panel.previousElementSibling?.querySelector('code')?.textContent;
      if (!code?.trim()) continue;
      const next = chart.cloneNode(false);
      next.removeAttribute('data-processed');
      next.textContent = code;
      chart.replaceWith(next);
      editor.constructor.mermaidRender(panel, cdn, style);
    }
  }

  function scrollRatio() {
    const el = page || source || instance?.vditor.ir.element;
    return el ? el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight) : 0;
  }
  function insertValue(value) {
    if (reading) return;
    focus();
    if (source) {
      source.setRangeText(value, source.selectionStart, source.selectionEnd, 'end');
      update(source.value);
    } else if (instance) {
      instance.insertMD(value);
      update(instance.getValue());
    } else {
      update(text + value);
      mount();
    }
  }
  mount();
  return {
    focus, insertValue,
    async flush() {
      if (queuedImageBytes) await imageReads;
      flush();
    },
    destroy() { imageLinks.clear(); dispose(); },
    linkImage(local, remote) {
      flush();
      imageLinks.set(local, remote);
      // Replace the displayed blob/local source as well as the serialized
      // markdown. Linking the remote image must not leave a live local copy.
      for (const img of container.querySelectorAll('img[src]')) {
        const src = img.getAttribute('src');
        if (src === local || paths.get(src) === local) img.src = remote;
      }
      for (const [url, path] of paths) if (path === local) paths.delete(url);
      if (!source || source.readOnly) {
        update(text);
        return;
      }
      const changes = [...source.value.matchAll(imageDestination(local))];
      for (const match of changes.reverse()) {
        source.setRangeText(remote, match.index + match[1].length, match.index + match[0].length, 'preserve');
      }
      update(source.value);
    },
    getCursor: () => source?.selectionStart ?? text.length,
    jump(anchor) {
      if (typeof anchor !== 'object') return followAnchor(page || instance.vditor.ir.element, anchor);
      const pane = source || page || instance?.vditor.ir.element;
      if (!pane) { pendingHeading = anchor; return; }
      jumpToHeading(pane, anchor);
    },
    setValue(value, nextLive, nextReading, anchor) {
      pendingHeading = undefined;
      const outgoing = text;
      revision++;
      imageLinks.clear();
      text = value;
      live = nextLive;
      reading = nextReading;
      if (!instance || !live || reading) return mount(0, anchor);

      // Keep the IR shell and its listeners, but never share undo or selection across files.
      const ir = instance.vditor.ir;
      clearTimeout(ir.processTimeoutId);
      clearTimeout(ir.hlToolbarTimeoutId);
      ir.range = undefined;
      ir.composingLock = ir.preventInput = false;
      selection = undefined;
      pending = false;
      paths.clear();
      // Keep one clean text/table document for back-and-forth comparisons.
      // Images, diagrams and active edits have their own resource lifetimes.
      const restore = previous?.text === text ? previous : undefined;
      previous = undefined;
      if (pristine && outgoing.length <= 128 * 1024 && ir.element.childElementCount &&
          !ir.element.querySelector('img, svg, iframe, .vditor-ir__preview, .vditor-ir__node--expand, wbr')) {
        const range = document.createRange();
        range.selectNodeContents(ir.element);
        previous = { text: outgoing, content: range.extractContents() };
      }
      if (restore) {
        ir.element.replaceChildren(restore.content);
        instance.clearStack();
      } else {
        charts.startDocument();
        instance.setValue(text, true);
        // setValue(true) already seeded undo. Avoid the deferred duplicate full serialization.
        clearTimeout(ir.processTimeoutId);
      }
      pristine = true;
      ir.element.scrollTo(0, 0);
      if (anchor) {
        try { followAnchor(ir.element, anchor); } catch (error) { options.onError?.(error.message); }
      }
      finishRender(generation, revision, ir.element, true);
    },
    setMode(nextLive, nextReading) {
      flush();
      const ratio = scrollRatio();
      live = nextLive;
      reading = nextReading;
      mount(ratio);
    },
    refreshTheme() {
      previous = undefined;
      if (reading) mount(scrollRatio());
      else if (instance) {
        const palette = theme();
        const changed = instance.vditor.options.theme !== palette[0];
        instance.setTheme(...palette, themePath);
        if (changed) refreshCharts(instance, palette[0]);
      }
    },
    requestMeasure() { /* CSS flex sizing follows the document pane. */ },
  };
}
