// Run node test/inspiration-seeds.test.js --update after editing bundled examples.
// A standalone MCP process must be able to read them before the UI starts.
import { build } from 'vite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const entry = resolve('src/inspiration-seeds.js');
const output = await build({
  configFile:false, logLevel:'silent',
  plugins:[{name:'inspiration-seeds',resolveId(id){if(id===entry)return id;},
    load(id){if(id===entry)return "export { inspirationSamples } from './inspiration-samples.js'; export { designAnalysis } from './inspiration-analysis.js';";}}],
  build:{write:false,lib:{entry,formats:['es']}},
});
const code = [output].flat()[0].output.find(a=>a.type==='chunk').code;
const { inspirationSamples, designAnalysis } = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const path = 'src-tauri/src/inspiration-defaults.json';
const expected = inspirationSamples.map(sample => {
  const {id,title,description,kind}=sample;
  return {id,title,description,kind,html:sample.render(),analysis:designAnalysis(sample).markdown,revision:'builtin-v1',deleted:false};
});
if (process.argv.includes('--update')) writeFileSync(path, JSON.stringify(expected, null, 2)+'\n');
test('standalone MCP reads the same HTML and analysis as all built-in gallery samples', () => {
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), expected);
});
