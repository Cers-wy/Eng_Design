let mermaidPromise;
let mermaidCounter = 0;

function isDarkTheme() {
  return !document.documentElement.classList.contains('almanac-light');
}

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(mod => mod.default ?? mod);
  }
  return mermaidPromise;
}

function removeTempNodes(id) {
  for (const selector of [id, `d${id}`]) {
    const node = document.getElementById(selector);
    if (node && !node.closest('.document-mermaid-preview')) node.remove();
  }
}

export function cleanupMermaid(root) {
  if (root) {
    for (const preview of root.querySelectorAll('.document-mermaid-preview')) {
      preview.replaceChildren();
    }
  }
  for (const stray of document.querySelectorAll('body > [id^="dmermaid-almanac-"], body > [id^="mermaid-almanac-"]')) {
    stray.remove();
  }
}

export async function hydrateMermaid(root, isCurrent) {
  const hosts = [...root.querySelectorAll('.document-mermaid')];
  if (!hosts.length) return;
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch (error) {
    if (!isCurrent()) return;
    for (const host of hosts) {
      const preview = host.querySelector('.document-mermaid-preview');
      if (!preview) continue;
      preview.innerHTML = `<div class="document-mermaid-error">Mermaid 渲染模块加载失败，可切换源码模式编辑。</div>`;
    }
    return;
  }
  if (!isCurrent()) return;
  const dark = isDarkTheme();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: dark ? 'dark' : 'default',
    suppressErrorRendering: true,
    fontFamily: 'inherit',
  });
  for (const host of hosts) {
    if (!isCurrent() || !host.isConnected) return;
    const code = host.querySelector('pre > code')?.textContent?.trim() || '';
    const preview = host.querySelector('.document-mermaid-preview');
    if (!preview) continue;
    if (!code) {
      preview.innerHTML = `<div class="document-mermaid-error">Mermaid 代码块为空，可切换源码模式编写图表。</div>`;
      continue;
    }
    const id = `mermaid-almanac-${++mermaidCounter}`;
    try {
      const { svg } = await mermaid.render(id, code);
      removeTempNodes(id);
      if (!isCurrent() || !host.isConnected) return;
      preview.innerHTML = svg;
      host.removeAttribute('data-mermaid-error');
    } catch (error) {
      removeTempNodes(id);
      if (!isCurrent() || !host.isConnected) return;
      host.setAttribute('data-mermaid-error', 'true');
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error || '');
      const hint = document.createElement('div');
      hint.className = 'document-mermaid-error';
      hint.textContent = detail ? `Mermaid 语法有误（${detail}），可切换源码模式修改。` : 'Mermaid 语法有误，可切换源码模式修改。';
      preview.replaceChildren(hint);
    }
  }
}
