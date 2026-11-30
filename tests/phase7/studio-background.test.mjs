import test from 'node:test';
import assert from 'node:assert/strict';
import {PreparedDemucsRunner} from '../../examples/wam/source-separation/PreparedDemucsRunner.js';
import {ROFORMER_ROLES} from '../../examples/wam/source-separation/RoformerDSP.js';
import {StreamingWorker} from '../../examples/wam/source-separation/StreamTransport.js';

// A page drain that lags behind the worker, as in a hidden tab whose timers Chrome throttles.
const slowPage = fn => setTimeout(fn, 250);

// Chrome throttles chained main-thread timers in a hidden tab (down to one per minute after five minutes).
// The worker keeps producing; only the page is slow to drain. That must not be reported as a dead engine.
test('a throttled background tab does not kill a live Roformer worker', async () => {
  const timeoutMs = 100, seconds = 3, totalFrames = 44100 * seconds;
  const model = {id: 'sw', version: 'v', runtime: 'bs-roformer-onnx', frames: 176400, roles: ROFORMER_ROLES, files: [{sha256: 'pin'}]};
  const workerFactory = () => ({
    terminate() {},
    postMessage(data) {
      queueMicrotask(() => {
        if (data.type === 'prepare') { this.onmessage({data: {type: 'prepared'}}); return; }
        const bins = Math.min(2048, data.left.length);
        for (let sequence = 0; sequence < seconds; sequence++) this.onmessage({data: {
          type: 'stream-chunk', sequence, frames: 44100, startFrame: sequence * 44100, totalFrames: data.left.length, sampleRate: 44100,
          chunkIndex: 0, totalChunks: 1, peaks: Array.from({length: 6}, () => new Float32Array(bins)),
          stems: Array.from({length: 12}, () => new Float32Array(44100))
        }});
        this.onmessage({data: {type: 'done', backend: 'webgpu'}});
      });
    }
  });
  const runner = new PreparedDemucsRunner({manager: {cache: {get: async () => ({files: [new ArrayBuffer(4)]})}, verifyRecord: async () => true}, workerFactory, timeoutMs, schedule: slowPage});
  await runner.prepare(model, 'webgpu');
  let frames = 0;
  try {
    const result = await runner.separate(model, [new Float32Array(totalFrames), new Float32Array(totalFrames)], {onChunk: chunk => { frames += chunk.stems[0].length; }});
    assert.equal(result.backend, 'webgpu');
  } finally { runner.cancel(); }
  assert.equal(frames, totalFrames);
});

test('a silent worker with nothing waiting is still reported as unresponsive', async () => {
  const model = {id: 'sw', version: 'v', runtime: 'bs-roformer-onnx', frames: 176400, roles: ROFORMER_ROLES, files: [{sha256: 'pin'}]};
  let terminated = false;
  const runner = new PreparedDemucsRunner({manager: {cache: {get: async () => ({files: [new ArrayBuffer(4)]})}, verifyRecord: async () => true}, timeoutMs: 50,
    workerFactory: () => ({terminate() { terminated = true; }, postMessage(data) { if (data.type === 'prepare') queueMicrotask(() => this.onmessage({data: {type: 'prepared'}})); }})});
  await runner.prepare(model, 'webgpu');
  await assert.rejects(runner.separate(model, [new Float32Array(44100), new Float32Array(44100)]), /Le moteur ne répond plus/);
  assert.equal(terminated, true);
});

test('a throttled background tab does not kill a live ONNX Demucs worker', async () => {
  const {OnnxDemucsRunner} = await import('../../examples/wam/source-separation/OnnxDemucsRunner.js');
  const seconds = 3, totalFrames = 44100 * seconds;
  const model = {id: 'htdemucs', version: 'v', runtime: 'demucs-onnx-core', roles: ['drums', 'bass', 'other', 'vocals'], files: [{sha256: 'pin'}]};
  const workerFactory = () => ({
    terminate() {},
    postMessage(data) {
      queueMicrotask(() => {
        const bins = Math.min(2048, data.left.length);
        for (let sequence = 0; sequence < seconds; sequence++) this.onmessage({data: {
          type: 'stream-chunk', backend: 'webgpu', sequence, frames: 44100, startFrame: sequence * 44100, totalFrames: data.left.length, sampleRate: 44100,
          chunkIndex: 0, totalChunks: 1, peaks: Array.from({length: 4}, () => new Float32Array(bins)),
          stems: Array.from({length: 8}, () => new Float32Array(44100))
        }});
        this.onmessage({data: {type: 'done', backend: 'webgpu'}});
      });
    }
  });
  const runner = new OnnxDemucsRunner({manager: {getStatus: async () => ({state: 'installed'}), cache: {get: async () => ({files: [new ArrayBuffer(4)]})}}, workerFactory, timeoutMs: 100, schedule: slowPage});
  let frames = 0;
  await runner.separate(model, [new Float32Array(totalFrames), new Float32Array(totalFrames)], {fallback: false, onChunk: chunk => { frames += chunk.stems[0].length; }});
  assert.equal(frames, totalFrames);
});

test('the default drain does not wait on main-thread timers that a hidden tab throttles', async () => {
  const seconds = 3, totalFrames = 44100 * seconds, bins = Math.min(2048, totalFrames);
  const raw = {terminate() {}, postMessage(data) {
    queueMicrotask(() => {
      for (let sequence = 0; sequence < seconds; sequence++) raw.onmessage({data: {
        type: 'stream-chunk', sequence, frames: 44100, startFrame: sequence * 44100, totalFrames, sampleRate: 44100,
        peaks: Array.from({length: 4}, () => new Float32Array(bins)), stems: Array.from({length: 8}, () => new Float32Array(44100))
      }});
      raw.onmessage({data: {type: 'done'}});
    });
  }};
  const original = globalThis.setTimeout;
  let zeroDelayTimers = 0;
  globalThis.setTimeout = (fn, ms, ...args) => { if (!ms) zeroDelayTimers++; return original(fn, ms || 60000, ...args); };
  const consumer = new StreamingWorker(raw, 8, {shared: false});
  let frames = 0;
  try {
    await new Promise((resolve, reject) => {
      const guard = original(() => reject(Error('drain stalled behind throttled timers')), 2000);
      consumer.onerror = error => { clearTimeout(guard); reject(Error(error.message)); };
      consumer.onmessage = ({data}) => {
        if (data.type === 'chunk') frames += data.frames;
        if (data.type === 'done') { clearTimeout(guard); resolve(); }
      };
      consumer.postMessage({left: new Float32Array(totalFrames), right: new Float32Array(totalFrames)});
    });
  } finally { globalThis.setTimeout = original; consumer.terminate(); }
  assert.equal(frames, totalFrames);
  assert.equal(zeroDelayTimers, 0);
});
