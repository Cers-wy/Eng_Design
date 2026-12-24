import { defineConfig } from 'vite';
import { createRequire } from 'node:module';
import { createReadStream, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const dependency = name => dirname(require.resolve(name + '/package.json'));
const pdfjs = dependency('pdfjs-dist');
const assets = new Map();
for (const directory of ['cmaps', 'standard_fonts']) {
  for (const name of readdirSync(join(pdfjs, directory))) {
    assets.set(`pdf/${directory}/${name}`, join(pdfjs, directory, name));
  }
}

const vditor = join(dependency('vditor'), 'dist');
for (const dir of ['js', 'css', 'images']) {
  for (const file of readdirSync(join(vditor, dir), { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const relative = path.slice(vditor.length + 1).replaceAll('\\', '/');
    if (relative !== 'js/mermaid/mermaid.min.js') assets.set('vditor/dist/' + relative, path);
  }
}

// macOS uses the system Vision sidecar, so only Windows and web builds need these assets.
const localOcr = !['darwin', 'macos'].includes(process.env.TAURI_ENV_PLATFORM);
if (localOcr) {
  const ocr = dependency('tesseract.js');
  const core = dependency('tesseract.js-core');
  assets.set('ocr/worker.min.js', join(ocr, 'dist', 'worker.min.js'));
  assets.set('ocr/worker.min.js.LICENSE.txt', join(ocr, 'dist', 'worker.min.js.LICENSE.txt'));
  assets.set('ocr/NOTICE.txt', fileURLToPath(new URL('./src/invoices/ocr-NOTICE.txt', import.meta.url)));
  assets.set('ocr/Tesseract.LICENSE.txt', join(ocr, 'LICENSE.md'));
  assets.set('ocr/Core.LICENSE.txt', join(core, 'LICENSE'));
  for (const variant of ['', '-simd', '-relaxedsimd']) {
    const name = `tesseract-core${variant}-lstm.wasm.js`;
    assets.set('ocr/' + name, join(core, name));
  }
  for (const language of ['chi_sim', 'eng']) {
    const model = language + '.traineddata.gz';
    assets.set('ocr/' + model, join(dependency('@tesseract.js-data/' + language), '4.0.0_best_int', model));
  }
}

const manifest = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const buildTime = process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : new Date();

const legacyStyleFiles = ['app.css', 'work.css', 'invoices.css', 'pickers.css']
  .map(name => fileURLToPath(new URL('./src/styles/' + name, import.meta.url)));

function buildScopedLegacyCss() {
  const raw = legacyStyleFiles.map(file => readFileSync(file, 'utf8')).join('\n');
  const keyframes = [];
  const withoutKeyframes = raw.replace(/@keyframes\s+[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, match => {
    keyframes.push(match);
    return '';
  });
  // Scope root-matching dialog/.picker rules with `&` so standard CSS nesting
  // replaces runtime `@scope` injection with identical selector semantics.
  const nested = withoutKeyframes
    .replace(/(^|\n)(\s*)dialog(\b|::|\.)/g, '$1$2&#modal.almanac-dialog$3')
    .replace(/(^|\n)(\s*)\.picker(\s*\{|\s+)/g, '$1$2&.picker$3');
  return `${keyframes.join('\n')}\n:where(.almanac-view, #modal.almanac-dialog, .picker, .filter-popover) {\n${nested}\n}`;
}

const vditorIntegration = {
  // Vditor 3.11.2 unbinds the handler but keeps the last editor in its closure.
  name: 'vditor-integration',
  enforce: 'pre',
  transform(code, id) {
    if (!id.replaceAll('\\', '/').endsWith('/vditor/dist/index.js')) return;
    const unbind = 'window.removeEventListener("resize", resizeCb);';
    if (code.split(unbind).length !== 2) {
      this.error('Review Vditor UIUnbindListener after upgrading the dependency');
    }
    // Internal IR calls close over this function, so changing the exported
    // static method alone would still request Vditor's second Mermaid bundle.
    const start = code.indexOf('var mermaidRender = function (element, cdn, theme) {');
    const end = code.indexOf('\n};', start);
    if (start < 0 || end < 0 || !code.slice(start, end).includes('vditorMermaidScript') ||
        !code.includes('Vditor.mermaidRender = mermaidRender')) {
      this.error('Review Vditor Mermaid adapter after upgrading the dependency');
    }
    const hook = 'var mermaidRender = function (element, cdn, theme) { return mermaidRender.render(element, theme);';
    return (code.slice(0, start) + hook + code.slice(end))
      .replace(unbind, unbind + ' resizeCb = undefined;');
  },
};

export default defineConfig({
  optimizeDeps: { rolldownOptions: { plugins: [vditorIntegration] } },
  define: {
    __ALMANAC_LOCAL_OCR__: JSON.stringify(localOcr),
    __ALMANAC_VERSION__: JSON.stringify(manifest.version),
    __ALMANAC_BUILD_TIME__: JSON.stringify(buildTime.toISOString()),
  },
  clearScreen: false,
  server: {
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
    watch: { ignored: ['**/.local/**', '**/src-tauri/target/**'] },
  },
  build: {
    target: 'es2022', reportCompressedSize: false,
    rolldownOptions: { input: ['index.html', 'editor.html'] },
  },
  plugins: [vditorIntegration, {
    name: 'scoped-legacy-css',
    resolveId(id) {
      if (id === 'virtual:scoped-legacy.css') return '\0virtual:scoped-legacy.css';
    },
    load(id) {
      if (id === '\0virtual:scoped-legacy.css') return buildScopedLegacyCss();
    },
    handleHotUpdate({ file, server }) {
      if (!legacyStyleFiles.includes(file)) return;
      const mod = server.moduleGraph.getModuleById('\0virtual:scoped-legacy.css');
      if (mod) return [mod];
    },
  }, {
    name: 'local-document-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = assets.get(request.url?.split('?')[0].slice(1));
        if (!path) return next();
        const type = path.endsWith('.js') ? 'application/javascript'
          : path.endsWith('.css') ? 'text/css; charset=utf-8'
          : path.endsWith('.css') ? 'text/css'
          : path.endsWith('.png') ? 'image/png'
          : path.endsWith('.woff2') ? 'font/woff2'
          : path.endsWith('.woff') ? 'font/woff'
          : path.endsWith('.ttf') ? 'font/ttf'
          : path.endsWith('.svg') ? 'image/svg+xml'
          : 'application/octet-stream';
        response.setHeader('Content-Type', type);
        createReadStream(path).pipe(response);
      });
    },
    generateBundle() {
      for (const [fileName, path] of assets) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
    },
  }],
});
