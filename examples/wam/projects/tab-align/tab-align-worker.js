// TA4/V2 Web Worker: runs multi-stem FFT feature extraction, automatic beat-phase selection,
// and forward Jump-DTW off the main thread.
import {extractAudioBarFeatures, shiftDownbeatsByBeats} from './TabAudioFeatures.js?v=20261216';
import {alignBarsSubsequenceDtw, alignWithAutoBeatPhase} from './TabAlignDtw.js?v=20261216';

let cachedAudioBars = null;
let cachedScoreBars = null;
let cachedBeatsSec = null;
let cachedFlags = {useBass: true, useDrums: true, useHarmony: false, useVocals: false};

self.onmessage = ({data: req}) => {
  const {id, action} = req;
  const send = (type, payload) => self.postMessage({id, type, ...payload});
  try {
    if (action === 'align-dtw') {
      const t0 = performance.now();
      send('progress', {state: 'audio-features'});

      const run = alignWithAutoBeatPhase({
        downbeatsSec: req.downbeatsSec,
        beatsSec: req.beatsSec ?? null,
        beatsPerBar: req.beatsPerBar ?? 4,
        shiftDownbeats: shiftDownbeatsByBeats,
        extractAudioBars: (candidateDownbeats) => extractAudioBarFeatures({
          bassPcm: req.bassPcm ?? null,
          drumsPcm: req.drumsPcm ?? null,
          otherPcm: req.otherPcm ?? null,
          vocalsPcm: req.vocalsPcm ?? null,
          sampleRate: req.sampleRate,
          downbeatsSec: candidateDownbeats,
          offsetSec: req.offsetSec ?? 0,
          substeps: req.substeps ?? 4,
        }),
        scoreBars: req.scoreBars,
        enableAutoPhase: req.autoPhase !== false,
        dtwOptions: {
          scoreHasBass: Boolean(req.scoreHasBass),
          scoreHasDrums: Boolean(req.scoreHasDrums),
          scoreHasHarmony: Boolean(req.scoreHasHarmony),
          scoreHasVocals: Boolean(req.scoreHasVocals),
          preferEarlyStart: Boolean(req.preferEarlyStart),
          allowAudioSubsequenceStart: Boolean(req.allowAudioSubsequenceStart),
          fullScoreBars: req.fullScoreBars ?? null,
          enableJumps: Boolean(req.enableJumps),
          lockedAnchor: req.lockedAnchor ?? null,
          lockedAnchors: req.lockedAnchors ?? null,
          globalOffsetSec: req.globalOffsetSec ?? 0,
        },
      });
      const tEnd = performance.now();

      const audioFeat = run._audioFeat ?? {bars: []};
      const flags = run._flags ?? {useBass: true, useDrums: true, useHarmony: false, useVocals: false};
      delete run._audioFeat;
      delete run._flags;

      cachedAudioBars = audioFeat.bars;
      cachedScoreBars = req.scoreBars;
      cachedBeatsSec = req.beatsSec ?? null;
      cachedFlags = {
        ...flags,
        preferEarlyStart: Boolean(req.preferEarlyStart),
        allowAudioSubsequenceStart: Boolean(req.allowAudioSubsequenceStart),
        fullScoreBars: req.fullScoreBars ?? null,
        enableJumps: Boolean(req.enableJumps),
      };

      send('result', {
        result: {
          ...run,
          audioBarsCount: cachedAudioBars.length,
          scoreBarsCount: cachedScoreBars.length,
          usedBass: cachedFlags.useBass,
          usedDrums: cachedFlags.useDrums,
          usedHarmony: cachedFlags.useHarmony,
          usedVocals: Boolean(cachedFlags.useVocals),
          timing: {totalMs: tEnd - t0},
        },
      });
      return;
    }

    if (action === 'realign-cached') {
      if (!cachedAudioBars || !cachedScoreBars) {
        throw new Error('Aucun calcul DTW en cache à recalculer.');
      }
      const t0 = performance.now();
      const result = alignBarsSubsequenceDtw(cachedAudioBars, cachedScoreBars, {
        ...cachedFlags,
        lockedAnchor: req.lockedAnchor ?? null,
        lockedAnchors: req.lockedAnchors ?? null,
        globalOffsetSec: req.globalOffsetSec ?? 0,
        beatsSec: cachedBeatsSec,
      });
      const tEnd = performance.now();
      send('result', {
        result: {
          ...result,
          audioBarsCount: cachedAudioBars.length,
          scoreBarsCount: cachedScoreBars.length,
          usedBass: cachedFlags.useBass,
          usedDrums: cachedFlags.useDrums,
          usedHarmony: cachedFlags.useHarmony,
          usedVocals: Boolean(cachedFlags.useVocals),
          timing: {totalMs: tEnd - t0},
        },
      });
      return;
    }

    throw new Error(`Action worker inconnue : ${action}`);
  } catch (error) {
    send('error', {message: error?.message || String(error)});
  }
};
