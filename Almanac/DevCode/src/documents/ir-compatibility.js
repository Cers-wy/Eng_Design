import { strongBoundaries } from './cjk-strong.js';
import { decorateBareLinks, hasBareLink } from './bare-links.js';
import MarkdownIt from 'markdown-it';

const referencesParser = new MarkdownIt();
const inlineMarker = '[data-type="html-inline"]';
const referenceBlock = '[data-type="link-ref-defs-block"]';
const htmlBlock = '[data-type="html-block"]';

function references(markdown) {
  const env = {};
  referencesParser.parse(markdown, env);
  return env.references || {};
}

const escapeHTML = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const markdownTitle = value => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

// Lute stores a reference image's title in the same marker used by inline images,
// but serializes it OUTSIDE the reference. Reference titles belong to definitions.
export function repairReferenceTitles(root, markdown) {
  if (!root.querySelector(referenceBlock)) return;
  const definitions = references(markdown);
  const decoder = root.ownerDocument.createElement('div');
  for (const block of root.querySelectorAll(referenceBlock)) {
    const lines = block.innerHTML.split('\n');
    const repaired = lines.map(line => {
      if (!line.includes(']:')) return line;
      decoder.innerHTML = line;
      const entries = Object.entries(references(decoder.textContent));
      if (entries.length !== 1) return line;
      const [key, definition] = entries[0];
      const original = definitions[key];
      if (!original?.title || definition.title || original.href !== definition.href) return line;
      return line.trimEnd() + ' ' + escapeHTML(markdownTitle(original.title));
    }).join('\n');
    if (repaired !== block.innerHTML) block.innerHTML = repaired;
  }
  for (const image of root.querySelectorAll('[data-type="img"]')) {
    const children = Array.from(image.children);
    const link = children.find(node => node.classList.contains('vditor-ir__marker--link'));
    const label = /^\[([^\]]*)\]$/.exec(link?.textContent || '');
    // Collapsed and shortcut references have no link marker in Lute IR.
    // Inline image destinations, including empty ones, keep parentheses.
    if (!label && (link || children.some(node => node.classList.contains('vditor-ir__marker--paren')))) continue;
    const alt = image.querySelector('img')?.getAttribute('alt') || '';
    const key = referencesParser.utils.normalizeReference(label?.[1] || alt);
    if (!definitions[key]) continue;
    for (const node of children) if (node.classList.contains('vditor-ir__marker--title')) node.remove();
    if (definitions[key].title) image.querySelector('img')?.setAttribute('title', definitions[key].title);
  }
}

// Generic spans are transparent to Lute's IR serializer. Keep the actual tag
// markers intact so the display enhancement does not alter Markdown or undo.
export function decorateInlineHTML(root) {
  const parents = new Set([...root.querySelectorAll(inlineMarker)].map(node => node.parentElement));
  for (const parent of parents) {
    const stack = [], pairs = [];
    for (const node of Array.from(parent.children)) {
      if (!node.matches(inlineMarker)) continue;
      const tag = /^<(\/?)(mark|sub|sup)\s*>$/i.exec(node.textContent.trim());
      if (!tag) continue;
      const kind = tag[2].toLowerCase();
      if (!tag[1]) stack.push({ node, kind });
      else if (stack.at(-1)?.kind === kind) pairs.push({ ...stack.pop(), end: node });
      else stack.length = 0; // Malformed or crossed tags stay as editable markup.
    }
    for (const { node, kind, end } of pairs) {
      if (node.nextSibling === end) continue;
      const existing = node.nextSibling;
      if (existing?.nodeType === 1 && existing.getAttribute('data-md-inline-style') === kind && existing.nextSibling === end) continue;
      const wrapper = root.ownerDocument.createElement('span');
      wrapper.setAttribute('data-md-inline-style', kind);
      parent.insertBefore(wrapper, node.nextSibling);
      while (wrapper.nextSibling && wrapper.nextSibling !== end) wrapper.appendChild(wrapper.nextSibling);
    }
  }
}

// Adapt IR conversions containing inline HTML, references or bare URLs.
// The parser instance is scoped to this editor and disposed with it.
export function installIRCompatibility(lute, root, markdown) {
  const render = lute.Md2VditorIRDOM.bind(lute);
  const spin = lute.SpinVditorIRDOM.bind(lute);
  const serialize = lute.VditorIRDOM2Md.bind(lute);
  const doc = root.ownerDocument;
  const hasReferences = value => /link-ref-defs-block|\]:/.test(value);
  const hasInline = value => value.includes('html-inline') && /&lt;\/?(?:mark|sub|sup)\b/i.test(value);
  function enhance(html, source) {
    if (!hasReferences(html) && !hasInline(html) && !hasBareLink(html)) return html;
    // The inert template prevents a second image/network load while adapting markup.
    const template = doc.createElement('template');
    template.innerHTML = html;
    if (hasReferences(html)) repairReferenceTitles(template.content, source);
    if (hasInline(html)) decorateInlineHTML(template.content);
    if (hasBareLink(html)) decorateBareLinks(template.content);
    return template.innerHTML;
  }
  lute.Md2VditorIRDOM = value => {
    const prepared = strongBoundaries(value);
    return enhance(prepared ? prepared.restore(render(prepared.text)) : render(value), value);
  };
  lute.SpinVditorIRDOM = html => {
    // Reference definitions are appended to the edited block by Vditor before
    // spinning it. Capture those titles before the underlying parser drops them.
    const source = hasReferences(html) ? serialize(html) : '';
    const prepared = strongBoundaries(html, true);
    return enhance(prepared ? prepared.restore(spin(prepared.text)) : spin(html), source);
  };
  const needsRepair = hasBareLink(markdown) || root.querySelector(referenceBlock + ',' + inlineMarker);
  if (needsRepair) {
    repairReferenceTitles(root, markdown);
    decorateInlineHTML(root);
    if (hasBareLink(markdown)) decorateBareLinks(root);
  }
  return Boolean(needsRepair);
}

function foldKind(block) {
  if (!block.matches(htmlBlock)) return '';
  const code = Array.from(block.children).find(node => node.classList.contains('vditor-ir__marker--pre'))?.textContent.trim() || '';
  if (/^<\/details\s*>$/i.test(code)) return 'end';
  if (/^<details(?:\s[^>]*)?>\s*<summary(?:\s[^>]*)?>[\s\S]*<\/summary>$/i.test(code)) return 'start';
  return '';
}

// Do not move Vditor's editable blocks into a different DOM hierarchy. Pair
// existing opening/closing markers and hide only the siblings in a closed fold.
export function refreshFolds(parent) {
  const children = [], stack = [], pairs = [];
  for (let node = parent.firstElementChild; node; node = node.nextElementSibling) children.push(node);
  for (const [index, block] of children.entries()) {
    block.removeAttribute('data-md-fold-start');
    block.removeAttribute('data-md-fold-end');
    block.removeAttribute('data-md-fold-hidden');
    const kind = foldKind(block);
    if (kind === 'start' && block.querySelector('.vditor-ir__preview details > summary')) stack.push(index);
    else if (kind === 'end' && stack.length) pairs.push([stack.pop(), index]);
  }
  if (pairs.length || stack.length) parent.setAttribute('data-md-fold-container', '');
  else parent.removeAttribute('data-md-fold-container');
  for (const [start, end] of pairs) {
    children[start].setAttribute('data-md-fold-start', '');
    children[end].setAttribute('data-md-fold-end', '');
    if (!children[start].querySelector('.vditor-ir__preview details').hasAttribute('open')) {
      for (let index = start + 1; index < end; index++) children[index].setAttribute('data-md-fold-hidden', '');
    }
  }
}

export function refreshAllFolds(root) {
  for (const parent of new Set([...root.querySelectorAll(htmlBlock)].map(node => node.parentElement))) refreshFolds(parent);
}

export function refreshChangedFolds(changes, root) {
  const parents = new Set();
  for (const change of changes) {
    const target = change.target.nodeType === 1 ? change.target : change.target.parentElement;
    const block = target?.closest(htmlBlock);
    if (block) parents.add(block.parentElement);
    if (change.type !== 'childList') continue;
    if (target?.hasAttribute('data-md-fold-container') ||
        [...Array.from(change.addedNodes), ...Array.from(change.removedNodes)].some(node => node.nodeType === 1 && node.matches(htmlBlock))) parents.add(target);
    for (const node of change.addedNodes) {
      if (node.nodeType !== 1) continue;
      for (const child of node.querySelectorAll(htmlBlock)) parents.add(child.parentElement);
    }
  }
  for (const parent of parents) if (parent && root.contains(parent)) refreshFolds(parent);
}

export function toggleFold(event, root) {
  if (event.altKey) return; // Preserve the editor's normal HTML-source interaction.
  const summary = event.target.closest?.('summary');
  const block = summary?.closest('[data-md-fold-start]');
  if (!block || !root.contains(block)) return;
  const details = summary.parentElement;
  if (details.tagName !== 'DETAILS') return;
  event.preventDefault();
  event.stopPropagation();
  if (details.hasAttribute('open')) details.removeAttribute('open');
  else details.setAttribute('open', '');
  refreshFolds(block.parentElement);
}
