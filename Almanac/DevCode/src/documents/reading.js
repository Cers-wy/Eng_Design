import { strongBoundaries } from './cjk-strong.js';
import { decorateBareLinks } from './bare-links.js';
import DOMPurify from 'dompurify';
import Vditor from 'vditor';
import { icon } from '../core/icons.js';
import { hydrateMermaid } from './mermaid-render.js';
import { decorateMarkdownBlocks } from './render-blocks.js';

function codeBlock(pre, code) {
  const frame = document.createElement('section');
  frame.className = 'md-code';
  const header = document.createElement('div');
  header.className = 'md-code-head';
  const language = [...code.classList].find(name => name.startsWith('language-'));
  header.textContent = language?.slice(9) || '代码';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.innerHTML = icon('copy') + '<span aria-live="polite">复制代码</span>';
  const label = copy.lastElementChild;
  const raw = code.textContent;
  let reset;
  copy.onclick = async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(raw);
      label.textContent = '已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      label.textContent = '已选中，请手动复制';
    }
    reset = setTimeout(() => { label.textContent = '复制代码'; }, 1800);
  };
  header.append(copy);
  pre.replaceWith(frame);
  frame.append(header, pre);
}

export async function renderReading(page, text, cdn, theme, resolveImage, current, signal) {
  const prepared = strongBoundaries(text);
  const html = await Vditor.md2html(prepared?.text ?? text, { cdn, markdown: { gfmAutoLink: false, toc: true, sanitize: true, footnotes: true } });
  if (!current()) return;
  page.innerHTML = DOMPurify.sanitize(prepared ? prepared.restore(html) : html, {
    ALLOWED_TAGS: 'a abbr b blockquote br code del details div em h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre s small span strong sub summary sup table tbody td th thead tr ul'.split(' '),
    ALLOWED_ATTR: 'alt align checked class colspan disabled href id rowspan src start title type'.split(' '),
    ALLOW_DATA_ATTR: false, SANITIZE_NAMED_PROPS: true,
  });
  for (const item of page.querySelectorAll('input')) {
    if (item.type !== 'checkbox') item.remove();
    else item.disabled = true;
  }
  decorateBareLinks(page, true);
  decorateMarkdownBlocks(page);
  for (const img of page.querySelectorAll('img')) {
    const path = img.getAttribute('src');
    img.removeAttribute('src');
    if (path) resolveImage(path).then(url => { if (url && current()) img.src = url; });
  }
  // Lute emits a div for diagram fences in static HTML and pre/code in IR.
  for (const block of page.querySelectorAll('div.language-mermaid')) {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = 'language-mermaid';
    code.textContent = block.textContent;
    pre.append(code);
    block.replaceWith(pre);
  }
  for (const pre of page.querySelectorAll('pre')) {
    const code = pre.querySelector(':scope > code');
    if (!code || code.classList.contains('language-math')) continue;
    if (code.classList.contains('language-mermaid')) {
      const chart = document.createElement('div');
      chart.className = 'document-mermaid';
      chart.innerHTML = '<div class="document-mermaid-preview"></div>';
      pre.className = 'document-mermaid-source';
      pre.replaceWith(chart);
      chart.append(pre);
    } else codeBlock(pre, code);
  }
  Vditor.highlightRender({ enable: true, defaultLang: '', style: theme[2] }, page, cdn);
  Vditor.mathRender(page, { cdn, math: { engine: 'KaTeX' } });
  hydrateMermaid(page, current, signal);
}
