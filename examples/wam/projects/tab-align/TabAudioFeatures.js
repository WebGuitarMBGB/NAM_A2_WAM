// TA4: Pure-JS audio feature extraction for bass (chroma + low-register onsets)
// and drums (kick/snare/hi-hat band envelopes + activity), synchronized to Beat This! bars.

const FFT_SIZE = 2048;
const HOP_SIZE = 512;

let cachedHann = null;
function hannWindow(size) {
  if (cachedHann && cachedHann.length === size) return cachedHann;
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }
  cachedHann = w;
  return w;
}

// In-place radix-2 Cooley-Tukey FFT.
export function fftRadix2(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
}

function l2Normalize(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  if (sum <= 1e-12) return vec;
  const inv = 1 / Math.sqrt(sum);
  for (let i = 0; i < vec.length; i++) vec[i] *= inv;
  return vec;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function buildAudioBarIntervals(downbeatsSec, excerptEndSec) {
  if (!Array.isArray(downbeatsSec) || !downbeatsSec.length) return [];
  const durs = [];
  for (let i = 0; i + 1 < downbeatsSec.length; i++) {
    const d = downbeatsSec[i + 1] - downbeatsSec[i];
    if (d > 0.2 && d < 10) durs.push(d);
  }
  const medianDur = durs.length ? percentile(durs, 0.5) : 2.0;

  const intervals = [];
  for (let i = 0; i < downbeatsSec.length; i++) {
    const startSec = downbeatsSec[i];
    const endSec = i + 1 < downbeatsSec.length
      ? downbeatsSec[i + 1]
      : Math.min(excerptEndSec, startSec + medianDur);
    if (endSec > startSec + 0.15) {
      intervals.push({index: i, startSec, endSec});
    }
  }
  return intervals;
}

function computeBassSegmentFeatures(pcm, sampleRate, startFrame, endFrame, substeps) {
  const chroma = new Array(12).fill(0);
  const onsets = new Array(substeps).fill(0);
  const len = Math.max(0, endFrame - startFrame);
  if (!pcm || len < 64) return {bassChroma: chroma, bassOnsets: onsets, rawEnergy: 0};

  // Decimate bass to ~11025 Hz and use 4096-pt FFT (~2.69 Hz/bin) so low bass semitones
  // (E1 = 41.2 Hz vs F1 = 43.65 Hz) resolve cleanly without smearing across adjacent pitch classes.
  const decim = Math.max(1, Math.round(sampleRate / 11025));
  const effSr = sampleRate / decim;
  const dLen = Math.floor(len / decim);
  if (dLen < 32) return {bassChroma: chroma, bassOnsets: onsets, rawEnergy: 0};

  const decimated = new Float32Array(dLen);
  const invDecim = 1 / decim;
  for (let i = 0; i < dLen; i++) {
    let acc = 0;
    const base = startFrame + i * decim;
    for (let k = 0; k < decim; k++) acc += pcm[base + k];
    decimated[i] = acc * invDecim;
  }

  const bassFft = 4096;
  const bassHop = 1024;
  const win = hannWindow(bassFft);
  const re = new Float32Array(bassFft);
  const im = new Float32Array(bassFft);
  const binHz = effSr / bassFft;
  const minBin = Math.max(1, Math.floor(32 / binHz));
  const maxBin = Math.min((bassFft >> 1) - 2, Math.ceil(600 / binHz));

  let totalEnergy = 0;
  let frames = 0;
  const prevMag = new Float32Array(maxBin + 2);
  const magBuf = new Float32Array(maxBin + 2);

  for (let pos = 0; pos < dLen; pos += bassHop) {
    re.fill(0);
    im.fill(0);
    const copyLen = Math.min(bassFft, dLen - pos);
    if (copyLen < 32) break;
    // Apply Hann window scaled to actual copyLen so short segments keep crisp spectral peaks.
    for (let i = 0; i < copyLen; i++) {
      const w = copyLen === bassFft ? win[i] : 0.5 * (1 - Math.cos((2 * Math.PI * i) / (copyLen - 1)));
      re[i] = decimated[pos + i] * w;
    }
    fftRadix2(re, im);

    const step = Math.min(substeps - 1, Math.max(0, Math.floor((pos / dLen) * substeps)));
    let flux = 0;
    for (let b = minBin - 1; b <= maxBin + 1; b++) {
      magBuf[b] = Math.hypot(re[b], im[b]);
    }
    for (let b = minBin; b <= maxBin; b++) {
      const mag = magBuf[b];
      const diff = mag - prevMag[b];
      if (diff > 0) flux += diff;
      prevMag[b] = mag;
      totalEnergy += mag * mag;

      // Only accumulate local spectral peaks (with parabolic frequency interpolation) for clean bass chroma.
      if (mag > magBuf[b - 1] && mag >= magBuf[b + 1] && mag > 1e-4) {
        const denom = magBuf[b - 1] - 2 * mag + magBuf[b + 1];
        const delta = Math.abs(denom) > 1e-12 ? 0.5 * (magBuf[b - 1] - magBuf[b + 1]) / denom : 0;
        const freq = (b + Math.max(-0.5, Math.min(0.5, delta))) * binHz;
        const regWeight = freq <= 250 ? 1.0 : 0.45;
        const midi = 69 + 12 * Math.log2(freq / 440);
        const pc = ((Math.round(midi) % 12) + 12) % 12;
        chroma[pc] += mag * regWeight;
      }
    }
    onsets[step] += flux;
    frames++;
  }

  l2Normalize(chroma);
  l2Normalize(onsets);
  return {
    bassChroma: chroma,
    bassOnsets: onsets,
    rawEnergy: frames ? Math.sqrt(totalEnergy / frames) : 0,
  };
}

function computeDrumSegmentFeatures(pcm, sampleRate, startFrame, endFrame, substeps) {
  const kick = new Array(substeps).fill(0);
  const snare = new Array(substeps).fill(0);
  const hat = new Array(substeps).fill(0);
  const onsets = new Array(substeps).fill(0);
  const len = Math.max(0, endFrame - startFrame);
  if (!pcm || len < 64) {
    return {drumKick: kick, drumSnare: snare, drumHat: hat, drumOnsets: onsets, rawEnergy: 0};
  }

  const win = hannWindow(FFT_SIZE);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const binHz = sampleRate / FFT_SIZE;
  const nyquistBin = (FFT_SIZE >> 1) - 1;

  const k0 = Math.max(1, Math.floor(40 / binHz));
  const k1 = Math.min(nyquistBin, Math.ceil(150 / binHz));
  const s0 = Math.max(1, Math.floor(180 / binHz));
  const s1 = Math.min(nyquistBin, Math.ceil(1400 / binHz));
  const h0 = Math.max(1, Math.floor(4000 / binHz));
  const h1 = Math.min(nyquistBin, Math.ceil(10000 / binHz));

  const prevMag = new Float32Array(nyquistBin + 1);
  let totalEnergy = 0;
  let frames = 0;

  for (let pos = startFrame; pos + 64 < endFrame; pos += HOP_SIZE) {
    re.fill(0);
    im.fill(0);
    const copyLen = Math.min(FFT_SIZE, endFrame - pos);
    for (let i = 0; i < copyLen; i++) re[i] = pcm[pos + i] * win[i];
    fftRadix2(re, im);

    const step = Math.min(substeps - 1, Math.max(0, Math.floor(((pos - startFrame) / len) * substeps)));
    let kf = 0;
    let sf = 0;
    let hf = 0;

    for (let b = k0; b <= h1; b++) {
      const mag = Math.hypot(re[b], im[b]);
      const flux = Math.max(0, mag - prevMag[b]);
      prevMag[b] = mag;
      totalEnergy += mag * mag;
      if (b >= k0 && b <= k1) kf += flux;
      else if (b >= s0 && b <= s1) sf += flux;
      else if (b >= h0 && b <= h1) hf += flux;
    }

    kick[step] += kf;
    snare[step] += sf;
    hat[step] += hf;
    onsets[step] += kf + sf + hf;
    frames++;
  }

  l2Normalize(kick);
  l2Normalize(snare);
  l2Normalize(hat);
  l2Normalize(onsets);
  return {
    drumKick: kick,
    drumSnare: snare,
    drumHat: hat,
    drumOnsets: onsets,
    rawEnergy: frames ? Math.sqrt(totalEnergy / frames) : 0,
  };
}

function computeHarmonySegmentFeatures(pcm, sampleRate, startFrame, endFrame, substeps) {
  const chroma = new Array(12).fill(0);
  const onsets = new Array(substeps).fill(0);
  const len = Math.max(0, endFrame - startFrame);
  if (!pcm || len < 64) return {harmonyChroma: chroma, harmonyOnsets: onsets, rawEnergy: 0};

  const win = hannWindow(FFT_SIZE);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const binHz = sampleRate / FFT_SIZE;
  const minBin = Math.max(1, Math.floor(110 / binHz));
  const maxBin = Math.min((FFT_SIZE >> 1) - 2, Math.ceil(2200 / binHz));

  const prevMag = new Float32Array(maxBin + 2);
  const magBuf = new Float32Array(maxBin + 2);
  let totalEnergy = 0;
  let frames = 0;

  for (let pos = startFrame; pos + 64 < endFrame; pos += HOP_SIZE) {
    re.fill(0);
    im.fill(0);
    const copyLen = Math.min(FFT_SIZE, endFrame - pos);
    for (let i = 0; i < copyLen; i++) re[i] = pcm[pos + i] * win[i];
    fftRadix2(re, im);

    const step = Math.min(substeps - 1, Math.max(0, Math.floor(((pos - startFrame) / len) * substeps)));
    let flux = 0;
    for (let b = minBin - 1; b <= maxBin + 1; b++) magBuf[b] = Math.hypot(re[b], im[b]);
    for (let b = minBin; b <= maxBin; b++) {
      const mag = magBuf[b];
      const diff = mag - prevMag[b];
      if (diff > 0) flux += diff;
      prevMag[b] = mag;
      totalEnergy += mag * mag;

      if (mag > magBuf[b - 1] && mag >= magBuf[b + 1] && mag > 1e-4) {
        const denom = magBuf[b - 1] - 2 * mag + magBuf[b + 1];
        const delta = Math.abs(denom) > 1e-12 ? 0.5 * (magBuf[b - 1] - magBuf[b + 1]) / denom : 0;
        const freq = (b + Math.max(-0.5, Math.min(0.5, delta))) * binHz;
        const midi = 69 + 12 * Math.log2(freq / 440);
        const pc = ((Math.round(midi) % 12) + 12) % 12;
        chroma[pc] += mag;
      }
    }
    onsets[step] += flux;
    frames++;
  }

  l2Normalize(chroma);
  l2Normalize(onsets);
  return {
    harmonyChroma: chroma,
    harmonyOnsets: onsets,
    rawEnergy: frames ? Math.sqrt(totalEnergy / frames) : 0,
  };
}

function segmentRms(pcm, startFrame, endFrame) {
  if (!pcm || endFrame <= startFrame) return 0;
  const s = Math.max(0, startFrame);
  const e = Math.min(pcm.length, endFrame);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / (e - s));
}

function combinedSegmentRms({bassPcm, drumsPcm, otherPcm}, startFrame, endFrame) {
  let maxRms = 0;
  if (bassPcm) maxRms = Math.max(maxRms, segmentRms(bassPcm, startFrame, endFrame));
  if (drumsPcm) maxRms = Math.max(maxRms, segmentRms(drumsPcm, startFrame, endFrame));
  if (otherPcm) maxRms = Math.max(maxRms, segmentRms(otherPcm, startFrame, endFrame));
  return maxRms;
}

// When Beat This! misses the first 1+ active bars of a track (e.g. downbeatsSec[0] = 4.52 s
// while drums/bass/guitar are already playing from t = 0), step backwards by the initial
// median bar duration and prepend only bars that contain real musical energy (not silence).
export function backfillLeadingDownbeats(downbeatsSec, {
  bassPcm = null,
  drumsPcm = null,
  otherPcm = null,
  sampleRate = 44100,
  offsetSec = 0,
  maxBackfillBars = 8,
} = {}) {
  const valid = (downbeatsSec ?? []).filter(Number.isFinite).sort((a, b) => a - b);
  if (valid.length < 2) return valid;

  const diffs = [];
  const limit = Math.min(valid.length - 1, 8);
  for (let i = 0; i < limit; i++) {
    const d = valid[i + 1] - valid[i];
    if (d > 0.3 && d < 8) diffs.push(d);
  }
  if (!diffs.length) return valid;
  diffs.sort((a, b) => a - b);
  const barDur = diffs[Math.floor(diffs.length / 2)];

  const firstDb = valid[0];
  if (firstDb - offsetSec < barDur * 0.85) return valid;

  const refRmsList = [];
  const refCount = Math.min(valid.length - 1, 12);
  for (let i = 0; i < refCount; i++) {
    const sf = Math.floor((valid[i] - offsetSec) * sampleRate);
    const ef = Math.ceil((valid[i + 1] - offsetSec) * sampleRate);
    refRmsList.push(combinedSegmentRms({bassPcm, drumsPcm, otherPcm}, sf, ef));
  }
  const refRms = percentile(refRmsList, 0.5);
  if (refRms <= 1e-5) return valid;

  const prepended = [];
  let cursor = firstDb;
  for (let k = 0; k < maxBackfillBars; k++) {
    const prev = cursor - barDur;
    if (prev < offsetSec - barDur * 0.15) break;
    const clampedStart = Math.max(offsetSec, prev);
    const sf = Math.floor((clampedStart - offsetSec) * sampleRate);
    const ef = Math.ceil((cursor - offsetSec) * sampleRate);
    const rms = combinedSegmentRms({bassPcm, drumsPcm, otherPcm}, sf, ef);
    if (rms < refRms * 0.12) break;
    prepended.push(clampedStart);
    cursor = clampedStart;
    if (cursor - offsetSec < barDur * 0.85) break;
  }

  if (!prepended.length) return valid;
  prepended.reverse();
  return [...prepended, ...valid];
}

// Shift a sanitized downbeat sequence by `shift` beats along `beatsSec` (for automatic beat-phase selection
// when Beat This! swaps beat 1 and beat 3 on syncopated grooves).
export function shiftDownbeatsByBeats(beatsSec, downbeatsSec, shift) {
  const s = Math.trunc(Number(shift) || 0);
  if (s === 0 || !Array.isArray(beatsSec) || beatsSec.length < 2 || !Array.isArray(downbeatsSec) || !downbeatsSec.length) {
    return Array.isArray(downbeatsSec) ? [...downbeatsSec] : [];
  }
  const nearestBeatIdx = (t) => {
    let lo = 0;
    let hi = beatsSec.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (beatsSec[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(beatsSec[lo - 1] - t) <= Math.abs(beatsSec[lo] - t)) return lo - 1;
    return lo;
  };

  const shifted = [];
  for (const t of downbeatsSec) {
    const targetIdx = nearestBeatIdx(t) + s;
    if (targetIdx < 0 || targetIdx >= beatsSec.length) continue;
    const cand = beatsSec[targetIdx];
    if (!shifted.length || cand > shifted[shifted.length - 1] + 0.15) {
      shifted.push(cand);
    }
  }
  return shifted;
}

function computeVocalSegmentFeatures(pcm, startFrame, endFrame, substeps) {
  const onsets = new Array(substeps).fill(0);
  const len = Math.max(0, endFrame - startFrame);
  if (!pcm || len < 32) return {vocalOnsets: onsets, rawEnergy: 0};
  const stepLen = Math.max(1, Math.floor(len / substeps));
  let totalSq = 0;
  for (let s = 0; s < substeps; s++) {
    const a = startFrame + s * stepLen;
    const b = s === substeps - 1 ? endFrame : Math.min(endFrame, a + stepLen);
    let sq = 0;
    for (let i = a; i < b; i++) {
      const v = pcm[i];
      sq += v * v;
    }
    totalSq += sq;
    onsets[s] = b > a ? Math.sqrt(sq / (b - a)) : 0;
  }
  l2Normalize(onsets);
  return {vocalOnsets: onsets, rawEnergy: Math.sqrt(totalSq / len)};
}

export function extractAudioBarFeatures({
  bassPcm = null,
  drumsPcm = null,
  otherPcm = null,
  vocalsPcm = null,
  sampleRate,
  downbeatsSec,
  offsetSec = 0,
  substeps = 4,
}) {
  const refLen = Math.max(bassPcm?.length ?? 0, drumsPcm?.length ?? 0, otherPcm?.length ?? 0, vocalsPcm?.length ?? 0);
  const excerptEndSec = offsetSec + refLen / sampleRate;
  const effectiveDownbeats = backfillLeadingDownbeats(downbeatsSec, {
    bassPcm,
    drumsPcm,
    otherPcm,
    sampleRate,
    offsetSec,
  });
  const intervals = buildAudioBarIntervals(effectiveDownbeats, excerptEndSec);
  if (!intervals.length) return {bars: [], hasBass: false, hasDrums: false, hasHarmony: false, hasVocals: false, substeps};

  const rawBars = intervals.map((bar) => {
    const startFrame = Math.max(0, Math.floor((bar.startSec - offsetSec) * sampleRate));
    const endFrame = Math.min(refLen, Math.ceil((bar.endSec - offsetSec) * sampleRate));
    const bass = bassPcm
      ? computeBassSegmentFeatures(bassPcm, sampleRate, startFrame, endFrame, substeps)
      : {bassChroma: new Array(12).fill(0), bassOnsets: new Array(substeps).fill(0), rawEnergy: 0};
    const drums = drumsPcm
      ? computeDrumSegmentFeatures(drumsPcm, sampleRate, startFrame, endFrame, substeps)
      : {
        drumKick: new Array(substeps).fill(0),
        drumSnare: new Array(substeps).fill(0),
        drumHat: new Array(substeps).fill(0),
        drumOnsets: new Array(substeps).fill(0),
        rawEnergy: 0,
      };
    const harmony = otherPcm
      ? computeHarmonySegmentFeatures(otherPcm, sampleRate, startFrame, endFrame, substeps)
      : {harmonyChroma: new Array(12).fill(0), harmonyOnsets: new Array(substeps).fill(0), rawEnergy: 0};
    const vocals = vocalsPcm
      ? computeVocalSegmentFeatures(vocalsPcm, startFrame, endFrame, substeps)
      : {vocalOnsets: new Array(substeps).fill(0), rawEnergy: 0};
    return {bar, bass, drums, harmony, vocals};
  });

  const bassRef = percentile(rawBars.map((r) => r.bass.rawEnergy), 0.9);
  const drumsRef = percentile(rawBars.map((r) => r.drums.rawEnergy), 0.9);
  const harmonyRef = percentile(rawBars.map((r) => r.harmony.rawEnergy), 0.9);
  const vocalsRef = percentile(rawBars.map((r) => r.vocals.rawEnergy), 0.9);
  const medDur = Math.max(0.2, percentile(rawBars.map((r) => r.bar.endSec - r.bar.startSec), 0.5));

  const bars = rawBars.map(({bar, bass, drums, harmony, vocals}) => ({
    index: bar.index,
    startSec: bar.startSec,
    endSec: bar.endSec,
    durationSec: bar.endSec - bar.startSec,
    relDuration: (bar.endSec - bar.startSec) / medDur,
    bassChroma: bass.bassChroma,
    bassOnsets: bass.bassOnsets,
    bassActivity: bassRef > 1e-6 ? Math.min(1, bass.rawEnergy / bassRef) : 0,
    drumKick: drums.drumKick,
    drumSnare: drums.drumSnare,
    drumHat: drums.drumHat,
    drumOnsets: drums.drumOnsets,
    drumActivity: drumsRef > 1e-6 ? Math.min(1, drums.rawEnergy / drumsRef) : 0,
    harmonyChroma: harmony.harmonyChroma,
    harmonyOnsets: harmony.harmonyOnsets,
    harmonyActivity: harmonyRef > 1e-6 ? Math.min(1, harmony.rawEnergy / harmonyRef) : 0,
    vocalOnsets: vocals.vocalOnsets,
    vocalActivity: vocalsRef > 1e-6 ? Math.min(1, vocals.rawEnergy / vocalsRef) : 0,
  }));

  return {
    bars,
    substeps,
    hasBass: bassRef > 1e-6,
    hasDrums: drumsRef > 1e-6,
    hasHarmony: harmonyRef > 1e-6,
    hasVocals: vocalsRef > 1e-5,
  };
}
