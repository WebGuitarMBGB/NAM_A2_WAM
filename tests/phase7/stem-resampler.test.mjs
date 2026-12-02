import test from 'node:test';
import assert from 'node:assert/strict';
import {StemResampler} from '../../examples/wam/projects/StemResampler.js';

// Resamples a whole stereo source, fed in chunks of the given sizes.
function resample(left, right, rate, chunks = [left.length]) {
  const resampler = new StemResampler({inputRate: rate, frames: left.length});
  const out = [];
  let offset = 0;
  for (const size of chunks) { out.push(resampler.push(left.slice(offset, offset + size), right.slice(offset, offset + size))); offset += size; }
  out.push(resampler.end());
  const join = (key) => { const all = new Float32Array(out.reduce((n, part) => n + part[key].length, 0)); let o = 0; for (const part of out) { all.set(part[key], o); o += part[key].length; } return all; };
  return {left: join('left'), right: join('right')};
}
const sine = (frequency, rate, frames, amplitude = 0.5) => Float32Array.from({length: frames}, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate));
// Amplitude of one frequency in a signal (quadrature correlation), away from the edges.
function amplitudeAt(signal, frequency, rate) {
  let re = 0, im = 0, count = 0;
  for (let i = 2000; i < signal.length - 2000; i++) { re += signal[i] * Math.cos(2 * Math.PI * frequency * i / rate); im += signal[i] * Math.sin(2 * Math.PI * frequency * i / rate); count++; }
  return 2 * Math.hypot(re, im) / count;
}

test('44.1 kHz becomes exactly round(frames × 48000 / 44100) samples, whatever the chunks', () => {
  const frames = 44100 + 17, left = sine(1000, 44100, frames), right = sine(300, 44100, frames);
  const whole = resample(left, right, 44100);
  assert.equal(whole.left.length, Math.round(frames * 48000 / 44100));
  const chunked = resample(left, right, 44100, [1, 4095, 30000, frames - 34096]);
  assert.deepEqual(chunked.left, whole.left, 'chunk boundaries change nothing');
  assert.deepEqual(chunked.right, whole.right);
});

test('the conversion adds no delay: an impulse lands on its time at 48 kHz', () => {
  const frames = 44100, left = new Float32Array(frames), right = new Float32Array(frames);
  for (const i of [441, 22050, 40000]) { left[i] = 1; right[i] = -1; }
  const {left: out, right: outRight} = resample(left, right, 44100, [10000, 10000, 24100]);
  const peaks = [];
  for (let i = 1; i < out.length - 1; i++) if (out[i] > 0.3 && out[i] >= out[i - 1] && out[i] > out[i + 1]) peaks.push(i);
  assert.deepEqual(peaks, [480, 24000, 43537], 'n × 48000 / 44100');
  assert.ok(outRight[24000] < -0.9, 'the right channel keeps its own signal');
});

test('the passband keeps its level and the 44.1 kHz images are rejected', () => {
  const frames = 44100;
  for (const frequency of [100, 1000, 10000, 18000]) {
    const out = resample(sine(frequency, 44100, frames), sine(frequency, 44100, frames), 44100).left;
    assert.ok(Math.abs(amplitudeAt(out, frequency, 48000) - 0.5) < 0.5 * 0.01, `${frequency} Hz within 0.1 dB`);
  }
  // A 10 kHz tone's image at 44.1 − 10 kHz folds to 48 − 34.1 = 13.9 kHz at 48 kHz.
  const out = resample(sine(10000, 44100, frames), sine(10000, 44100, frames), 44100).left;
  assert.ok(amplitudeAt(out, 13900, 48000) < 0.5 * 10 ** (-60 / 20), 'image below −60 dB');
});

test('48 kHz passes through untouched, and channels must match', () => {
  const left = sine(440, 48000, 1000), right = sine(220, 48000, 1000);
  const out = resample(left, right, 48000, [300, 700]);
  assert.deepEqual(out.left, left);
  assert.throws(() => new StemResampler({inputRate: 44100, frames: 10}).push(new Float32Array(2), new Float32Array(3)), /misaligned/u);
});
