// Only loaded in the disposable macOS view. No store, filesystem or Tauri API.
import '../../../index/styles.css';
import '../styles/shell-interaction.css';
import './workspace.css';
import './reading.css';
import './editor-page.css';
import { decodeImage } from './image-transfer.js';
import { rawImage } from './image-reference.js';
import { createLiveMarkdownEditor } from './ir-editor.js';

const container = document.querySelector('.document-editor-host');
const post = (...args) => window.webkit.messageHandlers.documentEditor.postMessage(args);
let editor, revision, reading, sequence = 0;
const requests = new Map();
const images = new Map();
function request(kind, ...args) {
  const id = ++sequence;
  return new Promise(resolve => {
    requests.set(id, resolve);
    post(kind, revision, id, ...args);
  });
}

function resolveImage(path) {
  if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(path) || rawImage(path)) return Promise.resolve(path);
  if (!images.has(path)) {
    const current = revision;
    images.set(path, request('image', path).then(data => {
      if (current !== revision) return null;
      if (!data) return rawImage(path) ? path : null;
      // Blob URLs are local to the child's non-persistent data store.
      return URL.createObjectURL(decodeImage(data));
    }));
  }
  return images.get(path);
}

function upload(file) {
  if (file.size > 32 * 1024 * 1024) {
    post('error', revision, '图片超过 32MB，无法插入');
    return '';
  }
  const current = revision;
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(current === revision ? request('upload', { url: reader.result, name: file.name ?? '' }) : '');
    reader.onerror = () => { post('error', current, '无法读取图片'); resolve(''); };
    reader.readAsDataURL(file);
  });
}

window.receiveDocumentMessage = async ([kind, version, ...args]) => {
  if (kind === 'backdrop') return;
  if (kind === 'palette') {
    document.documentElement.dataset.themePalette = args[0] || 'obsidian';
    return;
  }
  if (kind === 'load') {
    revision = version;
    for (const resolve of requests.values()) resolve(null);
    requests.clear();
    for (const result of images.values()) result.then(url => url && URL.revokeObjectURL(url));
    images.clear();
    const [initialValue, live, preview, light, anchor] = args;
    document.documentElement.classList.toggle('almanac-light', light);
    reading = preview;
    if (editor) editor.setValue(initialValue, live, reading, anchor);
    else editor = createLiveMarkdownEditor(container, {
      initialValue, live, reading, onResolveImage: resolveImage, onUploadImage: upload,
      onHeading: index => post('heading', revision, index),
      onInput: (value, cursor) => post('input', revision, value, cursor ?? null),
      onError: error => post('error', revision, error),
      onOpenLink: href => post('link', revision, href),
      onRendered: () => post('rendered', revision),
    });
    return;
  }
  if (!editor || version !== revision) return;
  try {
    switch (kind) {
      case 'reply':
        requests.get(args[0])?.(args[1]);
        requests.delete(args[0]);
        break;
      case 'flush':
        await editor.flush();
        if (revision !== version) return;
        post('flushed', revision, args[0], editor.getCursor());
        break;
      case 'focus': editor.focus(); break;
      case 'mode': reading = args[1]; editor.setMode(...args); break;
      case 'insert': editor.insertValue(args[0]); break;
      case 'link-image': {
        const [local, remote] = args;
        editor.linkImage(local, remote);
        for (const path of [local, remote]) {
          const result = images.get(path);
          images.delete(path);
          result?.then(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); });
        }
        break;
      }
      case 'jump': editor.jump(args[0]); break;
      case 'theme':
        document.documentElement.classList.toggle('almanac-light', args[0]);
        if (args[1]) document.documentElement.dataset.themePalette = args[1];
        editor.refreshTheme();
        break;
    }
  } catch (error) {
    post('error', revision, error.message);
  }
};

document.addEventListener('contextmenu', event => {
  event.preventDefault();
  if (!reading && !event.ctrlKey) post('menu', revision, event.clientX, event.clientY);
});
document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.isComposing) return;
  const key = event.code === 'Slash' ? '/' : event.key.toLowerCase();
  if (!['s', '/', 'k'].includes(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) post('key', revision, key, event.shiftKey);
}, true);
post('ready');
