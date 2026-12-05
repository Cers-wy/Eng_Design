const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const hover = matchMedia('(hover: hover) and (pointer: fine)');
const easeOut = 'cubic-bezier(.22, 1, .36, 1)';

let navAnimation;

export function moveNavHighlight(side, previous, next) {
  if (!previous || !next || previous === next) return;
  const highlight = side.querySelector('.nav-highlight');
  const start = (navAnimation ? highlight : previous).getBoundingClientRect();
  navAnimation?.cancel();
  if (reducedMotion.matches) return;
  const end = next.getBoundingClientRect();
  const navBounds = side.querySelector('#main-nav').getBoundingClientRect();
  const isVisible = (item, bounds) => !item.closest('#main-nav') ||
    (bounds.top >= navBounds.top && bounds.bottom <= navBounds.bottom);
  if (!isVisible(previous, start) || !isVisible(next, end)) return;

  const bounds = side.getBoundingClientRect();
  const travel = end.top - start.top;
  const stretch = Math.min(Math.abs(travel) * .33, end.height * .7);
  const overshoot = Math.sign(travel) * Math.min(Math.abs(travel) * .14, 6);
  const midLeft = start.left + (end.left - start.left) * .35;
  const midWidth = start.width + (end.width - start.width) * .35;
  const pose = (left, top, width, height) =>
    `translate(${left - bounds.left}px, ${top - bounds.top}px) scale(${width / end.width}, ${height / end.height})`;
  highlight.style.width = `${end.width}px`;
  highlight.style.height = `${end.height}px`;
  highlight.hidden = false;
  const animation = highlight.animate([
    { transform: pose(start.left, start.top, start.width, start.height), offset: 0, easing: easeOut },
    { transform: pose(midLeft, start.top + travel * .24 - (travel < 0 ? stretch : 0), midWidth, end.height + stretch),
      offset: .26, easing: easeOut },
    { transform: pose(end.left, end.top + overshoot, end.width, end.height * .94), offset: .69, easing: easeOut },
    { transform: pose(end.left, end.top, end.width, end.height), offset: 1 },
  ], { duration: 280 });
  navAnimation = animation;
  const cleanup = new AbortController();
  const cancel = () => animation.cancel();
  side.querySelector('#main-nav').addEventListener('scroll', cancel, { signal: cleanup.signal });
  window.addEventListener('resize', cancel, { signal: cleanup.signal });
  reducedMotion.addEventListener('change', cancel, { signal: cleanup.signal });
  const finish = () => {
    cleanup.abort();
    if (navAnimation !== animation) return;
    navAnimation = undefined;
    highlight.hidden = true;
  };
  void animation.finished.then(finish, finish);
}

export function installSpotlights(root) {
  const surface = document.createElement('span');
  surface.className = 'card-light';
  surface.setAttribute('aria-hidden', 'true');
  const glow = surface.appendChild(document.createElement('span'));
  const beam = document.createElement('span');
  beam.className = 'card-beam';
  beam.setAttribute('aria-hidden', 'true');
  let frame = 0;
  let pointer;

  const clear = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    pointer = undefined;
    surface.remove();
    beam.remove();
  };
  const cards = '.work-card, .summary-tile';
  root.addEventListener('pointermove', event => {
    if (!hover.matches || reducedMotion.matches || event.pointerType === 'touch' || event.buttons) return clear();
    const card = event.target.closest(cards);
    if (!card) return clear();
    pointer = { card, x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const { card, x, y } = pointer;
      if (!card.isConnected) return clear();
      const { left, top } = card.getBoundingClientRect();
      glow.style.transform = `translate3d(${x - left}px, ${y - top}px, 0)`;
      if (surface.parentElement !== card) card.append(surface, beam);
    });
  }, { passive: true });
  for (const event of ['pointerleave', 'pointerdown', 'pointercancel', 'scroll']) {
    root.addEventListener(event, clear, { capture: event === 'scroll', passive: true });
  }
  hover.addEventListener('change', clear);
  reducedMotion.addEventListener('change', clear);
}

export function dialogMotion(dialog, origin, slide = false) {
  if (reducedMotion.matches || (!slide && !origin?.isConnected)) return;
  let originFrame = { transform: 'translateX(100%)', opacity: 1 };
  if (!slide) {
    const source = origin.getBoundingClientRect();
    const target = dialog.getBoundingClientRect();
    if (!source.width || !source.height || !target.width || !target.height) return;
    const scale = Math.min(.86, Math.max(.12, source.width / target.width, source.height / target.height));
    const x = source.left + source.width / 2 - (target.left + target.width / 2);
    const y = source.top + source.height / 2 - (target.top + target.height / 2);
    originFrame = { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: .2 };
  }
  const openFrame = { transform: 'translate(0px, 0px) scale(1)', opacity: 1 };
  const opening = dialog.animate([originFrame, openFrame], { duration: 280, easing: easeOut });
  return {
    cancel: () => opening.cancel(),
    close() {
      if (reducedMotion.matches) {
        opening.cancel();
        return;
      }
      const { transform, opacity } = getComputedStyle(dialog);
      opening.cancel();
      return dialog.animate([{ transform, opacity }, originFrame], {
        duration: 220, easing: 'cubic-bezier(.32, .72, 0, 1)', fill: 'forwards',
      });
    },
  };
}
