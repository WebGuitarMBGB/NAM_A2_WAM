import {timing} from './ProjectTiming.js';
import {FACTORY_PRESETS} from '../account/FactoryPresets.js';
// Pure helpers of the Projects workspace (unit-tested under Node).
export const BPM_RANGE = {min: 30, max: 300, default: 120};
export const INSTRUMENTS = [
  {id: 'guitar', label: 'Guitar', icon: 'guitar'}, {id: 'bass', label: 'Bass', icon: 'bass'}, {id: 'vocals', label: 'Vocals', icon: 'vocals'},
  {id: 'drums', label: 'Drums', icon: 'drums'}, {id: 'keys', label: 'Keys', icon: 'keys'}, {id: 'other', label: 'Other', icon: 'waveform'},
];
export const AUDIO_ACCEPT = '.mp3,.wav,.m4a,.aif,.aiff,.ogg,.flac,audio/*';

export const twoDigits = (count) => String(count).padStart(2, '0');
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Downloads in progress (ProjectPlayer.loadProgress), for the transport:
// "Loading audio · 3/6 · 240 / 530 MB", "Decoding audio · 5/6"; '' when done.
const megabytes = (bytes) => Math.round(bytes / 1e6);
export function loadStatusLabel(progress) {
  if (!progress) return '';
  const {ready, count, decoding, bytes} = progress;
  const tracks = `${ready}/${count}`;
  if (decoding && bytes.total && bytes.received >= bytes.total) return `Decoding audio · ${tracks}`;
  return ['Loading audio', tracks, bytes.total ? `${megabytes(bytes.received)} / ${megabytes(bytes.total)} MB` : ''].filter(Boolean).join(' · ');
}
// One track's download (ProjectPlayer.trackProgress), after its file name.
export function trackLoadLabel(progress) {
  if (progress?.decoding) return 'decoding…';
  if (progress?.total) return `${Math.min(99, Math.floor(progress.received / progress.total * 100))} %`;
  return 'loading…';
}

export function clampBpm(value) {
  const bpm = Math.round(Number(value));
  return Number.isFinite(bpm) ? Math.min(BPM_RANGE.max, Math.max(BPM_RANGE.min, bpm)) : BPM_RANGE.default;
}

// "take_01-final.wav" -> "take 01-final"
export const nameFromFile = (filename = '') => filename.replace(/\.[^.]+$/u, '').replaceAll('_', ' ').trim() || 'Untitled project';

// Summaries from GET /api/projects -> the two groups of the project picker.
export function groupProjects(projects = []) {
  return {mine: projects.filter((project) => project.owned), shared: projects.filter((project) => !project.owned)};
}

// Legacy payloads predate visibility; infer the previous active deck once.
export function timelineTracks(project) {
  const tracks = (project?.tracks ?? []).filter(track => !track.removedAt);
  const hasVisibility = tracks.some(track => typeof track.timelineVisible === 'boolean');
  if (hasVisibility) return tracks.filter(track => track.timelineVisible !== false && track.origin !== 'mix');
  return project?.activeSeparationId ? tracks.filter(track => track.separationId === project.activeSeparationId)
    : tracks.filter(track => !['stem','mix'].includes(track.origin));
}
export const projectTrackCount = project => project.tracks ? timelineTracks(project).length : project.trackCount ?? 0;

export const projectOptionLabel = (project) => `${project.name} · ${plural(projectTrackCount(project), 'track')}`;

// The user's role in a project: from the server's permissions, or owner /
// viewer for payloads that predate roles.
export const projectRole = (project) => project?.permissions?.role ?? (project?.owned ? 'owner' : 'viewer');
// The role tag of a shared project and its tooltip.
const ROLE_TAGS = {
  viewer: {label: 'Viewer', help: 'You listen and save your own mix. Nobody else hears it.'},
  contributor: {label: 'Contributor', help: 'You add tracks and change the ones you added.'},
  editor: {label: 'Editor', help: 'You add, change and reorder every track. The owner keeps the name, tempo and sharing.'},
};

// What the header says about the open project.
export function describeProject(project, {dirty = false, previewTracks = null} = {}) {
  if (!project) return null;
  const tracks = projectTrackCount(project), role = projectRole(project);
  const owner = project.owner?.name || 'another user';
  return {
    kicker: previewTracks ? `Project · ${plural(previewTracks.length, 'track')} · unsaved instruments` : [project.owned ? 'Project' : `Shared by ${owner}`, plural(tracks, 'track'),
      project.owned && shareSummary(peopleWithAccess(project))].filter(Boolean).join(' · '),
    meta: previewTracks ? 'Listen and remix the separated instruments here. Save project to keep their audio. The original remains available for a new separation.'
      : project.owned ? '' : `Shared by ${owner}`,
    role: project.owned ? null : ROLE_TAGS[role] ?? null,
    saveState: previewTracks ? 'Unsaved instruments' : dirty ? 'Unsaved changes' : role === 'viewer' ? 'Read-only' : 'Saved',
  };
}

// Roles of the people a project is shared with (docs/PROJECT_SHARING.md).
export const SHARE_ROLES = [
  {id: 'viewer', label: 'Viewer', help: 'Listens, with their own mix'},
  {id: 'contributor', label: 'Contributor', help: 'Adds tracks and changes only theirs'},
  {id: 'editor', label: 'Editor', help: 'Adds tracks and changes every track'},
];
// Who sees the tracks contributors add: everyone, or the owner and editors only.
export const CONTRIBUTIONS_VISIBILITIES = [
  {id: 'everyone', label: 'Everyone with access'},
  {id: 'owner', label: 'Only me and editors'},
];

// The people with access and the pending invitations, for the summary.
export const peopleWithAccess = (project) => [...(project?.shares ?? []), ...(project?.invitations ?? [])];

// "Shared with Ana" / "Shared with 3 people"; '' when not shared.
export function shareSummary(shares = []) {
  if (!shares?.length) return '';
  return shares.length === 1 ? `Shared with ${shares[0].name || shares[0].email}` : `Shared with ${shares.length} people`;
}

// Avatar letters: "Ana Lima" -> "AL", "bob@example.com" -> "BO".
export function initials(name = '') {
  const words = name.split('@')[0].split(/[\s._-]+/u).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)).toUpperCase();
}

// Track fields edited locally and sent by "Save project".
// What a member sets in their own mix of a track they cannot edit.
export const MIX_FIELDS = ['volume', 'pan', 'mute', 'solo'];
export const TRACK_FIELDS = ['name', 'instrument', 'presetId', 'factoryPreset', 'volume', 'pan', 'mute', 'solo', 'inputMonitoring', 'presetSnapshot', 'snapshotId'];
export const PRESET_INSTRUMENTS = ['guitar', 'bass'];
export const usesPreset = (instrument) => PRESET_INSTRUMENTS.includes(instrument);
// Missing origin is accepted for older API payloads. Explicit accompaniment
// origins never acquire a tone by changing their instrument label.
export const usesTrackPreset = (track) => ['personal', 'legacy'].includes(track.origin ?? 'legacy') && usesPreset(track.instrument);
// Recording (R) and input monitoring (I) belong to your own guitar and bass tracks.
export const recordableTrack = (track) => Boolean(track) && track.origin === 'personal' && usesTrackPreset(track);
export const originLabel = (track) => ({personal: 'Personal part', original: 'Accompaniment', stem: 'Separated stem', mix: 'Backing mix', legacy: 'Existing part'}[track.origin ?? 'legacy'] ?? 'Audio');
export const instrumentLabel = (id) => INSTRUMENTS.find((entry) => entry.id === id)?.label ?? id;
export const instrumentIcon = (id) => INSTRUMENTS.find((entry) => entry.id === id)?.icon ?? 'waveform';

// Volume 0..100, 80 = 0 dB, 0.3 dB per step (TONELAB mockup); 0 is silence.
export const volumeToDb = (volume) => (Number(volume) <= 0 ? -Infinity : (Number(volume) - 80) * 0.3);
export function volumeLabel(volume) {
  const db = volumeToDb(volume);
  if (db === -Infinity) return '−∞ dB';
  return `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)} dB`;
}
export const panLabel = (pan) => (Number(pan) === 0 ? 'Center' : `${Number(pan) < 0 ? 'Left' : 'Right'} ${Math.abs(Number(pan))}`);

// "Guitar 3" for the third guitar track.
// A new personal part starts on a bass preset when it is a bass; a guitar part
// has none and records through Play's current rack.
export const DEFAULT_BASS_PRESET = 'factory:svt-bass';
export const defaultPresetFields = (instrument) => (instrument === 'bass' ? {factoryPreset: DEFAULT_BASS_PRESET} : {});
export function defaultTrackName(instrument, tracks = []) {
  const count = tracks.filter((track) => track.instrument === instrument).length + 1;
  return `${instrumentLabel(instrument)} ${count}`;
}

const isBassFactory = (id) => FACTORY_PRESETS.find((preset) => preset.id === id)?.category === 'Bass';

// A change of instrument drops a preset the new instrument cannot use. Between
// guitar and bass, a track not recorded yet and without one of your presets
// follows the instrument: to bass, it gets the bass default unless it already has
// a Factory bass preset; to guitar, a Factory bass preset is removed.
export function withInstrument(track, instrument) {
  if (usesTrackPreset({...track, instrument})) {
    if (track.instrument === instrument || track.audio || track.presetSnapshot || track.presetId) return {...track, instrument};
    if (instrument === 'bass') return {...track, instrument, factoryPreset: isBassFactory(track.factoryPreset) ? track.factoryPreset : DEFAULT_BASS_PRESET};
    return {...track, instrument, factoryPreset: isBassFactory(track.factoryPreset) ? null : track.factoryPreset ?? null};
  }
  return {...track, instrument, presetId: null, factoryPreset: null, ...(track.presetSnapshot ? {presetSnapshot: null, snapshotId: null} : {}), ...(track.inputMonitoring ? {inputMonitoring: false} : {})};
}

// Input monitoring plays the live guitar through one track's preset: one track at a time.
export function toggleMonitoring(tracks, id) {
  return tracks.map((track) => ({...track, inputMonitoring: track.id === id ? !track.inputMonitoring && usesTrackPreset(track) : false}));
}

// Keep a rack ready for the monitored or selected personal track. Selection
// alone does not enable live input: ProjectPlayer also requires inputMonitoring.
export function liveTrackId(tracks, selectedId) {
  const monitored = tracks.find((track) => track.inputMonitoring && usesTrackPreset(track));
  if (monitored) return monitored.id;
  const selected = tracks.find((track) => track.id === selectedId);
  return selected && usesTrackPreset(selected) && presetValue(selected) ? selected.id : null;
}

// The changed fields of each track, compared with the saved project.
export function trackChanges(saved = [], current = []) {
  return current.flatMap((track) => {
    const before = saved.find((entry) => entry.id === track.id);
    if (!before) return [];
    const changes = Object.fromEntries(TRACK_FIELDS.filter((key) => (key === 'presetSnapshot' ? JSON.stringify(before[key] ?? null) !== JSON.stringify(track[key] ?? null) : before[key] !== track[key])).map((key) => [key, track[key]]));
    return Object.keys(changes).length ? [{id: track.id, changes}] : [];
  });
}

// Timeline order: a track moved to an index of the list; whether it differs from the saved one.
export function moveTrack(tracks, id, index) {
  const moved = tracks.find((track) => track.id === id);
  if (!moved) return tracks;
  const rest = tracks.filter((track) => track !== moved);
  rest.splice(Math.max(0, Math.min(rest.length, index)), 0, moved);
  return rest;
}

export const orderChanged = (saved = [], current = []) => saved.map((track) => track.id).join() !== current.map((track) => track.id).join();

// Preset value of the inspector select: "" (none), "factory:…" or "account:<id>".
export const presetValue = (track) => track.presetSnapshot ? `snapshot:${track.snapshotId ?? track.recording?.sessionId ?? track.id}` : track.factoryPreset ?? (track.presetId ? `account:${track.presetId}` : '');
export function presetFields(value) {
  if (value.startsWith('factory:')) return {presetId: null, factoryPreset: value};
  if (value.startsWith('account:')) return {presetId: Number(value.slice(8)), factoryPreset: null};
  return {presetId: null, factoryPreset: null};
}

// Playback gain of a track: its volume, unless muted or another track is soloed.
export function trackGain(track, tracks = []) {
  const soloed = tracks.some((entry) => entry.solo);
  if (track.mute || (soloed && !track.solo)) return 0;
  const db = volumeToDb(track.volume);
  return db === -Infinity ? 0 : 10 ** (db / 20);
}

// Transport tempo label: says when nobody chose the tempo (default) or analysis guessed it.
export function tempoLabel({bpm, bpmSource = 'user'} = {}, signature = '4/4') {
  const source = bpmSource === 'default' || bpmSource === 'estimated' ? bpmSource : 'user';
  const title = {default: 'Tempo not set yet — click to set it', estimated: 'Estimated tempo — click to change it', user: 'Project tempo and time signature'}[source];
  return {text: `${bpm} BPM${source === 'user' ? '' : ` · ${source}`} · ${signature}`, title, source};
}

// The timeline counts 4/4 bars: at least `minBars`, enough for the longest track.
export const BEATS_PER_BAR = 4;
export const barSeconds = (bpm, signature = '4/4') => timing(clampBpm(bpm), signature).barSeconds;
export function timelineLength(duration, bpm, minBars = 16, signature = '4/4') {
  const bar = barSeconds(bpm, signature);
  const bars = Math.max(minBars, Math.ceil((Number(duration) || 0) / bar - 1e-9));
  return {bars, seconds: bars * bar};
}

// Ruler labels: bar numbers (1, 5, 9…) at least `spacing` pixels apart.
export function rulerBars(bars, width, spacing = 56) {
  const step = [1, 2, 4, 8, 16, 32, 64].find((candidate) => (width / bars) * candidate >= spacing) ?? 128;
  return Array.from({length: Math.floor((bars - 1) / step) + 1}, (_, index) => ({bar: index * step + 1, fraction: (index * step) / bars}));
}

// 83.456 s -> "01:23.45"
export function formatClock(seconds) {
  const hundredths = Math.floor(Math.max(0, Number(seconds) || 0) * 100);
  return `${twoDigits(Math.floor(hundredths / 6000))}:${twoDigits(Math.floor(hundredths / 100) % 60)}.${twoDigits(hundredths % 100)}`;
}

// Bar and beat at a position, counted from 1: "3.2".
export function barBeat(seconds, bpm, signature = '4/4') {
  const beats = Math.floor(Math.max(0, Number(seconds) || 0) / timing(clampBpm(bpm), signature).beatSeconds + 1e-9);
  return `${Math.floor(beats / timing(bpm,signature).beats) + 1}.${(beats % timing(bpm,signature).beats) + 1}`;
}

// A loop drawn from one position to another (either way), in seconds: whole
// bars covering both ends (at least one), or exact positions when `free`;
// within the timeline's `length` ({bars, seconds}).
export function snapLoop(from, to, length, {free = false} = {}) {
  const bar = length.seconds / length.bars;
  const [a, b] = [from, to].map((value) => Math.max(0, Math.min(length.seconds, Number(value) || 0))).sort((x, y) => x - y);
  if (free) return {start: a, end: b};
  const start = Math.min(length.bars - 1, Math.floor(a / bar + 1e-9));
  return {start: start * bar, end: Math.max(start + 1, Math.ceil(b / bar - 1e-9)) * bar};
}

// Resize one boundary without moving the other or allowing A to cross B.
export function resizeLoop(loop, anchor, seconds, length, {free = false} = {}) {
  const total = length.seconds;
  const clamp = value => Math.max(0, Math.min(total, value));
  const valid = loop.end > loop.start;
  const start = valid ? clamp(loop.start) : 0;
  const end = valid ? clamp(loop.end) : total;
  const gap = Math.min(.05, total);
  const bar = total / length.bars;
  const time = clamp(free ? seconds : Math.round(seconds / bar) * bar);
  return anchor === 'A'
    ? {start: Math.max(0, Math.min(end - gap, time)), end}
    : {start, end: Math.min(total, Math.max(start + gap, time))};
}

// The loop over the bars around a position: from its bar, `bars` long (the
// loop button's region when none is drawn).
export function loopAround(seconds, length, bars = 4) {
  const bar = length.seconds / length.bars;
  const start = Math.max(0, Math.min(length.bars - bars, Math.floor((Number(seconds) || 0) / bar + 1e-9)));
  return {start: start * bar, end: Math.min(length.bars, start + bars) * bar};
}

// What the transport says about a loop: "Bars 5–8" for whole bars, else
// bar.beat positions ("3.2–5.1"); '' without a region.
export function loopLabel({start = 0, end = 0} = {}, bpm, signature = '4/4') {
  if (!(end > start)) return '';
  const bar = barSeconds(bpm, signature);
  const whole = [start, end].every((value) => Math.abs(value / bar - Math.round(value / bar)) < 1e-6);
  if (!whole) return `${barBeat(start, bpm, signature)}–${barBeat(end, bpm, signature)}`;
  const [first, last] = [Math.round(start / bar) + 1, Math.round(end / bar)];
  return first === last ? `Bar ${first}` : `Bars ${first}–${last}`;
}

// A loop is remembered in bars (so it follows a tempo change): {enabled, start, end}.
export function loopToBars({enabled = false, start = 0, end = 0} = {}, bpm, signature = '4/4') {
  const bar = barSeconds(bpm, signature);
  return {enabled: Boolean(enabled), start: start / bar, end: end / bar};
}
export function loopFromBars(bars, bpm, signature = '4/4') {
  const bar = barSeconds(bpm, signature);
  const [start, end] = [bars?.start, bars?.end].map(Number);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start) || start < 0) return {enabled: false, start: 0, end: 0};
  return {enabled: Boolean(bars.enabled), start: start * bar, end: end * bar};
}

// The remembered loops ([{id, enabled, start, end}] in bars), the most recent
// last, at most `limit`; a loop without a region is forgotten.
export function rememberLoop(loops, id, bars, limit = 50) {
  const rest = (Array.isArray(loops) ? loops : []).filter((entry) => String(entry?.id) !== String(id));
  if (bars.end > bars.start) rest.push({id, ...bars});
  return rest.slice(-limit);
}
export const rememberedLoop = (loops, id) => (Array.isArray(loops) ? loops : []).find((entry) => String(entry?.id) === String(id));
