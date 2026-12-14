import { bindMarkdownLinks, followAnchor } from './links.js';
import { destroyIR, releaseParser, retainParser } from './editor-lifetime.js';

const cdn = new URL('/vditor', document.baseURI).href;
const dark = () => !document.documentElement.classList.contains('almanac-light');
const theme = () => dark() ? ['dark', 'dark', 'github-dark'] : ['classic', 'light', 'github'];
const themePath = cdn + '/dist/css/content-theme';

export function createLiveMarkdownEditor(container, options) {
  let text = options.initialValue, live = options.live, instance, source, selection, pending = false;
  let reading = options.reading, page;
  let generation = 0, observer, listeners, focusWhenReady = false;
  let revision = 0;
  let previous, pristine = false;
  const paths = new Map();
  function resolveImages() {
    for (const img of container.querySelectorAll('img[src^="almanac-images-"]')) {
      const path = img.getAttribute('src');
      options.onResolveImage(path).then(url => {
        if (!url || !container.contains(img) || img.getAttribute('src') !== path) return;
        paths.set(url, path);
        img.src = url;
      });
    }
  }
  function update(value) {
    for (const [url, path] of paths) value = value.replaceAll(url, path);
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
  function dispose() {
    generation++;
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
    listeners = new AbortController();
    const { signal } = listeners;
    bindMarkdownLinks(container, options.onOpenLink, signal);
    function restore(element) {
      if (generation !== ticket) return;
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
      container.append(source);
      restore(source);
      if (focusWhenReady) { focusWhenReady = false; focus(); }
    }
    // Opening the library or using plain source does not need Vditor or Lute.
    if (!reading && !live) return mountSource();
    let renderer;
    try {
      renderer = await import('./document-renderer.js');
    } catch {
      if (ticket !== generation) return;
      mountSource(reading);
      options.onError?.('Markdown 渲染组件加载失败，已显示原文');
      return;
    }
    if (ticket !== generation) return;
    try { await retainParser(cdn); }
    catch {
      // Vditor can fall back to the same packaged script in the main page.
    }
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
      renderReading(target, text, cdn, theme(), options.onResolveImage, () => generation === ticket)
        .then(() => restore(target)).catch(() => {
          if (generation !== ticket) return;
          target.textContent = text;
          target.style.whiteSpace = 'pre-wrap';
          options.onError?.('预览加载失败，已显示 Markdown 原文');
        });
      return;
    }
    const element = document.createElement('div');
    container.append(element);
    const [style, content, code] = theme();
    const editor = new Vditor(element, {
      cdn, lang: 'zh_CN', mode: 'ir', theme: style, value: text, icon: '',
      link: { isOpen: false }, toolbar: [], height: '100%', width: '100%', cache: { enable: false },
      resize: { enable: false }, counter: { enable: false },
      preview: { mode: 'editor', theme: { current: content, path: themePath },
        markdown: { toc: true, sanitize: true, mathBlockPreview: true, codeBlockPreview: true },
        math: { engine: 'KaTeX' }, hljs: { enable: true, style: code } },
      input(value) { if (ticket === generation) update(value); },
      upload: { async handler(files) {
        const startRevision = revision;
        for (const file of files) {
          if (!/^image\/(png|jpeg|gif|webp)$/i.test(file.type)) return '请选择图片';
          const path = await options.onUploadImage(file);
          if (ticket !== generation || revision !== startRevision) return;
          if (path) insertValue('![](' + path + ')');
        }
      } },
      after() {
        if (ticket !== generation) { destroyIR(editor); return; }
        instance = editor;
        pristine = true;
        editor.vditor.ir.element.setAttribute('aria-label', 'Markdown 即时渲染');
        observer = new MutationObserver(resolveImages);
        observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
        resolveImages();
        if (focusWhenReady) { focusWhenReady = false; focus(); }
        restore(editor.vditor.ir.element);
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
    }, { signal });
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
    focus, insertValue, flush, destroy: dispose,
    getCursor: () => source?.selectionStart ?? text.length,
    jump(anchor) { followAnchor(page || instance.vditor.ir.element, anchor); },
    setValue(value, nextLive, nextReading, anchor) {
      const outgoing = text;
      revision++;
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
        instance.setValue(text, true);
        // setValue(true) already seeded undo. Avoid the deferred duplicate full serialization.
        clearTimeout(ir.processTimeoutId);
      }
      pristine = true;
      ir.element.scrollTo(0, 0);
      if (anchor) {
        try { followAnchor(ir.element, anchor); } catch (error) { options.onError?.(error.message); }
      }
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
      else instance?.setTheme(...theme(), themePath);
    },
    requestMeasure() { /* CSS flex sizing follows the document pane. */ },
  };
}
