const labels = { NOTE: '提示', TIP: '技巧', IMPORTANT: '重要', WARNING: '警告', CAUTION: '注意' };
const selector = 'blockquote,td,th';

function decorateQuote(quote, selection) {
  const paragraph = quote.firstElementChild;
  if (!paragraph?.matches('p')) return;
  const existing = paragraph.querySelector(':scope > [data-md-alert-marker]');
  const prefix = existing ?? [...paragraph.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
  const marker = prefix && /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)/i.exec(prefix.textContent);
  if (!marker) {
    quote.removeAttribute('data-md-alert');
    existing?.replaceWith(document.createTextNode(existing.textContent));
    return;
  }
  const kind = marker[1].toUpperCase();
  quote.dataset.mdAlert = kind.toLowerCase();
  if (existing) {
    existing.dataset.mdAlertMarker = labels[kind];
    return;
  }
  if (selection && paragraph.contains(selection.anchorNode)) return;
  const start = marker[0].search(/\S/);
  const token = prefix.splitText(start);
  token.splitText(marker[0].length - start);
  const badge = document.createElement('span');
  badge.dataset.mdAlertMarker = labels[kind];
  token.replaceWith(badge);
  badge.append(token);
}

function decorateCell(cell) {
  for (const node of cell.querySelectorAll('[data-type="html-inline"]')) {
    node.toggleAttribute('data-md-hard-break', /^<br\s*\/?>$/i.test(node.textContent.trim()));
  }
}

function decorate(block, selection) {
  if (block.matches('blockquote')) decorateQuote(block, selection);
  else decorateCell(block);
}

export function decorateMarkdownBlocks(root) {
  for (const block of root.querySelectorAll(selector)) decorate(block);
}

// Inspect only changed blocks; replacing or editing a cell does not re-scan the document.
export function decorateMarkdownChanges(changes, root, selection) {
  const blocks = new Set();
  for (const change of changes) {
    const target = change.target.nodeType === Node.ELEMENT_NODE ? change.target : change.target.parentElement;
    const containing = target?.closest(selector);
    if (containing) blocks.add(containing);
    for (const node of change.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches(selector)) blocks.add(node);
      for (const block of node.querySelectorAll(selector)) blocks.add(block);
    }
  }
  for (const block of blocks) if (root.contains(block)) decorate(block, selection);
}
