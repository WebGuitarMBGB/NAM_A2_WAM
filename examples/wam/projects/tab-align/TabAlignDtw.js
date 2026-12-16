// TA4: Coarse Subsequence DTW between audio bars and GP played bars,
// ambiguity / multi-candidate reporting, locked-anchor recalculation,
// and strictly monotonic FlatSyncPoint[] generation.

function cosineDistance(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 1e-12 && nb <= 1e-12) return 0; // Both silent -> match
  if (na <= 1e-12 || nb <= 1e-12) return 1; // One silent, one active -> mismatch
  const sim = Math.max(0, Math.min(1, dot / Math.sqrt(na * nb)));
  return 1 - sim;
}

export function barPairCost(audioBar, scoreBar, {
  useBass = true,
  useDrums = true,
  useHarmony = false,
  useVocals = false,
  bassWeight = 0.38,
  drumWeight = 0.32,
  harmonyWeight = 0.42,
  vocalsWeight = 0.36,
  tempoWeight = 0.10,
} = {}) {
  let cost = 0;
  let totalWeight = 0;

  if (useBass) {
    const actDiff = Math.abs((audioBar.bassActivity ?? 0) - (scoreBar.bassActivity ?? 0));
    const chromaDist = cosineDistance(audioBar.bassChroma, scoreBar.bassChroma);
    const onsetDist = cosineDistance(audioBar.bassOnsets, scoreBar.bassOnsets);
    const bassCost = 0.60 * chromaDist + 0.22 * onsetDist + 0.18 * actDiff;
    cost += bassWeight * bassCost;
    totalWeight += bassWeight;
  }

  if (useDrums) {
    const actDiff = Math.abs((audioBar.drumActivity ?? 0) - (scoreBar.drumActivity ?? 0));
    const kickDist = cosineDistance(audioBar.drumKick, scoreBar.drumKick);
    const snareDist = cosineDistance(audioBar.drumSnare, scoreBar.drumSnare);
    const hatDist = cosineDistance(audioBar.drumHat, scoreBar.drumHat);
    const onsetDist = cosineDistance(audioBar.drumOnsets, scoreBar.drumOnsets);
    const drumCost = 0.30 * kickDist + 0.25 * snareDist + 0.15 * hatDist + 0.10 * onsetDist + 0.20 * actDiff;
    cost += drumWeight * drumCost;
    totalWeight += drumWeight;
  }

  if (useHarmony) {
    const actDiff = Math.abs((audioBar.harmonyActivity ?? 0) - (scoreBar.harmonyActivity ?? 0));
    const chromaDist = cosineDistance(audioBar.harmonyChroma, scoreBar.harmonyChroma);
    const onsetDist = cosineDistance(audioBar.harmonyOnsets, scoreBar.harmonyOnsets);
    const harmonyCost = 0.65 * chromaDist + 0.20 * onsetDist + 0.15 * actDiff;
    cost += harmonyWeight * harmonyCost;
    totalWeight += harmonyWeight;
  }

  // Vocals stem vs score vocal/lyrics activity: strongly separates sung verses from instrumental solos
  // on strophic grooves (e.g. 12-bar blues where bass+drums repeat identically across verses and solos).
  if (useVocals) {
    const actDiff = Math.abs((audioBar.vocalActivity ?? 0) - (scoreBar.vocalActivity ?? 0));
    const onsetDist = cosineDistance(audioBar.vocalOnsets, scoreBar.vocalOnsets);
    const vocalCost = 0.72 * actDiff + 0.28 * onsetDist;
    cost += vocalsWeight * vocalCost;
    totalWeight += vocalsWeight;
  }

  // Tempo / bar-duration ratio consistency: anchors big tempo changes (e.g. 115 BPM -> 79 BPM) and odd meters.
  if (tempoWeight > 0 && Number.isFinite(audioBar.relDuration) && Number.isFinite(scoreBar.relDuration)
    && audioBar.relDuration > 0 && scoreBar.relDuration > 0) {
    const logRatio = Math.abs(Math.log2(audioBar.relDuration / scoreBar.relDuration));
    const durCost = Math.min(1, logRatio / 0.55);
    cost += tempoWeight * durCost;
    totalWeight += tempoWeight;
  }

  return totalWeight > 0 ? cost / totalWeight : 0.5;
}

function backtrackPath(ptr, endI, endJ, jumpFrom = null) {
  const path = [];
  const jumps = [];
  let i = endI;
  let j = endJ;
  const cols = ptr._cols;
  while (i >= 0 && j >= 0) {
    path.push([i, j]);
    const step = ptr[i * cols + j];
    if (step === 0) break; // Start of subsequence
    if (step === 1) { i -= 1; j -= 1; }      // (1, 1): 1 audio bar <-> 1 GP bar
    else if (step === 2) { i -= 2; j -= 1; } // (2, 1): 2 audio bars <-> 1 GP bar (extra audio downbeat)
    else if (step === 3) { i -= 1; j -= 2; } // (1, 2): 1 audio bar <-> 2 GP bars (missed audio downbeat)
    else if (step === 4 && jumpFrom) {       // Forward structural jump (Jump-DTW)
      const prevJ = jumpFrom[i * cols + j];
      if (prevJ < 0) break;
      jumps.push({fromAudioIdx: i - 1, toAudioIdx: i, fromPlayIdx: prevJ, toPlayIdx: j});
      i -= 1;
      j = prevJ;
    } else break;
  }
  path.reverse();
  jumps.reverse();
  return {path, jumps};
}

function medianOf(values, fallback = 1) {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!valid.length) return fallback;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

// Smooth ONLY isolated misplaced downbeats (opposite-sign jitter: one bar stretched >1.3x
// immediately followed by one bar compressed <0.77x, or vice versa, so the surrounding bars
// remain anchored). Never smooths across real sustained tempo changes!
export function smoothAnomalousBarTimestamps(entries) {
  const n = entries.length;
  if (n < 3) return entries;

  const scales = new Array(n - 1).fill(1);
  for (let k = 0; k < n - 1; k++) {
    const dt = entries[k + 1].barStartSec - entries[k].barStartSec;
    const expected = Math.max(0.2, entries[k].scoreBar.expectedDurationSec ?? 2.0);
    scales[k] = dt / expected;
  }

  for (let k = 1; k < n - 1; k++) {
    const winStart = Math.max(0, k - 3);
    const winEnd = Math.min(n - 1, k + 3);
    const localScales = [];
    for (let j = winStart; j < winEnd; j++) {
      if (j !== k - 1 && j !== k) localScales.push(scales[j]);
    }
    const med = medianOf(localScales, 1);
    const prevR = scales[k - 1] / med;
    const nextR = scales[k] / med;

    // Only repair true opposite-sign misplaced downbeats (long+short or short+long)
    // whose combined span [k-1 .. k+1] is consistent with the local tempo!
    const oppositeJitter = (prevR > 1.30 && nextR < 0.77) || (prevR < 0.77 && nextR > 1.30);
    const pairAvg = 0.5 * (prevR + nextR);
    if (oppositeJitter && pairAvg >= 0.80 && pairAvg <= 1.25) {
      const ePrev = Math.max(0.2, entries[k - 1].scoreBar.expectedDurationSec ?? 2.0);
      const eCurr = Math.max(0.2, entries[k].scoreBar.expectedDurationSec ?? 2.0);
      const tLeft = entries[k - 1].barStartSec;
      const tRight = entries[k + 1].barStartSec;
      entries[k].barStartSec = tLeft + (tRight - tLeft) * (ePrev / (ePrev + eCurr));
      entries[k].smoothed = true;
      entries[k - 1].smoothed = true;
      // Refresh local scales for subsequent checks.
      scales[k - 1] = (entries[k].barStartSec - tLeft) / ePrev;
      scales[k] = (tRight - entries[k].barStartSec) / eCurr;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    entries[i].barEndSec = entries[i + 1].barStartSec;
  }
  return entries;
}

// Resolve DTW horizontal/vertical repeats into strictly monotonic, invertible sync points,
// with stop-time outlier smoothing and TA5 intra-measure beat refinement using Beat This! beatsSec.
export function pathToFlatSyncPoints(path, audioBars, scoreBars, costMatrix, {
  globalOffsetSec = 0,
  beatsSec = null,
} = {}) {
  const cols = scoreBars.length;
  const gOffset = Number.isFinite(Number(globalOffsetSec)) ? Number(globalOffsetSec) : 0;

  // Group by playIndex (j) and keep the pair with minimum local cost for each GP played bar.
  const bestByScore = new Map();
  for (const [i, j] of path) {
    const c = costMatrix[i * cols + j];
    const prev = bestByScore.get(j);
    if (!prev || c < prev.cost) {
      bestByScore.set(j, {audioIdx: i, playIdx: j, cost: c});
    }
  }

  const ordered = [...bestByScore.values()].sort((a, b) => a.playIdx - b.playIdx);
  const rawEntries = [];
  let lastAudioIdx = -1;
  let lastStartSec = -Infinity;

  for (const item of ordered) {
    if (item.audioIdx <= lastAudioIdx) continue;
    const audioBar = audioBars[item.audioIdx];
    const scoreBar = scoreBars[item.playIdx];
    const startSec = audioBar.startSec;
    if (startSec <= lastStartSec) continue;
    lastAudioIdx = item.audioIdx;
    lastStartSec = startSec;
    rawEntries.push({
      audioIdx: item.audioIdx,
      audioBar,
      scoreBar,
      cost: item.cost,
      barStartSec: startSec,
      barEndSec: audioBar.endSec,
      smoothed: false,
    });
  }

  const entries = smoothAnomalousBarTimestamps(rawEntries);
  const syncPoints = [];
  const barQuality = [];
  let lastMs = -1;
  const hasBeats = Array.isArray(beatsSec) && beatsSec.length > 0;

  for (const entry of entries) {
    const {scoreBar, barStartSec, barEndSec, cost, smoothed, audioIdx} = entry;
    const barStartMs = Math.max(0, Math.round((barStartSec + gOffset) * 1000));
    if (barStartMs <= lastMs) continue;

    lastMs = barStartMs;
    syncPoints.push({
      barIndex: scoreBar.barIndex,
      barPosition: 0,
      barOccurence: scoreBar.barOccurence,
      millisecondOffset: barStartMs,
    });

    // TA5 intra-measure beat refinement: skip on smoothed stop-time bars, and only inject
    // interior beats when ALL expected beats of the bar's time signature are present & near-uniform.
    const barDur = barEndSec - barStartSec;
    if (hasBeats && !smoothed && barDur > 0.25) {
      const expectedBeats = Number.isInteger(scoreBar.timeSignatureNumerator) && scoreBar.timeSignatureNumerator >= 2
        ? scoreBar.timeSignatureNumerator
        : 4;
      const expectedInner = expectedBeats - 1;
      const beatDur = barDur / expectedBeats;
      const margin = Math.min(0.12, beatDur * 0.25);
      const innerBeats = beatsSec.filter(
        (t) => t > barStartSec + margin && t < barEndSec - margin,
      );
      if (innerBeats.length === expectedInner && expectedBeats <= 8) {
        const tolerance = beatDur * 0.28;
        const allPlausible = innerBeats.every((t, k) => {
          const expectedT = barStartSec + (k + 1) * beatDur;
          return Math.abs(t - expectedT) <= tolerance;
        });
        if (allPlausible) {
          for (let k = 0; k < innerBeats.length; k++) {
            const beatMs = Math.max(0, Math.round((innerBeats[k] + gOffset) * 1000));
            const barPosition = Number(((k + 1) / expectedBeats).toFixed(4));
            if (beatMs > lastMs && barPosition > 0 && barPosition < 1) {
              lastMs = beatMs;
              syncPoints.push({
                barIndex: scoreBar.barIndex,
                barPosition,
                barOccurence: scoreBar.barOccurence,
                millisecondOffset: beatMs,
              });
            }
          }
        }
      }
    }

    barQuality.push({
      playIndex: scoreBar.playIndex,
      barIndex: scoreBar.barIndex,
      barOccurence: scoreBar.barOccurence,
      audioBarIndex: audioIdx,
      audioSec: barStartSec + gOffset,
      cost,
      smoothed,
      quality: Math.max(0, Math.min(1, 1 - cost)),
      lowConfidence: cost > 0.55,
    });
  }

  return {syncPoints, barQuality};
}

function rotateChroma(chroma, semitones) {
  if (!chroma?.length || !semitones) return chroma;
  const shift = ((semitones % 12) + 12) % 12;
  if (shift === 0) return chroma;
  const out = new Array(12);
  for (let i = 0; i < 12; i++) out[(i + shift) % 12] = chroma[i];
  return out;
}

// Detect a global tuning/transposition mismatch between audio and GP score (e.g. Eb-tuned
// community tab vs standard-E studio recording, capo, or pitch-shifted backing track).
// Returns shift in [-5, +6] semitones to apply to score chromas, or 0 if already in tune.
export function estimateGlobalChromaShift(audioBars, scoreBars, {useBass = true, useHarmony = true} = {}) {
  const aSum = new Float64Array(12);
  const sSum = new Float64Array(12);
  let aCount = 0;
  let sCount = 0;

  const aLimit = Math.min(audioBars?.length ?? 0, scoreBars?.length ?? 0);
  for (let i = 0; i < aLimit; i++) {
    const bar = audioBars[i];
    if (useBass && (bar.bassActivity ?? 0) > 0.15 && bar.bassChroma?.length === 12) {
      for (let p = 0; p < 12; p++) aSum[p] += bar.bassChroma[p];
      aCount++;
    }
    if (useHarmony && (bar.harmonyActivity ?? 0) > 0.15 && bar.harmonyChroma?.length === 12) {
      for (let p = 0; p < 12; p++) aSum[p] += bar.harmonyChroma[p];
      aCount++;
    }
  }
  for (const bar of scoreBars ?? []) {
    if (useBass && (bar.bassActivity ?? 0) > 0.15 && bar.bassChroma?.length === 12) {
      for (let p = 0; p < 12; p++) sSum[p] += bar.bassChroma[p];
      sCount++;
    }
    if (useHarmony && (bar.harmonyActivity ?? 0) > 0.15 && bar.harmonyChroma?.length === 12) {
      for (let p = 0; p < 12; p++) sSum[p] += bar.harmonyChroma[p];
      sCount++;
    }
  }
  if (aCount < 4 || sCount < 4) return 0;

  let na = 0;
  let ns = 0;
  for (let p = 0; p < 12; p++) { na += aSum[p] * aSum[p]; ns += sSum[p] * sSum[p]; }
  const denom = Math.sqrt(na * ns);
  if (denom <= 1e-9) return 0;

  const sims = new Array(12).fill(0);
  for (let shift = 0; shift < 12; shift++) {
    let dot = 0;
    for (let p = 0; p < 12; p++) dot += aSum[(p + shift) % 12] * sSum[p];
    sims[shift] = dot / denom;
  }

  let bestShift = 0;
  for (let shift = 1; shift < 12; shift++) {
    if (sims[shift] > sims[bestShift]) bestShift = shift;
  }
  if (bestShift === 0) return 0;
  if (sims[bestShift] < 0.65 || sims[bestShift] < sims[0] + 0.15) return 0;
  return bestShift > 6 ? bestShift - 12 : bestShift;
}

export function alignBarsSubsequenceDtw(audioBars, scoreBars, {
  useBass = true,
  useDrums = true,
  useHarmony = false,
  useVocals = false,
  bassWeight = 0.38,
  drumWeight = 0.32,
  harmonyWeight = 0.42,
  vocalsWeight = 0.36,
  tempoWeight = 0.10,
  skipPenalty = 0.45,
  enableJumps = false,
  jumpPenalty = 2.6,
  autoTranspose = true,
  preferEarlyStart = false,
  allowAudioSubsequenceStart = false,
  fullScoreBars = null,
  lockedAnchor = null, // {audioBarIndex, playIndex}
  lockedAnchors = null, // Array<{audioBarIndex, playIndex}>
  globalOffsetSec = 0,
  beatsSec = null,
  maxCandidates = 5,
} = {}) {
  const N = audioBars?.length ?? 0;
  const M = scoreBars?.length ?? 0;
  if (!N || !M) {
    return {valid: false, error: 'Données insuffisantes pour l’alignement DTW.', syncPoints: [], candidates: []};
  }

  const effectiveBass = Boolean(useBass);
  const effectiveDrums = Boolean(useDrums);
  const effectiveHarmony = Boolean(useHarmony);
  const effectiveVocals = Boolean(useVocals);
  const activeAnchors = Array.isArray(lockedAnchors) && lockedAnchors.length
    ? lockedAnchors.filter((a) => Number.isInteger(a?.audioBarIndex) && Number.isInteger(a?.playIndex))
    : (lockedAnchor && Number.isInteger(lockedAnchor.audioBarIndex) && Number.isInteger(lockedAnchor.playIndex) ? [lockedAnchor] : []);
  const anchorByAudioRow = new Map();
  for (const a of activeAnchors) anchorByAudioRow.set(a.audioBarIndex, a.playIndex);
  const hasLockedAnchors = anchorByAudioRow.size > 0;
  // Section-search mode (free start on audio i, match all M GP bars) only applies when
  // audio has at least as many bars as the GP section (N >= M). If the user drew a shorter
  // A/B loop (N < M, e.g. 20-bar solo inside a 38-bar "Solo+Outro" GP section), automatically
  // use standard Subsequence DTW so the N audio bars align 1:1 to the matching N GP bars!
  const audioSubseqMode = Boolean(allowAudioSubsequenceStart && !hasLockedAnchors && N >= M);
  const transposeRefScoreBars = allowAudioSubsequenceStart
    ? (Array.isArray(fullScoreBars) && fullScoreBars.length ? fullScoreBars : null)
    : scoreBars;
  const detectedSemitoneShift = autoTranspose && transposeRefScoreBars && (effectiveBass || effectiveHarmony)
    ? estimateGlobalChromaShift(audioBars, transposeRefScoreBars, {useBass: effectiveBass, useHarmony: effectiveHarmony})
    : 0;
  const alignedScoreBars = detectedSemitoneShift !== 0
    ? scoreBars.map((sb) => ({
      ...sb,
      bassChroma: rotateChroma(sb.bassChroma, detectedSemitoneShift),
      harmonyChroma: rotateChroma(sb.harmonyChroma, detectedSemitoneShift),
    }))
    : scoreBars;

  const costMatrix = new Float32Array(N * M);

  for (let i = 0; i < N; i++) {
    for (let j = 0; j < M; j++) {
      let c = barPairCost(audioBars[i], alignedScoreBars[j], {
        useBass: effectiveBass,
        useDrums: effectiveDrums,
        useHarmony: effectiveHarmony,
        useVocals: effectiveVocals,
        bassWeight,
        drumWeight,
        harmonyWeight,
        vocalsWeight,
        tempoWeight,
      });
      // Enforce locked anchor(s) if provided: prohibit mismatched columns at each locked audio row.
      if (hasLockedAnchors) {
        const expectedPlay = anchorByAudioRow.get(i);
        if (expectedPlay !== undefined && j !== expectedPlay) {
          c = 1e6;
        }
      }
      costMatrix[i * M + j] = c;
    }
  }

  const INF = 1e12;
  const dp = new Float64Array(N * M).fill(INF);
  const ptr = new Uint8Array(N * M);
  const jumpFrom = enableJumps ? new Int32Array(N * M).fill(-1) : null;
  ptr._cols = M;

  // Subsequence DTW:
  // - Standard mode: row 0 (audio bar 0) can start at any score bar j.
  // - Section-search mode (audioSubseqMode): column 0 (section bar 0) can start at any audio bar i.
  if (audioSubseqMode) {
    dp[0] = costMatrix[0];
    ptr[0] = 0;
  } else {
    for (let j = 0; j < M; j++) {
      const startPrior = preferEarlyStart && !hasLockedAnchors && j > 1 ? 0.35 * (j - 1) : 0;
      dp[j] = costMatrix[j] + startPrior;
      ptr[j] = 0;
    }
  }

  // Slope-constrained Itakura-style transitions {(1,1), (2,1), (1,2)} with additive skipPenalty,
  // plus optional forward Jump-DTW (Fremerey/Müller) with high jumpPenalty to absorb mid-song
  // structural cuts (e.g. radio edit omitting a verse or solo) while staying strictly monotonic.
  const prefixMinVal = enableJumps ? new Float64Array(M) : null;
  const prefixMinIdx = enableJumps ? new Int32Array(M) : null;

  for (let i = 1; i < N; i++) {
    if (enableJumps) {
      let bestVal = INF;
      let bestIdx = -1;
      for (let p = 0; p < M; p++) {
        const v = dp[(i - 1) * M + p];
        if (v < bestVal) {
          bestVal = v;
          bestIdx = p;
        }
        prefixMinVal[p] = bestVal;
        prefixMinIdx[p] = bestIdx;
      }
    }

    for (let j = 0; j < M; j++) {
      const c = costMatrix[i * M + j];
      if (audioSubseqMode && j === 0) {
        dp[i * M + 0] = c;
        ptr[i * M + 0] = 0;
        continue;
      }
      let best = INF;
      let dir = 0;
      let jFrom = -1;

      // (1, 1): standard 1-to-1 bar step
      if (j >= 1) {
        const diag = dp[(i - 1) * M + (j - 1)] + c;
        if (diag < best) { best = diag; dir = 1; }
      }

      // (2, 1): 2 audio bars -> 1 GP bar (absorbs an extra/false audio downbeat)
      if (i >= 2 && j >= 1) {
        const v2 = dp[(i - 2) * M + (j - 1)] + 0.5 * (costMatrix[(i - 1) * M + j] + c) + skipPenalty;
        if (v2 < best) { best = v2; dir = 2; }
      }

      // (1, 2): 1 audio bar -> 2 GP bars (absorbs a missed audio downbeat).
      // In section-search mode (audioSubseqMode), every GP bar 0..M-1 must pay its full
      // cost so (1,2) can never cheat by compressing M score bars into M/2 audio bars.
      if (j >= 2) {
        const h2PairCost = audioSubseqMode
          ? (costMatrix[i * M + (j - 1)] + c)
          : (0.5 * (costMatrix[i * M + (j - 1)] + c));
        const h2 = dp[(i - 1) * M + (j - 2)] + h2PairCost + skipPenalty;
        if (h2 < best) { best = h2; dir = 3; }
      }

      // Forward structural jump: (i - 1, p) -> (i, j) for any p <= j - 3 (skips >= 2 GP bars).
      // Guard i >= 4 so a jump can never bypass preferEarlyStart right at the start of the song.
      if (enableJumps && i >= 4 && j >= 3 && prefixMinIdx[j - 3] >= 0) {
        const jumpCost = prefixMinVal[j - 3] + c + jumpPenalty;
        if (jumpCost < best) {
          best = jumpCost;
          dir = 4;
          jFrom = prefixMinIdx[j - 3];
        }
      }

      dp[i * M + j] = best;
      ptr[i * M + j] = dir;
      if (jumpFrom) jumpFrom[i * M + j] = jFrom;
    }
  }

  // Collect ranked distinct candidates from:
  // 1) section-search mode (N >= M): rightmost score column (i, M - 1) for all i (matching full section anywhere in audio), OR
  // 2) standard mode: bottom row (N - 1, j) AND rightmost column (i, M - 1) when N > M.
  const endEntries = [];
  if (audioSubseqMode) {
    for (let i = 0; i < N; i++) {
      const val = dp[i * M + (M - 1)];
      if (val < 1e5) endEntries.push({endI: i, endJ: M - 1, totalCost: val, scoreCost: val / Math.max(1, M)});
    }
  } else {
    for (let j = 0; j < M; j++) {
      const val = dp[(N - 1) * M + j];
      if (val < 1e5) endEntries.push({endI: N - 1, endJ: j, totalCost: val, scoreCost: val / Math.max(1, N)});
    }
    if (N > M) {
      const minEndI = Math.max(0, Math.floor(M * 0.65) - 1);
      for (let i = minEndI; i < N - 1; i++) {
        const val = dp[i * M + (M - 1)];
        if (val < 1e5) endEntries.push({endI: i, endJ: M - 1, totalCost: val, scoreCost: val / Math.max(1, i + 1)});
      }
    }
  }
  endEntries.sort((a, b) => {
    const diff = a.scoreCost - b.scoreCost;
    return Math.abs(diff) > 1e-4 ? diff : (b.endI - a.endI);
  });

  const candidates = [];
  for (const entry of endEntries) {
    const {path, jumps} = backtrackPath(ptr, entry.endI, entry.endJ, jumpFrom);
    const startAudioBarIndex = path[0][0];
    const startPlayIndex = path[0][1];
    // Keep candidates with distinct start positions (>= 2 bars apart).
    if (audioSubseqMode) {
      if (candidates.some((cand) => Math.abs(cand.startAudioBarIndex - startAudioBarIndex) < 2)) continue;
    } else if (candidates.some((cand) => Math.abs(cand.startPlayIndex - startPlayIndex) < 2)) {
      continue;
    }

    const meanCost = entry.totalCost / Math.max(1, path.length);
    const startScore = scoreBars[startPlayIndex];
    const endScore = scoreBars[entry.endJ];
    const {syncPoints, barQuality} = pathToFlatSyncPoints(path, audioBars, scoreBars, costMatrix, {
      globalOffsetSec,
      beatsSec,
    });
    if (!syncPoints.length) continue;

    candidates.push({
      rank: candidates.length + 1,
      startAudioBarIndex,
      startPlayIndex,
      endPlayIndex: entry.endJ,
      startBar: startScore.barIndex + 1,
      startOccurence: startScore.barOccurence,
      endBar: endScore.barIndex + 1,
      endOccurence: endScore.barOccurence,
      meanCost,
      quality: Math.max(0, Math.min(1, 1 - meanCost)),
      syncPoints,
      barQuality,
      jumps: jumps.map((jp) => ({
        fromBar: (scoreBars[jp.fromPlayIdx]?.barIndex ?? jp.fromPlayIdx) + 1,
        toBar: (scoreBars[jp.toPlayIdx]?.barIndex ?? jp.toPlayIdx) + 1,
        audioSec: audioBars[jp.toAudioIdx]?.startSec ?? 0,
      })),
      lowConfidenceCount: barQuality.filter((b) => b.lowConfidence).length,
    });
    if (candidates.length >= maxCandidates) break;
  }

  if (!candidates.length) {
    return {valid: false, error: 'Aucun alignement cohérent trouvé avec ces contraintes.', syncPoints: [], candidates: []};
  }

  const best = candidates[0];
  const second = candidates[1] ?? null;
  const margin = second ? Math.max(0, second.meanCost - best.meanCost) : 1;
  const ambiguous = Boolean(second && margin < 0.04);

  return {
    valid: true,
    error: '',
    best,
    candidates,
    margin,
    ambiguous,
    syncPoints: best.syncPoints,
    barQuality: best.barQuality,
    jumps: best.jumps,
    detectedSemitoneShift,
    lockedAnchor: activeAnchors.length ? {...activeAnchors[0]} : null,
    lockedAnchors: activeAnchors.map((a) => ({...a})),
  };
}

// V2: Evaluate all beat-phase shifts (0 .. beatsPerBar - 1) of Beat This! downbeats to automatically
// recover from beat-1 / beat-3 inversions on syncopated grooves, with a small nativePhaseBonus
// so we keep Beat This!'s native downbeat phase unless another shift clearly wins.
export function alignWithAutoBeatPhase({
  downbeatsSec,
  beatsSec = null,
  beatsPerBar = 4,
  extractAudioBars,
  shiftDownbeats,
  scoreBars,
  dtwOptions = {},
  enableAutoPhase = true,
  nativePhaseBonus = 0.06,
}) {
  const bpb = Math.max(2, Math.min(8, Math.round(Number(beatsPerBar) || 4)));
  const canTestPhases = Boolean(
    enableAutoPhase
    && !dtwOptions.lockedAnchor
    && !(Array.isArray(dtwOptions.lockedAnchors) && dtwOptions.lockedAnchors.length)
    && typeof shiftDownbeats === 'function'
    && Array.isArray(downbeatsSec)
    && downbeatsSec.length >= 6
    && Array.isArray(beatsSec)
    && beatsSec.length >= bpb * 2
    && bpb <= 6,
  );
  const shifts = canTestPhases ? Array.from({length: bpb}, (_, k) => k) : [0];

  let bestRun = null;
  const phaseScores = [];

  for (const shift of shifts) {
    const candidateDownbeats = shift === 0 ? downbeatsSec : shiftDownbeats(beatsSec, downbeatsSec, shift);
    if (!candidateDownbeats?.length) continue;
    const audioFeat = extractAudioBars(candidateDownbeats);
    if (!audioFeat?.bars?.length) continue;

    const useBass = Boolean(dtwOptions.scoreHasBass && audioFeat.hasBass);
    const useDrums = Boolean(dtwOptions.scoreHasDrums && audioFeat.hasDrums);
    const useHarmony = Boolean(dtwOptions.scoreHasHarmony && audioFeat.hasHarmony);
    const useVocals = Boolean(dtwOptions.scoreHasVocals && audioFeat.hasVocals);
    const anyFeature = useBass || useDrums || useHarmony || useVocals;
    const flags = {
      useBass: anyFeature ? useBass : true,
      useDrums: anyFeature ? useDrums : true,
      useHarmony,
      useVocals,
    };

    const res = alignBarsSubsequenceDtw(audioFeat.bars, scoreBars, {
      ...dtwOptions,
      ...flags,
      beatsSec,
    });
    if (!res?.valid) continue;

    const effectiveCost = res.best.meanCost + (shift === 0 ? 0 : nativePhaseBonus);
    phaseScores.push({shift, meanCost: res.best.meanCost, quality: res.best.quality, startBar: res.best.startBar});

    if (!bestRun || effectiveCost < bestRun.effectiveCost) {
      bestRun = {shift, effectiveCost, res, audioFeat, flags};
    }
  }

  if (!bestRun) {
    return {
      valid: false,
      error: 'Aucun alignement cohérent trouvé.',
      syncPoints: [],
      candidates: [],
      selectedBeatShift: 0,
      phaseScores,
    };
  }

  return {
    ...bestRun.res,
    selectedBeatShift: bestRun.shift,
    phaseScores,
    _audioFeat: bestRun.audioFeat,
    _flags: bestRun.flags,
  };
}

function formatMinSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Heuristic diagnostic warnings for users when a GP tab and audio recording appear mismatched
// (wrong song, different edition/duration, missing rhythm tracks, tuning offset, or low confidence).
export function diagnoseAlignmentWarnings({
  candidate = null,
  dtwResult = null,
  audioDurationSec = 0,
  scoreDurationSec = 0,
  rangeStartSec = 0,
  scoreHasBass = true,
  scoreHasDrums = true,
} = {}) {
  const warnings = [];
  if (!candidate) return warnings;

  const quality = Number(candidate.quality) || 0;
  const pct = Math.round(quality * 100);
  const barCount = candidate.barQuality?.length || 0;
  const lowConfRatio = barCount > 0 ? (candidate.lowConfidenceCount || 0) / barCount : 0;
  const fullSong = Number(rangeStartSec) < 1.0;

  if (quality < 0.52 || lowConfRatio > 0.48) {
    warnings.push({
      code: 'low-match',
      severity: 'warning',
      message: `Attention : cette tablature ne semble pas bien correspondre à cet audio (qualité ${pct} %). Il s'agit peut-être d'une autre version, d'un autre morceau ou d'une transcription incomplète.`,
    });
  }

  if (fullSong && audioDurationSec >= 30 && scoreDurationSec >= 30) {
    const relDiff = Math.abs(scoreDurationSec - audioDurationSec) / Math.max(scoreDurationSec, audioDurationSec);
    if (relDiff > 0.20) {
      warnings.push({
        code: 'duration-mismatch',
        severity: quality < 0.62 ? 'warning' : 'info',
        message: `Durée différente entre l'audio (${formatMinSec(audioDurationSec)}) et la tablature (${formatMinSec(scoreDurationSec)}) : il s'agit probablement d'une autre édition (clip, version album ou live).`,
      });
    }
  }

  const firstSec = (candidate.syncPoints?.[0]?.millisecondOffset ?? 0) / 1000;
  if (fullSong && candidate.startBar >= 4) {
    const introHint = firstSec >= 3.0 ? ` après ${formatMinSec(firstSec)} d'intro audio/vidéo` : '';
    warnings.push({
      code: 'late-start-bar',
      severity: quality < 0.62 ? 'warning' : 'info',
      message: `L'audio semble démarrer à la mesure ${candidate.startBar} de la tablature${introHint} (intro coupée ou différente de la partition).`,
    });
  }

  const semiShift = Number(dtwResult?.detectedSemitoneShift) || 0;
  if (semiShift !== 0) {
    const sign = semiShift > 0 ? '+' : '';
    const unit = Math.abs(semiShift) > 1 ? 'demi-tons' : 'demi-ton';
    warnings.push({
      code: 'tuning-mismatch',
      severity: 'info',
      message: `Accordage décalé détecté (${sign}${semiShift} ${unit}) : la tablature et l'audio ne sont pas dans la même tonalité (ex. accordage Eb vs standard), compensé automatiquement.`,
    });
  }

  if (!scoreHasBass && !scoreHasDrums) {
    warnings.push({
      code: 'no-rhythm-section',
      severity: 'info',
      message: 'Cette tablature ne contient ni piste basse ni piste batterie : l’alignement repose uniquement sur l’harmonie guitare/autres et peut être moins précis.',
    });
  }

  if (dtwResult?.ambiguous && quality < 0.72) {
    warnings.push({
      code: 'ambiguous-groove',
      severity: 'warning',
      message: 'Plusieurs calages possibles sur ce groove répétitif : vérifiez le début ou testez une autre proposition dans Options.',
    });
  }

  return warnings;
}

// Instant pre-alignment sanity check run as soon as a GP file is loaded (before Beat This! / DTW).
export function diagnosePreAlignmentWarnings({
  audioDurationSec = 0,
  scoreDurationSec = 0,
  audioBpm = 0,
  scoreBpm = 0,
  scoreHasBass = true,
  scoreHasDrums = true,
  playedBarCount = 0,
} = {}) {
  const warnings = [];
  if (audioDurationSec >= 20 && scoreDurationSec >= 20) {
    const diffSec = scoreDurationSec - audioDurationSec;
    const relDiff = Math.abs(diffSec) / Math.max(scoreDurationSec, audioDurationSec);
    if (relDiff > 0.15) {
      const pct = Math.round((diffSec / audioDurationSec) * 100);
      const sign = pct > 0 ? '+' : '';
      const barsInfo = playedBarCount > 0 ? `, ${playedBarCount} mes. jouées` : '';
      warnings.push({
        code: 'pre-duration-mismatch',
        severity: relDiff > 0.25 ? 'warning' : 'info',
        message: `Durée estimée de la tablature : ${formatMinSec(scoreDurationSec)}${barsInfo} contre ${formatMinSec(audioDurationSec)} pour l'audio (${sign}${pct} %) — vérifiez avant l'alignement qu'il s'agit bien de la même version du morceau (ou délimitez un extrait avec la boucle A/B).`,
      });
    }
  }

  if (audioBpm >= 35 && audioBpm <= 260 && scoreBpm >= 35 && scoreBpm <= 260) {
    const bestRatioErr = Math.min(
      Math.abs(scoreBpm - audioBpm) / audioBpm,
      Math.abs(scoreBpm * 2 - audioBpm) / audioBpm,
      Math.abs(scoreBpm * 0.5 - audioBpm) / audioBpm,
    );
    if (bestRatioErr > 0.16) {
      warnings.push({
        code: 'pre-bpm-mismatch',
        severity: 'info',
        message: `Tempo de la partition (${Math.round(scoreBpm)} BPM) différent du tempo estimé de l'audio (${Math.round(audioBpm)} BPM) : l'alignement s'adaptera automatiquement mais la durée estimée peut être décalée.`,
      });
    }
  }

  if (!scoreHasBass && !scoreHasDrums) {
    warnings.push({
      code: 'pre-no-rhythm',
      severity: 'info',
      message: 'Cette tablature ne contient ni piste basse ni piste batterie : l’alignement utilisera uniquement la guitare/harmonie.',
    });
  }

  return warnings;
}

// Summarize per-bar alignment quality into green/amber/red bars and find the longest reliable green region.
export function summarizeReliableSegments(barQuality = [], {
  goodThreshold = 0.66,
  warnThreshold = 0.48,
  minGoodBars = 4,
} = {}) {
  if (!Array.isArray(barQuality) || !barQuality.length) {
    return {bars: [], goodSegments: [], bestSegment: null, goodRatio: 0};
  }
  const n = barQuality.length;
  const rawQ = barQuality.map((b) => Math.max(0, Math.min(1, 1 - (Number(b.cost) || 0))));
  // 3-bar moving average smooths single-bar blips while preserving true section mismatches.
  const bars = barQuality.map((b, i) => {
    const lo = Math.max(0, i - 1);
    const hi = Math.min(n - 1, i + 1);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += rawQ[k];
    const smoothQ = sum / (hi - lo + 1);
    const tier = smoothQ >= goodThreshold ? 'good' : (smoothQ >= warnThreshold ? 'warn' : 'bad');
    const nextSec = i + 1 < n ? Number(barQuality[i + 1].audioSec) : (Number(b.audioSec) + 2.0);
    return {
      barNumber: (Number(b.barIndex) || 0) + 1,
      barIndex: Number(b.barIndex) || 0,
      barOccurence: Number(b.barOccurence) || 0,
      audioSec: Number(b.audioSec) || 0,
      endSec: Math.max(Number(b.audioSec) || 0, nextSec),
      quality: rawQ[i],
      smoothQuality: smoothQ,
      tier,
    };
  });

  const goodSegments = [];
  let segStart = -1;
  for (let i = 0; i <= n; i++) {
    const isGood = i < n && bars[i].tier === 'good';
    if (isGood && segStart < 0) {
      segStart = i;
    } else if (!isGood && segStart >= 0) {
      const len = i - segStart;
      if (len >= minGoodBars) {
        const slice = bars.slice(segStart, i);
        const meanQuality = slice.reduce((a, x) => a + x.quality, 0) / len;
        goodSegments.push({
          startIdx: segStart,
          endIdx: i - 1,
          startBar: slice[0].barNumber,
          endBar: slice[slice.length - 1].barNumber,
          startSec: slice[0].audioSec,
          endSec: slice[slice.length - 1].endSec,
          barCount: len,
          meanQuality,
        });
      }
      segStart = -1;
    }
  }

  let bestSegment = null;
  for (const seg of goodSegments) {
    if (!bestSegment || seg.barCount > bestSegment.barCount) bestSegment = seg;
  }
  const goodCount = bars.filter((b) => b.tier === 'good').length;
  return {
    bars,
    goodSegments,
    bestSegment,
    goodRatio: goodCount / n,
  };
}
