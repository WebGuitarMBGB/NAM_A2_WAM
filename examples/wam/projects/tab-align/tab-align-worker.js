// TA4 Web Worker: runs audio bass/drum/harmony FFT feature extraction and coarse Subsequence DTW off the main thread.
import {extractAudioBarFeatures} from './TabAudioFeatures.js?v=20261201';
import {alignBarsSubsequenceDtw} from './TabAlignDtw.js?v=20261201';

let cachedAudioBars = null;
let cachedScoreBars = null;
let cachedBeatsSec = null;
let cachedFlags = {useBass: true, useDrums: true};

self.onmessage = ({data: req}) => {
  const {id, action} = req;
  const send = (type, payload) => self.postMessage({id, type, ...payload});
  try {
    if (action === 'align-dtw') {
      const t0 = performance.now();
      send('progress', {state: 'audio-features'});
      const audioFeat = extractAudioBarFeatures({
        bassPcm: req.bassPcm ?? null,
        drumsPcm: req.drumsPcm ?? null,
        otherPcm: req.otherPcm ?? null,
        sampleRate: req.sampleRate,
        downbeatsSec: req.downbeatsSec,
        offsetSec: req.offsetSec ?? 0,
        substeps: req.substeps ?? 4,
      });
      const tFeat = performance.now();

      const useBass = Boolean(req.scoreHasBass && audioFeat.hasBass);
      const useDrums = Boolean(req.scoreHasDrums && audioFeat.hasDrums);
      const useHarmony = Boolean(req.scoreHasHarmony && audioFeat.hasHarmony);
      const anyFeature = useBass || useDrums || useHarmony;
      cachedAudioBars = audioFeat.bars;
      cachedScoreBars = req.scoreBars;
      cachedBeatsSec = req.beatsSec ?? null;
      cachedFlags = {
        useBass: anyFeature ? useBass : true,
        useDrums: anyFeature ? useDrums : true,
        useHarmony,
        preferEarlyStart: Boolean(req.preferEarlyStart),
      };

      send('progress', {state: 'dtw-align'});
      const result = alignBarsSubsequenceDtw(cachedAudioBars, cachedScoreBars, {
        ...cachedFlags,
        lockedAnchor: req.lockedAnchor ?? null,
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
          timing: {featuresMs: tFeat - t0, dtwMs: tEnd - tFeat, totalMs: tEnd - t0},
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
          timing: {featuresMs: 0, dtwMs: tEnd - t0, totalMs: tEnd - t0},
        },
      });
      return;
    }

    throw new Error(`Action worker inconnue : ${action}`);
  } catch (error) {
    send('error', {message: error?.message || String(error)});
  }
};
