// Studio Tablature & Alignment panel (TA1 + TA2 + TA3).
// Experimental feature gated by ?tabAlign=1.
import {isTabAlignEnabled, TAB_FILE_ACCEPT, sha256Hex} from './TabAlignFeature.js';
import {
  createDefaultAnchors,
  describeScore,
  extractScoreSections,
  mergeSectionSyncPoints,
  removeSectionSyncPoints,
  tickRangeToAudioLoop,
  tickRangeToSection,
  tickToAudioSec,
  toAlphaTabSyncPoints,
} from './TabScoreModel.js';
import {TabExternalSync} from './TabExternalSync.js';
import {
  BEAT_THIS_MAX_DURATION_SEC,
  buildReferenceMix,
  clampExcerptRange,
  discoverStudioAudioSources,
} from './TabStemAudio.js';
import {buildGridSyncProposal, TabBeatThisAdapter, TabGridClickPreview} from './TabBeatGrid.js';
import {extractPlayedBars, extractScoreBarFeatures} from './TabScoreFeatures.js';
import {diagnoseAlignmentWarnings, diagnosePreAlignmentWarnings, summarizeReliableSegments} from './TabAlignDtw.js';
import {TabAlignWorkerClient} from './TabAlignWorkerClient.js';
import {deserializeAlignmentMap, serializeAlignmentMap} from './TabAlignSerialization.js';

const VENDOR_BASE = new URL('./vendor/alphatab/', import.meta.url);
const ALPHATAB_MODULE_URL = new URL('alphaTab.min.mjs', VENDOR_BASE).href;
const ALPHATAB_FONT_DIR = new URL('font/', VENDOR_BASE).href;

let alphaTabPromise = null;
function loadAlphaTab() {
  if (!alphaTabPromise) alphaTabPromise = import(ALPHATAB_MODULE_URL);
  return alphaTabPromise;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('aria')) node.setAttribute(k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), String(v));
    else if (k in node) node[k] = v;
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function formatSeconds(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(2).padStart(5, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
}

// Parse "mm:ss.cc", "mm:ss:cc", "mm:ss", or plain seconds into seconds (>= 0).
function parseTimecodeSec(raw) {
  const text = String(raw ?? '').trim().replace(',', '.');
  if (!text) return NaN;
  const mmsscc = text.match(/^(\d+):(\d{1,2}):(\d{1,3})$/u);
  if (mmsscc) {
    const mins = Number(mmsscc[1]);
    const secs = Number(mmsscc[2]);
    const frac = Number(mmsscc[3]) / (mmsscc[3].length === 3 ? 1000 : 100);
    return mins * 60 + secs + frac;
  }
  const mmss = text.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/u);
  if (mmss) {
    return Number(mmss[1]) * 60 + Number(mmss[2]);
  }
  const plain = Number(text);
  return Number.isFinite(plain) && plain >= 0 ? plain : NaN;
}

function formatProgressMessage(p) {
  if (!p) return '';
  if (p.state === 'window-start') {
    return p.windowCount > 1
      ? `Analyse Beat This! — fenêtre ${p.windowIndex}/${p.windowCount} (${Math.round(p.startSec)}–${Math.round(p.endSec)} s)…`
      : `Analyse Beat This! (${Math.round(p.startSec)}–${Math.round(p.endSec)} s)…`;
  }
  if (p.state === 'preparing-audio') return 'Préparation audio (extraction et rééchantillonnage 22 050 Hz)…';
  if (p.state === 'downloading') {
    const pct = p.total ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
    return pct === null ? 'Téléchargement du modèle Beat This!…' : `Téléchargement Beat This! · ${pct} %`;
  }
  if (p.state === 'verifying') return 'Vérification SHA-256 du modèle Beat This!…';
  if (p.state === 'saving') return 'Mise en cache locale du modèle…';
  if (p.state === 'checking') return 'Vérification du cache Beat This!…';
  if (p.state === 'features') {
    const pct = Number.isFinite(p.fraction) ? Math.round(p.fraction * 100) : null;
    return pct === null ? 'Extraction Mel (22 050 Hz / FFT 1024)…' : `Extraction Mel · ${pct} %`;
  }
  if (p.state === 'preparingGraph') return `Préparation du graphe (${p.backend || 'wasm'})…`;
  if (p.state === 'initializing') return `Initialisation ONNX (${p.backend || 'wasm'})…`;
  if (p.state === 'processing') return `Détection des temps Beat This! (fenêtre ${p.window}/${p.windows})…`;
  if (p.state === 'parity') return `Contrôle numérique WebGPU (fenêtre ${p.window}/${p.windows})…`;
  if (p.state === 'audio-features') return 'Extraction basse / batterie (FFT, chroma, bandes percussion)…';
  if (p.state === 'dtw-align') return 'Alignement Subsequence DTW (mesures + reprises)…';
  return String(p.state || 'Analyse en cours…');
}

export class TabAlignPanel {
  constructor({
    workspace,
    player,
    root = document,
    location = globalThis.location,
    report = () => {},
    loadAlphaTabModule = loadAlphaTab,
    beatThisAdapter = null,
  }) {
    this.workspace = workspace;
    this.player = player;
    this.root = root;
    this.report = report;
    this.loadAlphaTabModule = loadAlphaTabModule;
    this.enabled = isTabAlignEnabled(location);

    this.open = false;
    this.expanded = false;
    this.layoutMode = 'page'; // 'page' (right side) | 'ribbon' (bottom horizontal strip)
    this.dockHeight = 260;
    this.alignmentDrawerOpen = false;
    this.alphaTab = null;
    this.api = null;
    this.score = null;
    this.scoreInfo = null;
    this.selectedTrackIndices = new Set();
    this.anchors = createDefaultAnchors(8, 0);
    this.globalOffsetMs = 0;
    this.syncApplied = false;
    this.currentProjectId = null;
    this.zoom = 1.0;
    this.staveProfileKey = 'Tab';
    this.lastRibbonScrollSec = null;
    this.confidenceBars = [];
    this.scoreSections = [];
    this.customSections = [];
    this.syncedZoneStats = new Map();
    this.lastTabSelection = null;
    this.alignmentHistory = [];
    this.lastBarQuality = [];
    this.lastStatusQuality = null;
    this.selectedSectionIndex = 0;
    this._beatDownTick = null;
    this._pausedScrollRaf = null;
    this.destroyed = false;

    // TA3 Beat This! state
    this.discoveredSources = {sources: [], drums: null, bass: null, mix: null};
    this.modelStatus = 'unknown'; // 'unknown' | 'missing' | 'installed'
    this.analysisBusy = false;
    this.beatGridRaw = null;
    this.beatGridProposal = null;
    this.gridMultiplier = 1;
    this.gridBeatShift = 0;
    this.gridStartBar = 1;

    // TA4 / TA5 / TA6 DTW, serialization & Rails persistence state
    this.playedBars = [];
    this.dtwResult = null;
    this.selectedCandidateIndex = 0;
    this.lockedAnchor = null;
    this.lockedAnchors = [];
    this.activeSyncPoints = [];
    this.currentWindowProgress = {index: 1, count: 1};
    this.loadedFile = null;
    this.savedTablature = null;
    this.tabDirty = false;
    this.pendingDelete = false;
    this.projectLoadEpoch = 0;

    this.toggleButton = root.getElementById?.('projectTablature') ?? null;
    this.panelEl = root.getElementById?.('studioTabPanel') ?? null;
    this.timelineEl = root.getElementById?.('projectTimeline') ?? null;
    this.tracksCanvasEl = root.getElementById?.('tracksCanvas') ?? null;
    this.splitHostEl = root.getElementById?.('studioTimelineSplit') ?? null;

    if (!this.enabled || !this.panelEl) {
      if (this.toggleButton) this.toggleButton.hidden = true;
      if (this.panelEl) this.panelEl.hidden = true;
      return;
    }

    this.gridClick = new TabGridClickPreview({context: this.player?.context ?? null, player: this.player});
    this.beatThis = beatThisAdapter ?? new TabBeatThisAdapter({
      onProgress: (p) => this.handleBeatThisProgress(p),
    });
    this.dtwWorker = new TabAlignWorkerClient({
      onProgress: (p) => this.handleBeatThisProgress(p),
    });

    this.sync = new TabExternalSync({
      player: this.player,
      isVisible: () => this.open && !this.destroyed,
      onTick: (sec) => {
        this.updateClockReadout(sec);
        this.updateConfidencePlayhead(sec);
        this.updateActiveSectionHighlight(sec);
        this.gridClick?.onAudioPosition(sec);
        this.syncRibbonScroll(sec);
        if (!this.player?.playing && this.open && this.score) {
          this.schedulePausedCursorScroll(sec);
        }
      },
    });

    this.buildDom();
    this.bindHeaderButton();
    this.renderState();
  }

  bindHeaderButton() {
    if (!this.toggleButton) return;
    this.toggleButton.hidden = false;
    this.toggleButton.setAttribute('aria-expanded', 'false');
    this.toggleButton.onclick = () => this.setOpen(!this.open);
  }

  buildDom() {
    this.panelEl.replaceChildren();
    this.panelEl.classList.add('tab-align-panel');

    this.fileInput = el('input', {
      type: 'file',
      accept: TAB_FILE_ACCEPT,
      hidden: true,
      id: 'tabAlignFileInput',
    });
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.loadFile(file);
    });

    this.titleEl = el('strong', {className: 'tab-align-title', id: 'tabAlignFileName'}, 'Tablature Guitar Pro');
    this.statusBadge = el('span', {className: 'tab-align-status', id: 'tabAlignStatus', role: 'status'}, 'Aucune partition');

    this.loadBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignLoadBtn',
    }, 'Charger GP');
    this.loadBtn.onclick = () => this.fileInput.click();

    this.quickAlignBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn tab-align-btn-primary',
      id: 'tabAlignQuickBtn',
      title: 'Aligner automatiquement toute la partition avec les pistes audio Studio',
    }, 'Aligner');
    this.quickAlignBtn.onclick = () => void this.runAutoAlign();

    this.alignLoopBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignLoopBtn',
      title: 'Aligner uniquement l’extrait délimité par la boucle A/B de Studio',
    }, 'Aligner A/B');
    this.alignLoopBtn.onclick = () => void this.runAlignOnStudioLoop();

    this.undoAlignBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignUndoBtn',
      title: 'Annuler la dernière modification d’alignement ou de zone',
      hidden: true,
    }, '↶ Annuler');
    this.undoAlignBtn.onclick = () => this.undoAlignment();

    this.alignToggleBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignDrawerBtn',
      ariaExpanded: 'false',
    }, 'Options');
    this.alignToggleBtn.onclick = () => this.setAlignmentDrawerOpen(!this.alignmentDrawerOpen);

    this.removeBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn tab-align-btn-danger',
      id: 'tabAlignRemoveBtn',
      title: 'Supprimer la tablature de ce projet',
      hidden: true,
    }, 'Supprimer tab');
    this.removeBtn.onclick = () => this.removeTablature();

    this.layoutBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignLayoutBtn',
      ariaPressed: 'false',
      title: 'Afficher en ruban horizontal épinglé sous les pistes audio',
    }, 'Vue ruban');
    this.layoutBtn.onclick = () => this.setLayoutMode(this.layoutMode === 'ribbon' ? 'page' : 'ribbon');

    this.expandBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignExpandBtn',
      ariaPressed: 'false',
      title: 'Agrandir la partition en conservant le transport Studio',
    }, 'Agrandir');
    this.expandBtn.onclick = () => this.setExpanded(!this.expanded);

    this.closeBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn tab-align-btn-ghost',
      id: 'tabAlignCloseBtn',
      ariaLabel: 'Fermer le panneau Tablature',
      title: 'Fermer',
    }, '✕');
    this.closeBtn.onclick = () => this.setOpen(false);

    this.resizerEl = el('div', {
      className: 'tab-align-resizer',
      id: 'tabAlignResizer',
      role: 'separator',
      ariaOrientation: 'horizontal',
      ariaLabel: 'Redimensionner la hauteur du ruban tablature',
      title: 'Glisser pour ajuster la hauteur du ruban',
      hidden: true,
    });
    this.bindResizer(this.resizerEl);

    const header = el('header', {className: 'tab-align-header'},
      el('div', {className: 'tab-align-heading'}, this.titleEl, this.statusBadge),
      el('div', {className: 'tab-align-actions'},
        this.loadBtn,
        this.quickAlignBtn,
        this.undoAlignBtn,
        this.alignToggleBtn,
        this.removeBtn,
        this.layoutBtn,
        this.expandBtn,
        this.closeBtn,
      ),
    );

    // Compact live progress strip (visible during alignment even when Options drawer is closed)
    this.liveProgressText = el('span', {className: 'tab-align-feedback', role: 'status'});
    this.liveProgressBar = el('progress', {className: 'tab-align-progress', max: '100', value: '0'});
    this.liveCancelBtn = el('button', {type: 'button', className: 'tab-align-btn'}, 'Annuler');
    this.liveCancelBtn.onclick = () => this.cancelBeatThisAnalysis();
    this.liveProgressStrip = el('div', {className: 'tab-align-live-progress', hidden: true},
      el('div', {className: 'tab-align-row'}, this.liveProgressText, this.liveCancelBtn),
      this.liveProgressBar,
    );

    this.errorBanner = el('div', {className: 'tab-align-error', id: 'tabAlignError', role: 'alert', hidden: true});
    this.warningListEl = el('div', {className: 'tab-align-warning-list'});
    const dismissWarningBtn = el('button', {
      type: 'button',
      className: 'tab-align-warning-close',
      ariaLabel: 'Fermer l’avertissement',
      title: 'Fermer',
    }, '×');
    dismissWarningBtn.onclick = () => { this.warningBanner.hidden = true; };
    this.warningBanner = el('div', {
      className: 'tab-align-warning',
      id: 'tabAlignWarning',
      role: 'status',
      hidden: true,
    }, this.warningListEl, dismissWarningBtn);

    this.tracksListEl = el('div', {className: 'tab-align-tracks', id: 'tabAlignTracks', role: 'group', ariaLabel: 'Pistes Guitar Pro'});

    this.zoomSelect = el('select', {id: 'tabAlignZoom', ariaLabel: 'Zoom partition'},
      ...[0.65, 0.8, 0.9, 1.0, 1.15, 1.3, 1.5].map((z) =>
        el('option', {value: String(z), selected: z === 1.0}, `${Math.round(z * 100)} %`)),
    );
    this.zoomSelect.onchange = () => this.setZoom(Number(this.zoomSelect.value));

    this.profileSelect = el('select', {id: 'tabAlignProfile', ariaLabel: 'Affichage portée et tablature'},
      el('option', {value: 'Tab', selected: true}, 'Tablature'),
      el('option', {value: 'ScoreTab'}, 'Tab + Portée'),
      el('option', {value: 'Default'}, 'Auto'),
      el('option', {value: 'Score'}, 'Portée'),
    );
    this.profileSelect.onchange = () => this.setStaveProfile(this.profileSelect.value);

    this.toolbarEl = el('div', {className: 'tab-align-toolbar', hidden: true},
      this.tracksListEl,
      el('div', {className: 'tab-align-view-controls'},
        el('label', {className: 'tab-align-control'}, el('span', {}, 'Affichage'), this.profileSelect),
        el('label', {className: 'tab-align-control'}, el('span', {}, 'Zoom'), this.zoomSelect),
      ),
    );

    this.alignDrawer = el('section', {className: 'tab-align-drawer', id: 'tabAlignDrawer', hidden: true, ariaLabel: 'Alignement audio et tablature'});
    this.buildAlignmentDrawer();

    // Per-bar alignment confidence minimap (green = reliable, amber = moderate, red = drift/mismatch)
    this.confidenceLabelEl = el('span', {className: 'tab-align-conf-label'});
    this.confidencePlayheadEl = el('div', {className: 'tab-align-conf-playhead', hidden: true});
    this.confidenceTrackEl = el('div', {className: 'tab-align-conf-track', role: 'group', ariaLabel: 'Qualité d’alignement par mesure'});
    this.confidenceTrackEl.onclick = (ev) => {
      if (!this.player || !this.confidenceBars.length || ev.target.closest('.tab-align-conf-seg')) return;
      const rect = this.confidenceTrackEl.getBoundingClientRect();
      if (!rect.width) return;
      const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const idx = Math.min(this.confidenceBars.length - 1, Math.floor(frac * this.confidenceBars.length));
      const bar = this.confidenceBars[idx];
      if (!bar) return;
      const barFrac = (frac * this.confidenceBars.length) - idx;
      const sec = bar.audioSec + barFrac * Math.max(0, bar.endSec - bar.audioSec);
      this.player.seek(sec);
      this.sync?.pushCurrentPosition({force: true});
    };
    this.loopGreenBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn tab-align-btn-green',
      id: 'tabAlignLoopGreenBtn',
      title: 'Placer la boucle A/B Studio sur la plus longue zone fiable (verte)',
      hidden: true,
    }, 'Boucle zone verte');
    this.loopGreenBtn.onclick = () => this.applyBestGreenLoop();
    this.confidenceStripEl = el('div', {className: 'tab-align-confidence', id: 'tabAlignConfidence', hidden: true},
      this.confidenceLabelEl,
      this.confidenceTrackEl,
      this.loopGreenBtn,
    );

    // Song sections ("Zones") navigation bar + per-section DTW sync
    this.sectionSelect = el('select', {id: 'tabAlignSectionSelect', className: 'tab-align-section-select', ariaLabel: 'Aller à une zone de la partition'});
    this.sectionSelect.onchange = () => {
      const idx = Number(this.sectionSelect.value);
      const sec = this.scoreSections[idx];
      if (sec) this.jumpToSection(sec);
    };
    this.sectionPillsEl = el('div', {className: 'tab-align-section-pills', role: 'group', ariaLabel: 'Zones du morceau'});
    this.addZoneBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignAddZoneBtn',
      title: 'Créer une zone personnalisée à partir de votre sélection dans la tablature (glisser-déposer)',
    }, '+ Zone');
    this.addZoneBtn.onclick = () => this.createCustomZoneFromSelection();
    this.syncSectionBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn tab-align-btn-section-sync',
      id: 'tabAlignSyncSectionBtn',
      title: 'Synchroniser uniquement la zone sélectionnée et la fusionner avec la carte existante',
    }, 'Sync cette zone');
    this.syncSectionBtn.onclick = () => {
      const sec = this.scoreSections[this.selectedSectionIndex] ?? this.scoreSections[0];
      if (sec) void this.runSyncSection(sec);
    };
    this.sectionsBarEl = el('div', {className: 'tab-align-sections', id: 'tabAlignSections', hidden: true},
      el('span', {className: 'tab-align-sections-label'}, 'Zones'),
      this.sectionSelect,
      this.sectionPillsEl,
      this.addZoneBtn,
      this.syncSectionBtn,
    );

    this.emptyStateEl = el('div', {className: 'tab-align-empty', id: 'tabAlignEmpty'},
      el('p', {}, 'Chargez un fichier Guitar Pro (.gp, .gp3–.gp8, .gpx) pour afficher la partition et la synchroniser avec le lecteur Studio.'),
      el('p', {className: 'tab-align-hint'}, 'La visibilité des pistes GP est indépendante des commandes Mute/Solo du mixeur Studio.'),
    );

    this.noTracksStateEl = el('div', {className: 'tab-align-empty', id: 'tabAlignNoTracks', hidden: true},
      el('p', {}, 'Aucune piste Guitar Pro sélectionnée. Cochez une ou plusieurs pistes ci-dessus pour réafficher la partition.'),
    );

    this.scoreSurfaceEl = el('div', {className: 'tab-align-surface', id: 'tabAlignSurface'});
    this.scoreViewportEl = el('div', {className: 'tab-align-viewport', id: 'tabScoreViewport'},
      this.emptyStateEl,
      this.noTracksStateEl,
      this.scoreSurfaceEl,
    );

    this.clockReadoutEl = el('span', {className: 'tab-align-diag-item', id: 'tabAlignClock'}, 'Audio : 00:00.00');
    this.beatReadoutEl = el('span', {className: 'tab-align-diag-item', id: 'tabAlignBeat'}, 'Position : —');
    const footer = el('footer', {className: 'tab-align-footer'},
      this.clockReadoutEl,
      this.beatReadoutEl,
    );

    this.panelEl.append(
      this.resizerEl,
      this.fileInput,
      header,
      this.liveProgressStrip,
      this.errorBanner,
      this.warningBanner,
      this.toolbarEl,
      this.alignDrawer,
      this.confidenceStripEl,
      this.sectionsBarEl,
      this.scoreViewportEl,
      footer,
    );
  }

  setAlignmentDrawerOpen(open) {
    this.alignmentDrawerOpen = Boolean(open);
    this.alignDrawer.hidden = !this.alignmentDrawerOpen;
    this.alignToggleBtn.setAttribute('aria-expanded', String(this.alignmentDrawerOpen));
    this.alignToggleBtn.classList.toggle('is-active', this.alignmentDrawerOpen);
    if (this.alignmentDrawerOpen) {
      this.refreshAudioSources();
      if (this.modelStatus === 'unknown') void this.checkBeatThisModelStatus();
    }
  }

  buildAlignmentDrawer() {
    // --- TA3: Beat This! stem adapter & grid preview ---
    this.signalModeSelect = el('select', {id: 'tabAlignSignalMode', ariaLabel: 'Signal analysé par Beat This!'},
      el('option', {value: 'drums+bass', selected: true}, 'Batterie + Basse (65/35)'),
      el('option', {value: 'drums'}, 'Batterie seule'),
      el('option', {value: 'mix'}, 'Mix original'),
    );
    this.drumsSourceSelect = el('select', {id: 'tabAlignDrumsSource', ariaLabel: 'Stem batterie'});
    this.bassSourceSelect = el('select', {id: 'tabAlignBassSource', ariaLabel: 'Stem basse'});
    this.backendSelect = el('select', {id: 'tabAlignBackend', ariaLabel: 'Moteur d’inférence Beat This!'},
      el('option', {value: 'wasm', selected: true}, 'CPU / WASM'),
      el('option', {value: 'webgpu'}, 'WebGPU (parité)'),
    );

    this.rangeScopeSelect = el('select', {id: 'tabAlignRangeScope', ariaLabel: 'Portée de l’analyse'},
      el('option', {value: 'full', selected: true}, 'Morceau entier'),
      el('option', {value: 'custom'}, 'Extrait (Début–Fin)'),
    );
    this.rangeScopeSelect.onchange = () => {
      const custom = this.rangeScopeSelect.value === 'custom';
      this.rangeStartInput.disabled = !custom;
      this.rangeEndInput.disabled = !custom;
    };

    this.rangeStartInput = el('input', {
      type: 'number', id: 'tabAlignRangeStart', min: '0', step: '0.5', value: '0', disabled: true, ariaLabel: 'Début extrait en secondes',
    });
    this.rangeEndInput = el('input', {
      type: 'number', id: 'tabAlignRangeEnd', min: '1', step: '0.5', value: '45', disabled: true, ariaLabel: 'Fin extrait en secondes',
    });
    this.startBarInput = el('input', {
      type: 'number', id: 'tabAlignStartBar', min: '1', step: '1', value: '1', ariaLabel: 'Mesure GP de départ',
    });
    this.startBarInput.onchange = () => {
      this.gridStartBar = Math.max(1, Math.round(Number(this.startBarInput.value) || 1));
      if (this.beatGridRaw) this.recomputeGridProposal();
    };

    const useLoopBtn = el('button', {
      type: 'button', className: 'tab-align-btn', id: 'tabAlignUseLoopBtn', title: 'Copier la boucle A/B de Studio',
    }, 'Boucle A/B');
    useLoopBtn.onclick = () => this.applyLoopToRange();

    const refreshSourcesBtn = el('button', {
      type: 'button', className: 'tab-align-btn tab-align-btn-ghost', title: 'Actualiser la liste des pistes audio',
    }, '↻');
    refreshSourcesBtn.onclick = () => this.refreshAudioSources();

    this.installModelBtn = el('button', {
      type: 'button', className: 'tab-align-btn', id: 'tabAlignInstallModelBtn', hidden: true,
    }, 'Télécharger Beat This! (190 Mo)');
    this.installModelBtn.onclick = () => void this.installBeatThisModel();

    this.analyseBtn = el('button', {
      type: 'button', className: 'tab-align-btn', id: 'tabAlignAnalyseBtn',
    }, 'Détecter les temps');
    this.analyseBtn.onclick = () => void this.runBeatThisAnalysis();

    this.alignDtwBtn = el('button', {
      type: 'button', className: 'tab-align-btn tab-align-btn-primary', id: 'tabAlignDtwBtn',
      title: 'Détecter les temps puis aligner automatiquement la partition via DTW basse+batterie (avec reprises)',
    }, 'Aligner (DTW)');
    this.alignDtwBtn.onclick = () => void this.runDtwAlignment();

    this.cancelAnalyseBtn = el('button', {
      type: 'button', className: 'tab-align-btn', id: 'tabAlignCancelBtn', hidden: true,
    }, 'Annuler');
    this.cancelAnalyseBtn.onclick = () => this.cancelBeatThisAnalysis();

    this.beatProgressEl = el('progress', {className: 'tab-align-progress', max: '100', value: '0', hidden: true});
    this.beatStatusEl = el('p', {className: 'tab-align-feedback', id: 'tabAlignBeatStatus', role: 'status'});

    // Grid corrections & preview click (shown once Beat This! has produced a grid)
    this.gridSummaryEl = el('span', {className: 'tab-align-grid-summary', id: 'tabAlignGridSummary'});

    this.multButtons = [0.5, 1, 2].map((mult) => {
      const btn = el('button', {
        type: 'button',
        className: `tab-align-btn${mult === 1 ? ' is-active' : ''}`,
        dataset: {mult: String(mult)},
      }, mult === 0.5 ? '÷2' : mult === 2 ? '×2' : '×1');
      btn.onclick = () => {
        this.gridMultiplier = mult;
        for (const b of this.multButtons) b.classList.toggle('is-active', Number(b.dataset.mult) === mult);
        this.recomputeGridProposal();
      };
      return btn;
    });

    const shiftMinusBtn = el('button', {type: 'button', className: 'tab-align-btn', title: 'Décaler le 1er temps de -1 temps'}, '-1 temps');
    shiftMinusBtn.onclick = () => { this.gridBeatShift -= 1; this.recomputeGridProposal(); };
    const shiftResetBtn = el('button', {type: 'button', className: 'tab-align-btn', title: 'Réinitialiser le 1er temps'}, '0');
    shiftResetBtn.onclick = () => { this.gridBeatShift = 0; this.recomputeGridProposal(); };
    const shiftPlusBtn = el('button', {type: 'button', className: 'tab-align-btn', title: 'Décaler le 1er temps de +1 temps'}, '+1 temps');
    shiftPlusBtn.onclick = () => { this.gridBeatShift += 1; this.recomputeGridProposal(); };

    this.gridClickBtn = el('button', {
      type: 'button', className: 'tab-align-btn', id: 'tabAlignGridClickBtn', ariaPressed: 'false',
      title: 'Activer un clic audio sur les temps détectés pendant la lecture Studio',
    }, 'Clic grille');
    this.gridClickBtn.onclick = () => {
      const next = !this.gridClick.enabled;
      this.gridClick.setEnabled(next);
      this.gridClickBtn.setAttribute('aria-pressed', String(next));
      this.gridClickBtn.classList.toggle('is-active', next);
    };

    this.gridControlsEl = el('div', {className: 'tab-align-grid-controls', id: 'tabAlignGridControls', hidden: true},
      el('div', {className: 'tab-align-row'}, this.gridSummaryEl, this.gridClickBtn),
      el('div', {className: 'tab-align-row'},
        el('span', {className: 'tab-align-sublabel'}, 'Tempo :'),
        ...this.multButtons,
        el('span', {className: 'tab-align-sublabel'}, '1er temps :'),
        shiftMinusBtn, shiftResetBtn, shiftPlusBtn,
      ),
    );

    // TA4 DTW result, candidate selector & locked anchor controls
    this.dtwSummaryEl = el('span', {className: 'tab-align-grid-summary', id: 'tabAlignDtwSummary'});
    this.dtwCandidateSelect = el('select', {id: 'tabAlignCandidateSelect', ariaLabel: 'Candidat d’alignement DTW'});
    this.dtwCandidateSelect.onchange = () => this.applyDtwCandidate(Number(this.dtwCandidateSelect.value));

    this.lockBarInput = el('input', {type: 'number', min: '1', step: '1', value: '1', ariaLabel: 'Mesure GP verrouillée'});
    this.lockOccInput = el('input', {type: 'number', min: '0', step: '1', value: '0', ariaLabel: 'Occurrence de reprise'});
    this.lockTimeInput = el('input', {
      type: 'text',
      value: '00:00.00',
      placeholder: '00:00.00',
      size: 9,
      ariaLabel: 'Temps audio verrouillé (mm:ss.cc)',
    });
    const lockCaptureBtn = el('button', {type: 'button', className: 'tab-align-btn', title: 'Capturer le temps actuel Studio'}, 'Capturer');
    lockCaptureBtn.onclick = () => { this.lockTimeInput.value = formatSeconds(this.player?.position || 0); };
    const lockApplyBtn = el('button', {type: 'button', className: 'tab-align-btn tab-align-btn-primary', id: 'tabAlignLockApplyBtn'}, 'Recaler ici');
    lockApplyBtn.onclick = () => void this.applyLockedAnchor();
    const lockClearBtn = el('button', {type: 'button', className: 'tab-align-btn tab-align-btn-ghost', id: 'tabAlignLockClearBtn'}, 'Retirer');
    lockClearBtn.onclick = () => void this.clearLockedAnchor();

    this.dtwControlsEl = el('div', {className: 'tab-align-grid-controls', id: 'tabAlignDtwControls', hidden: true},
      el('div', {className: 'tab-align-row'},
        this.dtwSummaryEl,
        el('label', {className: 'tab-align-control'}, el('span', {}, 'Candidat'), this.dtwCandidateSelect),
      ),
    );

    // TA5 JSON export / import (linked to GP SHA-256 hash)
    this.jsonImportInput = el('input', {type: 'file', accept: '.json,application/json', hidden: true});
    this.jsonImportInput.addEventListener('change', () => {
      const f = this.jsonImportInput.files?.[0];
      this.jsonImportInput.value = '';
      if (f) void this.importAlignmentJson(f);
    });
    const exportJsonBtn = el('button', {type: 'button', className: 'tab-align-btn', id: 'tabAlignExportJsonBtn'}, 'Exporter JSON');
    exportJsonBtn.onclick = () => this.exportAlignmentJson();
    const importJsonBtn = el('button', {type: 'button', className: 'tab-align-btn', id: 'tabAlignImportJsonBtn'}, 'Importer JSON');
    importJsonBtn.onclick = () => this.jsonImportInput.click();

    this.enableJumpsInput = el('input', {
      type: 'checkbox',
      id: 'tabAlignEnableJumps',
      ariaLabel: 'La tablature a des reprises en trop ou en moins (Jump-DTW)',
    });
    this.enableJumpsInput.onchange = () => {
      if (this.beatGridProposal && this.score && !this.analysisBusy) {
        void this.runDtwAlignment();
      }
    };
    const jumpsLabel = el('label', {
      className: 'tab-align-control',
      title: 'Cochez si la tablature répète un couplet en trop ou saute un pont par rapport à l’audio',
    }, this.enableJumpsInput, el('span', {}, 'Reprises en trop / coupes (Jump-DTW)'));

    // --- Shared global offset + TA2 manual control anchors ---
    this.anchorRowsEl = el('div', {className: 'tab-align-anchors'});
    this.offsetInput = el('input', {
      type: 'number',
      id: 'tabAlignGlobalOffset',
      value: '0',
      min: '-5000',
      max: '5000',
      step: '10',
      ariaLabel: 'Décalage fin en millisecondes',
    });
    this.offsetInput.onchange = () => {
      this.globalOffsetMs = Number(this.offsetInput.value) || 0;
      this.markTabDirty();
      if (this.dtwResult && this.beatGridProposal) {
        void this.dtwWorker.realign({
          lockedAnchor: this.lockedAnchor,
          lockedAnchors: this.lockedAnchors.map(({audioBarIndex, playIndex}) => ({audioBarIndex, playIndex})),
          globalOffsetSec: this.globalOffsetMs / 1000,
        }).then((res) => {
          if (res?.valid) { this.dtwResult = res; this.applyDtwCandidate(this.selectedCandidateIndex || 0); }
        }).catch(() => {});
      } else if (this.beatGridRaw) {
        this.recomputeGridProposal();
      }
    };
    this.alignFeedbackEl = el('p', {className: 'tab-align-feedback', id: 'tabAlignFeedback', role: 'status'});

    const applyBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignApplyAnchors',
    }, 'Appliquer les repères');
    applyBtn.onclick = () => this.applyManualAnchors();

    const resetBtn = el('button', {
      type: 'button',
      className: 'tab-align-btn',
      id: 'tabAlignResetAnchors',
    }, 'Réinitialiser');
    resetBtn.onclick = () => {
      this.anchors = createDefaultAnchors(this.scoreInfo?.barCount ?? 8, this.player?.duration ?? 0);
      this.globalOffsetMs = 0;
      this.offsetInput.value = '0';
      this.renderAnchorInputs();
      this.applyManualAnchors();
    };

    // Main musician-friendly Options panel (3 clear controls: fix points, fine offset, Jump-DTW)
    this.lockedAnchorsListEl = el('div', {className: 'tab-align-row', id: 'tabAlignLockedAnchorsList', hidden: true});
    const musicianSection = el('div', {className: 'tab-align-section'},
      this.jsonImportInput,
      el('div', {className: 'tab-align-row'},
        el('span', {className: 'tab-align-sublabel'}, 'Corriger un point : la mesure'),
        this.lockBarInput,
        el('span', {className: 'tab-align-sublabel'}, 'tombe à'),
        this.lockTimeInput,
        lockCaptureBtn,
        lockApplyBtn,
        lockClearBtn,
      ),
      this.lockedAnchorsListEl,
      el('div', {className: 'tab-align-row'},
        el('label', {className: 'tab-align-control'}, el('span', {}, 'Décalage fin (ms)'), this.offsetInput),
        jumpsLabel,
        this.installModelBtn,
        this.cancelAnalyseBtn,
      ),
      this.beatProgressEl,
      this.beatStatusEl,
    );

    const manualDetails = el('details', {className: 'tab-align-manual-details'},
      el('summary', {}, 'Repères manuels (tempo libre)'),
      this.anchorRowsEl,
      el('div', {className: 'tab-align-drawer-footer'},
        el('div', {className: 'tab-align-actions'}, applyBtn, resetBtn),
      ),
      this.alignFeedbackEl,
    );

    const advancedDetails = el('details', {className: 'tab-align-manual-details'},
      el('summary', {}, 'Outils avancés / recherche (stems, Beat This!, JSON)'),
      el('div', {className: 'tab-align-section'},
        el('div', {className: 'tab-align-row'},
          el('label', {className: 'tab-align-control'}, el('span', {}, 'Portée'), this.rangeScopeSelect),
          el('label', {className: 'tab-align-control'}, el('span', {}, 'Signal'), this.signalModeSelect),
          el('label', {className: 'tab-align-control'}, el('span', {}, 'Batterie'), this.drumsSourceSelect),
          el('label', {className: 'tab-align-control'}, el('span', {}, 'Basse'), this.bassSourceSelect),
          el('label', {className: 'tab-align-control'}, el('span', {}, 'Moteur'), this.backendSelect),
          refreshSourcesBtn,
        ),
        el('div', {className: 'tab-align-row'},
          el('label', {className: 'tab-align-field'}, el('span', {}, 'Début (s)'), this.rangeStartInput),
          el('label', {className: 'tab-align-field'}, el('span', {}, 'Fin (s)'), this.rangeEndInput),
          useLoopBtn,
          el('label', {className: 'tab-align-field'}, el('span', {}, 'Mes. GP'), this.startBarInput),
          el('label', {className: 'tab-align-field'}, el('span', {}, 'Occ. verrou'), this.lockOccInput),
          this.alignLoopBtn,
          this.analyseBtn,
          this.alignDtwBtn,
          exportJsonBtn,
          importJsonBtn,
        ),
        this.gridControlsEl,
        this.dtwControlsEl,
      ),
      manualDetails,
    );

    this.alignDrawer.append(musicianSection, advancedDetails);
    this.renderAnchorInputs();
  }

  refreshAudioSources() {
    this.discoveredSources = discoverStudioAudioSources(this.workspace, this.player);
    const {sources, drums, bass, mix} = this.discoveredSources;

    const fillSelect = (select, preferred) => {
      const prev = select.value;
      select.replaceChildren();
      select.append(el('option', {value: ''}, '— Aucune —'));
      for (const src of sources) {
        select.append(el('option', {value: src.id}, `${src.label} (${Math.round(src.availableDuration)} s)`));
      }
      if (prev && sources.some((s) => s.id === prev)) select.value = prev;
      else if (preferred) select.value = preferred.id;
    };

    fillSelect(this.drumsSourceSelect, drums);
    fillSelect(this.bassSourceSelect, bass);

    const availDur = Math.max(
      drums?.availableDuration ?? 0,
      bass?.availableDuration ?? 0,
      mix?.availableDuration ?? 0,
      this.player?.availableDuration ?? this.player?.duration ?? 0,
    );
    if (availDur > 0 && Number(this.rangeEndInput.value) > availDur) {
      this.rangeEndInput.value = String(Number(Math.min(availDur, 45).toFixed(1)));
    }
    if (!sources.length) {
      this.beatStatusEl.textContent = 'Ouvrez un projet Studio avec de l’audio (ou des stems séparés) pour lancer Beat This!.';
    } else if (!this.beatGridRaw && !this.analysisBusy) {
      const summary = [drums && `Batterie : ${drums.label}`, bass && `Basse : ${bass.label}`].filter(Boolean).join(' · ')
        || `Source disponible : ${mix?.label}`;
      this.beatStatusEl.textContent = summary;
    }
  }

  applyLoopToRange() {
    const loop = this.player?.loop;
    if (!loop || !(loop.end > loop.start)) {
      this.beatStatusEl.textContent = 'Aucune boucle A/B définie sur la timeline Studio.';
      return;
    }
    this.rangeScopeSelect.value = 'custom';
    this.rangeStartInput.disabled = false;
    this.rangeEndInput.disabled = false;
    const start = Number(loop.start.toFixed(2));
    const end = Number(loop.end.toFixed(2));
    this.rangeStartInput.value = String(start);
    this.rangeEndInput.value = String(end);
    this.beatStatusEl.textContent = `Plage calée sur la boucle A/B (${start} s → ${end} s).`;
  }

  async checkBeatThisModelStatus() {
    try {
      const status = await this.beatThis.getModelStatus();
      this.modelStatus = status?.state === 'installed' ? 'installed' : 'missing';
      this.updateBeatThisButtons();
    } catch {
      this.modelStatus = 'missing';
      this.updateBeatThisButtons();
    }
  }

  updateBeatThisButtons() {
    this.installModelBtn.hidden = this.modelStatus !== 'missing' || this.analysisBusy;
    this.analyseBtn.disabled = this.analysisBusy || this.modelStatus === 'missing';
    if (this.alignDtwBtn) this.alignDtwBtn.disabled = this.analysisBusy || this.modelStatus === 'missing';
    if (this.quickAlignBtn) this.quickAlignBtn.disabled = this.analysisBusy;
    if (this.syncSectionBtn) this.syncSectionBtn.disabled = this.analysisBusy;
    this.cancelAnalyseBtn.hidden = !this.analysisBusy;
    this.beatProgressEl.hidden = !this.analysisBusy;
    if (this.liveProgressStrip) this.liveProgressStrip.hidden = !this.analysisBusy;
  }

  handleBeatThisProgress(p) {
    if (p?.state === 'window-start') {
      this.currentWindowProgress = {index: p.windowIndex || 1, count: p.windowCount || 1};
    }
    const msg = formatProgressMessage(p);
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = msg;
    if (this.liveProgressText) this.liveProgressText.textContent = msg;

    const {index, count} = this.currentWindowProgress;
    let pct = null;
    if (p?.state === 'downloading' && p.total) {
      pct = Math.min(100, Math.round((p.received / p.total) * 100));
    } else if (p?.state === 'features' && Number.isFinite(p.fraction)) {
      pct = Math.round(((index - 1 + p.fraction * 0.35) / count) * 85);
    } else if (p?.state === 'processing' && p.windows) {
      pct = Math.round(((index - 1 + 0.35 + (p.window / p.windows) * 0.65) / count) * 85);
    } else if (p?.state === 'audio-features') {
      pct = 90;
    } else if (p?.state === 'dtw-align') {
      pct = 96;
    }

    for (const bar of [this.beatProgressEl, this.liveProgressBar]) {
      if (!bar) continue;
      if (pct !== null) bar.value = Math.max(0, Math.min(100, pct));
      else bar.removeAttribute('value');
    }
  }

  async runAutoAlign({keepCustomScope = false} = {}) {
    if (this.analysisBusy) return;
    if (!this.score || !this.api) {
      this.showError('Chargez d’abord un fichier Guitar Pro (.gp) avant de cliquer sur Aligner.');
      return;
    }
    if (!keepCustomScope && this.rangeScopeSelect) {
      this.rangeScopeSelect.value = 'full';
      if (this.rangeStartInput) this.rangeStartInput.disabled = true;
      if (this.rangeEndInput) this.rangeEndInput.disabled = true;
    }
    this.showError('');
    this.refreshAudioSources();
    if (this.modelStatus === 'unknown') await this.checkBeatThisModelStatus();
    if (this.modelStatus === 'missing') {
      this.setAlignmentDrawerOpen(true);
      this.beatStatusEl.textContent = 'Téléchargez d’abord le modèle Beat This! (190 Mo) pour lancer l’alignement automatique.';
      return;
    }
    // Always run a fresh full-song (or chosen scope) Beat This! + DTW alignment.
    this.beatGridProposal = null;
    await this.runDtwAlignment();
  }

  async installBeatThisModel() {
    if (this.analysisBusy) return;
    this.analysisBusy = true;
    this.updateBeatThisButtons();
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = 'Téléchargement du modèle Beat This! (190 Mo)…';
    try {
      await this.beatThis.installModel();
      this.modelStatus = 'installed';
      this.beatStatusEl.textContent = 'Modèle Beat This! installé et vérifié (SHA-256).';
    } catch (error) {
      if (error?.name === 'AbortError') {
        this.beatStatusEl.textContent = 'Téléchargement annulé.';
      } else {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = `Échec du téléchargement : ${error?.message || error}`;
      }
    } finally {
      this.analysisBusy = false;
      this.updateBeatThisButtons();
    }
  }

  async runBeatThisAnalysis() {
    if (this.analysisBusy) return;
    this.refreshAudioSources();
    if (this.modelStatus === 'unknown') await this.checkBeatThisModelStatus();
    if (this.modelStatus === 'missing') {
      this.beatStatusEl.textContent = 'Téléchargez d’abord le modèle Beat This! (bouton ci-dessus).';
      return;
    }

    const {sources, mix} = this.discoveredSources;
    const mode = this.signalModeSelect.value;
    const drumsSrc = sources.find((s) => s.id === this.drumsSourceSelect.value) ?? null;
    const bassSrc = sources.find((s) => s.id === this.bassSourceSelect.value) ?? null;
    const mixSrc = mix ?? sources[0] ?? null;

    const chosenSources = mode === 'mix'
      ? [mixSrc].filter(Boolean)
      : mode === 'drums'
        ? [drumsSrc].filter(Boolean)
        : [drumsSrc, bassSrc].filter(Boolean);
    if (!chosenSources.length) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Aucune piste audio correspondante n’est chargée dans Studio.';
      return;
    }

    const availDuration = Math.min(...chosenSources.map((s) => s.availableDuration));
    const isFullSong = this.rangeScopeSelect?.value !== 'custom';
    const rangeStart = isFullSong ? 0 : Math.max(0, Number(this.rangeStartInput.value) || 0);
    const rangeEnd = isFullSong
      ? availDuration
      : Math.min(availDuration, Number(this.rangeEndInput.value) || availDuration);

    if (rangeEnd <= rangeStart + 1) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Plage audio invalide (au moins 1 seconde requise).';
      return;
    }

    this.analysisBusy = true;
    this.currentWindowProgress = {index: 1, count: 1};
    this.updateBeatThisButtons();
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = 'Préparation audio…';

    try {
      const result = await this.beatThis.analyseWindowed({
        startSec: rangeStart,
        endSec: rangeEnd,
        mode,
        sourceIds: chosenSources.map((s) => s.id),
        backend: this.backendSelect.value || 'wasm',
        extractWindowRef: (wStart, wEnd) => {
          const drumsSlice = drumsSrc ? drumsSrc.extractMono(wStart, wEnd) : null;
          const bassSlice = bassSrc ? bassSrc.extractMono(wStart, wEnd) : null;
          const mixSlice = mixSrc ? mixSrc.extractMono(wStart, wEnd) : null;
          return buildReferenceMix({drumsSlice, bassSlice, mixSlice, mode});
        },
      });

      this.beatGridRaw = result;
      this.gridMultiplier = 1;
      this.gridBeatShift = 0;
      for (const b of this.multButtons) b.classList.toggle('is-active', Number(b.dataset.mult) === 1);
      this.recomputeGridProposal();
    } catch (error) {
      if (error?.name === 'AbortError') {
        this.beatStatusEl.textContent = 'Analyse annulée. La carte précédente est conservée.';
      } else {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = `Erreur Beat This! : ${error?.message || error}. La carte précédente est conservée.`;
      }
    } finally {
      this.analysisBusy = false;
      this.updateBeatThisButtons();
    }
  }

  cancelBeatThisAnalysis() {
    if (!this.analysisBusy) return;
    this.beatThis.cancel();
    this.dtwWorker?.cancel();
  }

  async runDtwAlignment() {
    if (this.analysisBusy) return;
    if (!this.score || !this.api) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Chargez d’abord une tablature Guitar Pro avant d’aligner.';
      return;
    }

    // Run Beat This! first if no beat grid exists yet.
    if (!this.beatGridProposal) {
      await this.runBeatThisAnalysis();
      if (!this.beatGridProposal) return;
    }

    const {sources, other: autoOther, vocals: autoVocals} = this.discoveredSources;
    const drumsSrc = sources.find((s) => s.id === this.drumsSourceSelect.value) ?? null;
    const bassSrc = sources.find((s) => s.id === this.bassSourceSelect.value) ?? null;
    const otherSrc = autoOther ?? null;
    const vocalsSrc = autoVocals ?? null;
    if (!drumsSrc && !bassSrc && !otherSrc && !vocalsSrc) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Sélectionnez au moins un stem Batterie, Basse, Guitare/Other ou Voix pour l’alignement DTW.';
      return;
    }

    const gpBass = this.scoreInfo?.tracks?.find((t) => t.family === 'bass') ?? null;
    const gpDrums = this.scoreInfo?.tracks?.find((t) => t.family === 'drums') ?? null;
    this.playedBars = extractPlayedBars(this.score, this.alphaTab);
    const scoreFeat = extractScoreBarFeatures(this.score, this.playedBars, {
      bassTrackIndex: gpBass?.index ?? null,
      drumsTrackIndex: gpDrums?.index ?? null,
    });
    this.lastScoreFeat = scoreFeat;
    if (!scoreFeat.hasBass && !scoreFeat.hasDrums && !scoreFeat.hasHarmony && !scoreFeat.hasVocals) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'La partition ne contient aucune piste exploitable pour le DTW.';
      return;
    }

    const {rangeStartSec, rangeEndSec, downbeatsSec, beatsSec} = this.beatGridProposal;
    const bassSlice = bassSrc ? bassSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const drumsSlice = drumsSrc ? drumsSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const otherSlice = otherSrc ? otherSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const vocalsSlice = vocalsSrc ? vocalsSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const sampleRate = bassSlice?.sampleRate ?? drumsSlice?.sampleRate ?? otherSlice?.sampleRate ?? vocalsSlice?.sampleRate ?? 44100;
    const offsetSec = bassSlice?.offsetSec ?? drumsSlice?.offsetSec ?? otherSlice?.offsetSec ?? vocalsSlice?.offsetSec ?? rangeStartSec;

    const transfer = [];
    const bassPcm = bassSlice ? Float32Array.from(bassSlice.pcm) : null;
    const drumsPcm = drumsSlice ? Float32Array.from(drumsSlice.pcm) : null;
    const otherPcm = otherSlice ? Float32Array.from(otherSlice.pcm) : null;
    const vocalsPcm = vocalsSlice ? Float32Array.from(vocalsSlice.pcm) : null;
    if (bassPcm) transfer.push(bassPcm.buffer);
    if (drumsPcm) transfer.push(drumsPcm.buffer);
    if (otherPcm) transfer.push(otherPcm.buffer);
    if (vocalsPcm) transfer.push(vocalsPcm.buffer);

    this.analysisBusy = true;
    this.updateBeatThisButtons();
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = vocalsPcm && scoreFeat.hasVocals
      ? 'Alignement DTW (basse + batterie + guitare + voix)…'
      : 'Alignement DTW (basse + batterie + guitare)…';

    try {
      const result = await this.dtwWorker.align({
        bassPcm,
        drumsPcm,
        otherPcm,
        vocalsPcm,
        sampleRate,
        downbeatsSec,
        beatsSec,
        beatsPerBar: this.playedBars?.[0]?.timeSignatureNumerator || 4,
        offsetSec,
        preferEarlyStart: rangeStartSec < 1.0,
        enableJumps: Boolean(this.enableJumpsInput?.checked),
        scoreBars: scoreFeat.bars,
        scoreHasBass: scoreFeat.hasBass,
        scoreHasDrums: scoreFeat.hasDrums,
        scoreHasHarmony: scoreFeat.hasHarmony,
        scoreHasVocals: scoreFeat.hasVocals,
        lockedAnchor: this.lockedAnchors.find((a) => Number.isInteger(a.audioBarIndex)) ?? null,
        lockedAnchors: this.lockedAnchors
          .filter((a) => Number.isInteger(a.audioBarIndex))
          .map(({audioBarIndex, playIndex}) => ({audioBarIndex, playIndex})),
        globalOffsetSec: (Number(this.offsetInput?.value) || 0) / 1000,
      }, transfer);

      if (!result?.valid) {
        throw new Error(result?.error || 'Aucun alignement DTW valide trouvé.');
      }
      this.pushAlignmentSnapshot('Alignement DTW');
      this.dtwResult = result;
      this.renderDtwCandidates();
      this.applyDtwCandidate(0);
      this.markTabDirty();
    } catch (error) {
      if (error?.name === 'AbortError') {
        this.beatStatusEl.textContent = 'Alignement DTW annulé. La carte précédente est conservée.';
      } else {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = `Erreur DTW : ${error?.message || error}. La carte précédente est conservée.`;
      }
    } finally {
      this.analysisBusy = false;
      this.updateBeatThisButtons();
    }
  }

  renderDtwCandidates() {
    if (!this.dtwResult?.candidates?.length) {
      this.dtwControlsEl.hidden = true;
      return;
    }
    this.dtwControlsEl.hidden = false;
    this.dtwCandidateSelect.replaceChildren();
    this.dtwResult.candidates.forEach((cand, idx) => {
      const occTag = cand.startOccurence > 0 ? ` (rep. ${cand.startOccurence + 1})` : '';
      const pct = Math.round(cand.quality * 100);
      const firstSec = (cand.syncPoints?.[0]?.millisecondOffset ?? 0) / 1000;
      const timeTag = firstSec >= 1 ? ` · ${Math.floor(firstSec / 60)}:${String(Math.floor(firstSec % 60)).padStart(2, '0')}` : '';
      this.dtwCandidateSelect.append(
        el('option', {value: String(idx)}, `#${cand.rank} : mes. ${cand.startBar}${occTag} → ${cand.endBar}${timeTag} (${pct} %)`),
      );
    });
  }

  applyExactLockedAnchors(baseSyncPoints) {
    const base = Array.isArray(baseSyncPoints) ? baseSyncPoints : [];
    const exacts = (this.lockedAnchors || []).filter((a) => a?.exact && Number.isFinite(a.timeSec));
    if (!exacts.length || !base.length) return base;
    let merged = base;
    for (const a of exacts) {
      const occ = a.occ ?? 0;
      const cleaned = merged.filter((pt) => !(pt.barIndex === a.barIndex && (pt.barOccurence ?? 0) === occ));
      const exactPt = {
        barIndex: a.barIndex,
        barPosition: 0,
        barOccurence: occ,
        millisecondOffset: Math.round(a.timeSec * 1000),
      };
      merged = mergeSectionSyncPoints(cleaned, [exactPt], this.playedBars);
    }
    return merged;
  }

  applyDtwCandidate(index) {
    const cand = this.dtwResult?.candidates?.[index];
    if (!cand || !this.score || !this.api) return;
    this.selectedCandidateIndex = index;
    this.savedBaseSyncPoints = null;
    this.dtwCandidateSelect.value = String(index);

    const finalSyncPoints = this.applyExactLockedAnchors(cand.syncPoints);
    this.sync.applySyncPoints(this.score, finalSyncPoints);
    this.activeSyncPoints = finalSyncPoints;
    this.syncApplied = true;

    const pct = Math.round(cand.quality * 100);
    const ambig = this.dtwResult.ambiguous ? ' · ⚠ groove ambigu' : '';
    const used = [
      this.dtwResult.usedBass && 'basse',
      this.dtwResult.usedDrums && 'batterie',
      this.dtwResult.usedHarmony && 'guitare/other',
      this.dtwResult.usedVocals && 'voix',
    ].filter(Boolean).join('+');
    const lockTag = this.lockedAnchors.length > 1
      ? ` · ${this.lockedAnchors.length} points verrouillés`
      : (this.lockedAnchor ? ' · verrouillé' : '');
    const phaseShift = this.dtwResult.selectedBeatShift || 0;
    const phaseTag = phaseShift > 0 ? ` · phase +${phaseShift} tps` : '';
    const semiShift = this.dtwResult.detectedSemitoneShift || 0;
    const tuneTag = semiShift !== 0 ? ` · accordage ${semiShift > 0 ? '+' : ''}${semiShift} ½-ton` : '';
    const jumpCount = cand.jumps?.length || 0;
    const jumpDetail = jumpCount > 0
      ? ` (${cand.jumps.map((jp) => `mes. ${jp.fromBar}→${jp.toBar}`).join(', ')})`
      : '';
    const jumpTag = jumpCount > 0 ? ` · ${jumpCount} saut${jumpCount > 1 ? 's' : ''}${jumpDetail}` : '';
    const firstSec = (cand.syncPoints?.[0]?.millisecondOffset ?? 0) / 1000;
    const preIntroTag = firstSec >= 3.0 && cand.startBar > 1
      ? ` · début audio ${Math.floor(firstSec / 60)}:${String(Math.floor(firstSec % 60)).padStart(2, '0')}`
      : '';
    this.dtwSummaryEl.textContent = `DTW (${used}) : mes. ${cand.startBar}–${cand.endBar} · qual. ${pct} %${tuneTag}${phaseTag}${jumpTag}${preIntroTag}${ambig}${lockTag}`;
    this.setStatusBadge(
      preIntroTag
        ? `Aligné · ${pct} % · mes. ${cand.startBar}–${cand.endBar} (${Math.floor(firstSec / 60)}:${String(Math.floor(firstSec % 60)).padStart(2, '0')})`
        : `Aligné · ${pct} % · mes. ${cand.startBar}–${cand.endBar}`,
      cand.quality,
    );
    this.renderConfidenceStrip(cand.barQuality || []);
    this.beatStatusEl.classList.remove('is-error');
    const ms = Math.round(this.dtwResult.timing?.totalMs ?? 0);
    this.beatStatusEl.textContent = `Alignement appliqué (${cand.syncPoints.length} points temps/mesures, ${ms} ms).`;

    const scoreDurSec = (this.playedBars ?? []).reduce((acc, b) => acc + (b.expectedDurationSec || 0), 0);
    const audioDurSec = Math.max(
      this.player?.duration ?? 0,
      this.beatGridProposal?.rangeEndSec ?? 0,
    );
    const warnings = diagnoseAlignmentWarnings({
      candidate: cand,
      dtwResult: this.dtwResult,
      audioDurationSec: audioDurSec,
      scoreDurationSec: scoreDurSec,
      rangeStartSec: this.beatGridProposal?.rangeStartSec ?? 0,
      scoreHasBass: this.lastScoreFeat?.hasBass ?? true,
      scoreHasDrums: this.lastScoreFeat?.hasDrums ?? true,
    });
    this.renderAlignmentWarnings(warnings);
    this.markTabDirty();
  }

  renderAlignmentWarnings(warnings = []) {
    if (!this.warningBanner || !this.warningListEl) return;
    if (!warnings.length) {
      this.warningBanner.hidden = true;
      this.warningListEl.replaceChildren();
      return;
    }
    const hasSevere = warnings.some((w) => w.severity === 'warning');
    this.warningBanner.classList.toggle('is-severe', hasSevere);
    this.warningBanner.classList.toggle('is-info', !hasSevere);
    this.warningListEl.replaceChildren(
      ...warnings.map((w) => el('p', {className: `tab-align-warning-item is-${w.severity}`},
        `${w.severity === 'warning' ? '⚠ ' : 'ℹ '}${w.message}`,
      )),
    );
    this.warningBanner.hidden = false;
  }

  setStatusBadge(text, quality = null) {
    if (!this.statusBadge) return;
    this.lastStatusQuality = Number.isFinite(quality) ? quality : null;
    this.statusBadge.textContent = text;
    this.statusBadge.classList.remove('is-good', 'is-warn', 'is-bad');
    if (Number.isFinite(quality)) {
      if (quality >= 0.70) this.statusBadge.classList.add('is-good');
      else if (quality >= 0.52) this.statusBadge.classList.add('is-warn');
      else this.statusBadge.classList.add('is-bad');
    }
  }

  renderConfidenceStrip(barQuality = []) {
    if (!this.confidenceStripEl || !this.confidenceTrackEl) return;
    this.lastBarQuality = Array.isArray(barQuality) ? [...barQuality] : [];
    const summary = summarizeReliableSegments(barQuality);
    this.bestGreenSegment = summary.bestSegment;
    this.confidenceBars = summary.bars;
    if (!summary.bars.length) {
      this.confidenceStripEl.hidden = true;
      this.confidenceTrackEl.replaceChildren();
      if (this.confidencePlayheadEl) this.confidencePlayheadEl.hidden = true;
      if (this.loopGreenBtn) this.loopGreenBtn.hidden = true;
      return;
    }

    const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
    const goodPct = Math.round(summary.goodRatio * 100);
    if (summary.bestSegment) {
      const seg = summary.bestSegment;
      this.confidenceLabelEl.textContent = `Zone fiable : mes. ${seg.startBar}–${seg.endBar} (${fmt(seg.startSec)}→${fmt(seg.endSec)}) · ${goodPct} % vert`;
      this.loopGreenBtn.hidden = false;
    } else {
      this.confidenceLabelEl.textContent = `Qualité par mesure · ${goodPct} % vert`;
      this.loopGreenBtn.hidden = true;
    }

    this.confidenceTrackEl.replaceChildren(
      ...summary.bars.map((bar) => {
        const occTag = bar.barOccurence > 0 ? ` (occ. ${bar.barOccurence + 1})` : '';
        const btn = el('button', {
          type: 'button',
          className: `tab-align-conf-seg is-${bar.tier}`,
          title: `Mesure ${bar.barNumber}${occTag} · ${fmt(bar.audioSec)} · qualité ${Math.round(bar.quality * 100)} % (cliquer pour aller à cette mesure)`,
          ariaLabel: `Mesure ${bar.barNumber}, qualité ${Math.round(bar.quality * 100)} pour cent`,
        });
        btn.onclick = () => {
          if (!this.player) return;
          this.player.seek(bar.audioSec);
          this.sync?.pushCurrentPosition({force: true});
        };
        return btn;
      }),
      this.confidencePlayheadEl,
    );
    this.confidenceStripEl.hidden = false;
    this.updateConfidencePlayhead(this.player?.position || 0);
  }

  updateConfidencePlayhead(sec) {
    if (!this.confidencePlayheadEl || !this.confidenceBars.length || !Number.isFinite(sec)) return;
    const bars = this.confidenceBars;
    const n = bars.length;
    let pct = 0;
    if (sec <= bars[0].audioSec) {
      pct = 0;
    } else if (sec >= bars[n - 1].endSec) {
      pct = 100;
    } else {
      for (let i = 0; i < n; i++) {
        const b = bars[i];
        const nextStart = i + 1 < n ? bars[i + 1].audioSec : b.endSec;
        if (sec <= nextStart || i === n - 1) {
          const span = Math.max(0.05, nextStart - b.audioSec);
          const frac = Math.max(0, Math.min(1, (sec - b.audioSec) / span));
          pct = ((i + frac) / n) * 100;
          break;
        }
      }
    }
    this.confidencePlayheadEl.style.left = `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`;
    this.confidencePlayheadEl.hidden = false;
  }

  renderScoreSections() {
    if (!this.sectionsBarEl || !this.sectionSelect || !this.sectionPillsEl) return;
    if (!this.score) {
      this.scoreSections = [];
      this.sectionsBarEl.hidden = true;
      this.sectionSelect.replaceChildren();
      this.sectionPillsEl.replaceChildren();
      return;
    }
    if (!this.playedBars?.length) {
      try { this.playedBars = extractPlayedBars(this.score, this.alphaTab); } catch { this.playedBars = []; }
    }
    const gpSections = extractScoreSections(this.score, this.playedBars);
    const combined = [...gpSections, ...this.customSections]
      .sort((a, b) => (a.startPlayIndex - b.startPlayIndex) || (a.endPlayIndex - b.endPlayIndex))
      .map((sec, idx) => ({...sec, index: idx}));
    this.scoreSections = combined;

    if (!this.scoreSections.length) {
      this.sectionSelect.hidden = true;
      this.syncSectionBtn.hidden = true;
      this.sectionPillsEl.replaceChildren(
        el('span', {className: 'tab-align-sections-empty'}, 'Sélectionnez des mesures dans la tablature (glisser-déposer) puis cliquez « + Zone »'),
      );
      this.sectionsBarEl.hidden = false;
      return;
    }

    this.sectionSelect.hidden = false;
    this.syncSectionBtn.hidden = false;
    this.selectedSectionIndex = Math.max(0, Math.min(this.selectedSectionIndex, this.scoreSections.length - 1));
    this.sectionSelect.replaceChildren(
      ...this.scoreSections.map((sec) =>
        el('option', {value: String(sec.index), selected: sec.index === this.selectedSectionIndex},
          `${sec.label} (m. ${sec.startBar}–${sec.endBar})`),
      ),
    );
    this.sectionPillsEl.replaceChildren(
      ...this.scoreSections.map((sec) => {
        const stat = this.syncedZoneStats.get(`${sec.startPlayIndex}:${sec.endPlayIndex}`);
        const dotClass = stat
          ? (stat.quality >= 0.65 ? 'is-synced-good' : 'is-synced-warn')
          : '';
        const dot = dotClass ? el('i', {className: `tab-align-zone-dot ${dotClass}`, ariaHidden: 'true'}) : null;
        const removeBtn = sec.custom
          ? el('span', {
            className: 'tab-align-zone-del',
            role: 'button',
            tabIndex: 0,
            title: `Supprimer la zone « ${sec.label} »`,
            ariaLabel: `Supprimer la zone ${sec.label}`,
          }, '×')
          : null;
        if (removeBtn) {
          removeBtn.onclick = (ev) => {
            ev.stopPropagation();
            this.deleteCustomZone(sec);
          };
        }
        const btn = el('button', {
          type: 'button',
          className: `tab-align-section-pill${sec.index === this.selectedSectionIndex ? ' is-active' : ''}${sec.custom ? ' is-custom' : ''}`,
          dataset: {sectionIndex: String(sec.index)},
          title: `${sec.label} · mesures ${sec.startBar} à ${sec.endBar} (${sec.barCount} mes.)${stat ? ` · sync ${Math.round(stat.quality * 100)} %` : ''} — cliquer pour y aller`,
        }, dot, sec.label, removeBtn);
        btn.onclick = () => this.jumpToSection(sec);
        return btn;
      }),
    );
    this.sectionsBarEl.hidden = false;
  }

  createCustomZoneFromSelection() {
    if (!this.score) return;
    if (!this.playedBars?.length) {
      try { this.playedBars = extractPlayedBars(this.score, this.alphaTab); } catch { this.playedBars = []; }
    }
    let draft = this.lastTabSelection;
    if (!draft) {
      const rangeStr = globalThis.prompt?.('Aucune sélection dans la tablature.\nEntrez les mesures (ex. 90-105) :', '1-8');
      if (!rangeStr) return;
      const m = String(rangeStr).trim().match(/^(\d+)\s*[-–:]\s*(\d+)$/u);
      if (!m) {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = 'Format attendu : début-fin (ex. 90-105).';
        return;
      }
      const bStart = Math.max(1, Number(m[1]));
      const bEnd = Math.max(bStart, Number(m[2]));
      const startIdx = this.playedBars.findIndex((b) => b.barIndex + 1 >= bStart);
      let endIdx = -1;
      for (let i = Math.max(0, startIdx); i < this.playedBars.length; i++) {
        if (this.playedBars[i].barIndex + 1 <= bEnd) endIdx = i;
      }
      if (startIdx < 0 || endIdx < startIdx) {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = `Mesures ${bStart}–${bEnd} introuvables dans cette partition.`;
        return;
      }
      const first = this.playedBars[startIdx];
      const last = this.playedBars[endIdx];
      draft = {
        startBar: first.barIndex + 1,
        endBar: last.barIndex + 1,
        barCount: endIdx - startIdx + 1,
        startPlayIndex: first.playIndex ?? startIdx,
        endPlayIndex: last.playIndex ?? endIdx,
        startBarIndex: first.barIndex,
        startBarOccurence: first.barOccurence ?? 0,
        startTick: first.startTick ?? 0,
        endTick: (last.startTick ?? 0) + (last.durationTicks ?? 3840),
        custom: true,
      };
    }

    const defaultName = `Zone (m. ${draft.startBar}–${draft.endBar})`;
    const chosenName = globalThis.prompt?.(`Nom de la zone (mesures ${draft.startBar}–${draft.endBar}) :`, defaultName);
    if (chosenName === null) return;
    const label = String(chosenName).trim() || defaultName;
    this.pushAlignmentSnapshot(`Création zone « ${label} »`);
    const zone = {...draft, label, rawLabel: label, custom: true};
    this.customSections.push(zone);
    this.lastTabSelection = null;
    if (this.addZoneBtn) this.addZoneBtn.textContent = '+ Zone';
    this.renderScoreSections();
    const addedIdx = this.scoreSections.findIndex((s) => s.custom && s.label === label && s.startPlayIndex === zone.startPlayIndex);
    if (addedIdx >= 0) this.setSelectedSectionUI(addedIdx);
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Zone « ${label} » créée (mes. ${zone.startBar}–${zone.endBar}). Posez éventuellement A/B puis cliquez sur « Sync cette zone ».`;
    this.markTabDirty();
  }

  getActiveSyncPointsForMapping() {
    if (this.activeSyncPoints?.length) return this.activeSyncPoints;
    if (typeof this.score?.exportFlatSyncPoints === 'function') {
      try { return this.score.exportFlatSyncPoints() || []; } catch { return []; }
    }
    return [];
  }

  setSelectedSectionUI(index) {
    this.selectedSectionIndex = index;
    if (this.sectionSelect) this.sectionSelect.value = String(index);
    if (this.sectionPillsEl) {
      for (const pill of this.sectionPillsEl.children) {
        pill.classList.toggle('is-active', Number(pill.dataset.sectionIndex) === index);
      }
    }
  }

  jumpToSection(sec) {
    if (!sec || !this.player || !this.score) return;
    this.setSelectedSectionUI(sec.index);
    if (!this.playedBars?.length) {
      try { this.playedBars = extractPlayedBars(this.score, this.alphaTab); } catch {}
    }
    const syncPoints = this.getActiveSyncPointsForMapping();
    let audioSec = null;
    if (syncPoints.length) {
      audioSec = tickToAudioSec(sec.startTick, this.playedBars, syncPoints, {
        fallbackBpm: this.scoreInfo?.tempo || 120,
      });
    } else if (this.playedBars?.length) {
      // Before alignment, sum expected GP bar durations (respecting tempo changes & repeats)
      // so the jump lands on the exact bar in alphaTab and the corresponding estimated audio time.
      let sum = 0;
      const limit = Math.min(sec.startPlayIndex ?? 0, this.playedBars.length);
      for (let i = 0; i < limit; i++) sum += Number(this.playedBars[i].expectedDurationSec) || 0;
      audioSec = sum;
    } else {
      audioSec = tickToAudioSec(sec.startTick, [], [], {fallbackBpm: this.scoreInfo?.tempo || 120});
    }
    if (audioSec === null) return;
    const clamped = Math.max(0, Math.min(this.player.duration || Infinity, audioSec));
    this.player.seek(clamped);
    this.sync?.pushCurrentPosition({force: true});
    this.updateClockReadout(clamped);
    this.updateConfidencePlayhead(clamped);
    this._pendingPausedScroll = true;
    this.schedulePausedCursorScroll(clamped);
  }

  updateActiveSectionHighlight(sec) {
    if (!this.scoreSections.length || !Number.isFinite(sec)) return;
    const syncPoints = this.getActiveSyncPointsForMapping();
    if (!syncPoints.length) return;
    const fallbackBpm = this.scoreInfo?.tempo || 120;
    let activeIdx = -1;
    for (const s of this.scoreSections) {
      const tStart = tickToAudioSec(s.startTick, this.playedBars, syncPoints, {fallbackBpm});
      const tEnd = tickToAudioSec(s.endTick, this.playedBars, syncPoints, {fallbackBpm});
      if (tStart !== null && tEnd !== null && sec >= tStart - 0.15 && sec < tEnd) {
        activeIdx = s.index;
        break;
      }
    }
    if (activeIdx >= 0 && activeIdx !== this.selectedSectionIndex) {
      this.setSelectedSectionUI(activeIdx);
    }
  }

  async runSyncSection(sec) {
    if (!sec || this.analysisBusy) return;
    if (!this.score || !this.api) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Chargez d’abord une tablature Guitar Pro.';
      return;
    }
    this.setSelectedSectionUI(sec.index);
    this.refreshAudioSources();
    if (this.modelStatus === 'unknown') await this.checkBeatThisModelStatus();
    if (this.modelStatus === 'missing') {
      this.setAlignmentDrawerOpen(true);
      this.beatStatusEl.textContent = 'Téléchargement du modèle Beat This!…';
      await this.installBeatThisModel();
      if (this.modelStatus !== 'installed') return;
    }

    // If user explicitly enabled a Studio A/B loop, search inside A/B; otherwise search the whole song!
    const loop = this.player?.loop;
    const useLoop = Boolean(loop?.enabled && loop.end > loop.start + 1);
    const needNewGrid = !this.beatGridProposal
      || (useLoop && (Math.abs((this.beatGridProposal.rangeStartSec ?? 0) - loop.start) > 0.5
        || Math.abs((this.beatGridProposal.rangeEndSec ?? 0) - loop.end) > 0.5));
    if (needNewGrid) {
      if (useLoop) {
        this.applyLoopToRange();
      } else if (this.rangeScopeSelect) {
        this.rangeScopeSelect.value = 'full';
        this.rangeStartInput.disabled = true;
        this.rangeEndInput.disabled = true;
      }
      await this.runBeatThisAnalysis();
      if (!this.beatGridProposal) return;
    }

    const {sources, other: autoOther, vocals: autoVocals} = this.discoveredSources;
    const drumsSrc = sources.find((s) => s.id === this.drumsSourceSelect.value) ?? null;
    const bassSrc = sources.find((s) => s.id === this.bassSourceSelect.value) ?? null;
    const otherSrc = autoOther ?? null;
    const vocalsSrc = autoVocals ?? null;
    if (!drumsSrc && !bassSrc && !otherSrc && !vocalsSrc) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Aucune piste audio exploitable pour synchroniser cette zone.';
      return;
    }

    const gpBass = this.scoreInfo?.tracks?.find((t) => t.family === 'bass') ?? null;
    const gpDrums = this.scoreInfo?.tracks?.find((t) => t.family === 'drums') ?? null;
    this.playedBars = extractPlayedBars(this.score, this.alphaTab);
    const fullScoreFeat = extractScoreBarFeatures(this.score, this.playedBars, {
      bassTrackIndex: gpBass?.index ?? null,
      drumsTrackIndex: gpDrums?.index ?? null,
    });
    const sectionBars = fullScoreFeat.bars.slice(sec.startPlayIndex, sec.endPlayIndex + 1);
    if (sectionBars.length < 2) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = `La zone « ${sec.label} » est trop courte (${sectionBars.length} mesure) pour une synchronisation isolée.`;
      return;
    }

    const {rangeStartSec, rangeEndSec, downbeatsSec, beatsSec} = this.beatGridProposal;
    const bassSlice = bassSrc ? bassSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const drumsSlice = drumsSrc ? drumsSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const otherSlice = otherSrc ? otherSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const vocalsSlice = vocalsSrc ? vocalsSrc.extractMono(rangeStartSec, rangeEndSec) : null;
    const sampleRate = bassSlice?.sampleRate ?? drumsSlice?.sampleRate ?? otherSlice?.sampleRate ?? vocalsSlice?.sampleRate ?? 44100;
    const offsetSec = bassSlice?.offsetSec ?? drumsSlice?.offsetSec ?? otherSlice?.offsetSec ?? vocalsSlice?.offsetSec ?? rangeStartSec;

    const transfer = [];
    const bassPcm = bassSlice ? Float32Array.from(bassSlice.pcm) : null;
    const drumsPcm = drumsSlice ? Float32Array.from(drumsSlice.pcm) : null;
    const otherPcm = otherSlice ? Float32Array.from(otherSlice.pcm) : null;
    const vocalsPcm = vocalsSlice ? Float32Array.from(vocalsSlice.pcm) : null;
    if (bassPcm) transfer.push(bassPcm.buffer);
    if (drumsPcm) transfer.push(drumsPcm.buffer);
    if (otherPcm) transfer.push(otherPcm.buffer);
    if (vocalsPcm) transfer.push(vocalsPcm.buffer);

    this.analysisBusy = true;
    this.updateBeatThisButtons();
    this.beatStatusEl.classList.remove('is-error');
    const searchMsg = `Recherche et synchronisation de la zone « ${sec.label} » (mes. ${sec.startBar}–${sec.endBar})…`;
    this.beatStatusEl.textContent = searchMsg;
    if (this.liveProgressText) this.liveProgressText.textContent = searchMsg;

    try {
      const result = await this.dtwWorker.align({
        bassPcm,
        drumsPcm,
        otherPcm,
        vocalsPcm,
        sampleRate,
        downbeatsSec,
        beatsSec,
        beatsPerBar: sectionBars[0]?.timeSignatureNumerator || 4,
        offsetSec,
        preferEarlyStart: false,
        allowAudioSubsequenceStart: true,
        fullScoreBars: fullScoreFeat.bars,
        enableJumps: false,
        scoreBars: sectionBars,
        scoreHasBass: fullScoreFeat.hasBass,
        scoreHasDrums: fullScoreFeat.hasDrums,
        scoreHasHarmony: fullScoreFeat.hasHarmony,
        scoreHasVocals: fullScoreFeat.hasVocals,
        lockedAnchor: null,
        globalOffsetSec: (Number(this.offsetInput?.value) || 0) / 1000,
      }, transfer);

      if (!result?.valid) {
        throw new Error(result?.error || `Impossible de localiser la zone « ${sec.label} » dans l’audio.`);
      }
      this.pushAlignmentSnapshot(`Sync zone « ${sec.label} »`);
      const prevSyncPoints = this.syncApplied && this.activeSyncPoints?.length ? [...this.activeSyncPoints] : [];
      this.dtwResult = result;
      this.renderDtwCandidates();
      this.applyDtwCandidate(0);

      // Multi-zone merge: preserve already-synced zones outside this section's range!
      const cand = result.candidates?.[0];
      const pts = cand?.syncPoints ?? [];
      const mergedSyncPoints = prevSyncPoints.length
        ? mergeSectionSyncPoints(prevSyncPoints, pts, this.playedBars)
        : pts;
      const mergedCount = mergedSyncPoints.length > pts.length;
      if (mergedCount) {
        this.sync.applySyncPoints(this.score, mergedSyncPoints);
        this.activeSyncPoints = mergedSyncPoints;
      }
      this.syncedZoneStats.set(`${sec.startPlayIndex}:${sec.endPlayIndex}`, {quality: cand?.quality ?? 0});
      this.renderScoreSections();
      this.markTabDirty();

      // Loop & seek directly onto the matched section so the user can immediately listen & verify!
      if (pts.length >= 2 && this.player) {
        const startSec = Math.max(0, (pts[0].millisecondOffset ?? 0) / 1000);
        const lastBarDur = (pts[pts.length - 1].millisecondOffset - pts[Math.max(0, pts.length - 2)].millisecondOffset) / 1000;
        const endSec = Math.min(this.player.duration || Infinity, (pts[pts.length - 1].millisecondOffset ?? 0) / 1000 + Math.max(0.5, lastBarDur));
        if (endSec > startSec + 0.5) {
          if (typeof this.workspace?.setLoop === 'function') {
            this.workspace.setLoop({enabled: true, start: startSec, end: endSec});
          } else if (typeof this.player.setLoop === 'function') {
            this.player.setLoop({enabled: true, start: startSec, end: endSec});
          }
        }
        this.player.seek(startSec);
        this.sync?.pushCurrentPosition({force: true});
        this.schedulePausedCursorScroll(startSec);
        const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
        const pct = Math.round((cand.quality || 0) * 100);
        const mergeNote = mergedCount ? ' (fusionnée)' : '';
        this.setStatusBadge(`Zone « ${sec.label} » · ${pct} % (${fmt(startSec)}→${fmt(endSec)})`, cand.quality);
        this.beatStatusEl.textContent = `Zone « ${sec.label} » synchronisée${mergeNote} (mes. ${sec.startBar}–${sec.endBar} → ${fmt(startSec)}–${fmt(endSec)}, qual. ${pct} %).`;
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        this.beatStatusEl.textContent = 'Synchronisation de zone annulée.';
      } else {
        this.beatStatusEl.classList.add('is-error');
        this.beatStatusEl.textContent = `Erreur sync zone : ${error?.message || error}`;
      }
    } finally {
      this.analysisBusy = false;
      this.updateBeatThisButtons();
    }
  }

  applyBestGreenLoop() {
    const seg = this.bestGreenSegment;
    if (!seg || !this.player) return;
    const start = Math.max(0, seg.startSec);
    const end = Math.max(start + 0.5, seg.endSec);
    if (typeof this.workspace?.setLoop === 'function') {
      this.workspace.setLoop({enabled: true, start, end});
    } else if (typeof this.player?.setLoop === 'function') {
      this.player.setLoop({enabled: true, start, end});
    }
    this.player.seek(start);
    this.sync?.pushCurrentPosition({force: true});
    const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Boucle A/B calée sur la zone fiable (mes. ${seg.startBar}–${seg.endBar}, ${fmt(start)} → ${fmt(end)}).`;
  }

  async runAlignOnStudioLoop() {
    const loop = this.player?.loop;
    if (!loop || !(loop.end > loop.start + 1.0)) {
      this.renderAlignmentWarnings([{
        code: 'no-ab-loop',
        severity: 'info',
        message: 'Tracez d’abord une boucle A/B sur la règle temporelle de Studio (en haut des pistes audio) pour délimiter la section à aligner, puis cliquez sur « Aligner A/B ».',
      }]);
      return;
    }
    if (!this.score) {
      this.showError('Chargez d’abord un fichier Guitar Pro avant d’aligner.');
      return;
    }
    this.rangeScopeSelect.value = 'custom';
    this.rangeStartInput.disabled = false;
    this.rangeEndInput.disabled = false;
    this.rangeStartInput.value = String(Number(loop.start.toFixed(2)));
    this.rangeEndInput.value = String(Number(loop.end.toFixed(2)));
    await this.runAutoAlign({keepCustomScope: true});
  }

  exportAlignmentJson() {
    if (!this.activeSyncPoints?.length) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = 'Aucun alignement calculé à exporter.';
      return;
    }
    const payload = serializeAlignmentMap({
      project: this.workspace?.project ?? null,
      scoreInfo: this.scoreInfo,
      selectedTrackIndices: [...this.selectedTrackIndices],
      beatGridRaw: this.beatGridRaw,
      dtwResult: this.dtwResult,
      candidateIndex: this.selectedCandidateIndex,
      syncPoints: this.activeSyncPoints,
      corrections: {
        globalOffsetMs: this.globalOffsetMs,
        lockedAnchor: this.lockedAnchor,
      },
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(this.scoreInfo?.fileName || 'tab-alignment').replace(/\.[^.]+$/u, '')}.align.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Alignement exporté (${this.activeSyncPoints.length} points).`;
  }

  async importAlignmentJson(file) {
    if (!this.score || !this.api) {
      this.showError('Chargez d’abord la partition Guitar Pro avant d’importer un fichier d’alignement JSON.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = deserializeAlignmentMap(text, {expectedScoreSha256: this.scoreInfo?.sha256 || ''});
      if (!parsed.valid) {
        this.showError(parsed.error);
        return;
      }
      this.showError('');
      this.sync.applySyncPoints(this.score, parsed.syncPoints);
      this.activeSyncPoints = parsed.syncPoints;
      this.syncApplied = true;
      this.statusBadge.textContent = `Aligné (JSON · ${parsed.syncPoints.length} pts)`;
      this.beatStatusEl.classList.remove('is-error');
      this.beatStatusEl.textContent = `Alignement JSON importé (${parsed.syncPoints.length} points vérifiés).`;
      this.markTabDirty();
    } catch (error) {
      this.showError(`Échec de l’import JSON : ${error?.message || error}`);
    }
  }

  async applyLockedAnchor() {
    if (!this.score || !this.api || this.analysisBusy) return;
    if (!this.playedBars?.length) {
      try { this.playedBars = extractPlayedBars(this.score, this.alphaTab); } catch {}
    }
    const barNum = Math.max(1, Math.round(Number(this.lockBarInput.value) || 1));
    const occ = Math.max(0, Math.round(Number(this.lockOccInput.value) || 0));
    const parsedTime = parseTimecodeSec(this.lockTimeInput.value);
    const timeSec = Number.isFinite(parsedTime) ? Math.max(0, parsedTime) : 0;

    const playEntry = this.playedBars.find((b) => b.barIndex === barNum - 1 && b.barOccurence === occ)
      ?? this.playedBars.find((b) => b.barIndex === barNum - 1);
    if (!playEntry) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = `Mesure GP ${barNum} (occ. ${occ}) introuvable dans la partition.`;
      return;
    }

    // Fast path on a reopened saved project (alignment already loaded, Beat This! not in RAM):
    // apply the exact anchor directly on top of the saved syncPoints without re-running Beat This!
    if (!this.beatGridProposal && this.activeSyncPoints?.length) {
      if (!this.savedBaseSyncPoints) {
        this.savedBaseSyncPoints = this.activeSyncPoints.map((p) => ({...p}));
      }
      this.pushAlignmentSnapshot(`Recalage mes. ${barNum}`);
      const nextAnchor = {
        barNum,
        occ,
        barIndex: playEntry.barIndex,
        timeSec,
        audioBarIndex: null,
        playIndex: playEntry.playIndex,
        exact: true,
      };
      this.lockedAnchors = [
        ...this.lockedAnchors.filter((a) => a.playIndex !== playEntry.playIndex),
        nextAnchor,
      ].sort((a, b) => a.playIndex - b.playIndex);
      this.lockedAnchor = this.lockedAnchors[0] ?? null;
      this.renderLockedAnchorsList();
      const merged = this.applyExactLockedAnchors(this.savedBaseSyncPoints);
      this.sync.applySyncPoints(this.score, merged);
      this.activeSyncPoints = merged;
      this.syncApplied = true;
      this.beatStatusEl.classList.remove('is-error');
      this.beatStatusEl.textContent = `Point recalé instantanément : mesure ${barNum} → ${formatSeconds(timeSec)}.`;
      this.sync?.pushCurrentPosition({force: true});
      this.markTabDirty();
      return;
    }

    // If no alignment and no Beat This! grid exist yet, run Beat This! first.
    if (!this.beatGridProposal) {
      this.refreshAudioSources();
      if (this.modelStatus === 'unknown') await this.checkBeatThisModelStatus();
      if (this.modelStatus === 'missing') {
        this.beatStatusEl.textContent = 'Téléchargement du modèle Beat This!…';
        await this.installBeatThisModel();
        if (this.modelStatus !== 'installed') return;
      }
      await this.runBeatThisAnalysis();
      if (!this.beatGridProposal) return;
    }

    const downbeats = this.beatGridProposal.downbeatsSec;
    // audioBars[i] spans [downbeats[i], downbeats[i + 1]], so valid DTW audioBarIndex is 0..downbeats.length - 2.
    const maxAudioBarIdx = downbeats.length >= 2 ? downbeats.length - 2 : 0;
    let bestAudioIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i <= maxAudioBarIdx && i < downbeats.length; i++) {
      const d = Math.abs(downbeats[i] - timeSec);
      if (d < bestDist) { bestDist = d; bestAudioIdx = i; }
    }

    const isTail = !downbeats.length || timeSec > downbeats[maxAudioBarIdx] + 0.4;
    const isExact = isTail || bestDist > 0.35;

    this.pushAlignmentSnapshot(`Recalage mes. ${barNum}`);
    const nextAnchor = {
      barNum,
      occ,
      barIndex: playEntry.barIndex,
      timeSec,
      audioBarIndex: isTail ? null : bestAudioIdx,
      playIndex: playEntry.playIndex,
      exact: isExact,
    };
    // Replace any existing anchor on the same measure (or same audio bar for grid anchors), keep sorted by playIndex.
    this.lockedAnchors = [
      ...this.lockedAnchors.filter((a) => (
        a.playIndex !== playEntry.playIndex
        && (isTail || a.audioBarIndex !== bestAudioIdx)
      )),
      nextAnchor,
    ].sort((a, b) => a.playIndex - b.playIndex);
    this.lockedAnchor = this.lockedAnchors[0] ?? null;
    this.renderLockedAnchorsList();

    // Tail point past Beat This!'s last audio bar (e.g. live rubato cadenza / final chord during applause):
    // apply directly on top of the current alignment without snapping back to Beat This!'s last downbeat.
    if (isTail && this.activeSyncPoints?.length) {
      const basePts = this.dtwResult?.candidates?.[this.selectedCandidateIndex]?.syncPoints ?? this.activeSyncPoints;
      const merged = this.applyExactLockedAnchors(basePts);
      this.sync.applySyncPoints(this.score, merged);
      this.activeSyncPoints = merged;
      this.syncApplied = true;
      this.beatStatusEl.classList.remove('is-error');
      this.beatStatusEl.textContent = `Point verrouillé : mesure ${barNum} → ${formatSeconds(timeSec)} (hors grille Beat This!).`;
      this.sync?.pushCurrentPosition({force: true});
      this.markTabDirty();
      return;
    }

    if (!this.dtwResult) {
      await this.runDtwAlignment();
      return;
    }
    const dtwLocks = this.lockedAnchors
      .filter((a) => Number.isInteger(a.audioBarIndex))
      .map(({audioBarIndex, playIndex}) => ({audioBarIndex, playIndex}));
    try {
      const result = await this.dtwWorker.realign({
        lockedAnchor: dtwLocks[0] ?? null,
        lockedAnchors: dtwLocks,
        globalOffsetSec: (Number(this.offsetInput?.value) || 0) / 1000,
      });
      if (!result?.valid) throw new Error(result?.error || 'Recalcul impossible avec ces points verrouillés.');
      this.dtwResult = result;
      this.renderDtwCandidates();
      this.applyDtwCandidate(0);
      this.sync?.pushCurrentPosition({force: true});
      this.markTabDirty();
    } catch (error) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = `Erreur verrou : ${error?.message || error}`;
    }
  }

  renderLockedAnchorsList() {
    if (!this.lockedAnchorsListEl) return;
    if (!this.lockedAnchors.length) {
      this.lockedAnchorsListEl.hidden = true;
      this.lockedAnchorsListEl.replaceChildren();
      return;
    }
    this.lockedAnchorsListEl.replaceChildren(
      el('span', {className: 'tab-align-sublabel'}, 'Points verrouillés :'),
      ...this.lockedAnchors.map((a) => {
        const del = el('span', {
          className: 'tab-align-zone-del',
          role: 'button',
          tabIndex: 0,
          title: `Retirer le verrou sur la mesure ${a.barNum}`,
        }, '×');
        del.onclick = (ev) => {
          ev.stopPropagation();
          void this.removeLockedAnchor(a.playIndex);
        };
        return el('span', {className: 'tab-align-section-pill is-active'},
          `Mes. ${a.barNum} · ${formatSeconds(a.timeSec)}`,
          del,
        );
      }),
    );
    this.lockedAnchorsListEl.hidden = false;
  }

  async removeLockedAnchor(playIndex) {
    this.pushAlignmentSnapshot('Retrait point verrouillé');
    this.lockedAnchors = this.lockedAnchors.filter((a) => a.playIndex !== playIndex);
    this.lockedAnchor = this.lockedAnchors[0] ?? null;
    this.renderLockedAnchorsList();
    if (!this.dtwResult) {
      if (this.savedBaseSyncPoints?.length && this.score) {
        const merged = this.applyExactLockedAnchors(this.savedBaseSyncPoints);
        this.sync.applySyncPoints(this.score, merged);
        this.activeSyncPoints = merged;
        this.syncApplied = true;
        this.markTabDirty();
      }
      return;
    }
    const dtwLocks = this.lockedAnchors
      .filter((a) => Number.isInteger(a.audioBarIndex))
      .map(({audioBarIndex, playIndex: p}) => ({audioBarIndex, playIndex: p}));
    try {
      const result = await this.dtwWorker.realign({
        lockedAnchor: dtwLocks[0] ?? null,
        lockedAnchors: dtwLocks,
        globalOffsetSec: (Number(this.offsetInput?.value) || 0) / 1000,
      });
      if (result?.valid) {
        this.dtwResult = result;
        this.renderDtwCandidates();
        this.applyDtwCandidate(0);
        this.markTabDirty();
      }
    } catch {}
  }

  async clearLockedAnchor() {
    if (!this.lockedAnchors.length && !this.lockedAnchor) return;
    this.pushAlignmentSnapshot('Retrait des points verrouillés');
    this.lockedAnchor = null;
    this.lockedAnchors = [];
    this.renderLockedAnchorsList();
    this.markTabDirty();
    if (!this.dtwResult) return;
    try {
      const result = await this.dtwWorker.realign({
        lockedAnchor: null,
        lockedAnchors: [],
        globalOffsetSec: (Number(this.offsetInput?.value) || 0) / 1000,
      });
      if (result?.valid) {
        this.dtwResult = result;
        this.renderDtwCandidates();
        this.applyDtwCandidate(0);
        this.markTabDirty();
      }
    } catch {}
  }

  recomputeGridProposal() {
    if (!this.beatGridRaw) return;
    const startBar = Math.max(1, Math.round(Number(this.startBarInput.value) || 1));
    const offsetMs = Number(this.offsetInput?.value) || 0;
    const scoreBpb = this.score?.masterBars?.[0]?.timeSignatureNumerator;
    const beatsPerBar = Number.isInteger(scoreBpb) && scoreBpb >= 2 && scoreBpb <= 12 ? scoreBpb : null;
    const proposal = buildGridSyncProposal(this.beatGridRaw, {
      multiplier: this.gridMultiplier,
      beatShift: this.gridBeatShift,
      beatsPerBar,
      startBar,
      globalOffsetSec: offsetMs / 1000,
      barCount: this.scoreInfo?.barCount ?? Infinity,
    });
    if (!proposal.valid) {
      this.beatStatusEl.classList.add('is-error');
      this.beatStatusEl.textContent = proposal.error;
      return;
    }

    this.beatGridProposal = proposal;
    this.gridClick.setGrid(proposal.beatsSec, proposal.downbeatsSec);
    this.gridControlsEl.hidden = false;

    const bpmStr = proposal.medianBpm ? `${proposal.medianBpm.toFixed(1)} BPM` : 'tempo variable';
    const rangeStr = `${proposal.rangeStartSec.toFixed(1)}–${proposal.rangeEndSec.toFixed(1)} s`;
    this.gridSummaryEl.textContent = `${bpmStr} · ${proposal.mappedBars} mes. (${proposal.startBar}–${proposal.endBar}) · plage ${rangeStr}`;
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Grille Beat This! prête (${this.beatGridRaw.mode}, ${this.beatGridRaw.backend}).`;

    if (this.score && this.api) {
      this.sync.applySyncPoints(this.score, proposal.syncPoints);
      this.activeSyncPoints = proposal.syncPoints;
      this.syncApplied = true;
      this.statusBadge.textContent = `Grille Beat This! · ${bpmStr}`;
    }
  }

  renderAnchorInputs() {
    this.anchorRowsEl.replaceChildren();
    const maxBar = Math.max(1, this.scoreInfo?.barCount ?? 999);
    this.anchorInputs = this.anchors.map((anchor, index) => {
      const barInput = el('input', {
        type: 'number',
        min: '1',
        max: String(maxBar),
        step: '1',
        value: String(anchor.bar),
        ariaLabel: `Repère ${index + 1} mesure`,
      });
      const posInput = el('input', {
        type: 'number',
        min: '0',
        max: '0.99',
        step: '0.25',
        value: String(anchor.barPosition),
        ariaLabel: `Repère ${index + 1} position dans la mesure`,
      });
      const timeInput = el('input', {
        type: 'text',
        value: formatSeconds(anchor.timeSec),
        placeholder: '00:00.00',
        size: 9,
        ariaLabel: `Repère ${index + 1} temps audio (mm:ss.cc)`,
      });
      const captureBtn = el('button', {
        type: 'button',
        className: 'tab-align-btn',
        title: 'Capturer la position actuelle du lecteur Studio',
      }, 'Capturer');
      captureBtn.onclick = () => {
        const pos = Number((this.player?.position || 0).toFixed(2));
        timeInput.value = formatSeconds(pos);
        anchor.timeSec = pos;
      };

      const row = el('div', {className: 'tab-align-anchor-row'},
        el('span', {className: 'tab-align-anchor-label'}, anchor.label || `Repère ${index + 1}`),
        el('label', {className: 'tab-align-field'}, el('span', {}, 'Mesure'), barInput),
        el('label', {className: 'tab-align-field'}, el('span', {}, 'Pos (0–1)'), posInput),
        el('label', {className: 'tab-align-field'}, el('span', {}, 'Audio (mm:ss.cc)'), timeInput),
        captureBtn,
      );
      this.anchorRowsEl.append(row);
      return {anchor, barInput, posInput, timeInput};
    });
  }

  setOpen(open) {
    if (!this.enabled || !this.panelEl) return;
    this.open = Boolean(open);
    if (!this.open) {
      this.expanded = false;
      this.gridClick?.reset();
    } else if (this.alignmentDrawerOpen) {
      this.refreshAudioSources();
    }
    this.sync?.setVisible(this.open);
    this.renderState();
    if (this.open && this.api && this.score) {
      globalThis.requestAnimationFrame?.(() => {
        try { this.api?.render(); } catch {}
      });
    }
  }

  bindResizer(handle) {
    if (!handle) return;
    let dragging = false;
    let startY = 0;
    let startHeight = this.dockHeight;

    handle.addEventListener('pointerdown', (ev) => {
      if (this.layoutMode !== 'ribbon' || this.expanded) return;
      dragging = true;
      startY = ev.clientY;
      startHeight = this.panelEl?.getBoundingClientRect?.().height || this.dockHeight;
      handle.classList.add('is-dragging');
      try { handle.setPointerCapture(ev.pointerId); } catch {}
      ev.preventDefault();
    });

    handle.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const maxH = Math.min(700, Math.round((globalThis.innerHeight || 900) * 0.68));
      const next = Math.max(150, Math.min(maxH, Math.round(startHeight - (ev.clientY - startY))));
      if (next !== this.dockHeight) {
        this.dockHeight = next;
        this.panelEl?.style?.setProperty('--tab-dock-height', `${next}px`);
      }
    });

    const finish = (ev) => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('is-dragging');
      try { handle.releasePointerCapture(ev.pointerId); } catch {}
      if (this.scoreInfo && Math.abs(this.dockHeight - startHeight) >= 2) {
        this.markTabDirty();
      }
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  setLayoutMode(mode, {silent = false} = {}) {
    const next = mode === 'ribbon' ? 'ribbon' : 'page';
    const changed = next !== this.layoutMode;
    this.layoutMode = next;
    this.renderState();
    if (this.api && this.alphaTab) {
      const targetLayout = next === 'ribbon'
        ? this.alphaTab.LayoutMode.Horizontal
        : this.alphaTab.LayoutMode.Page;
      this.api.settings.display.layoutMode = targetLayout;
      // In ribbon mode, our 60 fps syncRibbonScroll() centers the playhead smoothly without bar-by-bar jumps.
      this.api.settings.player.scrollMode = next === 'ribbon'
        ? this.alphaTab.ScrollMode.Off
        : this.alphaTab.ScrollMode.Continuous;
      this.api.updateSettings();
      if (this.score && this.selectedTrackIndices.size > 0) {
        globalThis.requestAnimationFrame?.(() => {
          try { this.api?.render(); } catch {}
        });
      }
    }
    if (changed && !silent && this.scoreInfo) this.markTabDirty();
  }

  setExpanded(expanded, {silent = false} = {}) {
    const next = Boolean(expanded) && this.open;
    const changed = next !== this.expanded;
    this.expanded = next;
    this.renderState();
    if (changed && !silent && this.scoreInfo) this.markTabDirty();
    if (this.api && this.score) {
      globalThis.requestAnimationFrame?.(() => {
        try { this.api?.render(); } catch {}
      });
    }
  }

  get dirty() {
    return Boolean(this.enabled && this.workspace?.owned && this.tabDirty);
  }

  markTabDirty() {
    if (!this.workspace?.owned) return;
    this.tabDirty = true;
    this.workspace?.renderHeader?.();
  }

  clearScore({markDeleted = false} = {}) {
    if (this.analysisBusy) this.cancelBeatThisAnalysis();
    this.sync?.stopTracking();
    this.sync?.setScoreReady(false);
    this.gridClick?.reset();
    this.beatGridRaw = null;
    this.beatGridProposal = null;
    this.dtwResult = null;
    this.savedBaseSyncPoints = null;
    this.lockedAnchor = null;
    this.lockedAnchors = [];
    this.renderLockedAnchorsList();
    this.playedBars = [];
    this.activeSyncPoints = [];
    this.score = null;
    this.scoreInfo = null;
    this.loadedFile = null;
    this.lastScoreFeat = null;
    this.syncApplied = false;
    this.selectedTrackIndices.clear();
    if (this.api) {
      try { this.api.destroy(); } catch {}
      this.api = null;
    }
    this.sync?.attachApi(null);
    if (this.scoreSurfaceEl) this.scoreSurfaceEl.replaceChildren();
    if (this.tracksListEl) this.tracksListEl.replaceChildren();
    if (this.gridControlsEl) this.gridControlsEl.hidden = true;
    if (this.dtwControlsEl) this.dtwControlsEl.hidden = true;
    if (this.toolbarEl) this.toolbarEl.hidden = true;
    if (this.noTracksStateEl) this.noTracksStateEl.hidden = true;
    if (this.emptyStateEl) this.emptyStateEl.hidden = false;
    if (this.removeBtn) this.removeBtn.hidden = true;
    if (this.loadBtn) this.loadBtn.textContent = 'Charger GP';
    if (this.titleEl) { this.titleEl.textContent = 'Tablature Guitar Pro'; this.titleEl.title = ''; }
    this.setStatusBadge('Aucune partition', null);
    this.customSections = [];
    this.syncedZoneStats.clear();
    this.lastTabSelection = null;
    this.alignmentHistory = [];
    this.updateUndoButton();
    if (this.addZoneBtn) this.addZoneBtn.textContent = '+ Zone';
    this.renderConfidenceStrip([]);
    this.renderScoreSections();
    if (this.beatReadoutEl) this.beatReadoutEl.textContent = 'Position : —';
    this.showError('');
    this.renderAlignmentWarnings([]);
    if (this.expanded) this.setExpanded(false, {silent: true});
    if (markDeleted && this.savedTablature) {
      this.pendingDelete = true;
      this.tabDirty = true;
      this.workspace?.renderHeader?.();
    } else if (!markDeleted) {
      this.pendingDelete = false;
      this.tabDirty = false;
    }
  }

  pushAlignmentSnapshot(label = 'Modification') {
    if (!this.score) return;
    this.alignmentHistory.push({
      label,
      syncPoints: (this.activeSyncPoints ?? []).map((p) => ({...p})),
      syncApplied: Boolean(this.syncApplied),
      customSections: this.customSections.map((c) => ({...c})),
      syncedZoneStats: new Map(this.syncedZoneStats),
      lockedAnchors: this.lockedAnchors.map((a) => ({...a})),
      barQuality: (this.lastBarQuality ?? []).map((b) => ({...b})),
      statusText: this.statusBadge?.textContent || '',
      statusQuality: this.lastStatusQuality,
    });
    if (this.alignmentHistory.length > 15) this.alignmentHistory.shift();
    this.updateUndoButton();
  }

  updateUndoButton() {
    if (!this.undoAlignBtn) return;
    const top = this.alignmentHistory[this.alignmentHistory.length - 1] ?? null;
    this.undoAlignBtn.hidden = !top;
    if (top) {
      this.undoAlignBtn.title = `Annuler : ${top.label}`;
    }
  }

  undoAlignment() {
    if (!this.score || !this.api || !this.alignmentHistory.length) return;
    const snap = this.alignmentHistory.pop();
    this.updateUndoButton();

    this.customSections = snap.customSections.map((c) => ({...c}));
    this.syncedZoneStats = new Map(snap.syncedZoneStats);
    this.lockedAnchors = (snap.lockedAnchors ?? []).map((a) => ({...a}));
    this.lockedAnchor = this.lockedAnchors[0] ?? null;
    this.renderLockedAnchorsList();
    this.activeSyncPoints = snap.syncPoints.map((p) => ({...p}));
    this.syncApplied = Boolean(snap.syncApplied && this.activeSyncPoints.length);

    if (this.activeSyncPoints.length) {
      this.sync.applySyncPoints(this.score, this.activeSyncPoints);
    } else if (typeof this.score.applyFlatSyncPoints === 'function') {
      try {
        this.score.applyFlatSyncPoints([]);
        this.api.updateSyncPoints?.();
      } catch {}
    }

    this.renderConfidenceStrip(snap.barQuality);
    this.renderScoreSections();
    if (snap.statusText) this.setStatusBadge(snap.statusText, snap.statusQuality);
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Annulé : ${snap.label}.`;
    this.markTabDirty();
  }

  deleteCustomZone(sec) {
    if (!sec) return;
    this.pushAlignmentSnapshot(`Suppression zone « ${sec.label} »`);
    const zoneKey = `${sec.startPlayIndex}:${sec.endPlayIndex}`;
    const wasSynced = this.syncedZoneStats.has(zoneKey);
    this.syncedZoneStats.delete(zoneKey);
    this.customSections = this.customSections.filter(
      (c) => c !== sec && !(c.label === sec.label && c.startPlayIndex === sec.startPlayIndex && c.endPlayIndex === sec.endPlayIndex),
    );

    if (wasSynced && this.activeSyncPoints?.length) {
      const remaining = removeSectionSyncPoints(this.activeSyncPoints, sec, this.playedBars);
      this.activeSyncPoints = remaining;
      this.syncApplied = remaining.length > 0;
      if (remaining.length) {
        this.sync.applySyncPoints(this.score, remaining);
      } else if (typeof this.score?.applyFlatSyncPoints === 'function') {
        try {
          this.score.applyFlatSyncPoints([]);
          this.api?.updateSyncPoints?.();
        } catch {}
        this.renderConfidenceStrip([]);
        this.setStatusBadge(`Non alignée · ${this.scoreInfo?.barCount ?? 0} mes.`, null);
      }
    }

    this.renderScoreSections();
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = wasSynced
      ? `Zone « ${sec.label} » et sa synchronisation supprimées (↶ Annuler disponible).`
      : `Zone « ${sec.label} » supprimée.`;
    this.markTabDirty();
  }

  removeTablature() {
    if (!this.scoreInfo) return;
    if (typeof globalThis.confirm === 'function' && !globalThis.confirm(`Supprimer la tablature « ${this.scoreInfo.fileName || this.scoreInfo.title} » de ce projet ?`)) {
      return;
    }
    const hadSaved = Boolean(this.savedTablature);
    this.clearScore({markDeleted: hadSaved});
    if (!hadSaved) {
      this.tabDirty = false;
      this.workspace?.renderHeader?.();
    }
    if (this.beatStatusEl) {
      this.beatStatusEl.textContent = hadSaved
        ? 'Tablature supprimée. Cliquez sur Save project pour enregistrer la suppression.'
        : 'Tablature supprimée.';
    }
  }

  async restoreSavedTablature(tab, epoch) {
    if (!tab?.fileUrl) return;
    this.statusBadge.textContent = 'Chargement…';
    this.showError('');
    try {
      const response = await fetch(tab.fileUrl, {credentials: 'same-origin'});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (epoch !== this.projectLoadEpoch || this.destroyed) return;
      const vs = tab.viewState && typeof tab.viewState === 'object' ? tab.viewState : {};
      if (Number.isFinite(Number(vs.zoom)) && Number(vs.zoom) >= 0.4 && Number(vs.zoom) <= 2.5) {
        this.zoom = Number(vs.zoom);
        if (this.zoomSelect) this.zoomSelect.value = String(this.zoom);
      }
      if (typeof vs.staveProfile === 'string' && ['Default', 'ScoreTab', 'Tab', 'Score'].includes(vs.staveProfile)) {
        this.staveProfileKey = vs.staveProfile;
        if (this.profileSelect) this.profileSelect.value = this.staveProfileKey;
      }
      if (vs.layoutMode === 'ribbon' || vs.layoutMode === 'page') {
        this.setLayoutMode(vs.layoutMode, {silent: true});
      }
      if (Number.isFinite(Number(vs.dockHeight)) && Number(vs.dockHeight) >= 150 && Number(vs.dockHeight) <= 700) {
        this.dockHeight = Math.round(Number(vs.dockHeight));
        this.panelEl?.style?.setProperty('--tab-dock-height', `${this.dockHeight}px`);
      }
      if (typeof vs.expanded === 'boolean') {
        this.setExpanded(vs.expanded, {silent: true});
      }
      await this.loadBytes(bytes, {
        fileName: tab.fileName || 'tablature.gp',
        visibleTrackIndices: Array.isArray(tab.visibleTrackIndices) ? tab.visibleTrackIndices : null,
        savedAlignment: tab.alignment ?? null,
        fromServer: true,
      });
    } catch (error) {
      if (epoch !== this.projectLoadEpoch || this.destroyed) return;
      this.showError(`Impossible de charger la tablature enregistrée : ${error?.message || error}`);
      this.statusBadge.textContent = 'Erreur';
    }
  }

  async saveToProject(projectId) {
    if (!this.workspace?.owned || !this.tabDirty) {
      return {tablature: this.savedTablature, unsynced: false};
    }
    if (this.pendingDelete) {
      await this.workspace.api.deleteProjectTablature(projectId);
      this.savedTablature = null;
      this.pendingDelete = false;
      this.tabDirty = false;
      return {tablature: null, unsynced: false};
    }
    if (!this.scoreInfo) {
      this.tabDirty = false;
      return {tablature: this.savedTablature, unsynced: false};
    }

    const alignment = this.activeSyncPoints?.length
      ? serializeAlignmentMap({
        project: this.workspace?.project ?? null,
        scoreInfo: this.scoreInfo,
        selectedTrackIndices: [...this.selectedTrackIndices],
        beatGridRaw: this.beatGridRaw,
        dtwResult: this.dtwResult,
        candidateIndex: this.selectedCandidateIndex,
        syncPoints: this.activeSyncPoints,
        corrections: {
          globalOffsetMs: this.globalOffsetMs,
          lockedAnchor: this.lockedAnchor,
        },
      })
      : null;

    const savedTab = await this.workspace.api.saveProjectTablature(projectId, {
      file: this.loadedFile,
      fileName: this.scoreInfo.fileName,
      title: this.scoreInfo.title,
      barCount: this.scoreInfo.barCount,
      visibleTrackIndices: [...this.selectedTrackIndices],
      viewState: {
        zoom: this.zoom,
        expanded: this.expanded,
        staveProfile: this.staveProfileKey,
        layoutMode: this.layoutMode,
        dockHeight: this.dockHeight,
      },
      alignment,
    });
    this.savedTablature = savedTab;
    this.loadedFile = null;
    this.pendingDelete = false;
    this.tabDirty = false;

    if (!savedTab?.synced) {
      this.renderAlignmentWarnings([{
        code: 'unsynced-saved',
        severity: 'info',
        message: 'Tablature enregistrée avec le projet sans synchronisation. Cliquez sur Aligner pour la synchroniser avec l’audio.',
      }]);
    }
    return {tablature: savedTab, unsynced: !savedTab?.synced};
  }

  onProjectChange(project) {
    const nextId = project?.id ?? null;
    if (nextId === this.currentProjectId) return;
    this.currentProjectId = nextId;
    const epoch = ++this.projectLoadEpoch;
    this.savedTablature = project?.tablature ?? null;
    this.layoutMode = 'page';
    this.dockHeight = 260;
    this.staveProfileKey = 'Tab';
    if (this.profileSelect) this.profileSelect.value = 'Tab';
    if (this.rangeScopeSelect) this.rangeScopeSelect.value = 'full';
    if (this.rangeStartInput) { this.rangeStartInput.value = '0'; this.rangeStartInput.disabled = true; }
    if (this.rangeEndInput) { this.rangeEndInput.value = '45'; this.rangeEndInput.disabled = true; }
    if (this.enableJumpsInput) this.enableJumpsInput.checked = false;
    this.lastRibbonScrollSec = null;
    this.clearScore({markDeleted: false});

    if (project?.tablature?.fileUrl) {
      if (!this.open) this.setOpen(true);
      void this.restoreSavedTablature(project.tablature, epoch);
    } else if (this.open) {
      this.setOpen(false);
    }

    if (this.alignmentDrawerOpen) this.refreshAudioSources();
    this.renderState();
  }

  renderState() {
    if (!this.enabled || !this.panelEl) return;
    const hasProject = Boolean(this.workspace?.project);
    if (hasProject && this.splitHostEl && this.panelEl.parentElement !== this.splitHostEl) {
      this.splitHostEl.append(this.panelEl);
    } else if (!hasProject && this.tracksCanvasEl && this.panelEl.parentElement !== this.tracksCanvasEl) {
      this.tracksCanvasEl.append(this.panelEl);
    }

    const isRibbon = this.layoutMode === 'ribbon';
    this.panelEl.hidden = !this.open;
    this.toggleButton?.setAttribute('aria-expanded', String(this.open));
    this.toggleButton?.classList.toggle('is-active', this.open);
    this.layoutBtn?.setAttribute('aria-pressed', String(isRibbon));
    this.layoutBtn?.classList.toggle('is-active', isRibbon);
    if (this.layoutBtn) {
      this.layoutBtn.textContent = isRibbon ? 'Vue page' : 'Vue ruban';
      this.layoutBtn.title = isRibbon
        ? 'Afficher en vue page à droite des pistes audio'
        : 'Afficher en ruban horizontal épinglé sous les pistes audio';
    }
    this.expandBtn?.setAttribute('aria-pressed', String(this.expanded));
    if (this.expandBtn) this.expandBtn.textContent = this.expanded ? 'Réduire' : 'Agrandir';
    this.splitHostEl?.classList.toggle('has-tab-panel', this.open && hasProject);
    this.splitHostEl?.classList.toggle('tab-panel-ribbon', this.open && hasProject && isRibbon);
    this.splitHostEl?.classList.toggle('tab-panel-expanded', this.expanded && hasProject);
    this.panelEl.classList.toggle('is-ribbon', isRibbon);
    this.panelEl.classList.toggle('is-expanded', this.expanded);
    this.panelEl.style.setProperty('--tab-dock-height', `${this.dockHeight}px`);
    if (this.resizerEl) {
      this.resizerEl.hidden = !(this.open && hasProject && isRibbon && !this.expanded);
    }
  }

  showError(message) {
    if (!message) {
      this.errorBanner.hidden = true;
      this.errorBanner.textContent = '';
      return;
    }
    this.errorBanner.hidden = false;
    this.errorBanner.textContent = message;
  }

  async ensureApi() {
    if (this.api) return this.api;
    this.statusBadge.textContent = 'Chargement alphaTab…';
    const alphaTab = await this.loadAlphaTabModule();
    this.alphaTab = alphaTab;

    const settings = new alphaTab.Settings();
    settings.core.scriptFile = ALPHATAB_MODULE_URL;
    settings.core.fontDirectory = ALPHATAB_FONT_DIR;
    settings.core.useWorkers = true;
    settings.display.scale = this.zoom;
    settings.display.staveProfile = alphaTab.StaveProfile[this.staveProfileKey] ?? alphaTab.StaveProfile.Default;
    settings.display.layoutMode = this.layoutMode === 'ribbon'
      ? alphaTab.LayoutMode.Horizontal
      : alphaTab.LayoutMode.Page;
    settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
    settings.player.enableCursor = true;
    settings.player.enableUserInteraction = true;
    settings.player.enablePlaybackRangeSelection = true;
    settings.player.enableElementHighlighting = true;
    settings.player.scrollElement = this.scoreViewportEl;
    settings.player.scrollMode = this.layoutMode === 'ribbon'
      ? alphaTab.ScrollMode.Off
      : alphaTab.ScrollMode.Continuous;

    const api = new alphaTab.AlphaTabApi(this.scoreSurfaceEl, settings);
    this.api = api;

    api.scoreLoaded.on((score) => this.handleScoreLoaded(score));
    api.playerReady.on(() => {
      this.sync?.attachApi(api);
      this.sync?.setScoreReady(Boolean(this.score));
    });
    api.beatMouseDown?.on((beat) => {
      this._beatDownTick = Number.isFinite(beat?.absolutePlaybackStart) ? beat.absolutePlaybackStart : null;
    });
    api.beatMouseUp?.on((beat) => this.handleBeatClick(beat));
    api.activeBeatsChanged.on((args) => {
      const first = args?.activeBeats?.[0];
      if (!first) return;
      const barNum = (first.voice?.bar?.index ?? 0) + 1;
      const beatNum = (first.index ?? 0) + 1;
      this.beatReadoutEl.textContent = `Mesure ${barNum} · Temps ${beatNum}`;
      if (this._pendingPausedScroll && !this.player?.playing) {
        this._pendingPausedScroll = false;
        this.schedulePausedCursorScroll(this.player?.position || 0);
      }
    });
    api.playbackRangeChanged?.on((args) => this.handleScoreRangeSelection(args?.playbackRange ?? null));
    api.error.on((err) => {
      const detail = err?.message || String(err || 'Erreur alphaTab');
      this.showError(`Erreur de rendu : ${detail}`);
    });

    this.sync?.attachApi(api);
    return api;
  }

  async loadFile(file) {
    this.showError('');
    if (!this.open) this.setOpen(true);

    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      this.showError(`Impossible de lire le fichier « ${file.name} » : ${error.message}`);
      return false;
    }
    return this.loadBytes(bytes, {fileName: file.name, file, fromServer: false});
  }

  async loadBytes(bytes, {fileName = 'tablature.gp', file = null, visibleTrackIndices = null, savedAlignment = null, fromServer = false} = {}) {
    if (!bytes?.length) {
      this.showError(`Le fichier « ${fileName} » est vide.`);
      return false;
    }

    let alphaTab;
    try {
      await this.ensureApi();
      alphaTab = this.alphaTab;
    } catch (error) {
      this.showError(`Impossible d’initialiser alphaTab : ${error.message}`);
      this.statusBadge.textContent = this.scoreInfo ? 'Prêt' : 'Erreur';
      return false;
    }

    let previewScore;
    try {
      const parseSettings = new alphaTab.Settings();
      previewScore = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, parseSettings);
      if (!previewScore || !previewScore.tracks?.length || !previewScore.masterBars?.length) {
        throw new Error('La partition ne contient aucune piste ou mesure exploitable.');
      }
    } catch (error) {
      this.showError(`Fichier Guitar Pro invalide (« ${fileName} ») : ${error?.message || 'format non reconnu'}. La partition précédente est conservée.`);
      this.statusBadge.textContent = this.scoreInfo ? 'Prêt' : 'Fichier invalide';
      return false;
    }

    const hash = await sha256Hex(bytes);
    const info = describeScore(previewScore, {fileName, sha256: hash});
    const initialTracks = Array.isArray(visibleTrackIndices) && visibleTrackIndices.length
      ? visibleTrackIndices.filter((idx) => info.tracks.some((t) => t.index === idx))
      : info.defaultSelectedIndices;
    const renderTracks = initialTracks.length ? initialTracks : info.defaultSelectedIndices;

    this.pendingMeta = {
      fileName,
      sha256: hash,
      info,
      file: fromServer ? null : (file ?? new File([bytes], fileName, {type: 'application/octet-stream'})),
      visibleTrackIndices: renderTracks,
      savedAlignment,
      fromServer,
    };
    this.statusBadge.textContent = 'Rendu…';

    try {
      const selectZoom = Number(this.zoomSelect?.value);
      if (Number.isFinite(selectZoom) && selectZoom >= 0.4 && selectZoom <= 2.5) {
        this.zoom = selectZoom;
      }
      if (this.profileSelect?.value) {
        this.staveProfileKey = this.profileSelect.value;
      }
      this.api.settings.display.scale = this.zoom;
      this.api.settings.display.staveProfile = this.alphaTab.StaveProfile[this.staveProfileKey] ?? this.alphaTab.StaveProfile.Default;
      this.api.settings.display.layoutMode = this.layoutMode === 'ribbon'
        ? this.alphaTab.LayoutMode.Horizontal
        : this.alphaTab.LayoutMode.Page;
      this.api.settings.player.scrollMode = this.layoutMode === 'ribbon'
        ? this.alphaTab.ScrollMode.Off
        : this.alphaTab.ScrollMode.Continuous;
      this.api.updateSettings();
      const ok = this.api.load(bytes, renderTracks);
      if (ok === false) {
        throw new Error('alphaTab a refusé le chargement du fichier.');
      }
      return true;
    } catch (error) {
      this.showError(`Échec du chargement de « ${fileName} » : ${error?.message || error}`);
      this.statusBadge.textContent = this.scoreInfo ? 'Prêt' : 'Erreur';
      return false;
    }
  }

  handleScoreLoaded(score) {
    if (score?.backingTrack) {
      score.backingTrack.rawAudioFile = undefined;
    }
    this.score = score;
    const meta = this.pendingMeta ?? {fileName: score?.title || 'Tablature', sha256: ''};
    this.scoreInfo = describeScore(score, meta);
    this.pendingMeta = null;

    this.loadedFile = meta.fromServer ? null : (meta.file ?? this.loadedFile);
    this.pendingDelete = false;
    this.selectedTrackIndices = new Set(meta.visibleTrackIndices?.length ? meta.visibleTrackIndices : this.scoreInfo.defaultSelectedIndices);
    this.anchors = createDefaultAnchors(this.scoreInfo.barCount, this.player?.duration ?? 0);
    this.globalOffsetMs = 0;
    this.offsetInput.value = '0';
    if (this.rangeScopeSelect) this.rangeScopeSelect.value = 'full';
    if (this.rangeStartInput) { this.rangeStartInput.value = '0'; this.rangeStartInput.disabled = true; }
    if (this.rangeEndInput) { this.rangeEndInput.value = '45'; this.rangeEndInput.disabled = true; }
    this.customSections = [];
    this.syncedZoneStats.clear();
    this.lastTabSelection = null;
    this.alignmentHistory = [];
    this.updateUndoButton();
    if (this.addZoneBtn) this.addZoneBtn.textContent = '+ Zone';
    this.syncApplied = false;
    this.activeSyncPoints = [];
    this.playedBars = [];
    this.renderAlignmentWarnings([]);

    this.titleEl.textContent = this.scoreInfo.fileName || this.scoreInfo.title;
    this.titleEl.title = `${this.scoreInfo.title}${this.scoreInfo.artist ? ` — ${this.scoreInfo.artist}` : ''} (${this.scoreInfo.barCount} mesures)`;
    this.emptyStateEl.hidden = true;
    this.toolbarEl.hidden = false;
    if (this.removeBtn) this.removeBtn.hidden = !this.workspace?.owned;
    if (this.loadBtn) this.loadBtn.textContent = 'Remplacer GP';

    this.renderTrackCheckboxes();
    this.renderAnchorInputs();
    this.renderScoreSections();
    this.updateTrackEmptyState();
    this.sync?.setScoreReady(true);

    // Restore persisted alignment if loaded from a saved project.
    if (meta.fromServer && meta.savedAlignment) {
      const parsed = deserializeAlignmentMap(JSON.stringify(meta.savedAlignment), {
        expectedScoreSha256: this.scoreInfo.sha256,
      });
      if (parsed.valid && parsed.syncPoints.length) {
        this.sync.applySyncPoints(this.score, parsed.syncPoints);
        this.activeSyncPoints = parsed.syncPoints;
        this.syncApplied = true;
        this.globalOffsetMs = parsed.corrections?.globalOffsetMs ?? 0;
        if (this.offsetInput) this.offsetInput.value = String(this.globalOffsetMs);
        const startBar = parsed.alignment?.startBar ?? (parsed.syncPoints[0].barIndex + 1);
        const endBar = parsed.alignment?.endBar ?? (parsed.syncPoints[parsed.syncPoints.length - 1].barIndex + 1);
        const restoredQ = Number(parsed.alignment?.quality);
        const qTag = Number.isFinite(restoredQ) && restoredQ > 0 ? ` · ${Math.round(restoredQ * 100)} %` : '';
        this.setStatusBadge(`Aligné${qTag} · mes. ${startBar}–${endBar}`, Number.isFinite(restoredQ) && restoredQ > 0 ? restoredQ : null);
        this.beatStatusEl.textContent = `Alignement restauré (${parsed.syncPoints.length} points).`;
      } else {
        this.setStatusBadge(`Non alignée · ${this.scoreInfo.barCount} mes.`, null);
      }
      this.tabDirty = false;
      this.workspace?.renderHeader?.();
      return;
    }

    if (meta.fromServer) {
      this.setStatusBadge(`Non alignée · ${this.scoreInfo.barCount} mes.`, null);
      this.renderAlignmentWarnings([{
        code: 'unsynced-loaded',
        severity: 'info',
        message: 'Tablature chargée sans synchronisation. Cliquez sur Aligner pour la synchroniser avec l’audio.',
      }]);
      this.tabDirty = false;
      this.workspace?.renderHeader?.();
      return;
    }

    // Instant pre-alignment check (duration, BPM, rhythm tracks) BEFORE running Beat This! / DTW.
    let estDurSec = 0;
    let playedBarCount = 0;
    try {
      const previewPlayed = extractPlayedBars(score, this.alphaTab);
      playedBarCount = previewPlayed.length;
      estDurSec = previewPlayed.reduce((acc, b) => acc + (b.expectedDurationSec || 0), 0);
    } catch { /* ignore */ }
    const durTag = estDurSec >= 10
      ? ` (~${Math.floor(estDurSec / 60)}:${String(Math.round(estDurSec % 60)).padStart(2, '0')})`
      : '';
    this.setStatusBadge(`Prêt · ${this.scoreInfo.barCount} mes.${durTag}`, null);

    const audioDurSec = this.workspace?.projectDuration?.() || this.player?.duration || 0;
    const preWarnings = diagnosePreAlignmentWarnings({
      audioDurationSec: audioDurSec,
      scoreDurationSec: estDurSec,
      audioBpm: this.workspace?.project?.bpm || 0,
      scoreBpm: Number(score?.tempo) || 0,
      scoreHasBass: this.scoreInfo.tracks.some((t) => t.family === 'bass'),
      scoreHasDrums: this.scoreInfo.tracks.some((t) => t.family === 'drums'),
      playedBarCount,
    });
    if (preWarnings.length) this.renderAlignmentWarnings(preWarnings);

    this.markTabDirty();

    if (this.beatGridRaw) {
      this.recomputeGridProposal();
    }
  }

  renderTrackCheckboxes() {
    this.tracksListEl.replaceChildren();
    if (!this.scoreInfo?.tracks?.length) return;

    for (const track of this.scoreInfo.tracks) {
      const checkbox = el('input', {
        type: 'checkbox',
        checked: this.selectedTrackIndices.has(track.index),
        value: String(track.index),
      });
      checkbox.onchange = () => this.toggleTrack(track.index, checkbox.checked);

      const pill = el('label', {className: `tab-align-track-pill family-${track.family}`},
        checkbox,
        el('span', {className: 'tab-align-track-name'}, track.name),
        el('span', {className: 'tab-align-track-meta'},
          track.tuningLabel ? `${track.familyLabel} · ${track.tuningLabel}` : track.familyLabel,
        ),
      );
      this.tracksListEl.append(pill);
    }
  }

  toggleTrack(trackIndex, visible) {
    if (!this.score || !this.api) return;
    if (visible) this.selectedTrackIndices.add(trackIndex);
    else this.selectedTrackIndices.delete(trackIndex);

    this.updateTrackEmptyState();
    if (this.selectedTrackIndices.size > 0) {
      const tracksToRender = this.score.tracks.filter((t) => this.selectedTrackIndices.has(t.index));
      this.api.renderTracks(tracksToRender);
    }
    this.markTabDirty();
  }

  updateTrackEmptyState() {
    const empty = Boolean(this.score) && this.selectedTrackIndices.size === 0;
    this.noTracksStateEl.hidden = !empty;
    this.scoreSurfaceEl.hidden = empty;
  }

  setZoom(scale) {
    if (!Number.isFinite(scale) || scale < 0.4 || scale > 2.5) return;
    this.zoom = scale;
    if (this.scoreInfo) this.markTabDirty();
    if (!this.api) return;
    this.api.settings.display.scale = scale;
    this.api.updateSettings();
    if (this.score && this.selectedTrackIndices.size > 0) this.api.render();
  }

  setStaveProfile(profileKey) {
    this.staveProfileKey = profileKey;
    if (this.scoreInfo) this.markTabDirty();
    if (!this.api || !this.alphaTab) return;
    const profile = this.alphaTab.StaveProfile[profileKey] ?? this.alphaTab.StaveProfile.Default;
    this.api.settings.display.staveProfile = profile;
    this.api.updateSettings();
    if (this.score && this.selectedTrackIndices.size > 0) this.api.render();
  }

  applyManualAnchors() {
    if (!this.score || !this.api) {
      this.alignFeedbackEl.textContent = 'Chargez d’abord une tablature Guitar Pro.';
      return false;
    }
    const updatedAnchors = (this.anchorInputs ?? []).map(({anchor, barInput, posInput, timeInput}) => ({
      ...anchor,
      bar: Number(barInput.value),
      barPosition: Number(posInput.value),
      timeSec: parseTimecodeSec(timeInput.value),
    }));
    const offsetMs = Number(this.offsetInput?.value) || 0;
    this.globalOffsetMs = offsetMs;

    const result = toAlphaTabSyncPoints(updatedAnchors, {
      globalOffsetSec: offsetMs / 1000,
      barCount: this.scoreInfo?.barCount ?? Infinity,
    });
    if (!result.valid) {
      this.alignFeedbackEl.textContent = result.errors.join(' ');
      this.alignFeedbackEl.classList.add('is-error');
      return false;
    }

    this.pushAlignmentSnapshot('Repères manuels');
    this.anchors = updatedAnchors;
    this.sync.applySyncPoints(this.score, result.syncPoints);
    this.activeSyncPoints = result.syncPoints;
    this.syncApplied = true;
    this.alignFeedbackEl.classList.remove('is-error');
    this.alignFeedbackEl.textContent = `Repères appliqués (${result.syncPoints.length} points, décalage ${offsetMs >= 0 ? '+' : ''}${offsetMs} ms).`;
    this.statusBadge.textContent = 'Synchronisé (manuel)';
    this.markTabDirty();
    return true;
  }

  handleScoreRangeSelection(range) {
    if (this.clearingAlphaTabRange || !range || !this.score || !this.player) return;
    // Immediately clear alphaTab's internal playbackRange so alphaTab never stops/desyncs
    // independently of StudioPlayer, and hand the loop directly to Studio's A/B loop!
    this.clearingAlphaTabRange = true;
    try {
      if (this.api && 'playbackRange' in this.api) this.api.playbackRange = null;
    } finally {
      this.clearingAlphaTabRange = false;
    }

    if (!this.playedBars?.length) {
      this.playedBars = extractPlayedBars(this.score, this.alphaTab);
    }
    const selZone = tickRangeToSection(range, this.playedBars);
    if (selZone) {
      this.lastTabSelection = selZone;
      if (this.addZoneBtn) this.addZoneBtn.textContent = `+ Zone (m. ${selZone.startBar}–${selZone.endBar})`;
    }
    const syncPoints = this.activeSyncPoints?.length
      ? this.activeSyncPoints
      : (typeof this.score.exportFlatSyncPoints === 'function' ? this.score.exportFlatSyncPoints() : []);
    const loop = tickRangeToAudioLoop(range, this.playedBars, syncPoints, {
      durationSec: this.player.duration || Infinity,
      fallbackBpm: this.scoreInfo?.tempo || 120,
    });
    if (!loop) return;

    if (typeof this.workspace?.setLoop === 'function') {
      this.workspace.setLoop({enabled: true, start: loop.start, end: loop.end});
    } else if (typeof this.player.setLoop === 'function') {
      this.player.setLoop({enabled: true, start: loop.start, end: loop.end});
    }
    this.player.seek(loop.start);
    this.sync?.pushCurrentPosition({force: true});
    this.beatStatusEl.classList.remove('is-error');
    this.beatStatusEl.textContent = `Boucle A/B Studio définie depuis la partition (${formatSeconds(loop.start)} → ${formatSeconds(loop.end)}).`;
  }

  handleBeatClick(beat) {
    const downTick = this._beatDownTick;
    this._beatDownTick = null;
    if (!beat || !Number.isFinite(beat.absolutePlaybackStart) || !this.player || !this.score) return;
    // Only seek on a simple click (same beat on pointerdown & pointerup); drags define an A/B loop via playbackRangeChanged.
    if (downTick !== null && downTick !== beat.absolutePlaybackStart) return;
    if (!this.playedBars?.length) {
      try { this.playedBars = extractPlayedBars(this.score, this.alphaTab); } catch {}
    }
    const syncPoints = this.getActiveSyncPointsForMapping();
    const audioSec = tickToAudioSec(beat.absolutePlaybackStart, this.playedBars, syncPoints, {
      fallbackBpm: this.scoreInfo?.tempo || 120,
    });
    if (audioSec === null) return;
    const clamped = Math.max(0, Math.min(this.player.duration || Infinity, audioSec));
    this.player.seek(clamped);
    this.sync?.pushCurrentPosition({force: true});
    this.schedulePausedCursorScroll(clamped);
  }

  schedulePausedCursorScroll(sec) {
    this._pendingPausedScroll = true;
    if (this._pausedScrollRaf !== null) {
      globalThis.cancelAnimationFrame?.(this._pausedScrollRaf);
      this._pausedScrollRaf = null;
    }
    this._pausedScrollRaf = globalThis.requestAnimationFrame?.(() => {
      this._pausedScrollRaf = null;
      if (this.destroyed || !this.open || !this.score) return;
      if (this.layoutMode === 'ribbon') {
        this.syncRibbonScroll(sec, {force: true});
      } else {
        try { this.api?.scrollToCursor?.(); } catch {}
      }
    }) ?? null;
  }

  updateClockReadout(sec) {
    if (this.clockReadoutEl) this.clockReadoutEl.textContent = `Audio : ${formatSeconds(sec)}`;
  }

  syncRibbonScroll(sec, {force = false} = {}) {
    if (this.layoutMode !== 'ribbon' || !this.open || !this.score || !this.scoreViewportEl || !this.scoreSurfaceEl) {
      return;
    }
    const playing = Boolean(this.player?.playing);
    const seekChanged = force || this.lastRibbonScrollSec === null || Math.abs(sec - this.lastRibbonScrollSec) > 0.03;
    this.lastRibbonScrollSec = sec;
    if (!playing && !seekChanged) return;

    const cursorEl = this.scoreSurfaceEl.querySelector('.at-cursor-beat');
    if (!cursorEl) return;
    const vp = this.scoreViewportEl;
    const maxScroll = Math.max(0, vp.scrollWidth - vp.clientWidth);
    if (maxScroll <= 0) return;

    const vpRect = vp.getBoundingClientRect();
    const curRect = cursorEl.getBoundingClientRect();
    if (!vpRect.width || !curRect.height) return;

    const cursorContentX = (curRect.left - vpRect.left) + vp.scrollLeft + (curRect.width * 0.5);
    const targetScrollLeft = Math.max(0, Math.min(maxScroll, cursorContentX - vp.clientWidth * 0.5));
    const diff = targetScrollLeft - vp.scrollLeft;

    if (!playing || Math.abs(diff) > 320) {
      vp.scrollLeft = targetScrollLeft;
    } else if (Math.abs(diff) > 0.5) {
      vp.scrollLeft += diff * 0.35;
    }
  }

  destroy() {
    this.destroyed = true;
    if (this._pausedScrollRaf !== null) {
      globalThis.cancelAnimationFrame?.(this._pausedScrollRaf);
      this._pausedScrollRaf = null;
    }
    this.beatThis?.dispose();
    this.dtwWorker?.dispose();
    this.sync?.destroy();
    try { this.api?.destroy(); } catch {}
    this.api = null;
    this.score = null;
  }
}
