// A separated stem as an Ogg Opus file (192 kbit/s stereo): about 15 times
// smaller than the Float32 WAV, decoded sample-aligned by Chrome and Safari.
// The source is converted to 48 kHz first (StemResampler) so the browser's
// encoder does not resample it with a delay; silence after the source covers
// the encoder's priming, which the last Ogg page trims again.
import {OggOpusWriter, opusSamples} from './OggOpus.js';
import {OPUS_RATE, StemResampler} from './StemResampler.js';

export const STEM_OPUS_CONFIG = Object.freeze({codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: 2, bitrate: 192000});
const PADDING = 2 * 960; // 48 kHz samples of silence after the source: more than the pre-skip
const MAX_QUEUE = 8; // encode calls in flight before push() waits

// Whether this browser encodes stems as Opus (WebCodecs); false means WAV.
export async function stemOpusSupported(Encoder = globalThis.AudioEncoder) {
  try { return typeof Encoder === 'function' && Boolean((await Encoder.isConfigSupported(STEM_OPUS_CONFIG)).supported); }
  catch { return false; }
}

export class StemOpusCore {
  // Encoder/AudioDataType: WebCodecs (replaced in tests).
  constructor({frames, sampleRate, Encoder = globalThis.AudioEncoder, AudioDataType = globalThis.AudioData}) {
    if (!Number.isSafeInteger(frames) || frames < 1) throw Error('Invalid stem length.');
    Object.assign(this, {frames, sampleRate, AudioDataType});
    this.resampler = new StemResampler({inputRate: sampleRate, frames});
    this.pages = [];
    this.writer = null;
    this.written = 0; // 48 kHz samples sent to the encoder
    this.error = null;
    this.encoder = new Encoder({
      output: (chunk, metadata) => {
        try {
          if (!this.writer) {
            this.writer = new OggOpusWriter({description: metadata?.decoderConfig?.description});
            this.pages.push(...this.writer.header());
          }
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          this.pages.push(...this.writer.push(bytes));
        } catch (error) { this.error ??= error; }
      },
      error: (error) => { this.error ??= error; },
    });
    this.encoder.configure(STEM_OPUS_CONFIG);
  }

  // One chunk of the source (Float32Array per channel, at sampleRate).
  async push(left, right) {
    this.check();
    const out = this.resampler.push(left, right);
    this.encode(out.left, out.right);
    while (this.encoder.encodeQueueSize > MAX_QUEUE) await new Promise((resolve) => setTimeout(resolve, 0));
    this.check();
  }

  // The Ogg Opus file's bytes, in pages (Uint8Array[]).
  async finish() {
    this.check();
    const rest = this.resampler.end();
    this.encode(rest.left, rest.right);
    this.encode(new Float32Array(PADDING), new Float32Array(PADDING));
    await this.encoder.flush();
    this.encoder.close();
    this.check();
    if (!this.writer) throw Error('The Opus encoder produced no audio.');
    this.pages.push(...this.writer.end(opusSamples(this.frames, this.sampleRate)));
    return this.pages;
  }

  encode(left, right) {
    if (!left.length) return;
    const data = new Float32Array(left.length * 2);
    data.set(left); data.set(right, left.length);
    const audio = new this.AudioDataType({format: 'f32-planar', sampleRate: OPUS_RATE, numberOfFrames: left.length, numberOfChannels: 2,
      timestamp: Math.round(this.written / OPUS_RATE * 1e6), data});
    this.written += left.length;
    this.encoder.encode(audio);
    audio.close?.();
  }

  check() { if (this.error) throw this.error instanceof Error ? this.error : Error(String(this.error)); }

  close() { try { if (this.encoder.state !== 'closed') this.encoder.close(); } catch { /* Already closed. */ } }
}
