import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

import {isTabAlignEnabled, isSupportedTabFile, sha256Hex} from '../../examples/wam/projects/tab-align/TabAlignFeature.js';
import {
  classifyTrackFamily,
  createDefaultAnchors,
  describeScore,
  extractScoreSections,
  formatTuning,
  mergeSectionSyncPoints,
  midiNoteToName,
  removeSectionSyncPoints,
  tickRangeToAudioLoop,
  tickRangeToSection,
  toAlphaTabSyncPoints,
  validateAnchors,
} from '../../examples/wam/projects/tab-align/TabScoreModel.js';
import {TabExternalSync} from '../../examples/wam/projects/tab-align/TabExternalSync.js';
import {
  BEAT_THIS_MAX_DURATION_SEC,
  BEAT_THIS_SAMPLE_RATE,
  buildReferenceMix,
  clampExcerptRange,
  discoverStudioAudioSources,
  resampleToBeatThisRate,
} from '../../examples/wam/projects/tab-align/TabStemAudio.js';
import {
  buildGridSyncProposal,
  planAudioWindows,
  sanitizeDownbeats,
  stitchWindowedBeatResults,
  TabBeatThisAdapter,
  wrapRawBeatThisResult,
} from '../../examples/wam/projects/tab-align/TabBeatGrid.js';
import {
  deserializeAlignmentMap,
  serializeAlignmentMap,
} from '../../examples/wam/projects/tab-align/TabAlignSerialization.js';
import {
  extractPlayedBars,
  extractScoreBarFeatures,
} from '../../examples/wam/projects/tab-align/TabScoreFeatures.js';
import {backfillLeadingDownbeats, extractAudioBarFeatures, shiftDownbeatsByBeats} from '../../examples/wam/projects/tab-align/TabAudioFeatures.js';
import {
  alignBarsSubsequenceDtw,
  alignWithAutoBeatPhase,
  diagnoseAlignmentWarnings,
  diagnosePreAlignmentWarnings,
  estimateGlobalChromaShift,
  smoothAnomalousBarTimestamps,
  summarizeReliableSegments,
} from '../../examples/wam/projects/tab-align/TabAlignDtw.js';
import * as alphaTab from '../../examples/wam/projects/tab-align/vendor/alphatab/alphaTab.core.min.mjs';

const VENDOR_DIR = new URL('../../examples/wam/projects/tab-align/vendor/alphatab/', import.meta.url);

function makeTestScore() {
  const settings = new alphaTab.Settings();
  return alphaTab.importer.ScoreLoader.loadAlphaTex(
    '\\title "Groove Fixture" \\artist "Fretwork Test" \\tempo 120 '
    + '\\track "Electric Bass" \\instrument 33 \\staff {score tabs} \\tuning (E1 A1 D2 G2) '
    + ':4 0.4 0.4 3.4 5.4 | 0.4 0.4 3.4 5.4 | 0.4 3.4 5.4 7.4 | 0.4 0.4 3.4 5.4 | '
    + '\\track "Drums" \\instrument percussion \\articulation defaults '
    + ':4 "Kick (hit)" "Hi-Hat (closed)" "Snare (hit)" "Hi-Hat (closed)" | '
    + '"Kick (hit)" "Hi-Hat (closed)" "Snare (hit)" "Hi-Hat (closed)" | '
    + '"Kick (hit)" "Hi-Hat (closed)" "Snare (hit)" "Hi-Hat (closed)" | '
    + '"Kick (hit)" "Hi-Hat (closed)" "Snare (hit)" "Hi-Hat (closed)" | '
    + '\\track "Electric Guitar" \\instrument 27 \\staff {score tabs} \\tuning (E2 A2 D3 G3 B3 E4) '
    + ':4 5.6 7.5 5.6 7.5 | 5.6 7.5 5.6 7.5 | 7.6 9.5 7.6 9.5 | 5.6 7.5 5.6 7.5 |',
    settings,
  );
}

test('TA1 feature flag is enabled only with ?tabAlign=1 and validates extensions', async () => {
  assert.equal(isTabAlignEnabled({search: ''}), false);
  assert.equal(isTabAlignEnabled({search: '?tabAlign=0'}), false);
  assert.equal(isTabAlignEnabled({search: '?foo=bar&tabAlign=1'}), true);
  assert.equal(isTabAlignEnabled('http://localhost:3001/rack/?tabAlign=1'), true);
  assert.equal(isSupportedTabFile('miss-you.gp'), true);
  assert.equal(isSupportedTabFile('miss-you.GPX'), true);
  assert.equal(isSupportedTabFile('notes.txt'), false);
  const hash = await sha256Hex(new Uint8Array([1, 2, 3, 4]));
  assert.match(hash, /^[a-f0-9]{64}$/u);
});

test('TA1 vendored alphaTab 1.9.0 assets match integrity.json SHA-256 hashes', async () => {
  const manifest = JSON.parse(await readFile(new URL('integrity.json', VENDOR_DIR), 'utf8'));
  assert.equal(manifest.package, '@coderline/alphatab');
  assert.equal(manifest.version, '1.9.0');
  assert.equal(manifest.license, 'MPL-2.0');
  for (const [file, info] of Object.entries(manifest.files)) {
    const buf = await readFile(new URL(file, VENDOR_DIR));
    assert.equal(buf.length, info.bytes, `${file} byte size mismatch`);
    assert.equal(createHash('sha256').update(buf).digest('hex'), info.sha256, `${file} sha256 mismatch`);
  }
});

test('TA1 describeScore classifies bass/drums/guitar, formats tunings, and pre-selects bass + drums', () => {
  const score = makeTestScore();
  const gpBytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
  const reloaded = alphaTab.importer.ScoreLoader.loadScoreFromBytes(gpBytes, new alphaTab.Settings());
  const info = describeScore(reloaded, {fileName: 'groove.gp', sha256: 'abc'});

  assert.equal(info.title, 'Groove Fixture');
  assert.equal(info.artist, 'Fretwork Test');
  assert.equal(info.barCount, 4);
  assert.equal(info.tracks.length, 3);

  assert.equal(info.tracks[0].family, 'bass');
  assert.equal(info.tracks[0].tuningLabel, 'E1 A1 D2 G2');
  assert.equal(info.tracks[0].defaultSelected, false);

  assert.equal(info.tracks[1].family, 'drums');
  assert.equal(info.tracks[1].isPercussion, true);
  assert.equal(info.tracks[1].tuningLabel, '');
  assert.equal(info.tracks[1].defaultSelected, false);

  assert.equal(info.tracks[2].family, 'guitar');
  assert.equal(info.tracks[2].tuningLabel, 'E2 A2 D3 G3 B3 E4');
  assert.equal(info.tracks[2].defaultSelected, true);

  assert.deepEqual(info.defaultSelectedIndices, [2]);
  assert.equal(midiNoteToName(40), 'E2');
  assert.equal(formatTuning([64, 59, 55, 50, 45, 40], false), 'E2 A2 D3 G3 B3 E4');
  assert.equal(classifyTrackFamily({name: 'Synth Pad', staves: [{}], playbackInfo: {program: 89}}).family, 'keys');
});

test('TA2 manual control anchors validate monotonicity and convert cleanly to alphaTab FlatSyncPoint[]', () => {
  const defaults = createDefaultAnchors(16, 40);
  assert.equal(defaults.length, 2);
  assert.equal(defaults[0].bar, 1);

  const anchors = [
    {bar: 5, barPosition: 0, occurrence: 0, timeSec: 9.5},
    {bar: 1, barPosition: 0, occurrence: 0, timeSec: 1.5},
  ];
  const converted = toAlphaTabSyncPoints(anchors, {globalOffsetSec: 0.1, barCount: 16});
  assert.equal(converted.valid, true);
  assert.deepEqual(converted.syncPoints, [
    {barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: 1600},
    {barIndex: 4, barPosition: 0, barOccurence: 0, millisecondOffset: 9600},
  ]);

  // Apply directly to a real alphaTab Score to verify 1.9 API compatibility.
  const score = makeTestScore();
  const shortAnchors = toAlphaTabSyncPoints([
    {bar: 1, barPosition: 0, occurrence: 0, timeSec: 0.5},
    {bar: 3, barPosition: 0, occurrence: 0, timeSec: 4.5},
  ], {barCount: score.masterBars.length});
  assert.equal(shortAnchors.valid, true);
  score.applyFlatSyncPoints(shortAnchors.syncPoints);
  const exported = score.exportFlatSyncPoints();
  assert.equal(exported.length, 2);
  assert.equal(exported[0].millisecondOffset, 500);
  assert.equal(exported[1].barIndex, 2);
  assert.equal(exported[1].millisecondOffset, 4500);

  // Reject inverted times and duplicate positions.
  assert.equal(validateAnchors([
    {bar: 1, barPosition: 0, occurrence: 0, timeSec: 5},
    {bar: 3, barPosition: 0, occurrence: 0, timeSec: 2},
  ], 16).valid, false);
  assert.equal(validateAnchors([
    {bar: 2, barPosition: 0, occurrence: 0, timeSec: 2},
    {bar: 2, barPosition: 0, occurrence: 0, timeSec: 4},
  ], 16).valid, false);

  // Dragging a playbackRange on the score converts musical ticks to exact Studio A/B loop seconds.
  const playedBars = [
    {barIndex: 0, barOccurence: 0, startTick: 0, durationTicks: 3840},
    {barIndex: 1, barOccurence: 0, startTick: 3840, durationTicks: 3840},
    {barIndex: 2, barOccurence: 0, startTick: 7680, durationTicks: 3840},
  ];
  const loop = tickRangeToAudioLoop(
    {startTick: 3840, endTick: 7680},
    playedBars,
    [
      {barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: 500},
      {barIndex: 1, barPosition: 0, barOccurence: 0, millisecondOffset: 3000},
      {barIndex: 2, barPosition: 0, barOccurence: 0, millisecondOffset: 5600},
    ],
    {durationSec: 60},
  );
  assert.deepEqual(loop, {start: 3, end: 5.6});
});

test('TA2 TabExternalSync bridges StudioPlayer and alphaTab without loops and stops RAF on pause/hide/destroy', () => {
  class FakePlayer extends EventTarget {
    constructor() {
      super();
      this.playing = false;
      this.waiting = false;
      this.position = 0;
      this.duration = 60;
      this.calls = [];
    }
    play() { this.calls.push('play'); this.playing = true; this.dispatchEvent(new Event('statechange')); }
    pause() { this.calls.push('pause'); this.playing = false; this.dispatchEvent(new Event('statechange')); }
    seek(sec) { this.calls.push(['seek', sec]); this.position = sec; this.dispatchEvent(new Event('statechange')); }
  }

  const player = new FakePlayer();
  const updatedPositions = [];
  const apiCalls = [];
  let nextFrameId = 1;
  const frames = new Map();

  const fakeApi = {
    playerState: 0,
    player: {
      output: {
        handler: undefined,
        updatePosition(ms) { updatedPositions.push(ms); },
      },
    },
    play() { apiCalls.push('play'); this.playerState = 1; },
    pause() { apiCalls.push('pause'); this.playerState = 0; },
    updateSyncPoints() { apiCalls.push('updateSyncPoints'); },
  };

  let visible = true;
  const sync = new TabExternalSync({
    player,
    api: fakeApi,
    isVisible: () => visible,
    requestFrame: (cb) => { const id = nextFrameId++; frames.set(id, cb); return id; },
    cancelFrame: (id) => { frames.delete(id); },
  });
  sync.setScoreReady(true);

  assert.equal(fakeApi.player.output.handler.backingTrackDuration, 60000);

  // AlphaTab click-to-seek translates ms -> seconds on StudioPlayer without looping back.
  fakeApi.player.output.handler.seekTo(12340);
  assert.deepEqual(player.calls[0], ['seek', 12.34]);
  assert.equal(updatedPositions.at(-1), 12340);

  // Studio Play starts alphaTab, clears any stray internal playbackRange, and re-pushes current position.
  fakeApi.playbackRange = {startTick: 0, endTick: 3840};
  const posCountBeforePlay = updatedPositions.length;
  player.play();
  assert.equal(apiCalls.includes('play'), true);
  assert.equal(fakeApi.playbackRange, null);
  assert.ok(updatedPositions.length >= posCountBeforePlay + 2);
  assert.equal(frames.size, 1);

  // Advance Studio position and simulate RAF tick.
  player.position = 13.0;
  const [id1, cb1] = [...frames.entries()][0];
  frames.delete(id1);
  cb1();
  assert.equal(updatedPositions.at(-1), 13000);
  assert.equal(frames.size, 1);

  // Simulate A/B loop jump backwards.
  player.seek(4.0);
  assert.equal(updatedPositions.at(-1), 4000);

  // Closing the panel stops RAF immediately without pausing Studio audio!
  visible = false;
  sync.setVisible(false);
  assert.equal(frames.size, 0);
  assert.equal(player.playing, true);

  // Re-opening resumes RAF; pausing Studio stops RAF and pauses alphaTab.
  visible = true;
  sync.setVisible(true);
  assert.equal(frames.size, 1);
  player.pause();
  assert.equal(frames.size, 0);
  assert.equal(apiCalls.includes('pause'), true);

  // applySyncPoints calls score + api + pushes current position.
  const score = makeTestScore();
  const ok = sync.applySyncPoints(score, [{barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: 0}]);
  assert.equal(ok, true);
  assert.equal(apiCalls.includes('updateSyncPoints'), true);

  sync.destroy();
  assert.equal(fakeApi.player.output.handler, undefined);
});

test('TA1 Studio HTML keeps experimental controls hidden by default and preserves flex timeline height', async () => {
  const html = await readFile(new URL('../../examples/wam/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="projectTablature"[^>]*hidden/);
  assert.match(html, /id="studioTabPanel"[^>]*hidden/);
  assert.match(html, /projects\/tab-align\/tab-align\.css/);
  const css = await readFile(new URL('../../examples/wam/projects/tab-align/tab-align.css', import.meta.url), 'utf8');
  assert.match(css, /\.studio-timeline-split\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;/s);
});

function fakeBuffer(sr, seconds, valueFn) {
  const length = Math.round(sr * seconds);
  const ch0 = new Float32Array(length);
  const ch1 = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const v = valueFn(i, sr);
    ch0[i] = v;
    ch1[i] = v;
  }
  return {
    sampleRate: sr,
    length,
    duration: length / sr,
    numberOfChannels: 2,
    getChannelData: (c) => (c === 0 ? ch0 : ch1),
  };
}

test('TA3 discovers Studio stems independently of mixer mute/solo, slices with exact offset, and prevents clipping', async () => {
  const sr = 44100;
  const drumsBuf = fakeBuffer(sr, 20, () => 0.9);
  const bassBuf = fakeBuffer(sr, 20, () => 0.9);
  const mixBuf = fakeBuffer(sr, 20, () => 0.5);

  const workspace = {
    project: {
      tracks: [
        {id: 1, name: 'One.mp3', origin: 'original', muted: false, volume: 80},
        {id: 2, name: 'Drums', origin: 'stem', role: 'drums', muted: true, volume: 0},
        {id: 3, name: 'Bass', origin: 'stem', role: 'bass', muted: true, volume: 0},
      ],
    },
  };
  const player = {
    channels: new Map([
      [1, {buffer: mixBuf}],
      [2, {buffer: drumsBuf}],
      [3, {buffer: bassBuf}],
    ]),
  };

  const discovered = discoverStudioAudioSources(workspace, player);
  assert.equal(discovered.sources.length, 3);
  assert.equal(discovered.drums.id, 'track:2');
  assert.equal(discovered.bass.id, 'track:3');
  assert.equal(discovered.mix.id, 'track:1');

  const range = clampExcerptRange(5, 15, 20);
  assert.equal(range.valid, true);
  assert.equal(range.startSec, 5);
  assert.equal(range.endSec, 15);

  // Clamp enforces 120s Beat This! limit.
  const longRange = clampExcerptRange(10, 200, 300, BEAT_THIS_MAX_DURATION_SEC);
  assert.equal(longRange.valid, true);
  assert.equal(longRange.duration, 120);

  const drumsSlice = discovered.drums.extractMono(range.startSec, range.endSec);
  const bassSlice = discovered.bass.extractMono(range.startSec, range.endSec);
  assert.equal(drumsSlice.offsetSec, 5);
  assert.equal(drumsSlice.duration, 10);

  // Build weighted drums+bass mix with clipping prevention (0.65*0.9 + 0.35*0.9 = 0.9 < 0.98).
  const ref = buildReferenceMix({drumsSlice, bassSlice, mode: 'drums+bass'});
  assert.equal(ref.offsetSec, 5);
  assert.equal(ref.mode, 'drums+bass');
  assert.ok(Math.abs(ref.pcm[0] - 0.9) < 1e-5);

  // Overdriven inputs are scaled down to <= 0.98 without mutating playback buffers.
  const loudDrums = {pcm: new Float32Array(100).fill(1.5), sampleRate: sr, offsetSec: 2, duration: 100 / sr};
  const loudBass = {pcm: new Float32Array(100).fill(1.5), sampleRate: sr, offsetSec: 2, duration: 100 / sr};
  const safeRef = buildReferenceMix({drumsSlice: loudDrums, bassSlice: loudBass, mode: 'drums+bass'});
  assert.ok(safeRef.gainApplied < 1);
  assert.ok(safeRef.pcm[0] <= 0.9801);
  assert.ok(Math.abs(drumsBuf.getChannelData(0)[0] - 0.9) < 1e-6);

  // Resampling to 22050 Hz preserves duration.
  const resampled = await resampleToBeatThisRate(ref.pcm, sr, BEAT_THIS_SAMPLE_RATE);
  assert.equal(resampled.length, Math.round(ref.pcm.length / 2));
});

test('TA3 Beat This! grid offsets once, supports x2/div2 and first-beat shift, and maps multi-bar scores', async () => {
  // 16 beats at 120 BPM (0.5s spacing) inside a 10s excerpt starting at offset 12.0s.
  const rawBeats = Array.from({length: 16}, (_, i) => 0.5 + i * 0.5);
  const rawDownbeats = [0.5, 2.5, 4.5, 6.5];
  const wrapped = wrapRawBeatThisResult(
    {beats: rawBeats, downbeats: rawDownbeats, duration: 10, backend: 'wasm'},
    {offsetSec: 12.0, mode: 'drums+bass', sourceIds: ['track:2', 'track:3']},
  );
  assert.equal(wrapped.beatsSec[0], 12.5);
  assert.equal(wrapped.downbeatsSec[0], 12.5);

  const proposal = buildGridSyncProposal(wrapped, {
    multiplier: 1,
    beatShift: 0,
    startBar: 5,
    globalOffsetSec: 0.05,
    barCount: 127,
  });
  assert.equal(proposal.valid, true);
  assert.equal(proposal.mappedBars, 4);
  assert.equal(proposal.startBar, 5);
  assert.equal(proposal.endBar, 8);
  assert.ok(Math.abs(proposal.medianBpm - 120) < 0.1);
  assert.deepEqual(proposal.syncPoints[0], {barIndex: 4, barPosition: 0, barOccurence: 0, millisecondOffset: 12550});
  assert.deepEqual(proposal.syncPoints[1], {barIndex: 5, barPosition: 0, barOccurence: 0, millisecondOffset: 14550});

  // Shift first beat by +1 beat (+0.5s).
  const shifted = buildGridSyncProposal(wrapped, {multiplier: 1, beatShift: 1, startBar: 5, barCount: 127});
  assert.equal(shifted.valid, true);
  assert.equal(shifted.syncPoints[0].millisecondOffset, 13000);

  // Half-time interpretation (div2) halves BPM.
  const half = buildGridSyncProposal(wrapped, {multiplier: 0.5, beatShift: 0, startBar: 1, barCount: 127});
  assert.equal(half.valid, true);
  assert.ok(Math.abs(half.medianBpm - 60) < 0.1);

  // Apply directly to an alphaTab score.
  const score = makeTestScore();
  const bar1Proposal = buildGridSyncProposal(wrapped, {multiplier: 1, beatShift: 0, startBar: 1, barCount: score.masterBars.length});
  score.applyFlatSyncPoints(bar1Proposal.syncPoints);
  assert.equal(score.exportFlatSyncPoints().length, 4);
});

test('TA3 TabBeatThisAdapter forwards progress, transfers bounded copy, and supports cancellation', async () => {
  const progressEvents = [];
  let cancelled = false;
  const fakeClient = {
    request(action, options, transfer) {
      assert.equal(action, 'analyse');
      assert.equal(options.sampleRate, BEAT_THIS_SAMPLE_RATE);
      assert.equal(transfer.length, 1);
      return new Promise((_, reject) => {
        this._reject = reject;
      });
    },
    cancel() {
      cancelled = true;
      this._reject?.(new DOMException('Cancelled', 'AbortError'));
    },
    dispose() { this.cancel(); },
  };
  const adapter = new TabBeatThisAdapter({client: fakeClient, onProgress: (p) => progressEvents.push(p)});
  const promise = adapter.analyseReference({
    pcm: new Float32Array(22050 * 2),
    sampleRate: 22050,
    offsetSec: 10,
  });
  await new Promise((r) => setTimeout(r, 10));
  adapter.cancel();
  await assert.rejects(promise, (err) => err?.name === 'AbortError');
  assert.equal(cancelled, true);
  assert.equal(progressEvents[0]?.state, 'preparing-audio');
});

function synthBassTone(sr, barFreqs, barSec = 2.0) {
  const totalFrames = Math.round(sr * barSec * barFreqs.length);
  const pcm = new Float32Array(totalFrames);
  for (let b = 0; b < barFreqs.length; b++) {
    const freq = barFreqs[b];
    if (!freq) continue;
    const start = Math.round(b * barSec * sr);
    const len = Math.round(barSec * sr);
    for (let i = 0; i < len && start + i < totalFrames; i++) {
      const t = i / sr;
      pcm[start + i] = 0.7 * Math.sin(2 * Math.PI * freq * t);
    }
  }
  return pcm;
}

test('TA4 extracts played order with repeats and alternate endings with exact barOccurence', () => {
  const s = new alphaTab.Settings();
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(
    '\\tempo 120 \\track "Bass" \\tuning (E1 A1 D2 G2) '
    + ':1 r | \\ro :4 0.4 0.4 0.4 0.4 | \\ae 1 :4 3.4 3.4 3.4 3.4 \\rc 2 | \\ae 2 :4 5.4 5.4 5.4 5.4 |',
    s,
  );
  const played = extractPlayedBars(score, alphaTab);
  // Bar 0 (rest), Bar 1 (occ 0), Bar 2 (ae1, occ 0), Bar 1 (occ 1), Bar 3 (ae2, occ 0)
  assert.ok(played.length >= 5);
  const repeatBar = played.filter((p) => p.barIndex === 1);
  assert.equal(repeatBar.length, 2);
  assert.equal(repeatBar[0].barOccurence, 0);
  assert.equal(repeatBar[1].barOccurence, 1);
});

test('TA4 Subsequence DTW skips silent intro bar 1 automatically, preserves repeat occurrences, and honors locked anchor', () => {
  const s = new alphaTab.Settings();
  // Bar 0: silent rest (like Killing In The Name bar 1!)
  // Bar 1: E1 (41.20 Hz), Bar 2: G1 (49.00 Hz), Bar 3: A1 (55.00 Hz), Bar 4: C2 (65.41 Hz)
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(
    '\\tempo 120 \\track "Bass" \\instrument 33 \\tuning (G2 D2 A1 E1) '
    + ':1 r | :4 0.4 0.4 0.4 0.4 | :4 3.4 3.4 3.4 3.4 | :4 5.4 5.4 5.4 5.4 | :4 3.3 3.3 3.3 3.3 |',
    s,
  );
  const played = extractPlayedBars(score, alphaTab);
  const scoreFeat = extractScoreBarFeatures(score, played, {bassTrackIndex: 0});
  assert.equal(scoreFeat.hasBass, true);
  assert.equal(scoreFeat.bars[0].bassActivity, 0);
  assert.ok(scoreFeat.bars[1].bassActivity > 0.5);

  // Synthesize 4 audio bars matching GP bars 2..5 (E1, G1, A1, C2) — no silent bar in audio!
  const sr = 22050;
  const bassPcm = synthBassTone(sr, [41.20, 49.00, 55.00, 65.41], 2.0);
  const downbeatsSec = [0.0, 2.0, 4.0, 6.0];
  const audioFeat = extractAudioBarFeatures({
    bassPcm,
    sampleRate: sr,
    downbeatsSec,
    offsetSec: 0,
  });
  assert.equal(audioFeat.hasBass, true);
  assert.equal(audioFeat.bars.length, 4);

  const dtw = alignBarsSubsequenceDtw(audioFeat.bars, scoreFeat.bars, {useBass: true, useDrums: false});
  assert.equal(dtw.valid, true);
  // Automatically aligned starting at GP Measure 2 (barIndex 1), skipping the silent bar 1!
  assert.equal(dtw.best.startBar, 2);
  assert.equal(dtw.best.endBar, 5);
  assert.equal(dtw.syncPoints.length, 4);
  assert.equal(dtw.syncPoints[0].barIndex, 1);
  assert.equal(dtw.syncPoints[0].millisecondOffset, 0);
  assert.equal(dtw.syncPoints[3].barIndex, 4);
  assert.equal(dtw.syncPoints[3].millisecondOffset, 6000);

  // Strict monotonicity check on FlatSyncPoint[].
  for (let i = 1; i < dtw.syncPoints.length; i++) {
    assert.ok(dtw.syncPoints[i].millisecondOffset > dtw.syncPoints[i - 1].millisecondOffset);
    assert.ok(dtw.syncPoints[i].barIndex > dtw.syncPoints[i - 1].barIndex);
  }

  // Locked anchor overrides alignment cleanly.
  const locked = alignBarsSubsequenceDtw(audioFeat.bars, scoreFeat.bars, {
    useBass: true,
    useDrums: false,
    lockedAnchor: {audioBarIndex: 0, playIndex: 0},
  });
  assert.equal(locked.valid, true);
  assert.equal(locked.best.startBar, 1);

  // TA5 intra-measure beat refinement (4 beats per 2s bar = 0.5s spacing -> 16 sync points).
  const beatsSec = Array.from({length: 16}, (_, i) => i * 0.5);
  const refined = alignBarsSubsequenceDtw(audioFeat.bars, scoreFeat.bars, {
    useBass: true,
    useDrums: false,
    beatsSec,
  });
  assert.equal(refined.valid, true);
  assert.equal(refined.syncPoints.length, 16);
  assert.equal(refined.syncPoints[0].barPosition, 0);
  assert.equal(refined.syncPoints[1].barPosition, 0.25);
  assert.equal(refined.syncPoints[2].barPosition, 0.5);
  assert.equal(refined.syncPoints[3].barPosition, 0.75);
  assert.equal(refined.syncPoints[3].millisecondOffset, 1500);
});

test('TA5/TA6 windowed full-song Beat This! stitches 240s seamlessly and JSON export/import validates SHA-256', () => {
  const windows = planAudioWindows(0, 240);
  assert.equal(windows.length, 3);
  assert.equal(windows[0].startSec, 0);
  assert.equal(windows[0].endSec, 90);
  assert.equal(windows[2].endSec, 240);

  // Simulate 120 BPM (0.5s beats, 2.0s downbeats) across each overlapping window.
  const winResults = windows.map((w) => {
    const dur = w.endSec - w.startSec;
    const beats = [];
    const downbeats = [];
    for (let t = 0; t < dur; t += 0.5) {
      const abs = w.startSec + t;
      beats.push(t);
      if (Math.round(abs * 10) % 20 === 0) downbeats.push(t);
    }
    return {window: w, rawResult: {beats, downbeats, duration: dur, backend: 'wasm'}};
  });

  const stitched = stitchWindowedBeatResults(winResults, {rangeStartSec: 0, rangeEndSec: 240});
  assert.equal(stitched.beatsSec.length, 480);
  assert.equal(stitched.downbeatsSec.length, 120);
  for (let i = 1; i < stitched.beatsSec.length; i++) {
    assert.ok(stitched.beatsSec[i] - stitched.beatsSec[i - 1] >= 0.49);
  }

  // JSON export & hash-checked import.
  const exported = serializeAlignmentMap({
    scoreInfo: {fileName: 'one.gp5', title: 'One', sha256: 'deadbeef', barCount: 127},
    syncPoints: [
      {barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: 500},
      {barIndex: 0, barPosition: 0.5, barOccurence: 0, millisecondOffset: 1500},
    ],
  });
  const ok = deserializeAlignmentMap(JSON.stringify(exported), {expectedScoreSha256: 'deadbeef'});
  assert.equal(ok.valid, true);
  assert.equal(ok.syncPoints.length, 2);
  assert.equal(ok.syncPoints[1].millisecondOffset, 1500);

  const mismatched = deserializeAlignmentMap(JSON.stringify(exported), {expectedScoreSha256: 'otherhash'});
  assert.equal(mismatched.valid, false);
  assert.match(mismatched.error, /autre partition/u);
});

test('TA4/TA5 slope-constrained DTW keeps 1-to-1 lock on repetitive grooves without accelerating or skipping bars', () => {
  // 20 identical groove bars in both audio and GP (with 1 silent intro bar in GP):
  // DTW must map 1-to-1 without taking spurious horizontal/vertical skips.
  const grooveBar = (idx) => ({
    playIndex: idx,
    barIndex: idx,
    barOccurence: 0,
    bassChroma: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bassOnsets: [1, 0, 0, 0],
    bassActivity: 1,
    drumKick: [1, 0, 0, 0],
    drumSnare: [0, 0, 1, 0],
    drumHat: [0.5, 0.5, 0.5, 0.5],
    drumOnsets: [0.5, 0.5, 0.5, 0.5],
    drumActivity: 1,
  });
  const silentBar = {
    playIndex: 0, barIndex: 0, barOccurence: 0,
    bassChroma: new Array(12).fill(0), bassOnsets: [0, 0, 0, 0], bassActivity: 0,
    drumKick: [0, 0, 0, 0], drumSnare: [0, 0, 0, 0], drumHat: [0, 0, 0, 0], drumOnsets: [0, 0, 0, 0], drumActivity: 0,
  };
  const scoreBars = [silentBar, ...Array.from({length: 20}, (_, k) => grooveBar(k + 1))];
  const audioBars = Array.from({length: 20}, (_, i) => ({
    index: i,
    startSec: i * 2.5,
    endSec: (i + 1) * 2.5,
    ...grooveBar(i),
  }));

  const res = alignBarsSubsequenceDtw(audioBars, scoreBars, {useBass: true, useDrums: true});
  assert.equal(res.valid, true);
  assert.equal(res.best.startBar, 2);
  assert.equal(res.best.endBar, 21);
  assert.equal(res.syncPoints.length, 20);
  // Every consecutive GP bar advances by exactly 1 bar (no skipped bars / no acceleration!).
  for (let i = 1; i < res.syncPoints.length; i++) {
    assert.equal(res.syncPoints[i].barIndex - res.syncPoints[i - 1].barIndex, 1);
  }

  // Missing beats on a half-bar silence must NOT inject a bogus barPosition=0.5 at beat 2!
  const sparseBeats = [0.0, 0.625, 2.5, 3.125, 3.75, 4.375]; // bar 0 has only 1 interior beat (beat 2), bar 1 has all 3
  const partialRes = alignBarsSubsequenceDtw(audioBars.slice(0, 2), scoreBars.slice(0, 3), {
    useBass: true,
    useDrums: true,
    beatsSec: sparseBeats,
  });
  const bar0Points = partialRes.syncPoints.filter((p) => p.barIndex === partialRes.syncPoints[0].barIndex);
  const bar1Points = partialRes.syncPoints.filter((p) => p.barIndex === partialRes.syncPoints[0].barIndex + 1);
  assert.equal(bar0Points.length, 1); // Only barPosition=0 (no freeze/sprint distortion!)
  assert.equal(bar1Points.length, 4); // Full 4-beat refinement when all 4 beats are present

  // Stop-time bar smoothing: 4.1s + 1.5s anomaly between clean 2.8s bars is smoothed back to ~2.8s each.
  const jittered = [0, 2.8, 5.6, 9.7, 11.2, 14.0, 16.8].map((t, idx) => ({
    barStartSec: t,
    barEndSec: t + 2.8,
    scoreBar: {expectedDurationSec: 2.8, barIndex: idx},
    smoothed: false,
  }));
  smoothAnomalousBarTimestamps(jittered);
  // Bar 3 (was 9.7s -> 4.1s gap then 1.5s gap) should now sit cleanly around 8.4s!
  assert.ok(Math.abs(jittered[3].barStartSec - 8.4) < 0.05, `Expected ~8.4s, got ${jittered[3].barStartSec}`);
  assert.equal(jittered[3].smoothed, true);

  // Real sustained tempo change (2.8s/bar -> 1.8s/bar) must NOT be smoothed away!
  const realTempoShift = [0, 2.8, 5.6, 8.4, 10.2, 12.0, 13.8, 15.6].map((t, idx) => ({
    barStartSec: t,
    barEndSec: t + (idx < 3 ? 2.8 : 1.8),
    scoreBar: {expectedDurationSec: 2.8, barIndex: idx},
    smoothed: false,
  }));
  smoothAnomalousBarTimestamps(realTempoShift);
  assert.equal(realTempoShift[3].barStartSec, 8.4);
  assert.equal(realTempoShift[4].barStartSec, 10.2);
  assert.equal(realTempoShift[4].smoothed, false);

  // Beat-guided downbeat sanitization drops spurious 0.46s/0.66s/1.30s Beat This! downbeats
  // (like Killing In The Name 180..202s) while preserving real ~2.64s bars and filling missed bars!
  const ratmBeats = [
    180.68, 181.08, 181.78, 182.48, 183.14, 183.80, 184.50, 185.24, 185.88, 186.54, 187.24,
    188.58, 189.28, 189.88, 190.54, 191.20, 191.84, 192.52, 193.18, 193.82, 194.46, 195.12,
    195.78, 196.42, 197.06, 197.72, 198.38, 199.02, 199.68, 200.34, 200.98, 201.64,
  ];
  const ratmRawDownbeats = [
    180.68, 183.80, 185.24, 185.88, 186.54, 187.42, 188.58, 189.42, 189.88,
    192.52, 195.12, 196.42, 197.72, 199.02, 201.64,
  ];
  const cleaned = sanitizeDownbeats(ratmBeats, ratmRawDownbeats, {beatsPerBar: 4});
  // Every resulting bar duration must be cleanly in [1.9s, 4.0s] (no 0.46s/0.66s/1.30s/5.24s spikes!).
  assert.ok(cleaned.length >= 6 && cleaned.length <= 9, `Expected 6-9 bars, got ${cleaned.length}: ${cleaned}`);
  for (let i = 1; i < cleaned.length; i++) {
    const dt = cleaned[i] - cleaned[i - 1];
    assert.ok(dt >= 1.9 && dt <= 4.0, `Bar ${i} duration out of bounds: ${dt.toFixed(2)}s (${cleaned[i - 1]} -> ${cleaned[i]})`);
  }
});

test('TA5 double-time guard prevents 0.5x half-bars on quiet verses and Guitar/Other harmony aligns when bass is silent', async () => {
  // Simulate U2 One: steady 0.66s/beat (~91 BPM), with a 12s transient double-time blip (0.33s/beat) at 21..33s.
  const beats = [];
  for (let t = 0.74; t < 21.24; t += 0.66) beats.push(Number(t.toFixed(2)));
  for (let t = 21.24; t < 33.48; t += 0.33) beats.push(Number(t.toFixed(2)));
  for (let t = 33.48; t < 60.0; t += 0.66) beats.push(Number(t.toFixed(2)));
  const rawDownbeats = [
    0.74, 3.4, 6.04, 8.68, 11.3, 13.96, 16.6, 19.26,
    21.58, 21.9, 24.24, 24.56, 26.86, 27.52, 29.54, 29.84, 32.16, 34.8, 37.44, 40.1,
  ];
  const cleaned = sanitizeDownbeats(beats, rawDownbeats, {beatsPerBar: 4});
  // Every cleaned bar in 0..40s must be ~2.64s (never 1.32s half-bars!).
  for (let i = 1; i < cleaned.length; i++) {
    const dt = cleaned[i] - cleaned[i - 1];
    assert.ok(dt >= 2.15 && dt <= 3.15, `Expected ~2.64s bar, got ${dt.toFixed(2)}s (${cleaned[i - 1]} -> ${cleaned[i]})`);
  }

  // Harmony/Guitar alignment works even on scores where GP bass is completely silent (e.g. bar 1 rest, bar 2 guitar riff)!
  const guitarOnlyScore = alphaTab.importer.ScoreLoader.loadAlphaTex(
    '\\title "Guitar Intro" \\tempo 92 '
    + '\\track "Guitar" \\instrument 25 \\staff {score tabs} \\tuning (E2 A2 D3 G3 B3 E4) '
    + 'r.1 | :4 0.5 2.4 2.3 1.2 | :4 0.4 2.3 3.2 2.1 | '
    + '\\track "Bass" \\instrument 33 \\staff {score tabs} \\tuning (E1 A1 D2 G2) '
    + 'r.1 | r.1 | r.1 |',
    new alphaTab.Settings(),
  );
  const played = extractPlayedBars(guitarOnlyScore, alphaTab);
  const feat = extractScoreBarFeatures(guitarOnlyScore, played, {bassTrackIndex: 1, drumsTrackIndex: null});
  assert.equal(feat.hasHarmony, true);
  assert.equal(feat.hasBass, false);
  assert.equal(feat.bars[0].harmonyActivity, 0); // Bar 1 is silent rest
  assert.ok(feat.bars[1].harmonyActivity > 0.5); // Bar 2 has guitar harmony!
});

test('TA5 backfillLeadingDownbeats recovers missed opening bars on active audio without touching leading silence', () => {
  const sr = 1000;
  const durationSec = 14;
  // Case 1: Active audio from t = 0 (like Miss You where Beat This! starts at 4.52s).
  const activePcm = new Float32Array(sr * durationSec);
  for (let i = 0; i < activePcm.length; i++) activePcm[i] = 0.5 * Math.sin((2 * Math.PI * 110 * i) / sr);
  const missYouDownbeats = [4.52, 6.74, 8.96, 11.18, 13.40];
  const recovered = backfillLeadingDownbeats(missYouDownbeats, {
    bassPcm: activePcm,
    sampleRate: sr,
    offsetSec: 0,
  });
  assert.equal(recovered.length, 7);
  assert.ok(Math.abs(recovered[0] - 0.08) < 0.05, `Expected ~0.08s, got ${recovered[0]}`);
  assert.ok(Math.abs(recovered[1] - 2.30) < 0.05, `Expected ~2.30s, got ${recovered[1]}`);
  assert.equal(recovered[2], 4.52);

  // Case 2: Leading silence for 4.52s -> must NOT backfill silent bars!
  const silentIntroPcm = new Float32Array(sr * durationSec);
  for (let i = Math.floor(4.52 * sr); i < silentIntroPcm.length; i++) {
    silentIntroPcm[i] = 0.5 * Math.sin((2 * Math.PI * 110 * i) / sr);
  }
  const untouched = backfillLeadingDownbeats(missYouDownbeats, {
    bassPcm: silentIntroPcm,
    sampleRate: sr,
    offsetSec: 0,
  });
  assert.deepEqual(untouched, missYouDownbeats);
});

test('V2 auto beat-phase selection recovers from a 2-beat Beat This! downbeat inversion', () => {
  const sr = 11025;
  const barDur = 2.0; // 120 BPM, 4/4 (0.5s/beat)
  const freqs = [41.203, 48.999, 55.0, 65.406, 41.203, 48.999, 55.0, 65.406]; // E1 G1 A1 C2 x2
  const pcs = [4, 7, 9, 0, 4, 7, 9, 0];
  const pcm = new Float32Array(Math.ceil((freqs.length * barDur + 2.0) * sr));
  for (let b = 0; b < freqs.length; b++) {
    const start = Math.floor((1.0 + b * barDur) * sr);
    const len = Math.floor(barDur * sr);
    for (let i = 0; i < len && start + i < pcm.length; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 2.5);
      pcm[start + i] = 0.6 * env * Math.sin(2 * Math.PI * freqs[b] * t);
    }
  }
  // True downbeats are at 1.0, 3.0, 5.0, ..., 15.0. Simulate Beat This! inverted by -2 beats (0.0, 2.0, 4.0, ...).
  const beatsSec = [];
  for (let t = 0.0; t <= 17.0; t += 0.5) beatsSec.push(Number(t.toFixed(2)));
  const invertedDownbeats = [0.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0];

  const scoreBars = pcs.map((pc, idx) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      timeSignatureNumerator: 4,
      expectedDurationSec: barDur,
      relDuration: 1,
      bassChroma: chroma,
      bassOnsets: [1, 0, 0, 0],
      bassActivity: 1,
      drumKick: [0, 0, 0, 0],
      drumSnare: [0, 0, 0, 0],
      drumHat: [0, 0, 0, 0],
      drumOnsets: [0, 0, 0, 0],
      drumActivity: 0,
      harmonyChroma: new Array(12).fill(0),
      harmonyOnsets: [0, 0, 0, 0],
      harmonyActivity: 0,
    };
  });

  const run = alignWithAutoBeatPhase({
    downbeatsSec: invertedDownbeats,
    beatsSec,
    beatsPerBar: 4,
    shiftDownbeats: shiftDownbeatsByBeats,
    extractAudioBars: (dbs) => extractAudioBarFeatures({
      bassPcm: pcm,
      sampleRate: sr,
      downbeatsSec: dbs,
      offsetSec: 0,
    }),
    scoreBars,
    dtwOptions: {scoreHasBass: true, scoreHasDrums: false, scoreHasHarmony: false},
  });

  assert.equal(run.valid, true);
  assert.equal(run.selectedBeatShift, 2);
  assert.equal(run.best.startBar, 1);
  assert.ok(Math.abs(run.syncPoints[0].millisecondOffset - 1000) <= 50, `Expected ~1000ms, got ${run.syncPoints[0].millisecondOffset}`);
});

test('V2 forward Jump-DTW bridges an 8-bar mid-song radio edit cut while staying strictly monotonic', () => {
  const makeBar = (idx, pc, startSec = null) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      index: idx,
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      startSec: startSec ?? idx * 2.0,
      endSec: (startSec ?? idx * 2.0) + 2.0,
      expectedDurationSec: 2.0,
      relDuration: 1,
      timeSignatureNumerator: 4,
      bassChroma: chroma,
      bassOnsets: [1, 0, 0, 0],
      bassActivity: 1,
      drumKick: [1, 0, 0, 0],
      drumSnare: [0, 0, 1, 0],
      drumHat: [0.5, 0.5, 0.5, 0.5],
      drumOnsets: [0.5, 0.5, 0.5, 0.5],
      drumActivity: 1,
      harmonyChroma: chroma,
      harmonyOnsets: [1, 0, 0, 0],
      harmonyActivity: 1,
    };
  };

  // 24-bar score: section A (bars 1-8, E/G), section B (bars 9-16, C#/F# - cut in radio edit!), section C (bars 17-24, A/D).
  const scorePcs = [
    4, 7, 4, 7, 4, 7, 4, 7,
    1, 6, 1, 6, 1, 6, 1, 6,
    9, 2, 9, 2, 9, 2, 9, 2,
  ];
  const scoreBars = scorePcs.map((pc, idx) => makeBar(idx, pc));
  // Radio edit audio has only section A (8 bars) + section C (8 bars) = 16 audio bars!
  const audioPcs = [...scorePcs.slice(0, 8), ...scorePcs.slice(16, 24)];
  const audioBars = audioPcs.map((pc, idx) => makeBar(idx, pc, idx * 2.0));

  const res = alignBarsSubsequenceDtw(audioBars, scoreBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    enableJumps: true,
    jumpPenalty: 2.6,
  });

  assert.equal(res.valid, true);
  assert.equal(res.best.startBar, 1);
  assert.equal(res.best.endBar, 24);
  assert.equal(res.jumps.length, 1);
  assert.equal(res.jumps[0].fromBar, 8);
  assert.equal(res.jumps[0].toBar, 17);
  // Sync points must remain strictly monotonic in both barIndex and millisecondOffset.
  for (let i = 1; i < res.syncPoints.length; i++) {
    assert.ok(res.syncPoints[i].barIndex > res.syncPoints[i - 1].barIndex);
    assert.ok(res.syncPoints[i].millisecondOffset > res.syncPoints[i - 1].millisecondOffset);
  }
});

test('V2 auto-transposition aligns an Eb-tuned GP tab against a standard-E studio recording (like U2 One)', () => {
  const makeHarmonyBar = (idx, pc, startSec = null) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      index: idx,
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      startSec: startSec ?? idx * 2.64,
      endSec: (startSec ?? idx * 2.64) + 2.64,
      expectedDurationSec: 2.64,
      relDuration: 1,
      timeSignatureNumerator: 4,
      bassChroma: new Array(12).fill(0),
      bassOnsets: [0, 0, 0, 0],
      bassActivity: 0,
      drumKick: [1, 0, 0, 0],
      drumSnare: [0, 0, 1, 0],
      drumHat: [0.5, 0.5, 0.5, 0.5],
      drumOnsets: [0.5, 0.5, 0.5, 0.5],
      drumActivity: 1,
      harmonyChroma: chroma,
      harmonyOnsets: [1, 0, 0, 0],
      harmonyActivity: 1,
    };
  };

  // Studio audio in Am (A=9, D=2, F=5, G=7); GP5 tab tuned 1 semitone down in Eb (G#=8, C#=1, E=4, F#=6).
  const audioPcs = [9, 2, 5, 7, 9, 2, 5, 7];
  const scorePcs = [8, 1, 4, 6, 8, 1, 4, 6];
  const audioBars = audioPcs.map((pc, i) => makeHarmonyBar(i, pc, 0.74 + i * 2.64));
  const scoreBars = scorePcs.map((pc, i) => makeHarmonyBar(i, pc));

  assert.equal(estimateGlobalChromaShift(audioBars, scoreBars, {useBass: false, useHarmony: true}), 1);
  const res = alignBarsSubsequenceDtw(audioBars, scoreBars, {
    useBass: false,
    useDrums: true,
    useHarmony: true,
  });
  assert.equal(res.valid, true);
  assert.equal(res.detectedSemitoneShift, 1);
  assert.equal(res.best.startBar, 1);
  assert.equal(res.best.endBar, 8);
  assert.ok(res.best.quality > 0.95, `Expected quality > 0.95, got ${res.best.quality}`);
});

test('V2 diagnoseAlignmentWarnings flags mismatched tabs, duration/edition edits, tuning shifts, and stays silent on clean matches', () => {
  // Clean match -> zero warnings.
  const clean = diagnoseAlignmentWarnings({
    candidate: {quality: 0.84, startBar: 1, lowConfidenceCount: 2, barQuality: new Array(80), syncPoints: [{millisecondOffset: 400}]},
    dtwResult: {ambiguous: false, detectedSemitoneShift: 0},
    audioDurationSec: 210,
    scoreDurationSec: 205,
    rangeStartSec: 0,
    scoreHasBass: true,
    scoreHasDrums: true,
  });
  assert.equal(clean.length, 0);

  // Mismatched / wrong tab -> low-match + duration-mismatch + tuning-mismatch + no-rhythm-section.
  const bad = diagnoseAlignmentWarnings({
    candidate: {quality: 0.41, startBar: 8, lowConfidenceCount: 50, barQuality: new Array(80), syncPoints: [{millisecondOffset: 4520}]},
    dtwResult: {ambiguous: true, detectedSemitoneShift: 1},
    audioDurationSec: 250,
    scoreDurationSec: 320,
    rangeStartSec: 0,
    scoreHasBass: false,
    scoreHasDrums: false,
  });
  const codes = new Set(bad.map((w) => w.code));
  assert.ok(codes.has('low-match'));
  assert.ok(codes.has('duration-mismatch'));
  assert.ok(codes.has('late-start-bar'));
  assert.ok(codes.has('tuning-mismatch'));
  assert.ok(codes.has('no-rhythm-section'));
  assert.ok(codes.has('ambiguous-groove'));
});

test('V2 free-end Subsequence DTW aligns cleanly when audio is longer than score (e.g. YouTube outro tail)', () => {
  const makeBar = (idx, pc, startSec = null) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      index: idx,
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      startSec: startSec ?? idx * 1.74,
      endSec: (startSec ?? idx * 1.74) + 1.74,
      expectedDurationSec: 1.74,
      relDuration: 1,
      timeSignatureNumerator: 4,
      bassChroma: chroma,
      bassOnsets: [1, 0, 0, 0],
      bassActivity: 1,
      drumKick: [1, 0, 0, 0],
      drumSnare: [0, 0, 1, 0],
      drumHat: [0.5, 0.5, 0.5, 0.5],
      drumOnsets: [0.5, 0.5, 0.5, 0.5],
      drumActivity: 1,
      harmonyChroma: chroma,
      harmonyOnsets: [1, 0, 0, 0],
      harmonyActivity: 1,
    };
  };
  // 10-bar score vs 24-bar audio (N > 2*M! Previously impossible under Itakura constraints!).
  const scorePcs = [4, 7, 9, 2, 4, 7, 9, 2, 0, 5];
  const scoreBars = scorePcs.map((pc, i) => makeBar(i, pc));
  const audioPcs = [...scorePcs, ...new Array(14).fill(11)]; // 14 extra outro bars
  const audioBars = audioPcs.map((pc, i) => makeBar(i, pc, 7.32 + i * 1.74));

  const res = alignBarsSubsequenceDtw(audioBars, scoreBars, {useBass: true, useDrums: true, useHarmony: true});
  assert.equal(res.valid, true);
  assert.equal(res.best.startBar, 1);
  assert.equal(res.best.endBar, 10);
  assert.equal(res.syncPoints.length, 10);
  assert.ok(Math.abs(res.syncPoints[0].millisecondOffset - 7320) <= 5);
});

test('V2 diagnosePreAlignmentWarnings flags duration/BPM mismatches on load and summarizeReliableSegments finds longest green zone', () => {
  const preClean = diagnosePreAlignmentWarnings({
    audioDurationSec: 329,
    scoreDurationSec: 320,
    audioBpm: 90,
    scoreBpm: 90,
    scoreHasBass: true,
    scoreHasDrums: true,
    playedBarCount: 120,
  });
  assert.equal(preClean.length, 0);

  const preWarn = diagnosePreAlignmentWarnings({
    audioDurationSec: 329,
    scoreDurationSec: 210,
    audioBpm: 90,
    scoreBpm: 120,
    scoreHasBass: false,
    scoreHasDrums: false,
    playedBarCount: 83,
  });
  const codes = new Set(preWarn.map((w) => w.code));
  assert.ok(codes.has('pre-duration-mismatch'));
  assert.ok(codes.has('pre-bpm-mismatch'));
  assert.ok(codes.has('pre-no-rhythm'));

  // 12 good bars followed by 8 bad bars -> bestSegment must be bars 1..12!
  const barQuality = [];
  for (let i = 0; i < 20; i++) {
    barQuality.push({
      barIndex: i,
      barOccurence: 0,
      audioSec: i * 2.5,
      cost: i < 12 ? 0.18 : 0.72,
    });
  }
  const summary = summarizeReliableSegments(barQuality);
  assert.ok(summary.bestSegment);
  assert.equal(summary.bestSegment.startBar, 1);
  assert.ok(summary.bestSegment.endBar >= 11 && summary.bestSegment.endBar <= 12);
  assert.ok(summary.bestSegment.barCount >= 11);
  assert.equal(summary.bars[0].tier, 'good');
  assert.equal(summary.bars[19].tier, 'bad');
});

test('V2 vocals activity + Jump-DTW skips an extra repeated blues verse when bass+drums are identical', () => {
  // 12-bar minor blues harmonic cycle (identical bass + drums across every chorus).
  const bluesCycle = [11, 11, 11, 11, 4, 4, 11, 11, 7, 6, 11, 11];
  const makeBluesBar = (idx, pc, hasVocal, startSec = null) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      index: idx,
      playIndex: idx,
      barIndex: idx,
      barOccurence: 0,
      startSec: startSec ?? idx * 2.6,
      endSec: (startSec ?? idx * 2.6) + 2.6,
      expectedDurationSec: 2.6,
      relDuration: 1,
      timeSignatureNumerator: 4,
      bassChroma: chroma,
      bassOnsets: [1, 0, 0.5, 0],
      bassActivity: 1,
      drumKick: [1, 0, 0.5, 0],
      drumSnare: [0, 1, 0, 1],
      drumHat: [0.5, 0.5, 0.5, 0.5],
      drumOnsets: [0.5, 0.5, 0.5, 0.5],
      drumActivity: 1,
      harmonyChroma: chroma,
      harmonyOnsets: [1, 0, 0, 0],
      harmonyActivity: 1,
      vocalOnsets: hasVocal ? [0.6, 0.7, 0.6, 0.3] : [0, 0, 0, 0],
      vocalActivity: hasVocal ? 1 : 0,
    };
  };

  // Score: 36 bars = Verse 1 (vocals) + Extra Verse 2 (vocals) + Guitar Solo (instrumental)
  const scoreBars = [
    ...bluesCycle.map((pc, k) => makeBluesBar(k, pc, true)),
    ...bluesCycle.map((pc, k) => makeBluesBar(12 + k, pc, true)),
    ...bluesCycle.map((pc, k) => makeBluesBar(24 + k, pc, false)),
  ];
  // Audio: 24 bars = Verse 1 (vocals) + Guitar Solo (instrumental)
  const audioBars = [
    ...bluesCycle.map((pc, k) => makeBluesBar(k, pc, true, k * 2.6)),
    ...bluesCycle.map((pc, k) => makeBluesBar(12 + k, pc, false, (12 + k) * 2.6)),
  ];

  // Without vocals, identical bass+drums cannot justify paying jumpPenalty.
  const withoutVocals = alignBarsSubsequenceDtw(audioBars, scoreBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    useVocals: false,
    enableJumps: true,
    preferEarlyStart: true,
  });
  assert.equal(withoutVocals.valid, true);
  assert.equal(withoutVocals.jumps.length, 0);

  // With vocals active, Jump-DTW skips exactly 12 bars (1 repeated verse) and locks onto bar 25 (Solo).
  const res = alignBarsSubsequenceDtw(audioBars, scoreBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    useVocals: true,
    enableJumps: true,
    preferEarlyStart: true,
  });

  assert.equal(res.valid, true);
  assert.equal(res.best.startBar, 1);
  assert.equal(res.best.endBar, 36);
  assert.equal(res.jumps.length, 1);
  assert.equal(res.jumps[0].toBar - res.jumps[0].fromBar - 1, 12);
  assert.equal(res.syncPoints[12].barIndex, 24);
});

test('TA3/V2 buildGridSyncProposal preserves neural downbeats across breaks when beatsPerBar is passed (no 1-beat drift)', () => {
  // Simulate RATM "Killing in the Name" intro break: 2 bars of 4 beats, then a 3-beat break
  // where Beat This! re-locks downbeats on the true beat 1 afterward.
  const rawBeats = [
    0.5, 1.0, 1.5, 2.0, // bar 1 (idx 0..3)
    2.5, 3.0, 3.5, 4.0, // bar 2 (idx 4..7)
    4.5, 5.0, 5.5,      // 3-beat break (idx 8..10)
    6.0, 6.5, 7.0, 7.5, // bar 4 re-locked at 6.0 (idx 11..14)
    8.0, 8.5, 9.0, 9.5, // bar 5 at 8.0 (idx 15..18)
  ];
  const rawDownbeats = [0.5, 2.5, 6.0, 8.0];
  const wrapped = wrapRawBeatThisResult({beats: rawBeats, downbeats: rawDownbeats, duration: 10.5});

  const proposal = buildGridSyncProposal(wrapped, {beatsPerBar: 4});
  assert.equal(proposal.valid, true);
  // Must stay locked on Beat This!'s neural downbeats (6.0, 8.0), NOT drift to beats[12]=6.5, beats[16]=8.5!
  assert.ok(proposal.downbeatsSec.includes(6.0), `expected 6.0 in ${proposal.downbeatsSec}`);
  assert.ok(proposal.downbeatsSec.includes(8.0), `expected 8.0 in ${proposal.downbeatsSec}`);
  assert.ok(!proposal.downbeatsSec.includes(6.5), `unexpected 1-beat drift 6.5 in ${proposal.downbeatsSec}`);

  // Also ensure non-3/4 meters (e.g. 6/8) do not throw in TempoProposal.
  const proposal68 = buildGridSyncProposal(wrapped, {beatsPerBar: 6});
  assert.equal(proposal68.valid, true);
});

test('V2 extractScoreSections extracts GP markers with repeat numbering and section-only DTW locates a solo anywhere in audio', () => {
  // Score with no markers -> [].
  assert.deepEqual(extractScoreSections({masterBars: [{start: 0}, {start: 3840}]}), []);

  // Score with markers starting at bar 5 (implicit Début on bars 1..4) and repeated Chorus.
  const masterBars = Array.from({length: 20}, (_, i) => ({
    start: i * 3840,
    calculateDuration: () => 3840,
    section: i === 4 ? {text: 'Verse'} : i === 8 ? {text: 'Chorus'} : i === 12 ? {marker: 'S', text: 'Guitar Solo'} : null,
  }));
  const playedBars = [
    ...Array.from({length: 12}, (_, i) => ({playIndex: i, barIndex: i, barOccurence: 0, startTick: i * 3840, durationTicks: 3840})),
    // Repeat Chorus (bars 8..11) before Guitar Solo (bars 12..19)
    ...Array.from({length: 4}, (_, k) => ({playIndex: 12 + k, barIndex: 8 + k, barOccurence: 1, startTick: (12 + k) * 3840, durationTicks: 3840})),
    ...Array.from({length: 8}, (_, k) => ({playIndex: 16 + k, barIndex: 12 + k, barOccurence: 0, startTick: (16 + k) * 3840, durationTicks: 3840})),
  ];
  const sections = extractScoreSections({masterBars}, playedBars);
  assert.equal(sections.length, 5);
  assert.equal(sections[0].label, 'Début');
  assert.equal(sections[0].startBar, 1);
  assert.equal(sections[0].endBar, 4);
  assert.equal(sections[1].label, 'Verse');
  assert.equal(sections[2].label, 'Chorus');
  assert.equal(sections[3].label, 'Chorus (2)');
  assert.equal(sections[4].label, 'S — Guitar Solo');
  assert.equal(sections[4].startPlayIndex, 16);
  assert.equal(sections[4].endPlayIndex, 23);

  // Section-scoped DTW (allowAudioSubsequenceStart): locate an 8-bar solo placed at audio bars 34..41
  // inside a 60-bar song, even though its GP bar numbers are 75..82.
  const makeBar = (idx, pc, barIndex = idx, startSec = idx * 1.75) => {
    const chroma = new Array(12).fill(0);
    chroma[pc] = 1;
    return {
      index: idx,
      playIndex: idx,
      barIndex,
      barOccurence: 0,
      startSec,
      endSec: startSec + 1.75,
      expectedDurationSec: 1.75,
      relDuration: 1,
      timeSignatureNumerator: 4,
      bassChroma: chroma,
      bassOnsets: [1, 0, 0.5, 0],
      bassActivity: 1,
      drumKick: [1, 0, 0.5, 0],
      drumSnare: [0, 1, 0, 1],
      drumHat: [0.5, 0.5, 0.5, 0.5],
      drumOnsets: [0.5, 0.5, 0.5, 0.5],
      drumActivity: 1,
      harmonyChroma: chroma,
      harmonyOnsets: [1, 0, 0, 0],
      harmonyActivity: 1,
    };
  };
  const soloPcs = [3, 6, 8, 10, 1, 5, 8, 11];
  const audioPcs = Array.from({length: 60}, (_, i) => (i >= 34 && i < 42 ? soloPcs[i - 34] : (i % 2 === 0 ? 4 : 2)));
  const audioBars = audioPcs.map((pc, i) => makeBar(i, pc, i, i * 1.75));
  const sectionScoreBars = soloPcs.map((pc, k) => makeBar(k, pc, 74 + k, 0));

  const res = alignBarsSubsequenceDtw(audioBars, sectionScoreBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    allowAudioSubsequenceStart: true,
  });
  assert.equal(res.valid, true);
  assert.equal(res.best.startBar, 75);
  assert.equal(res.best.endBar, 82);
  assert.equal(res.best.startAudioBarIndex, 34);
  assert.ok(Math.abs(res.syncPoints[0].millisecondOffset - Math.round(34 * 1.75 * 1000)) <= 5);

  // Beat It regression: D-standard GP5 (+1 semitone below Eb studio audio) must still locate the
  // solo cleanly via fullScoreBars global transposition and NEVER compress into t=0 via (1,2) skips!
  const transposedAudioBars = audioPcs.map((pc, i) => makeBar(i, (pc + 1) % 12, i, i * 1.75));
  const fullScoreBars = audioPcs.map((pc, i) => makeBar(i, pc, i, 0));
  const resTransposed = alignBarsSubsequenceDtw(transposedAudioBars, sectionScoreBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    allowAudioSubsequenceStart: true,
    fullScoreBars,
  });
  assert.equal(resTransposed.valid, true);
  assert.equal(resTransposed.detectedSemitoneShift, 1);
  assert.equal(resTransposed.best.startAudioBarIndex, 34);
  assert.equal(resTransposed.syncPoints.length, 8);

  // Beat It A/B loop regression: when user draws an A/B loop shorter than the GP section
  // (e.g. N=8 solo audio bars vs M=16 "Solo+Outro" GP bars), DTW must align 1:1 to the 8 solo bars
  // instead of compressing all 16 GP bars into 8 audio bars via (1,2) skips!
  const extendedSectionBars = [
    ...sectionScoreBars,
    ...Array.from({length: 8}, (_, k) => makeBar(8 + k, (k % 2 === 0 ? 0 : 7), 82 + k, 0)),
  ];
  const shortLoopAudio = soloPcs.map((pc, i) => makeBar(i, pc, i, 138 + i * 1.75));
  const resShortLoop = alignBarsSubsequenceDtw(shortLoopAudio, extendedSectionBars, {
    useBass: true,
    useDrums: true,
    useHarmony: true,
    allowAudioSubsequenceStart: true,
  });
  assert.equal(resShortLoop.valid, true);
  assert.equal(resShortLoop.best.startBar, 75);
  assert.equal(resShortLoop.best.endBar, 82);
  assert.equal(resShortLoop.syncPoints.length, 8);
  assert.ok(resShortLoop.best.quality > 0.9);
});

test('V2 multi-zone mergeSectionSyncPoints preserves earlier/later zones and tickRangeToSection creates custom user zones', () => {
  const playedBars = Array.from({length: 100}, (_, i) => ({
    playIndex: i,
    barIndex: i,
    barOccurence: 0,
    startTick: i * 3840,
    durationTicks: 3840,
  }));

  // Custom zone from tab selection covering bars 90..95 (0-based 89..94).
  const custom = tickRangeToSection({startTick: 89 * 3840, endTick: 95 * 3840}, playedBars, 'Solo Van Halen');
  assert.ok(custom);
  assert.equal(custom.label, 'Solo Van Halen');
  assert.equal(custom.startBar, 90);
  assert.equal(custom.endBar, 95);
  assert.equal(custom.barCount, 6);
  assert.equal(custom.custom, true);

  // Existing map has Intro (bars 0..3 -> 7..13s) + badly shifted Solo (bars 89..91 -> 190..194s).
  const existing = [
    {barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: 7000},
    {barIndex: 1, barPosition: 0, barOccurence: 0, millisecondOffset: 9000},
    {barIndex: 2, barPosition: 0, barOccurence: 0, millisecondOffset: 11000},
    {barIndex: 89, barPosition: 0, barOccurence: 0, millisecondOffset: 190000},
    {barIndex: 90, barPosition: 0, barOccurence: 0, millisecondOffset: 192000},
    {barIndex: 98, barPosition: 0, barOccurence: 0, millisecondOffset: 210000},
  ];
  // Re-synced Solo at the true 168..172s timestamp:
  const soloFixed = [
    {barIndex: 89, barPosition: 0, barOccurence: 0, millisecondOffset: 168000},
    {barIndex: 90, barPosition: 0, barOccurence: 0, millisecondOffset: 170000},
    {barIndex: 91, barPosition: 0, barOccurence: 0, millisecondOffset: 172000},
  ];

  const merged = mergeSectionSyncPoints(existing, soloFixed, playedBars);
  // Must keep Intro (0,1,2), replace Solo (89,90,91) at 168..172s, AND keep Outro (98 at 210s)!
  assert.deepEqual(merged.map((p) => p.barIndex), [0, 1, 2, 89, 90, 91, 98]);
  assert.equal(merged[3].millisecondOffset, 168000);
  assert.equal(merged[6].millisecondOffset, 210000);
  for (let i = 1; i < merged.length; i++) {
    assert.ok(merged[i].millisecondOffset > merged[i - 1].millisecondOffset);
  }

  // Removing the custom Solo zone strips ONLY its syncPoints while keeping Intro + Outro intact!
  const afterDelete = removeSectionSyncPoints(merged, custom, playedBars);
  assert.deepEqual(afterDelete.map((p) => p.barIndex), [0, 1, 2, 98]);

  // Multi-anchor lockedAnchors[] forces DTW path through EVERY locked (audioBarIndex, playIndex).
  const groove = (idx, startSec = idx * 2) => ({
    index: idx, playIndex: idx, barIndex: idx, barOccurence: 0,
    startSec, endSec: startSec + 2, expectedDurationSec: 2, relDuration: 1, timeSignatureNumerator: 4,
    bassChroma: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bassOnsets: [1, 0, 0, 0], bassActivity: 1,
    drumKick: [1, 0, 0, 0], drumSnare: [0, 1, 0, 1], drumHat: [0.5, 0.5, 0.5, 0.5], drumOnsets: [0.5, 0.5, 0.5, 0.5], drumActivity: 1,
  });
  const aBars = Array.from({length: 12}, (_, i) => groove(i, i * 2));
  const sBars = Array.from({length: 15}, (_, j) => groove(j, 0));
  const multiLock = alignBarsSubsequenceDtw(aBars, sBars, {
    useBass: true, useDrums: true,
    lockedAnchors: [{audioBarIndex: 2, playIndex: 4}, {audioBarIndex: 8, playIndex: 10}],
  });
  assert.equal(multiLock.valid, true);
  assert.equal(multiLock.lockedAnchors.length, 2);
  assert.ok(multiLock.syncPoints.some((p) => p.barIndex === 4 && p.millisecondOffset === 4000));
  assert.ok(multiLock.syncPoints.some((p) => p.barIndex === 10 && p.millisecondOffset === 16000));

  // Exact tail-point override (e.g. live rubato cadenza past Beat This!'s last downbeat):
  // moving barIndex 98 from 210000 ms to 216500 ms and adding barIndex 99 at 221000 ms keeps all earlier bars intact.
  const tail1 = mergeSectionSyncPoints(
    afterDelete.filter((p) => p.barIndex !== 98),
    [{barIndex: 98, barPosition: 0, barOccurence: 0, millisecondOffset: 216500}],
    playedBars,
  );
  const tail2 = mergeSectionSyncPoints(
    tail1,
    [{barIndex: 99, barPosition: 0, barOccurence: 0, millisecondOffset: 221000}],
    playedBars,
  );
  assert.deepEqual(tail2.map((p) => [p.barIndex, p.millisecondOffset]), [
    [0, 7000],
    [1, 9000],
    [2, 11000],
    [98, 216500],
    [99, 221000],
  ]);
});
