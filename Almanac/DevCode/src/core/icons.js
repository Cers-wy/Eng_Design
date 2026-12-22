const assets = import.meta.glob('../icons/*.svg', { eager: true, query: '?raw', import: 'default' });
const glyphs = Object.fromEntries(Object.entries(assets).map(([path, svg]) => [
  path.split('/').at(-1).slice(0, -4),
  svg.replace(/role="img" aria-label="[^"]*"/, 'aria-hidden="true"'),
]));

const aliases = {
  task: 'tasks',
  file: 'invoices',
  sliders: 'column-settings',
  forward: 'open',
  arrow: 'handoff',
  clip: 'attachment',
  week: 'calendar-week',
  day: 'calendar-day',
  plus: 'add',
  check: 'confirm',
  'check-circle': 'complete',
  right: 'chevron-right',
  left: 'chevron-left',
  up: 'chevron-up',
  down: 'chevron-down',
  trash: 'delete',
  picture: 'image',
};

const paths = {
  logo: `<path d="M12 3.2l7.4 4.2v9.2L12 20.8 4.6 16.6V7.4L12 3.2z"/><path d="M12 8.2v7.6M8.4 10.2v5.6M15.6 10.2v5.6" stroke-width="1.3"/>`,
  inspector: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/>`,
  system: `<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M9 21h6m-3-4v4"/>`,
  terminal: `<path d="m5 7 5 5-5 5m8 0h6"/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>`,
  gantt: `<path d="M4 5v14M4 7h8m-3 5h10m-5 5h6"/>`,
  cards: `<rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/>`,
  flag: `<path d="M5 21V4m0 0l6 2-6 3m6-3l6 2-6 3"/>`,
  folder: `<path d="M3 7h7l2 2h9v10H3z"/>`,
  backup: `<path d="M3 7h18v13H3zM3 7l2-3h14l2 3M9 12h6"/>`,
  cloud: `<path d="M6 18a4 4 0 010-8 5.5 5.5 0 0110.6-1.6A3.7 3.7 0 0118 18z"/>`,
  database: `<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>`,
  note: `<path d="M4 4h16v12H8l-4 4V4z"/>`,
  time: `<circle cx="12" cy="13" r="8"/><path d="M12 13v-4M9 2h6M12 21v-1"/>`,
  ruler: `<path d="M4 8h16M4 16h16M8 4v16M16 4v16"/>`,
  text: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h4M7 14h8"/>`,
  layers: `<path d="M12 3l9 5-9 5-9-5 9-5zM3 14l9 5 9-5"/>`,
  bold: `<path d="M7 4h6a4 4 0 0 1 0 8H7m6 0h1a4 4 0 0 1 0 8H7V4"/>`,
  italic: `<path d="M11 4h7M6 20h7m2-16L9 20"/>`,
  underline: `<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>`,
  bullets: `<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>`,
  numbering: `<path d="M10 6h10m-10 6h10m-10 6h10M3 6l2-2v6m-2 4a2 2 0 1 1 3 2l-3 3h4"/>`,
  indent: `<path d="M4 5h16M4 19h16m-8-9h8m-8 4h8M4 9l3 3-3 3"/>`,
  outdent: `<path d="M4 5h16M4 19h16m-8-9h8m-8 4h8M7 9l-3 3 3 3"/>`,
};

// Build a single shared SVG <symbol> sprite so repeated icons render via <use>
// instead of allocating full SVG path/length/DOM trees on every card and row.
const symbols = new Map();
let spriteInstalled = false;

function parseGlyph(raw) {
  const open = raw.match(/<svg\b([^>]*)>/);
  const body = raw.replace(/^[\s\S]*?<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
  const attrs = open ? open[1] : '';
  const viewBox = attrs.match(/\bviewBox="([^"]+)"/)?.[1] || '0 0 24 24';
  const keep = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']
    .map(name => {
      const m = attrs.match(new RegExp(`\\b${name}="([^"]+)"`));
      return m ? `${name}="${m[1]}"` : '';
    }).filter(Boolean).join(' ');
  return { viewBox, keep, body };
}

for (const [id, raw] of Object.entries(glyphs)) symbols.set(id, parseGlyph(raw));
for (const [id, body] of Object.entries(paths)) {
  if (!symbols.has(id)) symbols.set(id, { viewBox: '0 0 24 24', keep: '', body });
}

function ensureSprite() {
  if (spriteInstalled || typeof document === 'undefined' || !document.body) return;
  spriteInstalled = true;
  if (document.getElementById('almanac-icon-sprite')) return;
  const host = document.createElement('div');
  host.innerHTML = `<svg id="almanac-icon-sprite" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"><defs>${
    [...symbols.entries()].map(([id, { viewBox, keep, body }]) =>
      `<symbol id="alm-ico-${id}" viewBox="${viewBox}"${keep ? ' ' + keep : ''}>${body}</symbol>`).join('')
  }</defs></svg>`;
  document.body.prepend(host.firstElementChild);
}

// Small isolated/contained samples need self-contained SVGs. In particular,
// WebKit may fail to paint a cross-container <use> in a scaled artboard.
export function inlineIcon(name, className = '') {
  const key = aliases[name] || name;
  const id = symbols.has(key) ? key : 'about';
  const entry = symbols.get(id);
  const glyph = glyphs[id] || `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${entry.viewBox}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${entry.body}</svg>`;
  return className ? glyph.replace('<svg ', `<svg class="${className}" `) : glyph;
}

export function icon(name, className = '') {
  const key = aliases[name] || name;
  const id = symbols.has(key) ? key : 'about';
  const entry = symbols.get(id);
  if (typeof document !== 'undefined' && document.body) {
    ensureSprite();
    const cls = className ? ` class="${className}"` : '';
    const keep = entry.keep ? ` ${entry.keep}` : '';
    return `<svg${cls} viewBox="${entry.viewBox}"${keep} aria-hidden="true"><use href="#alm-ico-${id}"/></svg>`;
  }
  const glyph = glyphs[id] || `<svg viewBox="${entry.viewBox}" aria-hidden="true">${entry.body}</svg>`;
  return className ? glyph.replace('<svg ', `<svg class="${className}" `) : glyph;
}
