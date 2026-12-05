export function connectBoardResize(board, busy, save) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let drag;

  function bounds(handle, column) {
    const width = Math.round(column.getBoundingClientRect().width);
    // Retain the first drag's lower bound so repeated drags cannot collapse a column.
    const minimum = Math.min(width, Number(handle.dataset.minWidth) || Math.ceil(width / 2));
    return { width, minimum };
  }

  function end(commit = false) {
    if (!drag) return;
    const { handle, column, pointer, width, minimum, next } = drag;
    drag = null;
    board.classList.remove('resizing-columns');
    handle.classList.remove('resizing');
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
    if (commit && next !== width) void save(column.dataset.column, next, minimum);
    else column.style.setProperty('--preview-col-width', '');
  }

  function resize(x) {
    const next = Math.max(drag.minimum, Math.round(drag.width + x - drag.start));
    if (next === drag.next) return;
    drag.next = next;
    drag.column.style.setProperty('--preview-col-width', `${next}px`);
  }

  board.addEventListener('pointerdown', event => {
    const handle = event.target.closest('.board-column-resize');
    if (!handle || drag || busy() || event.button !== 0 || !event.isPrimary) return;
    const column = handle.closest('[data-column]');
    const { width, minimum } = bounds(handle, column);
    drag = { handle, column, width, minimum, next: width, pointer: event.pointerId, start: event.clientX };
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('resizing');
    board.classList.add('resizing-columns');
  }, options);
  board.addEventListener('pointermove', event => {
    if (event.pointerId === drag?.pointer) resize(event.clientX);
  }, options);
  board.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.pointer) return;
    resize(event.clientX);
    end(true);
  }, options);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    board.addEventListener(type, event => { if (event.pointerId === drag?.pointer) end(); }, options);
  }
  window.addEventListener('blur', () => end(), options);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      end();
    }
  }, options);
  board.addEventListener('keydown', event => {
    const handle = event.target.closest('.board-column-resize');
    if (!handle || drag || busy() || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const column = handle.closest('[data-column]');
    const { width, minimum } = bounds(handle, column);
    const next = Math.max(minimum, width + (event.key === 'ArrowLeft' ? -8 : 8));
    if (next !== width) void save(column.dataset.column, next, minimum);
  }, options);

  return () => { end(); listeners.abort(); };
}
