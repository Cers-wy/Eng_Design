export function installTooltips() {
  const tooltip = document.createElement('span');
  tooltip.className = 'almanac-tooltip';
  tooltip.popover = 'manual';
  tooltip.setAttribute('role', 'tooltip');
  let anchor;
  let timer;

  function hide() {
    clearTimeout(timer);
    anchor = undefined;
    tooltip.remove();
  }

  function show(control) {
    if (anchor === control) return;
    hide();
    if (!control) return;
    anchor = control;
    timer = setTimeout(() => {
      if (!control.isConnected) return hide();
      tooltip.textContent = control.dataset.tooltip;
      document.body.append(tooltip);
      tooltip.showPopover();
      const rect = control.getBoundingClientRect();
      const width = tooltip.offsetWidth;
      const height = tooltip.offsetHeight;
      const viewport = document.documentElement;
      const left = Math.max(8, Math.min(rect.left + (rect.width - width) / 2, viewport.clientWidth - width - 8));
      const below = rect.bottom + 6;
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${below + height <= viewport.clientHeight - 8 ? below : Math.max(8, rect.top - height - 6)}px`;
    }, 260);
  }

  document.addEventListener('pointerover', event => { if (event.pointerType !== 'touch') show(event.target.closest('[data-tooltip]')); });
  document.addEventListener('pointerout', event => { if (anchor && !anchor.contains(event.relatedTarget)) hide(); });
  document.addEventListener('focusin', event => show(event.target.matches(':focus-visible') ? event.target.closest('[data-tooltip]') : null));
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, { capture: true });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, { capture: true });
  window.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide);
  return hide;
}
