import { releaseCanvas } from './preview.js';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
GlobalWorkerOptions.workerSrc = workerUrl;

export async function loadPdf(data) {
  const loading = getDocument({
    data, isEvalSupported: false, useWasm: false, enableXfa: false, stopAtErrors: true,
    cMapUrl: new URL('/pdf/cmaps/', location.href).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('/pdf/standard_fonts/', location.href).href,
  });
  try {
    const pdf = await loading.promise;
    let disposal;
    return {
      numPages: pdf.numPages,
      getPage: number => pdf.getPage(number),
      destroy: () => disposal ||= loading.destroy(),
    };
  } catch (problem) {
    await loading.destroy().catch(() => {});
    throw problem;
  }
}

export async function renderPage(pdf, number, targetWidth = 1024) {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const view = page.getViewport({ scale: Math.min(targetWidth / base.width, 2400 / base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(view.width);
  canvas.height = Math.ceil(view.height);
  try {
    await page.render({ canvas, viewport: view }).promise;
    return canvas;
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    page.cleanup();
  }
}
