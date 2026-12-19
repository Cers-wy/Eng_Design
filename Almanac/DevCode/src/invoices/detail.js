import { extension, readAttachment, readInput, saveBytes } from '../core/api.js';
import { attachmentEditor, fileType } from '../core/forms.js';
import { button, checkbox, esc, field, openModal, problemText, select } from '../core/ui.js';
import { editableAmount, expenseMonth, invoiceDirection, invoiceDirections, legacyInvoiceParty, legacyPartyRepair, parseCents, parseInvoicePage } from './invoice-fields.js';
import { releaseCanvas, replacePreview } from './preview.js';
import { openPrint } from './print-dialog.js';

const amounts = [['cents', '价税合计'], ['taxCents', '税额'], ['netCents', '未税金额']];
const shownValue = (key, value) => amounts.some(([name]) => name === key) ? editableAmount(value) : String(value ?? '');

export function invoiceDetail(store, record, queue, remove, { origin, returnFocus }) {
  let baseline = record.fields;
  const original = record.files.find(file => file.original);
  const attachments = attachmentEditor(record.files);
  let pdf;
  let imageUrl;
  let fileIndex = 0;
  let pageNumber = 1;
  let revision = 0;
  const file = () => attachments.entries[fileIndex];
  const read = item => item.path ? readInput(item.path, false) : readAttachment(item.id);
  const win = openModal(['发票详情',baseline.code].filter(Boolean).join(' · '), `<div class="invoice-detail">
    <section class="invoice-file" aria-label="发票与附件">
      <div class="section-head"><h3>发票与附件 <small data-file-total></small></h3>
        <div class="actions">${button('previous-file', '上一个文件', 'left', { plain: true })}
        <span data-file-position></span>${button('next-file', '下一个文件', 'right', { plain: true })}
        ${button('file-add', '添加附件', 'plus', { plain: true, quiet: true })}</div>
      </div>
      <button type="button" class="paper-stage attachment-preview" data-action="zoom-attachment"
        aria-label="放大查看当前附件" aria-haspopup="dialog" disabled><span data-preview></span></button>
      <div class="invoice-file-tools"><div class="actions">
        ${button('download-file', '下载当前文件', 'download', { plain: true })}
        ${button('remove-file', '移除当前附件', 'trash', { plain: true, danger: true })}
        </div><span data-file-name></span>
        <div class="actions" data-preview-pages hidden>${button('previous-page', '上一页', 'left', { plain: true })}
          <span data-page-position></span>${button('next-page', '下一页', 'right', { plain: true })}</div>
      </div>
    </section>
    <dialog class="attachment-viewer" aria-labelledby="attachment-viewer-title">
      <div class="attachment-viewer-panel">
        <header><h3 id="attachment-viewer-title"></h3>
          <button type="button" class="btn-icon" data-close-attachment-viewer aria-label="关闭附件预览" title="关闭附件预览">×</button>
        </header>
        <div class="attachment-viewer-stage" data-large-preview></div>
      </div>
    </dialog>
    <div class="detail-fields">
      <h3>票面信息</h3><div class="form-grid">
        ${field('发票名称', 'title', baseline.title, 'text', 'required maxlength="250"')}
        ${select('票据方向', 'direction', invoiceDirection(baseline.direction), invoiceDirections.map(value => [value, value]))}
        ${field('发票号码', 'number', baseline.number)}
        ${field('开票日期', 'date', baseline.date, 'date')}
        ${field('购买方名称', 'buyer', baseline.buyer)}
        ${field('销售方名称', 'seller', baseline.seller)}
        ${field('购买方社会信用代码', 'buyerTax', baseline.buyerTax)}
        ${field('销售方社会信用代码', 'sellerTax', baseline.sellerTax)}
      </div>
      <h3>金额</h3><div class="form-grid invoice-amounts">${amounts.map(([key, label]) =>
        field(label, key, shownValue(key, baseline[key]), 'text', 'inputmode="decimal"')).join('')}</div>
      <h3>报销信息</h3><div class="form-grid">
        ${field('报销月份', 'month', expenseMonth(baseline.expenseDate), 'month', 'disabled')}
        ${field('消费日期', 'expenseDate', baseline.expenseDate, 'date')}
        ${field('报销项目', 'project', baseline.project)}
        ${checkbox('已报销', 'reimbursed', baseline.reimbursed)}
        <div class="invoice-full-field">${field('备注', 'note', baseline.note)}</div>
      </div>
    </div></div>`, {
    drawer: true, origin, returnFocus,
    titleActions: button('recognize-one', '识别此发票', 'scan', { disabled: !original }),
    closeLabel: '取消',
    actions: button('delete-one', '删除此发票', 'trash', { plain: true, danger: true }) +
      button('print-one', '打印此发票', 'print', { plain: true, disabled: !original }) +
      button('submit-modal', '保存更改', 'save', { primary: true }),
    onClose: releasePreview,
    onChange(event, form) {
      if (event.target.name === 'expenseDate') syncExpenseMonth(form);
    },
    async onAction(action, form, close) {
      if (action === 'print-one') { close(); openPrint([store.get(record.id)]); return; }
      if (action === 'delete-one') { close(); remove([record.id]); return; }
      if (action === 'recognize-one') {
        if (queue.active) throw new Error('请等当前批量识别完成后再试');
        win.status('正在识别…');
        // Recognition belongs to the queue, not to the lifetime of this drawer.
        void queue.run([store.get(record.id)]).then(() => {
          const latest = store.get(record.id)?.fields;
          if (win.signal.aborted || !latest) return;
          for (const [key, value] of Object.entries(latest)) {
            const input = form.elements.namedItem(key);
            if (!input || input.type === 'checkbox' || input.value !== shownValue(key, baseline[key])) continue;
            input.value = shownValue(key, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          baseline = latest;
          win.status(latest.ocr || '识别完成');
        }).catch(error => { if (!win.signal.aborted) win.failure(error); });
        return;
      }
      const current = file();
      if (action === 'zoom-attachment') { await enlargePreview(); return; }
      if (action === 'download-file') { await saveBytes(await read(current), current.name); return; }
      if (action === 'previous-page' || action === 'next-page') {
        pageNumber += action === 'next-page' ? 1 : -1;
        await renderPage(revision);
        return;
      }
      if (action === 'previous-file' || action === 'next-file') {
        await moveFile(action === 'next-file' ? 1 : -1);
        return;
      }
      if (action === 'remove-file') {
        await attachments.action((current.path ? 'file-undo:' : 'file-remove:') + current.id);
        fileIndex = Math.max(0, Math.min(fileIndex, attachments.entries.length - 1));
      }
      if (action === 'file-add') {
        const before = attachments.entries.length;
        await attachments.action(action);
        if (attachments.entries.length === before) return;
        fileIndex = before;
      }
      await refreshPreview();
    },
    async onSubmit(form, close) {
      const values = Object.fromEntries(new FormData(form));
      for (const [key] of amounts) values[key] = parseCents(values[key]);
      values.reimbursed = Boolean(values.reimbursed);
      values.followExpenseDate = true;
      values.month = expenseMonth(values.expenseDate);
      const current = store.get(record.id).fields;
      const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
        String(value ?? '') !== String(baseline[key] ?? (typeof value === 'boolean' ? false : ''))));
      if (Object.hasOwn(changes, 'buyer')) changes.buyerNameVerified = true;
      await store.save('invoice', { ...current, ...changes }, record.id, attachments.paths, attachments.removals);
      close();
    },
  });

  const query = selector => win.form.querySelector(selector);
  const control = action => query(`[data-action="${action}"]`);
  const target = query('[data-preview]');
  const viewer = query('.attachment-viewer');
  const largePreview = query('[data-large-preview]');
  const previewButton = control('zoom-attachment');
  let wheelAmount = 0;
  let lastWheelTime = 0;
  let lastFileChange = -Infinity;

  function syncExpenseMonth(form) {
    form.elements.month.value = expenseMonth(form.elements.expenseDate.value);
    form.elements.month.dispatchEvent(new Event('input', { bubbles: true }));
  }

  viewer.addEventListener('click', event => {
    if (event.target === viewer || event.target.closest('[data-close-attachment-viewer]')) viewer.close();
  }, { signal: win.signal });
  viewer.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  }, { signal: win.signal });
  viewer.addEventListener('close', () => {
    if (viewer.open) return;
    replacePreview(largePreview);
    if (!win.signal.aborted) previewButton.focus({ preventScroll: true });
  }, { signal: win.signal });
  query('.invoice-file').addEventListener('wheel', event => {
    if (event.ctrlKey || viewer.open || win.dialog.hasAttribute('aria-busy') || attachments.entries.length < 2) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const step = Math.sign(delta);
    if (!step || !attachments.entries[fileIndex + step]) return;
    event.preventDefault();
    if (event.timeStamp - lastWheelTime > 180 || Math.sign(wheelAmount) !== step) wheelAmount = 0;
    lastWheelTime = event.timeStamp;
    if (event.timeStamp - lastFileChange < 250) return;
    wheelAmount += event.deltaMode === 0 ? delta : step * 40;
    if (Math.abs(wheelAmount) < 28) return;
    wheelAmount = 0;
    lastFileChange = event.timeStamp;
    void moveFile(step);
  }, { passive: false, signal: win.signal });

  async function moveFile(step) {
    if (!attachments.entries[fileIndex + step]) return;
    fileIndex += step;
    await refreshPreview();
  }

  async function enlargePreview() {
    const currentPdf = pdf;
    const image = target.querySelector('img');
    if (!currentPdf && !image) return;
    const id = revision;
    query('#attachment-viewer-title').textContent = file().name;
    largePreview.textContent = '正在放大预览…';
    viewer.showModal();
    try {
      const preview = currentPdf
        ? await (await import('./pdf-view.js')).renderPage(currentPdf, pageNumber, 2000)
        : image.cloneNode();
      if (viewer.open && active(id)) replacePreview(largePreview, preview);
      else if (currentPdf) releaseCanvas(preview);
    } catch {
      if (viewer.open && active(id)) largePreview.textContent = '无法放大预览，可下载附件查看。';
    }
  }
  const active = id => !win.signal.aborted && revision === id;
  function releasePreview() {
    if (viewer.open) viewer.close();
    replacePreview(largePreview);
    replacePreview(target);
    void pdf?.destroy().catch(() => {});
    pdf = null;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
  }

  async function renderPage(id, view = null) {
    view ||= await import('./pdf-view.js');
    const doc = pdf;
    if (!doc || !active(id)) return;
    const page = pageNumber;
    const canvas = await view.renderPage(doc, page);
    if (!active(id) || page !== pageNumber) { releaseCanvas(canvas); return; }
    replacePreview(target, canvas);
    previewButton.disabled = false;
    query('[data-preview-pages]').hidden = doc.numPages <= 1;
    query('[data-page-position]').textContent = `${pageNumber} / ${doc.numPages}`;
    control('previous-page').disabled = pageNumber <= 1;
    control('next-page').disabled = pageNumber >= doc.numPages;
  }

  async function verifyLegacyParty(doc, revisionId) {
    if (!legacyInvoiceParty(baseline)) return;
    const page = await doc.getPage(1);
    const { items } = await page.getTextContent();
    if (!active(revisionId)) return;
    const repair = legacyPartyRepair(baseline, parseInvoicePage(items));
    for (const [key, value] of Object.entries(repair)) {
      const input = win.form.elements.namedItem(key);
      if (input && input.value === shownValue(key, baseline[key])) input.value = value;
    }
  }

  async function refreshPreview() {
    const id = ++revision;
    previewButton.disabled = true;
    releasePreview();
    pageNumber = 1;
    const current = file();
    const total = attachments.entries.length;
    query('[data-file-total]').textContent = `共 ${total} 个`;
    query('[data-file-position]').textContent = total > 1 ? `${fileIndex + 1} / ${total}` : '';
    query('[data-file-name]').textContent = current?.name || '';
    query('[data-file-name]').title = current?.name || '';
    control('previous-file').disabled = fileIndex === 0;
    control('next-file').disabled = fileIndex >= total - 1;
    control('download-file').disabled = !current;
    control('remove-file').hidden = !current || current.original;
    query('[data-preview-pages]').hidden = true;
    if (!current) { target.textContent = '缺少发票原件'; return; }
    const type = fileType(current.name);
    if (!type) { target.textContent = '此文件可下载查看'; return; }
    target.textContent = '正在读取文件…';
    try {
      const bytes = await read(current);
      if (!active(id)) return;
      if (extension(current.name) === 'pdf') {
        const view = await import('./pdf-view.js');
        const doc = await view.loadPdf(bytes);
        if (!active(id)) { await doc.destroy(); return; }
        pdf = doc;
        await renderPage(id, view);
        if (current.original && active(id)) void verifyLegacyParty(doc, id).catch(() => {});
      } else {
        imageUrl = URL.createObjectURL(new Blob([bytes], { type }));
        const image = document.createElement('img');
        image.alt = current.name;
        image.src = imageUrl;
        await image.decode();
        if (!active(id)) return;
        target.replaceChildren(image);
        previewButton.disabled = false;
      }
    } catch (error) {
      if (!active(id)) return;
      releasePreview();
      const message = problemText(error);
      target.textContent = /\p{Script=Han}/u.test(message) ? message : '无法预览此文件，可下载后打开。';
    }
  }
  void refreshPreview();
}
