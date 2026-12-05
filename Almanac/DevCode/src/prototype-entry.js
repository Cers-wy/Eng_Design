import '../../index/styles.css';
import prototype from '../../index/index.html?raw';
import { native } from './core/api.js';

const source = new DOMParser().parseFromString(prototype, 'text/html');
document.body.append(...[...source.body.childNodes].filter(node => node.nodeName !== 'SCRIPT'));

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
