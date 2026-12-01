#!/usr/bin/env node
// Automated benchmark & regression harness for Fretwork audio-to-Guitar Pro alignment.
// Usage:
//   npm run eval:tab-align
//   npm run eval:tab-align -- --song stones-miss-you --verbose
//   npm run eval:tab-align -- --update-baseline
//   npm run eval:tab-align -- --markdown

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import * as alphaTab from '../examples/wam/projects/tab-align/vendor/alphatab/alphaTab.min.mjs';
import {describeScore} from '../examples/wam/projects/tab-align/TabScoreModel.js';
import {sanitizeDownbeats} from '../examples/wam/projects/tab-align/TabBeatGrid.js';
import {extractPlayedBars, extractScoreBarFeatures} from '../examples/wam/projects/tab-align/TabScoreFeatures.js';
import {extractAudioBarFeatures} from '../examples/wam/projects/tab-align/TabAudioFeatures.js';
import {alignBarsSubsequenceDtw} from '../examples/wam/projects/tab-align/TabAlignDtw.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'benchmarks/tab-align/manifest.json');
const BASELINE_PATH = path.join(ROOT_DIR, 'benchmarks/tab-align/baseline.json');
const AUDIO_EXTS = ['.wav', '.m4a', '.mp3', '.aac', '.flac', '.ogg'];

function parseArgs(argv) {
  const opts = {
    song: null,
    verbose: false,
    updateBaseline: false,
    markdown: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--verbose' || a === '-v') opts.verbose = true;
    else if (a === '--update-baseline') opts.updateBaseline = true;
    else if (a === '--markdown' || a === '--md') opts.markdown = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--song' && argv[i + 1]) {
      opts.song = argv[++i];
    }
  }
  return opts;
}

// Pure-JS WAV parser (PCM 16/24/32-bit + IEEE float 32-bit) -> mono Float32Array.
function decodeWavBuffer(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Fichier WAV invalide.');
  }
  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      audioFormat = buf.readUInt16LE(body);
      numChannels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, buf.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataOffset < 0 || !dataSize) throw new Error('Chunk data WAV introuvable.');

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  const frameCount = Math.floor(dataSize / frameSize);
  const pcm = new Float32Array(frameCount);
  const invCh = 1 / Math.max(1, numChannels);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    const base = dataOffset + i * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const p = base + ch * bytesPerSample;
      let s = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        s = buf.readFloatLE(p);
      } else if (bitsPerSample === 16) {
        s = buf.readInt16LE(p) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = buf[p];
        const b1 = buf[p + 1];
        const b2 = buf[p + 2];
        let val = b0 | (b1 << 8) | (b2 << 16);
        if (val & 0x800000) val |= ~0xffffff;
        s = val / 8388608;
      } else if (bitsPerSample === 32) {
        s = buf.readInt32LE(p) / 2147483648;
      } else {
        throw new Error(`Format WAV non supporté (format=${audioFormat}, bits=${bitsPerSample}).`);
      }
      sum += s;
    }
    pcm[i] = sum * invCh;
  }
  return {pcm, sampleRate};
}

function decodeAudioFileMono(filePath, targetRate = 22050) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') {
    return decodeWavBuffer(fs.readFileSync(filePath));
  }
  const tmpWav = path.join(os.tmpdir(), `fretwork-eval-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  try {
    try {
      // Built-in macOS converter (zero external dependencies).
      execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${targetRate}`, '-c', '1', filePath, tmpWav], {
        stdio: 'ignore',
      });
    } catch {
      execFileSync('ffmpeg', ['-y', '-i', filePath, '-ac', '1', '-ar', String(targetRate), tmpWav], {
        stdio: 'ignore',
      });
    }
    return decodeWavBuffer(fs.readFileSync(tmpWav));
  } finally {
    try { fs.unlinkSync(tmpWav); } catch { /* ignore */ }
  }
}

function findStemFile(dir, baseNames) {
  if (!dir || !fs.existsSync(dir)) return null;
  for (const name of baseNames) {
    for (const ext of AUDIO_EXTS) {
      const p = path.join(dir, `${name}${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function resampleLinear(pcm, fromRate, toRate) {
  if (fromRate === toRate) return pcm;
  const outLen = Math.max(1, Math.round((pcm.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcm[Math.min(idx, pcm.length - 1)];
    const b = pcm[Math.min(idx + 1, pcm.length - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function synthesizeFixtureAudio(score) {
  const sampleRate = 22050;
  const offsetSec = 0.5;
  const barDur = 2.0; // 120 BPM, 4/4
  const freqs = [41.203, 48.999, 55.0, 65.406]; // E1, G1, A1, C2
  const totalSec = offsetSec + freqs.length * barDur + 0.5;
  const bassPcm = new Float32Array(Math.ceil(totalSec * sampleRate));
  const drumsPcm = new Float32Array(bassPcm.length);

  for (let b = 0; b < freqs.length; b++) {
    const f0 = freqs[b];
    const barStart = offsetSec + b * barDur;
    for (let beat = 0; beat < 4; beat++) {
      const start = Math.floor((barStart + beat * 0.5) * sampleRate);
      const len = Math.floor(0.42 * sampleRate);
      for (let i = 0; i < len && start + i < bassPcm.length; i++) {
        const t = i / sampleRate;
        const env = Math.exp(-t * 3.5);
        bassPcm[start + i] += env * (0.65 * Math.sin(2 * Math.PI * f0 * t) + 0.25 * Math.sin(2 * Math.PI * 2 * f0 * t));
      }
      // Simple kick on beats 1 & 3, snare burst on beats 2 & 4.
      const dLen = Math.floor(0.08 * sampleRate);
      for (let i = 0; i < dLen && start + i < drumsPcm.length; i++) {
        const t = i / sampleRate;
        const env = Math.exp(-t * 30);
        if (beat === 0 || beat === 2) {
          drumsPcm[start + i] += env * 0.7 * Math.sin(2 * Math.PI * (90 - 40 * t * 10) * t);
        } else {
          drumsPcm[start + i] += env * 0.4 * Math.sin(2 * Math.PI * 380 * t);
        }
      }
    }
  }

  const beatsSec = [];
  const downbeatsSec = [];
  for (let b = 0; b < freqs.length; b++) {
    const barStart = offsetSec + b * barDur;
    downbeatsSec.push(barStart);
    for (let beat = 0; beat < 4; beat++) beatsSec.push(barStart + beat * 0.5);
  }
  return {
    sampleRate,
    bassPcm,
    drumsPcm,
    otherPcm: null,
    beatsSec,
    downbeatsSec,
    rangeStartSec: 0,
    scoreTitle: score.title,
  };
}

function predictLandmarkSec(landmark, syncPoints, playedBars) {
  const targetBarIdx = Math.max(0, Math.round(landmark.bar) - 1);
  const targetOcc = Math.max(0, Math.round(landmark.occ ?? 0));
  const barSyncs = syncPoints.filter((p) => (p.barPosition ?? 0) === 0);
  if (!barSyncs.length) return null;

  const exact = barSyncs.find((p) => p.barIndex === targetBarIdx && (p.barOccurence ?? 0) === targetOcc);
  if (exact) return exact.millisecondOffset / 1000;

  // Map sync points to playIndex order and linearly interpolate/extrapolate (matching alphaTab behavior).
  const playIndexOf = (barIndex, barOccurence) =>
    playedBars.findIndex((pb) => pb.barIndex === barIndex && pb.barOccurence === barOccurence);

  const targetPlayIdx = playIndexOf(targetBarIdx, targetOcc);
  if (targetPlayIdx < 0) return null;

  const indexed = barSyncs
    .map((p) => ({playIdx: playIndexOf(p.barIndex, p.barOccurence ?? 0), sec: p.millisecondOffset / 1000}))
    .filter((x) => x.playIdx >= 0)
    .sort((a, b) => a.playIdx - b.playIdx);
  if (!indexed.length) return null;

  if (targetPlayIdx < indexed[0].playIdx) {
    let dt = 0;
    for (let k = targetPlayIdx; k < indexed[0].playIdx; k++) {
      dt += playedBars[k]?.expectedDurationSec ?? 2.0;
    }
    return Math.max(0, indexed[0].sec - dt);
  }
  const last = indexed[indexed.length - 1];
  if (targetPlayIdx > last.playIdx) {
    let dt = 0;
    for (let k = last.playIdx; k < targetPlayIdx; k++) {
      dt += playedBars[k]?.expectedDurationSec ?? 2.0;
    }
    return last.sec + dt;
  }
  for (let i = 0; i + 1 < indexed.length; i++) {
    const a = indexed[i];
    const b = indexed[i + 1];
    if (targetPlayIdx >= a.playIdx && targetPlayIdx <= b.playIdx) {
      const frac = (targetPlayIdx - a.playIdx) / Math.max(1, b.playIdx - a.playIdx);
      return a.sec + frac * (b.sec - a.sec);
    }
  }
  return null;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function evaluateSong(song, thresholds) {
  const scoreAbs = path.resolve(ROOT_DIR, song.scorePath);
  if (!fs.existsSync(scoreAbs)) {
    return {id: song.id, title: song.title, status: 'SKIP', reason: `GP introuvable (${song.scorePath})`};
  }

  const gpBytes = new Uint8Array(fs.readFileSync(scoreAbs));
  const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(gpBytes, new alphaTab.Settings());
  const desc = describeScore(score, {fileName: path.basename(scoreAbs)});
  const playedBars = extractPlayedBars(score, alphaTab);
  const bassTrackIndex = desc.tracks.find((t) => t.family === 'bass')?.index ?? null;
  const drumsTrackIndex = desc.tracks.find((t) => t.family === 'drums')?.index ?? null;
  const scoreFeat = extractScoreBarFeatures(score, playedBars, {bassTrackIndex, drumsTrackIndex});
  const beatsPerBar = playedBars[0]?.timeSignatureNumerator || 4;

  let sampleRate = 22050;
  let bassPcm = null;
  let drumsPcm = null;
  let otherPcm = null;
  let rawBeatsSec = [];
  let rawDownbeatsSec = [];
  let rangeStartSec = 0;

  if (song.synthetic) {
    const syn = synthesizeFixtureAudio(score);
    sampleRate = syn.sampleRate;
    bassPcm = syn.bassPcm;
    drumsPcm = syn.drumsPcm;
    otherPcm = syn.otherPcm;
    rawBeatsSec = syn.beatsSec;
    rawDownbeatsSec = syn.downbeatsSec;
    rangeStartSec = syn.rangeStartSec;
  } else {
    const mediaDir = path.resolve(ROOT_DIR, song.mediaDir || '');
    const gridAbs = path.resolve(ROOT_DIR, song.gridPath || path.join(song.mediaDir || '', 'grid.json'));
    if (!fs.existsSync(gridAbs)) {
      return {id: song.id, title: song.title, status: 'SKIP', reason: 'grid.json absent'};
    }
    const drumsFile = findStemFile(mediaDir, ['drums', 'batterie']);
    const bassFile = findStemFile(mediaDir, ['bass', 'basse']);
    const otherFile = findStemFile(mediaDir, ['other', 'guitar', 'guitare']);
    const mixFile = findStemFile(mediaDir, ['mix', 'original', 'audio', 'track']);
    if (!drumsFile && !bassFile && !otherFile && !mixFile) {
      return {id: song.id, title: song.title, status: 'SKIP', reason: `audio absent dans ${song.mediaDir}`};
    }

    const gridJson = JSON.parse(fs.readFileSync(gridAbs, 'utf8'));
    rawBeatsSec = gridJson?.grid?.beatsSec ?? gridJson?.beatsSec ?? [];
    rawDownbeatsSec = gridJson?.grid?.downbeatsSec ?? gridJson?.downbeatsSec ?? [];
    rangeStartSec = Number(gridJson?.source?.rangeStartSec ?? gridJson?.grid?.offsetSec ?? 0) || 0;

    const loadStem = (file) => {
      if (!file) return null;
      const decoded = decodeAudioFileMono(file, sampleRate);
      return decoded.sampleRate === sampleRate ? decoded.pcm : resampleLinear(decoded.pcm, decoded.sampleRate, sampleRate);
    };
    drumsPcm = loadStem(drumsFile || mixFile);
    bassPcm = loadStem(bassFile || mixFile);
    otherPcm = loadStem(otherFile || mixFile);
  }

  const sanitizedDownbeats = sanitizeDownbeats(rawBeatsSec, rawDownbeatsSec, {beatsPerBar});
  const t0 = performance.now();
  const audioFeat = extractAudioBarFeatures({
    bassPcm,
    drumsPcm,
    otherPcm,
    sampleRate,
    downbeatsSec: sanitizedDownbeats,
    offsetSec: rangeStartSec,
  });

  const useBass = Boolean(scoreFeat.hasBass && audioFeat.hasBass);
  const useDrums = Boolean(scoreFeat.hasDrums && audioFeat.hasDrums);
  const useHarmony = Boolean(scoreFeat.hasHarmony && audioFeat.hasHarmony);
  const anyFeature = useBass || useDrums || useHarmony;

  const dtw = alignBarsSubsequenceDtw(audioFeat.bars, scoreFeat.bars, {
    useBass: anyFeature ? useBass : true,
    useDrums: anyFeature ? useDrums : true,
    useHarmony,
    preferEarlyStart: rangeStartSec < 1.0,
    beatsSec: rawBeatsSec,
  });
  const elapsedMs = performance.now() - t0;

  if (!dtw.valid) {
    return {id: song.id, title: song.title, status: 'FAIL', reason: dtw.error || 'DTW invalid'};
  }

  const landmarks = Array.isArray(song.landmarks) ? song.landmarks : [];
  if (!landmarks.length) {
    return {
      id: song.id,
      title: song.title,
      status: 'NO_TRUTH',
      reason: 'Aucun repère (landmarks) défini dans manifest.json',
      startBar: dtw.best.startBar,
      endBar: dtw.best.endBar,
      quality: dtw.best.quality,
      margin: dtw.margin,
      elapsedMs,
    };
  }

  const details = [];
  const absErrorsMs = [];
  for (const lm of landmarks) {
    const predSec = predictLandmarkSec(lm, dtw.syncPoints, playedBars);
    const errMs = predSec == null ? 9999 : (predSec - lm.sec) * 1000;
    const absMs = Math.abs(errMs);
    absErrorsMs.push(absMs);
    details.push({
      bar: lm.bar,
      occ: lm.occ ?? 0,
      label: lm.label || `Bar ${lm.bar}`,
      truthSec: lm.sec,
      predSec,
      errMs,
      absMs,
    });
  }

  const medianMs = percentile(absErrorsMs, 0.5);
  const p95Ms = percentile(absErrorsMs, 0.95);
  const maxMs = Math.max(...absErrorsMs);
  const pct35 = (absErrorsMs.filter((e) => e <= 35).length / absErrorsMs.length) * 100;
  const pct75 = (absErrorsMs.filter((e) => e <= 75).length / absErrorsMs.length) * 100;
  const pct150 = (absErrorsMs.filter((e) => e <= 150).length / absErrorsMs.length) * 100;

  const pass = medianMs <= thresholds.passMedianMs && p95Ms <= thresholds.passP95Ms;
  return {
    id: song.id,
    title: song.title,
    category: song.category,
    status: pass ? 'PASS' : 'FAIL',
    startBar: dtw.best.startBar,
    endBar: dtw.best.endBar,
    quality: dtw.best.quality,
    margin: dtw.margin,
    ambiguous: dtw.ambiguous,
    landmarkCount: landmarks.length,
    medianMs,
    p95Ms,
    maxMs,
    pct35,
    pct75,
    pct150,
    elapsedMs,
    details,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const thresholds = {
    passMedianMs: 120,
    passP95Ms: 250,
    regressionToleranceMs: 25,
    ...(manifest.thresholds ?? {}),
  };
  const baseline = fs.existsSync(BASELINE_PATH) ? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) : null;
  const songs = opts.song ? manifest.songs.filter((s) => s.id === opts.song) : manifest.songs;

  if (!songs.length) {
    console.error(`Aucun morceau trouvé pour --song ${opts.song}`);
    process.exit(1);
  }

  const results = songs.map((s) => evaluateSong(s, thresholds));
  let hasFailure = false;
  let hasRegression = false;

  for (const r of results) {
    if (r.status === 'FAIL') hasFailure = true;
    const prev = baseline?.songs?.[r.id];
    if (prev && Number.isFinite(r.medianMs) && Number.isFinite(prev.medianMs)) {
      r.deltaMedianMs = r.medianMs - prev.medianMs;
      if (r.deltaMedianMs > thresholds.regressionToleranceMs) {
        r.regression = true;
        hasRegression = true;
      }
    }
  }

  if (opts.updateBaseline) {
    const out = {
      schema: 'fretwork.tab-align-baseline',
      version: 1,
      updatedAt: new Date().toISOString(),
      songs: {},
    };
    for (const r of results) {
      if (r.status === 'PASS' || r.status === 'FAIL') {
        out.songs[r.id] = {
          medianMs: Number(r.medianMs.toFixed(1)),
          p95Ms: Number(r.p95Ms.toFixed(1)),
          maxMs: Number(r.maxMs.toFixed(1)),
          pct75: Number(r.pct75.toFixed(1)),
          startBar: r.startBar,
          endBar: r.endBar,
        };
      }
    }
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`Baseline mise à jour : ${path.relative(ROOT_DIR, BASELINE_PATH)}`);
  }

  if (opts.json) {
    console.log(JSON.stringify({thresholds, results}, null, 2));
  } else if (opts.markdown) {
    console.log('| Song | Status | Bars | Med (ms) | P95 (ms) | ≤75 ms | ≤150 ms | Quality |');
    console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |');
    for (const r of results) {
      if (r.status === 'PASS' || r.status === 'FAIL') {
        console.log(
          `| ${r.title} | ${r.regression ? 'REGR' : r.status} | ${r.startBar}–${r.endBar} | ${r.medianMs.toFixed(1)} | ${r.p95Ms.toFixed(1)} | ${r.pct75.toFixed(0)}% | ${r.pct150.toFixed(0)}% | ${(r.quality * 100).toFixed(0)}% |`,
        );
      } else {
        console.log(`| ${r.title} | ${r.status} | — | — | — | — | — | ${r.reason} |`);
      }
    }
  } else {
    console.log('\nFretwork Tab-Alignment Benchmark');
    console.log('================================');
    for (const r of results) {
      if (r.status === 'PASS' || r.status === 'FAIL') {
        const badge = r.regression ? 'REGR' : r.status;
        const delta = Number.isFinite(r.deltaMedianMs)
          ? ` (Δmed ${r.deltaMedianMs >= 0 ? '+' : ''}${r.deltaMedianMs.toFixed(1)} ms)`
          : '';
        console.log(
          `[${badge.padEnd(4)}] ${r.id.padEnd(28)} bars ${r.startBar}–${r.endBar} | med=${r.medianMs.toFixed(1)} ms  p95=${r.p95Ms.toFixed(1)} ms  ≤75ms=${r.pct75.toFixed(0)}%  ≤150ms=${r.pct150.toFixed(0)}%  q=${(r.quality * 100).toFixed(0)}%${delta}  (${r.elapsedMs.toFixed(0)} ms)`,
        );
        if (opts.verbose) {
          for (const d of r.details) {
            const predStr = d.predSec == null ? 'MISSING' : `${d.predSec.toFixed(2)}s`;
            console.log(
              `         bar ${String(d.bar).padStart(3)} (occ ${d.occ}) ${d.label.padEnd(20)} truth=${d.truthSec.toFixed(2)}s  pred=${predStr}  err=${d.errMs >= 0 ? '+' : ''}${d.errMs.toFixed(0)} ms`,
            );
          }
        }
      } else if (r.status === 'NO_TRUTH') {
        console.log(
          `[INFO] ${r.id.padEnd(28)} bars ${r.startBar}–${r.endBar} | q=${(r.quality * 100).toFixed(0)}% | ${r.reason}`,
        );
      } else {
        console.log(`[SKIP] ${r.id.padEnd(28)} ${r.reason}`);
      }
    }
    console.log('');
  }

  if (hasFailure || hasRegression) {
    process.exit(1);
  }
}

main();
