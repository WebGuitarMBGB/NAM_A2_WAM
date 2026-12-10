// TA4: Extract played measure order (including repeats & alternate endings)
// and bass/drum musical features from an alphaTab Score.

const KICK_MIDI = new Set([35, 36]);
const SNARE_MIDI = new Set([37, 38, 39, 40]);
const HAT_CYMBAL_MIDI = new Set([42, 44, 46, 49, 51, 52, 53, 55, 57, 59]);

function medianValue(values, fallback = 2.0) {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!valid.length) return fallback;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

export function extractPlayedBars(score, alphaTab = null) {
  const masterBars = Array.isArray(score?.masterBars) ? score.masterBars : [];
  if (!masterBars.length) return [];

  const attachTempoDurations = (bars) => {
    let bpm = Number.isFinite(score?.tempo) && score.tempo > 0 ? score.tempo : 120;
    const withDur = bars.map((entry) => {
      const mb = masterBars[entry.barIndex];
      const autoBpm = mb?.tempoAutomations?.find((a) => Number.isFinite(a?.value) && a.value > 0)?.value;
      if (autoBpm) bpm = autoBpm;
      const expectedDurationSec = (entry.durationTicks / 960) * (60 / bpm);
      return {...entry, bpm, expectedDurationSec};
    });
    const med = medianValue(withDur.map((b) => b.expectedDurationSec), 2.0);
    return withDur.map((b) => ({...b, relDuration: b.expectedDurationSec / med}));
  };

  if (alphaTab?.midi?.MidiFileGenerator && alphaTab?.midi?.AlphaSynthMidiFileHandler && alphaTab?.midi?.MidiFile) {
    try {
      const settings = new alphaTab.Settings();
      const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile());
      const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
      generator.generate();
      const lookupBars = generator.tickLookup?.masterBars ?? [];
      if (lookupBars.length) {
        const seen = new Map();
        const raw = lookupBars.map((entry, playIndex) => {
          const mb = entry.masterBar;
          const barIndex = mb.index;
          const occ = seen.get(barIndex) || 0;
          seen.set(barIndex, occ + 1);
          return {
            playIndex,
            barIndex,
            barOccurence: occ,
            startTick: entry.start,
            endTick: entry.end,
            durationTicks: Math.max(1, entry.end - entry.start),
            timeSignatureNumerator: mb.timeSignatureNumerator || 4,
            timeSignatureDenominator: mb.timeSignatureDenominator || 4,
          };
        });
        return attachTempoDurations(raw);
      }
    } catch {
      // Fall back to linear masterBars order if MidiFileGenerator fails on a partial mock.
    }
  }

  let tick = 0;
  const raw = masterBars.map((mb, idx) => {
    const num = mb.timeSignatureNumerator || 4;
    const den = mb.timeSignatureDenominator || 4;
    const dur = Math.round(960 * num * (4 / den));
    const entry = {
      playIndex: idx,
      barIndex: Number.isInteger(mb.index) ? mb.index : idx,
      barOccurence: 0,
      startTick: tick,
      endTick: tick + dur,
      durationTicks: Math.max(1, dur),
      timeSignatureNumerator: num,
      timeSignatureDenominator: den,
    };
    tick += dur;
    return entry;
  });
  return attachTempoDurations(raw);
}

function l2Normalize(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  if (sum <= 1e-12) return vec;
  const inv = 1 / Math.sqrt(sum);
  for (let i = 0; i < vec.length; i++) vec[i] *= inv;
  return vec;
}

function drumCategory(track, note) {
  let midi = note?.realValue;
  if (Number.isInteger(note?.percussionArticulation) && track?.percussionArticulations) {
    const art = track.percussionArticulations[note.percussionArticulation];
    if (Number.isInteger(art?.outputMidiNumber)) midi = art.outputMidiNumber;
  }
  if (KICK_MIDI.has(midi)) return 'kick';
  if (SNARE_MIDI.has(midi)) return 'snare';
  if (HAT_CYMBAL_MIDI.has(midi)) return 'hat';
  if (Number.isInteger(midi)) {
    if (midi <= 41) return 'kick';
    if (midi <= 50) return 'snare';
    return 'hat';
  }
  return 'other';
}

function extractBarBassFeatures(track, barIndex, durationTicks, substeps) {
  const chroma = new Array(12).fill(0);
  const onsets = new Array(substeps).fill(0);
  let activeWeight = 0;

  const staff = track?.staves?.[0];
  const bar = staff?.bars?.[barIndex];
  if (!bar) return {bassChroma: chroma, bassOnsets: onsets, bassActivity: 0};

  for (const voice of bar.voices ?? []) {
    if (voice.isEmpty) continue;
    for (const beat of voice.beats ?? []) {
      if (beat.isRest || !beat.notes?.length) continue;
      const startTick = Number(beat.playbackStart ?? beat.absolutePlaybackStart ?? 0);
      const barTick = startTick >= durationTicks ? (startTick % durationTicks) : Math.max(0, startTick);
      const step = Math.min(substeps - 1, Math.max(0, Math.floor((barTick / durationTicks) * substeps)));
      const durWeight = Math.max(0.1, Number(beat.playbackDuration || 480) / durationTicks);

      let hasNewAttack = false;
      for (const note of beat.notes) {
        if (note.isDead || note.isGhost) continue;
        const midi = Number(note.realValue);
        if (Number.isFinite(midi) && midi > 0) {
          chroma[((midi % 12) + 12) % 12] += durWeight;
          activeWeight += durWeight;
        }
        if (!note.isTieDestination) hasNewAttack = true;
      }
      if (hasNewAttack) onsets[step] = Math.min(1, onsets[step] + 1);
    }
  }

  l2Normalize(chroma);
  l2Normalize(onsets);
  return {
    bassChroma: chroma,
    bassOnsets: onsets,
    bassActivity: Math.min(1, activeWeight),
  };
}

function extractBarDrumFeatures(track, barIndex, durationTicks, substeps) {
  const kick = new Array(substeps).fill(0);
  const snare = new Array(substeps).fill(0);
  const hat = new Array(substeps).fill(0);
  const onsets = new Array(substeps).fill(0);
  let hits = 0;

  const staff = track?.staves?.[0];
  const bar = staff?.bars?.[barIndex];
  if (!bar) {
    return {drumKick: kick, drumSnare: snare, drumHat: hat, drumOnsets: onsets, drumActivity: 0};
  }

  for (const voice of bar.voices ?? []) {
    if (voice.isEmpty) continue;
    for (const beat of voice.beats ?? []) {
      if (beat.isRest || !beat.notes?.length) continue;
      const startTick = Number(beat.playbackStart ?? beat.absolutePlaybackStart ?? 0);
      const barTick = startTick >= durationTicks ? (startTick % durationTicks) : Math.max(0, startTick);
      const step = Math.min(substeps - 1, Math.max(0, Math.floor((barTick / durationTicks) * substeps)));

      for (const note of beat.notes) {
        if (note.isTieDestination) continue;
        const cat = drumCategory(track, note);
        if (cat === 'kick') kick[step] += 1;
        else if (cat === 'snare') snare[step] += 1;
        else if (cat === 'hat') hat[step] += 1;
        onsets[step] += 1;
        hits += 1;
      }
    }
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
    drumActivity: Math.min(1, hits / 4),
  };
}

function extractBarHarmonyFeatures(harmonyTracks, barIndex, durationTicks, substeps) {
  const chroma = new Array(12).fill(0);
  const onsets = new Array(substeps).fill(0);
  let activeWeight = 0;
  if (!harmonyTracks?.length) return {harmonyChroma: chroma, harmonyOnsets: onsets, harmonyActivity: 0};

  for (const track of harmonyTracks) {
    const staff = track?.staves?.[0];
    const bar = staff?.bars?.[barIndex];
    if (!bar) continue;
    for (const voice of bar.voices ?? []) {
      if (voice.isEmpty) continue;
      for (const beat of voice.beats ?? []) {
        if (beat.isRest || !beat.notes?.length) continue;
        const startTick = Number(beat.playbackStart ?? beat.absolutePlaybackStart ?? 0);
        const barTick = startTick >= durationTicks ? (startTick % durationTicks) : Math.max(0, startTick);
        const step = Math.min(substeps - 1, Math.max(0, Math.floor((barTick / durationTicks) * substeps)));
        const durWeight = Math.max(0.1, Number(beat.playbackDuration || 480) / durationTicks);

        let hasNewAttack = false;
        for (const note of beat.notes) {
          if (note.isDead || note.isGhost) continue;
          const midi = Number(note.realValue);
          if (Number.isFinite(midi) && midi > 0) {
            chroma[((midi % 12) + 12) % 12] += durWeight;
            activeWeight += durWeight;
          }
          if (!note.isTieDestination) hasNewAttack = true;
        }
        if (hasNewAttack) onsets[step] = Math.min(1, onsets[step] + 1);
      }
    }
  }

  l2Normalize(chroma);
  l2Normalize(onsets);
  return {
    harmonyChroma: chroma,
    harmonyOnsets: onsets,
    harmonyActivity: Math.min(1, activeWeight),
  };
}

function isVocalTrack(track) {
  if (!track || track.staves?.[0]?.isPercussion || track.playbackInfo?.primaryChannel === 9) return false;
  const name = String(track.name || '').toLowerCase();
  if (/\b(vocal|vocals|voice|voix|chant|sing|singer|lyric|lyrics|lead\s*vox|vox)\b/u.test(name)) return true;
  const prog = Number(track.playbackInfo?.program);
  // GM Choir Aahs (52), Voice Oohs (53), Synth Voice (54), Lead 6 Voice (85)
  return prog === 52 || prog === 53 || prog === 54 || prog === 85;
}

function extractBarVocalFeatures(vocalTracks, allTracks, barIndex, durationTicks, substeps) {
  const onsets = new Array(substeps).fill(0);
  let activeWeight = 0;

  // 1. Dedicated vocal tracks (notes)
  for (const track of vocalTracks) {
    const staff = track?.staves?.[0];
    const bar = staff?.bars?.[barIndex];
    if (!bar) continue;
    for (const voice of bar.voices ?? []) {
      if (voice.isEmpty) continue;
      for (const beat of voice.beats ?? []) {
        if (beat.isRest || !beat.notes?.length) continue;
        const startTick = Number(beat.playbackStart ?? beat.absolutePlaybackStart ?? 0);
        const barTick = startTick >= durationTicks ? (startTick % durationTicks) : Math.max(0, startTick);
        const step = Math.min(substeps - 1, Math.max(0, Math.floor((barTick / durationTicks) * substeps)));
        const durWeight = Math.max(0.15, Number(beat.playbackDuration || 480) / durationTicks);
        activeWeight += durWeight;
        onsets[step] = Math.min(1, onsets[step] + 1);
      }
    }
  }

  // 2. Lyrics attached directly to any track's beats (common when GP has no separate vocal staff)
  if (activeWeight === 0) {
    for (const track of allTracks) {
      const staff = track?.staves?.[0];
      const bar = staff?.bars?.[barIndex];
      if (!bar) continue;
      for (const voice of bar.voices ?? []) {
        if (voice.isEmpty) continue;
        for (const beat of voice.beats ?? []) {
          const hasLyric = Array.isArray(beat.lyrics) && beat.lyrics.some((l) => typeof l === 'string' && l.trim().length > 0);
          if (!hasLyric) continue;
          const startTick = Number(beat.playbackStart ?? beat.absolutePlaybackStart ?? 0);
          const barTick = startTick >= durationTicks ? (startTick % durationTicks) : Math.max(0, startTick);
          const step = Math.min(substeps - 1, Math.max(0, Math.floor((barTick / durationTicks) * substeps)));
          const durWeight = Math.max(0.2, Number(beat.playbackDuration || 480) / durationTicks);
          activeWeight += durWeight;
          onsets[step] = Math.min(1, onsets[step] + 1);
        }
      }
    }
  }

  l2Normalize(onsets);
  return {
    vocalOnsets: onsets,
    vocalActivity: Math.min(1, activeWeight),
  };
}

export function extractScoreBarFeatures(score, playedBars, {
  bassTrackIndex = null,
  drumsTrackIndex = null,
  harmonyTrackIndices = null,
  substeps = 4,
} = {}) {
  const tracks = Array.isArray(score?.tracks) ? score.tracks : [];
  const bassTrack = Number.isInteger(bassTrackIndex) ? tracks.find((t) => t.index === bassTrackIndex) ?? null : null;
  const drumsTrack = Number.isInteger(drumsTrackIndex) ? tracks.find((t) => t.index === drumsTrackIndex) ?? null : null;
  const vocalTracks = tracks.filter((t) => t.index !== bassTrackIndex && t.index !== drumsTrackIndex && isVocalTrack(t));
  const vocalIndices = new Set(vocalTracks.map((t) => t.index));

  // Harmony tracks: explicit list, or all melodic non-percussion, non-bass, non-vocal tracks (guitars, keys, etc.).
  const harmonyTracks = Array.isArray(harmonyTrackIndices)
    ? tracks.filter((t) => harmonyTrackIndices.includes(t.index))
    : tracks.filter((t) =>
      t.index !== bassTrackIndex
      && t.index !== drumsTrackIndex
      && !vocalIndices.has(t.index)
      && !t.staves?.[0]?.isPercussion
      && t.playbackInfo?.primaryChannel !== 9);

  // Cache per unique barIndex so repeated bars don't recompute features.
  const barCache = new Map();
  let bassActiveBars = 0;
  let drumsActiveBars = 0;
  let harmonyActiveBars = 0;
  let vocalActiveBars = 0;

  const bars = playedBars.map((pb) => {
    let cached = barCache.get(pb.barIndex);
    if (!cached) {
      const bass = bassTrack
        ? extractBarBassFeatures(bassTrack, pb.barIndex, pb.durationTicks, substeps)
        : {bassChroma: new Array(12).fill(0), bassOnsets: new Array(substeps).fill(0), bassActivity: 0};
      const drums = drumsTrack
        ? extractBarDrumFeatures(drumsTrack, pb.barIndex, pb.durationTicks, substeps)
        : {
          drumKick: new Array(substeps).fill(0),
          drumSnare: new Array(substeps).fill(0),
          drumHat: new Array(substeps).fill(0),
          drumOnsets: new Array(substeps).fill(0),
          drumActivity: 0,
        };
      const harmony = extractBarHarmonyFeatures(harmonyTracks, pb.barIndex, pb.durationTicks, substeps);
      const vocals = extractBarVocalFeatures(vocalTracks, tracks, pb.barIndex, pb.durationTicks, substeps);
      cached = {...bass, ...drums, ...harmony, ...vocals};
      barCache.set(pb.barIndex, cached);
    }
    if (cached.bassActivity > 0.05) bassActiveBars++;
    if (cached.drumActivity > 0.05) drumsActiveBars++;
    if (cached.harmonyActivity > 0.05) harmonyActiveBars++;
    if (cached.vocalActivity > 0.05) vocalActiveBars++;
    return {
      playIndex: pb.playIndex,
      barIndex: pb.barIndex,
      barOccurence: pb.barOccurence,
      startTick: pb.startTick,
      endTick: pb.endTick,
      timeSignatureNumerator: pb.timeSignatureNumerator || 4,
      timeSignatureDenominator: pb.timeSignatureDenominator || 4,
      expectedDurationSec: pb.expectedDurationSec ?? 2.0,
      relDuration: pb.relDuration ?? 1.0,
      ...cached,
    };
  });

  return {
    bars,
    substeps,
    hasBass: bassActiveBars > 0,
    hasDrums: drumsActiveBars > 0,
    hasHarmony: harmonyActiveBars > 0,
    hasVocals: vocalActiveBars >= 3,
  };
}
