import { decodeImage } from './image-transfer.js';
import { call } from '../core/api.js';

const light = () => document.documentElement.classList.contains('almanac-light');

// The workspace owns the draft. A session identifies a native view and a
// revision identifies the document displayed in that view.
export function createIsolatedEditor(container, options) {
  const session = crypto.randomUUID();
  let revision = 1, sequence = 0, ready = false, closed = false, cursor;
  let queue = [], lastLayout, lastBackdrop, transport = Promise.resolve();
  const waiting = new Map();
  const listeners = new AbortController();
  const startup = setTimeout(failed, 10000);

  function native(command, payload = null) {
    const message = JSON.stringify([session, command, payload]);
    transport = transport.then(() => call('editor_message', { message })).catch(failed);
  }
  function send(kind, ...args) {
    if (closed) return;
    const packet = [kind, revision, ...args];
    if (ready) native('send', packet);
    else queue.push(packet);
  }
  function failed() {
    if (closed) return;
    destroy();
    options.onFailure();
  }
  function destroy() {
    if (closed) return;
    closed = true;
    clearTimeout(startup);
    listeners.abort();
    size.disconnect();
    overlays.disconnect();
    if (window.receiveDocumentMessage === receive) delete window.receiveDocumentMessage;
    for (const finish of waiting.values()) finish(false);
    queue = [];
    native('close');
  }

  function layout() {
    if (closed) return;
    const rect = container.getBoundingClientRect();
    const shell = container.closest('#app')?.getBoundingClientRect();
    if (shell) {
      const backdrop = [shell.width, shell.height, shell.left - rect.left, shell.top - rect.top];
      const signature = backdrop.join(',');
      if (signature !== lastBackdrop) {
        lastBackdrop = signature;
        send('backdrop', ...backdrop);
      }
    }
    const modal = document.querySelector('dialog[open]');
    const menu = document.querySelector(':popover-open, .floating-menu');
    const box = [rect.x, rect.y, rect.width, rect.height, !!(modal || menu || container.closest('[inert]')), !!modal];
    // Native even-odd masks would paint the editor back over any overlap.
    // Cut out only the parts of the picker outside the dialog.
    const dialog = modal?.getBoundingClientRect();
    const layers = modal ? [modal, ...document.querySelectorAll(':popover-open')] : document.querySelectorAll(
      '.document-library-toggle, :popover-open, .floating-menu, .floating-tooltip.is-visible');
    for (const layer of layers) {
      const r = layer.getBoundingClientRect();
      if (r.right <= rect.left || r.left >= rect.right || r.bottom <= rect.top || r.top >= rect.bottom) continue;
      if (!dialog || layer === modal) {
        box.push(r.left - rect.left, r.top - rect.top, r.width, r.height);
        continue;
      }
      const band = (left, top, right, bottom) => {
        if (right > left && bottom > top) box.push(left - rect.left, top - rect.top, right - left, bottom - top);
      };
      band(r.left, r.top, r.right, Math.min(r.bottom, dialog.top));
      band(r.left, Math.max(r.top, dialog.bottom), r.right, r.bottom);
      const top = Math.max(r.top, dialog.top), bottom = Math.min(r.bottom, dialog.bottom);
      band(r.left, top, Math.min(r.right, dialog.left), bottom);
      band(Math.max(r.left, dialog.right), top, r.right, bottom);
    }
    const signature = JSON.stringify(box);
    if (signature === lastLayout) return;
    lastLayout = signature;
    native('layout', box);
  }

  async function image(kind, id, data, version) {
    let result = null;
    try {
      if (kind === 'image') {
        result = await options.onImageData(data);
      } else {
        const { url, name } = data;
        if (typeof url !== 'string' || typeof name !== 'string') throw Error('无效的图片');
        const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,/i.exec(url);
        if (!match || url.length > 45 * 1024 * 1024) throw Error('无效的图片');
        const blob = decodeImage(url);
        result = await options.onUploadImage(name ? new File([blob], name, { type: blob.type }) : blob);
      }
    } catch (error) {
      if (version === revision && !closed) options.onError(error.message);
    }
    if (version === revision) send('reply', id, result);
  }

  function receive([token, [kind, version, value, extra]]) {
    if (token !== session || closed) return;
    if (kind === 'failed') return failed();
    if (kind === 'ready') {
      if (ready) return;
      clearTimeout(startup);
      ready = true;
      for (const packet of queue) native('send', packet);
      queue = [];
      return;
    }
    if (version !== revision) return;
    switch (kind) {
      case 'heading': options.onHeading?.(value); break;
      case 'input': options.onInput(value, extra ?? undefined); break;
      case 'flushed':
        cursor = extra;
        waiting.get(value)?.(true);
        break;
      case 'error': options.onError(value); break;
      case 'link': options.onOpenLink(value); break;
      case 'image':
      case 'upload': void image(kind, value, extra, version); break;
      case 'menu': {
        const { x, y } = container.getBoundingClientRect();
        options.onMenu({ x: x + value, y: y + extra });
        break;
      }
      case 'key':
        container.dispatchEvent(new KeyboardEvent('keydown', {
          key: value, shiftKey: extra, metaKey: true, bubbles: true, cancelable: true,
        }));
        break;
    }
  }

  function flush() {
    if (closed) return Promise.resolve(false);
    const id = ++sequence;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        options.onError('编辑器未响应，已暂停切换，请重试');
        waiting.get(id)?.(false);
      }, 12000);
      waiting.set(id, ok => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(ok);
      });
      send('flush', id);
    });
  }

  window.receiveDocumentMessage = receive;
  native('open');
  const size = new ResizeObserver(layout);
  size.observe(container);
  const overlays = new MutationObserver(layout);
  overlays.observe(document.body, { childList: true });
  overlays.observe(container.closest('.document-workspace'), { attributes: true, attributeFilter: ['inert'] });
  const tooltip = document.querySelector('.floating-tooltip');
  if (tooltip) overlays.observe(tooltip, { attributes: true, attributeFilter: ['class', 'style'] });
  const modal = document.querySelector('dialog');
  if (modal) {
    size.observe(modal);
    overlays.observe(modal, { childList: true, attributes: true, attributeFilter: ['open'] });
  }
  window.addEventListener('pagehide', destroy, { signal: listeners.signal });
  document.addEventListener('toggle', layout, { capture: true, signal: listeners.signal });
  window.addEventListener('resize', layout, { signal: listeners.signal });
  layout();
  send('load', options.initialValue, options.live, options.reading, light());
  return {
    flush, destroy, requestMeasure: layout,
    focus() { layout(); send('focus'); },
    getCursor: () => cursor,
    insertValue: value => send('insert', value),
    linkImage: (local, remote) => send('link-image', local, remote),
    jump: anchor => send('jump', anchor),
    refreshTheme: () => send('theme', light()),
    setMode: (live, reading) => send('mode', live, reading),
    setValue(text, live, reading, anchor) {
      for (const finish of waiting.values()) finish(false);
      revision++;
      cursor = undefined;
      send('load', text, live, reading, light(), anchor);
    },
  };
}
