# AUDIO_GUITAR_PRO_ALIGNE_SPEC.md

## 1. Context & Objective
Extend the `WebGuitarMBGB/NAM_A2_WAM` web application with an **in-browser synchronized Guitar Pro tablature player and multi-stem backing-track engine**.

The system must load:
1. A master audio track (e.g., *Miss You* by The Rolling Stones) and its 4-to-6 separated audio stems (`vocals`, `drums`, `bass`, `guitar`, `piano`, `other`) produced by the existing stem separation pipeline.
2. A multi-track Guitar Pro file (`.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`).

Because real studio recordings exhibit human tempo drift, intro silence, and rubato compared to rigid symbolic Guitar Pro scores, the engine must **automatically compute a dynamic tempo map** in the browser and **align the Guitar Pro score to a chosen reference stem** (e.g., `bass` or `guitar`) using beat/downbeat tracking (**Beat This!**) and pitch/chroma sequence alignment (**Subsequence DTW**), then drive `@coderline/alphatab` in real time alongside Web Audio API multi-stem playback.

---

## 2. Core Functional Requirements

### 2.1 Multi-Track Tablature Rendering & Track Selection
- Parse and render `.gp*` files entirely client-side using `@coderline/alphatab`.
- Display a track selector UI listing all tracks from `api.score.tracks` (name, instrument, tuning, MIDI channel).
- Allow toggling one or multiple tracks simultaneously (`api.renderTracks(selectedTracks)`).
- Render an advancing playback cursor (bar-by-bar and beat-by-beat) with smooth auto-scrolling (`ScrollMode.Continuous` or `ScrollMode.OffScreen`).
- Support clicking any measure/beat in the tablature to seek the multi-stem audio player to the aligned timestamp.

### 2.2 Synchronized Multi-Stem Audio Engine & Timeline
- Play all separated stems (`drums`, `bass`, `guitar`, `vocals`, etc.) in sample-accurate lockstep using the **Web Audio API** (`AudioBufferSourceNode` scheduled against a shared `AudioContext.currentTime` anchor).
- Provide a visual interactive timeline (waveform + measure/beat markers) allowing scrubbing, looping (A/B loop between measures), and play/pause.
- Provide per-stem mixer controls (**Mute**, **Solo**, **Gain/Volume**) so the user can mute/attenuate the guitar or bass stem while reading its tablature and playing live through the `NAM_A2_WAM` amp simulator.
- Support variable playback speed (`0.5x` to `1.25x`) **without pitch shift** (using a phase-vocoder / SoundTouch `AudioWorklet` or granular time-stretcher, falling back to `playbackRate` if needed) while keeping alphaTab's cursor locked to the stretched timeline.

### 2.3 Automatic Audio-to-Score Alignment Pipeline (100% Client-Side)
- **Step 1 — Beat & Downbeat Tracking (`Beat This!` ONNX):**
  - Run the *Beat This!* model exported to ONNX via `onnxruntime-web` (`webgpu` execution provider with `wasm` fallback) inside a dedicated `WebWorker`.
  - Feed a log-Mel spectrogram computed from `drums + bass` stems (or full mix) at 22.05 kHz / 50 fps.
  - Extract precise audio timestamps for all **beats** (`beatTimesMs`) and **downbeats / bar starts** (`downbeatTimesMs`).
- **Step 2 — Reference Stem Feature Extraction:**
  - Allow the user to pick the alignment reference pair: `(GP Track [e.g., Bass or Lead Guitar], Audio Stem [e.g., bass or guitar])`.
  - Extract pitch/chroma features from the isolated audio stem:
    - Primary option: Run `@spotify/basic-pitch` (ONNX / TF.js in WebWorker) to extract symbolic note events `{ startTimeMs, endTimeMs, midiPitch, amplitude }`, OR compute beat-synchronous 12-bin chromagrams + onset strength envelopes.
- **Step 3 — Subsequence Dynamic Time Warping (DTW):**
  - Convert the chosen `alphaTab.model.Track` into a sequence of symbolic measure/beat chroma + onset vectors (`MasterBar` grid).
  - Align the symbolic GP bar sequence against the detected audio `downbeatTimesMs` grid using **Subsequence DTW** (handles intro silence, count-ins, or trailing outro audio cleanly).
  - Produce a deterministic `SyncPoint[]` mapping: `{ barIndex: number, barOccurence: number, millisecondOffset: number }`.
- **Step 4 — Dynamic Injection into `alphaTab`:**
  - Inject the computed `SyncPoint[]` directly into `api.score.masterBars[i]` and invoke `api.updateSyncPoints()` without requiring manual edits in Guitar Pro.
  - Provide a lightweight manual fine-tuning UI (nudge offset `±10 ms`, tap-to-correct downbeat, export/import alignment `.json`).

---

## 3. Technical Architecture & Module Layout

Integrate cleanly into the existing `NAM_A2_WAM` codebase (TypeScript, ES modules, Web Audio / WAM conventions):

```text
src/
└── tab-sync/
    ├── types.ts                      # Core interfaces (SyncMap, StemTrack, AlignmentConfig, BeatGrid)
    ├── audio/
    │   ├── MultiStemPlayer.ts        # Sample-accurate Web Audio multi-stem engine + A/B loop + speed control
    │   └── TimeStretchWorklet.ts     # AudioWorklet for pitch-preserving playback rate control
    ├── ml/
    │   ├── alignment.worker.ts       # WebWorker orchestrating Mel spectrogram, Beat This! ONNX, pitch/chroma, and DTW
    │   ├── melSpectrogram.ts         # Fast FFT + Mel filterbank matching Beat This! preprocessing (22.05kHz, 128 mels, 50fps)
    │   ├── beatThisOnnx.ts           # onnxruntime-web wrapper for Beat This! (beat & downbeat peak-picking)
    │   ├── stemFeatureExtractor.ts   # Basic Pitch / YIN / Beat-synchronous Chroma extractor for isolated stems
    │   └── subsequenceDtw.ts         # Subsequence DTW aligning GP track bars to audio downbeats
    ├── score/
    │   ├── AlphaTabController.ts     # Wrapper around @coderline/alphatab (ExternalMedia mode, track filtering, syncPoints)
    │   └── gpFeatureSerializer.ts    # Extracts MIDI pitches, note onsets, and 12-bin chroma per MasterBar from alphaTab Score
    └── ui/
        ├── TabSyncPanel.ts           # Main container integrated into NAM_A2_WAM layout
        ├── TrackSelector.ts          # Checkboxes for visible GP tracks + reference track/stem pairing
        ├── StemMixerBar.ts           # Mute / Solo / Gain sliders per separated audio stem
        └── TimelineWaveform.ts       # Interactive canvas waveform showing downbeats, sync points, and A/B loop region
```

---

## 4. Key Data Structures (`src/tab-sync/types.ts`)

```typescript
export type StemRole = 'vocals' | 'drums' | 'bass' | 'guitar' | 'piano' | 'other' | 'mix';

export interface StemAsset {
  id: string;
  role: StemRole;
  label: string;
  buffer: AudioBuffer;
  gain: number;
  muted: boolean;
  solo: boolean;
}

export interface BeatGrid {
  beatTimesMs: number[];       // All detected beats in ms
  downbeatTimesMs: number[];   // Detected bar downbeats (beat 1) in ms
  estimatedBpm: number;
}

export interface BarSyncPoint {
  barIndex: number;            // Index into score.masterBars
  barOccurence: number;        // Repeat occurrence (0 for linear playback)
  millisecondOffset: number;   // Exact audio timestamp in ms
  confidence: number;          // DTW local similarity score [0..1]
}

export interface AlignmentProject {
  songId: string;
  gpFileName: string;
  referenceGpTrackIndex: number;
  referenceStemRole: StemRole;
  globalOffsetMs: number;
  beatGrid: BeatGrid;
  syncPoints: BarSyncPoint[];
}
```

---

## 5. Detailed Implementation Specifications

### 5.1 AlphaTab Integration (`AlphaTabController.ts`)
- Configure `alphaTab.Settings`:
  - `player.enablePlayer = true`
  - `player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia`
  - `player.scrollMode = alphaTab.ScrollMode.Continuous`
  - `display.layoutMode = alphaTab.LayoutMode.Page` (or `Horizontal` toggleable)
- **External Media Clock Binding:**
  - Use `api.player.output` custom `ISynthOutput` or drive `api.tickPosition` / external time synchronization at `requestAnimationFrame` (~60 Hz) driven directly by `multiStemPlayer.getCurrentTimeMs()`.
  - Apply `globalOffsetMs` dynamically so user micro-adjustments take effect immediately without recomputing DTW.
- **Dynamic SyncPoints Injection:**
  ```typescript
  public applySyncPoints(syncPoints: BarSyncPoint[]): void {
    const score = this.api.score;
    if (!score) return;

    for (const masterBar of score.masterBars) {
      masterBar.syncPoints = [];
    }

    for (const sp of syncPoints) {
      const mb = score.masterBars[sp.barIndex];
      if (!mb) continue;
      const point = new alphaTab.model.SyncPoint();
      point.barIndex = sp.barIndex;
      point.barOccurence = sp.barOccurence;
      point.millisecondOffset = Math.max(0, Math.round(sp.millisecondOffset));
      mb.addSyncPoint(point);
    }

    this.api.updateSyncPoints();
  }
  ```
- **Track Selection:**
  - Expose `setVisibleTracks(trackIndices: number[])` mapping indices to `trackIndices.map(i => this.api.score.tracks[i])` and calling `this.api.renderTracks(tracks)`.

### 5.2 Multi-Stem Synchronized Playback (`MultiStemPlayer.ts`)
- Must maintain strict sample-accurate synchronization across all `AudioBufferSourceNode` instances:
  - When `play(fromMs)` is called:
    - Compute `startTime = audioCtx.currentTime + 0.02` (20 ms lookahead).
    - Start every stem's `AudioBufferSourceNode` at exact `startTime` with offset `fromMs / 1000`.
    - Route each stem through its dedicated `GainNode` -> master `GainNode` -> `audioCtx.destination` (ensuring live guitar signal routed through the `NAM_A2_WAM` Web Audio graph remains unaffected by backing-track mute/solo or speed changes).
  - Track position via:
    `currentMs = pausedAtMs + (audioCtx.currentTime - startTime) * 1000 * playbackRate`
  - Support **A/B Measure Looping**: when `currentMs >= loopEndMs`, seamlessly reschedule all active stems back to `loopStartMs`.

### 5.3 Beat This! ONNX Inference (`beatThisOnnx.ts`)
- Model input: Log-Mel spectrogram tensor `[1, numFrames, 128]` (`float32`), sampled at 22,050 Hz, hop size 441 samples (50 frames/sec = 20 ms/frame), window size 2048.
- Model outputs: `beat_logits` `[1, numFrames]` and `downbeat_logits` `[1, numFrames]`.
- Post-processing (no heavy DBN required):
  - Apply sigmoid `1 / (1 + Math.exp(-logit))`.
  - Local peak-picking with minimum inter-beat interval constraint (e.g., 7 frames = 140 ms) and adaptive threshold (`> 0.5`).
  - Snap each detected downbeat to the nearest detected beat within `±40 ms`.
  - Convert frame index to milliseconds: `timeMs = frameIndex * 20`.

### 5.4 Symbolic GP Feature Extraction (`gpFeatureSerializer.ts`)
- Unroll repeats and `MasterBar` structure of the selected `alphaTab.model.Track` into linear played bars (`PlayedBar[]`), accounting for time signatures (`num / den`) and repeat signs (`repeatStart`, `repeatClose`, `alternateEndings`).
- For each `PlayedBar`:
  - Subdivide into beat/sub-beat bins matching the bar's time signature.
  - Compute a 12-dimensional normalized pitch-class vector (**Chroma**) from all non-rest notes (`note.realValue % 12`), weighting note onsets higher than sustained tails.
  - Compute a scalar **onset density** vector to help disambiguate bars with identical harmony but distinct rhythmic patterns (e.g., syncopated funk/disco guitar or bass groove in *Miss You*).

### 5.5 Subsequence DTW Alignment (`subsequenceDtw.ts`)
- Input:
  - $S = [s_0, s_1, \dots, s_{N-1}]$: sequence of $N$ unrolled GP bar feature vectors (chroma + onset profile).
  - $A = [a_0, a_1, \dots, a_{M-1}]$: sequence of $M$ audio segments delimited by `downbeatTimesMs[j]` to `downbeatTimesMs[j+1]`, each summarized by its 12-bin audio chroma + onset profile extracted from the reference stem (`bass` or `guitar`).
- Cost function between GP bar $i$ and audio bar $j$:
  $$C(i, j) = 1 - \left(\alpha \cdot \cos(\text{chroma}_S[i], \text{chroma}_A[j]) + (1 - \alpha) \cdot \cos(\text{onset}_S[i], \text{onset}_A[j])\right)$$
  with default $\alpha = 0.75$.
- Use **Subsequence DTW** initialization:
  - $D(0, j) = C(0, j)$ for all $j \in [0, M-1]$ (allows the Guitar Pro score to start at *any* audio downbeat, skipping drum-only intros or spoken count-ins).
  - Transitions favor 1-to-1 bar correspondence `(i-1, j-1)` with step weights `(1, 1, 1)` and mild penalties on `(i-1, j)` or `(i, j-1)` to handle missed/extra downbeat detections gracefully.
  - Backtrack from $\arg\min_j D(N-1, j)$ to extract the optimal mapping `barIndex -> downbeatTimesMs[j]`.

---

## 6. Dependencies & Build Configuration

Add to `package.json`:
```json
{
  "dependencies": {
    "@coderline/alphatab": "^1.4.0",
    "onnxruntime-web": "^1.20.0"
  }
}
```
- **Static Assets / Workers:**
  - Copy `@coderline/alphatab` fonts (`Bravura.woff2`, etc.) and worker files into `public/alphatab/` (or configure bundler asset pipeline).
  - Host `beat_this.onnx` (and optional `basic_pitch.onnx`) under `public/models/` with IndexedDB caching (`CacheStorage`) after first download.
  - Ensure `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers are configured in the dev/prod server if multi-threaded WASM (`SharedArrayBuffer`) is used alongside WebGPU.

---

## 7. Phased Implementation Plan (for AI Coding Agent)

1. **Phase 1 — Tablature & Multi-Stem Player Foundation:**
   - Implement `MultiStemPlayer.ts` and `AlphaTabController.ts`.
   - Build `TabSyncPanel.ts`, `TrackSelector.ts`, and `StemMixerBar.ts`.
   - Verify `.gp*` loading, multi-track toggling (`renderTracks`), sample-accurate multi-stem playback, and cursor synchronization using manual/static tempo first.
2. **Phase 2 — Symbolic Feature Extractor & Subsequence DTW:**
   - Implement `gpFeatureSerializer.ts` (including repeat unrolling) and `subsequenceDtw.ts`.
   - Write unit tests with synthetic shifted/drifting beat grids to verify exact bar alignment recovery.
3. **Phase 3 — Client-Side ML Worker (`Beat This!` + Stem Chroma):**
   - Implement `melSpectrogram.ts`, `beatThisOnnx.ts`, `stemFeatureExtractor.ts`, and `alignment.worker.ts`.
   - Connect worker output to `AlphaTabController.applySyncPoints()`.
4. **Phase 4 — Waveform Timeline, A/B Looping & Manual Calibration:**
   - Implement `TimelineWaveform.ts` displaying downbeat markers, current playhead, A/B loop handles, and global offset nudge controls (`±10 ms`), plus JSON save/load for `AlignmentProject`.

---

## 8. Acceptance Criteria
- [ ] Loading a `.gp` file displays all tracks and allows toggling any subset of tracks in real time without losing playback position.
- [ ] Playing 4–6 separated stems stays sample-synchronized across play, pause, seek, A/B loop, and mute/solo operations while the user's live guitar passes through `NAM_A2_WAM`.
- [ ] Running auto-alignment on a live-drummer track with intro silence (e.g., *Miss You*) using the `bass` stem + `Beat This!` ONNX aligns the Guitar Pro cursor to the actual audio performance within `±35 ms` across the entire song.
- [ ] Alignment projects (`SyncPoints` + `globalOffsetMs`) can be exported to and re-imported from JSON.