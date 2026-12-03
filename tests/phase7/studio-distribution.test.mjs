import test from 'node:test';
import assert from 'node:assert/strict';
import {access, readdir, readFile} from 'node:fs/promises';
import {existsSync,readFileSync} from 'node:fs';

import {STUDIO_RUNTIME_ASSETS} from '../../examples/wam/projects/StudioRuntimeAssets.js';

const directory = new URL('../../dist/NAM_A2_WAM/source-separation/', import.meta.url);

test('the product distribution includes every root rack JavaScript module', async () => {
  const source = new URL('../../examples/wam/', import.meta.url);
  const dist = new URL('../', directory);
  const rootModules = (await readdir(source, {withFileTypes: true}))
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'));
  for (const {name} of rootModules) {
    await access(new URL(name, dist));
  }
});

// Modules served from the distribution (under /rack/ in production) must not
// reach the repository layout: every relative import resolves inside it.
test('every relative module import in the product distribution resolves to a shipped file', async () => {
  const dist = new URL('../', directory), missing = [];
  const walk = async (folder) => {
    for (const entry of await readdir(folder, {withFileTypes: true})) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), folder);
      if (entry.isDirectory()) { if (!['node_modules', 'model-assets', 'wamPlugins'].includes(entry.name)) await walk(url); continue; } // wamPlugins: vendored plugin bundles
      if (!entry.name.endsWith('.js')) continue;
      const code = (await readFile(url, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // JSDoc import() types are not modules
      for (const [, specifier] of code.matchAll(/(?:\bimport\s*\(\s*|\bfrom\s*|^\s*import\s*)['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        const target = new URL(specifier, url);
        if (!target.href.startsWith(dist.href) || !existsSync(target)) missing.push(`${url.href.slice(dist.href.length)} -> ${specifier}`);
      }
    }
  };
  await walk(dist);
  assert.deepEqual(missing, []);
});

test('the product distribution keeps waveform dependencies without the separation laboratory, including the native model assets', async () => {
  assert.deepEqual((await readdir(directory)).sort(), [...new Set(STUDIO_RUNTIME_ASSETS.map(path => path.split('/')[0]))].sort());
  for (const file of ['renderer.js', 'renderer-utils.js', 'event-emitter.js', 'LICENSE', 'NOTICE.md', 'integrity.json']) {
    await access(new URL(`vendor/wavesurfer/${file}`, directory));
  }
});


test('Studio ships precisely the two approved model identities, orders and pinned weights', async () => {
  const {models} = JSON.parse(await readFile(new URL('studio-models.json', directory), 'utf8'));
  assert.deepEqual(models.map(m => m.id), ['htdemucs_4s_onnx', 'bs_roformer_sw_6s']);
  assert.deepEqual(models.map(m => m.roles), [['drums','bass','other','vocals'], ['bass','drums','other','vocals','guitar','piano']]);
  for (const model of models) {
    assert.deepEqual(model.backends, ['webgpu', 'wasm']);
    assert.match(model.files[0].url, /^https:/u);
    assert.match(model.files[0].sha256, /^[a-f0-9]{64}$/u);
  }
  const plan = JSON.parse(await readFile(new URL('roformer-stage-plan.json', directory)));
  assert.equal(plan.sourceSha256, models[1].files[0].sha256);
  assert.equal(plan.sourceBytes, models[1].files[0].size);
});

test('direct runtime ships ordered model outputs and complete weights without a benchmark dependency',{skip:(!existsSync(new URL('model-assets/direct-webnn/index.json',directory)) || !JSON.parse(readFileSync(new URL('model-assets/direct-webnn/index.json',directory),'utf8')).models?.demucs4) && process.env.REQUIRE_DIRECT_WEBNN_ASSETS!=='1' && process.env.npm_lifecycle_event!=='test:direct-webnn:assets' ? 'Generated distribution WebNN models absent; run npm run test:direct-webnn:assets after export/build (see README).' : false},async()=>{
 for(const key of ['demucs4','roformer6']){const g=JSON.parse(await readFile(new URL(`model-assets/direct-webnn/${key}.graph.json`,directory)));assert.ok(g.outputNames.length>=2);await access(new URL(`model-assets/direct-webnn/${key}.weights.bin`,directory));if(key==='demucs4')assert.deepEqual(g.outputNames,['output','5073']);}
});
test('distributed direct runtime does not depend on ONNX Runtime or ship the benchmark page',async()=>{
 const direct=await readFile(new URL('DirectWebNN.js',directory),'utf8');assert.doesNotMatch(direct,/WebNNExperiment|InferenceSession/);
 await assert.rejects(access(new URL('webnn-diagnostics.html',directory)));
});
