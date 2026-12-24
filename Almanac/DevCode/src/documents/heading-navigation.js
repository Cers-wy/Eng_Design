const selector = 'h1,h2,h3,h4,h5,h6';

function visibleHeadings(pane) {
  return [...pane.querySelectorAll(selector)].filter(node => !node.closest('.vditor-ir__preview, pre code, .md-code'));
}

export function trackHeadings(pane, signal, notify) {
  let frame, last;
  function measure() {
    frame = 0;
    const top = pane.getBoundingClientRect().top + 40;
    const nodes = visibleHeadings(pane);
    let index = 0;
    for (const [i, node] of nodes.entries()) {
      if (!node.getClientRects().length) continue;
      if (node.getBoundingClientRect().top > top) break;
      index = i;
    }
    if (index !== last) notify(last = index);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  pane.addEventListener('scroll', schedule, { passive: true, signal });
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  schedule();
}

export function jumpToHeading(pane, { index, offset, title }) {
  if (pane.tagName === 'TEXTAREA') {
    // Measure the wrapped prefix at the same width instead of assuming fixed rows.
    const mirror = pane.cloneNode(false);
    mirror.style.cssText = 'position:absolute;visibility:hidden;height:0;min-height:0;flex:none;';
    mirror.style.width = pane.offsetWidth + 'px';
    mirror.value = pane.value.slice(0, offset) + 'x';
    pane.after(mirror);
    const css = getComputedStyle(mirror);
    const y = mirror.scrollHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom) - parseFloat(css.lineHeight);
    mirror.remove();
    pane.focus({ preventScroll: true });
    pane.setSelectionRange(offset, offset);
    pane.scrollTop = Math.max(0, y);
    return;
  }
  const nodes = visibleHeadings(pane);
  const target = nodes[index] ?? nodes.find(node => node.textContent.trim() === title);
  if (!target) throw Error('未找到对应标题');
  for (let parent = target.parentElement; parent && parent !== pane; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
}
