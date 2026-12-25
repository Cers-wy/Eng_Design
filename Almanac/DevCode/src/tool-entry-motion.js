const duration = 220;
const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';
const resting = 'translate3d(0, 0, 0)';
const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function captureToolCards(root) {
  const catalog = root?.querySelector('.tool-catalog');
  if (!catalog || matchMedia('(prefers-reduced-motion: reduce)').matches || !catalog.animate) return [];
  const viewport = catalog.getBoundingClientRect();
  const cards = [];
  for (const card of catalog.querySelectorAll('.tool-card')) {
    const rect = card.getBoundingClientRect();
    if (!intersects(rect, viewport)) continue;
    cards.push({ action: card.dataset.action, rect, ghost: card.cloneNode(true) });
    // Only paint a viewportful of moving cards, even for very long catalogs.
    if (cards.length === 12) break;
  }
  return cards;
}

export function animateToolEntry(root, cards) {
  const list = root?.querySelector('.tool-rail-list');
  const page = root?.querySelector('.tool-content');
  if (!list || !page || !cards.length) return undefined;
  const view = list.getBoundingClientRect();
  const destinations = new Map(Array.from(list.querySelectorAll('.tool-card'), card =>
    [card.dataset.action, { card, rect: card.getBoundingClientRect() }]));
  const layer = document.createElement('div');
  layer.className = 'almanac-view tool-card-flight';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  document.body.append(layer);
  const animations = [];
  const obscured = [];
  for (const { action, rect: from, ghost } of cards) {
    const target = destinations.get(action);
    if (!target) continue;
    const { card, rect: to } = target;
    const visible = intersects(to, view);
    const destY = visible ? to.top : Math.max(view.top, Math.min(from.top, view.bottom - from.height));
    const dx = to.left - from.left, dy = destY - from.top;
    if (visible && Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    if (visible) {
      card.setAttribute('data-tool-moving', '');
      obscured.push(card);
    }
    ghost.removeAttribute('data-action');
    ghost.tabIndex = -1;
    Object.assign(ghost.style, { insetInlineStart: from.left + 'px', top: from.top + 'px',
      width: from.width + 'px', height: from.height + 'px' });
    layer.append(ghost);
    animations.push(ghost.animate([{ transform: resting, opacity: 1 },
      { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0)', opacity: visible ? 1 : 0 }],
    { duration, easing, fill: 'both' }));
  }
  animations.push(page.animate([{opacity: .4}, {opacity: 1}], {duration, easing}));
  const restore = () => {
    layer.remove();
    for (const card of obscured) card.removeAttribute('data-tool-moving');
  };
  void Promise.allSettled(animations.map(animation => animation.finished)).then(restore);
  return () => { for (const animation of animations) animation.cancel(); restore(); };
}
