import MarkdownIt from 'markdown-it';
import { extension } from '../core/file-formats.js';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const parser = new MarkdownIt({ html: true, linkify: false });

const isCjkChar = code =>
  (code >= 0x2E80 && code <= 0x9FFF) ||
  (code >= 0xAC00 && code <= 0xD7AF) ||
  (code >= 0xF900 && code <= 0xFAFF) ||
  (code >= 0xFF00 && code <= 0xFFEF);

// Allow CJK characters adjacent to punctuation to flank `*` and `~` delimiters
// (e.g. `这是**“关键词”**测试`, `**关键词：**说明`, `这是**100%**测试`).
class CjkStateInline extends parser.inline.State {
  scanDelims(start, canSplitWord) {
    const res = super.scanDelims(start, canSplitWord);
    const marker = this.src.charCodeAt(start);
    if (marker !== 0x2A && marker !== 0x7E) return res;
    const posAfter = start + res.length;
    const lastChar = start > 0 ? this.src.charCodeAt(start - 1) : 0x20;
    const nextChar = posAfter < this.posMax ? this.src.charCodeAt(posAfter) : 0x20;
    const beforeSpace = this.md.utils.isWhiteSpace(lastChar) || this.md.utils.isMdAsciiPunct(lastChar) === false && lastChar === 0x20;
    const afterSpace = this.md.utils.isWhiteSpace(nextChar) || this.md.utils.isMdAsciiPunct(nextChar) === false && nextChar === 0x20;
    if (!res.can_open && !afterSpace && isCjkChar(lastChar)) res.can_open = true;
    if (!res.can_close && !beforeSpace && isCjkChar(nextChar)) res.can_close = true;
    return res;
  }
}
parser.inline.State = CjkStateInline;

// GFM task list checkboxes (`- [ ] ` / `- [x] `).
parser.core.ruler.after('inline', 'almanac_task_lists', state => {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    if (tokens[i].type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const match = /^\[([ xX])\]\s+/.exec(tokens[i].content);
    if (!match) continue;
    const checked = match[1].toLowerCase() === 'x';
    const firstChild = tokens[i].children?.[0];
    if (!firstChild || firstChild.type !== 'text' || !firstChild.content.startsWith(match[0])) continue;
    firstChild.content = firstChild.content.slice(match[0].length);
    tokens[i].content = tokens[i].content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input class="task-list-checkbox" type="checkbox"${checked ? ' checked' : ''} disabled>`;
    tokens[i].children.unshift(checkbox);
    tokens[i - 2].attrJoin('class', 'task-list-item');
    for (let j = i - 3; j >= 0; j--) {
      if (tokens[j].type === 'bullet_list_open' && tokens[j].level === tokens[i - 2].level - 1) {
        if (!(tokens[j].attrGet('class') || '').split(' ').includes('task-list')) {
          tokens[j].attrJoin('class', 'task-list');
        }
        break;
      }
    }
  }
});

// GFM alerts (`> [!NOTE]` / `TIP` / `IMPORTANT` / `WARNING` / `CAUTION`).
parser.core.ruler.after('almanac_task_lists', 'almanac_alerts', state => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokens[i].type !== 'blockquote_open') continue;
    if (tokens[i + 1].type !== 'paragraph_open' || tokens[i + 2].type !== 'inline') continue;
    const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s|$)/i.exec(tokens[i + 2].content.trim());
    if (!match) continue;
    const kind = match[1].toLowerCase();
    tokens[i].attrJoin('class', `markdown-alert markdown-alert-${kind}`);
  }
});

// Display math blocks (`$$\n...\n$$`).
parser.block.ruler.before('fence', 'almanac_math_block', (state, startLine, endLine, silent) => {
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
  const rest = state.src.slice(pos + 2, max).trim();
  if (rest) return false;
  let nextLine = startLine + 1;
  let found = false;
  while (nextLine < endLine) {
    const linePos = state.bMarks[nextLine] + state.tShift[nextLine];
    const lineMax = state.eMarks[nextLine];
    if (state.src.slice(linePos, lineMax).trim() === '$$') {
      found = true;
      break;
    }
    nextLine++;
  }
  if (!found) return false;
  if (silent) return true;
  const content = state.getLines(startLine + 1, nextLine, state.tShift[startLine], false).replace(/\n$/, '');
  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.content = content;
  token.map = [startLine, nextLine + 1];
  state.line = nextLine + 1;
  return true;
});

parser.renderer.rules.math_block = (tokens, index) => {
  const escaped = parser.utils.escapeHtml(tokens[index].content);
  return `<div class="markdown-math"><pre><code>${escaped}</code></pre></div>\n`;
};

const defaultFence = parser.renderer.rules.fence;
parser.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const info = (token.info || '').trim().split(/\s+/)[0].toLowerCase();
  if (info === 'mermaid') {
    const escaped = parser.utils.escapeHtml(token.content);
    return `<div class="document-mermaid"><div class="document-mermaid-preview"></div><pre class="document-mermaid-source"><code class="language-mermaid">${escaped}</code></pre></div>\n`;
  }
  return defaultFence ? defaultFence(tokens, index, options, env, renderer) : renderer.renderToken(tokens, index, options);
};

for (const type of ['th_open', 'td_open']) {
  parser.renderer.rules[type] = (tokens, index, options, _env, renderer) => {
    const token = tokens[index];
    const align = /^text-align:(left|center|right)$/.exec(token.attrGet('style') || '')?.[1];
    if (align) token.attrSet('align', align);
    return renderer.renderToken(tokens, index, options);
  };
}
const converter = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
  strongDelimiter: '**',
  hr: '---',
}).use(gfm);
converter.addRule('strikethrough', {
  filter: ['del', 's', 'strike'],
  replacement: content => (content ? `~~${content}~~` : ''),
});
converter.addRule('taskListCheckbox', {
  filter: node => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox',
  replacement: (_content, node) => (node.checked || node.hasAttribute('checked') ? '[x] ' : '[ ] '),
});
const editableTokens = new Set(['paragraph_open', 'heading_open', 'bullet_list_open', 'ordered_list_open',
  'table_open', 'blockquote_open', 'fence', 'code_block', 'math_block']);

export const imageType = name => ({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
})[extension(name)];

export const imageFolder = id => 'almanac-images-' + id;
export const localImage = src => Boolean(src && imageType(src) && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(src));
export const embeddedImage = src => /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i.test(src || '');

export { imageDestination } from './image-reference.js';

export function imageReferences(text, accept = localImage) {
  return [...new Set([...markdownFragment(parser.render(text)).querySelectorAll('img')]
    .map(node => node.getAttribute('src')).filter(accept))];
}

function fragment(html) {
  return DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['a', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'hr', 'i', 'img', 'input', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
    ALLOWED_ATTR: ['alt', 'href', 'src', 'start', 'title', 'align', 'type', 'checked', 'disabled', 'class'],
    ALLOW_DATA_ATTR: false,
  });
}

export function markdownFragment(html) {
  return fragment(html);
}

// Smart punctuation from macOS can turn the dashes in a table's
// delimiter row into Unicode characters. Leave prose and code untouched.
function tableSeparators(text, expand) {
  const lines = text.split('\n');
  const candidates = [];
  const dashes = /[–—−‐‑‒－]/;
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index];
    if (!dashes.test(line) || !line.includes('|') || !lines[index - 1].includes('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|');
    if (cells.every(cell => /^:?[–—−‐‑‒－-]+:?$/.test(cell.trim()))) candidates.push(index);
  }
  if (!candidates.length) return text;
  const code = parser.parse(text, {}).filter(token => ['fence', 'code_block'].includes(token.type));
  for (const index of candidates) {
    if (code.some(token => token.map && index >= token.map[0] && index < token.map[1])) continue;
    lines[index] = lines[index].replace(/[–—−‐‑‒－]+/g, run => expand ? '-'.repeat(Math.max(run.length, 3)) : '-'.repeat(run.length));
  }
  return lines.join('\n');
}

export function clipboardMarkdown(value) {
  const text = tableSeparators(value.replace(/\r\n?/g, '\n'), true);
  const tokens = parser.parse(text, {});
  const blocks = tokens.some(token => !['paragraph_open', 'paragraph_close', 'inline'].includes(token.type));
  const inline = tokens.some(token => token.children?.some(child => !['text', 'softbreak'].includes(child.type)));
  return blocks || inline ? { text, blocks: blocks || text.includes('\n') } : undefined;
}

export function recoverPastedMarkdown(text) {
  // The old rich-text paste serializes each clipboard line separately and
  // escapes heading markers and emphasis. Require both signatures before
  // proposing a repair, so ordinary escaped Markdown keeps its meaning.
  if (!/^\s*\\#{1,6} /.test(text) ||
      !/^ {0,3}\|[^\n]*\|[ \t]*\n(?:[ \t]*\n)+ {0,3}\|[| :–—−‐‑‒－-]+\|[ \t]*$/m.test(text)) return undefined;
  const restored = text
    .replace(/\n(?:[ \t]*\n){3,}/g, '\n\n')
    .replace(/(^ {0,3}\|[^\n]*\|)[ \t]*\n(?:[ \t]*\n)+(?= {0,3}\|)/gm, '$1\n')
    .replace(/\\([\\*+\-=`~#>\[\]_])/g, '$1')
    .replace(/^(\s*\d+)\\\. /gm, '$1. ')
    .replace(/(^|\n\n)[—―](?=\n\n|$)/g, '$1---');
  return tableSeparators(restored, true);
}

export function renderMarkdown(text) {
  return markdownFragment(parser.render(tableSeparators(text, false)));
}

export function typedBlockMarkdown(value) {
  const text = value.replaceAll('\u00a0', ' ').trimEnd();
  const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*\n/.exec(text);
  if (fence) {
    const closing = text.trimEnd().split('\n').at(-1).trim();
    if (closing.length < fence[1].length || closing !== fence[1][0].repeat(closing.length)) return null;
  } else if (/^ {0,3}\$\$\n/.test(text)) {
    const closing = text.trimEnd().split('\n').at(-1).trim();
    if (closing !== '$$') return null;
  } else if (/^ {0,3}([-*_])(?:\s*\1){2,}$/.test(text)) {
    const blocks = markdownBlocks(text);
    return blocks.length === 1 && blocks[0].html.startsWith('<hr') ? text : null;
  } else if (!/^(?: {0,3}(?:#{1,6}\s+\S|>\s*\S|(?:[-+*]|\d+[.)])\s+\S)|\s*\|[^\n]+\n)/.test(text)) return null;
  if (text.trimStart().startsWith('|') && !text.endsWith('|')) return null;
  const blocks = markdownBlocks(text);
  return blocks.length === 1 && (blocks[0].editable || blocks[0].mermaid) && !blocks[0].html.startsWith('<p>') ? text : null;
}

export function renderTypedInline(text) {
  if (!/[*_~`\[\]]/.test(text)) return null;
  const result = markdownFragment(parser.renderInline(text.replaceAll('\u00a0', ' ')));
  const terminal = /([*_])\1*$/.exec(text);
  const formatted = result.lastElementChild;
  if (terminal && formatted && formatted.previousSibling?.nodeType === 3 &&
      formatted.previousSibling.textContent.endsWith(terminal[1])) {
    // Two opening stars with a single closing star are the middle of typing bold.
    return null;
  }
  return result.querySelector('em,strong,s,del,code,a,img') ? result : null;
}

export function markdownBlocks(text) {
  const env = {};
  const tokens = parser.parse(tableSeparators(text, false), env);
  const lines = text.split('\n');
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1) + line.length + 1);
  const blocks = [];
  for (let i = 0; i < tokens.length;) {
    const first = tokens[i];
    let end = i + 1;
    if (first.nesting === 1) {
      while (end < tokens.length && !(tokens[end].level === first.level && tokens[end].nesting === -1)) end++;
      end++;
    }
    if (first.map) {
      const mermaid = first.type === 'fence' && (first.info || '').trim().split(/\s+/)[0].toLowerCase() === 'mermaid';
      blocks.push({
        from: offsets[first.map[0]],
        to: Math.min(text.length, offsets[first.map[1]] - 1),
        html: parser.renderer.render(tokens.slice(i, end), parser.options, env),
        editable: !mermaid && editableTokens.has(first.type),
        table: first.type === 'table_open',
        mermaid,
      });
    }
    i = end;
  }
  return blocks;
}

converter.addRule('managedImage', {
  filter: node => node.nodeName === 'IMG' && Boolean(node.dataset.originalSrc),
  replacement: (_content, node) => {
    const title = node.getAttribute('title');
    const alt = node.alt.replace(/[\[\]\\]/g, '\\$&');
    return '![' + alt + '](<' + node.dataset.originalSrc.replaceAll('>', '%3E') + '>' +
      (title ? ' "' + title.replace(/["\\]/g, '\\$&') + '"' : '') + ')';
  },
});

export function blockMarkdown(element, original = '') {
  if (element.querySelector(':scope > .document-mermaid')) {
    if (original) return original;
    const mermaidCode = element.querySelector('.document-mermaid-source > code')?.textContent?.replaceAll('\r\n', '\n').replace(/\n$/, '') ?? '';
    return '```mermaid\n' + mermaidCode + '\n```';
  }
  const math = element.querySelector(':scope > .markdown-math > pre > code');
  if (math) {
    const body = (math.innerText ?? math.textContent ?? '').replaceAll('\r\n', '\n').replace(/\n$/, '');
    return '$$\n' + body + '\n$$';
  }
  const code = element.querySelector(':scope > pre > code');
  const opening = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(original);
  if (code && opening) {
    const body = code.innerText.replaceAll('\r\n', '\n').replace(/\n$/, '');
    const longest = body.split('\n').reduce((length, line) =>
      Math.max(length, line.trimStart().match(opening[1][0] === '`' ? /^`+/ : /^~+/)?.[0].length || 0), 0);
    const marker = opening[1][0].repeat(Math.max(opening[1].length, longest + 1));
    return marker + opening[2] + '\n' + body + '\n' + marker;
  }
  const table = element.querySelector(':scope > table');
  if (!table) return converter.turndown(element);
  const rows = [...table.rows];
  const serialize = row => '| ' + [...row.cells].map(cell => converter.turndown(cell)
    .replace(/(?<!\\)\|/g, '\\|').replace(/ *\n+ */g, '<br>')).join(' | ') + ' |';
  const alignments = [...rows[0].cells].map(cell => ({
    left: ':---', center: ':---:', right: '---:',
  })[cell.getAttribute('align')] || '---');
  return [serialize(rows[0]), '| ' + alignments.join(' | ') + ' |', ...rows.slice(1).map(serialize)].join('\n');
}

export function markdownWithImage(text, offset, src) {
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  if (/[^\n]$/.test(before) && /^[^\n]/.test(after)) {
    const image = '![原型截图](' + src + ')';
    return { text: before + image + after, caret: offset + image.length };
  }
  const leading = before ? (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') : '';
  const trailing = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const insertion = leading + '![原型截图](' + src + ')' + trailing;
  return { text: before + insertion + after, caret: offset + insertion.length };
}

// Markdown-it supplies source lines for both ATX and Setext headings.
export function documentHeadings(text) {
  const tokens = parser.parse(text, {});
  const headings = [], parents = [];
  let offset = 0, line = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'heading_open') continue;
    while (line < token.map[0]) {
      offset = text.indexOf('\n', offset) + 1;
      line++;
    }
    const level = Number(token.tag[1]);
    const inline = tokens[i + 1];
    const title = inline.children.map(child => {
      if (child.type === 'softbreak' || child.type === 'hardbreak') return ' ';
      return child.type === 'html_inline' ? '' : child.content;
    }).join('').trim() || '无标题';
    while (parents.length && parents.at(-1).level >= level) parents.pop();
    const item = { title, level, offset, index: headings.length, children: [] };
    parents.at(-1)?.children.push(item);
    item.root = !parents.length;
    headings.push(item);
    parents.push(item);
  }
  return headings;
}
