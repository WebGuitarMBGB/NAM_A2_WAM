// Pure, alphaTab-independent score description and manual sync-point model (TA1 / TA2).
// Studio domain uses seconds; millisecond conversion happens only in toAlphaTabSyncPoints().

const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiNoteToName(midi) {
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) return '';
  const octave = Math.floor(midi / 12) - 1;
  return `${PITCH_NAMES[midi % 12]}${octave}`;
}

export function formatTuning(tunings, isPercussion = false) {
  if (isPercussion || !Array.isArray(tunings) || !tunings.length) return '';
  const valid = tunings.filter((n) => Number.isInteger(n) && n > 0 && n <= 127);
  if (!valid.length) return '';
  // alphaTab stores string tunings from high string to low or low to high depending on source;
  // display in low-to-high pitch order when strictly descending, otherwise preserve order.
  const ordered = valid.length >= 2 && valid[0] > valid[valid.length - 1]
    ? [...valid].reverse()
    : valid;
  return ordered.map(midiNoteToName).join(' ');
}

export function classifyTrackFamily(track) {
  const firstStaff = track?.staves?.[0];
  const isPercussion = Boolean(firstStaff?.isPercussion || track?.playbackInfo?.primaryChannel === 9);
  if (isPercussion) return {family: 'drums', label: 'Batterie', isPercussion: true};

  const name = String(track?.name ?? '').toLowerCase();
  const program = Number.isInteger(track?.playbackInfo?.program) ? track.playbackInfo.program : -1;

  if (/\b(drum|drums|batterie|perc|kit|cymbal|snare|kick)\b/u.test(name)) {
    return {family: 'drums', label: 'Batterie', isPercussion: true};
  }
  if ((program >= 32 && program <= 39) || /\b(bass|basse|contrabass|sub)\b/u.test(name)) {
    return {family: 'bass', label: 'Basse', isPercussion: false};
  }
  if ((program >= 24 && program <= 31) || /(guitar|guitare|gtr|\blead\b|\brhythm\b|\bstrat\b|les paul|\bacoustic\b)/iu.test(name)) {
    return {family: 'guitar', label: 'Guitare', isPercussion: false};
  }
  if ((program >= 0 && program <= 23) || /\b(piano|keys|organ|synth|rhodes|clav|keyboard)\b/u.test(name)) {
    return {family: 'keys', label: 'Clavier', isPercussion: false};
  }
  if ((program >= 52 && program <= 55) || /\b(vocal|voice|chant|sing|choir|melody)\b/u.test(name)) {
    return {family: 'vocals', label: 'Voix', isPercussion: false};
  }
  return {family: 'other', label: 'Instrument', isPercussion: false};
}

export function defaultSelectedTrackIndices(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  // Prefer a track explicitly named "guitar"/"guitare"/"gtr" (or any guitar family track).
  const guitars = tracks.filter((t) => t.family === 'guitar' || /(guitar|guitare|gtr)/iu.test(t.name || ''));
  if (guitars.length) {
    const namedGuitar = guitars.find((t) => /(guitar|guitare|gtr)/iu.test(t.name || '')) ?? guitars[0];
    const rhythmOrLead = guitars.find((t) => /(rhythm|rythm|lead|guitar\s*1|guitare\s*1|guitar\s*i\b)/iu.test(t.name || '')) ?? namedGuitar;
    return [rhythmOrLead.index];
  }
  const bass = tracks.find((t) => t.family === 'bass');
  if (bass) return [bass.index];
  return [tracks[0].index];
}

export function describeScore(score, {fileName = '', sha256 = ''} = {}) {
  const rawTracks = Array.isArray(score?.tracks) ? score.tracks : [];
  const tracks = rawTracks.map((track, idx) => {
    const index = Number.isInteger(track?.index) ? track.index : idx;
    const {family, label, isPercussion} = classifyTrackFamily(track);
    const tunings = track?.staves?.[0]?.stringTuning?.tunings ?? [];
    const tuningLabel = formatTuning(tunings, isPercussion);
    return {
      index,
      name: String(track?.name || `Track ${index + 1}`).trim(),
      shortName: String(track?.shortName || '').trim(),
      family,
      familyLabel: label,
      isPercussion,
      tuningLabel,
      program: Number.isInteger(track?.playbackInfo?.program) ? track.playbackInfo.program : null,
    };
  });
  const selectedIndices = defaultSelectedTrackIndices(tracks);
  const selectedSet = new Set(selectedIndices);
  for (const track of tracks) track.defaultSelected = selectedSet.has(track.index);

  return {
    title: String(score?.title || '').trim() || fileName || 'Tablature',
    artist: String(score?.artist || '').trim(),
    fileName: String(fileName || ''),
    sha256: String(sha256 || ''),
    barCount: Array.isArray(score?.masterBars) ? score.masterBars.length : 0,
    tempo: Number.isFinite(score?.tempo) ? score.tempo : null,
    tracks,
    defaultSelectedIndices: selectedIndices,
  };
}

// --- TA2 Manual Control Anchors & SyncPoint adapter ---

export function createDefaultAnchors(barCount, durationSec = 0) {
  const safeBars = Math.max(1, Math.floor(Number(barCount) || 1));
  const secondBar = safeBars >= 5 ? 5 : safeBars;
  const secondTime = durationSec > 2 ? Number(Math.min(durationSec * 0.5, 8).toFixed(2)) : 8;
  return [
    {id: 'anchor-1', label: 'Repère 1', bar: 1, barPosition: 0, occurrence: 0, timeSec: 0},
    {id: 'anchor-2', label: 'Repère 2', bar: secondBar, barPosition: 0, occurrence: 0, timeSec: secondTime},
  ];
}

function musicalOrderKey(anchor) {
  const barIndex = Math.max(0, Math.round(Number(anchor.bar) || 1) - 1);
  const barPosition = Math.max(0, Math.min(0.9999, Number(anchor.barPosition) || 0));
  const occurrence = Math.max(0, Math.round(Number(anchor.occurrence) || 0));
  return {barIndex, barPosition, occurrence};
}

export function validateAnchors(anchors, barCount = Infinity) {
  const errors = [];
  if (!Array.isArray(anchors) || !anchors.length) {
    return {valid: false, errors: ['Ajoutez au moins un repère de synchronisation.'], normalized: []};
  }
  const normalized = [];
  for (let i = 0; i < anchors.length; i++) {
    const raw = anchors[i];
    const bar = Math.round(Number(raw?.bar));
    const barPosition = Number(raw?.barPosition ?? 0);
    const occurrence = Math.round(Number(raw?.occurrence ?? 0));
    const timeSec = Number(raw?.timeSec);
    if (!Number.isFinite(bar) || bar < 1 || (Number.isFinite(barCount) && barCount > 0 && bar > barCount)) {
      errors.push(`Repère ${i + 1} : mesure invalide (1–${barCount}).`);
      continue;
    }
    if (!Number.isFinite(barPosition) || barPosition < 0 || barPosition >= 1) {
      errors.push(`Repère ${i + 1} : position dans la mesure invalide (0 à < 1).`);
      continue;
    }
    if (!Number.isFinite(occurrence) || occurrence < 0) {
      errors.push(`Repère ${i + 1} : occurrence invalide (≥ 0).`);
      continue;
    }
    if (!Number.isFinite(timeSec) || timeSec < 0) {
      errors.push(`Repère ${i + 1} : temps audio invalide (≥ 0 s).`);
      continue;
    }
    normalized.push({
      id: raw.id || `anchor-${i + 1}`,
      bar,
      barIndex: bar - 1,
      barPosition,
      occurrence,
      timeSec,
    });
  }
  if (errors.length) return {valid: false, errors, normalized: []};

  normalized.sort((a, b) =>
    (a.occurrence - b.occurrence)
    || (a.barIndex - b.barIndex)
    || (a.barPosition - b.barPosition));

  for (let i = 1; i < normalized.length; i++) {
    const prev = normalized[i - 1];
    const curr = normalized[i];
    const samePos = prev.occurrence === curr.occurrence
      && prev.barIndex === curr.barIndex
      && Math.abs(prev.barPosition - curr.barPosition) < 1e-6;
    if (samePos) {
      errors.push('Deux repères pointent sur la même position musicale.');
    } else if (curr.timeSec <= prev.timeSec) {
      errors.push('Les temps audio des repères doivent être strictement croissants.');
    }
  }
  return {valid: errors.length === 0, errors, normalized};
}

// Convert Fretwork-domain anchors (seconds + global offset in seconds) into alphaTab 1.9 FlatSyncPoint[].
export function toAlphaTabSyncPoints(anchors, {globalOffsetSec = 0, barCount = Infinity} = {}) {
  const {valid, errors, normalized} = validateAnchors(anchors, barCount);
  if (!valid) return {valid: false, errors, syncPoints: []};

  const offset = Number.isFinite(Number(globalOffsetSec)) ? Number(globalOffsetSec) : 0;
  const syncPoints = normalized.map((point) => {
    const audioSec = Math.max(0, point.timeSec + offset);
    return {
      barIndex: point.barIndex,
      barPosition: point.barPosition,
      barOccurence: point.occurrence, // alphaTab 1.9 exact property name
      millisecondOffset: Math.round(audioSec * 1000),
    };
  });

  // Ensure strictly non-decreasing millisecondOffset after clamping at 0.
  for (let i = 1; i < syncPoints.length; i++) {
    if (syncPoints[i].millisecondOffset <= syncPoints[i - 1].millisecondOffset) {
      return {
        valid: false,
        errors: ['Le décalage global provoque une inversion ou égalité de temps audio entre repères.'],
        syncPoints: [],
      };
    }
  }
  return {valid: true, errors: [], syncPoints};
}

export function musicalPositionScalar(anchor) {
  const {barIndex, barPosition} = musicalOrderKey(anchor);
  return barIndex + barPosition;
}

// Convert a musical tick (from alphaTab playbackRange) to Studio audio seconds
// using the played bar table and active FlatSyncPoint[] map.
export function tickToAudioSec(tick, playedBars = [], syncPoints = [], {fallbackBpm = 120} = {}) {
  if (!Number.isFinite(tick) || tick < 0) return null;

  const barMap = new Map();
  for (const pb of playedBars) {
    barMap.set(`${pb.barIndex}:${pb.barOccurence}`, pb);
  }

  const anchors = [];
  for (const pt of syncPoints ?? []) {
    const pb = barMap.get(`${pt.barIndex}:${pt.barOccurence ?? 0}`);
    if (!pb) continue;
    const ptTick = pb.startTick + (pt.barPosition || 0) * pb.durationTicks;
    const sec = (pt.millisecondOffset ?? 0) / 1000;
    anchors.push({tick: ptTick, sec});
  }
  anchors.sort((a, b) => a.tick - b.tick);

  if (anchors.length >= 2) {
    if (tick <= anchors[0].tick) {
      const slope = (anchors[1].sec - anchors[0].sec) / Math.max(1, anchors[1].tick - anchors[0].tick);
      return Math.max(0, anchors[0].sec + (tick - anchors[0].tick) * slope);
    }
    const last = anchors[anchors.length - 1];
    const prev = anchors[anchors.length - 2];
    if (tick >= last.tick) {
      const slope = (last.sec - prev.sec) / Math.max(1, last.tick - prev.tick);
      return Math.max(0, last.sec + (tick - last.tick) * slope);
    }
    for (let i = 0; i + 1 < anchors.length; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (tick >= a.tick && tick <= b.tick) {
        const frac = (tick - a.tick) / Math.max(1, b.tick - a.tick);
        return a.sec + frac * (b.sec - a.sec);
      }
    }
  }

  if (anchors.length === 1) {
    const secPerTick = 60 / (Math.max(30, fallbackBpm || 120) * 960);
    return Math.max(0, anchors[0].sec + (tick - anchors[0].tick) * secPerTick);
  }

  // Fallback when no sync points have been applied yet: convert using score tempo.
  const secPerTick = 60 / (Math.max(30, fallbackBpm || 120) * 960);
  return Math.max(0, tick * secPerTick);
}

export function tickRangeToAudioLoop(playbackRange, playedBars, syncPoints, {durationSec = Infinity, fallbackBpm = 120} = {}) {
  if (!playbackRange || !Number.isFinite(playbackRange.startTick) || !Number.isFinite(playbackRange.endTick)) {
    return null;
  }
  if (playbackRange.endTick <= playbackRange.startTick) return null;
  const rawStart = tickToAudioSec(playbackRange.startTick, playedBars, syncPoints, {fallbackBpm});
  const rawEnd = tickToAudioSec(playbackRange.endTick, playedBars, syncPoints, {fallbackBpm});
  if (rawStart === null || rawEnd === null || rawEnd <= rawStart + 0.05) return null;

  const maxDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Infinity;
  const start = Math.max(0, Math.min(maxDur, rawStart));
  const end = Math.max(start, Math.min(maxDur, rawEnd));
  if (end - start < 0.05) return null;
  return {start, end};
}
