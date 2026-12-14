// Keep the local GopherJS runtime (including its fs shim) in its own realm.
// Only its Lute API crosses over. No document content is put in the frame.
// The document workspace has a single active view (IR, source or reading).
let runtime;
let releaseTimer;
export function retainParser(cdn) {
  clearTimeout(releaseTimer);
  if (runtime) return runtime.ready;
  // Respect a parser already provided by the host or Vditor's native loader.
  if (window.Lute) return;
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.setAttribute('aria-hidden', 'true');
  document.body.append(frame);
  const script = frame.contentDocument.createElement('script');
  script.src = cdn + '/dist/js/lute/lute.min.js';
  const detachHandlers = () => { script.onload = script.onerror = null; };
  let cancel;
  const ready = new Promise((resolve, reject) => {
    const fail = error => { detachHandlers(); reject(error); };
    cancel = () => fail(new Error('Markdown 解析器已取消加载'));
    script.onerror = () => fail(new Error('Markdown 解析器加载失败'));
    script.onload = () => {
      const lute = frame.contentWindow?.Lute;
      if (runtime?.frame !== frame || !lute) return script.onerror();
      // Vditor and md2html use this id to detect an already-loaded parser.
      frame.id = 'vditorLuteScript';
      window.Lute = lute;
      detachHandlers();
      runtime.cancel = undefined;
      resolve();
    };
  }).catch(error => {
    // A canceled frame was already removed by releaseParser.
    if (runtime?.frame === frame) {
      runtime = undefined;
      frame.remove();
    }
    throw error;
  });
  runtime = { frame, ready, cancel };
  frame.contentDocument.head.append(script);
  return ready;
}

export function releaseParser() {
  clearTimeout(releaseTimer);
  if (!runtime) return;
  const { frame } = runtime;
  releaseTimer = setTimeout(() => {
    if (runtime?.frame !== frame) return;
    const cancel = runtime.cancel;
    runtime = undefined;
    cancel?.();
    if (window.Lute === frame.contentWindow?.Lute) delete window.Lute;
    frame.remove();
  }, 5000);
}

export function destroyIR(editor) {
  const { ir, undo, options } = editor.vditor;
  clearTimeout(ir.processTimeoutId);
  clearTimeout(ir.hlToolbarTimeoutId);
  editor.destroy();
  // Vditor unbinds resize but its module-level resizeCb still captures the
  // last editor. Drop the document, history, parser and our callback closures.
  ir.range = undefined;
  ir.element.replaceChildren();
  undo.clearStack(editor.vditor);
  options.value = '';
  options.input = undefined;
  options.upload.handler = undefined;
  editor.vditor.lute = undefined;
}
