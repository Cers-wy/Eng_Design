import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { extension } from '../core/api.js';
import { problemText } from '../core/ui.js';
import { arrange } from './layout.js';

async function printables(output, file) {
  const data = await file.read();
  const format = extension(file.name);
  if (format === 'png' || format === 'jpg' || format === 'jpeg') {
    const image = await (format === 'png' ? output.embedPng(data) : output.embedJpg(data));
    return [{ width: image.width, height: image.height,
      draw: (page, options) => page.drawImage(image, options) }];
  }
  if (format !== 'pdf') throw new Error('无法排版此文件：' + file.name);
  const source = await PDFDocument.load(data, { updateMetadata: false });
  return Promise.all(source.getPages().map(async page => {
    const crop = page.getCropBox();
    const { x, y, width, height } = crop;
    const angle = (page.getRotation().angle % 360 + 360) % 360;
    const embedded = await output.embedPage(page, { left: x, bottom: y, right: x + width, top: y + height });
    const turned = angle === 90 || angle === 270;
    return {
      width: turned ? height : width,
      height: turned ? width : height,
      draw(target, placement) {
        const w = width * placement.scale;
        const h = height * placement.scale;
        target.drawPage(embedded, {
          x: placement.x + (angle === 180 ? w : angle === 270 ? h : 0),
          y: placement.y + (angle === 90 ? w : angle === 180 ? h : 0),
          width: w, height: h, rotate: degrees(-angle),
        });
      },
    };
  }));
}

export async function mergePdf(items, settings, signal) {
  if (!items.length || items.length > 200) throw new Error('请选择 1 至 200 张发票');
  arrange([], [], settings);
  const pdf = await PDFDocument.create();
  const invoices = [];
  const attachments = [];
  for (const item of items) {
    signal?.throwIfAborted();
    if (!item.original) throw new Error(item.title + ' 缺少发票原件');
    try {
      invoices.push(...await printables(pdf, item.original));
    } catch (error) {
      throw new Error(item.original.name + ' · ' + problemText(error));
    }
    for (const file of settings.attachments ? item.attachments : []) {
      signal?.throwIfAborted();
      try {
        attachments.push(...await printables(pdf, file));
      } catch (error) {
        throw new Error(file.name + ' · ' + problemText(error));
      }
    }
    if (invoices.length + attachments.length > 250) throw new Error('原件和附件共超过 250 页，请分批排版');
  }
  signal?.throwIfAborted();
  const sheets = arrange(invoices, attachments, settings);
  for (const sheet of sheets) {
    const page = pdf.addPage([sheet.width, sheet.height]);
    for (const placement of sheet.placements) placement.source.draw(page, placement);
    for (const [x, y, endX, endY] of sheet.lines) {
      page.drawLine({ start: { x, y }, end: { x: endX, y: endY },
        thickness: .6, dashArray: [4, 4], color: rgb(.52, .52, .52) });
    }
  }
  return { bytes: await pdf.save(), count: sheets.length, tickets: invoices.length };
}
