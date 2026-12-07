import { call, native } from './core/api.js';
import { button, dialogButton, esc, field, icon, openModal, problemText, say } from './core/ui.js';
import { formatJson } from './work/json-format.js';
import { captureToolCards, animateToolEntry } from './tool-entry-motion.js';

const catalog = [
  { key: 'json', title: 'JSON 格式化', description: '格式化和校验 JSON', glyph: 'terminal', render: renderJsonTool },
];

const toolButton = (action, label, glyph, options = {}) =>
  button(action, label, glyph, { plain: true, quiet: true, text: true, className: 'json-button', ...options });

function decodeJson(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('无法读取文本，请使用 UTF-8 编码的 JSON');
  }
}

function renderJsonTool(hasShellHistory) {
  return `
        <section class="tool-content json-workspace" tabindex="-1" aria-labelledby="json-title">
        <header class="json-toolbar">
          ${hasShellHistory ? '' : button('tool-catalog', '返回全部工具', 'left', { plain: true, quiet: true })}
          <h1 id="json-title">${icon('terminal')}<span>JSON 格式化</span></h1>
          <div class="json-actions">
            ${toolButton('tool-import', '导入', 'upload')}
            ${toolButton('tool-url', 'URL', 'link', { popup: 'dialog' })}
            ${toolButton('tool-history', '历史', 'time', { popup: 'dialog' })}
            ${toolButton('tool-format', '格式化', 'check')}
            ${button('tool-copy', '复制 JSON', 'copy', { plain: true, quiet: true })}
          </div>
          <input type="file" class="json-file" accept=".json,.txt,application/json,text/plain" hidden>
        </header>
        <div class="json-editor"></div>
        <p id="json-status" class="json-status" role="status"></p>
        </section>
  `;
}

// Keep document editing unrestricted, but bound the strings retained in JSON history.
const JSON_HISTORY_LIMIT = 20;
const JSON_HISTORY_MAX_CHARS = 2 * 1024 * 1024;

export function toolsWorkspace(redraw, { navigateTool } = {}) {
  const recent = [];
  const isMac = navigator.platform.includes('Mac');
  const shortcut = (isMac ? '⌘ Enter' : 'Ctrl + Enter') + ' 格式化';
  let selectedTool;
  let cancelToolEntry;
  let editor;
  let editorModule;
  let savedEditor;
  let mounting;
  let status;
  let editorGeneration = 0;
  let notice = { message: shortcut, error: false };

  function suspendEditor() {
    editorGeneration++;
    status = undefined;
    if (!editor) return;
    // Retain the draft, undo stack, folds and scroll without retaining the live
    // EditorView, its detached DOM, observers or font/layout measurement tasks.
    savedEditor = { state: editor.state, scrollTo: editor.scrollSnapshot() };
    editor.destroy();
    editor = undefined;
  }

  function feedback(message, error = false) {
    notice = { message, error };
    status.textContent = message;
    status.toggleAttribute('data-error', error);
    if (error) editor.contentDOM.setAttribute('aria-invalid', 'true');
    else editor.contentDOM.removeAttribute('aria-invalid');
  }

  function setText(text, message, remember = true) {
    if (text !== editor.state.doc.toString()) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text }, selection: { anchor: 0 }, scrollIntoView: true });
    }
    if (remember && text.length <= JSON_HISTORY_MAX_CHARS) {
      const found = recent.findIndex(entry => entry.text === text);
      if (found !== -1) recent.splice(found, 1);
      recent.unshift({ text, date: new Date() });
      let chars = 0;
      for (let index = 0; index < recent.length; index++) {
        chars += recent[index].text.length;
        if (index >= JSON_HISTORY_LIMIT || chars > JSON_HISTORY_MAX_CHARS) {
          recent.splice(index);
          break;
        }
      }
    }
    feedback(message);
  }

  function formatEditor() {
    const text = editor.state.doc.toString();
    try {
      setText(formatJson(text), 'JSON 已格式化');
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

  function showHistory(origin) {
    openModal('JSON 历史', recent.length ? `<div class="json-history">${recent.map(({ text, date }, index) =>
      `<button class="json-history-item" type="button" data-action="use-json:${index}">
        <code>${esc(text.slice(0, 240))}</code><time>${esc(date.toLocaleString())}</time></button>`).join('')}</div>` :
      '<p class="muted">暂无历史记录</p>', {
      origin,
      closeLabel: '关闭',
      actions: recent.length ? dialogButton('clear-json-history', '清空历史', { danger: true }) : '',
      onAction(key, _form, close) {
        if (key === 'clear-json-history') recent.length = 0;
        else if (key.startsWith('use-json:')) {
          const entry = recent[Number(key.slice('use-json:'.length))];
          if (!entry) return;
          setText(entry.text, '已载入历史记录', false);
        }
        close();
      },
    });
  }

  function importUrl(origin) {
    const modal = openModal('从 URL 导入 JSON', field('JSON 地址', 'url', '', 'url', 'required autofocus placeholder="https://…"'), {
      origin,
      compact: true,
      closeLabel: '取消',
      actions: dialogButton('submit-modal', '导入', { primary: true }),
      async onSubmit(form, close) {
        const url = new URL(form.elements.url.value.trim());
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
          throw new Error('请输入不带用户名或密码的 HTTP 或 HTTPS 地址');
        }
        const generation = editorGeneration;
        modal.status('正在读取 JSON…');
        try {
          let data;
          if (native) data = await call('fetch_json', { url: url.href });
          else {
            const signal = AbortSignal.any([modal.signal, AbortSignal.timeout(20000)]);
            const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal });
            if (!response.ok) throw new Error('URL 返回 HTTP ' + response.status);
            data = await response.arrayBuffer();
          }
          if (modal.signal.aborted || generation !== editorGeneration || !editor) return;
          const text = decodeJson(native ? new Uint8Array(data) : data);
          setText(formatJson(text), '已从 URL 导入 JSON');
          close();
        } catch (error) {
          if (modal.signal.aborted || generation !== editorGeneration) return;
          if (error instanceof TypeError) throw new Error('无法读取 URL，请检查地址与网络连接');
          if (error.name === 'TimeoutError') throw new Error('URL 请求超时，请重试');
          throw error;
        } finally {
          modal.status('');
        }
      },
    });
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
        `<button type="button" class="tool-card" data-action="tool-open:${esc(key)}"${key === selectedTool ? ' aria-current="true"' : ''}>
          ${icon(glyph)}<span><strong>${esc(title)}</strong><small>${esc(description)}</small></span>
        </button>`).join('');
      if (!selectedTool) return `<section class="tool-catalog" aria-label="拓展工具目录">
        <div class="tool-catalog-grid">${cards}</div>
      </section>`;
      return `<div class="tool-split">
        <nav class="tool-rail" aria-label="拓展工具">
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
            host, isMac, formatEditor, onChange: () => feedback(shortcut, false), saved: savedEditor,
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
      root.querySelector('.json-file').addEventListener('change', async event => {
        const input = event.target;
        const file = input.files[0];
        input.value = '';
        if (!file) return;
        if (!editor) return;
        const generation = editorGeneration;
        const before = editor.state.doc;
        try {
          const data = await file.arrayBuffer();
          if (input.isConnected && generation === editorGeneration && editor?.state.doc === before) {
            setText(formatJson(decodeJson(data)), '已导入 ' + file.name);
          }
        } catch (error) {
          if (input.isConnected && generation === editorGeneration && editor) feedback(problemText(error), true);
        }
      });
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
      if (key === 'tool-import') origin.closest('.json-toolbar').querySelector('.json-file').click();
      if (key === 'tool-url') importUrl(origin);
      if (key === 'tool-history') showHistory(origin);
      if (key === 'tool-copy') {
        const text = editor.state.doc.toString();
        if (!text) return;
        await navigator.clipboard.writeText(text);
        say('已复制 JSON');
      }
    },
  };
}
