import { button, esc, icon, problemText, say } from './core/ui.js';
import { formatJson } from './work/json-format.js';
import { captureToolCards, animateToolEntry } from './tool-entry-motion.js';

const catalog = [
  { key: 'json', title: 'JSON 格式化', description: '格式化和校验 JSON', glyph: 'terminal', render: renderJsonTool },
];

function renderJsonTool(hasShellHistory) {
  return `
        <section class="tool-content json-workspace" tabindex="-1" aria-labelledby="json-title">
        <header class="json-toolbar">
          ${hasShellHistory ? '' : button('tool-catalog', '返回全部工具', 'left', { plain: true, quiet: true })}
          <h1 id="json-title">JSON 格式化</h1>
          <div class="json-actions">
            ${button('tool-format', '格式化', 'check', { plain: true, quiet: true, text: true, className: 'json-button' })}
            ${button('tool-copy', '复制 JSON', 'copy', { plain: true, quiet: true })}
          </div>
        </header>
        <div class="json-editor"></div>
        <p id="json-status" class="json-status" role="status"></p>
        </section>
  `;
}

export function toolsWorkspace(redraw, { navigateTool,number } = {}) {
  const isMac = navigator.platform.includes('Mac');
  let feedbackTimer;
  let selectedTool;
  let cancelToolEntry;
  let editor;
  let editorModule;
  let savedEditor;
  let mounting;
  let status;
  let notice = { message: '', error: false };

  function suspendEditor() {
    status = undefined;
    if (!editor) return;
    // Retain the draft, undo stack, folds and scroll without retaining the live
    // EditorView, its detached DOM, observers or font/layout measurement tasks.
    savedEditor = { state: editor.state, scrollTo: editor.scrollSnapshot() };
    editor.destroy();
    editor = undefined;
  }

  function feedback(message, error = false) {
    clearTimeout(feedbackTimer);
    notice = { message: error ? message : '', error };
    if (message && !error) {
      const current = status;
      feedbackTimer = setTimeout(() => { current.textContent = ''; }, 1800);
    }
    status.textContent = message;
    status.toggleAttribute('data-error', error);
    if (error) editor.contentDOM.setAttribute('aria-invalid', 'true');
    else editor.contentDOM.removeAttribute('aria-invalid');
  }

  function formatEditor() {
    const text = editor.state.doc.toString();
    try {
      const formatted = formatJson(text);
      if (formatted !== text) {
        editor.dispatch({ changes: { from: 0, to: text.length, insert: formatted }, selection: { anchor: 0 }, scrollIntoView: true });
      }
      feedback('JSON 已格式化');
    } catch (error) {
      let position;
      if (!text.trim()) {
        feedback(problemText(error), true);
        return;
      }
      editorModule.syntaxTree(editor.state).iterate({
        enter(node) {
          if (position === undefined && node.type.isError) position = node.from;
        },
      });
      const line = position === undefined ? undefined : editor.state.doc.lineAt(position);
      feedback(line ? `第 ${line.number} 行，第 ${position - line.from + 1} 列。请检查 JSON 语法。` : problemText(error), true);
    }
  }

  return {
    setToolRoute(key) {
      const next = catalog.some(tool => tool.key === key) ? key : undefined;
      if (next === selectedTool) return;
      cancelToolEntry?.();
      cancelToolEntry = undefined;
      suspendEditor();
      selectedTool = next;
    },
    render() {
      const cards = catalog.map(({ key, title, description, glyph }) =>
        `<button type="button" class="tool-card" title="${esc(number?.(key)||title)}" data-action="tool-open:${esc(key)}"${key === selectedTool ? ' aria-current="true"' : ''}>
          ${icon(glyph)}<span><strong>${esc(title)}</strong><small>${esc(description)}</small></span>
        </button>`).join('');
      if (!selectedTool) return `<section class="tool-catalog" aria-label="工具目录">
        <div class="tool-catalog-grid">${cards}</div>
      </section>`;
      return `<div class="tool-split">
        <nav class="tool-rail" aria-label="工具">
          <div class="tool-rail-list">${cards}</div>
        </nav>
        ${catalog.find(tool => tool.key === selectedTool)?.render(Boolean(navigateTool)) ?? ''}
      </div>`;
    },
    connect(root, restoreEditorFocus) {
      const host = root.querySelector('.json-editor');
      if (!host) return;
      status = root.querySelector('.json-status');
      const controls = [...root.querySelectorAll('.json-actions button')];
      const attach = () => {
        if (!host.isConnected) return;
        if (!editor) {
          editor = editorModule.createJsonEditor({
            host, isMac, formatEditor, onChange: () => feedback(''), saved: savedEditor,
          });
          savedEditor = undefined;
        } else if (editor.dom.parentNode !== host) {
          host.append(editor.dom);
          editor.requestMeasure();
        }
        for (const control of controls) control.disabled = false;
        if (restoreEditorFocus) editor.focus();
        feedback(notice.message, notice.error);
      };
      if (editorModule) attach();
      else {
        for (const control of controls) control.disabled = true;
        host.setAttribute('aria-busy', 'true');
        status.textContent = '正在加载 JSON 编辑器…';
        mounting = import('./json-editor.js').then(module => {
          editorModule = module;
          attach();
        }).catch(error => {
          if (host.isConnected) status.textContent = problemText(error);
        }).finally(() => host.removeAttribute('aria-busy'));
      }
    },
    async action(key, value, origin) {
      if (key === 'tool-open' && catalog.some(tool => tool.key === value)) {
        if (selectedTool !== value) {
          const root = origin.closest('.json-canvas, .content');
          cancelToolEntry?.();
          const cards = selectedTool ? [] : captureToolCards(root);
          if (navigateTool) navigateTool(value);
          else {
            suspendEditor();
            selectedTool = value;
            redraw();
          }
          const active = root?.querySelector('.tool-rail .tool-card[aria-current="true"]');
          active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          cancelToolEntry = animateToolEntry(root, cards);
          const host = root?.querySelector('.json-editor');
          if (host) {
            if (!editor) await mounting;
            if (host.isConnected && editor?.dom.parentNode === host) editor.focus();
          } else root?.querySelector('.tool-content')?.focus();
        }
        return;
      }
      if (key === 'tool-catalog' && !navigateTool) {
        cancelToolEntry?.();
        const doc = origin.ownerDocument;
        const previous = selectedTool;
        suspendEditor();
        selectedTool = undefined;
        redraw();
        [...doc.querySelectorAll('.tool-catalog .tool-card')].find(card => card.dataset.action === 'tool-open:' + previous)?.focus();
        return;
      }
      if (!editor) return;
      if (key === 'tool-format') formatEditor();
      if (key === 'tool-copy') {
        const text = editor.state.doc.toString();
        if (!text) return;
        await navigator.clipboard.writeText(text);
        say('已复制 JSON');
      }
    },
  };
}
