import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import './styles/windows-caption.css';

export function bindWindowsCaption() {
  const topbar = document.querySelector('.shell-topbar');
  if (!topbar) return;
  const window = getCurrentWebviewWindow();
  const controls = document.createElement('div');
  controls.className = 'windows-caption';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '窗口控制');
  controls.setAttribute('data-tauri-drag-region', 'false');
  controls.innerHTML = `
    <button type="button" data-window-action="close" aria-label="关闭窗口" title="关闭窗口">
      <svg aria-hidden="true" viewBox="0 0 10 10"><path d="m2.5 2.5 5 5m0-5-5 5"/></svg>
    </button>
    <button type="button" data-window-action="minimize" aria-label="最小化" title="最小化">
      <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2.5 5h5"/></svg>
    </button>
    <button type="button" data-window-action="maximize" aria-label="最大化" title="最大化">
      <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2.5 7.5v-5h5zM6 7.5h1.5V6"/></svg>
    </button>`;
  const maximize = controls.querySelector('[data-window-action="maximize"]');
  const root = document.documentElement;
  const report = error => console.error('窗口操作失败', error);
  const refresh = async () => {
    const maximized = await window.isMaximized();
    const label = maximized ? '还原窗口' : '最大化';
    maximize.title = label;
    maximize.setAttribute('aria-label', label);
  };
  let tick;
  // Read the window state at the end of a resize, not for every pointer move.
  globalThis.addEventListener('resize', () => {
    clearTimeout(tick);
    tick = setTimeout(() => void refresh().catch(report), 100);
  }, { passive: true });
  controls.addEventListener('click', event => {
    const button = event.target.closest('[data-window-action]');
    const action = button?.dataset.windowAction;
    if (action === 'close') void window.close().catch(report);
    if (action === 'minimize') void window.minimize().catch(report);
    if (action === 'maximize') void window.toggleMaximize().then(refresh).catch(report);
  });
  topbar.prepend(controls);
  root.classList.add('windows-overlay');
  // During native live resize, the window or WebView2 backing surface can
  // briefly show outside the last composited DOM frame. Paint both to match
  // the workspace, independently of WebView2's default white surface.
  let requestedColor;
  let queuedColor;
  let writingColor = false;
  const flushBackground = async () => {
    writingColor = true;
    while (queuedColor) {
      const color = queuedColor;
      queuedColor = undefined;
      try { await window.setBackgroundColor(color); }
      catch (error) { console.error('同步窗口背景失败', error); }
    }
    writingColor = false;
  };
  const syncBackground = () => {
    const color = getComputedStyle(root).getPropertyValue('--bg-surface').trim();
    if (!/^#[0-9a-f]{6}$/i.test(color) || color === requestedColor) return;
    requestedColor = color;
    queuedColor = color;
    if (!writingColor) void flushBackground();
  };
  new MutationObserver(syncBackground).observe(root, { attributes: true, attributeFilter: ['class'] });
  syncBackground();
  void refresh().catch(report);
}
