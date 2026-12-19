// Internal pointer drag also works when the native webview intercepts file drops.
export function connectGroupDrag(list, move) {
  let cancel;
  list.addEventListener('pointerdown', event => {
    const row = event.target.closest('[data-document-id]');
    if (!row || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return;
    cancel?.();
    const { pointerId, clientX, clientY } = event;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let preview, target, frame, x, y;
    function locate() {
      const folder = document.elementFromPoint(x, y)?.closest('.document-group');
      const valid = folder?.hasAttribute('data-project-target') ||
        (folder?.dataset.depth === '0' && folder.dataset.groupKey !== list.dataset.dragSection);
      const next = valid && list.contains(folder) ? folder : null;
      if (next === target) return;
      target?.classList.remove('is-drop-target');
      target = next;
      target?.classList.add('is-drop-target');
    }
    function scroll() {
      const bounds = list.getBoundingClientRect();
      if (x >= bounds.left && x <= bounds.right) {
        const offset = y < bounds.top + 28 ? -9 : y > bounds.bottom - 28 ? 9 : 0;
        if (offset) { list.scrollTop += offset; locate(); }
      }
      frame = requestAnimationFrame(scroll);
    }
    function stop() {
      listeners.abort();
      cancel = undefined;
      cancelAnimationFrame(frame);
      if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId);
      preview?.remove();
      target?.classList.remove('is-drop-target');
      delete list.dataset.dragSection;
    }
    cancel = stop;
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (!preview) {
        if (Math.hypot(x - clientX, y - clientY) < 5) return;
        list.setPointerCapture(pointerId);
        list.dataset.dragSection = row.closest('[data-depth="0"]').dataset.groupKey;
        preview = document.createElement('div');
        preview.className = 'document-drag-preview';
        preview.textContent = row.textContent.trim();
        document.body.append(preview);
        scroll();
      }
      preview.style.transform = `translate(${x + 12}px,${y + 10}px)`;
      locate();
    }, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      if (preview) { x = e.clientX; y = e.clientY; locate(); }
      stop();
      if (target) {
        const meeting = target.closest('[data-depth="0"]').dataset.groupKey === 'meeting';
        const project = target.hasAttribute('data-project-target') ? target.dataset.projectTarget || null : undefined;
        move(row.dataset.documentId, project, meeting);
      }
    }, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('blur', stop, options);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); }, options);
    list.addEventListener('lostpointercapture', stop, options);
  });
  return () => cancel?.();
}
