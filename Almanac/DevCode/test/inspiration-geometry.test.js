// A DOM mock cannot measure WebKit's custom scrollbar or grid track widths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'vite';

test('WebKit gallery cards keep their dimensions and same-slot coordinates across filters',
  { skip: process.platform !== 'darwin' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gallery-check-'));
    try {
      const result = await build({ configFile: false, logLevel: 'silent', build: {
        write: false, lib: { entry: 'src/inspiration.js', name: 'Gallery', formats: ['iife'] },
      } });
      const files = [result].flat()[0].output;
      const css = readFileSync('../index/styles.css', 'utf8') + files.find(f => f.fileName.endsWith('.css')).source;
      const js = files.find(f => f.type === 'chunk').code;
      writeFileSync(join(dir, 'gallery.html'), `<!doctype html><meta charset=utf-8>
        <style>${css}</style>
        <div id="app" data-active-module="materials"><div class="location-bar">
          <span id="heading"></span><div id="tabs"></div><div id="actions"></div></div>
          <main class="main-canvas" style="height:490px"></main></div>
        <script>onerror=message=>document.title=message;</script><script>${js}</script>
        <script>
          try {
          const canvas = document.querySelector('main');
          const gallery = Gallery.inspirationWorkspace({title: heading, tabs, locationRight: actions});
          gallery.mount(canvas, 'overview');
          const buttons = document.querySelectorAll('.inspiration-filters button');
          function measure(i) {
            buttons[i].click();
            return [...canvas.querySelectorAll('.inspiration-card:not([hidden])')].map(card => {
              const rect = card.getBoundingClientRect();
              const art = card.querySelector('.inspiration-artboard').getBoundingClientRect();
              return [card.querySelector('[data-inspiration-preview]').dataset.inspirationPreview,
                rect.left,rect.top,rect.width,rect.height,art.left-rect.left,art.top-rect.top];
            });
          }
          for (const width of [810, 865, 1112, 1160]) {
            canvas.style.width = width+'px';
            const all = measure(0);
            if (!all.length || canvas.scrollHeight <= canvas.clientHeight) throw Error('fixture must scroll');
            for (const category of [1,2]) {
              const cards = measure(category);
              if (cards.length !== (category === 1 ? 3 : 5)) throw Error('incorrect filter');
              cards.forEach(([id,x,y,...size], index) => {
                const original = all.find(r => r[0] === id);
                if (Math.abs(x-all[index][1]) > .1 || Math.abs(y-all[index][2]) > .1 ||
                    size.some((v,i) => Math.abs(v-original[i+3]) > .1))
                  throw Error('geometry changed for '+id+' at '+width);
              });
              if (JSON.stringify(measure(0)) !== JSON.stringify(all)) throw Error('unstable return');
            }
          }
          document.title='passed';
          } catch (error) { document.title = error.message; }
        </script>`);
      writeFileSync(join(dir, 'check.swift'), `
        import AppKit
        import WebKit
        let app = NSApplication.shared
        let web = WKWebView(frame:NSRect(x:0,y:0,width:1200,height:680))
        let file = URL(fileURLWithPath:CommandLine.arguments[1])
        web.loadFileURL(file,allowingReadAccessTo:file)
        let timer = Timer.scheduledTimer(withTimeInterval:0.1,repeats:true){_ in
          if !web.isLoading { print(web.title ?? "missing title"); exit(0) }
        }
        app.run()
      `);
      const check = spawnSync('swift', [join(dir,'check.swift'),join(dir,'gallery.html')],
        {encoding:'utf8', timeout: 30000});
      assert.equal(check.stdout?.trim(), 'passed', check.stderr || check.error?.message || check.stdout);
    } finally {
      rmSync(dir, {recursive:true, force:true});
    }
  });
