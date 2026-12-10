// TA3 Beat This! adapter, project-offset time conversion, bar-grid sync builder,
// and lightweight Web Audio grid click preview.
import {BeatThisClient} from '../tempo/BeatThisClient.js';
import {createTempoProposal} from '../tempo/TempoProposal.js';
import {BEAT_THIS_SAMPLE_RATE, BEAT_THIS_MAX_DURATION_SEC, resampleToBeatThisRate} from './TabStemAudio.js';

export const WINDOW_DURATION_SEC = 90;
export const WINDOW_OVERLAP_SEC = 10;

export function planAudioWindows(startSec, endSec, {
  windowSec = WINDOW_DURATION_SEC,
  overlapSec = WINDOW_OVERLAP_SEC,
  maxSingleSec = BEAT_THIS_MAX_DURATION_SEC,
} = {}) {
  const start = Math.max(0, Number(startSec) || 0);
  const end = Math.max(start, Number(endSec) || 0);
  const total = end - start;
  if (total <= 0) return [];
  if (total <= maxSingleSec) {
    return [{index: 0, startSec: start, endSec: end, keepStartSec: start, keepEndSec: end}];
  }
  const step = Math.max(10, windowSec - overlapSec);
  const windows = [];
  for (let pos = start; pos < end - 0.5; pos += step) {
    const winEnd = Math.min(end, pos + windowSec);
    const isFirst = windows.length === 0;
    const isLast = winEnd >= end - 0.25;
    const keepStartSec = isFirst ? pos : pos + overlapSec / 2;
    const keepEndSec = isLast ? winEnd : winEnd - overlapSec / 2;
    windows.push({index: windows.length, startSec: pos, endSec: winEnd, keepStartSec, keepEndSec});
    if (isLast) break;
  }
  return windows;
}

export function stitchWindowedBeatResults(windowResults, {
  rangeStartSec = 0,
  rangeEndSec = 0,
  mode = 'drums+bass',
  sourceIds = [],
  minGapSec = 0.12,
} = {}) {
  const beatsAbs = [];
  const downbeatsAbs = [];
  let backend = 'wasm';
  let model = null;
  let totalMs = 0;

  for (const item of windowResults) {
    const {window, rawResult} = item;
    if (!rawResult) continue;
    backend = rawResult.backend ?? backend;
    model = rawResult.model ?? model;
    totalMs += rawResult.timing?.totalMs ?? 0;

    for (const t of rawResult.beats ?? []) {
      const abs = t + window.startSec;
      if (abs >= window.keepStartSec && abs < window.keepEndSec) {
        if (!beatsAbs.length || abs - beatsAbs[beatsAbs.length - 1] >= minGapSec) {
          beatsAbs.push(abs);
        }
      }
    }
    for (const t of rawResult.downbeats ?? []) {
      const abs = t + window.startSec;
      if (abs >= window.keepStartSec && abs < window.keepEndSec) {
        if (!downbeatsAbs.length || abs - downbeatsAbs[downbeatsAbs.length - 1] >= minGapSec) {
          downbeatsAbs.push(abs);
        }
      }
    }
  }

  beatsAbs.sort((a, b) => a - b);
  downbeatsAbs.sort((a, b) => a - b);

  const duration = Math.max(0.1, rangeEndSec - rangeStartSec);
  const relBeats = beatsAbs.map((t) => t - rangeStartSec).filter((t) => t >= 0 && t < duration);
  const relDownbeats = downbeatsAbs.map((t) => t - rangeStartSec).filter((t) => t >= 0 && t < duration);

  return wrapRawBeatThisResult(
    {
      beats: relBeats,
      downbeats: relDownbeats,
      duration,
      backend,
      model,
      timing: {totalMs, windows: windowResults.length},
    },
    {offsetSec: rangeStartSec, mode, sourceIds},
  );
}

export function wrapRawBeatThisResult(rawResult, {offsetSec = 0, mode = 'drums+bass', sourceIds = []} = {}) {
  const safeOffset = Math.max(0, Number(offsetSec) || 0);
  const rawBeats = Array.isArray(rawResult?.beats) ? rawResult.beats.filter(Number.isFinite) : [];
  const rawDownbeats = Array.isArray(rawResult?.downbeats) ? rawResult.downbeats.filter(Number.isFinite) : [];
  const duration = Number(rawResult?.duration) || 0;
  return {
    offsetSec: safeOffset,
    duration,
    rangeStartSec: safeOffset,
    rangeEndSec: safeOffset + duration,
    mode,
    sourceIds: [...sourceIds],
    backend: rawResult?.backend ?? 'wasm',
    timing: rawResult?.timing ?? null,
    model: rawResult?.model ?? null,
    raw: {
      duration,
      beats: rawBeats,
      downbeats: rawDownbeats,
    },
    // Offset applied once to produce project-domain seconds.
    beatsSec: rawBeats.map((t) => t + safeOffset),
    downbeatsSec: rawDownbeats.map((t) => t + safeOffset),
  };
}

function globalMedianBeatInterval(beats) {
  const diffs = [];
  for (let k = 0; k + 1 < beats.length; k++) {
    const d = beats[k + 1] - beats[k];
    if (d > 0.18 && d < 2.0) diffs.push(d);
  }
  if (!diffs.length) return 0.5;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function localBeatInterval(beats, idx, globalBeatDur = null) {
  const diffs = [];
  const start = Math.max(0, idx - 4);
  const end = Math.min(beats.length - 2, idx + 4);
  for (let k = start; k <= end; k++) {
    const d = beats[k + 1] - beats[k];
    if (d > 0.18 && d < 2.0) diffs.push(d);
  }
  const local = diffs.length ? diffs.sort((a, b) => a - b)[Math.floor(diffs.length / 2)] : (globalBeatDur ?? 0.5);
  // Guard against transient Beat This! double-time flips (~0.5x global beat interval, e.g. quiet hi-hat verses):
  // never let local beat duration collapse to half the global beat period.
  if (globalBeatDur && local < globalBeatDur * 0.62) {
    return Math.min(globalBeatDur, local * 2);
  }
  return local;
}

function nearestIndex(sortedArr, value) {
  let lo = 0;
  let hi = sortedArr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedArr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(sortedArr[lo - 1] - value) <= Math.abs(sortedArr[lo] - value)) {
    return lo - 1;
  }
  return lo;
}

// Regularize raw Beat This! downbeats against the much steadier beat grid:
// 1. Reject spurious rapid downbeats closer than 0.72 * (beatsPerBar * localBeatDur)
//    (e.g. 0.46s, 0.66s, 1.30s false downbeats on heavy riffs / stop-time hits).
// 2. Fill missed downbeats inside gaps >= 1.65 * expectedBarDur by stepping along beatsSec.
export function sanitizeDownbeats(beatsSec, rawDownbeatsSec, {beatsPerBar = 4} = {}) {
  if (!Array.isArray(beatsSec) || beatsSec.length < 2) {
    return Array.isArray(rawDownbeatsSec) ? [...rawDownbeatsSec] : [];
  }
  const bpb = Math.max(2, Math.min(12, Math.round(Number(beatsPerBar) || 4)));
  const raw = Array.isArray(rawDownbeatsSec) && rawDownbeatsSec.length ? rawDownbeatsSec : [beatsSec[0]];
  const globalBeatDur = globalMedianBeatInterval(beatsSec);

  // Step 1: snap each raw downbeat to nearest beat and drop spurious close downbeats (< 0.82 bar).
  const filtered = [];
  for (const t of raw) {
    const bIdx = nearestIndex(beatsSec, t);
    const snapped = beatsSec[bIdx];
    const beatDur = localBeatInterval(beatsSec, bIdx, globalBeatDur);
    const expectedBarDur = beatDur * bpb;
    if (!filtered.length) {
      filtered.push({time: snapped, beatIdx: bIdx});
      continue;
    }
    const prev = filtered[filtered.length - 1];
    const dt = snapped - prev.time;
    if (dt < expectedBarDur * 0.82) continue;
    filtered.push({time: snapped, beatIdx: bIdx});
  }

  // Step 2: fill missed downbeats ONLY across genuinely long gaps (>= 1.75 bar) using beatsSec,
  // so pickups, ritardandos, or 1.5-bar holds are never split into extra fake bars.
  const result = [];
  for (let i = 0; i < filtered.length; i++) {
    const curr = filtered[i];
    if (!result.length) {
      result.push(curr.time);
      continue;
    }
    let prevTime = result[result.length - 1];
    let prevBeatIdx = nearestIndex(beatsSec, prevTime);
    const beatDur = localBeatInterval(beatsSec, prevBeatIdx, globalBeatDur);
    const expectedBarDur = beatDur * bpb;
    const gap = curr.time - prevTime;

    if (gap >= expectedBarDur * 1.75) {
      const barsInGap = Math.max(2, Math.round(gap / expectedBarDur));
      for (let m = 1; m < barsInGap; m++) {
        const targetTime = prevTime + (gap * m) / barsInGap;
        const nearIdx = nearestIndex(beatsSec, targetTime);
        const candidate = Math.abs(beatsSec[nearIdx] - targetTime) <= beatDur * 0.45
          ? beatsSec[nearIdx]
          : targetTime;
        if (candidate > result[result.length - 1] + expectedBarDur * 0.5 && candidate < curr.time - expectedBarDur * 0.5) {
          result.push(candidate);
        }
      }
    }
    result.push(curr.time);
  }

  return result;
}

export function buildGridSyncProposal(wrappedResult, {
  multiplier = 1,
  beatShift = 0,
  beatsPerBar = null,
  startBar = 1,
  globalOffsetSec = 0,
  barCount = Infinity,
} = {}) {
  if (!wrappedResult?.raw?.duration) {
    return {valid: false, error: 'Aucun résultat Beat This! disponible.', syncPoints: []};
  }
  const {raw, offsetSec} = wrappedResult;
  if (!raw.beats.length) {
    return {valid: false, error: 'Aucun temps détecté dans cet extrait audio.', syncPoints: []};
  }

  // Step 1: apply reversible ×2 / ÷2 interpretation on immutable raw events via TempoProposal.
  // Pass beatsPerBar: null so TempoProposal preserves Beat This!'s neural downbeats instead of
  // replacing them with a rigid `i % beatsPerBar === 0` counter (which permanently drifts by 1+
  // beats after any break/fill with a missed beat, and rejects non-3/4 meters like 6/8 or 5/4).
  const baseProposal = createTempoProposal(raw, {multiplier, beatsPerBar: null});
  const beats = baseProposal.beats;
  let downbeats = baseProposal.downbeats;

  // Step 2: if beatShift != 0 (or no downbeats detected), re-anchor downbeats cleanly on the beat grid.
  const shift = Math.trunc(Number(beatShift) || 0);
  if (shift !== 0 || !downbeats.length) {
    const firstDownbeat = downbeats[0] ?? beats[0];
    let baseIdx = beats.indexOf(firstDownbeat);
    if (baseIdx < 0) baseIdx = 0;
    const effectiveBpb = beatsPerBar || inferBeatsPerBar(beats, downbeats) || 4;
    const shiftedIdx = ((baseIdx + shift) % effectiveBpb + effectiveBpb) % effectiveBpb;
    downbeats = beats.filter((_, idx) => (idx - shiftedIdx) % effectiveBpb === 0 && idx >= shiftedIdx);
  }

  if (!downbeats.length) {
    return {valid: false, error: 'Aucun début de mesure (downbeat) détecté dans la plage.', syncPoints: []};
  }

  // Step 3: convert to project-domain seconds (adding offsetSec once) and sanitize spurious downbeats.
  const beatsSec = beats.map((t) => t + offsetSec);
  const rawDownbeatsSec = downbeats.map((t) => t + offsetSec);
  const effectiveBpbForSanitize = beatsPerBar || inferBeatsPerBar(beats, downbeats) || 4;
  const downbeatsSec = sanitizeDownbeats(beatsSec, rawDownbeatsSec, {beatsPerBar: effectiveBpbForSanitize});

  // Step 4: map consecutive downbeats to consecutive GP measures starting at startBar.
  const firstBarIndex = Math.max(0, Math.round(Number(startBar) || 1) - 1);
  const maxBars = Number.isFinite(barCount) && barCount > 0 ? barCount : Infinity;
  const gOffset = Number.isFinite(Number(globalOffsetSec)) ? Number(globalOffsetSec) : 0;

  const syncPoints = [];
  let lastMs = -1;
  for (let i = 0; i < downbeatsSec.length; i++) {
    const barIndex = firstBarIndex + i;
    if (barIndex >= maxBars) break;
    const ms = Math.max(0, Math.round((downbeatsSec[i] + gOffset) * 1000));
    if (ms <= lastMs) continue;
    lastMs = ms;
    syncPoints.push({
      barIndex,
      barPosition: 0,
      barOccurence: 0,
      millisecondOffset: ms,
    });
  }

  if (!syncPoints.length) {
    return {valid: false, error: 'La mesure de départ dépasse le nombre de mesures de la partition.', syncPoints: []};
  }

  return {
    valid: true,
    error: '',
    medianBpm: baseProposal.medianBpm,
    beatsSec,
    downbeatsSec,
    syncPoints,
    startBar: firstBarIndex + 1,
    endBar: firstBarIndex + syncPoints.length,
    mappedBars: syncPoints.length,
    offsetSec,
    rangeStartSec: wrappedResult.rangeStartSec,
    rangeEndSec: wrappedResult.rangeEndSec,
    corrections: {multiplier, beatShift: shift, beatsPerBar, startBar: firstBarIndex + 1, globalOffsetSec: gOffset},
  };
}

function inferBeatsPerBar(beats, downbeats) {
  if (downbeats.length < 2 || beats.length < 4) return 4;
  const counts = [];
  for (let i = 0; i + 1 < downbeats.length; i++) {
    const a = beats.indexOf(downbeats[i]);
    const b = beats.indexOf(downbeats[i + 1]);
    if (a >= 0 && b > a && b - a >= 2 && b - a <= 12) counts.push(b - a);
  }
  if (!counts.length) return 4;
  counts.sort((a, b) => a - b);
  return counts[Math.floor(counts.length / 2)];
}

export class TabBeatThisAdapter {
  constructor({client = null, onProgress = () => {}} = {}) {
    this.onProgress = onProgress;
    this.client = client ?? new BeatThisClient({onProgress: (p) => this.onProgress(p)});
    this.generation = 0;
  }

  async getModelStatus() {
    return this.client.request('status', {});
  }

  async installModel() {
    return this.client.request('install', {});
  }

  async analyseReference({pcm, sampleRate, offsetSec = 0, mode = 'drums+bass', sourceIds = [], backend = 'wasm'}) {
    const gen = ++this.generation;
    const durationSec = pcm.length / sampleRate;
    if (durationSec > BEAT_THIS_MAX_DURATION_SEC + 0.05) {
      throw new Error(`La plage dépasse la limite Beat This! (${BEAT_THIS_MAX_DURATION_SEC} s).`);
    }

    this.onProgress({state: 'preparing-audio', fraction: 0});
    const resampled = await resampleToBeatThisRate(pcm, sampleRate, BEAT_THIS_SAMPLE_RATE);
    if (gen !== this.generation) throw new DOMException('Cancelled', 'AbortError');

    const maxFrames = BEAT_THIS_MAX_DURATION_SEC * BEAT_THIS_SAMPLE_RATE;
    const bounded = resampled.length > maxFrames ? resampled.slice(0, maxFrames) : resampled;

    const rawResult = await this.client.request(
      'analyse',
      {channels: [bounded], sampleRate: BEAT_THIS_SAMPLE_RATE, backend},
      [bounded.buffer],
    );
    if (gen !== this.generation) throw new DOMException('Cancelled', 'AbortError');
    return wrapRawBeatThisResult(rawResult, {offsetSec, mode, sourceIds});
  }

  // Runs Beat This! across the full requested range, automatically using 90s overlapping windows when > 120s.
  async analyseWindowed({
    startSec = 0,
    endSec,
    extractWindowRef,
    mode = 'drums+bass',
    sourceIds = [],
    backend = 'wasm',
  }) {
    const gen = ++this.generation;
    const windows = planAudioWindows(startSec, endSec);
    if (!windows.length) throw new Error('Plage audio invalide.');

    const results = [];
    for (let i = 0; i < windows.length; i++) {
      if (gen !== this.generation) throw new DOMException('Cancelled', 'AbortError');
      const win = windows[i];
      this.onProgress({
        state: 'window-start',
        windowIndex: i + 1,
        windowCount: windows.length,
        startSec: win.startSec,
        endSec: win.endSec,
      });
      const ref = extractWindowRef(win.startSec, win.endSec);
      const resampled = await resampleToBeatThisRate(ref.pcm, ref.sampleRate, BEAT_THIS_SAMPLE_RATE);
      if (gen !== this.generation) throw new DOMException('Cancelled', 'AbortError');

      const maxFrames = BEAT_THIS_MAX_DURATION_SEC * BEAT_THIS_SAMPLE_RATE;
      const bounded = resampled.length > maxFrames ? resampled.slice(0, maxFrames) : resampled;
      const rawResult = await this.client.request(
        'analyse',
        {channels: [bounded], sampleRate: BEAT_THIS_SAMPLE_RATE, backend},
        [bounded.buffer],
      );
      if (gen !== this.generation) throw new DOMException('Cancelled', 'AbortError');
      results.push({window: win, rawResult});
    }

    return stitchWindowedBeatResults(results, {
      rangeStartSec: startSec,
      rangeEndSec: endSec,
      mode,
      sourceIds,
    });
  }

  cancel() {
    this.generation++;
    this.client.cancel();
  }

  dispose() {
    this.generation++;
    this.client.dispose();
  }
}

// Lightweight Web Audio click preview for verifying the detected beat/downbeat grid against Studio playback.
export class TabGridClickPreview {
  constructor({context, player}) {
    this.context = context;
    this.player = player;
    this.enabled = false;
    this.beatsSec = [];
    this.downbeatSet = new Set();
    this.lastPosSec = null;
  }

  setGrid(beatsSec = [], downbeatsSec = []) {
    this.beatsSec = Array.isArray(beatsSec) ? beatsSec : [];
    this.downbeatSet = new Set((downbeatsSec ?? []).map((t) => Math.round(t * 1000)));
    this.lastPosSec = null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.lastPosSec = null;
  }

  reset() {
    this.lastPosSec = null;
  }

  // Called from the existing visual tracking tick (no extra timers or audio allocations when disabled).
  onAudioPosition(posSec) {
    if (!this.enabled || !this.context || !this.player?.playing || !this.beatsSec.length) {
      this.lastPosSec = null;
      return;
    }
    if (this.lastPosSec === null || posSec < this.lastPosSec || posSec - this.lastPosSec > 0.25) {
      this.lastPosSec = posSec;
      return;
    }
    const prev = this.lastPosSec;
    this.lastPosSec = posSec;

    for (let i = 0; i < this.beatsSec.length; i++) {
      const t = this.beatsSec[i];
      if (t > prev && t <= posSec) {
        const isDownbeat = this.downbeatSet.has(Math.round(t * 1000));
        this.triggerClick(isDownbeat);
        break;
      }
    }
  }

  triggerClick(accent) {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    gain.gain.setValueAtTime(accent ? 0.16 : 0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.04);
  }
}
