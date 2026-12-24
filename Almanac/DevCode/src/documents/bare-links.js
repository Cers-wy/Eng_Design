import MarkdownIt from 'markdown-it';

const linkify = new MarkdownIt().linkify.set({ fuzzyLink: true });
const skip = 'a,code,pre,script,style,[data-type="a"],[data-type="img"],[data-type="html-inline"],[data-type="html-block"],[data-type="link-ref-defs-block"],.vditor-ir__marker,.vditor-ir__preview,.language-math,.language-mermaid,[data-md-url]';
export const hasBareLink = value => /https?:\/\/|www\.|@/i.test(value);

// Let Lute parse Markdown first. Generic spans keep a bare URL editable and
// transparent to IR serialization, unlike Lute's generated [url](url) nodes.
export function decorateBareLinks(root, reading = false) {
  const doc = root.ownerDocument;
  function visit(parent) {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 1) {
        if (!node.matches(skip)) visit(node);
        continue;
      }
      if (node.nodeType !== 3 || !hasBareLink(node.data)) continue;
      const text = node.data;
      let offset = 0;
      for (const match of linkify.match(text) || []) {
        if (!/^(?:https?:\/\/|www\.)/i.test(match.raw) && match.schema !== 'mailto:') continue;
        if (match.index > offset) parent.insertBefore(doc.createTextNode(text.slice(offset, match.index)), node);
        const link = doc.createElement(reading ? 'a' : 'span');
        link.setAttribute(reading ? 'href' : 'data-md-url', match.url);
        link.textContent = match.raw;
        parent.insertBefore(link, node);
        offset = match.lastIndex;
      }
      if (offset) node.data = text.slice(offset);
    }
  }
  visit(root);
}
