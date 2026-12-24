let counter = 0;
let queue = Promise.resolve();
const pending = new WeakMap();

// Preload early fences while Lute is loading. Once parsed, the first two
// actual diagrams are rendered even if they are far below the fold.
export function hasLeadingChart(text) {
  const start = text.slice(0, 480).split('\n', 12);
  const fence = start.find(line => /^ {0,3}(?:`{3,}|~{3,})/.test(line));
  return !!fence && /^ {0,3}(?:`{3,}|~{3,})[ \t]*mermaid\s*$/i.test(fence);
}

export function warmLeadingChart(text) {
  if (hasLeadingChart(text)) import('mermaid').catch(() => {});
}

function showError(target, message) {
  target.removeAttribute('aria-busy');
  target.closest('.document-mermaid')?.setAttribute('data-mermaid-error', 'true');
  const hint = document.createElement('div');
  hint.className = 'document-mermaid-error';
  hint.textContent = message;
  target.replaceChildren(hint);
}

// Mermaid has global configuration and a temporary SVG container. Serialize
// initialization with rendering, and skip stale work before loading any code.
function enqueue(target, code, dark, current) {
  const ticket = {};
  pending.set(target, ticket);
  const active = () => pending.get(target) === ticket && target.isConnected && current();
  const render = async () => {
    if (!active()) return;
    if (!code) return showError(target, 'Mermaid 代码块为空，可切换源码模式编写图表。');
    const id = 'mermaid-almanac-' + ++counter;
    let mermaid;
    try {
      mermaid = (await import('mermaid')).default;
      if (!active()) return;
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
        theme: dark ? 'dark' : 'default', fontFamily: '"PingFang SC", "Microsoft YaHei", Arial, sans-serif',
        // Diagram frontmatter can still select ELK or another layout.
        layout: 'dagre',
        sequence: { showSequenceNumbers: true, diagramMarginX: 8, diagramMarginY: 8, boxMargin: 8 },
        gantt: { leftPadding: 75, rightPadding: 20 },
      });
      const { svg } = await mermaid.render(id, code);
      if (!active()) return;
      target.innerHTML = svg;
      target.removeAttribute('aria-busy');
      target.setAttribute('data-processed', 'true');
      target.closest('.document-mermaid')?.removeAttribute('data-mermaid-error');
    } catch (error) {
      if (!active()) return;
      const detail = error?.message?.split('\n')[0];
      showError(target, !mermaid ? 'Mermaid 渲染模块加载失败，可切换源码模式编辑。'
        : 'Mermaid 语法有误' + (detail ? '（' + detail + '）' : '') + '，可切换源码模式修改。');
    } finally {
      // Only remove Mermaid's temporary mount, never the displayed SVG.
      document.getElementById('d' + id)?.remove();
    }
  };
  queue = queue.then(render, render);
}

// Keep observations local to the document. Never retain a previous file's
// detached code blocks when the IR shell is reused for the next document.
const editors = new WeakMap();
const scheduled = new WeakMap();

export function chartObserver(root, signal) {
  let observer, first = true, eager = 0;
  const callbacks = new Map();
  function clear() {
    observer?.disconnect();
    callbacks.clear();
  }
  signal.addEventListener('abort', clear, { once: true });
  return {
    startDocument() {
      clear();
      first = true;
      eager = 2;
    },
    observe(target, render) {
      if (signal.aborted) return;
      if (eager > 0) {
        eager--;
        return render();
      }
      if (typeof IntersectionObserver === 'undefined') return render();
      // WebKit may delay its first intersection callback. Check the first
      // diagram once, without forcing layout for every block in a large file.
      if (first) {
        first = false;
        const pane = root.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        if (box.width && box.top < pane.bottom && box.bottom > pane.top) return render();
      }
      observer ??= new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          observer.unobserve(target);
          const callback = callbacks.get(target);
          callbacks.delete(target);
          callback?.();
        }
      }, { root, rootMargin: '1000px 0px' });
      callbacks.set(target, render);
      observer.observe(target);
    },
    prune() {
      for (const target of callbacks.keys()) {
        if (target.isConnected) continue;
        observer.unobserve(target);
        callbacks.delete(target);
      }
    },
  };
}

export function bindEditorCharts(container, signal) {
  const charts = chartObserver(container, signal);
  editors.set(container, charts);
  signal.addEventListener('abort', () => editors.delete(container), { once: true });
  return charts;
}

export function renderEditorCharts(panel, theme) {
  for (const target of panel.querySelectorAll('.language-mermaid:not([data-processed="true"])')) {
    const source = target.textContent;
    if (!source.trim()) continue;
    // Vditor may call its adapter before appending the preview panel.
    queueMicrotask(() => {
      const container = target.closest('.document-editor-host');
      const charts = editors.get(container);
      const current = () => target.textContent === source && editors.get(container) === charts;
      if (!charts || !target.isConnected || !current()) return;
      const previous = scheduled.get(target);
      if (previous?.source === source && previous.charts === charts) return;
      scheduled.set(target, { source, charts });
      target.setAttribute?.('aria-busy', 'true');
      charts.observe(target, () => enqueue(target, source.trim(), theme === 'dark', current));
    });
  }
}

export function hydrateMermaid(root, current, signal) {
  const hosts = root.querySelectorAll('.document-mermaid');
  if (!hosts.length || signal.aborted) return;
  const dark = !document.documentElement.classList.contains('almanac-light');
  const charts = chartObserver(root, signal);
  charts.startDocument();
  for (const host of hosts) {
    const preview = host.querySelector('.document-mermaid-preview');
    if (!preview) continue;
    preview.setAttribute('aria-busy', 'true');
    charts.observe(host, () => enqueue(preview, host.querySelector('pre > code')?.textContent?.trim(), dark, current));
  }
}
