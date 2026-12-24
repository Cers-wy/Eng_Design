export function markdownTarget(raw) {
  const href = raw.trim();
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return { url: href };
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) throw new Error('不支持此链接协议');
  const hash = href.indexOf('#');
  try {
    const path = decodeURIComponent((hash < 0 ? href : href.slice(0, hash)).split('?')[0]);
    const anchor = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1));
    return { name: path.split(/[/\\]/).at(-1), anchor };
  } catch {
    throw new Error('链接地址格式无效');
  }
}

export function followAnchor(pane, anchor) {
  if (!anchor) { pane.scrollTop = 0; return; }
  const exact = pane.querySelector('#' + CSS.escape(anchor) + ',#' + CSS.escape('user-content-' + anchor));
  const slug = value => value.normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').trim().replace(/[\s-]+/g, '-');
  const normalizedAnchor = slug(anchor);
  const target = exact || (normalizedAnchor && [...pane.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(h =>
    slug(h.innerText) === normalizedAnchor ||
    slug(h.id.replace(/^(ir-|user-content-)/, '').replace(/_\d+$/, '')) === normalizedAnchor));
  if (!target) throw new Error('未找到文档中的锚点');
  target.scrollIntoView({ block: 'start' });
}

export function bindMarkdownLinks(container, open, signal) {
  const options = { capture: true, signal };
  const selector = 'a[href], [data-md-url], [data-type="a"] .vditor-ir__link, [data-type="a"] .vditor-ir__marker--link';
  let handled;

  function activate(event, link) {
    event.preventDefault();
    event.stopPropagation();
    // A modified press can still be followed by contextmenu and click in WebKit.
    if (handled === link) return;
    const href = link.getAttribute('href') ?? link.getAttribute('data-md-url') ?? link.closest('[data-type="a"]')?.querySelector('.vditor-ir__marker--link')?.textContent;
    if (href) {
      handled = link;
      open(href);
    }
  }

  container.addEventListener('mousedown', event => {
    handled = undefined;
    const link = event.target.closest(selector);
    if (!link || event.button !== 0 || event.altKey) return;
    // Resolve the destination before IR expands the markup or macOS consumes Ctrl-click.
    if (event.metaKey || event.ctrlKey) activate(event, link);
    else if (link.closest('.vditor-ir__link')) event.preventDefault();
  }, options);

  container.addEventListener('contextmenu', event => {
    const link = event.target.closest(selector);
    if (event.ctrlKey && !event.altKey && link) activate(event, link);
  }, options);

  container.addEventListener('click', event => {
    const link = event.target.closest(selector);
    if (!link || event.button !== 0 || (event.altKey && !link.matches('a'))) return;
    if (link.matches('.vditor-ir__marker--link') && !event.metaKey && !event.ctrlKey && !handled) return;
    if (event.detail === 0 && !event.metaKey && !event.ctrlKey) handled = undefined;
    activate(event, link);
    handled = undefined;
  }, options);
}
