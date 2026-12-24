import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { dialogButton, esc, openModal } from './core/ui.js';
import sampleStyles from './styles/inspiration-samples.css?inline';

const markdown = new MarkdownIt({ html: false, breaks: true }).disable(['link', 'image', 'autolink']);
export function analysisView(text) {
  return { markdown: text, html: `<article class="inspiration-analysis"><section>${markdown.render(text) || '<p>暂无设计解析</p>'}</section></article>` };
}

// Custom markup never runs in the application document.
export function previewFrame(html, title, lazy = false) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', '');
  frame.setAttribute('title', title);
  frame.className = 'inspiration-frame';
  if (lazy) frame.loading = 'lazy';
  const safe = DOMPurify.sanitize('<div>' + html + '</div>', {
    FORBID_TAGS: ['meta', 'base', 'iframe', 'object', 'embed', 'form', 'link', 'script', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'target', 'action', 'formaction', 'autofocus'],
  });
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
    <style>*{box-sizing:border-box}body{margin:0;background:white}button,input,select,textarea{font:inherit}${sampleStyles}</style><body class="td-example">${safe}</body>`;
  return frame;
}

export function editInspiration(sample, save, analysisOnly = false) {
  const item = sample || { kind: '页面' };
  const fields = analysisOnly ? '' : `
    <div class="inspiration-meta">
      <label>名称<input name="title" maxlength="120" required autofocus value="${esc(item.title)}" placeholder="输入灵感名称"></label>
      <label>类型<select name="kind">${['页面','组件'].map(k => `<option ${item.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    </div>
    <label>简介<input name="description" maxlength="500" value="${esc(item.description)}" placeholder="简述设计特点"></label>
    <div class="inspiration-switch" role="group" aria-label="编辑区域">
      <button type="button" data-action="html" aria-pressed="true">预览内容</button>
      <button type="button" data-action="analysis" aria-pressed="false">设计解析</button>
      <button type="button" data-action="preview-draft" aria-pressed="false">预览</button>
    </div>
    <div data-pane="html"><textarea name="html" aria-label="预览内容（HTML / CSS）" spellcheck="false" placeholder="输入 HTML 和 CSS，例如 &lt;button&gt;确认&lt;/button&gt;">${esc(item.html)}</textarea>
      <small>支持静态 HTML 和 CSS。${sample?.render ? '修改 HTML 后将停用内置演示交互。' : '预览不执行脚本。'}</small></div>
    <div data-pane="preview-draft" hidden></div>`;
  function switchPane(form, key) {
    for (const tab of form.querySelectorAll('.inspiration-switch button'))
      tab.setAttribute('aria-pressed', String(tab.dataset.action === key));
    for (const pane of form.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== key;
    const preview = form.querySelector('[data-pane="preview-draft"]');
    if (key === 'preview-draft') preview.replaceChildren(previewFrame(form.elements.html.value, '草稿预览'));
    else preview.replaceChildren();
  }
  return openModal(analysisOnly ? '编辑设计解析' : sample ? '编辑灵感' : '新建灵感',
    `<div class="inspiration-editor">${fields}
    <div data-pane="analysis" ${analysisOnly ? '' : 'hidden'}><textarea aria-label="设计解析（Markdown）" name="analysis" ${analysisOnly ? 'autofocus' : ''} placeholder="记录布局、配色、尺寸和交互规则">${esc(item.analysis)}</textarea>
    <small>支持 Markdown 格式。</small></div></div>`, {
      wide: true, closeLabel: '取消',
      actions: dialogButton('submit-modal','保存',{primary:true}),
      onAction(action, form) { switchPane(form, action); },
      async onSubmit(form, close) {
        if (!analysisOnly && !form.elements.html.value.trim()) {
          switchPane(form, 'html');
          form.elements.html.focus();
          throw new Error('请填写预览内容');
        }
        const data = Object.fromEntries(new FormData(form));
        if (sample) {
          for (const key of Object.keys(data)) if (data[key] === sample[key]) delete data[key];
          if (!Object.keys(data).length) return close();
          Object.assign(data, { id:sample.id, revision:sample.revision });
        }
        await save(sample ? 'update_inspiration' : 'create_inspiration', data);
        close();
      },
    });
}
