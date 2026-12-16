# Client-Side Audio-to-Tablature Alignment in Fretwork: Technical Trace, Algorithms, Empirical Debugging, and References for WAC 2027

**Target venue**: Web Audio Conference 2027 (<https://wac2027.codigo.xyz/>)  
**Project**: Fretwork (NAM A2 WAM — browser-based guitar/bass rack, backing track player, and multitrack Studio)  
**Branch**: `tabAlignV2` (experimental prototype gated behind `?tabAlign=1`; `tabAlign` preserved as baseline snapshot)  
**Date**: December 2026

---

## 1. Context and Motivation

Fretwork is a browser-based environment for guitarists and bassists combining:
1. **Real-time effects processing** using Web Audio Modules (WAM 2.0), Neural Amp Modeler (NAM A2 WASM/SIMD), and impulse-response cabinet convolution.
2. **Play (Backing Track Player)** for practicing over audio tracks with live instrument monitoring.
3. **Studio (Multitrack Workspace)** offering client-side neural source separation (HTDemucs 4-stem and BS-Roformer 6-stem via ONNX Runtime Web / WebGPU / WASM / Direct WebNN), multitrack mixing (mute, solo, gain, pan, per-track WAM inserts), recording with latency compensation, and processed mix export.

The **Audio-to-Guitar Pro Alignment** prototype extends Studio so a musician can import a local Guitar Pro tablature (`.gp`, `.gp3`–`.gp8`, `.gpx`, `.musicxml`), display selected instrument staves, and **automatically synchronize the symbolic score to the separated multitrack audio entirely in the browser** (zero server-side ML inference). During playback, an animated cursor and active-note highlighting follow Studio's Web Audio clock, clicking any note/measure seeks the multitrack player, A/B loops wrap both audio and score simultaneously, and track visibility in the score remains independent from stem mute/solo in the mixer (e.g., muting the bass stem to play along while keeping the bass tablature visible).

---

## 2. System Architecture and Client-Side Stack

All alignment modules live under `examples/wam/projects/tab-align/` as native ES modules, shipped in the static distribution (`tools/build-static-dist.mjs`) and synced to Rails (`web/bin/rack-sync`) under Cross-Origin Isolation (`COOP: same-origin`, `COEP: require-corp`).

| Component | Source Module(s) | Responsibility |
| --- | --- | --- |
| Feature gate & hashing | `TabAlignFeature.js` | `?tabAlign=1` gating, file validation, SHA-256 hashing (`SubtleCrypto`) |
| Score metadata & manual anchors | `TabScoreModel.js` | alphaTab-independent track classification (GM program, percussion, tuning), guitar-first default visible track selection (`guitar\|guitare\|gtr`), TA2 manual anchor validation & `FlatSyncPoint[]` conversion |
| Score engraving & external player | `vendor/alphatab/` (`@coderline/alphatab@1.9.0`) | Vendored ESM runtime + worker + Bravura SMuFL fonts (no soundfont; MPL-2.0, SHA-256 manifest in `integrity.json`) |
| External transport bridge | `TabExternalSync.js` | `PlayerMode.EnabledExternalMedia` + `IExternalMediaHandler` ↔ `StudioPlayer`, re-entrancy guards, single `requestAnimationFrame` visual clock |
| Stem extraction & reference mix | `TabStemAudio.js` | Mixer-independent PCM slicing (saved stems & progressive preview chunks), weighted `drums+bass` mix with peak ceiling, `OfflineAudioContext` resampling to `22 050 Hz` |
| Beat tracking & downbeat regularization | `TabBeatGrid.js`, `../tempo/BeatThisClient.js`, `../tempo/beat-this-worker.js` | Windowed full-song Beat This! `final0` inference, overlap stitching, beat-guided `sanitizeDownbeats()` with double-time guard and score-meter `beatsPerBar`, grid click preview |
| Symbolic score unrolling & features | `TabScoreFeatures.js` | Played-bar order via `MidiFileGenerator` (repeats & alternate endings with `barOccurence`), bass chroma/onsets/activity, drum 3-band/activity, guitar/harmony chroma, `tempoAutomations` relative bar duration |
| Audio stem features | `TabAudioFeatures.js` | Pure-JS radix-2 FFT: decimated 4096-pt bass chroma with parabolic peak interpolation + 2048-pt 3-band drum spectral flux + 110–2200 Hz guitar/other harmony chroma + energy-gated `backfillLeadingDownbeats()` |
| Alignment & post-processing | `TabAlignDtw.js`, `tab-align-worker.js`, `TabAlignWorkerClient.js` | Worker-offloaded slope-constrained free-end Subsequence DTW, circular 12-semitone auto-transposition, automatic beat-phase selection, opt-in forward Jump-DTW, heuristic mismatch warnings, jitter smoother, conditional intra-measure beat refinement |
| Reproducibility & serialization | `TabAlignSerialization.js` | Versioned JSON export (`fretwork.tab-alignment` v1) and SHA-256 hash-verified import |
| Studio UI integration | `TabAlignPanel.js`, `tab-align.css` | 1-click **Aligner** workflow, toggleable **Vue page** (right split, `LayoutMode.Page`) ↔ **Vue ruban** (docked bottom `LayoutMode.Horizontal`, draggable height resizer, centered 60 fps smooth playhead scrolling), Tablature-only default stave profile, collapsible **Options** drawer |
| Rails persistence & sharing (TA6) | `ProjectTablature`, `Api::Projects::TablaturesController`, `ProjectJson`, `ProjectsWorkspace.js` | ActiveStorage GP file persistence (≤ 10 MiB, SHA-256), nullable alignment JSON, saved `visibleTrackIndices` & `viewState` (`zoom`, `expanded`, `staveProfile`, `layoutMode`, `dockHeight`), project list `Tab` / `Tab ✓` badges, read-only member sharing |

### High-Level Data Flow

```mermaid
flowchart LR
  A["Studio Stems\n(Drums + Bass PCM)"] --> B["TabStemAudio\nSlice + 0.65/0.35 Mix\n+ Resample 22 050 Hz"]
  B --> C["Beat This! Worker\n90 s Windows / 10 s Overlap\n(WASM or WebGPU+Parity)"]
  C --> D["TabBeatGrid\nStitch + sanitizeDownbeats"]
  A --> E["tab-align-worker\nTabAudioFeatures\n(Bass Chroma + 3-Band Drums)"]
  D --> E
  F["Guitar Pro File\n(alphaTab 1.9.0)"] --> G["TabScoreFeatures\nMidiFileGenerator Order\n+ Bass/Drums + Tempo Map"]
  E --> H["TabAlignDtw\nItakura Subsequence DTW\n+ Jitter Smoother + Beat Refinement"]
  G --> H
  D --> H
  H --> I["FlatSyncPoint[]\n(barIndex, barPosition, barOccurence, ms)"]
  I --> J["alphaTab External Media\n↔ StudioPlayer Clock"]
```

---

## 3. Alignment Methodology and Algorithms

### 3.1 Stem Extraction and Reference Signal Preparation (`TabStemAudio.js`)

Studio exposes separated audio in two forms: persisted project stems (`player.channels.get(track.id).buffer`) and in-memory progressive separation chunks (`separation.result.engine.chunks`). `discoverStudioAudioSources()` unifies both behind a common `extractMono(startSec, endSec)` interface that:
- Reads raw PCM **independently of mixer faders, mute, and solo**, so muting a stem to practice over it never degrades analysis.
- Copies only the bounded interval `[startSec, endSec]` without mutating or detaching the live playback `AudioBuffer`s.
- Constructs a mono reference signal for beat tracking:
  $$x_{\text{ref}}[n] = g \cdot \bigl(w_d \, x_{\text{drums}}[n] + w_b \, x_{\text{bass}}[n]\bigr), \quad w_d = 0.65,\; w_b = 0.35$$
  with peak-ceiling protection $g = \min\bigl(1,\; 0.98 / \max_n |w_d x_d[n] + w_b x_b[n]|\bigr)$.
- Resamples the bounded copy to $f_s = 22\,050\text{ Hz}$ using `OfflineAudioContext` (anti-aliased browser resampler, with a deterministic linear fallback for headless Node tests).

### 3.2 Full-Song Windowed Beat & Downbeat Tracking (`TabBeatGrid.js`)

Beat and downbeat detection reuses Fretwork's qualified **Beat This! (`final0`)** ONNX pipeline (`examples/wam/projects/tempo/`):
- **Front-end**: $22\,050\text{ Hz}$ mono, Hann-windowed STFT with reflection padding, $\text{FFT} = 1024$, $\text{hop} = 441$ ($50\text{ fps}$), $128$ Mel filterbank bins, log-magnitude compression.
- **Inference**: ONNX Runtime Web (`wasm` CPU default, or `webgpu` with mandatory numerical logit parity verification against WASM). Model weights (~190 MB ONNX + 262 KB filterbank) are downloaded only on explicit user action, verified by SHA-256, and cached in IndexedDB.
- **Windowing for full songs**: Beat This!'s single-pass bench limit is $120\text{ s}$. For longer tracks (3–6 minutes), `planAudioWindows()` partitions $[t_{\text{start}}, t_{\text{end}}]$ into $90\text{ s}$ windows with $10\text{ s}$ overlap (step $80\text{ s}$). Each window $w$ keeps only detections inside its non-overlapping interior $[t_{w,\text{keepStart}}, t_{w,\text{keepEnd}})$ split at the overlap midpoint ($+5\text{ s} / -5\text{ s}$), with deduplication (`minGapSec = 0.12 s`) across seams.

### 3.3 Beat-Guided Downbeat Regularization (`sanitizeDownbeats`)

Raw neural downbeat classifiers (without an explicit bar-duration grammar) frequently emit false rapid downbeats on syncopated rock riffs or stop-time breaks, while the beat tracker (`beatsSec`) remains stable. `sanitizeDownbeats(beatsSec, rawDownbeatsSec, {beatsPerBar})` regularizes the bar grid against the local beat period:
1. For each beat index $k$, compute the local beat period $\hat{\Delta}_b(k)$ as the median of the 8 surrounding beat intervals. The expected local bar duration is $\hat{D}(k) = B \cdot \hat{\Delta}_b(k)$ (where $B = \text{beatsPerBar}$).
2. Snap each raw downbeat to its nearest beat and **reject** any candidate closer than $0.82 \, \hat{D}(k)$ to the previously accepted downbeat (eliminating spurious 1-beat or 2-beat false downbeats).
3. **Fill** any gap $\ge 1.45 \, \hat{D}(k)$ between consecutive accepted downbeats by subdividing into $m = \max(2, \text{round}(\text{gap} / \hat{D}))$ bars and snapping each inserted downbeat to the nearest beat within $\pm 0.45 \, \hat{\Delta}_b$.

### 3.4 Symbolic Score Unrolling and Feature Extraction (`TabScoreFeatures.js`)

Guitar Pro files contain repeats, alternate endings, D.C./D.S. jumps, and mid-song tempo changes.
- **Playback unrolling**: `extractPlayedBars()` runs alphaTab's `MidiFileGenerator` and reads `tickLookup.masterBars`. Counting visits per `masterBar.index` yields the exact sequence of played bars $\{(p, \text{barIndex}_p, \text{barOccurence}_p, \text{ticks}_p, \text{TS}_p)\}$, matching alphaTab 1.9's `FlatSyncPoint.barOccurence` semantics.
- **Expected bar duration**: Running tempo automations (`masterBar.tempoAutomations`) yield each played bar's expected duration $d^{\text{score}}_p = (\text{durationTicks}_p / 960) \cdot (60 / \text{BPM}_p)$ and its median-normalized relative duration $r^{\text{score}}_p = d^{\text{score}}_p / \text{median}(d^{\text{score}})$.
- **Bass features** (per bar): 12-dimensional L2-normalized chroma vector (using `note.realValue` which incorporates string tuning, weighted by beat duration, ignoring dead/ghost notes), 4-substep onset envelope (ignoring `isTieDestination`), and scalar activity $\in [0, 1]$.
- **Drum features** (per bar): GM percussion MIDI numbers (resolved via `percussionArticulations[a].outputMidiNumber`) grouped into Kick (`35, 36`), Snare/Rim/Clap (`37–40`), and Hi-Hat/Cymbals (`42, 44, 46, 49, 51–59`), producing 4-substep L2-normalized vectors per band plus combined onset envelope and activity.

### 3.5 Audio Stem Feature Extraction (`TabAudioFeatures.js`)

Synchronized to the regularized Beat This! bar intervals $[t_i, t_{i+1})$, features are computed in a dedicated Web Worker (`tab-align-worker.js`) using an in-place radix-2 Cooley-Tukey FFT:
- **Bass stem**: Boxcar-decimated to $f'_s \approx 11\,025\text{ Hz}$, analyzed with a **4096-point Hann FFT** ($\Delta f \approx 2.69\text{ Hz/bin}$, hop $1024$). Local spectral peaks in $32\text{–}600\text{ Hz}$ are refined by parabolic interpolation:
  $$\delta = \frac{1}{2} \frac{|X[b-1]| - |X[b+1]|}{|X[b-1]| - 2|X[b]| + |X[b+1]|}, \quad f = (b + \delta)\,\Delta f$$
  and mapped to 12 pitch classes with stronger weighting on fundamentals ($\le 250\text{ Hz}: 1.0$, $> 250\text{ Hz}: 0.45$). Sub-bar spectral flux forms the 4-substep onset vector; bar RMS normalized by the excerpt's 90th percentile forms `bassActivity`.
- **Drums stem**: Analyzed with a **2048-point Hann FFT** (hop $512$). Half-wave rectified spectral flux is integrated into three percussion bands: Kick ($40\text{–}150\text{ Hz}$), Snare ($180\text{–}1400\text{ Hz}$), and Hi-Hat/Cymbals ($4\text{–}10\text{ kHz}$), yielding 4-substep L2-normalized vectors and 90th-percentile-normalized `drumActivity`.
- **Relative bar duration**: $r^{\text{audio}}_i = (t_{i+1} - t_i) / \text{median}_k(t_{k+1} - t_k)$.

### 3.6 Slope-Constrained Subsequence DTW and Post-Processing (`TabAlignDtw.js`)

#### Bar-Pair Local Cost
For audio bar $i$ and played score bar $j$, using cosine distance $d_{\cos}(u, v) = 1 - \frac{u \cdot v}{\|u\|\|v\|}$ (with $d_{\cos}(0,0) = 0$ so silent bars match silent bars):
$$c_{\text{bass}}(i,j) = 0.55\,d_{\cos}(\text{chroma}) + 0.20\,d_{\cos}(\text{onsets}) + 0.25\,|\text{act}_i - \text{act}_j|$$
$$c_{\text{drums}}(i,j) = 0.30\,d_{\cos}(\text{kick}) + 0.25\,d_{\cos}(\text{snare}) + 0.15\,d_{\cos}(\text{hat}) + 0.10\,d_{\cos}(\text{onsets}) + 0.20\,|\text{act}_i - \text{act}_j|$$
$$c_{\text{tempo}}(i,j) = \min\!\left(1,\; \frac{|\log_2(r^{\text{audio}}_i / r^{\text{score}}_j)|}{0.55}\right)$$
$$C(i,j) = \frac{w_b\,c_{\text{bass}} + w_d\,c_{\text{drums}} + w_t\,c_{\text{tempo}}}{w_b + w_d + w_t}, \quad (w_b, w_d, w_t) = (0.52, 0.42, 0.12)$$

If a user locks a local anchor $(i^*, j^*)$, we enforce $C(i^*, j) = 10^6$ for all $j \neq j^*$.

#### Subsequence DTW with Itakura-Style Slope Constraints
Row $0$ is initialized freely across all played score bars ($D(0, j) = C(0, j)$), allowing the audio excerpt to begin at any score measure (automatically skipping silent intro/count-in bars). Transitions are restricted to $\{(1,1), (2,1), (1,2)\}$ with an additive penalty $\lambda = 0.45$:
$$D(i, j) = \min \begin{cases} D(i-1, j-1) + C(i, j) & \text{(1:1 bar match)} \\ D(i-2, j-1) + \frac{1}{2}\bigl(C(i-1, j) + C(i, j)\bigr) + \lambda & \text{(extra audio downbeat)} \\ D(i-1, j-2) + \frac{1}{2}\bigl(C(i, j-1) + C(i, j)\bigr) + \lambda & \text{(missed audio downbeat)} \end{cases}$$

Backtracking from ranked ending columns at row $N-1$ yields up to 5 distinct candidate alignments (start positions $\ge 2$ bars apart) and an ambiguity flag when the top-2 mean cost margin is $< 0.04$.

#### Post-Processing to Strictly Monotonic `FlatSyncPoint[]`
1. **Path resolution**: Deduplicate any repeated `playIndex` (keeping minimum local cost) and enforce strictly increasing audio timestamps.
2. **Opposite-sign jitter smoothing (`smoothAnomalousBarTimestamps`)**: Repairs only isolated misplaced downbeats where consecutive bar-scale ratios relative to the local median have opposite errors (`prevR > 1.30 && nextR < 0.77` or vice versa) and a normal pair average (`0.80..1.25`). Sustained tempo changes are never smoothed.
3. **Conditional intra-measure beat refinement**: For each non-smoothed bar, interior beats from `beatsSec` are injected at `barPosition = k / timeSignatureNumerator` **only if** the detected interior beat count equals `timeSignatureNumerator - 1` and every beat lies within $\pm 28\%$ of its uniform expected position. On stop-time/rest bars, only `barPosition = 0` is kept.

### 3.7 External Transport Synchronization (`TabExternalSync.js`)

alphaTab 1.9.0 is configured with `PlayerMode.EnabledExternalMedia`, `enableCursor: true`, `enableElementHighlighting: true`, and `enableUserInteraction: true`. Any embedded GP backing track audio is explicitly cleared on `scoreLoaded`.
- `IExternalMediaHandler` delegates `play()`, `pause()`, and `seekTo(timeMs)` to `StudioPlayer` (converting milliseconds $\leftrightarrow$ seconds), protected by `syncingFromStudio` / `syncingFromAlphaTab` re-entrancy guards.
- A single `requestAnimationFrame` loop polls `StudioPlayer.position` only while `playing && !waiting && panelVisible && scoreReady`, pushing `updatePosition(timeMs)` to alphaTab. A/B loop wraps and seeks trigger an immediate forced push. No audio-thread allocations, network calls, or DOM mutations occur in steady-state audio rendering.

---

## 4. Empirical Issues Encountered and Engineering Resolutions

Iterative testing on synthetic fixtures, *U2 — One* (`gp5`, 127 bars, Eb tuning), *The Rolling Stones — Miss You*, and *Rage Against The Machine — Killing In The Name* (`gp3`, 120 bars, 5 min 14 s, major tempo shifts 120 → 88 → 115 → 79 → 85 BPM and vocal-only stop-time breaks) surfaced **seven concrete failure modes**, each resolved with general-purpose fixes and automated regression tests:

| # | Observed Symptom | Root Cause | General Fix Implemented | Regression Test |
| --- | --- | --- | --- | --- |
| 1 | Studio tracks & waveforms collapsed to 80 px until Tablature panel opened | Wrapper `.studio-timeline-split` lacked `flex: 1 1 0; min-height: 0;` inside flex column `.project-timeline` | Added `flex: 1 1 0; min-height: 0; overflow: hidden;` and responsive grid/flex split rules in `tab-align.css` | `tab-align.test.mjs` CSS contract check |
| 2 | Bass chroma failed to separate E1 (41.2 Hz) vs F1 (43.65 Hz) on synthetic bass alignment | 2048-pt FFT at 22.05 / 44.1 kHz has 10.8–21.5 Hz/bin, coarser than bass semitone spacing (2.45 Hz) | Boxcar decimation to ~11 025 Hz + 4096-pt FFT (2.69 Hz/bin) + parabolic spectral peak interpolation (`TabAudioFeatures.js`) | Synthetic E1–G1–A1–C2 DTW test |
| 3 | 1-bar lag from start on *Killing In The Name* | Measure 1 in GP file is a whole rest while audio attacks start immediately; naive Beat This! grid mapped downbeat 0 → bar 1 | Free-start Subsequence DTW + explicit `bassActivity` / `drumActivity` mismatch penalty (`TabAlignDtw.js`) | Silent bar 1 skip test (auto-aligns to bar 2) |
| 4 | Random clicks past 45 s in 5-min songs lost sync completely | Single-pass Beat This! defaulted to 0–45 s (and capped at 120 s); alphaTab extrapolated with static header BPM beyond analyzed range | Automatic 90 s / 10 s overlapping windowed Beat This! stitching (`planAudioWindows`, `stitchWindowedBeatResults`) enabled as default **Full Song** mode | 240 s 3-window stitching test (480 beats / 120 bars) |
| 5 | Sudden 2×–3× cursor acceleration around bar 40 on repetitive riffs | Unconstrained `(1,0)/(0,1)/(1,1)` DTW with multiplicative penalty `c * 1.45` made skipping quiet/repetitive bars nearly free (`0.05 * 1.45 = 0.07`), dropping GP bars in `pathToFlatSyncPoints` | Itakura-style slope constraints `{(1,1), (2,1), (1,2)}` with additive `skipPenalty = 0.45` + GP `tempoAutomations` relative bar duration term | 20-bar identical groove 1-to-1 lock test |
| 6 | Cursor froze then sprinted inside bars 70–73 (*Killing In The Name* half-bar rests) | Beat This! detected only 1 interior beat on half-bar silence; naive refinement placed `barPosition = 1/2 = 0.5` at beat 2's timestamp | Conditional beat refinement: inject interior beats only when count equals `timeSignatureNumerator - 1` and all beats lie within `±28%` of uniform spacing | Sparse-beat half-bar silence test |
| 7 | Severe 0.46 s sprint + 5.24 s freeze at bars 70–76; initial broad smoother also erased real tempo shifts at bar 74+ | Exported JSON revealed raw Beat This! `downbeatsSec` misfiring at 0.46 s / 0.66 s / 1.30 s intervals while `beatsSec` remained steady (~0.66 s/beat); broad anomaly chaining smoothed across real tempo jumps | Beat-guided `sanitizeDownbeats` (reject `< 0.82` bar, fill `≥ 1.75` bar) + restricted `smoothAnomalousBarTimestamps` to true opposite-sign jitter pairs only | RATM `180–202 s` downbeat fixture + sustained tempo shift preservation test |
| 8 | Dragging a selection in alphaTab looped/stopped and desynced on resume | `enableUserInteraction` enabled alphaTab's internal `playbackRange`, which fought StudioPlayer's transport and stopped at `endTick` | Bridged `api.playbackRangeChanged` directly to `StudioPlayer.setLoop()` via `tickRangeToAudioLoop()`, clearing `api.playbackRange` immediately and re-pushing position after `api.play()` | `tickRangeToAudioLoop` + `TabExternalSync` play/range test |
| 9 | *U2 — One* started at bar 8 (`quality 45%`, ambiguous) and split 21–35 s into half-bars | Community `.gp5` omitted bass for bars 1–36 while audio bass entered at ~66 s (bar 25); Beat This! briefly flipped to 2× tempo (`0.33 s/beat`) during the quiet verse | Added global-median double-time guard (`local < 0.62 × globalBeatDur`) in `sanitizeDownbeats`, full-song early-start prior (`preferEarlyStart` when `t ≈ 0`), and automatic **Guitar/Other harmony chroma** (`110–2200 Hz`) alongside bass+drums | *U2 — One* `21–35 s` double-time guard + GP5 harmony activity test |
| 10 | *The Rolling Stones — Miss You* placed the cursor at the end of bar 2 at `00:00.00` (`startBar = 5`, `4.52 s`) while the rest of the song was perfectly locked | Real-world audio/tab edition mismatch: the imported YouTube *Official Promo* (4:10) has a ~6 s video intro (drums enter at `~6.40 s`) and cuts 4 bars from the album's 12-bar intro (8 bars before Verse 1 at `24.40 s`) and fades before the bar 117 harmonica solo, whereas the community `.gp5` transcribes the 4:48 album release | Verified that free-start Subsequence DTW automatically aligned bars `5–114` (`quality = 80%`, `margin = 0.118`), locking bar 6 (`6.72 s`), Verse 1 (bar 14, `24.40 s`), Bridge (bar 54, `112.30 s`), and Chorus 3 (bar 78, `165.24 s`); also added energy-gated `backfillLeadingDownbeats()` in `TabAudioFeatures.js` (prepends missed opening bars only when combined stem RMS ≥ 12% of median bar RMS, so active intros are recovered while video/silence intros are preserved) | Active-intro vs silent-intro `backfillLeadingDownbeats` test |
| 11 | *U2 — One* (`ver 3 by TheEdge1996.gp5`) still scored only `~40%` and, with Jump-DTW enabled by default, jumped `bar 1 → bar 64` at `3.4 s` | Two interacting causes: (a) the community `.gp5` was tuned **1 semitone down** (`Eb`: `G#m–C#sus2–Emaj7–F#`) while the studio recording is in standard `E` (`Am–Dsus2–Fmaj7–G`), driving every chroma cosine similarity to `~0`; (b) Jump-DTW bypassed `preferEarlyStart` by starting at `j=0` (`startPrior=0`) and immediately jumping to `j=63` on row `i=1` for `jumpPenalty=2.6` | Added circular 12-semitone global chroma transposition detection (`estimateGlobalChromaShift` in `TabAlignDtw.js`, `< 0.1 ms`, 0 ML models) to auto-compensate Eb/capo/pitch-shifted tabs and surface `accordage +1 ½-ton` in the UI; guarded forward Jump-DTW with `i >= 4` and made `enableJumps` opt-in (`false` by default) | Eb-tuned GP vs standard-E audio auto-transposition test + 8-bar forward Jump-DTW cut test |
| 12 | Automatic beat-phase selection (`alignWithAutoBeatPhase`) shifted a 4-bar symmetric synthetic groove by `+500 ms` (`+1 beat`) during initial tuning | With a small `nativePhaseBonus = 0.02`, minor spectral fluctuations over 4 bars could override Beat This!'s already-correct downbeat phase; immediately caught as `[REGR] Δmed +500.0 ms` by `npm run eval:tab-align` | Calibrated `nativePhaseBonus = 0.06` and required `≥ 6` detected bars before overriding Beat This!'s native downbeat phase, recovering true beat-1/beat-3 inversions without false positives | 2-beat inversion recovery test + `npm run eval:tab-align` baseline regression check |
| 13 | *Michael Jackson — Beat It* (`beat-it-version-2-21349.gp5`, 115 masterBars / 147 playedBars) first fell back to raw `beat-this-grid` (387 half-bars), and on the album audio (`4:18`) placed `[Solo]` (bar 90) at `3:08.8` instead of `~2:45` | Two distinct causes: (a) Beat This! emitted 2-beat downbeats while `recomputeGridProposal()` inferred `beatsPerBar = 2` instead of using the score's `4/4` meter, and standard fixed-end DTW failed when audio exceeded score length (`N > M`); (b) offline inspection of the GP5 + alignment JSON proved the alignment was a clean 1:1 lock (`quality = 72.5%`, `margin = 0.134`), and the community GP5 itself contained ~13–14 extra bars before `[Solo]` (e.g. an erroneous `:|×2` repeat on turnaround `bars 47–50` and extra break bars) offset by ~14 fewer outro bars | Passed score `timeSignatureNumerator` as `beatsPerBar` in `recomputeGridProposal()`, restricted `estimateGlobalChromaShift()` to the overlapping prefix `min(N, M)`, and added **free-end Subsequence DTW** along column `j = M - 1` when `N > M` (`TabAlignDtw.js`) | Free-end Subsequence DTW (`N > M` YouTube outro tail) test |
| 14 | Horizontal ribbon view (`LayoutMode.Horizontal`) scrolled bar-by-bar under `ScrollMode.Continuous`, then pinned the playhead to the extreme left with per-beat steps under `ScrollMode.Smooth` | alphaTab's built-in scroll handlers update on bar/beat boundaries and default `scrollOffsetX = 0` | Disabled alphaTab's internal scroll (`ScrollMode.Off`) in `ribbon` mode and added a 60 fps `syncRibbonScroll()` driven by the CSS-interpolated `.at-cursor-beat` rect to keep the playhead centered at 50% viewport width without fighting manual pause scrolling | Browser verification + `tab-align.test.mjs` |
| 15 | *B.B. King — The Thrill Is Gone* (`ver 4 by SunRay.gp5`) repeated a 12-bar blues verse 3× instead of 2×; Jump-DTW did not skip the extra verse | On strophic 12-bar blues, bass and drums repeat identically across sung verses and instrumental guitar solos, so paying `jumpPenalty = 2.6` was never cheaper than staying 1:1 | Integrated the **Vocals stem** (`vocals` RMS envelope + bar activity in `TabAudioFeatures.js`) paired with GP vocal tracks / lyrics (`TabScoreFeatures.js`, `vocalsWeight = 0.36` in `TabAlignDtw.js`) + opt-in **Jump-DTW** checkbox in `Options` | Strophic 12-bar blues vocals + Jump-DTW skip test |
| 16 | *RATM — Killing In The Name* drifted permanently by `-1` beat (`-0.5` to `-0.7 s`) from bar 8 onward after passing score `beatsPerBar` to `buildGridSyncProposal()` | `createTempoProposal()` (`TempoProposal.js`) discarded all Beat This! neural downbeats whenever `beatsPerBar !== null`, replacing them with a rigid `i % 4 === 0` counter that drifted after the 3-beat intro break (and threw on 6/8 meters) | Passed `beatsPerBar: null` into `createTempoProposal()` in `TabBeatGrid.js` so neural downbeats are preserved across breaks/fills while still passing `beatsPerBar` to `sanitizeDownbeats()` | RATM 3-beat break downbeat preservation + 6/8 meter test |
| 17 | Isolating and aligning just Eddie Van Halen's solo on *Beat It* (`beat-it-version-2-21349.gp5`, D-standard GP5 vs Eb audio, untagged outro inside `"Solo"` marker) first compressed 38 GP bars into `t = 0..45 s` (35%), then crammed 38 GP bars into a 20-bar A/B loop (0.5%) | Two causes: (a) disabling `autoTranspose` in section search lost the `+1` semitone tuning offset while half-cost `(1,2)` skips rewarded compression; (b) forcing `allowAudioSubsequenceStart` when `N < M` forced all `M` GP bars into `N` audio bars | Passed `fullScoreBars` for global tuning transposition, charged full 2-bar cost on `(1,2)` in section-search mode, auto-switched to standard Subsequence DTW whenever `N < M`, and added **Human-in-the-Loop Multi-Zone Alignment** (GP markers + custom tab-selection zones, monotonic `mergeSectionSyncPoints()`, clickable confidence minimap with live playhead, bidirectional single-click playhead sync, live A/B time readouts, and `1×–8×` horizontal timeline zoom) | Section-only DTW (`N >= M`, transposed, and `N < M` A/B loop) + `mergeSectionSyncPoints` / `tickRangeToSection` tests |
| 18 | *B.B. King — The Thrill Is Gone (Live In Cook County Jail)* (128 bars, 6:19 live audio with 1-min applause tail and extreme rubato finale) aligned bars 2–110 cleanly, then drifted across 13 identical outro vamp bars (112–124) and snapped bar 126's post-fermata cadenza back to Beat This!'s last downbeat (`5:10.00`); clicking Studio audio past 5:20 snapped the playhead back; UX drawer exposed too many technical controls | Four interacting causes: (a) alphaTab's `endOfSong` emitted a backward `seekTo()` when Studio sought past a shorter tab; (b) `lockedAnchor` supported only a single grid-snapped point; (c) Beat This! stopped emitting downbeats during live applause (`5:11.38`), snapping tail points back; (d) zoomed timeline overlay (`z-index: 7`) bled over sticky track headers (`z-index: 4`) | Ignored unsolicited backward `seekTo()`/`pause()` within 150 ms of a Studio push (`TabExternalSync.js`); added **multi-anchor DTW locking** (`lockedAnchors[]`) with removable `mm:ss.cc` chips, **exact millisecond override** for off-grid / post-Beat-This! rubato points (and instant in-place anchoring on reopened saved projects), **15-step alignment Undo** (`↶ Annuler`), cascading zone-delete (`removeSectionSyncPoints`), progressive-disclosure `Options` drawer, and sticky-header z-index fix | Multi-anchor DTW + tail-point exact override + `removeSectionSyncPoints` + `TabExternalSync` backward-clamp tests |

### 4.1 Real-World Finding: Audio vs. Tab Edition Mismatch (*Miss You*) & User-Facing Diagnostic Warnings

A recurring real-world scenario for guitar learners is importing a YouTube music video or radio/single edit alongside a community Guitar Pro transcription of the album release—or a tab tuned 1/2 step down (`Eb`) against a standard-tuned recording (*U2 — One*). On *The Rolling Stones — Miss You*, the *Official Promo* audio (4:10) contains ~6 s of pre-music video intro, omits 4 bars from the album's 12-bar intro, and fades out before the final harmonica solo (bar 117 of the 133-bar `.gp5`). Because the pipeline combines energy-gated leading-bar analysis with free-start Subsequence DTW and beat-guided downbeat sanitization (which also cleaned a 15-event Beat This! every-beat burst during the quiet spoken interlude at `138–165 s`), it aligned bars `5–114` in a single click (`quality = 80%`, `margin = 0.118`) without manual anchoring.

To make these edge cases transparent to non-technical guitarists and teachers, `diagnoseAlignmentWarnings()` (`TabAlignDtw.js`) renders a dismissible diagnostic banner whenever heuristics detect: (i) low match quality (`< 52%` or `> 48%` low-confidence bars: *"cette tablature ne semble pas bien correspondre à cet audio"*), (ii) `> 20%` duration mismatch between audio and score (different edition/live/clip), (iii) audio starting at `bar ≥ 4` (cut or video pre-intro), (iv) global tuning/transposition shift (`±N` semitones), (v) missing bass and drum tracks in the GP file, or (vi) ambiguous repetitive groove. Clean alignments remain completely silent.

---

## 5. Verification and Reproducibility

- **Automated unit & contract suite**: `tests/phase7/tab-align.test.mjs` (**25 self-contained tests**, zero dependency on copyrighted local `.gp*` files, covering feature gating, SHA-256 vendor integrity for alphaTab 1.9.0, GP7/AlphaTex parsing & guitar-first track classification, manual anchors, `TabExternalSync` re-entrancy & RAF lifecycle, mixer-independent stem slicing, clipping prevention, windowed Beat This! stitching, beat-guided downbeat sanitization & neural downbeat preservation across breaks, double-time guard, energy-gated leading downbeat backfill, repeat/alternate-ending unrolling, slope-constrained free-end multi-stem Subsequence DTW with vocals activity, automatic beat-phase selection, forward Jump-DTW, circular chroma auto-transposition, pre- and post-alignment warnings, confidence minimap segmentation, section-scoped DTW & multi-zone sync merging, intra-measure beat refinement, and hash-checked JSON export/import).
- **Rails persistence & sharing integration suite**: `web/test/integration/api/project_tablatures_test.rb` (**2 runs, 35 assertions, 0 failures** — verifying GP upload/download, SHA-256 tracking, alignment JSON updates, `visibleTrackIndices` and `viewState` round-trips including `layoutMode` and `dockHeight`, owner-only writes, read-only member access, and deletion).
- **Reproducible benchmark & regression harness**: `npm run eval:tab-align` (`tools/eval-tab-align.mjs`, manifest in `benchmarks/tab-align/manifest.json`, baseline in `benchmarks/tab-align/baseline.json`, copyright-safe gitignored `benchmarks/tab-align/media/`). Runs the exact production pipeline in Node.js across local stems/mixes + exported Beat This! grids, computes median / P95 / max / `% ≤ 35 / 75 / 150 ms` against ground-truth landmarks, detects regressions vs. baseline, and exports Markdown tables (`--markdown`) directly for this paper.
- **Static & Rails build parity**: verified via `node tools/build-static-dist.mjs --no-build --no-regenerate` and `web/bin/rack-sync`.
- **Diagnostic JSON artifact**: Any alignment run can be exported via **Options → Exporter JSON** (`fretwork.tab-alignment` v1) containing raw `beatsSec`, `downbeatsSec`, alignment quality, ambiguity margin, and `syncPoints` linked to the GP file's SHA-256 hash—directly enabling offline error analysis and reproducible benchmarks.

---

## 6. Evaluation Protocol & Future Work (for WAC 2027 Paper)

To complete the quantitative evaluation section of the WAC 2027 paper (corresponding to TA5–TA7 in `TAB_ALIGNMENT_SPECIFICATION.md`):
1. **Annotated ground-truth corpus**: Populate `benchmarks/tab-align/manifest.json` with 6–12 verified listening landmarks per song across 10–12 diverse tracks (tempo changes, omitted GP bass, Eb/transposed tabs, single-edit vs. album mismatch, odd/compound meters 6/8 & 7/8, repeats & alternate endings, solo acoustic guitar, silent intros), and run `npm run eval:tab-align -- --markdown` to report median absolute error, P95, max error, and percentage of markers within $\pm 35\text{ ms} / \pm 75\text{ ms} / \pm 150\text{ ms}$ (target: median $\le 75\text{ ms}$, P95 $\le 150\text{ ms}$).
2. **Ablation study**: Compare alignment error on identical markers across (a) Beat This! grid alone, (b) Bass stem only, (c) Drums stem only, (d) Guitar/Other harmony only, (e) Multi-stem combined (Bass + Drums + Harmony + auto-transposition + auto-phase), and (f) 4-stem HTDemucs vs 6-stem BS-Roformer.
3. **Runtime & visual-sync benchmarks**: Report per-stage wall-clock latency and memory (audio prep, Beat This! WASM vs WebGPU, FFT features, DTW, alphaTab SVG render) and visual cursor lag relative to `StudioPlayer.position` (target $\le 50\text{ ms}$ at speed $1\times$).
4. **Related Work comparisons & remaining roadmap**:
   - **Implemented in `tabAlignV2`**: automatic beat-phase selection (`alignWithAutoBeatPhase`), opt-in forward Jump-DTW UI toggle (*Reprises en trop / coupes*), vocals stem + GP vocal/lyrics activity integration, circular 12-semitone auto-transposition (`estimateGlobalChromaShift`), free-end Subsequence DTW for `N > M` outros, pre- and post-alignment diagnostic warnings, clickable per-bar confidence minimap with live playhead, bidirectional single-click playhead sync, **Human-in-the-Loop Multi-Zone Alignment** (GP section markers + custom user zones from tab selections + monotonic sync-point merging + cascading zone deletion), **multi-anchor DTW locking** with exact millisecond override for live *rubato* / post-Beat-This! cadenzas, **15-step alignment Undo** (`↶ Annuler`), progressive-disclosure `Options` drawer (`mm:ss.cc` capture), live A/B loop time readouts & `1×–8×` horizontal timeline zoom, server-side Rails persistence & sharing (TA6), and a toggleable docked horizontal ribbon view (`Vue ruban`) with draggable height and centered 60 fps smooth playhead scrolling.
   - **Alternative representations for Related Work / Ablation**: Compare our lightweight multi-stem DSP features against symbolic note-onset transcription via *Basic Pitch* (Bittner et al., 2022) on solo/distorted-guitar-only tracks, offline *HSMM/Viterbi* formulations (Cont, 2010), and self-supervised foundation embeddings such as *MERT-v1-95M* (Li et al., 2024)—explicitly motivating why a zero-extra-model DSP + Subsequence DTW design is better suited to 100% client-side WebAudio memory/latency budgets.
   - **Remaining roadmap**: Unified Studio tempo map integration and pitch-preserving variable-speed playback (TA7); assisted automatic tablature generation for monophonic/melodic teacher recordings.

---

## 7. Bibliographic References

1. **Foscarin, F., Schlüter, J., & Widmer, G. (2024).** *Beat This! Accurate Beat Tracking Without DBN Postprocessing.* Proceedings of the 25th International Society for Music Information Retrieval Conference (ISMIR 2024). <https://github.com/CPJKU/beat_this>
2. **Müller, M. (2015 / 2021).** *Fundamentals of Music Processing: Audio, Analysis, Algorithms, Applications* (2nd ed.). Springer. (Chapters 3 & 7: Chroma Features, Dynamic Time Warping, Subsequence DTW, and Audio-to-Score Alignment.)
3. **Fremerey, C., Müller, M., & Clausen, M. (2010).** *Handling Repeats and Jumps in Score-Performance Synchronization.* Proceedings of the 11th International Society for Music Information Retrieval Conference (ISMIR 2010).
4. **Müller, M., Özer, Y., Krause, M., Prätzlich, T., & Driedger, J. (2021).** *SyncToolbox: A Python Package for Efficient, Robust, and Accurate Music Synchronization.* Journal of Open Source Software, 6(64), 3434.
5. **Itakura, F. (1975).** *Minimum Prediction Residual Principle Applied to Speech Recognition.* IEEE Transactions on Acoustics, Speech, and Signal Processing, 23(1), 67–72. (Local slope constraints in DTW.)
6. **Cont, A. (2010).** *A Coupled Duration-Focused Architecture for Real-Time Music-to-Score Alignment.* IEEE Transactions on Pattern Analysis and Machine Intelligence, 32(6), 974–987. (Antescofo / HSMM score following.)
7. **Bittner, R. M., Bosch, J. J., Rubinstein, D., Meseguer-Brocal, G., & Ewert, S. (2022).** *A Lightweight Instrument-Agnostic Model for Polyphonic Note Transcription and Multipitch Estimation (Basic Pitch).* Proceedings of the IEEE International Conference on Acoustics, Speech and Signal Processing (ICASSP 2022).
8. **Li, Y., Yuan, R., Zhang, G., Ma, Y., Chen, X., Yin, H., Lin, C., Ragni, A., Benetos, E., Gyenge, N., Dannenberg, R., Liu, R., Chen, W., Xia, G., Shi, Y., Huang, W., Guo, Y., & Fu, J. (2024).** *MERT: Acoustic Music Understanding Model with Large-Scale Self-Supervised Training.* Proceedings of the International Conference on Learning Representations (ICLR 2024).
9. **Rouard, S., Massa, F., & Défossez, A. (2023).** *Hybrid Transformers for Music Source Separation (HTDemucs).* Proceedings of the IEEE International Conference on Acoustics, Speech and Signal Processing (ICASSP 2023).
10. **Lu, W.-T., Wang, J.-C., Kong, Q., & Hung, Y.-N. (2024).** *Music Source Separation with Band-Split RoPE Transformer (BS-Roformer).* Proceedings of the IEEE International Conference on Acoustics, Speech and Signal Processing (ICASSP 2024).
11. **Buffa, M., Ren, S., Campbell, O., Burns, T., Kleimola, J., & Larkin, O. (2021).** *Web Audio Modules 2.0: An Open Web Audio Plugin Standard.* Proceedings of the Web Audio Conference (WAC 2021).
12. **Atkinson, S. (2023).** *Neural Amp Modeler (NAM).* Open-source neural audio amplifier modeling framework. <https://github.com/sdatkinson/NeuralAmpModelerCore>
13. **Kuschny, D. & Contributors (2026).** *alphaTab (v1.9.0): Cross-platform Music Notation and Guitar Tablature Rendering Library.* External Media Sync & Runtime Sync Points Documentation. <https://alphatab.net/docs/guides/audio-video-sync/>
14. **Adenot, P., Toy, R., & Wilson, C. (W3C).** *Web Audio API Specification.* World Wide Web Consortium (W3C). <https://www.w3.org/TR/webaudio/>
15. **ONNX Runtime Developers.** *ONNX Runtime Web (WebGPU / WebAssembly / WebNN Execution Providers).* <https://onnxruntime.ai/>
