import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { jsonLanguage } from '@codemirror/lang-json';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, HighlightStyle, LanguageDescription, StreamLanguage, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { renderMarkdown } from './markdown.js';

const MAX_MERMAID_CACHE = 8;

// Ultra-light universal code block highlighter (~2KB, zero extra language bundles).
const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'def', 'del', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends',
  'finally', 'fn', 'for', 'from', 'function', 'if', 'impl', 'import', 'in', 'instanceof',
  'interface', 'is', 'lambda', 'let', 'match', 'mut', 'new', 'not', 'or', 'and', 'pass',
  'pub', 'raise', 'return', 'self', 'static', 'struct', 'super', 'switch', 'this', 'throw',
  'trait', 'try', 'type', 'typeof', 'use', 'var', 'void', 'while', 'with', 'yield',
  'select', 'where', 'order', 'by', 'group', 'having', 'limit', 'offset', 'join', 'left',
  'right', 'inner', 'outer', 'on', 'as', 'insert', 'into', 'values', 'update', 'set',
  'create', 'table', 'alter', 'drop', 'index', 'distinct', 'union', 'all', 'desc', 'asc',
  'echo', 'fi', 'then', 'done', 'esac', 'export', 'local', 'npm', 'node', 'git', 'cargo',
]);
const CODE_ATOMS = new Set(['true', 'false', 'null', 'none', 'undefined', 'nan', 'infinity', 'true', 'false']);

const lightCodeLanguage = StreamLanguage.define({
  startState: () => ({ inBlockComment: false }),
  token(stream, state) {
    if (state.inBlockComment) {
      if (stream.match(/.*?\*\//)) { state.inBlockComment = false; return 'comment'; }
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.eatSpace()) return null;
    if (stream.match('//') || stream.match('--') || stream.match('#')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/*')) {
      if (!stream.match(/.*?\*\//)) { state.inBlockComment = true; stream.skipToEnd(); }
      return 'comment';
    }
    const ch = stream.peek();
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = stream.next();
      while (!stream.eol()) {
        const next = stream.next();
        if (next === '\\') stream.next();
        else if (next === quote) break;
      }
      return 'string';
    }
    if (ch === '@' && stream.match(/^@[A-Za-z_]\w*/)) return 'meta';
    if (stream.match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/)) return 'number';
    if (stream.match(/^[A-Za-z_$][\w$]*/)) {
      const word = stream.current();
      const lower = word.toLowerCase();
      if (CODE_KEYWORDS.has(lower)) return 'keyword';
      if (CODE_ATOMS.has(lower)) return 'atom';
      if (stream.peek() === '(') return 'function';
      if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return 'typeName';
      return 'variableName';
    }
    if (stream.match(/^[+\-*/%=!<>&|^~?:]+/)) return 'operator';
    stream.next();
    return null;
  },
});

const lightCodeLanguages = [
  LanguageDescription.of({ name: 'json', alias: ['json', 'jsonc'], support: { language: jsonLanguage } }),
  LanguageDescription.of({
    name: 'code',
    alias: ['js', 'javascript', 'ts', 'typescript', 'jsx', 'tsx', 'py', 'python', 'sql', 'bash', 'sh', 'shell', 'zsh', 'rust', 'rs', 'go', 'java', 'c', 'cpp', 'css', 'html', 'xml', 'yaml', 'yml'],
    support: { language: lightCodeLanguage },
  }),
];
const mermaidCache = new Map();
let mermaidLoader = null;
let mermaidCounter = 0;
let mermaidRenderQueue = Promise.resolve();

let katexLoader = null;
function loadKatex() {
  if (!katexLoader) {
    katexLoader = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => mod.default ?? mod);
  }
  return katexLoader;
}

function isDarkTheme() {
  return typeof document === 'undefined' ? false : !document.documentElement.classList.contains('almanac-light');
}

function loadMermaid() {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then(mod => mod.default ?? mod);
  }
  return mermaidLoader;
}

export function clearMermaidCache() {
  mermaidCache.clear();
  mermaidRenderQueue = Promise.resolve();
  for (const stray of document.querySelectorAll('body > [id^="dmermaid-cm-"], body > [id^="mermaid-cm-"], body > [id^="dmermaid-almanac-"], body > [id^="mermaid-almanac-"]')) {
    stray.remove();
  }
}

function setMermaidCache(key, svg) {
  if (mermaidCache.has(key)) mermaidCache.delete(key);
  mermaidCache.set(key, svg);
  if (mermaidCache.size > MAX_MERMAID_CACHE) {
    const oldest = mermaidCache.keys().next().value;
    mermaidCache.delete(oldest);
  }
}

function caretTouches(state, from, to) {
  const main = state.selection.main;
  if (!main.empty) return false;
  return main.head >= from && main.head <= to;
}

function caretTouchesLine(state, lineFrom, lineTo) {
  const main = state.selection.main;
  if (!main.empty) return false;
  return main.head >= lineFrom && main.head <= lineTo;
}

const themeRefreshEffect = StateEffect.define();
const selectionRefreshEffect = StateEffect.define();

const ALERT_META = {
  note: { icon: 'ℹ', label: '提示' },
  tip: { icon: '✦', label: '技巧' },
  important: { icon: '★', label: '重要' },
  warning: { icon: '▲', label: '警告' },
  caution: { icon: '✕', label: '注意' },
};

class AlertBadgeWidget extends WidgetType {
  constructor(kind) {
    super();
    this.kind = kind;
  }
  eq(other) { return other.kind === this.kind; }
  toDOM() {
    const meta = ALERT_META[this.kind] || ALERT_META.note;
    const span = document.createElement('span');
    span.className = `cm-md-alert-badge cm-md-alert-badge-${this.kind}`;
    span.innerHTML = `<span class="cm-md-alert-icon">${meta.icon}</span><span>${meta.label}</span>`;
    return span;
  }
}

class MathBlockWidget extends WidgetType {
  constructor(formula, from) {
    super();
    this.formula = formula;
    this.from = from;
  }
  eq(other) {
    return other.formula === this.formula && other.from === this.from;
  }
  toDOM(view) {
    const box = document.createElement('div');
    box.className = 'cm-md-math-block';
    box.title = '点击编辑数学公式源码';
    box.addEventListener('mousedown', event => {
      event.preventDefault();
      const targetPos = Math.min(this.from + 3, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(targetPos), scrollIntoView: true });
      view.focus();
    });
    const trimmed = this.formula.trim();
    if (!trimmed) {
      box.textContent = '空公式块（点击编辑）';
      return box;
    }
    box.textContent = trimmed;
    void loadKatex().then(katex => {
      if (box.dataset.destroyed === '1' || !box.isConnected) return;
      try {
        box.innerHTML = katex.renderToString(trimmed, { displayMode: true, throwOnError: false });
      } catch {
        box.textContent = trimmed;
      }
      view.requestMeasure();
    }).catch(() => {});
    return box;
  }
  destroy(dom) {
    dom.dataset.destroyed = '1';
    dom.replaceChildren();
  }
  ignoreEvent() { return true; }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-hr-wrap';
    const hr = document.createElement('hr');
    hr.className = 'cm-md-hr';
    wrap.append(hr);
    return wrap;
  }
}

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-md-bullet';
    span.textContent = '•';
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(checked, from, to) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }
  eq(other) {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }
  toDOM(view) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-md-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? '已完成任务' : '未完成任务');
    input.addEventListener('mousedown', event => {
      event.preventDefault();
      const next = this.checked ? '[ ]' : '[x]';
      view.dispatch({ changes: { from: this.from, to: this.to, insert: next } });
    });
    return input;
  }
  ignoreEvent() { return true; }
}

class CodeHeaderWidget extends WidgetType {
  constructor(language, codeFrom, codeTo) {
    super();
    this.language = language;
    this.codeFrom = codeFrom;
    this.codeTo = codeTo;
  }
  eq(other) {
    return other.language === this.language && other.codeFrom === this.codeFrom && other.codeTo === this.codeTo;
  }
  toDOM(view) {
    const bar = document.createElement('span');
    bar.className = 'cm-md-code-header';
    const lang = document.createElement('span');
    lang.className = 'cm-md-code-lang';
    lang.textContent = this.language || 'text';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cm-md-code-copy';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('mousedown', event => {
      event.preventDefault();
      event.stopPropagation();
      const text = view.state.sliceDoc(this.codeFrom, this.codeTo);
      const lines = text.split('\n');
      const body = lines.length >= 2 ? lines.slice(1, lines.at(-1).trim().startsWith('```') ? -1 : undefined).join('\n') : text;
      void navigator.clipboard?.writeText(body).then(() => {
        copyBtn.textContent = '已复制';
        setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = '复制'; }, 1200);
      }).catch(() => {});
    });
    bar.append(lang, copyBtn);
    return bar;
  }
  ignoreEvent() { return true; }
}

// --- Fast GFM Table Parser & In-Place Editable Widget ---

const HAS_RICH_INLINE_RE = /[*_`[\]~\\]|<(?!br\s*\/?>)/i;

function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const cells = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current);
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current);
  if (trimmed.startsWith('|')) cells.shift();
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop();
  return cells.map(cell => cell.trim());
}

function parseTableAlignment(cell) {
  const s = cell.trim();
  const left = s.startsWith(':');
  const right = s.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return 'none';
}

export function parseGfmTable(raw) {
  const lines = raw.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length < 2) return null;
  const headers = splitTableRow(lines[0]);
  const delimiter = splitTableRow(lines[1]);
  if (!headers?.length || !delimiter?.length) return null;
  const colCount = headers.length;
  const alignments = Array.from({ length: colCount }, (_, i) => parseTableAlignment(delimiter[i] || '---'));
  const rows = [];
  for (let i = 2; i < lines.length; i++) {
    const parsed = splitTableRow(lines[i]);
    if (!parsed) continue;
    rows.push(Array.from({ length: colCount }, (_, c) => parsed[c] ?? ''));
  }
  return { headers, alignments, rows };
}

export function escapeTableCell(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .replace(/\n/g, '<br>')
    .replace(/(^|[^\\])\|/g, '$1\\|')
    .trim();
}

export function serializeGfmTable(model) {
  const alignToken = align => (
    align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---'
  );
  const formatRow = cells => '| ' + cells.map(cell => escapeTableCell(cell) || ' ').join(' | ') + ' |';
  const lines = [
    formatRow(model.headers),
    '| ' + model.alignments.map(alignToken).join(' | ') + ' |',
    ...model.rows.map(formatRow),
  ];
  return lines.join('\n');
}

export function cellMarkdownToEditableText(cellMd) {
  return String(cellMd ?? '').replace(/<br\s*\/?>/gi, '\n');
}

// Fast-path plain text & <br> cells (avoids expensive MarkdownIt + DOMPurify on every cell).
function renderCellContent(cell, cellMd) {
  const trimmed = String(cellMd ?? '').trim();
  if (!trimmed) {
    cell.textContent = '';
    return;
  }
  if (!HAS_RICH_INLINE_RE.test(trimmed)) {
    if (!/<br\s*\/?>/i.test(trimmed)) {
      cell.textContent = trimmed;
      return;
    }
    const parts = trimmed.split(/<br\s*\/?>/gi);
    const frag = document.createDocumentFragment();
    parts.forEach((part, index) => {
      if (index > 0) frag.append(document.createElement('br'));
      frag.append(document.createTextNode(part));
    });
    cell.replaceChildren(frag);
    return;
  }
  cell.replaceChildren();
  const fragment = renderMarkdown(trimmed);
  if (fragment.childElementCount === 1 && fragment.firstElementChild?.tagName === 'P') {
    cell.append(...fragment.firstElementChild.childNodes);
  } else {
    cell.append(fragment);
  }
}

function focusTableCell(view, tableFrom, row, col) {
  requestAnimationFrame(() => {
    const target = view.dom.querySelector(
      `.cm-md-table-widget[data-table-from="${tableFrom}"] [data-row="${row}"][data-col="${col}"]`
    );
    if (!target) return;
    target.focus({ preventScroll: true });
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
}

class TableWidget extends WidgetType {
  constructor(raw, from, to, onOpenLink) {
    super();
    this.raw = raw;
    this.from = from;
    this.to = to;
    this.onOpenLink = onOpenLink;
  }
  eq(other) {
    return other.raw === this.raw && other.from === this.from;
  }
  toDOM(view) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-table-widget';
    wrap.dataset.tableFrom = String(this.from);

    const model = parseGfmTable(this.raw);
    if (!model) {
      wrap.append(renderMarkdown(this.raw));
      return wrap;
    }

    let activeRow = model.rows.length ? 0 : -1;
    let activeCol = 0;
    let commitTimer = null;

    const toolbar = document.createElement('div');
    toolbar.className = 'cm-md-table-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '表格操作');

    const actions = [
      ['row-add', '＋ 行'],
      ['col-add', '＋ 列'],
      ['row-remove', '− 行'],
      ['col-remove', '− 列'],
      ['table-remove', '删除表格'],
    ];
    const buttons = new Map();
    for (const [key, label] of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tableAction = key;
      btn.textContent = label;
      toolbar.append(btn);
      buttons.set(key, btn);
    }

    const updateToolbarState = () => {
      const rowRemove = buttons.get('row-remove');
      const colRemove = buttons.get('col-remove');
      if (rowRemove) rowRemove.disabled = activeRow < 0 || model.rows.length === 0;
      if (colRemove) colRemove.disabled = model.headers.length <= 1;
    };

    const flushCommitInPlace = () => {
      clearTimeout(commitTimer);
      commitTimer = null;
      const nextRaw = serializeGfmTable(model);
      if (nextRaw === this.raw) return;
      const prevTo = this.to;
      this.raw = nextRaw;
      this.to = this.from + nextRaw.length;
      view.dispatch({ changes: { from: this.from, to: prevTo, insert: nextRaw } });
    };

    const scheduleCommitInPlace = () => {
      clearTimeout(commitTimer);
      commitTimer = setTimeout(flushCommitInPlace, 120);
    };

    const commitStructural = (focusRow, focusCol) => {
      clearTimeout(commitTimer);
      commitTimer = null;
      const nextRaw = serializeGfmTable(model);
      const prevTo = this.to;
      view.dispatch({ changes: { from: this.from, to: prevTo, insert: nextRaw } });
      if (focusRow !== undefined && focusCol !== undefined) {
        focusTableCell(view, this.from, focusRow, focusCol);
      }
    };

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');

    // Support Ctrl/Cmd + Left Click on links inside table cells.
    table.addEventListener('mousedown', event => {
      const link = event.target?.closest?.('a[href]');
      if (!link || !(event.ctrlKey || event.metaKey) || event.button !== 0) return;
      const href = link.getAttribute('href')?.trim();
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      this.onOpenLink?.(href);
    });

    const bindCell = (cell, rowIndex, colIndex) => {
      cell.contentEditable = 'true';
      cell.spellcheck = false;
      cell.dataset.row = String(rowIndex);
      cell.dataset.col = String(colIndex);
      const align = model.alignments[colIndex];
      if (align && align !== 'none') cell.style.textAlign = align;

      const readModelValue = () => (
        rowIndex === -1 ? model.headers[colIndex] : model.rows[rowIndex][colIndex]
      );
      const writeModelValue = val => {
        if (rowIndex === -1) model.headers[colIndex] = val;
        else model.rows[rowIndex][colIndex] = val;
      };

      renderCellContent(cell, readModelValue());
      let cellDirty = false;

      cell.addEventListener('focus', () => {
        activeRow = rowIndex;
        activeCol = colIndex;
        cellDirty = false;
        wrap.classList.add('is-editing');
        updateToolbarState();
        // Only swap DOM to raw Markdown if the cell contains rich inline syntax;
        // otherwise keep DOM intact so the browser preserves exact click caret position.
        const rawVal = readModelValue();
        if (HAS_RICH_INLINE_RE.test(rawVal)) {
          cell.textContent = cellMarkdownToEditableText(rawVal);
        }
      });

      const syncCell = (immediate = false) => {
        if (!cellDirty) return;
        writeModelValue(escapeTableCell(cell.innerText));
        if (immediate) {
          cellDirty = false;
          flushCommitInPlace();
        } else {
          scheduleCommitInPlace();
        }
      };

      cell.addEventListener('input', event => {
        cellDirty = true;
        if (event.isComposing) return;
        syncCell(false);
      });

      cell.addEventListener('compositionend', () => {
        cellDirty = true;
        syncCell(false);
      });

      cell.addEventListener('blur', event => {
        if (cellDirty) syncCell(true);
        const val = readModelValue();
        if (HAS_RICH_INLINE_RE.test(val) || /<br\s*\/?>/i.test(val)) {
          renderCellContent(cell, val);
        }
        if (!wrap.contains(event.relatedTarget)) {
          wrap.classList.remove('is-editing');
        }
      });

      cell.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          syncCell(true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          cell.blur();
          view.focus();
          return;
        }
        if (event.key === 'Tab') {
          event.preventDefault();
          const allCells = [...table.querySelectorAll('th, td')];
          const idx = allCells.indexOf(cell);
          const nextIdx = event.shiftKey ? idx - 1 : idx + 1;
          if (nextIdx >= 0 && nextIdx < allCells.length) {
            allCells[nextIdx].focus({ preventScroll: true });
          } else if (!event.shiftKey && nextIdx === allCells.length) {
            syncCell(true);
            model.rows.push(Array(model.headers.length).fill(''));
            commitStructural(model.rows.length - 1, 0);
          }
        }
      });
    };

    const headRow = document.createElement('tr');
    model.headers.forEach((_, colIndex) => {
      const th = document.createElement('th');
      bindCell(th, -1, colIndex);
      headRow.append(th);
    });
    thead.append(headRow);

    model.rows.forEach((rowCells, rowIndex) => {
      const tr = document.createElement('tr');
      rowCells.forEach((_, colIndex) => {
        const td = document.createElement('td');
        bindCell(td, rowIndex, colIndex);
        tr.append(td);
      });
      tbody.append(tr);
    });

    table.append(thead, tbody);

    toolbar.addEventListener('mousedown', event => {
      const btn = event.target.closest('button[data-table-action]');
      if (!btn || btn.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      const action = btn.dataset.tableAction;
      const focusedCell = table.querySelector('th:focus, td:focus');
      if (focusedCell) {
        const r = Number(focusedCell.dataset.row);
        const c = Number(focusedCell.dataset.col);
        const val = escapeTableCell(focusedCell.innerText);
        if (r === -1) model.headers[c] = val;
        else if (model.rows[r]) model.rows[r][c] = val;
      }
      if (action === 'row-add') {
        const insertAt = activeRow < 0 ? 0 : activeRow + 1;
        model.rows.splice(insertAt, 0, Array(model.headers.length).fill(''));
        commitStructural(insertAt, Math.min(activeCol, model.headers.length - 1));
      } else if (action === 'col-add') {
        const insertAt = activeCol + 1;
        model.headers.splice(insertAt, 0, '新列');
        model.alignments.splice(insertAt, 0, 'none');
        for (const r of model.rows) r.splice(insertAt, 0, '');
        commitStructural(activeRow, insertAt);
      } else if (action === 'row-remove') {
        if (activeRow < 0 || model.rows.length === 0) return;
        model.rows.splice(activeRow, 1);
        const nextRow = model.rows.length ? Math.min(activeRow, model.rows.length - 1) : -1;
        commitStructural(nextRow, Math.min(activeCol, model.headers.length - 1));
      } else if (action === 'col-remove') {
        if (model.headers.length <= 1) return;
        model.headers.splice(activeCol, 1);
        model.alignments.splice(activeCol, 1);
        for (const r of model.rows) r.splice(activeCol, 1);
        const nextCol = Math.min(activeCol, model.headers.length - 1);
        commitStructural(activeRow, nextCol);
      } else if (action === 'table-remove') {
        clearTimeout(commitTimer);
        commitTimer = null;
        view.dispatch({ changes: { from: this.from, to: this.to, insert: '' } });
        view.focus();
      }
    });

    updateToolbarState();
    const scroll = document.createElement('div');
    scroll.className = 'cm-md-table-scroll';
    scroll.append(table);
    wrap.append(toolbar, scroll);
    wrap._cleanupTable = () => {
      clearTimeout(commitTimer);
      commitTimer = null;
    };
    return wrap;
  }
  destroy(dom) {
    dom._cleanupTable?.();
    dom._cleanupTable = null;
    dom.replaceChildren();
  }
  ignoreEvent() {
    return true;
  }
}

class MermaidWidget extends WidgetType {
  constructor(code, dark, from) {
    super();
    this.code = code;
    this.dark = dark;
    this.from = from;
  }
  eq(other) {
    return other.code === this.code && other.dark === this.dark && other.from === this.from;
  }
  toDOM(view) {
    const box = document.createElement('div');
    box.className = 'cm-md-mermaid-widget';
    box.title = '点击编辑 Mermaid 图表源码';

    const header = document.createElement('div');
    header.className = 'cm-md-mermaid-bar';
    header.innerHTML = '<span>Mermaid 图表</span><span class="cm-md-mermaid-hint">点击编辑</span>';

    const stage = document.createElement('div');
    stage.className = 'cm-md-mermaid-stage';

    box.append(header, stage);
    box.addEventListener('mousedown', event => {
      event.preventDefault();
      const targetPos = Math.min(this.from + 11, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(targetPos), scrollIntoView: true });
      view.focus();
    });

    const trimmed = this.code.trim();
    if (!trimmed) {
      stage.innerHTML = '<div class="cm-md-mermaid-error">Mermaid 图表为空，点击编写源码</div>';
      return box;
    }

    const cacheKey = `${this.dark ? 'dark' : 'light'}:${trimmed}`;
    const cached = mermaidCache.get(cacheKey);
    if (cached) {
      stage.innerHTML = cached;
      return box;
    }

    stage.innerHTML = '<div class="cm-md-mermaid-loading">渲染图表中…</div>';
    const renderId = `mermaid-cm-${++mermaidCounter}`;
    const dark = this.dark;
    mermaidRenderQueue = mermaidRenderQueue.catch(() => {}).then(async () => {
      if (box.dataset.destroyed === '1') return;
      const mermaid = await loadMermaid();
      if (box.dataset.destroyed === '1') return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: dark ? 'dark' : 'default',
        suppressErrorRendering: true,
        fontFamily: 'inherit',
      });
      const { svg } = await mermaid.render(renderId, trimmed);
      document.getElementById(renderId)?.remove();
      document.getElementById(`d${renderId}`)?.remove();
      setMermaidCache(cacheKey, svg);
      if (box.dataset.destroyed !== '1') {
        stage.innerHTML = svg;
        if (box.isConnected) view.requestMeasure();
      }
    }).catch(error => {
      document.getElementById(renderId)?.remove();
      document.getElementById(`d${renderId}`)?.remove();
      if (box.dataset.destroyed === '1') return;
      const msg = error instanceof Error ? error.message.split('\n')[0] : String(error || '');
      const err = document.createElement('div');
      err.className = 'cm-md-mermaid-error';
      err.textContent = msg ? `Mermaid 语法有误：${msg}（点击修改）` : 'Mermaid 语法有误（点击修改）';
      stage.replaceChildren(err);
      if (box.isConnected) view.requestMeasure();
    });

    return box;
  }
  destroy(dom) {
    dom.dataset.destroyed = '1';
    dom.replaceChildren();
  }
  ignoreEvent() { return true; }
}

class ImageWidget extends WidgetType {
  constructor(alt, src, from, resolveImage) {
    super();
    this.alt = alt;
    this.src = src;
    this.from = from;
    this.resolveImage = resolveImage;
  }
  eq(other) {
    return other.alt === this.alt && other.src === this.src && other.from === this.from;
  }
  toDOM(view) {
    const figure = document.createElement('span');
    figure.className = 'cm-md-image-widget';
    const img = document.createElement('img');
    img.alt = this.alt || '图片';
    img.loading = 'lazy';
    figure.append(img);

    figure.addEventListener('mousedown', event => {
      event.preventDefault();
      const pos = Math.min(this.from, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
      view.focus();
    });

    const resolve = this.resolveImage ? Promise.resolve(this.resolveImage(this.src)) : Promise.resolve(this.src);
    void resolve.then(url => {
      if (!img.isConnected) return;
      if (url) {
        img.onload = () => view.requestMeasure();
        img.src = url;
      } else {
        figure.classList.add('cm-md-image-missing');
        figure.textContent = `[图片不可用: ${this.alt || this.src}]`;
        view.requestMeasure();
      }
    }).catch(() => {
      if (img.isConnected) {
        figure.classList.add('cm-md-image-missing');
        figure.textContent = `[图片加载失败: ${this.alt || this.src}]`;
        view.requestMeasure();
      }
    });

    return figure;
  }
  destroy(dom) {
    const img = dom.querySelector('img');
    if (img) {
      img.onload = null;
      img.onerror = null;
      img.removeAttribute('src');
    }
    dom.replaceChildren();
  }
  ignoreEvent() { return true; }
}

export function collectMathBlocks(doc) {
  const blocks = [];
  let openLine = null;
  for (let ln = 1; ln <= doc.lines; ln++) {
    const line = doc.line(ln);
    const trimmed = line.text.trim();
    if (trimmed === '$$') {
      if (openLine === null) {
        openLine = line;
      } else {
        const formula = doc.sliceString(openLine.to, line.from).trim();
        blocks.push({ from: openLine.from, to: line.to, formula });
        openLine = null;
      }
    } else if (openLine === null && trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
      blocks.push({ from: line.from, to: line.to, formula: trimmed.slice(2, -2).trim() });
    }
  }
  return blocks;
}

// Fast block decoration builder: tracks cursor-sensitive ranges (mermaid/hr/math)
// so normal cursor movement skips full-document syntax tree traversal in O(1).
function buildBlockState(state, onOpenLink) {
  const builder = new RangeSetBuilder();
  const dark = isDarkTheme();
  const pending = [];
  const cursorSensitive = [];
  const codeRanges = [];

  const tree = ensureSyntaxTree(state, state.doc.length, 60) || syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (node.name === 'FencedCode') {
        codeRanges.push([node.from, node.to]);
        const firstLine = state.doc.lineAt(node.from).text.trim();
        const langMatch = /^`{3,}\s*([^\s`]*)/.exec(firstLine);
        const lang = langMatch?.[1]?.toLowerCase() || '';
        if (lang === 'mermaid') {
          const text = state.sliceDoc(node.from, node.to);
          const lines = text.split('\n');
          const hasClosing = lines.length >= 2 && /^`{3,}\s*$/.test(lines.at(-1).trim());
          if (hasClosing) {
            const touched = caretTouches(state, node.from, node.to);
            cursorSensitive.push({ from: node.from, to: node.to, touched });
            if (!touched) {
              const code = lines.slice(1, -1).join('\n');
              pending.push({
                from: node.from,
                to: node.to,
                deco: Decoration.replace({ widget: new MermaidWidget(code, dark, node.from), block: true }),
              });
            }
            return false;
          }
        }
      } else if (node.name === 'Table') {
        const raw = state.sliceDoc(node.from, node.to);
        pending.push({
          from: node.from,
          to: node.to,
          deco: Decoration.replace({ widget: new TableWidget(raw, node.from, node.to, onOpenLink), block: true }),
        });
        return false;
      } else if (node.name === 'HorizontalRule') {
        const touched = caretTouches(state, node.from, node.to);
        cursorSensitive.push({ from: node.from, to: node.to, touched });
        if (!touched) {
          pending.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new HrWidget(), block: true }),
          });
        }
        return false;
      }
    },
  });

  // Display math blocks (`$$ ... $$`), skipping any inside fenced code blocks.
  for (const math of collectMathBlocks(state.doc)) {
    if (codeRanges.some(([cf, ct]) => math.from >= cf && math.to <= ct)) continue;
    const touched = caretTouches(state, math.from, math.to);
    cursorSensitive.push({ from: math.from, to: math.to, touched });
    if (!touched) {
      pending.push({
        from: math.from,
        to: math.to,
        deco: Decoration.replace({ widget: new MathBlockWidget(math.formula, math.from), block: true }),
      });
    }
  }

  pending.sort((a, b) => a.from - b.from || a.to - b.to);
  for (const item of pending) {
    try {
      builder.add(item.from, item.to, item.deco);
    } catch {
      // Skip overlapping block ranges safely.
    }
  }
  return { decorations: builder.finish(), cursorSensitive };
}

export function createBlockWidgetsField(onOpenLink) {
  return StateField.define({
    create(state) {
      return buildBlockState(state, onOpenLink);
    },
    update(value, tr) {
      if (
        tr.docChanged
        || syntaxTree(tr.state) !== syntaxTree(tr.startState)
        || tr.effects.some(e => e.is(themeRefreshEffect))
      ) {
        return buildBlockState(tr.state, onOpenLink);
      }
      if (tr.selection && value.cursorSensitive.length > 0) {
        let changed = false;
        for (const item of value.cursorSensitive) {
          if (caretTouches(tr.state, item.from, item.to) !== item.touched) {
            changed = true;
            break;
          }
        }
        if (changed) return buildBlockState(tr.state, onOpenLink);
      }
      return value;
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  });
}

function createInlinePlugin(resolveImage, isDraggingRef) {
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.activeLines = new Set();
      this.decorations = this.build(view);
    }
    update(update) {
      if (
        update.docChanged
        || update.viewportChanged
        || syntaxTree(update.state) !== syntaxTree(update.startState)
        || update.transactions.some(tr => tr.effects.some(e => e.is(selectionRefreshEffect)))
      ) {
        this.decorations = this.build(update.view);
        return;
      }
      if (update.selectionSet) {
        // Never mutate inline DOM spans while dragging or while holding a range selection.
        if (isDraggingRef.current || !update.state.selection.main.empty) return;
        const { state } = update;
        const headLine = state.doc.lineAt(state.selection.main.head).number;
        const prevHeadLine = update.startState.doc.lineAt(update.startState.selection.main.head).number;
        const wasNonEmpty = !update.startState.selection.main.empty;
        if (headLine !== prevHeadLine || wasNonEmpty || this.activeLines.has(headLine)) {
          this.decorations = this.build(update.view);
        }
      }
    }
    build(view) {
      const { state } = view;
      const items = [];
      const activeLines = new Set();
      const add = (from, to, deco, order = 0) => items.push({ from, to, deco, order });

      for (const { from: viewFrom, to: viewTo } of view.visibleRanges) {
        const tree = ensureSyntaxTree(state, state.doc.length, 60) || syntaxTree(state);
  tree.iterate({
          from: viewFrom,
          to: viewTo,
          enter(node) {
            const { name, from, to } = node;

            if (name === 'Table') return false;

            if (name.startsWith('ATXHeading')) {
              const level = name.slice('ATXHeading'.length);
              const line = state.doc.lineAt(from);
              activeLines.add(line.number);
              add(line.from, line.from, Decoration.line({ class: `cm-md-heading cm-md-h${level}` }), 0);
              if (!caretTouchesLine(state, line.from, line.to)) {
                const match = /^(#{1,6}\s+)/.exec(line.text);
                if (match) {
                  add(line.from, line.from + match[1].length, Decoration.replace({}), 1);
                }
              }
            } else if (name === 'Blockquote') {
              const startLine = state.doc.lineAt(from).number;
              const endLine = state.doc.lineAt(to).number;
              const firstLineObj = state.doc.line(startLine);
              const alertMatch = /^(\s*>\s*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](\s*)/i.exec(firstLineObj.text);
              const alertKind = alertMatch ? alertMatch[2].toLowerCase() : '';
              const alertClass = alertKind ? ` cm-md-alert cm-md-alert-${alertKind}` : '';
              for (let ln = startLine; ln <= endLine; ln++) {
                activeLines.add(ln);
                const line = state.doc.line(ln);
                const extra = ln === startLine ? ' cm-md-quote-first' : '';
                const lastCls = ln === endLine ? ' cm-md-quote-last' : '';
                add(line.from, line.from, Decoration.line({ class: `cm-md-quote${alertClass}${extra}${lastCls}` }), 0);
                if (!caretTouchesLine(state, line.from, line.to)) {
                  if (ln === startLine && alertMatch) {
                    add(line.from, line.from + alertMatch[0].length, Decoration.replace({
                      widget: new AlertBadgeWidget(alertKind),
                    }), 1);
                  } else {
                    const qm = /^(\s*>\s?)/.exec(line.text);
                    if (qm) add(line.from, line.from + qm[1].length, Decoration.replace({}), 1);
                  }
                }
              }
            } else if (name === 'FencedCode') {
              const startLine = state.doc.lineAt(from);
              const endLine = state.doc.lineAt(to);
              const firstTrimmed = startLine.text.trim();
              const langMatch = /^`{3,}\s*([^\s`]*)/.exec(firstTrimmed);
              const lang = langMatch?.[1] || '';
              if (lang.toLowerCase() === 'mermaid' && !caretTouches(state, from, to)) {
                return false;
              }
              const active = caretTouches(state, from, to);
              for (let ln = startLine.number; ln <= endLine.number; ln++) {
                const line = state.doc.line(ln);
                const cls = ['cm-md-codeblock'];
                if (ln === startLine.number) cls.push('cm-md-codeblock-first');
                if (ln === endLine.number) cls.push('cm-md-codeblock-last');
                add(line.from, line.from, Decoration.line({ class: cls.join(' ') }), 0);
              }
              if (!active) {
                add(startLine.from, startLine.to, Decoration.replace({
                  widget: new CodeHeaderWidget(lang, from, to),
                }), 1);
                if (endLine.number > startLine.number && /^`{3,}\s*$/.test(endLine.text.trim())) {
                  add(endLine.from, endLine.to, Decoration.mark({ class: 'cm-md-fence-hidden' }), 1);
                }
              }
            } else if (name === 'ListMark') {
              const line = state.doc.lineAt(from);
              activeLines.add(line.number);
              const raw = state.sliceDoc(from, to);
              if (/^[-*+]$/.test(raw) && !caretTouchesLine(state, line.from, line.to)) {
                const after = state.sliceDoc(to, Math.min(to + 5, line.to));
                if (!/^\s+\[[ xX]\]/.test(after)) {
                  add(from, to, Decoration.replace({ widget: new BulletWidget() }), 1);
                } else {
                  add(from, Math.min(to + 1, line.to), Decoration.replace({}), 1);
                }
              }
            } else if (name === 'TaskMarker') {
              const raw = state.sliceDoc(from, to);
              const checked = raw.toLowerCase() === '[x]';
              add(from, to, Decoration.replace({ widget: new CheckboxWidget(checked, from, to) }), 2);
              if (checked) {
                const line = state.doc.lineAt(from);
                if (to < line.to) add(to, line.to, Decoration.mark({ class: 'cm-md-task-done' }), 3);
              }
            } else if (name === 'StrongEmphasis') {
              activeLines.add(state.doc.lineAt(from).number);
              add(from, to, Decoration.mark({ class: 'cm-md-strong' }), 2);
              if (!caretTouches(state, from, to) && to - from > 4) {
                add(from, from + 2, Decoration.replace({}), 1);
                add(to - 2, to, Decoration.replace({}), 1);
              }
            } else if (name === 'Emphasis') {
              activeLines.add(state.doc.lineAt(from).number);
              add(from, to, Decoration.mark({ class: 'cm-md-em' }), 2);
              if (!caretTouches(state, from, to) && to - from > 2) {
                add(from, from + 1, Decoration.replace({}), 1);
                add(to - 1, to, Decoration.replace({}), 1);
              }
            } else if (name === 'Strikethrough') {
              activeLines.add(state.doc.lineAt(from).number);
              add(from, to, Decoration.mark({ class: 'cm-md-strike' }), 2);
              if (!caretTouches(state, from, to) && to - from > 4) {
                add(from, from + 2, Decoration.replace({}), 1);
                add(to - 2, to, Decoration.replace({}), 1);
              }
            } else if (name === 'InlineCode') {
              activeLines.add(state.doc.lineAt(from).number);
              add(from, to, Decoration.mark({ class: 'cm-md-inline-code' }), 2);
              if (!caretTouches(state, from, to) && to - from > 2) {
                const text = state.sliceDoc(from, to);
                const ticks = /^`+/.exec(text)?.[0].length || 1;
                if (to - from > ticks * 2) {
                  add(from, from + ticks, Decoration.replace({}), 1);
                  add(to - ticks, to, Decoration.replace({}), 1);
                }
              }
            } else if (name === 'Link') {
              activeLines.add(state.doc.lineAt(from).number);
              const text = state.sliceDoc(from, to);
              const match = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(text);
              if (match) {
                const labelStart = from + 1;
                const labelEnd = labelStart + match[1].length;
                add(labelStart, labelEnd, Decoration.mark({
                  class: 'cm-md-link',
                  attributes: { 'data-href': match[2], title: `${match[2]}（Ctrl / Cmd + 点击打开）` },
                }), 2);
                if (!caretTouches(state, from, to)) {
                  add(from, labelStart, Decoration.replace({}), 1);
                  add(labelEnd, to, Decoration.replace({}), 1);
                }
              }
            } else if (name === 'URL') {
              const parentName = node.node.parent?.name;
              if (parentName !== 'Link' && parentName !== 'Image') {
                const href = state.sliceDoc(from, to).trim();
                if (/^(?:https?:|mailto:)/i.test(href)) {
                  add(from, to, Decoration.mark({
                    class: 'cm-md-link',
                    attributes: { 'data-href': href, title: `${href}（Ctrl / Cmd + 点击打开）` },
                  }), 2);
                }
              }
            } else if (name === 'Image') {
              const line = state.doc.lineAt(from);
              activeLines.add(line.number);
              if (!caretTouchesLine(state, line.from, line.to)) {
                const text = state.sliceDoc(from, to);
                const match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(text);
                if (match) {
                  add(from, to, Decoration.replace({
                    widget: new ImageWidget(match[1], match[2], from, resolveImage),
                  }), 1);
                }
              }
            }
          },
        });
      }

      this.activeLines = activeLines;
      items.sort((a, b) => a.from - b.from || a.order - b.order || a.to - b.to);
      const builder = new RangeSetBuilder();
      for (const item of items) {
        try {
          builder.add(item.from, item.to, item.deco);
        } catch {
          // Skip overlapping replacement edge cases cleanly.
        }
      }
      return builder.finish();
    }
  }, {
    decorations: v => v.decorations,
  });
}

const almanacHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword], class: 'cm-tok-keyword' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: 'cm-tok-string' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: 'cm-tok-number' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: 'cm-tok-comment' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'cm-tok-function' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], class: 'cm-tok-type' },
  { tag: [tags.propertyName, tags.attributeName], class: 'cm-tok-property' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], class: 'cm-tok-variable' },
  { tag: [tags.operator, tags.punctuation], class: 'cm-tok-operator' },
  { tag: tags.meta, class: 'cm-tok-meta' },
  { tag: tags.heading, class: 'cm-tok-heading' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]);

function wrapSelection(view, before, after = before) {
  const { state } = view;
  const changes = state.changeByRange(range => {
    const selected = state.sliceDoc(range.from, range.to);
    const text = before + selected + after;
    return {
      changes: { from: range.from, to: range.to, insert: text },
      range: EditorSelection.range(range.from + before.length, range.to + before.length),
    };
  });
  view.dispatch(changes);
  return true;
}

const markdownShortcuts = keymap.of([
  { key: 'Mod-b', run: view => wrapSelection(view, '**') },
  { key: 'Mod-i', run: view => wrapSelection(view, '*') },
  { key: 'Mod-e', run: view => wrapSelection(view, '`') },
]);

function extractLinkAtEvent(event, view) {
  const target = event.target?.closest?.('.cm-md-link, a[href]');
  if (target) {
    return (target.getAttribute('data-href') || target.getAttribute('href') || '').trim();
  }
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos === null) return '';
  const line = view.state.doc.lineAt(pos);
  const offset = pos - line.from;
  const linkRe = /\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)|https?:\/\/[^\s)<>]+/g;
  for (const match of line.text.matchAll(linkRe)) {
    const start = match.index;
    const end = start + match[0].length;
    if (offset >= start && offset <= end) {
      return (match[1] || match[0]).trim();
    }
  }
  return '';
}

export function createLiveMarkdownEditor(container, {
  initialValue = '',
  live = true,
  onInput,
  onCursor,
  onResolveImage,
  onUploadImage,
  onOpenLink,
} = {}) {
  const liveCompartment = new Compartment();
  const isDraggingRef = { current: false };
  const blockWidgetsField = createBlockWidgetsField(onOpenLink);
  const inlinePlugin = createInlinePlugin(onResolveImage, isDraggingRef);
  const liveExtensions = () => (isLive ? [blockWidgetsField, inlinePlugin] : []);

  let isLive = live;
  let suppressInput = false;

  const endDrag = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    // Only refresh inline markers if selection collapsed to a caret;
    // if user selected a text range, keep DOM untouched so Cmd/Ctrl+C works cleanly.
    if (isLive && view.state.selection.main.empty) {
      view.dispatch({ effects: selectionRefreshEffect.of(null) });
    }
  };
  window.addEventListener('mouseup', endDrag, { passive: true });

  const domHandlers = EditorView.domEventHandlers({
    // Handle Ctrl/Cmd + Left Click on mousedown BEFORE CM6 moves the cursor
    // and unfolds the link syntax (and before macOS Ctrl+Click opens contextmenu).
    mousedown(event, view) {
      if ((event.ctrlKey || event.metaKey) && event.button === 0) {
        const href = extractLinkAtEvent(event, view);
        if (href) {
          event.preventDefault();
          event.stopPropagation();
          onOpenLink?.(href);
          return true;
        }
      }
      if (event.button === 0 && !event.target?.closest?.('.cm-md-table-widget, .cm-md-mermaid-widget, .cm-md-math-block')) {
        isDraggingRef.current = true;
      }
      return false;
    },
    paste(event, view) {
      if (!onUploadImage || !event.clipboardData?.files?.length) return false;
      const imageFiles = [...event.clipboardData.files].filter(file => file.type?.startsWith('image/'));
      if (!imageFiles.length) return false;
      event.preventDefault();
      void Promise.all(imageFiles.map(file => onUploadImage(file))).then(srcs => {
        const valid = srcs.filter(Boolean);
        if (!valid.length) return;
        const snippet = '\n' + valid.map(src => `![图片](${src})`).join('\n') + '\n';
        const pos = view.state.selection.main.head;
        view.dispatch({ changes: { from: pos, insert: snippet }, selection: { anchor: pos + snippet.length } });
      });
      return true;
    },
    drop(event, view) {
      if (!onUploadImage || !event.dataTransfer?.files?.length) return false;
      const imageFiles = [...event.dataTransfer.files].filter(file => file.type?.startsWith('image/'));
      if (!imageFiles.length) return false;
      event.preventDefault();
      const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
      void Promise.all(imageFiles.map(file => onUploadImage(file))).then(srcs => {
        const valid = srcs.filter(Boolean);
        if (!valid.length) return;
        const snippet = '\n' + valid.map(src => `![图片](${src})`).join('\n') + '\n';
        view.dispatch({ changes: { from: dropPos, insert: snippet }, selection: { anchor: dropPos + snippet.length } });
      });
      return true;
    },
  });

  function createState(doc, anchor = 0) {
    return EditorState.create({
      doc,
      selection: { anchor: Math.min(anchor, doc.length) },
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          'aria-label': isLive ? '可编辑 Markdown 预览' : 'Markdown 源码编辑器',
          spellcheck: 'false',
        }),
        markdown({ base: markdownLanguage, codeLanguages: lightCodeLanguages }),
        syntaxHighlighting(almanacHighlightStyle),
        markdownShortcuts,
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        liveCompartment.of(liveExtensions()),
        domHandlers,
        EditorView.updateListener.of(update => {
          if (update.selectionSet || update.docChanged) {
            onCursor?.(update.state.selection.main.head);
          }
          if (update.docChanged && !suppressInput) {
            onInput?.(update.state.doc.toString(), update.state.selection.main.head);
          }
        }),
      ],
    });
  }

  const view = new EditorView({
    parent: container,
    state: createState(initialValue, 0),
  });

  return {
    setValue(nextMarkdown, resetHistory = true) {
      const next = nextMarkdown ?? '';
      if (resetHistory) {
        clearMermaidCache();
        suppressInput = true;
        try {
          view.setState(createState(next, 0));
          view.scrollDOM.scrollTo(0, 0);
        } finally {
          suppressInput = false;
        }
        return;
      }
      const current = view.state.doc.toString();
      if (current === next) return;
      suppressInput = true;
      try {
        view.dispatch({ changes: { from: 0, to: current.length, insert: next } });
      } finally {
        suppressInput = false;
      }
    },
    getValue() {
      return view.state.doc.toString();
    },
    getCursor() {
      return view.state.selection.main.head;
    },
    setLiveMode(nextLive) {
      if (isLive === nextLive) return;
      isLive = nextLive;
      view.dispatch({
        effects: liveCompartment.reconfigure(liveExtensions()),
      });
    },
    refreshTheme() {
      clearMermaidCache();
      if (isLive) {
        view.dispatch({ effects: themeRefreshEffect.of(null) });
      }
    },
    insertValue(text) {
      if (!text) return false;
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
      return true;
    },
    focus() {
      view.focus();
    },
    requestMeasure() {
      view.requestMeasure();
    },
    destroy() {
      window.removeEventListener('mouseup', endDrag);
      clearMermaidCache();
      try {
        view.setState(EditorState.create({ doc: '' }));
      } catch {
        // Ignore if view was already torn down.
      }
      view.destroy();
      container.replaceChildren();
    },
  };
}
