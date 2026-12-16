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

// Extract named song sections (Guitar Pro masterBar.section markers) in playback order.
// Returns [] if the score defines no section markers.
export function extractScoreSections(score, playedBars = []) {
  const masterBars = Array.isArray(score?.masterBars) ? score.masterBars : [];
  if (!masterBars.length) return [];

  const formatSectionLabel = (sec) => {
    if (!sec) return '';
    const text = String(sec.text ?? '').trim();
    const marker = String(sec.marker ?? '').trim();
    if (text && marker && !text.toLowerCase().startsWith(marker.toLowerCase())) {
      return `${marker} — ${text}`;
    }
    return text || marker;
  };

  // Build playback sequence: prefer playedBars (with repeat occurrences), else linear masterBars.
  const seq = Array.isArray(playedBars) && playedBars.length
    ? playedBars
    : masterBars.map((mb, idx) => ({
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      startTick: Number(mb?.start ?? idx * 3840),
      durationTicks: Number(mb?.calculateDuration?.() ?? 3840),
    }));

  const starts = [];
  for (let i = 0; i < seq.length; i++) {
    const mb = masterBars[seq[i].barIndex];
    const label = formatSectionLabel(mb?.section);
    if (!label) continue;
    // Skip duplicate consecutive identical label on the exact same barIndex unless it's a new playIndex.
    if (starts.length && starts[starts.length - 1].playPos === i) continue;
    starts.push({playPos: i, rawLabel: label});
  }

  if (!starts.length) return [];

  // If the first section marker starts after the opening bars, prepend an implicit opening zone.
  if (starts[0].playPos > 0) {
    starts.unshift({playPos: 0, rawLabel: 'Début'});
  }

  const labelCounts = new Map();
  const sections = [];
  for (let s = 0; s < starts.length; s++) {
    const startPos = starts[s].playPos;
    const endPos = s + 1 < starts.length ? starts[s + 1].playPos - 1 : seq.length - 1;
    if (endPos < startPos) continue;
    const first = seq[startPos];
    const last = seq[endPos];
    const rawLabel = starts[s].rawLabel;
    const seen = (labelCounts.get(rawLabel) || 0) + 1;
    labelCounts.set(rawLabel, seen);
    const label = seen > 1 ? `${rawLabel} (${seen})` : rawLabel;
    sections.push({
      index: sections.length,
      label,
      rawLabel,
      startBar: first.barIndex + 1,
      endBar: last.barIndex + 1,
      barCount: endPos - startPos + 1,
      startPlayIndex: first.playIndex ?? startPos,
      endPlayIndex: last.playIndex ?? endPos,
      startBarIndex: first.barIndex,
      startBarOccurence: first.barOccurence ?? 0,
      startTick: first.startTick ?? 0,
      endTick: (last.startTick ?? 0) + (last.durationTicks ?? 3840),
    });
  }

  return sections;
}

// Convert an alphaTab playbackRange ({startTick, endTick}) into a custom section descriptor.
export function tickRangeToSection(range, playedBars = [], label = '') {
  if (!range || !Number.isFinite(range.startTick) || !Number.isFinite(range.endTick)) return null;
  if (range.endTick <= range.startTick || !Array.isArray(playedBars) || !playedBars.length) return null;

  let startPos = -1;
  let endPos = -1;
  for (let i = 0; i < playedBars.length; i++) {
    const pb = playedBars[i];
    const pbStart = Number(pb.startTick) || 0;
    const pbEnd = pbStart + (Number(pb.durationTicks) || 3840);
    if (pbEnd > range.startTick && pbStart < range.endTick) {
      if (startPos < 0) startPos = i;
      endPos = i;
    }
  }
  if (startPos < 0 || endPos < startPos) return null;
  const first = playedBars[startPos];
  const last = playedBars[endPos];
  const cleanLabel = String(label || '').trim() || `Zone (m. ${first.barIndex + 1}–${last.barIndex + 1})`;
  return {
    label: cleanLabel,
    rawLabel: cleanLabel,
    startBar: first.barIndex + 1,
    endBar: last.barIndex + 1,
    barCount: endPos - startPos + 1,
    startPlayIndex: first.playIndex ?? startPos,
    endPlayIndex: last.playIndex ?? endPos,
    startBarIndex: first.barIndex,
    startBarOccurence: first.barOccurence ?? 0,
    startTick: first.startTick ?? 0,
    endTick: (last.startTick ?? 0) + (last.durationTicks ?? 3840),
    custom: true,
  };
}

// Merge a newly synced section's FlatSyncPoint[] into an existing alignment map while
// preserving all non-overlapping zones before and after it and enforcing strict monotonicity
// in both musical playback order and audio milliseconds.
export function mergeSectionSyncPoints(existingSyncPoints = [], sectionSyncPoints = [], playedBars = []) {
  const fresh = Array.isArray(sectionSyncPoints) ? sectionSyncPoints.filter(Boolean) : [];
  if (!fresh.length) return Array.isArray(existingSyncPoints) ? [...existingSyncPoints] : [];
  const prev = Array.isArray(existingSyncPoints) ? existingSyncPoints.filter(Boolean) : [];
  if (!prev.length) return [...fresh];

  const playOrder = new Map();
  for (let i = 0; i < (playedBars?.length ?? 0); i++) {
    const pb = playedBars[i];
    playOrder.set(`${pb.barIndex}:${pb.barOccurence ?? 0}`, pb.playIndex ?? i);
  }
  const posKey = (pt) => {
    const idx = playOrder.get(`${pt.barIndex}:${pt.barOccurence ?? 0}`);
    const base = idx !== undefined ? idx : (Number(pt.barIndex) || 0);
    return base + (Number(pt.barPosition) || 0);
  };

  const freshTagged = fresh.map((pt) => ({pt, pos: posKey(pt), ms: Number(pt.millisecondOffset) || 0}))
    .sort((a, b) => a.pos - b.pos);
  const minPos = freshTagged[0].pos;
  const maxPos = freshTagged[freshTagged.length - 1].pos;
  const minMs = freshTagged[0].ms;
  const maxMs = freshTagged[freshTagged.length - 1].ms;

  const before = [];
  const after = [];
  for (const pt of prev) {
    const pos = posKey(pt);
    const ms = Number(pt.millisecondOffset) || 0;
    if (pos < minPos - 1e-4 && ms < minMs - 20) {
      before.push({pt, pos, ms});
    } else if (pos > maxPos + 1e-4 && ms > maxMs + 20) {
      after.push({pt, pos, ms});
    }
  }
  before.sort((a, b) => a.pos - b.pos);
  after.sort((a, b) => a.pos - b.pos);

  const combined = [...before, ...freshTagged, ...after];
  const merged = [];
  let lastMs = -1;
  let lastPos = -Infinity;
  for (const item of combined) {
    if (item.pos <= lastPos + 1e-5 || item.ms <= lastMs) continue;
    lastPos = item.pos;
    lastMs = item.ms;
    merged.push(item.pt);
  }
  return merged;
}

// Remove all sync points belonging to a section's [startPlayIndex, endPlayIndex] playback range.
export function removeSectionSyncPoints(existingSyncPoints = [], section = null, playedBars = []) {
  const prev = Array.isArray(existingSyncPoints) ? existingSyncPoints.filter(Boolean) : [];
  if (!prev.length || !section) return prev;
  const startIdx = Number(section.startPlayIndex);
  const endIdx = Number(section.endPlayIndex);
  if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx) || endIdx < startIdx) return prev;

  const playOrder = new Map();
  for (let i = 0; i < (playedBars?.length ?? 0); i++) {
    const pb = playedBars[i];
    playOrder.set(`${pb.barIndex}:${pb.barOccurence ?? 0}`, pb.playIndex ?? i);
  }
  return prev.filter((pt) => {
    const idx = playOrder.get(`${pt.barIndex}:${pt.barOccurence ?? 0}`);
    const pIdx = idx !== undefined ? idx : (Number(pt.barIndex) || 0);
    return pIdx < startIdx || pIdx > endIdx;
  });
}
