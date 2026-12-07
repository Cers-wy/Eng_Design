import Tesseract from 'tesseract.js/dist/tesseract.esm.min.js';
import { extension, readAttachment } from '../core/api.js';
import { releaseCanvas } from './preview.js';
import { localOcrPositions } from './ocr-positions.js';

const local = filename => new URL('/ocr/' + filename, location.href).href;
const maxPages = 4;
const maxPixels = 32 * 1024 * 1024;
const maxSide = 2400;
const pdfOcrWidth = 1360;
let slot = Promise.resolve();

async function openWorker(signal) {
  signal.throwIfAborted();
  let rejectStartup;
  let timer;
  let abandoned = false;
  const startupFailure = new Promise((_, reject) => { rejectStartup = reject; });
  const abort = () => rejectStartup(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    timer = setTimeout(() => rejectStartup(new Error('离线识别启动超时，请重试')), 15000);
    const initialization = Tesseract.createWorker(['chi_sim', 'eng'], Tesseract.OEM.LSTM_ONLY, {
      workerPath: local('worker.min.js'),
      corePath: local(''),
      langPath: local('').slice(0, -1),
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: () => rejectStartup(new Error('无法加载离线发票识别组件')),
    }).then(async worker => {
      if (abandoned) await worker.terminate();
      return worker;
    });
    return await Promise.race([initialization, startupFailure]);
  } catch (error) {
    abandoned = true;
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

async function imageCanvas(bytes, ext) {
  const image = await createImageBitmap(new Blob([bytes], { type: ext === 'png' ? 'image/png' : 'image/jpeg' }));
  try {
    if (image.width * image.height > maxPixels) throw new Error('图片尺寸过大，无法本地识别');
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.close();
  }
}

async function run(file, signal) {
  signal.throwIfAborted();
  const ext = extension(file.name);
  const bytes = await readAttachment(file.id);
  signal.throwIfAborted();
  const worker = await openWorker(signal);
  let pdf;
  let rejectRunning;
  const runningFailure = new Promise((_, reject) => { rejectRunning = reject; });
  // An aborted worker will never resolve its current request.
  const timed = promise => {
    let timer;
    const timeLimit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('离线识别超时，请检查图片或尝试较小的票据')), 25000);
    });
    return Promise.race([promise, runningFailure, timeLimit]).finally(() => clearTimeout(timer));
  };
  const dispose = () => { rejectRunning(signal.reason); };
  signal.addEventListener('abort', dispose, { once: true });
  // A cancellation may happen just before setting up the first race.
  void runningFailure.catch(() => {});
  try {
    signal.throwIfAborted();
    // Use automatic layout segmentation for the multiple columns on a receipt.
    await timed(worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO }));
    let render;
    let pages = 1;
    if (ext === 'pdf') {
      const { loadPdf, renderPage } = await import('./pdf-view.js');
      pdf = await loadPdf(bytes);
      pages = Math.min(maxPages, pdf.numPages);
      render = i => renderPage(pdf, i, pdfOcrWidth);
    } else {
      render = () => imageCanvas(bytes, ext);
    }
    const results = [];
    for (let i = 1; i <= pages; i++) {
      signal.throwIfAborted();
      const canvas = await render(i);
      try {
        signal.throwIfAborted();
        const { data } = await timed(worker.recognize(canvas, {}, { blocks: true, text: false }));
        results.push(localOcrPositions(data.blocks, canvas.height));
      } finally {
        releaseCanvas(canvas);
      }
    }
    return results;
  } finally {
    signal.removeEventListener('abort', dispose);
    try {
      await worker.terminate();
    } finally {
      await pdf?.destroy();
    }
  }
}

export function recognizeLocalInvoice(file, signal) {
  // PDF text extraction may use two workers; run only one memory-intensive OCR worker at a time.
  const result = slot.then(() => run(file, signal));
  slot = result.catch(() => {});
  return result;
}
