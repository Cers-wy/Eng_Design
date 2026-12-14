import { releaseCanvas, replacePreview } from './preview.js';
import { call, chooseFiles, extension, fileName, invoiceExtensions, native, readAttachment, readInput, saveBytes } from '../core/api.js';
import { button, checkbox, dialogButton, empty, esc, field, icon, openModal, problemText, select, validateControl } from '../core/ui.js';
import { defaultLayout } from './layout.js';

const storedFile = file => ({ ...file, read: () => readAttachment(file.id) });
const ledgerItem = record => ({
  key: record.id, title: record.fields.title || record.files.find(file => file.original)?.name || '未命名发票', date: record.fields.date,
  original: record.files.filter(file => file.original).map(storedFile)[0],
  attachments: record.files.filter(file => !file.original).map(storedFile),
});
const directItem = path => ({
  key: path, path, title: fileName(path), attachments: [],
  original: { name: fileName(path), read: () => readInput(path) },
});

function settingFields(settings) {
  return `<section class="print-settings">
    <h3>排版设置</h3>
    <div class="print-setting-group">
    ${select('纸张方向', 'direction', settings.direction, [['portrait', '纵向 A4'], ['landscape', '横向 A4']])}
    <fieldset class="capacity"><legend>每页张数</legend>${[1, 2, 3, 4].map(count => {
      const active = (settings.copies ? 2 : settings.perPage) === count;
      const columns = count === 4 ? 2 : settings.direction === 'landscape' ? count : 1;
      return `<label class="layout-choice"><input type="radio" name="perPage" value="${count}" ${active ? 'checked' : ''} ${settings.copies ? 'disabled' : ''}>
        <span class="layout-icon" style="--columns:${columns}">${'<i></i>'.repeat(count)}</span><span>${count} 张</span></label>`;
    }).join('')}</fieldset></div>
    <div class="print-setting-group"><div class="form-grid">${[['top', '上'], ['right', '右'], ['bottom', '下'], ['left', '左']]
      .map(([name, label]) => field(label + '边距（mm）', name, settings[name], 'number', 'required min="0" step="0.1"')).join('')}</div>
    ${checkbox('自动分配票间距', 'autoGap', settings.autoGap)}
    ${field('票间距（mm）', 'gap', settings.gap, 'number', 'min="0" step="0.1"' + (settings.autoGap ? ' disabled' : ' required'))}</div>
    <div class="print-flags">${checkbox('一式两份', 'copies', settings.copies)}
    ${checkbox('显示裁剪线', 'cut', settings.cut || settings.copies, { attrs: settings.copies ? 'disabled' : '' })}
    ${checkbox('包含附件（单独整页）', 'attachments', settings.attachments)}</div>
  </section>`;
}

function ordered(items, order) {
  if (order === 'name') return [...items].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  if (order === 'date') return [...items].sort((a, b) =>
    (a.date || '9999').localeCompare(b.date || '9999') || a.title.localeCompare(b.title, 'zh-CN'));
  return items;
}

export function openPrint(records = []) {
  let items = records.map(ledgerItem);
  const settings = defaultLayout();
  if (records.length === 1) settings.perPage = 1;
  let revision = 0;
  let page = 1;
  let requestedPage = 1;
  let prepared;
  let started = false;
  let dirty = false;
  let timer;
  let stage;
  let controller;

  const modal = openModal('发票合并打印', `<div class="print-grid">
    <section class="print-sources"><div class="section-head"><h3>发票来源</h3>${button('add-inputs', '添加发票文件', 'folder-open')}</div>
      ${select('来源顺序', 'order', settings.order, [['default', '添加顺序'], ['date', '开票日期'], ['name', '文件名称']])}
      <div data-sources></div></section>
    <section class="print-paper"><div class="section-head"><h3>A4 预览</h3><div class="actions">
      ${button('previous', '上一页预览', 'left', { disabled: true })}<span data-pagenum>—</span>${button('next', '下一页预览', 'right', { disabled: true })}
    </div></div><div data-preview class="paper-stage"></div><p data-summary class="muted" role="status"></p></section>
    <div>${settingFields(settings)}</div>
  </div>`, {
    wide: true,
    closeLabel: '关闭',
    actions: dialogButton('save-pdf', '保存合并 PDF', { disabled: true }) +
      dialogButton('system-print', '系统打印', { disabled: true, primary: true }),
    onClose() {
      controller?.abort();
      clearTimeout(timer);
      void prepared?.pdf.destroy().catch(() => {});
      prepared = undefined;
      replacePreview(preview);
      clearStage();
    },
    async onAction(action, _form, _close, trigger) {
      const [type, indexText] = action.split(':');
      const index = Number(indexText);
      if (type === 'add-inputs') {
        const paths = await chooseFiles(invoiceExtensions, true, '选择要合并打印的文件');
        if (!modal.signal.aborted) addPaths(paths);
      } else if (type === 'remove') {
        const keepFocus = document.activeElement === trigger;
        const item = ordered(items, settings.order)[index];
        items = items.filter(value => value !== item);
        updateSources();
        if (keepFocus) {
          const nextControl = actionButton(items.length ? 'remove:' + Math.min(index, items.length - 1) : 'add-inputs');
          nextControl.focus({ preventScroll: true });
        }
        refresh();
      } else if (type === 'up' || type === 'down') {
        const keepFocus = document.activeElement === trigger;
        const next = index + (type === 'up' ? -1 : 1);
        [items[index], items[next]] = [items[next], items[index]];
        updateSources();
        if (keepFocus) {
          const moved = actionButton(type + ':' + next);
          (moved.disabled ? actionButton((type === 'up' ? 'down:' : 'up:') + next) : moved)
            .focus({ preventScroll: true });
        }
        refresh();
      } else if ((type === 'previous' || type === 'next') && isCurrent()) {
        await turnPage(page + (type === 'next' ? 1 : -1));
      } else if (type === 'save-pdf' && isCurrent()) {
        if (await saveBytes(prepared.bytes, 'EngDesign-合并发票.pdf', items.map(item => item.path).filter(Boolean))) modal.status('已保存合并 PDF');
      } else if (type === 'system-print' && isCurrent()) {
        await systemPrint();
      }
    },
    onChange(event) {
      const input = event.target;
      const key = input.name;
      if (!Object.hasOwn(settings, key) || input.type === 'number') return;
      settings[key] = input.type === 'checkbox' ? input.checked : input.value;
      if (key === 'perPage') {
        settings.perPage = Number(input.value);
        settings.direction = settings.perPage === 4 ? 'landscape' : 'portrait';
        const direction = lookup('[name="direction"]');
        direction.value = settings.direction;
        direction.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (key === 'order') updateSources();
      syncSettings();
      refresh();
    },
  });

  if (native) {
    void import('@tauri-apps/api/webview').then(async ({ getCurrentWebview }) => {
      if (modal.signal.aborted) return;
      const forget = await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type !== 'drop' || modal.signal.aborted) return;
        addPaths(payload.paths);
      });
      if (modal.signal.aborted) forget();
      else modal.signal.addEventListener('abort', forget, { once: true });
    }).catch(() => {});
  }

  function addPaths(paths) {
    if (modal.signal.aborted) return;
    const previousCount = items.length;
    const seen = new Set(items.map(item => item.key));
    for (const path of paths) {
      if (!invoiceExtensions.includes(extension(path)) || seen.has(path)) continue;
      seen.add(path);
      items.push(directItem(path));
    }
    if (items.length !== previousCount) {
      updateSources();
      refresh();
    }
  }

  const lookup = selector => modal.form.querySelector(selector);
  const actionButton = key => lookup(`[data-action="${key}"]`);
  const isCurrent = () => prepared?.version === revision;
  const numericFields = [...modal.form.querySelectorAll('.print-settings input[type="number"]')];
  const preview = lookup('[data-preview]');
  const summary = lookup('[data-summary]');
  window.addEventListener('afterprint', clearStage, { signal: modal.signal });
  modal.form.addEventListener('input', ({ target }) => {
    if (!numericFields.includes(target)) return;
    settings[target.name] = target.value;
    refresh();
  }, { signal: modal.signal });

  function syncSettings() {
    for (const radio of modal.form.querySelectorAll('[name="perPage"]')) {
      const count = Number(radio.value);
      const columns = count === 4 ? 2 : settings.direction === 'landscape' ? count : 1;
      radio.checked = count === (settings.copies ? 2 : settings.perPage);
      radio.disabled = settings.copies;
      radio.nextElementSibling.style.setProperty('--columns', columns);
    }
    const gap = lookup('[name="gap"]');
    gap.disabled = settings.autoGap;
    gap.required = !settings.autoGap;
    const cut = lookup('[name="cut"]');
    cut.checked = settings.cut || settings.copies;
    cut.disabled = settings.copies;
  }

  function clearStage() {
    if (stage) { replacePreview(stage); stage.remove(); }
    stage = undefined;
    document.body.classList.remove('printing');
  }

  function controls() {
    actionButton('save-pdf').disabled = !isCurrent();
    actionButton('system-print').disabled = !isCurrent();
    actionButton('previous').disabled = !isCurrent() || page <= 1;
    actionButton('next').disabled = !isCurrent() || page >= prepared.count;
    lookup('[data-pagenum]').textContent = prepared ? `${page} / ${prepared.count}` : '—';
  }

  function showSummary(message, error = false) {
    summary.classList.toggle('inline-error', error);
    if (summary.textContent !== message) summary.textContent = message;
  }

  async function turnPage(number) {
    const current = prepared;
    if (number < 1 || number > current.count) return;
    requestedPage = number;
    try {
      const canvas = await current.renderPage(current.pdf, number);
      if (prepared !== current || !isCurrent() || modal.signal.aborted) {
        releaseCanvas(canvas);
        return;
      }
      page = number;
      replacePreview(preview, canvas);
      controls();
    } catch (error) {
      if (prepared === current && isCurrent() && !modal.signal.aborted) {
        requestedPage = page;
        throw error;
      }
    }
  }

  async function build() {
    if (started || !dirty || modal.signal.aborted || !items.length) return;
    started = true;
    dirty = false;
    const version = revision;
    controller = new AbortController();
    let candidate;
    try {
      const [view, { mergePdf }] = await Promise.all([import('./pdf-view.js'), import('./merge-pdf.js')]);
      const output = await mergePdf(ordered(items, settings.order), { ...settings }, controller.signal);
      if (version !== revision || modal.signal.aborted) return;
      candidate = await view.loadPdf(output.bytes.slice());
      if (version !== revision || modal.signal.aborted) return;
      const number = Math.min(requestedPage, output.count);
      const canvas = await view.renderPage(candidate, number);
      if (version !== revision || modal.signal.aborted) {
        releaseCanvas(canvas);
        return;
      }
      void prepared?.pdf.destroy().catch(() => {});
      prepared = { ...output, version, pdf: candidate, renderPage: view.renderPage };
      candidate = undefined;
      page = requestedPage = number;
      replacePreview(preview, canvas);
      controls();
      showSummary(`${output.tickets} 张发票 · ${output.count} 页 A4`);
    } catch (error) {
      if (version === revision && !modal.signal.aborted) {
        if (!prepared) preview.replaceChildren();
        showSummary(problemText(error), true);
      }
    } finally {
      void candidate?.destroy().catch(() => {});
      started = false;
      if (!timer) void build();
    }
  }

  function updateSources() {
    lookup('[data-sources]').innerHTML = ordered(items, settings.order).map((item, index) => `<div class="source-row">
      ${icon('file')}<span title="${esc(item.title)}">${esc(item.title)}</span><div class="actions">
      ${button('up:' + index, '上移', 'up', { plain: true, disabled: !index || settings.order !== 'default' })}
      ${button('down:' + index, '下移', 'down', { plain: true, disabled: index === items.length - 1 || settings.order !== 'default' })}
      ${button('remove:' + index, '移除来源', 'close', { plain: true })}</div></div>`).join('') || '<p class="muted">尚未选择文件</p>';
  }

  function refresh() {
    revision++;
    controller?.abort();
    clearStage();
    clearTimeout(timer);
    timer = undefined;
    dirty = false;
    modal.status('');
    if (!items.length) {
      void prepared?.pdf.destroy().catch(() => {});
      prepared = undefined;
      page = requestedPage = 1;
      replacePreview(preview);
      preview.innerHTML = empty('添加文件后预览排版');
      showSummary('');
      controls();
      return;
    }
    controls();
    if (!prepared) preview.replaceChildren();
    const invalid = numericFields.map(validateControl).some(Boolean);
    if (invalid) {
      showSummary('请修正排版设置中标记的字段', true);
      return;
    }
    if (!prepared || summary.classList.contains('inline-error')) showSummary('正在生成预览…');
    dirty = true;
    timer = setTimeout(() => {
      timer = undefined;
      void build();
    }, 120);
  }

  async function systemPrint() {
    const current = prepared;
    if (current.count > 40) throw new Error('超过 40 页时请保存合并 PDF 后打印');
    clearStage();
    stage = document.createElement('div');
    stage.id = 'print-output';
    const currentStage = stage;
    const style = document.createElement('style');
    style.textContent = `@page { size: A4 ${settings.direction}; margin: 0 }`;
    stage.append(style);
    document.body.append(stage);
    try {
      for (let number = 1; number <= current.count; number++) {
        const canvas = await current.renderPage(current.pdf, number, 1450);
        if (stage !== currentStage) { releaseCanvas(canvas); return; }
        stage.append(canvas);
      }
      document.body.classList.add('printing');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (stage !== currentStage) return;
      if (native) await call('system_print');
      else window.print();
    } catch (error) {
      if (stage === currentStage) clearStage();
      throw error;
    }
  }

  updateSources();
  refresh();
}
