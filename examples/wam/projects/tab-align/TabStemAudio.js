// Studio stem discovery, bounded excerpt extraction, reference mixing, and resampling (TA3).
// Reads raw source buffers independently of Studio mixer faders, mute, and solo.
// Never transfers or mutates playback AudioBuffers.

export const BEAT_THIS_SAMPLE_RATE = 22050;
export const BEAT_THIS_MAX_DURATION_SEC = 120;
export const DEFAULT_REFERENCE_WEIGHTS = Object.freeze({drums: 0.65, bass: 0.35});
const PEAK_CEILING = 0.98;

export function inferAudioRole(track) {
  const role = String(track?.role || '').toLowerCase();
  if (['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(role)) return role;
  const instrument = String(track?.instrument || '').toLowerCase();
  if (instrument === 'drums' || instrument === 'percussion') return 'drums';
  if (instrument === 'bass') return 'bass';
  if (track?.origin === 'original' || track?.origin === 'legacy') return 'mix';
  const name = String(track?.name || '').toLowerCase();
  if (/\b(drum|drums|batterie|perc)\b/u.test(name)) return 'drums';
  if (/\b(bass|basse)\b/u.test(name)) return 'bass';
  if (/\b(vocal|vocals|voice|voix|chant|sing)\b/u.test(name)) return 'vocals';
  if (/\b(mix|original|master|full)\b/u.test(name)) return 'mix';
  return 'other';
}

function sliceAudioBufferMono(buffer, startSec, endSec) {
  const sr = buffer.sampleRate;
  const startFrame = Math.max(0, Math.min(buffer.length, Math.floor(startSec * sr)));
  const endFrame = Math.max(startFrame, Math.min(buffer.length, Math.ceil(endSec * sr)));
  const length = endFrame - startFrame;
  const out = new Float32Array(length);
  if (!length) return {pcm: out, sampleRate: sr, offsetSec: startFrame / sr, duration: 0};

  const numChannels = Math.max(1, buffer.numberOfChannels || 1);
  const scale = 1 / numChannels;
  for (let ch = 0; ch < numChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) out[i] += data[startFrame + i] * scale;
  }
  return {
    pcm: out,
    sampleRate: sr,
    offsetSec: startFrame / sr,
    duration: length / sr,
  };
}

function slicePreviewEngineMono(engine, trackIndex, startSec, endSec) {
  const sr = engine.sampleRate || 44100;
  const maxFrames = Math.max(0, Number(engine.availableFrames) || 0);
  const startFrame = Math.max(0, Math.min(maxFrames, Math.floor(startSec * sr)));
  const endFrame = Math.max(startFrame, Math.min(maxFrames, Math.ceil(endSec * sr)));
  const length = endFrame - startFrame;
  const out = new Float32Array(length);
  if (!length) return {pcm: out, sampleRate: sr, offsetSec: startFrame / sr, duration: 0};

  for (const chunk of engine.chunks ?? []) {
    const buf = chunk.tracks?.[trackIndex]?.buffer;
    if (!buf) continue;
    const chunkStart = chunk.startFrame;
    const chunkEnd = chunkStart + buf.length;
    if (chunkEnd <= startFrame || chunkStart >= endFrame) continue;

    const copyStart = Math.max(startFrame, chunkStart);
    const copyEnd = Math.min(endFrame, chunkEnd);
    const srcOffset = copyStart - chunkStart;
    const dstOffset = copyStart - startFrame;
    const count = copyEnd - copyStart;
    const numChannels = Math.max(1, buf.numberOfChannels || 1);
    const scale = 1 / numChannels;

    for (let ch = 0; ch < numChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < count; i++) out[dstOffset + i] += data[srcOffset + i] * scale;
    }
  }
  return {
    pcm: out,
    sampleRate: sr,
    offsetSec: startFrame / sr,
    duration: length / sr,
  };
}

export function discoverStudioAudioSources(workspace, player) {
  const sources = [];
  const previewEngine = workspace?.separation?.result?.engine ?? null;

  // 1. Live or stopped progressive separation preview stems (even if unsaved).
  if (previewEngine && previewEngine.availableFrames > 0 && Array.isArray(previewEngine.tracks)) {
    const sr = previewEngine.sampleRate || 44100;
    const availableDuration = previewEngine.availableFrames / sr;
    previewEngine.tracks.forEach((track, idx) => {
      const role = inferAudioRole(track);
      sources.push({
        id: `preview:${track.id ?? role}`,
        label: `${track.name || role} (séparation en cours)`,
        role,
        origin: 'stem',
        sampleRate: sr,
        availableDuration,
        versionKey: `preview:${previewEngine.availableFrames}:${role}`,
        sourceKind: 'preview-chunk',
        extractMono: (startSec, endSec) => slicePreviewEngineMono(previewEngine, idx, startSec, endSec),
      });
    });
  }

  // 2. Loaded project tracks from StudioPlayer (saved stems + original/legacy mix).
  const tracks = workspace?.project?.tracks ?? workspace?.displayTracks ?? [];
  const channels = player?.channels ?? new Map();
  for (const track of tracks) {
    if (track.removedAt) continue;
    const channel = channels.get(track.id);
    const buffer = channel?.buffer ?? null;
    if (!buffer || !buffer.length) continue;
    const role = inferAudioRole(track);
    sources.push({
      id: `track:${track.id}`,
      label: `${track.name || role}${track.origin === 'stem' ? ' (stem)' : ''}`,
      role,
      origin: track.origin ?? 'legacy',
      sampleRate: buffer.sampleRate,
      availableDuration: buffer.duration,
      versionKey: `track:${track.id}:${track.audio?.id ?? track.audio?.url ?? buffer.length}`,
      sourceKind: 'player-buffer',
      extractMono: (startSec, endSec) => sliceAudioBufferMono(buffer, startSec, endSec),
    });
  }

  const pickByRole = (targetRole) =>
    sources.find((s) => s.role === targetRole && s.origin === 'stem')
    ?? sources.find((s) => s.role === targetRole)
    ?? null;

  const drums = pickByRole('drums');
  const bass = pickByRole('bass');
  const other = pickByRole('guitar') ?? pickByRole('other') ?? pickByRole('piano') ?? null;
  const vocals = pickByRole('vocals');
  const mix = sources.find((s) => s.origin === 'original' || s.origin === 'legacy' || s.role === 'mix')
    ?? sources[0]
    ?? null;

  return {sources, drums, bass, other, vocals, mix};
}

export function clampExcerptRange(startSec, endSec, availableDuration, maxDuration = BEAT_THIS_MAX_DURATION_SEC) {
  const avail = Math.max(0, Number(availableDuration) || 0);
  if (avail <= 0) return {valid: false, error: 'Aucune donnée audio disponible pour cette source.'};
  let start = Math.max(0, Math.min(avail, Number(startSec) || 0));
  let end = Number.isFinite(Number(endSec)) && Number(endSec) > 0
    ? Math.min(avail, Number(endSec))
    : Math.min(avail, start + Math.min(45, maxDuration));
  if (end <= start + 1) {
    return {valid: false, error: 'Choisissez une plage audio d’au moins 1 seconde (début < fin).'};
  }
  if (end - start > maxDuration) {
    end = start + maxDuration;
  }
  return {valid: true, startSec: start, endSec: end, duration: end - start};
}

function preventClipping(pcm) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  let gain = 1;
  if (peak > PEAK_CEILING) {
    gain = PEAK_CEILING / peak;
    for (let i = 0; i < pcm.length; i++) pcm[i] *= gain;
  }
  return {peakBefore: peak, gainApplied: gain};
}

export function buildReferenceMix({
  drumsSlice = null,
  bassSlice = null,
  mixSlice = null,
  mode = 'drums+bass',
  weights = DEFAULT_REFERENCE_WEIGHTS,
}) {
  if (mode === 'mix') {
    if (!mixSlice?.pcm?.length) throw new Error('Aucune piste mix original disponible.');
    const pcm = Float32Array.from(mixSlice.pcm);
    const {peakBefore, gainApplied} = preventClipping(pcm);
    return {
      pcm,
      sampleRate: mixSlice.sampleRate,
      offsetSec: mixSlice.offsetSec,
      duration: mixSlice.duration,
      mode: 'mix',
      weights: {mix: 1},
      peakBefore,
      gainApplied,
    };
  }

  if (mode === 'drums') {
    if (!drumsSlice?.pcm?.length) throw new Error('Aucun stem batterie disponible.');
    const pcm = Float32Array.from(drumsSlice.pcm);
    const {peakBefore, gainApplied} = preventClipping(pcm);
    return {
      pcm,
      sampleRate: drumsSlice.sampleRate,
      offsetSec: drumsSlice.offsetSec,
      duration: drumsSlice.duration,
      mode: 'drums',
      weights: {drums: 1},
      peakBefore,
      gainApplied,
    };
  }

  // Default: drums+bass (graceful fallback if only one is available).
  if (drumsSlice?.pcm?.length && bassSlice?.pcm?.length) {
    if (drumsSlice.sampleRate !== bassSlice.sampleRate) {
      throw new Error(`Fréquences différentes entre batterie (${drumsSlice.sampleRate} Hz) et basse (${bassSlice.sampleRate} Hz).`);
    }
    const len = Math.min(drumsSlice.pcm.length, bassSlice.pcm.length);
    const wD = Number.isFinite(weights.drums) ? weights.drums : DEFAULT_REFERENCE_WEIGHTS.drums;
    const wB = Number.isFinite(weights.bass) ? weights.bass : DEFAULT_REFERENCE_WEIGHTS.bass;
    const pcm = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      pcm[i] = wD * drumsSlice.pcm[i] + wB * bassSlice.pcm[i];
    }
    const {peakBefore, gainApplied} = preventClipping(pcm);
    return {
      pcm,
      sampleRate: drumsSlice.sampleRate,
      offsetSec: drumsSlice.offsetSec,
      duration: len / drumsSlice.sampleRate,
      mode: 'drums+bass',
      weights: {drums: wD, bass: wB},
      peakBefore,
      gainApplied,
    };
  }

  if (drumsSlice?.pcm?.length) {
    return buildReferenceMix({drumsSlice, mode: 'drums'});
  }
  if (bassSlice?.pcm?.length) {
    const pcm = Float32Array.from(bassSlice.pcm);
    const {peakBefore, gainApplied} = preventClipping(pcm);
    return {
      pcm,
      sampleRate: bassSlice.sampleRate,
      offsetSec: bassSlice.offsetSec,
      duration: bassSlice.duration,
      mode: 'bass',
      weights: {bass: 1},
      peakBefore,
      gainApplied,
    };
  }
  if (mixSlice?.pcm?.length) {
    return buildReferenceMix({mixSlice, mode: 'mix'});
  }
  throw new Error('Aucune source audio exploitable pour l’analyse.');
}

export function linearResampleMono(pcm, sourceSampleRate, targetSampleRate = BEAT_THIS_SAMPLE_RATE) {
  if (sourceSampleRate === targetSampleRate) return Float32Array.from(pcm);
  const ratio = sourceSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.round(pcm.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(pcm.length - 1, i0 + 1);
    const frac = srcPos - i0;
    out[i] = pcm[i0] * (1 - frac) + pcm[i1] * frac;
  }
  return out;
}

export async function resampleToBeatThisRate(pcm, sourceSampleRate, targetSampleRate = BEAT_THIS_SAMPLE_RATE) {
  if (!pcm?.length) throw new Error('Extrait audio vide.');
  if (sourceSampleRate === targetSampleRate) return Float32Array.from(pcm);

  if (typeof globalThis.OfflineAudioContext === 'function') {
    const targetLength = Math.max(1, Math.round(pcm.length * (targetSampleRate / sourceSampleRate)));
    const offline = new globalThis.OfflineAudioContext(1, targetLength, targetSampleRate);
    const srcBuffer = offline.createBuffer(1, pcm.length, sourceSampleRate);
    srcBuffer.copyToChannel(pcm, 0);
    const source = offline.createBufferSource();
    source.buffer = srcBuffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return Float32Array.from(rendered.getChannelData(0));
  }

  return linearResampleMono(pcm, sourceSampleRate, targetSampleRate);
}
