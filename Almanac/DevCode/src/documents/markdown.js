import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const parser = new MarkdownIt({ html: true, linkify: false });
for (const type of ['th_open', 'td_open']) {
  parser.renderer.rules[type] = (tokens, index, options, _env, renderer) => {
    const token = tokens[index];
    const align = /^text-align:(left|center|right)$/.exec(token.attrGet('style') || '')?.[1];
    if (align) token.attrSet('align', align);
    return renderer.renderToken(tokens, index, options);
  };
}
const converter = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' }).use(gfm);
const editableTokens = new Set(['paragraph_open', 'heading_open', 'bullet_list_open', 'ordered_list_open',
  'table_open', 'blockquote_open', 'fence', 'code_block']);

export const imageType = name => ({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
})[name.split('.').at(-1)?.toLowerCase()];

export const imageFolder = id => 'almanac-images-' + id;
export const localImage = src => Boolean(src && imageType(src) && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(src));
export const embeddedImage = src => /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i.test(src || '');

export function imageDestination(src) {
  const variants = [src];
  try {
    const decoded = decodeURI(src);
    if (decoded !== src) variants.push(decoded);
  } catch { /* Keep the literal reference when it is not URI-encoded. */ }
  const alternatives = variants.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const prefix = String.raw`(?:!\[[^\]\n]*\]\(\s*<?|^ {0,3}\[[^\]\n]+\]:\s*<?|<img\b[^>]*?\bsrc=["'])`;
  return new RegExp(`(${prefix})(?:${alternatives})(?=[>\\s)"'])`, 'gim');
}

export function imageReferences(text) {
  return [...new Set([...markdownFragment(parser.render(text)).querySelectorAll('img')]
    .map(node => node.getAttribute('src')).filter(localImage))];
}

function fragment(html) {
  return DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['a', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'hr', 'img', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
    ALLOWED_ATTR: ['alt', 'href', 'src', 'start', 'title', 'align'],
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
  } else if (!/^(?: {0,3}(?:#{1,6}\s+\S|>\s*\S|(?:[-+*]|\d+[.)])\s+\S)|\s*\|[^\n]+\n)/.test(text)) return null;
  if (text.trimStart().startsWith('|') && !text.endsWith('|')) return null;
  const blocks = markdownBlocks(text);
  return blocks.length === 1 && blocks[0].editable && !blocks[0].html.startsWith('<p>') ? text : null;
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
      blocks.push({
        from: offsets[first.map[0]],
        to: Math.min(text.length, offsets[first.map[1]] - 1),
        html: parser.renderer.render(tokens.slice(i, end), parser.options, env),
        editable: editableTokens.has(first.type),
        table: first.type === 'table_open',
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
