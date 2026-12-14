import '../../index/styles.css';
import './styles/shell-interaction.css';
import prototype from '../../index/index.html?raw';
import './branding.js';
import { native } from './core/api.js';

const source = new DOMParser().parseFromString(prototype, 'text/html');
document.body.append(...[...source.body.childNodes].filter(node => node.nodeName !== 'SCRIPT'));

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a' &&
      event.target instanceof Element &&
      !event.target.closest('input, textarea, [contenteditable]:not([contenteditable="false"]), .document-markdown, .md-reading, .invoice-cell-text')) {
    event.preventDefault();
  }
});

if (native) {
  const platform = navigator.userAgent;
  document.documentElement.classList.toggle('macos-overlay', /Macintosh/.test(platform));
  if (/Windows/.test(platform)) {
    const { bindWindowsCaption } = await import('./windows-caption.js');
    bindWindowsCaption();
  }
  const { bindAlmanac } = await import('./prototype-integration.js');
  window.bindAlmanac = bindAlmanac;
}

await import('../../index/app.js');
delete window.bindAlmanac;
