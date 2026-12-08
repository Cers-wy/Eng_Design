import defaultIcon from '../src-tauri/icons/icon.png';
import { call } from './core/api.js';
import { button, esc, problemText } from './core/ui.js';

const SIDE = 256;
const MAX_SIZE = 8 * 1024 * 1024;

function makeCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  return canvas;
}

async function formatImage(file) {
  if (!file.size || file.size > MAX_SIZE || !/\.(png|jpe?g|webp)$/i.test(file.name)) {
    throw new Error('请选择不超过 8 MB 的 PNG、JPEG 或 WebP 图片。');
  }
  const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches = (offset, pattern) => pattern.every((byte, i) => prefix[offset + i] === byte);
  const png = matches(0, [137, 80, 78, 71, 13, 10, 26, 10]);
  const jpeg = matches(0, [255, 216, 255]);
  const webp = matches(0, [82, 73, 70, 70]) && matches(8, [87, 69, 66, 80]);
  if (!(png || jpeg || webp)) throw new Error('图片内容不是有效的 PNG、JPEG 或 WebP。');
  let image;
  try { image = await createImageBitmap(file); }
  catch { throw new Error('无法读取这张图片，请试试另一张。'); }
  try {
    if (image.width > 4096 || image.height > 4096) throw new Error('请选择宽和高均不超过 4096 像素的图片。');
    const canvas = makeCanvas();
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const scale = SIDE / Math.max(image.width, image.height);
      const width = image.width * scale, height = image.height * scale;
      ctx.drawImage(image, (SIDE - width) / 2, (SIDE - height) / 2, width, height);
      return { bytes: ctx.getImageData(0, 0, SIDE, SIDE).data, preview: canvas.toDataURL('image/png') };
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally { image.close(); }
}

function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}

export function appearanceIcon() {
  let custom = false, busy = true, shown = defaultIcon, notice = '';
  let hadError = false;

  const statusText = () => notice || (busy ? '正在读取图标…' : custom ? '当前使用自定义图标' : '当前使用默认图标');

  function render() {
    return `<div class="setting-line appearance-app-icon" data-icon-settings>
      <div>
        <b id="appearance-icon-title">应用图标</b>
        <p class="appearance-icon-status" data-icon-status role="status"${hadError ? ' data-error' : ''}>${esc(statusText())}</p>
      </div>
      <div class="appearance-icon-controls" role="group" aria-labelledby="appearance-icon-title" aria-busy="${busy}">
        <img class="appearance-icon-preview" data-icon-preview src="${esc(shown)}" alt="当前应用图标" width="32" height="32">
        ${button('settings-icon-choose', '更换图标', 'folder-open', { text: true, plain: true, className: 'appearance-icon-choose', disabled: busy })}
        ${button('settings-icon-default', '恢复默认', 'reset', { text: true, plain: true, quiet: true, disabled: busy || !custom })}
        <input type="file" data-icon-input accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" hidden>
      </div>
    </div>`;
  }

  function paint() {
    const brand = document.querySelector('.sidebar-brand .brand-logo');
    if (brand) {
      let image = brand.querySelector('img');
      if (!image) {
        image = document.createElement('img');
        image.alt = '';
        brand.replaceChildren(image);
      }
      if (image.getAttribute('src') !== shown) image.src = shown;
    }
    const root = document.querySelector('[data-icon-settings]');
    if (!root) return;
    root.querySelector('.appearance-icon-controls').setAttribute('aria-busy', String(busy));
    root.querySelector('[data-icon-preview]').src = shown;
    root.querySelector('[data-action="settings-icon-choose"]').disabled = busy;
    root.querySelector('[data-action="settings-icon-default"]').disabled = busy || !custom;
    const status = root.querySelector('[data-icon-status]');
    if (status.textContent !== statusText()) status.textContent = statusText();
    status.toggleAttribute('data-error', hadError);
  }

  async function update(file) {
    if (busy || (!file && !custom)) return;
    busy = true; hadError = false; notice = file ? '正在更新图标…' : '正在恢复默认图标…';
    paint();
    try {
      const data = file ? await formatImage(file) : undefined;
      await call('set_app_icon', { rgba: data ? base64(data.bytes) : null });
      shown = data?.preview ?? defaultIcon;
      custom = Boolean(data);
      notice = file ? '图标已更新' : '已恢复默认图标';
    } catch (failure) {
      hadError = true;
      notice = problemText(failure);
    } finally {
      busy = false;
      paint();
    }
  }

  async function load() {
    paint();
    try {
      const data = new Uint8ClampedArray(await call('load_app_icon'));
      if (data.length === SIDE * SIDE * 4) {
        const canvas = makeCanvas();
        try {
          canvas.getContext('2d').putImageData(new ImageData(data, SIDE, SIDE), 0, 0);
          shown = canvas.toDataURL('image/png');
          custom = true;
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
    } catch (failure) {
      notice = '未能读取本地图标，当前使用默认图标。';
      hadError = true;
      console.warn('读取应用图标失败', failure);
    } finally {
      busy = false;
      paint();
    }
  }

  function connect(root) {
    const input = root.querySelector('[data-icon-input]');
    if (!input) return;
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void update(file);
      else root.querySelector('[data-action="settings-icon-choose"]')?.focus({ preventScroll: true });
    });
    paint();
  }

  return {
    render, connect, load,
    choose(origin) { if (!busy) origin.closest('[data-icon-settings]')?.querySelector('[data-icon-input]')?.click(); },
    reset() { return update(); },
  };
}
