import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

// Use the production module (including Vite's bundled icon assets) in a DOM
// without a server, business database, or live application window.
const compilation = await build({
  configFile: false, logLevel: 'silent',
  build: { write: false, minify: false, lib: {
    entry: fileURLToPath(new URL('../src/inspiration.js', import.meta.url)), formats: ['es'],
  } },
});
const code = [compilation].flat()[0].output.find(asset => asset.type === 'chunk').code;
const { inspirationWorkspace } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const require = createRequire(import.meta.url);
const win = require('@mixmark-io/domino').createWindow(
  '<div class="location-bar"><div class="location-left"><span id="location-title"></span></div><div id="view-tabs"></div><div class="location-right"></div></div><div id="main-canvas"></div>',
);
globalThis.document = win.document;
// Supply only the modern DOM primitives missing from the offline DOM library.
const proto = win.Element.prototype;
proto.prepend ??= function(node) { this.insertBefore(node, this.firstChild); };
proto.replaceChildren ??= function(...nodes) {
  this.innerHTML = '';
  for (const node of nodes) this.appendChild(node);
};
proto.scrollTo ??= function() {};
if (!('dataset' in proto)) Object.defineProperty(proto, 'dataset', {
  get() { return new Proxy({}, {
    get: (_, key) => this.getAttribute('data-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase())) ?? undefined,
    set: (_, key, value) => { this.setAttribute('data-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value); return true; },
  }); },
});
const canvas = document.getElementById('main-canvas');
const title = document.getElementById('location-title');
const tabs = document.getElementById('view-tabs');
const click = element => element.dispatchEvent(new win.Event('click', { bubbles: true }));
const input = (element, value) => {
  element.value = value;
  element.dispatchEvent(new win.Event('input', { bubbles: true }));
};
let destination, drawer, copied, notice;
const locationRight = document.querySelector('.location-right');
const workspace = inspirationWorkspace({
  navigate: view => { destination = view; }, title, tabs, locationRight,
  openDrawer(heading, html, options) {
    const panel = document.createElement('section');
    panel.innerHTML = html;
    document.body.appendChild(panel);
    drawer = { heading, panel, options, close() { panel.remove(); drawer = undefined; options.onClose(); } };
    return drawer;
  },
  copyText: async text => { copied = text; },
  notify: message => { notice = message; },
});
const visibleCards = () => [...canvas.querySelectorAll('.inspiration-card')].filter(card => !card.hidden);

test('catalog title, title-bar search, category/search combination and preview routes', () => {
  workspace.mount(canvas, 'overview');
  assert.equal(title.textContent, '灵感');
  const toolbar = document.querySelector('.location-bar .inspiration-lookup');
  assert.ok(toolbar);
  assert.ok(!canvas.querySelector('.inspiration-lookup'));
  assert.equal(visibleCards().length, 8);
  const search = toolbar.querySelector('input');
  click([...canvas.querySelectorAll('.inspiration-filters button')].find(button => button.textContent === '组件'));
  assert.equal(visibleCards().length, 5);
  input(search, '表格');
  assert.equal(visibleCards().length, 1);
  click(visibleCards()[0].querySelector('[data-inspiration-preview]'));
  assert.equal(destination, 'preview:table');
  workspace.mount(canvas, destination);
  assert.equal(title.textContent, '数据表格与分页');
  assert.ok(!document.querySelector('.inspiration-lookup'));
  assert.ok(!canvas.querySelector('.inspiration-grid'));
  assert.ok(!canvas.querySelector('dialog'));
  assert.ok(canvas.querySelector('.inspiration-live-example .td-table'));
  assert.equal(canvas.querySelectorAll('tbody tr').length, 20);
  assert.ok(!document.querySelector('.inspiration-back, .location-left [data-action="nav-back"]'));
  assert.ok(locationRight.querySelector('[data-action="inspiration-analysis"]'));
  click(canvas.querySelector('[data-demo="page"][data-key="2"]'));
  assert.equal(canvas.querySelectorAll('tbody tr').length, 4);
  // A theme or other same-route redraw must not destroy the interactive state.
  workspace.mount(canvas, destination);
  assert.equal(canvas.querySelectorAll('tbody tr').length, 4);
  workspace.mount(canvas, 'overview');
  assert.equal(title.textContent, '灵感');
  assert.equal(visibleCards().length, 1);
  assert.equal(document.querySelector('.inspiration-lookup input').value, '表格');
  click(document.querySelector('.inspiration-lookup button'));
  assert.equal(visibleCards().length, 5);
  workspace.unmount();
  assert.equal(canvas.children.length, 0);
  assert.ok(!document.querySelector('.inspiration-lookup'));
  assert.ok(!document.querySelector('.inspiration-back, [data-action="inspiration-analysis"]'));
});

test('all eight examples mount as independent live previews and dispose on departure', () => {
  for (const id of ['list', 'form', 'detail', 'table', 'search', 'filters', 'lookup', 'confirm']) {
    workspace.mount(canvas, 'preview:' + id);
    const preview = canvas.querySelector('.inspiration-detail');
    assert.equal(preview.dataset.sample, id);
    assert.ok(preview.querySelector('.inspiration-live-example').children.length > 0);
    assert.ok(!preview.querySelector('.inspiration-artboard'));
    workspace.unmount();
    assert.equal(canvas.children.length, 0);
  }
});

function assertPaintableGlyph(svg) {
  assert.ok(svg.querySelector('path,circle,rect,ellipse,line,polyline,polygon'), 'icon must contain a drawable SVG shape');
  assert.ok(svg.getAttribute('viewBox'), 'icon must define a viewBox');
  assert.equal(svg.getAttribute('stroke'), 'currentColor', 'icon stroke must follow the local theme');
  assert.equal(svg.getAttribute('fill'), 'none');
  assert.ok(!svg.querySelector('use'), 'sample icons must not depend on the global sprite across contained artboards');
}

test('catalog thumbnails, search, clear, detail and all eight live examples contain self-contained drawable icons', () => {
  workspace.mount(canvas, 'overview');
  const glyphs = [...document.querySelectorAll('.inspiration-lookup svg, .inspiration-preview svg')];
  assert.ok(glyphs.length >= 20);
  glyphs.forEach(assertPaintableGlyph);
  for (const id of ['list', 'form', 'detail', 'table', 'search', 'filters', 'lookup', 'confirm']) {
    workspace.mount(canvas, 'preview:' + id);
    const analysis = locationRight.querySelector('[data-action="inspiration-analysis"] svg');
    assert.ok(analysis, id + ' missing analysis button glyph');
    assertPaintableGlyph(analysis);
    assert.ok(analysis.classList.contains('ico'), 'outer title-bar icon must use the shell sizing class');
    const icons = [...canvas.querySelectorAll('.td-example svg')];
    if (!['detail', 'filters'].includes(id)) assert.ok(icons.length, id + ' missing sample glyphs');
    icons.forEach(assertPaintableGlyph);
    if (id === 'table') {
      click(canvas.querySelector('[data-demo="page"][data-key="2"]'));
      const dynamicIcons = [...canvas.querySelectorAll('tbody svg')];
      assert.ok(dynamicIcons.length);
      dynamicIcons.forEach(assertPaintableGlyph);
    }
  }
  workspace.unmount();
});

test('calendar popup and month switching keep the navigation icons drawable', () => {
  proto.append ??= function(...nodes) { nodes.forEach(node => this.appendChild(node)); };
  proto.showPopover ??= function() { this.setAttribute('data-test-popover-open', 'true'); };
  proto.getBoundingClientRect ??= function() { return {left: 20, bottom: 40, top: 12, width: 200, height: 160}; };
  globalThis.innerWidth = 1320;
  globalThis.innerHeight = 860;
  workspace.mount(canvas, 'preview:form');
  click(canvas.querySelector('[data-demo="field"][data-key="start"]'));
  let buttons = Array.from(canvas.querySelectorAll('.td-demo-calendar-head button'));
  assert.equal(buttons.length, 2);
  buttons.forEach(button => assertPaintableGlyph(button.querySelector('svg')));
  click(buttons[1]);
  buttons = Array.from(canvas.querySelectorAll('.td-demo-calendar-head button'));
  assert.equal(buttons.length, 2);
  buttons.forEach(button => assertPaintableGlyph(button.querySelector('svg')));
  workspace.unmount();
});

test('all eight samples offer a right-header design analysis with complete copyable Markdown', async () => {
  for (const id of ['list', 'form', 'detail', 'table', 'search', 'filters', 'lookup', 'confirm']) {
    workspace.mount(canvas, 'preview:' + id);
    const trigger = locationRight.querySelector('[data-action="inspiration-analysis"]');
    assert.equal(trigger.getAttribute('aria-label'), '解析');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.ok(!document.querySelector('.location-left button'));
    click(trigger);
    assert.equal(drawer.heading, '设计解析');
    assert.equal(drawer.options.drawer, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(drawer.panel.querySelector('.inspiration-analysis').textContent.includes(title.textContent));
    assert.ok(drawer.panel.querySelectorAll('.inspiration-swatch').length >= 6);
    assert.ok(drawer.options.actions.includes('复制设计解析'));
    await drawer.options.onAction('inspiration-copy-analysis');
    assert.ok(copied.includes(title.textContent));
    for (const section of ['设计风格', '配色', '字体与图标', '布局与尺寸', '交互与状态']) assert.ok(copied.includes('## ' + section));
    assert.ok(copied.includes('#0052D9'));
    assert.ok(copied.includes('px'));
    assert.ok(notice.includes('已复制'));
    click(trigger);
    assert.equal(drawer, undefined);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    click(trigger);
    workspace.mount(canvas, 'overview');
    assert.equal(drawer, undefined);
    assert.ok(!locationRight.querySelector('button'));
  }
  workspace.unmount();
});

test('the real shared nonmodal drawer closes on a click in the preview without changing its route', async () => {
  // Domino has no native dialog/animation implementation. Supply only those
  // browser primitives; the actual openModal outside-click logic is exercised.
  const modal = document.createElement('div');
  modal.id = 'modal';
  modal.show = function() { this.open = true; this.setAttribute('open', ''); };
  modal.close = function() { this.open = false; this.removeAttribute('open'); };
  modal.animate = () => ({ cancel() {}, finished: Promise.resolve() });
  proto.toggleAttribute ??= function(name, flag) {
    const next = flag ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ''); else this.removeAttribute(name);
    return next;
  };
  globalThis.getComputedStyle = () => ({ transform: 'none', opacity: '1' });
  document.body.appendChild(modal);
  const shell = document.createElement('div');
  shell.id = 'app';
  shell.className = 'app-shell';
  document.body.appendChild(shell);
  const actual = inspirationWorkspace({ navigate() {}, title, tabs, locationRight });
  actual.mount(canvas, 'preview:table');
  const trigger = locationRight.querySelector('[data-action="inspiration-analysis"]');
  click(trigger);
  assert.ok(modal.open);
  assert.ok(modal.classList.contains('nonmodal-drawer'));
  const preview = canvas.querySelector('.inspiration-live-example');
  const event = new win.Event('click', { bubbles: true });
  event.composedPath = () => [preview, canvas, document.body, document];
  preview.dispatchEvent(event);
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(!modal.open);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(canvas.querySelector('.inspiration-detail').dataset.sample, 'table');
  actual.unmount();
  modal.remove();
  shell.remove();
});
