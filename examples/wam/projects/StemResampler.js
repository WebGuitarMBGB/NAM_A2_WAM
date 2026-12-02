// Stereo sample-rate conversion to 48 kHz for the Opus encoder, chunk by chunk.
// A symmetric windowed-sinc kernel centred on each output position: no delay,
// so output sample n is input time n / 48000 exactly. (Chrome's encoder would
// resample 44.1 kHz itself, but shifts the audio by 32 samples.)
//
// Output n lies at input position n * inputRate / 48000. With 44.1 kHz the
// positions repeat every 160 outputs (147 inputs), so the kernel is
// precomputed for each phase.

export const OPUS_RATE = 48000;
const HALF = 24; // taps each side
const BETA = 7; // Kaiser window, about 70 dB stopband
const CUTOFF = 0.95; // of the lower Nyquist: a narrow transition band below it

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
function besselI0(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 50; k++) { term *= (x / (2 * k)) ** 2; sum += term; if (term < 1e-12 * sum) break; }
  return sum;
}

export class StemResampler {
  // frames: the source length; exactly round(frames * 48000 / inputRate) samples come out.
  constructor({inputRate, frames}) {
    if (!Number.isSafeInteger(inputRate) || inputRate < 8000) throw Error('Invalid stem sample rate.');
    const divisor = gcd(inputRate, OPUS_RATE);
    Object.assign(this, {inputRate, step: inputRate / divisor, phases: OPUS_RATE / divisor});
    this.total = Math.round(frames * OPUS_RATE / inputRate);
    this.passthrough = inputRate === OPUS_RATE;
    this.produced = 0;
    this.consumed = 0; // input samples received
    // The input kept for the kernel: from the oldest sample still needed.
    this.start = 0; this.left = new Float32Array(0); this.right = new Float32Array(0);
    if (!this.passthrough) this.kernels = this.makeKernels();
  }

  makeKernels() {
    const {phases} = this, taps = 2 * HALF, kernels = new Float32Array(phases * taps);
    const cutoff = CUTOFF * Math.min(1, OPUS_RATE / this.inputRate); // in input Nyquist units
    const norm = besselI0(BETA);
    for (let phase = 0; phase < phases; phase++) {
      const frac = (phase * this.step % phases) / phases; // output position minus floor, in input samples
      let sum = 0;
      for (let k = 0; k < taps; k++) {
        const x = k - HALF + 1 - frac; // distance from input sample floor + k - HALF + 1
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
        const window = Math.abs(x) >= HALF ? 0 : besselI0(BETA * Math.sqrt(1 - (x / HALF) ** 2)) / norm;
        kernels[phase * taps + k] = cutoff * sinc * window;
        sum += kernels[phase * taps + k];
      }
      for (let k = 0; k < taps; k++) kernels[phase * taps + k] /= sum; // unity gain at DC
    }
    return kernels;
  }

  // One chunk of the source: the 48 kHz samples it completes, {left, right}.
  push(left, right) {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array) || left.length !== right.length) throw Error('Stereo stem channels are misaligned.');
    if (this.passthrough) return this.take(left, right);
    this.append(left, right);
    return this.render(false);
  }

  // The remaining samples, the source followed by silence.
  end() {
    if (this.passthrough) { const rest = this.total - this.produced; this.produced = this.total; return {left: new Float32Array(Math.max(0, rest)), right: new Float32Array(Math.max(0, rest))}; }
    return this.render(true);
  }

  take(left, right) {
    const count = Math.max(0, Math.min(left.length, this.total - this.produced));
    this.produced += count;
    return {left: left.slice(0, count), right: right.slice(0, count)};
  }

  append(left, right) {
    const keep = this.left.length;
    const nextLeft = new Float32Array(keep + left.length), nextRight = new Float32Array(keep + right.length);
    nextLeft.set(this.left); nextLeft.set(left, keep);
    nextRight.set(this.right); nextRight.set(right, keep);
    this.left = nextLeft; this.right = nextRight;
    this.consumed += left.length;
  }

  render(final) {
    const {phases, step, kernels} = this, taps = 2 * HALF;
    // Output n needs input up to floor(n * step / phases) + HALF.
    let count = 0;
    if (final) count = this.total - this.produced;
    else while (this.produced + count < this.total && Math.floor((this.produced + count) * step / phases) + HALF < this.consumed) count++;
    const outLeft = new Float32Array(count), outRight = new Float32Array(count);
    const {left, right, start} = this, length = left.length;
    for (let j = 0; j < count; j++) {
      const n = this.produced + j, position = n * step, base = Math.floor(position / phases), kernel = (n % phases) * taps;
      let sumLeft = 0, sumRight = 0;
      for (let k = 0; k < taps; k++) {
        const index = base - HALF + 1 + k - start;
        if (index < 0 || index >= length) continue; // before the start, or silence after the end
        const weight = kernels[kernel + k];
        sumLeft += left[index] * weight; sumRight += right[index] * weight;
      }
      outLeft[j] = sumLeft; outRight[j] = sumRight;
    }
    this.produced += count;
    // Drop the input no later output needs.
    const oldest = Math.max(0, Math.floor(this.produced * step / phases) - HALF + 1);
    if (oldest > start) { this.left = this.left.slice(oldest - start); this.right = this.right.slice(oldest - start); this.start = oldest; }
    return {left: outLeft, right: outRight};
  }
}
