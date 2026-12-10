import {TempoDetection} from './TempoDetection.js';
import {TIME_SIGNATURES, signatureOf} from './ProjectTiming.js';
import {soundLabel} from './TrackSoundState.js';
import {TrackMeters} from './TrackMeters.js';
import {MeterBallistics, showLevel} from '../LevelMeter.js';
import {StudioRecording, armShortcut} from './recording/StudioRecording.js';
import {StudioHistory, editState, editCommand, historyShortcut} from './StudioHistory.js';
import {audioImportDialog, importDestinationFields} from './AudioImportDialog.js';
// Projects workspace (Studio): Home is a table of the projects (mine and shared
// with me) that opens one; the navigation's Studio entry leads back to it. The
// project view has the header, the track timeline and their dialogs. The selected track's
// details are shown in the rack dock.
// Projects live in the Rails account (/api/projects): the static distribution
// and guests get an explanation. Creating, importing, adding and deleting are
// saved at once; name, tempo and track edits (mix, preset, rename) stay local
// until "Save project". Shared projects are read-only: their mix can be tried
// but is never saved. The transport plays the open project (ProjectPlayer);
// it keeps playing in Play, to play along with the live guitar. Guitar and
// bass tracks play through their preset (TrackTones, attached once the rack
// engine is up).
import {actionsRow, button, confirmDialog, createDialog, promptDialog} from '../account/dialogs.js';
import {FACTORY_PRESETS} from '../account/FactoryPresets.js';
import {buildWaveformPeaks} from '../source-separation/CompactWaveform.js';
import {AudioImportWatcher, importActive, youtubeImportCommand} from './AudioImportWatcher.js';
import {StudioMixExporter, exportRange, mixExportAvailability, mixExportName} from './StudioMixExporter.js';
import {SeparationPersistence} from './SeparationPersistence.js';
import {StudioSeparationView} from './StudioSeparationView.js';
import {separationSources} from './StudioSeparation.js';
import {TabAlignPanel} from './tab-align/TabAlignPanel.js';
import {ProjectTimeline} from './ProjectTimeline.js';
import {BPM_RANGE, INSTRUMENTS, barBeat, clampBpm, defaultTrackName, describeProject, formatClock, projectTrackCount, timelineTracks,
  initials, instrumentLabel, originLabel, liveTrackId, loadStatusLabel, loopAround, loopFromBars, loopLabel, loopToBars, moveTrack, rememberLoop, rememberedLoop, nameFromFile, orderChanged, peopleWithAccess, shareSummary, plural, presetValue, timelineLength, toggleMonitoring,
  tempoLabel, trackChanges, twoDigits, MIX_FIELDS, usesPreset, usesTrackPreset, withInstrument, defaultPresetFields, SHARE_ROLES, CONTRIBUTIONS_VISIBILITIES} from './ProjectsModel.js';

const LAST_PROJECT_KEY = 'nam-a2-wam.project';
const LINKED_PROJECT_KEY = 'nam-a2-wam.linked-project'; // from a share email, until signed in
const LOOPS_KEY = 'nam-a2-wam.project-loops'; // each project's loop, in bars (this browser only)

// The shared-project email links to the rack with ?project=<id>: that project
// becomes the one to open and the URL drops the parameter. The link waits in
// this browser until someone is signed in, since signing in reloads /rack/
// without it. Returns whether a linked project waits to be opened.
export function takeLinkedProject({location = globalThis.location, history = globalThis.history, storage = globalThis.localStorage} = {}) {
  const url = new URL(location.href);
  const id = url.searchParams.get('project');
  if (!id) { try { return Boolean(storage?.getItem(LINKED_PROJECT_KEY)); } catch { return false; } }
  try { storage?.setItem(LINKED_PROJECT_KEY, id); } catch { /* Opens Home instead. */ }
  url.searchParams.delete('project');
  history.replaceState(history.state, '', url);
  return true;
}
// The saved tracks, in the order of the current ones.
const moveAll = (saved, current) => current.map((track) => saved.find((entry) => entry.id === track.id)).filter(Boolean);

const element = (tag, properties = {}) => Object.assign(document.createElement(tag), properties);
// 3:05, or 1:02:09 past an hour.
const formatDuration = (seconds) => {
  const total = Math.round(seconds), hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, rest = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};

export class ProjectsWorkspace extends EventTarget {
  // api: AccountApi (null without accounts); account: Account (sign in/out);
  // requestSignIn(): opens the sign-in dialog; report(text, error): toasts;
  // player: ProjectPlayer; createRenderer(options): a WaveSurfer renderer;
  // liveInputEnabled(): whether the live guitar is on (for input monitoring).
  constructor({api = null, account = null, requestSignIn = () => {}, report = () => {}, player = null,
    createRenderer, liveInputEnabled = () => true, openLinked = false, youtubeImport = true, root = document, storage = globalThis.localStorage}) {
    super();
    Object.assign(this, {api, account, requestSignIn, report, player, storage, openLinked, youtubeImport});
    this.$ = (id) => root.getElementById(id);
    this.projects = [];
    this.tempoDetection = new TempoDetection({onResult: result => {
      if(!this.tempoSource || this.tempoSource.projectId!==this.project?.id)return;
      this.tempoSource=null;
      if(result?.bpm)void this.applyEstimatedTempo(result.bpm);
    }});
    this.project = null;
    this.saved = null; // the project as last loaded or saved
    this.selectedId = null;
    this.presets = []; // the user's account presets, for the inspector
    this.history = new StudioHistory({changed: () => {this.recording?.takeHistory?.collect();this.recording?.renderTakes?.();this.renderHistory();}});
    this.isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
    this.$('projectUndo').onclick = () => this.runHistory(false);
    this.$('projectRedo').onclick = () => this.runHistory(true);
    root.addEventListener?.('keydown', event => {
      const action = historyShortcut(event, {mac: this.isMac, visible: Boolean(this.$('projectTimeline').offsetParent), blocked: this.historyBlocked});
      if (!action || !this.history[action === 'undo' ? 'undoLabel' : 'redoLabel']) return;
      event.preventDefault(); void this.runHistory(action === 'redo');
    });
    this.timeline = new ProjectTimeline(this.$('projectTracks'), {
      root: this.$('projectTimeline'), ruler: this.$('projectRuler'), createRenderer,
      onSeek: (seconds) => this.player?.seek(seconds),
      onRetry: () => this.retryAudio(),
      onTake: (id, value) => this.recording?.chooseTake(id, value),
      onLoop: (region) => this.setLoop({enabled: true, ...region}),
      onLoopPreview: (preview, dragging) => this.renderLoopTimes(preview, dragging),
      onSelect: (id) => this.select(id),
      onChange: (id, fields) => this.updateTrack(id, fields),
      onEdit: (id) => this.editTrackDialog(id),
      onDelete: (id) => this.deleteTrack(id),
      onSeparate: (id) => void this.separationView?.chooseModel({sourceId: id}),
      onGestureStart: key => { if (this.historyGesture?.key !== key) this.historyGesture = {key}; },
      onGestureEnd: () => { this.historyGesture = null; },
      onMove: (id, index) => {
        this.selectedId = id;
        const visible=moveTrack(this.displayTracks,id,index), order=[...this.project.tracks];
        let next=0;
        this.setTracks(order.map(track=>visible.some(entry=>entry.id===track.id)?visible[next++]:track), {label: 'Reorder track'});
      },
      onArm: (id) => { this.select(id); void this.recording?.act(() => this.recording.arm()); },
      onMonitor: (id) => {
        const track = this.project?.tracks.find(track => track.id === id);
        if(this.recording?.busy){if(this.recording.armedId===id)void this.recording.act(()=>this.recording.monitor());return;}
        if (track?.origin === 'personal' && this.recording && !track.inputMonitoring) {
          this.select(id); void this.recording.act(() => this.recording.monitor()); return;
        }
        this.setTracks(toggleMonitoring(this.project.tracks, id));
        if (this.selectedTrack?.inputMonitoring && !liveInputEnabled()) this.report('Input monitoring: enable live input to play through this track.', true);
      },
    });
    this.$('projectNew').onclick = () => this.createProjectDialog();
    this.$('projectImport').onclick = () => this.importAudioDialog();
    this.$('projectMenuImport').onclick = () => this.importAudioDialog();
    this.$('projectEdit').onclick = () => this.editProjectDialog();
    if(this.$('projectTimelineTempo'))this.$('projectTimelineTempo').onclick=()=>{if(this.owned)void this.editProjectDialog();};
    this.$('projectSave').onclick = () => this.save();
    this.mixExporter = new StudioMixExporter({api});
    if (this.$('studioUseMix')) this.$('studioUseMix').onclick = () => void this.confirmMixExport();
    this.$('projectShare').onclick = () => this.shareDialog();
    this.$('projectLeave').onclick = () => this.leave();
    this.$('projectDelete').onclick = () => void this.deleteProject();
    this.$('projectResetMix').onclick = () => void this.backToSharedMix();
    this.$('projectAddTrack').onclick = () => this.addTrackDialog();
    this.$('projectEmptyAddTrack').onclick = () => this.addTrackDialog();
    this.$('projectEmptyImport').onclick = () => this.importAudioDialog();
    this.$('projectsEmptyAction').onclick = () => this.emptyAction?.();
    this.$('projectPlay').onclick = () => (this.player?.playing ? this.player.pause() : this.player?.play());
    if(this.$('projectMasterVolume'))this.$('projectMasterVolume').oninput=event=>this.player?.setMasterVolume(Number(event.target.value)/100);
    this.$('projectRewind').onclick = () => this.player?.stop();
    // A click on a transport button leaves the focus where it was (Chrome would show the ring at the next
    // key press, e.g. Space); Tab still reaches them.
    for (const id of ['projectRewind', 'projectPlay', 'projectRecord'])
      this.$(id)?.addEventListener('mousedown', event => event.preventDefault());
    this.$('projectLoop').onclick = () => this.toggleLoop();
    this.$('projectLoopReset').onclick = () => this.player?.duration && this.setLoop({enabled: false, start: 0, end: 0});
    const zoomInput = this.$('projectTimelineZoom');
    const zoomValue = this.$('projectTimelineZoomValue');
    if (zoomInput) {
      zoomInput.oninput = () => {
        const scale = Number(zoomInput.value) || 1;
        if (zoomValue) zoomValue.textContent = `${Number.isInteger(scale) ? scale : scale.toFixed(2).replace(/0$/u, '')}×`;
        const vp = this.$('projectTrackViewport');
        const dur = this.player?.duration || 0;
        const frac = dur > 0 ? Math.max(0, Math.min(1, (this.player?.position || 0) / dur)) : 0;
        this.timeline.setZoom(scale);
        if (vp && scale > 1 && dur > 0) {
          const maxScroll = Math.max(0, vp.scrollWidth - vp.clientWidth);
          vp.scrollLeft = Math.max(0, Math.min(maxScroll, frac * vp.scrollWidth - vp.clientWidth * 0.5));
        } else if (vp && scale <= 1) {
          vp.scrollLeft = 0;
        }
      };
    }
    root.addEventListener?.('keydown',event=>{
      if(!armShortcut(event,{visible:Boolean(this.$('projectTimeline').offsetParent),busy:this.recording?.busy,dialog:Boolean(root.querySelector?.('dialog[open]'))}))return;
      if(this.recording){event.preventDefault();void this.recording.act(()=>this.recording.arm());}
    });
    // L toggles the loop while the timeline is shown, unless typing in a field.
    root.addEventListener?.('keydown', (event) => {
      if (event.key.toLowerCase() !== 'l' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest?.('input, textarea, select, [contenteditable]') || !this.$('projectTimeline').offsetParent) return;
      event.preventDefault();
      this.toggleLoop();
    });
    // The track area is focusable to scroll with the keyboard. A click focuses it too, and Chrome then
    // shows its focus ring at the first key press: keep the ring for focus that came from Tab.
    // Leaving the browser tab blurs it too, and Chrome restores the focus on return: keep the
    // pointer mark across that round trip (the page no longer has focus during such a blur).
    const viewport = this.$('projectTrackViewport');
    viewport?.addEventListener('pointerdown', () => { viewport.dataset.pointerFocus = ''; });
    viewport?.addEventListener('blur', () => { if (document.hasFocus()) delete viewport.dataset.pointerFocus; });
    player?.addEventListener('statechange', () => this.renderTransport());
    player?.addEventListener('progress', () => this.renderLoading());
    player?.addEventListener('load', ({detail: {id, buffer}}) => {
      this.maybeDetectTempo(id,buffer);
      const wave = this.timeline.waves.get(id);
      const recording = this.project?.tracks.find(track => track.id === id)?.recording;
      if (wave?.peaks && recording?.sessionId && wave.recordingSessionId === recording.sessionId) { this.renderLength(); return; }
      const stored = this.project?.tracks.find(track => track.id === id)?.waveform;
      this.timeline.setWave(id, {peaks: stored ? Float32Array.from(stored.peaks) : buildWaveformPeaks([buffer], buffer.length), duration: buffer.duration});
      this.renderLength();
    });
    player?.addEventListener('error', ({detail: {id, error}}) => {
      this.timeline.setWave(id, {state: 'error'});
      const track = this.project?.tracks.find((entry) => entry.id === id);
      this.report(`${track?.audio?.filename ?? 'Audio'} not loaded: ${error.message}`, true);
    });
    if (player && this.$('studioSeparation')) {
      this.separationView = new StudioSeparationView(this);
      this.separation = this.separationView.controller;
      this.persistence = new SeparationPersistence({api});
    }
    if (player?.context?.createAnalyser) {
      this.trackMeters = new TrackMeters({context: player.context, player, timeline: this.timeline});
      const fader = this.$('projectMasterFader'), meter = this.$('projectMasterMeter'), ballistics = new MeterBallistics();
      if (fader && meter) this.trackMeters.onMaster = (left, right) => showLevel(fader, meter, ballistics, left, right);
    }
    this.tabAlign = new TabAlignPanel({workspace: this, player, root, report});
    account?.addEventListener('change', () => this.load());
  }

  attachRecording(options) { this.recording = new StudioRecording(this, options); if(this.trackMeters)this.trackMeters.inputFor=id=>this.recording.meterSource(id); }

  // TrackTones: one rack per guitar or bass track with a preset.
  attachTones(tones) {
    this.tones = tones;
    tones.addEventListener('change', ({detail: {id}}) => {
      const track = this.project?.tracks.find((entry) => entry.id === id);
      if (track) this.timeline.update(track, id === this.selectedId);
      if (id === this.selectedId) this.renderInspector();
    });
    tones.addEventListener('error', ({detail: {id, error}}) => {
      const track = this.project?.tracks.find((entry) => entry.id === id);
      this.report(`${track?.name ?? 'Track'}: preset not loaded (${error.message}); the track plays dry.`, true);
    });
    this.syncPlayer();
  }

  // A preset of mine was created, saved, renamed or deleted in the rack dock: the
  // inspector lists it again, and its tracks play it as saved. A deleted
  // preset leaves its tracks without one, as the server does.
  async presetChanged({action, id, state}) {
    if (action === 'delete' && this.project) {
      this.history?.clear();
      const unset = (tracks) => tracks.map((track) => (track.presetId === id ? {...track, presetId: null, presetName: null} : track));
      this.saved.tracks = unset(this.saved.tracks);
      if (this.project.tracks.some((track) => track.presetId === id)) this.setTracks(unset(this.project.tracks), {label: null});
    }
    if (action === 'update' && state) this.tones?.refresh(`account:${id}`);
    try { this.presets = await this.api.listPresets(); }
    catch (error) { return this.report(`Presets not refreshed: ${error.message}`, true); }
    for (const track of this.project?.tracks ?? []) this.timeline.update(track, track.id === this.selectedId);
    this.renderInspector();
  }

  get available() { return Boolean(this.api?.available && this.account); }
  get signedIn() { return Boolean(this.account?.signedIn); }
  get owned() { return Boolean(this.project?.owned); }
  // What the user may do in the open project, from their role
  // (docs/PROJECT_SHARING.md). Project settings, sharing, separation and
  // export stay with the owner (owned).
  get permissions() { const owned = this.owned; return this.project?.permissions ?? {role: owned ? 'owner' : 'viewer', editProject: owned, addTracks: owned, editAllTracks: owned}; }
  get canAddTracks() { return Boolean(this.project && this.permissions.addTracks); }
  get canReorder() { return Boolean(this.project && this.permissions.editAllTracks); }
  // The name of whoever added the track, when it is someone else; nothing on yours or on tracks with no author.
  authorLabel(track) {
    return track?.creatorName && track.creatorId !== this.account?.user?.id ? track.creatorName : '';
  }

  canEditTrack(track) {
    const {editAllTracks, addTracks} = this.permissions;
    return Boolean(track && this.project && (editAllTracks || (addTracks && track.creatorId != null && track.creatorId === this.account?.user?.id)));
  }
  // Unsaved track edits: savable on tracks the user may edit; ownMix, the mix
  // of a track they cannot edit, saved for them only; local, what stays a try
  // there (input monitoring).
  trackEdits(saved = this.saved?.tracks, tracks = this.project?.tracks ?? []) {
    const savable = [], ownMix = [], local = [];
    for (const edit of trackChanges(saved, tracks)) {
      if (this.canEditTrack(tracks.find((track) => track.id === edit.id))) { savable.push(edit); continue; }
      const mix = Object.fromEntries(Object.entries(edit.changes).filter(([key]) => MIX_FIELDS.includes(key)));
      const rest = Object.fromEntries(Object.entries(edit.changes).filter(([key]) => !MIX_FIELDS.includes(key)));
      if (Object.keys(mix).length) ownMix.push({id: edit.id, changes: mix});
      if (Object.keys(rest).length) local.push({id: edit.id, changes: rest});
    }
    return {savable, ownMix, local};
  }
  // A track the user hears with their own mix, saved or not.
  hasOwnMix(track) {
    return Boolean(track && !this.canEditTrack(track) && (track.sharedMix || this.trackEdits().ownMix.some((edit) => edit.id === track.id)));
  }
  get displayTracks() { return this.separation?.viewTracks ?? timelineTracks(this.project); }
  get pendingSeparation() { return Boolean(this.owned && this.separation?.result?.engine.complete && this.separation.result.engine.availableFrames); }
  get selectedTrack() { return this.displayTracks.find((track) => track.id === this.selectedId) ?? null; }

  // Unsaved edits the user may save (a viewer saves their own mix).
  get dirty() {
    if (!this.project || !this.saved) return false;
    return Boolean(this.recording?.pending.size || this.recording?.loopReview) || Boolean(this.hasPendingSoundExport?.()) || Boolean(this.tabAlign?.dirty) || this.project.name !== this.saved.name || this.project.bpm !== this.saved.bpm || this.project.bpmSource !== this.saved.bpmSource || signatureOf(this.project.timeSignature) !== signatureOf(this.saved.timeSignature)
      || (this.canReorder && orderChanged(this.saved.tracks, this.project.tracks)) || this.trackEdits().savable.length > 0 || this.trackEdits().ownMix.length > 0;
  }

  async load() {
    this.recording?.clear();
    const epoch=this.accountLoadEpoch=(this.accountLoadEpoch??0)+1;
    this.saving = false;
    this.history?.clear();
    this.audioImportDialog?.close();
    this.setProject(null);
    this.projects = [];
    this.presets = [];
    if (this.available && this.signedIn) {
      // A later load (the account changed meanwhile) wins: this answer is another user's.
      let lists = null, failure = null;
      try { lists = await Promise.all([this.api.listProjects(), this.api.listPresets()]); }
      catch (error) { failure = error; }
      if (epoch !== this.accountLoadEpoch) return;
      if (lists) [this.projects, this.presets] = lists;
      else this.report(`Projects not loaded: ${failure.message}`, true);
    }
    // Studio opens on Home; only a shared-project link (takeLinkedProject) opens one, once signed in.
    const linked = this.openLinked ? this.linkedProject() : null;
    if (this.signedIn && this.openLinked) { this.openLinked = false; this.forgetLinkedProject(); }
    const target = linked && this.projects.find((project) => String(project.id) === linked);
    if (target) await this.open(target.id, {confirm: false});
    else { this.render(); this.dispatchEvent(new CustomEvent('change', {detail: {project: null}})); }
  }

  // Back to Home: closes the open project, after confirming unsaved work. Returns whether it closed.
  async home() {
    if (!this.project) { this.render(); return true; }
    if (this.saving || this.recording?.busy) return false;
    if (this.dirty) {
      const discard = await confirmDialog({title: 'Discard unsaved changes?', message: `“${this.project.name}” has unsaved changes.`, confirmLabel: 'Discard', danger: true});
      if (!discard) return false;
    }
    if (!await this.confirmPreviewDiscard()) return false;
    this.setProject(null);
    this.render();
    this.dispatchEvent(new CustomEvent('change', {detail: {project: null}}));
    return true;
  }

  async open(id, {confirm = true, historyLabel = null} = {}) {
    if (this.saving || this.recording?.busy) return this.renderHome();
    if (confirm && this.dirty && String(id) !== String(this.project?.id)) {
      const discard = await confirmDialog({title: 'Discard unsaved changes?', message: `“${this.project.name}” has unsaved changes.`,
        confirmLabel: 'Discard', danger: true});
      if (!discard) return this.render();
    }
    if (confirm && String(id) !== String(this.project?.id) && !await this.confirmPreviewDiscard()) return this.render();
    try {
      const epoch=this.accountLoadEpoch,accountId=this.account?.user?.id;
      const project=await this.api.getProject(id);
      if(epoch!==this.accountLoadEpoch || accountId!==this.account?.user?.id)return;
      this.setProject(project, {historyLabel});
      this.remember(id);
    } catch (error) {
      this.report(`Project not opened: ${error.message}`, true);
    }
    this.render();
    this.dispatchEvent(new CustomEvent('change', {detail: {project: this.project}}));
  }

  async confirmSavedMixDiscard() {
    if (!this.dirty) return true;
    const project = this.project, epoch = this.accountLoadEpoch;
    const discard = await confirmDialog({title:'Discard unsaved mix?', message:'Save project first to keep your mixer changes.',confirmLabel:'Discard changes', danger: true});
    if (this.project !== project || this.accountLoadEpoch !== epoch) return false;
    if (discard) this.history?.clear();
    return discard;
  }

  async confirmPreviewDiscard() {
    if (this.saving) return false;
    if (!this.separation?.result && !this.separation?.busy) return true;
    return confirmDialog({title: 'Leave instrument preview?', confirmLabel: 'Continue', message: 'This stops the separation and discards its temporary preview, which is only in RAM. Your saved project and original audio are preserved.'});
  }

  setProject(project, {historyLabel = null, preserveHistory = false} = {}) {
    const beforeLayout = historyLabel && this.history && project?.id === this.project?.id ? this.layoutState() : null;
    if (!beforeLayout && !preserveHistory) this.history?.clear();
    this.historyGesture = null;
    if (project?.id !== this.project?.id) {
      this.tempoDetection?.cancel();this.tempoSource=null;this.pendingTempo=null;
      this.recording?.clear();
      this.mixExporter?.invalidate();
      if (this.$?.('studioExportRange')) this.$('studioExportRange').value='song';
      this.separation?.stop({reset: true});
      this.player?.stop();
      this.player?.setLoop(loopFromBars(project && rememberedLoop(this.loops(), project.id), project?.bpm, project?.timeSignature));
    }
    this.project = project;
    this.saved = project && structuredClone(project);
    if (beforeLayout) this.rememberLayout(beforeLayout, historyLabel);
    this.separation?.restore(project);
    if (!project?.tracks.some((track) => track.id === this.selectedId)) this.selectedId = project?.tracks[0]?.id ?? null;
  }

  // Local edit of the open project (name, bpm): saved by save().
  edit(attributes) {
    if (this.saving || this.history?.busy || this.recording?.busy) return;
    const before = this.historyState();
    const bars = loopToBars(this.player?.loop, this.project.bpm, this.project.timeSignature);
    Object.assign(this.project, attributes);
    // The loop keeps its bars at the new tempo.
    if (this.player && this.player.loop.end > this.player.loop.start) this.player.setLoop(loopFromBars(bars, this.project.bpm, this.project.timeSignature));
    this.rememberEdit(before, 'Edit project');
    this.render();
  }

  // The live guitar follows the selection (liveTrackId()).
  select(id) {
    if (id === this.selectedId || this.saving || this.recording?.busy) return;
    this.selectedId = id;
    for (const track of this.displayTracks) this.timeline.update(track, track.id === id);
    this.syncPlayer();
    this.renderInspector();
  }

  // Local edit of a track; the row is updated in place (a fader keeps its drag).
  updateTrack(id, fields) {
    if (this.saving || this.history?.busy || this.recording?.busy) return;
    if (this.separation?.updateTrack(id, fields)) {
      this.timeline.update(this.separation.result.tracks.find(track => track.id === id), id === this.selectedId);
      this.renderInspector();
      return;
    }
    const track = this.project.tracks.find(entry => entry.id === id);
    if (track?.presetSnapshot && !('presetSnapshot' in fields) && ('presetId' in fields || 'factoryPreset' in fields)) fields = {...fields, presetSnapshot: null, snapshotId: null};
    const field = Object.keys(fields)[0];
    const verb = {volume: 'Volume', pan: 'Pan', mute: 'Mute', solo: 'Solo', presetId: 'Preset', factoryPreset: 'Preset'}[field] ?? 'Edit';
    this.setTracks(this.project.tracks.map((track) => (track.id === id ? {...track, ...fields} : track)), {label: `${verb} ${track?.name ?? 'track'}`});
  }

  setTracks(tracks, {label = 'Edit tracks'} = {}) {
    if (this.saving || this.history?.busy || this.recording?.busy) return;
    const before = this.historyState();
    this.project.tracks = tracks;
    this.syncSeparationTracks();
    this.rememberEdit(before, label);
    this.timeline.order(this.displayTracks);
    for (const track of tracks) this.timeline.update(track, track.id === this.selectedId);
    this.syncPlayer();
    this.renderHeader();
    this.renderInspector();
    this.dispatchEvent(new CustomEvent('tracks', {detail: {tracks}}));
  }

  // Back to the shared mix on every track the user cannot edit: their saved
  // own mixes are deleted at once, unsaved ones dropped. Edits of their own
  // tracks stay.
  async backToSharedMix() {
    if (this.saving || !this.project) return;
    const project = this.project, epoch = this.accountLoadEpoch;
    const shared = new Map(), saved = new Map(this.saved.tracks.map((track) => [track.id, track]));
    this.saving = true; this.render();
    try {
      for (const track of project.tracks.filter((entry) => entry.sharedMix && !this.canEditTrack(entry))) {
        const reset = await this.api.resetTrackMix(project.id, track.id);
        if (this.project !== project || this.accountLoadEpoch !== epoch) return;
        shared.set(track.id, reset);
      }
      const values = (track) => {
        const source = shared.get(track.id) ?? saved.get(track.id) ?? track;
        return Object.fromEntries(MIX_FIELDS.map((key) => [key, source[key]]));
      };
      const reset = (track) => (this.canEditTrack(track) ? track : {...track, ...values(track), sharedMix: undefined});
      this.saved.tracks = this.saved.tracks.map(reset);
      this.saving = false;
      this.setTracks(project.tracks.map(reset), {label: null});
      this.report('Back to the shared mix');
    } catch (error) {
      if (this.project === project) this.report(`Mix not reset: ${error.message}`, true);
    } finally {
      if (this.project === project && this.accountLoadEpoch === epoch) { this.saving = false; this.render(); }
    }
  }

  // The Studio displays the separation's copies of the track list
  // (displayTracks): refresh them whenever project.tracks is replaced, or the
  // player is handed stale tracks (e.g. a saved take's revoked blob: URL).
  syncSeparationTracks() {
    if (!this.separation) return;
    this.separation.projectTracks = this.project.tracks;
    if (this.separation.savedTracks) this.separation.savedTracks.splice(0, this.separation.savedTracks.length, ...timelineTracks(this.project));
  }

  // Recording uses one persisted project deck. Promote a stopped preview with
  // the existing lossless/idempotent save path; never discard its instruments.
  async prepareRecordingBacking() {
    const c = this.separation;
    if (!c?.result) return;
    if (c.busy || !c.result.engine.complete) throw Error('Stop separation before arming a guitar track.');
    if (!c.result.engine.availableFrames) {
      c.stop({reset: true}); this.render();
      this.report('No separated audio was produced; recording will use the original project audio.'); return;
    }
    const projectId = this.project?.id, epoch = this.accountLoadEpoch;
    this.report('Keeping the separated instruments as project tracks before editing or recording…');
    await this.save();
    if (this.project?.id !== projectId || this.accountLoadEpoch !== epoch || c.result) throw Error('Instruments could not be saved. The partial result is kept; retry Save project before arming.');
  }

  async save() {
    if (this.saving || this.recording?.busy) return false;
    if (!this.dirty && !this.pendingSeparation) return true;
    // Scope choices belong to explicit project saving in Studio, never FX return.
    const savingProject=this.project,savingEpoch=this.accountLoadEpoch,savingReview=this.recording?.loopReview;
    if(this.prepareSoundSave&&!await this.prepareSoundSave())return false;
    if(this.saving||this.recording?.busy||this.project!==savingProject||this.accountLoadEpoch!==savingEpoch)return false;
    let success=false;this.saving = true;
    this.render();
    try {
      const {project, saved} = this;
      await this.recording?.save();
      if (this.owned && (project.name !== saved.name || project.bpm !== saved.bpm || project.bpmSource !== saved.bpmSource || signatureOf(project.timeSignature) !== signatureOf(saved.timeSignature))) {
        Object.assign(saved, await this.api.updateProject(project.id, {name: project.name, bpm: project.bpm, bpmSource: project.bpmSource ?? 'user', timeSignature: signatureOf(project.timeSignature)}), {tracks: saved.tracks});
      }
      if (this.canReorder && orderChanged(saved.tracks, project.tracks)) {
        await this.api.reorderTracks(project.id, project.tracks.map((track) => track.id));
        saved.tracks = moveAll(saved.tracks, project.tracks);
      }
      const edits = this.trackEdits(saved.tracks, project.tracks);
      for (const {id, changes} of edits.savable) {
        const track = await this.api.updateTrack(project.id, id, changes);
        saved.tracks = saved.tracks.map((entry) => (entry.id === id ? track : entry));
      }
      // Own mixes come back with the shared values (sharedMix) to return to.
      for (const {id, changes} of edits.ownMix) {
        const track = await this.api.setTrackMix(project.id, id, changes);
        saved.tracks = saved.tracks.map((entry) => (entry.id === id ? track : entry));
        project.tracks = project.tracks.map((entry) => (entry.id === id ? {...entry, sharedMix: track.sharedMix} : entry));
      }
      if (edits.ownMix.length) this.syncSeparationTracks();
      if (this.owned && this.tabAlign?.dirty) {
        const {tablature} = await this.tabAlign.saveToProject(project.id);
        saved.tablature = tablature;
        project.tablature = tablature;
        saved.hasTablature = Boolean(tablature);
        project.hasTablature = Boolean(tablature);
        saved.tablatureSynced = Boolean(tablature?.synced);
        project.tablatureSynced = Boolean(tablature?.synced);
        this.replaceSummary(project);
      }
      if (this.pendingSeparation) {
        const c = this.separation, result = c.result;
        const full = await this.persistence.save(result, c.models.find(model => model.id === result.modelId), c.effectiveBackend ?? c.backend,
          ({index,total,role,phase}) => c.setStatus(`Saving instruments · ${index+1}/${total} · ${role} · ${phase}`, index/total*100));
        // Sign-out/account changes can occur while an upload is in flight.
        // Never reopen the previous account's project from a late response.
        if (this.project !== project) throw Error('Project changed during saving; reopen it to check the saved result.');
        c.stop({reset:true});
        this.setProject(full, {historyLabel: 'Separate instruments'});
      }
      this.replaceSummary(this.project);
      try { await this.completeSoundSave?.(); }
      catch(error) { error.projectAudioSaved=true;throw error; }
      if(this.project===savingProject&&this.accountLoadEpoch===savingEpoch&&this.recording?.loopReview===savingReview)savingReview?.close();
      this.report(this.canAddTracks ? 'Project and audio saved' : 'Your mix saved');success=true;
    } catch (error) {
      if(!error.projectAudioSaved)this.separation?.setStatus(`Save interrupted: ${error.message}. Instruments remain in RAM; use Save project to retry.`);
      this.report(`${error.projectAudioSaved?'Project and audio saved; reusable preset not created yet. Retry Save project':'Project not saved'}: ${error.message}`, true);
    }
    this.saving = false;
    if(this.pendingTempo)void this.applyEstimatedTempo(this.pendingTempo);
    this.render();return success;
  }

  // A track row's Retry: reloads every saved audio that failed to load.
  retryAudio() {
    if (this.saving) return;
    for (const track of this.displayTracks) if (this.player?.channels.get(track.id)?.error) this.timeline.setWave(track.id,{state:'loading'});
    void this.player?.retryFailed();
  }

  // ⋯ › Export to play along: names the backing track saved in Play. Only a partial
  // instrument preview (separation stopped early) stays a session-only backing.
  async confirmMixExport() {
    const project = this.project;
    if (!project) return;
    const intro = `The current mix of “${project.name}” (volumes, pans, mutes and effects) becomes a backing track, opened in Play so you can play over it.`;
    if (this.separation?.mode === 'stems' && this.separation.result?.engine?.partial) {
      const confirmed = await confirmDialog({title: 'Export to play along?', confirmLabel: 'Export',
        message: `${intro} The separation is incomplete, so this backing track is temporary and lasts for this session.`});
      if (confirmed && this.project === project) await this.useMixInTone();
      return;
    }
    const unsaved = this.dirty || this.pendingSeparation || this.separation?.mode === 'stems';
    const name = await promptDialog({title: 'Export to play along?', label: 'Backing track name', confirmLabel: 'Export', maxLength: 80,
      value: mixExportName(project, this.$('studioExportRange').value),
      message: `${intro} It is saved in Play${unsaved ? '; the project itself stays unsaved' : ''}.`});
    if (name && this.project === project) await this.useMixInTone(name);
  }

  async useMixInTone(name = null) {
    if (!this.owned || this.saving || this.recording?.busy || this.separation?.busy) return;
    const project = this.project;
    this.saving = true; this.render();
    try {
      const preview=this.separation?.mode==='stems'?this.separation.result?.engine:null;
      const range = exportRange(preview?preview.availableFrames/44100:this.player.duration, this.player.loop, this.$('studioExportRange').value);
      const options={project,tracks:this.displayTracks,channels:this.player.channels,range,selection:this.$('studioExportRange').value,tailSeconds:Number(this.$('studioExportTail')?.value??2),name};
      if(preview?.partial){
        const epoch=this.accountLoadEpoch;
        const entry=await this.mixExporter.preview({project,tracks:this.displayTracks,channels:this.player.channels,range,engine:preview,selection:this.$('studioExportRange').value,tailSeconds:Number(this.$('studioExportTail')?.value??2)},
          (status,progress=null)=>this.separation?.setStatus(status,progress));
        if(this.project!==project||epoch!==this.accountLoadEpoch)throw new DOMException('Project or account changed during export','AbortError');
        if(await this.onUseMix?.(entry)===false)throw Error('Temporary backing could not be loaded.');
        this.report('Temporary mix ready in Play · project remains unsaved.');return;
      }
      // Unsaved work (changed mix, unsaved instruments) is saved in Play as a draft; the project stays unsaved.
      const draft=Boolean(preview||this.dirty||this.pendingSeparation),status=(text,progress=null)=>this.separation?.setStatus(text,progress);
      const entry = draft ? await this.mixExporter.exportDraft({...options,engine:preview},status) : await this.mixExporter.export({...options,separationId:null},status);
      if (this.project !== project) throw Error('Project changed during export. Find the backing track in Play.');
      await this.onUseMix?.(entry);
      this.report(`“${entry.title}” saved in Play${entry.manifest?.attenuation<1 ? ' · level reduced to prevent clipping' : ''}`);
    } catch(error) {
      this.separation?.setStatus(`Mix export stopped: ${error.message}`);
      this.report(error.message,true);
    } finally { this.saving = false; this.render(); }
  }

  chooseImportDestination(options = {}) {
    return audioImportDialog({project:this.project,...options});
  }

  async importFromTone(track, file = null, {destination = null} = {}) {
    if (this.importingTone || this.saving || !await this.ensureSignedIn() || !await this.confirmSavedMixDiscard() || !await this.confirmPreviewDiscard()) return false;
    if (this.importingTone) return false;
    this.importingTone = true;
    const epoch=this.accountLoadEpoch, accountId=this.account?.user?.id;
    try {
      if (!destination) {
        const selection = await this.chooseImportDestination({name:track.title});
        if (!selection) return false;
        destination = selection.destination;
      }
      if(epoch!==this.accountLoadEpoch || accountId!==this.account?.user?.id)return false;
      this.separation?.stop({reset:true});
      const project = await this.api.importBacking({...destination, ...(file ? {title:track.title} : {id:track.id})}, file);
      if(epoch!==this.accountLoadEpoch || accountId!==this.account?.user?.id)return false;
      if (!this.projects.some(entry=>entry.id===project.id)) this.projects.unshift(project);
      this.setProject(project, {historyLabel: 'Import audio'});this.requestTempo(project.importedTrackId);this.replaceSummary(project);this.remember(project.id);this.render();
      this.report('Audio ready in Studio.');
      void this.separationView?.chooseModel({sourceId:project.importedTrackId,allowUnseparated:true});return true;
    } catch(error) { this.report(`Audio not imported: ${error.message}`,true);return false; }
    finally {this.importingTone=false;}
  }

  async create({name, bpm, timeSignature}) {
    const project = await this.api.createProject({name, bpm, bpmSource: 'user', timeSignature:signatureOf(timeSignature)});
    this.projects.unshift({...project, trackCount: 0});
    await this.open(project.id, {confirm: false});
    return project;
  }

  // A shared viewer stops seeing the project (the owner can share it again).
  async leave() {
    const {project} = this;
    const owner = project.owner?.name || 'Its owner';
    const confirmed = await confirmDialog({title: 'Leave project?', confirmLabel: 'Leave', danger: true,
      message: `“${project.name}” will no longer be listed for you. ${owner} can share it with you again.`});
    if (!confirmed) return;
    try {
      await this.api.leaveProject(project.id);
      this.report(`You left “${project.name}”`);
      await this.load();
    } catch (error) {
      this.report(`Project not left: ${error.message}`, true);
    }
  }

  // Added and deleted tracks are saved at once; the saved copy follows, so
  // other unsaved edits stay unsaved.
  async addTrack({name, instrument, origin = 'personal', file}) {
    if (this.separation?.busy) throw Error('Stop separation before adding a track. The instrument preview will be preserved.');
    if (this.separation?.result) await this.prepareRecordingBacking();
    if (this.separation?.busy) throw Error('Stop separation before adding a track.');
    this.separation?.show?.('original');
    const {project} = this;
    const preset = origin === 'personal' ? defaultPresetFields(instrument) : {};
    const track = await this.api.createTrack(project.id, {name, instrument, origin, ...preset}, file);
    project.tracks = [...project.tracks, track];
    this.saved.tracks = [...this.saved.tracks, structuredClone(track)];
    this.selectedId = track.id;
    this.replaceSummary(project);
    this.rememberVisibility(track.id, true, `Add ${track.name}`, Boolean(track.audio));
    this.render();
    return track;
  }

  async deleteTrack(id, {confirm = confirmDialog} = {}) {
    const project = this.project, epoch = this.accountLoadEpoch;
    const track = timelineTracks(project).find(entry => entry.id === id);
    if (!this.canEditTrack(track) || this.saving || this.recording?.busy || this.separation?.busy || this.separation?.result) return;
    const confirmed = await confirm({title: 'Delete track?', confirmLabel: 'Delete', danger: true,
      message: this.recording?.pending.has(id)
        ? `Remove “${track.name}” from the timeline and mix? Its unsaved take stays in RAM while retained by Undo history (the last two audio operations).`
        : `Remove “${track.name}” from the timeline and mix? Its audio is kept in history. You can restore it from Options.`});
    if (!confirmed || this.project !== project || this.accountLoadEpoch !== epoch || !this.canEditTrack(track) || this.saving || this.recording?.busy || this.separation?.busy || this.separation?.result || !timelineTracks(project).some(entry=>entry.id===id)) return;
    if (await this.mutateTrackVisibility(id, false)) this.rememberVisibility(id, false, `Delete ${track.name}`, Boolean(track.audio));
  }

  async restoreTrack(id) {
    if (!this.canEditTrack(this.project?.tracks.find(track => track.id === id && track.removedAt)) || this.saving || this.recording?.busy || this.separation?.busy || this.separation?.result) return;
    const track = this.project.tracks.find(track => track.id === id);
    if (await this.mutateTrackVisibility(id, true)) this.rememberVisibility(id, true, `Restore ${track.name}`, Boolean(track.audio));
  }

  async mutateTrackVisibility(id, restore) {
    const project = this.project, epoch = this.accountLoadEpoch;
    this.saving = true;
    this.render();
    try {
      const changed = await this.api[restore ? 'restoreTrack' : 'deleteTrack'](project.id, id);
      if (this.project !== project || this.accountLoadEpoch !== epoch) return;
      // Keep unsaved names and mixer settings; only the removal is saved now.
      const merge = tracks => tracks.map(track => track.id === id ? {...track,
        removedAt: changed.removedAt, timelineVisible: changed.timelineVisible, inputMonitoring: false,
        ...(changed.updatedAt ? {updatedAt:changed.updatedAt} : {})} : track);
      project.tracks = merge(project.tracks);
      this.saved.tracks = merge(this.saved.tracks);
      this.recording?.takeHistory?.visibilityChanged(id,restore);
      this.separation?.restore(project);
      if (!timelineTracks(project).some(track => track.id === this.selectedId)) this.selectedId = timelineTracks(project)[0]?.id ?? null;
      this.replaceSummary(project);
      this.report(restore ? 'Track restored' : 'Track removed · Undo or restore it from Options');
      return true;
    } catch (error) {
      if (this.project === project && this.accountLoadEpoch === epoch) this.report(`Track not ${restore ? 'restored' : 'removed'}: ${error.message}`, true);
    } finally {
      if (this.project === project && this.accountLoadEpoch === epoch) { this.saving = false; this.render(); }
    }
  }

  renderRemovedTracks() {
    const container = this.$('studioRemovedTracks');
    if (!container) return;
    const tracks = this.project?.tracks.filter(track => track.removedAt && this.canEditTrack(track)) ?? [];
    container.hidden = !tracks.length;
    const select = this.$('studioRemovedTrack'), selected = select.value;
    select.replaceChildren(...tracks.map(track => element('option', {value: String(track.id), textContent: track.name})));
    if (tracks.some(track => String(track.id) === selected)) select.value = selected;
    const button = this.$('studioRestoreTrack');
    select.disabled = button.disabled = Boolean(this.saving || this.separation?.busy || this.separation?.result);
    button.onclick = () => this.restoreTrack(Number(select.value));
  }

  layoutState() {
    return {activeSeparationId: this.project?.activeSeparationId ?? null,
      tracks: this.project.tracks.filter(track => track.origin !== 'mix').map(track => ({id: track.id, visible: track.timelineVisible !== false, removed: Boolean(track.removedAt)}))};
  }

  rememberLayout(before, label) {
    const after = this.layoutState(), projectId = this.project.id, epoch = this.accountLoadEpoch;
    const changes = after.tracks.flatMap(next => {
      const previous = before.tracks.find(track => track.id === next.id) ?? {id: next.id, visible: false, removed: this.project.tracks.find(track => track.id === next.id)?.origin !== 'stem'};
      return previous.visible === next.visible && previous.removed === next.removed ? [] : [{id: next.id,
        before: {visible: previous.visible, removed: previous.removed}, after: {visible: next.visible, removed: next.removed}}];
    });
    if (!changes.length) return;
    const apply = async redo => {
      if (this.project?.id !== projectId || this.accountLoadEpoch !== epoch) throw Error('Project changed.');
      const result = await this.api.setTrackVisibility(projectId, {changes: redo ? changes : changes.map(change => ({id: change.id, before: change.after, after: change.before})),
        beforeSeparationId: redo ? before.activeSeparationId : after.activeSeparationId,
        afterSeparationId: redo ? after.activeSeparationId : before.activeSeparationId});
      if (this.project?.id !== projectId || this.accountLoadEpoch !== epoch) throw Error('Project changed.');
      const merge = tracks => tracks.map(track => {
        const changed = result.tracks.find(entry => entry.id === track.id);
        return changed ? {...track, timelineVisible: changed.timelineVisible, removedAt: changed.removedAt, inputMonitoring: false} : track;
      });
      this.project.tracks = merge(this.project.tracks); this.saved.tracks = merge(this.saved.tracks);
      this.project.activeSeparationId = this.saved.activeSeparationId = result.activeSeparationId;
      this.separation?.restore(this.project);
      this.selectedId = timelineTracks(this.project)[0]?.id ?? null;
      this.replaceSummary(this.project); this.render();
    };
    this.history.record({label, audio: true, undo: () => apply(false), redo: () => apply(true)});
  }

  get historyBlocked() {
    return !this.canAddTracks || Boolean(this.saving || this.recording?.busy || this.history?.busy || this.separation?.busy || this.separation?.result);
  }

  historyState() {
    return this.history && this.project && this.canAddTracks ? editState(this.project, this.player?.loop) : null;
  }

  rememberEdit(before, label) {
    if (!before || !label || this.historyBlocked) return;
    const projectId = this.project.id, epoch = this.accountLoadEpoch;
    this.history.record(editCommand(before, this.historyState(), {label, group: this.historyGesture,
      apply: (patch, side) => {
        if (this.project?.id !== projectId || this.accountLoadEpoch !== epoch) throw Error('Project changed.');
        this.applyHistoryPatch(patch, side);
      }}));
  }

  applyHistoryPatch(patch, side) {
    if (!patch) return;
    for (const change of patch.tracks) if (!this.project.tracks.some(track => track.id === change.id)) throw Error('Track changed; reopen the project.');
    for (const [field, values] of Object.entries(patch.project)) this.project[field] = values[side];
    this.project.tracks = this.project.tracks.map(track => {
      const change = patch.tracks.find(entry => entry.id === track.id);
      return change ? {...track, ...Object.fromEntries(Object.entries(change.fields).map(([key, values]) => [key, values[side]]))} : track;
    });
    if (patch.order) {
      const ids = patch.order[side], current = this.project.tracks;
      this.project.tracks = [...ids.map(id => current.find(track => track.id === id)).filter(Boolean), ...current.filter(track => !ids.includes(track.id))];
    }
    if (patch.loop && this.player) {
      this.player.setLoop(patch.loop[side]);
      try { this.storage?.setItem(LOOPS_KEY, JSON.stringify(rememberLoop(this.loops(), this.project.id, loopToBars(this.player.loop, this.project.bpm, this.project.timeSignature)))); } catch { /* Browser storage unavailable. */ }
    }
    if (this.separation) {
      this.separation.savedProject = this.project;
      this.syncSeparationTracks();
    }
    this.render();
  }

  async runHistory(redo) {
    if (this.historyBlocked) return false;
    this.historyGesture = null;
    const project = this.project, epoch = this.accountLoadEpoch;
    this.saving = true; this.render();
    try { return await this.history.step(redo); }
    catch (error) { this.report(`Cannot ${redo ? 'redo' : 'undo'}: ${error.message}`, true); return false; }
    finally { if (this.project === project && this.accountLoadEpoch === epoch) { this.saving = false; this.render(); } }
  }

  renderHistory() {
    if (!this.history) return;
    for (const [id, redo] of [['projectUndo', false], ['projectRedo', true]]) {
      const button = this.$(id); if (!button) continue;
      const label = redo ? this.history.redoLabel : this.history.undoLabel;
      const name = redo ? 'Redo' : 'Undo';
      const shortcut = this.isMac ? (redo ? '⌘⇧Z' : '⌘Z') : (redo ? 'Ctrl+Shift+Z / Ctrl+Y' : 'Ctrl+Z');
      button.hidden = !this.canAddTracks;
      button.disabled = this.historyBlocked || !label;
      button.setAttribute('aria-label', label ? `${name}: ${label}` : name);
      button.setAttribute('title', `${name}${label ? `: ${label}` : ''} (${shortcut})${this.separation?.result ? ' · Save project after separation to edit project history.' : ''}`);
      button.setAttribute('aria-keyshortcuts', this.isMac ? (redo ? 'Meta+Shift+Z' : 'Meta+Z') : (redo ? 'Control+Shift+Z Control+Y' : 'Control+Z'));
    }
  }

  rememberVisibility(id, restore, label, audio) {
    if (!this.history || this.history.busy) return;
    const projectId = this.project.id, epoch = this.accountLoadEpoch;
    const apply = async visible => {
      if (this.project?.id !== projectId || this.accountLoadEpoch !== epoch) throw Error('Project changed.');
      if (!await this.mutateTrackVisibility(id, visible)) throw Error('Track change was not applied.');
    };
    const take=this.recording?.pending.get(id)??this.recording?.takeHistory?.removed.get(id);
    this.history.record({label, audio, recordingTakes:take?[take]:[], undo: () => apply(!restore), redo: () => apply(restore)});
  }

  // Dialogs ------------------------------------------------------------------

  async createProjectDialog() {
    if (!(await this.ensureSignedIn()) || !await this.confirmPreviewDiscard()) return;
    const values = await projectDialog({title: 'Create a project', confirmLabel: 'Create project'});
    if (!values) return;
    try {
      await this.create(values);
      this.report(`“${values.name}” created`);
    } catch (error) {
      this.report(`Project not created: ${error.message}`, true);
    }
  }

  // Apply saves the name, tempo and time signature at once (outside Save project and Undo, like the
  // sharing visibility); other unsaved edits stay unsaved. A failure keeps the dialog open.
  async editProjectDialog() {
    if (!this.owned) return;
    await projectDialog({title: 'Edit project', confirmLabel: 'Apply', name: this.project.name, bpm: this.project.bpm, timeSignature: signatureOf(this.project.timeSignature),
      intro: 'Update the project name, tempo and time signature.', onSubmit: (values) => this.applyProjectSettings(values)});
  }

  async applyProjectSettings(values) {
    const project = this.project, saved = this.saved;
    if (!project || !saved || !this.owned) throw Error('No project open.');
    if (this.saving || this.history?.busy || this.recording?.busy) throw Error('Wait for the current save or recording to finish.');
    // Choosing a tempo makes it the user's; renaming leaves its origin alone.
    const bpmSource = values.bpm === project.bpm ? project.bpmSource ?? 'user' : 'user';
    const bars = loopToBars(this.player?.loop, project.bpm, project.timeSignature);
    const updated = await this.api.updateProject(project.id, {name: values.name, bpm: values.bpm, bpmSource, timeSignature: signatureOf(values.timeSignature)});
    if (this.project !== project || this.saved !== saved) return;
    const attributes = {name: updated.name, bpm: updated.bpm, bpmSource: updated.bpmSource, timeSignature: updated.timeSignature};
    for (const target of [project, saved]) Object.assign(target, attributes);
    // The loop keeps its bars at the new tempo.
    if (this.player && this.player.loop.end > this.player.loop.start) this.player.setLoop(loopFromBars(bars, project.bpm, project.timeSignature));
    this.replaceSummary?.(project);
    this.render();
    this.report(`“${project.name}” saved`);
  }

  async importAudioDialog() {
    // Without YouTube there is nothing to choose: go straight to the file.
    if (!this.youtubeImport) return this.importFileDialog();
    if (!await this.ensureSignedIn()) return;
    const {dialog, body} = createDialog({title:'Import audio'});
    const local = button('Import from a file', {primary:true});
    const youtube = button('Import from YouTube');
    local.onclick=()=>{dialog.close();void this.importFileDialog();};
    youtube.onclick=()=>{dialog.close();void this.youtubeImportDialog();};
    // One row, like Play's: the close button and a click outside dismiss it.
    body.append(element('p',{textContent:'Add audio to a project, with or without instrument separation.'}),actionsRow(youtube,local));
    dialog.showModal();
  }

  // Launch an import and follow it; the finished project opens by itself (Studio) or loads in Play.
  // From Play (onImported) the audio becomes a Play backing track: no Studio project to choose or create.
  // Only a running import is resumed on reopening: a finished one is already in the project list or My tracks.
  async youtubeImportDialog({onImported = null} = {}) {
    if (!await this.ensureSignedIn()) return;
    const {dialog,body,id}=createDialog({title:'Import from YouTube'});
    const form=element('form');
    const destination=onImported ? {root:element('div',{hidden:true}),read:()=>({target:'play'})} : importDestinationFields({project:this.project,id,name:'YouTube audio'});
    const url=element('input',{id:`${id}-url`,type:'url',required:true,placeholder:'https://www.youtube.com/watch?v=…',autocomplete:'off'});
    const label=element('label',{htmlFor:url.id,textContent:'Video URL'});
    const start=button('Import audio',{type:'submit',primary:true});
    // Cancel only once the script started: before that, the close button is enough
    // (the command expires). Open is a fallback when opening by itself was declined or failed.
    const cancel=button('Cancel import'),open=button(onImported ? 'Use in Play' : 'Open in Studio',{primary:true});
    const status=element('p',{role:'status',className:'host-help',textContent:'Checking server…'});
    const progress=element('progress',{max:100,hidden:true});
    // YouTube refuses the server: the user's Mac fetches the audio with this command.
    const mac=/Mac/.test(globalThis.navigator?.platform || globalThis.navigator?.userAgent || '');
    const commandText=element('code');
    const copy=button('Copy command',{primary:true});
    const command=element('div',{className:'youtube-import-command',hidden:true});
    command.append(
      element('p',{textContent:mac ? 'On this Mac, open Terminal, paste this command and press Return:' : 'On a Mac, open Terminal, paste this command and press Return. The script runs on macOS only for now; elsewhere, download the audio yourself and use Import from a file.'}),
      commandText,actionsRow(copy));
    copy.onclick=async()=>{
      try{await globalThis.navigator.clipboard.writeText(commandText.textContent);copy.textContent='Copied';}
      catch{copy.textContent='Select the command and copy it';}
    };
    let job=null,available=false,pending=false,closed=false,opening=false,openedId=null,retry=false;
    const render=value=>{
      job=value;const active=importActive(job),ready=job?.state==='ready'&&Boolean(job.projectId||job.backingTrackId);
      const script=job?.state==='waiting' ? youtubeImportCommand(job) : null;
      if(script!==null&&commandText.textContent!==script){commandText.textContent=script;copy.textContent='Copy command';}
      command.hidden=script===null;
      status.textContent=(ready ? (retry ? 'Audio ready.' : 'Audio ready · opening…') : script ? 'Waiting for the script… The command works once, within 20 minutes.' : job?.message || job?.state) || 'Ready. Up to 30 minutes / 100 MiB. Import audio you are allowed to use.';
      progress.hidden=!active||job?.state==='waiting';
      if(Number.isFinite(job?.progress))progress.value=job.progress;else progress.removeAttribute('value');
      form.hidden=active||ready||(pending&&!job);
      start.disabled=!available||active||pending;url.disabled=active||pending;destination.root.inert=active||pending;
      cancel.hidden=!active||job.state==='waiting';cancel.disabled=pending;
      open.hidden=!(ready&&retry);open.disabled=opening;
      if(ready&&openedId!==job.id){openedId=job.id;void openImported();}
    };
    const openImported=async()=>{
      if(opening||job?.state!=='ready')return;
      const imported=job,epoch=this.accountLoadEpoch;
      opening=true;retry=false;render(job);
      try {
        if (onImported) {
          status.textContent='Loading audio in Play…';
          await onImported(imported);
          if (this.accountLoadEpoch === epoch && !closed) dialog.close();
          return;
        }
        if(!await this.confirmSavedMixDiscard() || !await this.confirmPreviewDiscard()){retry=true;return;}
        if(!imported.projectId)throw Error('This import was saved in Play, in My tracks.');
        const target=imported.projectId;dialog.close();
        this.projects=await this.api.listProjects();this.separation?.stop({reset:true});await this.open(target,{confirm:false,historyLabel:'Import YouTube audio'});
        if(this.project?.id===target){this.requestTempo(imported.sourceTrackId);void this.separationView?.chooseModel({sourceId:imported.sourceTrackId,allowUnseparated:true});}
      } catch (error) {
        retry=true;
        if(closed)this.report(error.message,true);else status.textContent=error.message;
      } finally {
        opening=false;
        if(!closed){const message=retry&&status.textContent;render(job);if(message&&message!=='Audio ready · opening…')status.textContent=message;}
      }
    };
    const watcher=new AudioImportWatcher({api:this.api,onChange:render});
    this.audioImportDialog?.close();this.audioImportDialog=dialog;
    form.append(label,url,destination.root,actionsRow(start));
    body.append(form,command,status,progress,actionsRow(cancel,open));
    dialog.addEventListener('close',()=>{closed=true;watcher.stop();if(this.audioImportDialog===dialog)this.audioImportDialog=null;},{once:true});
    cancel.onclick=async()=>{
      pending=true;render(job);watcher.stop();
      try{const value=await this.api.cancelAudioImport(job.id);if(!closed)watcher.watch(value);}
      catch(error){if(!closed)job={...job,state:'error',message:error.message};}
      finally{pending=false;if(!closed)render(job);}
    };
    form.onsubmit=async event=>{
      event.preventDefault();if(start.disabled)return;
      pending=true;render(job);
      try{const value=await this.api.startAudioImport(url.value.trim(),destination.read());if(!closed)watcher.watch(value);}
      catch(error){if(!closed){pending=false;render(job);status.textContent=error.message;}}
      finally{pending=false;if(!closed){start.disabled=!available||importActive(job);url.disabled=importActive(job);}}
    };
    open.onclick=()=>void openImported();
    dialog.showModal();start.disabled=true;cancel.hidden=open.hidden=true;
    try{
      const [capabilities,jobs]=await Promise.all([this.api.audioImportCapabilities(),this.api.listAudioImports()]);
      if(closed)return;
      available=capabilities.available;
      const running=jobs.find(importActive);
      if(running)watcher.watch(running);else render(null);
      if(!available)status.textContent='YouTube import is not enabled for your account. Import an audio file instead.';
    }catch(error){if(!closed)status.textContent=error.message;}
  }

  async importFileDialog() {
    if (!await this.ensureSignedIn()) return;
    const epoch=this.accountLoadEpoch,accountId=this.account?.user?.id;
    const selection = await this.chooseImportDestination({fileRequired:true});
    if (!selection?.file || epoch!==this.accountLoadEpoch || accountId!==this.account?.user?.id) return;
    await this.importFromTone({title:nameFromFile(selection.file.name)},selection.file,{destination:selection.destination});
  }

  async addTrackDialog() {
    if (!this.canAddTracks || this.saving) return;
    if (this.separation?.busy) { this.report('Stop separation before adding a track. Its partial instruments will be kept.', true); return; }
    const projectId = this.project.id, epoch = this.accountLoadEpoch;
    const values = await trackDialog({eyebrow: this.project.name, defaultName: (instrument) => defaultTrackName(instrument, this.project.tracks)});
    if (!values || this.project?.id !== projectId || this.accountLoadEpoch !== epoch) return;
    try {
      const track = await this.addTrack({...values, name: values.name || defaultTrackName(values.instrument, this.project.tracks)});
      this.report(`${track.name} added`);
    } catch (error) {
      this.report(`Track not added: ${error.message}`, true);
    }
  }

  async editTrackDialog(id) {
    const track = this.project.tracks.find((entry) => entry.id === id);
    if (!this.canEditTrack(track)) return;
    const values = await editTrackDialog({track, eyebrow: this.project.name});
    if (values) this.setTracks(this.project.tracks.map((entry) => (entry.id === id ? withInstrument({...entry, name: values.name}, values.instrument) : entry)), {label: `Edit ${track.name}`});
  }

  // Shares with a role, saved at once: add by email (an email with no account
  // gets an invitation, listed as pending until their first sign-in), change
  // the role or remove per person, and choose who sees the contributors' tracks.
  async shareDialog() {
    if (!this.owned) return;
    const {project} = this;
    project.shares ??= [];
    project.invitations ??= [];
    const {dialog, body, id} = createDialog({title: 'Share project', eyebrow: project.name, className: 'project-dialog share-dialog'});
    const form = element('form', {className: 'share-add'});
    const email = element('input', {id: `${id}-email`, type: 'email', required: true, placeholder: 'name@example.com', autocomplete: 'off'});
    const submit = button('Share', {type: 'submit', primary: true});
    const newRole = roleSelect(`${id}-role`, 'viewer', 'Role of the person you share with');
    const row = element('div', {className: 'share-add-row'});
    row.append(email, newRole.wrapper, submit);
    const error = element('p', {className: 'share-error', role: 'alert', hidden: true});
    // The roles are explained in a tooltip next to the label, not in the dialog body.
    const roles = document.createElement('tl-help');
    roles.setAttribute('label', 'About roles');
    const roleList = element('ul', {className: 'share-roles'});
    roleList.append(...SHARE_ROLES.map(({label, help}) => {
      const item = element('li');
      item.append(element('strong', {textContent: label}), ` · ${help}`);
      return item;
    }));
    roles.append(roleList);
    const labelRow = element('div', {className: 'share-label-row'});
    labelRow.append(element('label', {htmlFor: email.id, textContent: 'Email'}), roles);
    form.append(labelRow, row, error);
    const heading = element('h3', {className: 'share-list-title'});
    const list = element('ul', {className: 'share-list'});
    const empty = element('p', {className: 'host-help', textContent: 'Only you can open this project.'});
    const changed = () => {
      this.replaceSummary(project);
      this.renderHeader();
      renderList();
    };
    const roleLabel = (role) => SHARE_ROLES.find((entry) => entry.id === role)?.label.toLowerCase();
    // A member (share) or a pending invitation: same row, its own API calls and wording.
    const person = (entry, pending) => {
      const item = element('li', {className: `share-person${pending ? ' pending' : ''}`});
      const who = entry.name || entry.email;
      const text = element('span', {className: 'share-person-text'});
      text.append(element('strong', {textContent: who, title: entry.email}));
      if (pending) {
        // Under the email, so the email keeps the row's width.
        const badge = document.createElement('tl-badge');
        Object.entries({tone: 'warning', variant: 'eyebrow', dot: '', title: 'Joins once they sign in with this email'}).forEach(([key, value]) => badge.setAttribute(key, value));
        badge.textContent = 'Invited';
        text.append(badge);
      } else if (who !== entry.email) text.append(element('small', {textContent: entry.email}));
      const role = roleSelect(`${id}-${pending ? 'invitation' : 'role'}-${entry.id}`, entry.role ?? 'viewer', `Role of ${who}`);
      role.select.onchange = async () => {
        const value = role.select.value;
        role.select.disabled = true;
        try {
          Object.assign(entry, await (pending ? this.api.updateInvitation(project.id, entry.id, value) : this.api.updateShare(project.id, entry.id, value)));
          this.report(pending ? `${who} will join “${project.name}” as ${roleLabel(entry.role)}` : `${who} is now ${roleLabel(entry.role)} of “${project.name}”`);
        } catch (failure) {
          role.select.value = entry.role ?? 'viewer';
          this.report(`Role not changed: ${failure.message}`, true);
        } finally { role.select.disabled = false; }
      };
      const remove = document.createElement('tl-icon-button');
      const removeLabel = pending ? `Cancel the invitation of ${who}` : `Stop sharing with ${who}`;
      Object.entries({icon: 'close', size: 'sm', variant: 'danger', 'aria-label': removeLabel, title: pending ? 'Cancel invitation' : 'Stop sharing'})
        .forEach(([key, value]) => remove.setAttribute(key, value));
      remove.onclick = async () => {
        remove.setAttribute('disabled', '');
        try {
          if (pending) {
            await this.api.cancelInvitation(project.id, entry.id);
            project.invitations = project.invitations.filter((other) => other.id !== entry.id);
            this.report(`Invitation of ${who} cancelled`);
          } else {
            await this.api.unshareProject(project.id, entry.id);
            project.shares = project.shares.filter((other) => other.id !== entry.id);
            this.report(`${who} no longer has access to “${project.name}”`);
          }
          changed();
        } catch (failure) {
          remove.removeAttribute('disabled');
          this.report(`${pending ? 'Invitation not cancelled' : 'Access not removed'}: ${failure.message}`, true);
        }
      };
      item.append(element('span', {className: 'share-avatar', textContent: initials(who), ariaHidden: 'true'}), text, role.wrapper, remove);
      return item;
    };
    const renderList = () => {
      const count = project.shares.length + project.invitations.length;
      heading.textContent = `People with access · ${twoDigits(count)}`;
      empty.hidden = count > 0;
      list.replaceChildren(...project.shares.map((share) => person(share, false)), ...project.invitations.map((invitation) => person(invitation, true)));
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      error.hidden = true;
      submit.disabled = true;
      try {
        const entry = await this.api.shareProject(project.id, email.value.trim(), newRole.select.value);
        if (entry.pending) {
          project.invitations = [...project.invitations, entry];
          this.report(`Invitation to “${project.name}” sent to ${entry.email}`);
        } else {
          project.shares = [...project.shares, entry];
          this.report(`“${project.name}” shared with ${entry.name || entry.email}`);
        }
        email.value = '';
        changed();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      } finally {
        submit.disabled = false;
        email.focus();
      }
    };
    const visibility = element('select', {id: `${id}-visibility`});
    visibility.append(...CONTRIBUTIONS_VISIBILITIES.map(({id: value, label}) => new Option(label, value)));
    visibility.value = project.contributionsVisibility ?? 'everyone';
    const visibilitySkin = document.createElement('tl-select');
    visibilitySkin.append(visibility);
    visibility.onchange = async () => {
      const value = visibility.value;
      visibility.disabled = true;
      try {
        const updated = await this.api.updateProject(project.id, {contributionsVisibility: value});
        project.contributionsVisibility = updated.contributionsVisibility;
        if (this.saved && this.project === project) this.saved.contributionsVisibility = updated.contributionsVisibility;
        this.report(value === 'owner' ? 'Contributors now see only your tracks, the editors’ and their own' : 'Everyone with access sees every track');
      } catch (failure) {
        visibility.value = project.contributionsVisibility ?? 'everyone';
        this.report(`Setting not changed: ${failure.message}`, true);
      } finally { visibility.disabled = false; }
    };
    const visibilityField = element('div', {className: 'share-visibility'});
    visibilityField.append(element('label', {htmlFor: visibility.id, textContent: 'Who sees the tracks contributors add'}), visibilitySkin);
    body.append(element('p', {textContent: 'People you share with open this project with a role. Only you change its name, tempo and sharing.'}),
      form, heading, list, empty, visibilityField);
    renderList();
    dialog.showModal();
    email.focus();
    await new Promise((resolve) => dialog.addEventListener('close', resolve, {once: true}));
  }

  async ensureSignedIn() {
    if (!this.available) {
      this.report('Studio is available on the online rack, with an account.', true);
      return false;
    }
    if (this.signedIn) return true;
    await this.requestSignIn();
    return this.signedIn;
  }

  // Rendering ----------------------------------------------------------------

  render() {
    this.renderHome();
    this.renderHeader();
    this.renderEmpty();
    this.renderTracks();
    this.renderInspector();
    this.syncPlayer();
    this.separationView?.flushWaves();
    this.separationView?.render();
    this.recording?.render();
    this.tabAlign?.onProjectChange(this.project);
    this.tabAlign?.renderState();
  }

  // The player follows the open project's tracks and mix; lanes wait for their audio.
  syncPlayer() {
    const tracks = this.displayTracks.filter(track => track.id > 0);
    const retained = [...tracks, ...(this.separation?.result?.tracks ?? [])];
    for (const id of [...this.timeline.waves.keys()]) if (!retained.some((track) => track.id === id)) this.timeline.setWave(id, null);
    for (const track of tracks) if (track.audio && !this.timeline.waves.has(track.id)) this.timeline.setWave(track.id, track.waveform ? {peaks:Float32Array.from(track.waveform.peaks),duration:track.waveform.duration} : {state:'loading'});
    const liveId = liveTrackId(tracks, this.selectedId);
    this.player?.setTracks(tracks, liveId);
    if (this.separation?.mode === 'stems') this.player.syncPreview(this.separation.viewTracks ?? []);
    this.tones?.setTracks(tracks, this.project?.id, liveId);
    this.renderLength();
    this.renderTransport();
  }

  renderLength() {
    if (this.project) this.timeline.setLength(timelineLength(this.player?.duration ?? 0, this.project.bpm, 16, this.project.timeSignature));
  }

  // Imports estimate a tempo (first 60 s, in a worker) and fill it in while nobody has chosen one.
  requestTempo(id) {
    if(!id)return;this.tempoDetection?.cancel();this.tempoSource={projectId:this.project?.id,id,started:false};
    const buffer=this.player?.channels?.get(id)?.buffer;if(buffer)this.maybeDetectTempo(id,buffer);
  }
  maybeDetectTempo(id,buffer) {
    if(!this.tempoSource||this.tempoSource.projectId!==this.project?.id||this.tempoSource.id!==id||this.tempoSource.started)return;
    this.tempoSource.started=true;
    try{this.tempoDetection.analyse(buffer);}catch{this.tempoSource=null;}
  }
  // Separated drums refine the import estimate; starting this cancels a mix analysis still running.
  estimateTempoFrom(pcm,sampleRate) {
    if(!this.project)return;
    this.tempoSource={projectId:this.project.id,id:'drums',started:true};
    try{this.tempoDetection.analyse({pcm,sampleRate});}catch{this.tempoSource=null;}
  }
  // Saved at once, outside Save project and Undo: like the import itself, not a user edit.
  // A tempo the user chose (open or saved) is never replaced; failures keep the current tempo.
  async applyEstimatedTempo(bpm) {
    const project=this.project,saved=this.saved;
    this.pendingTempo=null;
    if(!project||!saved||!this.owned||project.bpmSource==='user'||saved.bpmSource==='user')return false;
    if(this.saving){this.pendingTempo=bpm;return false;}
    try{
      const updated=await this.api.updateProject(project.id,{bpm,bpmSource:'estimated'});
      if(this.project!==project||this.saved!==saved)return false;
      for(const target of [project,saved])Object.assign(target,{bpm:updated.bpm,bpmSource:updated.bpmSource});
      this.replaceSummary(project);this.render();return true;
    }catch{return false;}
  }
  // Saved audio still downloading: the transport and each lane say how far it is.
  renderLoading() {
    const label = loadStatusLabel(this.player?.loadProgress);
    const status = this.$('projectLoadStatus');
    if (status) { status.textContent = label; status.hidden = !label; }
    const play = this.$('projectPlay');
    if (play?.disabled) play.title = label ? `${label}; Play starts once the audio has arrived.` : 'Record or import audio first; playback becomes available when audio is ready.';
    if (this.timeline?.setLoading) for (const id of this.timeline.rows.keys()) this.timeline.setLoading(id, this.player?.trackProgress?.(id) ?? null);
    return label;
  }
  renderTransport() {
    const {player} = this;
    const playing = Boolean(player?.playing);
    if(this.$('projectMasterVolume')){const volume=Math.round((player?.masterVolume??1)*100);this.$('projectMasterVolume').value=String(volume);this.$('projectMasterVolume').setAttribute('aria-valuetext',volume+'%');this.$('projectMasterVolume').dataset.popupValue=volume+'%';this.$('projectMasterValue').textContent=volume+'%';}
    const play = this.$('projectPlay');
    play.disabled = player?.ready === false || !player?.duration;
    play.setAttribute('icon', playing ? 'pause' : 'play');
    if (!play.disabled) play.title = playing ? 'Pause' : 'Play';
    this.renderLoading();
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    play.setAttribute('aria-pressed', String(playing));

    this.$('projectRewind').disabled = !player?.duration;
    const loop = player?.loop ?? {enabled: false, start: 0, end: 0};
    const loopButton = this.$('projectLoop');
    loopButton.disabled = !player?.duration;
    loopButton.setAttribute('aria-pressed', String(loop.enabled));
    const region = loopLabel(loop, this.project?.bpm ?? BPM_RANGE.default, this.project?.timeSignature);
    loopButton.title = `Loop (L)${region ? ` · ${region}` : ''} · drag on the bar ruler to choose the bars`;
    // Clear the loop: only shown once a loop region exists.
    this.$('projectLoopReset').hidden = !(loop.end > loop.start);
    this.$('projectLoopReset').disabled = !player?.duration || !(loop.end > loop.start);
    this.renderLoopTimes(loop, false);
    this.timeline.setLoop(loop);
    this.renderMixExport();
    this.renderPosition();
    this.recording?.render();
    if (playing && !this.frame) {
      const tick = () => {
        this.renderPosition();
        this.frame = this.player.playing ? requestAnimationFrame(tick) : null;
      };
      this.frame = requestAnimationFrame(tick);
    }
  }

  // The loop button and L: on/off, or a 4-bar loop at the playhead when none is drawn.
  toggleLoop() {
    const {player} = this;
    if (!player?.duration) return;
    if (player.loop.end > player.loop.start) return this.setLoop({enabled: !player.loop.enabled});
    return this.setLoop({enabled: true, ...loopAround(player.position, this.timeline.length)});
  }

  // Changes the player's loop and remembers it for the open project.
  setLoop(changes) {
    if (this.history?.busy || this.saving) return;
    const before = this.historyState();
    const playing = this.player.setLoop(changes);
    if (this.player.preview) return playing;
    const loops = rememberLoop(this.loops(), this.project.id, loopToBars(this.player.loop, this.project.bpm, this.project.timeSignature));
    try { this.storage?.setItem(LOOPS_KEY, JSON.stringify(loops)); } catch { /* Not remembered. */ }
    this.rememberEdit(before, 'Loop A/B');
    return playing;
  }

  loops() {
    try { return JSON.parse(this.storage?.getItem(LOOPS_KEY) ?? '[]'); } catch { return []; }
  }

  projectDuration() {
    const playerDuration = this.player?.duration ?? 0;
    if (playerDuration > 0) return playerDuration;
    const tracks = this.project?.tracks ?? [];
    return Math.max(0, ...tracks.map((track) => (track.audio ? (track.waveform?.duration ?? 0) : 0)));
  }

  renderLoopTimes(loop, dragging = false) {
    const el = this.$('projectLoopTimes');
    if (!el) return;
    const active = loop && loop.end > loop.start && (loop.enabled || dragging);
    el.hidden = !active;
    if (active) {
      el.textContent = `A ${formatClock(loop.start)} → B ${formatClock(loop.end)}`;
    }
  }

  renderPosition() {
    const seconds = this.player?.position ?? 0;
    this.$('projectClock').textContent = formatClock(seconds);
    const durationEl = this.$('projectDuration');
    if (durationEl) {
      const duration = this.projectDuration();
      durationEl.hidden = !(duration > 0);
      durationEl.textContent = duration > 0 ? `/ ${formatClock(duration)}` : '';
    }
    this.$('projectBarBeat').textContent = barBeat(seconds, this.project?.bpm ?? BPM_RANGE.default, this.project?.timeSignature);
    this.timeline.setPosition(seconds);
  }

  // Home: one table of the projects (mine and shared with me), and New project
  // (only there). A row opens its project; Delete lives in the open project's ⋯ menu.
  // Without projects, #projectsEmpty explains.
  renderHome() {
    const home = this.$('studioHome');
    this.$('projectNew').hidden = Boolean(this.project);
    this.$('projectNew').disabled = this.saving || !this.available;
    this.$('projectImport').disabled = this.saving || !this.available;
    // In a project, Import audio moves to the ⋯ menu: the header keeps the frequent actions.
    this.$('projectImport').hidden = Boolean(this.project);
    this.$('projectMenuImport').hidden = !this.project;
    this.$('projectMenuImport').disabled = this.saving || !this.available;
    if (!home) return;
    home.hidden = Boolean(this.project) || !this.projects.length;
    if (home.hidden) return home.replaceChildren();
    const table = element('table', {className: 'studio-projects'});
    const head = element('tr');
    head.append(...['Title', 'Created by', 'Created', 'Tracks', 'Tab', 'BPM', 'Duration'].map((label) => element('th', {scope: 'col', textContent: label})));
    table.append(element('thead'), element('tbody'));
    table.tHead.append(head);
    for (const project of this.projects) {
      const row = element('tr');
      const open = element('button', {type: 'button', className: 'studio-project-open', textContent: project.name, title: `Open “${project.name}”`});
      open.onclick = () => void this.open(project.id);
      row.onclick = (event) => { if (!event.target.closest('button, tl-button')) void this.open(project.id); };
      const created = project.createdAt ? new Date(project.createdAt) : null;
      let tabCell = '—';
      if (project.hasTablature) {
        const badge = document.createElement('tl-badge');
        badge.setAttribute('variant', 'eyebrow');
        badge.setAttribute('tone', project.tablatureSynced ? 'success' : 'neutral');
        badge.setAttribute('title', project.tablatureSynced ? 'Tablature Guitar Pro synchronisée' : 'Tablature Guitar Pro (non alignée)');
        badge.textContent = project.tablatureSynced ? 'Tab ✓' : 'Tab';
        tabCell = badge;
      }
      const cells = [open, project.owned ? 'You' : project.owner?.name || 'Another user',
        created && !Number.isNaN(created.getTime()) ? created.toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'}) : '—',
        String(projectTrackCount(project)), tabCell, project.bpm ? String(project.bpm) : '—', Number.isFinite(project.duration) ? formatDuration(project.duration) : '—'];
      row.append(...cells.map((content) => { const cell = element('td'); cell.append(content); return cell; }));
      table.tBodies[0].append(row);
    }
    home.replaceChildren(table);
  }

  // Delete from the open project's ⋯ menu (owner only): confirm, delete, then back to Home.
  async deleteProject(project = this.project) {
    if (!project?.owned || this.saving || this.separation?.busy || this.recording?.busy) return;
    const confirmed = await confirmDialog({title: 'Delete project?', confirmLabel: 'Delete', danger: true,
      message: `“${project.name}”, its ${plural(projectTrackCount(project), 'track')} and their audio files will be deleted.`});
    if (!confirmed) return;
    try {
      await this.api.deleteProject(project.id);
      this.report(`“${project.name}” deleted`);
    } catch (error) {
      this.report(`Project not deleted: ${error.message}`, true);
      return;
    }
    // Unsaved edits went with the project: reload the list, which closes it.
    if (this.project?.id === project.id) await this.load();
    else { this.projects = this.projects.filter((entry) => entry.id !== project.id); this.render(); }
  }

  renderMixExport() {
    const button=this.$('studioUseMix'),range=this.$('studioExportRange');
    if (!button) return;
    range.hidden=!this.owned;
    range.closest('label').hidden=!this.owned;
    button.hidden=!this.owned || Boolean(this.separation?.busy);
    const state=mixExportAvailability({owned:this.owned,working:this.saving,separating:this.separation?.busy,pending:this.pendingSeparation,temporary:this.dirty,
      tracks:this.displayTracks,channels:this.player?.channels ?? new Map(),previewEngine:this.separation?.mode==='stems'?this.separation.result?.engine:null,toneReady:typeof this.onUseMix === 'function',presetRendering:!!this.mixExporter?.toneRenderer});
    button.disabled=!state.ready;button.title=state.message;
    const help=this.$('studioExportHelp');
    if(help){
      // Only why export is unavailable: when it is ready, its confirmation says whether the backing
      // track is saved or temporary. A track that failed to load is reported by a notification and on
      // its row; the button's title still explains why export is unavailable. Neither do waits that
      // end on their own (audio still loading…): the line would appear, then vanish and shift the tracks.
      help.hidden=!this.owned || Boolean(this.separation?.busy) || state.failedIds.length>0 || state.ready || Boolean(state.transient || state.quiet);
      help.textContent=state.message;
    }

    range.disabled=Boolean(this.saving);
  }

  renderHeader() {
    const {dirty, owned, canAddTracks} = this;
    const description = describeProject(this.project, {dirty, previewTracks: this.separation?.result && this.separation.mode === 'stems' ? this.separation.viewTracks : null});
    this.$('projectKicker').textContent = description?.kicker ?? 'Studio';
    this.$('projectTitle').textContent = this.project?.name ?? 'Studio';
    this.$('projectTitle').title = this.$('projectTitle').textContent;
    this.$('projectMeta').textContent = description?.meta ?? (this.projects.length ? '' : 'Record and mix your ideas track by track.');
    this.$('projectMeta').title = this.$('projectMeta').textContent;
    this.$('projectEdit').hidden = !owned;
    const role = this.$('projectRole'), roleTag = description?.role;
    role.hidden = !roleTag;
    role.textContent = roleTag?.label ?? '';
    role.title = roleTag?.help ?? '';
    role.setAttribute('aria-label', roleTag ? `${roleTag.label}: ${roleTag.help}` : '');
    const state = this.$('projectSaveState');
    state.textContent = description?.saveState ?? '';
    state.setAttribute('tone', dirty ? 'warning' : canAddTracks ? 'success' : 'neutral');
    this.$('projectShare').hidden = !owned;
    this.$('projectLeave').hidden = owned || !this.project;
    this.$('projectDelete').hidden = !owned;
    this.$('projectDelete').disabled = Boolean(this.saving || this.separation?.busy || this.recording?.busy);
    // An own mix of tracks the user cannot edit, saved or not, can go back to the shared one.
    this.$('projectResetMix').hidden = !this.project || !this.project.tracks.some((track) => this.hasOwnMix(track));
    this.$('projectShare').title = shareSummary(peopleWithAccess(this.project)) || 'Share this project';
    this.$('projectSave').hidden = !this.project || (!canAddTracks && !dirty); // a viewer only when their mix changed
    const saveLabel = canAddTracks ? 'Save project' : 'Save my mix';
    if (this.$('projectSave').textContent !== saveLabel) this.$('projectSave').textContent = saveLabel;
    this.$('projectSave').disabled = this.saving || this.separation?.busy || (!dirty && !this.pendingSeparation);
    this.$('projectEdit').disabled = this.saving;
    this.$('projectAddTrack').disabled = Boolean(this.saving || this.separation?.busy);
    this.$('projectAddTrack').title = this.separation?.busy ? 'Stop separation before adding a track; partial instruments are preserved.' : 'Add track';
    this.$('projectEmptyAddTrack').disabled = this.$('projectAddTrack').disabled;
    this.$('projectEmptyImport').disabled = this.saving || !this.available;
    if (this.saving) state.textContent = this.history?.busy ? 'Updating project…' : 'Saving audio…';
    // Only news is shown: unsaved work, saving, read-only. Nothing to say once everything is saved.
    state.hidden = !this.project || (!this.saving && description?.saveState === 'Saved');
    this.$('projectAddTrack').hidden = !canAddTracks;
    this.renderMixExport();
    this.renderRemovedTracks();
    this.renderHistory();
  }

  renderEmpty() {
    const empty = this.$('projectsEmpty');
    empty.hidden = Boolean(this.project) || this.projects.length > 0;
    this.$('projectTimeline').hidden = !this.project;
    if (this.project) return;
    const [title, text, action, run] = !this.available
      ? ['Studio lives on the online rack', 'Sign in on the online rack to keep projects and their audio in your account.', null]
      : !this.signedIn && this.openLinked && this.linkedProject()
        ? ['Sign in to open the shared project', 'Someone shared a Studio project with you. Sign in with the email address the invitation went to. No password: we email you a link, and a new address gets an account.',
          'Sign in', () => this.requestSignIn()]
      : !this.signedIn
        ? ['Sign in to use projects', 'Projects and their audio are kept in your account, and you can share them with other people.',
          'Sign in', () => this.requestSignIn()]
        : ['Create your first project', 'Start an empty project, or import an audio file as its first track.',
          'New project', () => this.createProjectDialog()];
    this.$('projectsEmptyTitle').textContent = title;
    this.$('projectsEmptyText').textContent = text;
    const action$ = this.$('projectsEmptyAction');
    action$.hidden = !action;
    action$.textContent = action ?? '';
    this.emptyAction = run;
  }

  // A separable track's ⋯ entry: "again" once it has a result (in RAM or saved).
  separateLabel(track) {
    if (!this.separationView || !separationSources([track]).length) return '';
    const separated = this.separation?.result?.sourceId === track.id
      || (this.project?.separations ?? []).some((batch) => batch.state === 'ready' && batch.sourceTrackId === track.id);
    return separated ? 'Separate again…' : 'Separate instruments…';
  }

  renderTracks() {
    const tracks = this.displayTracks;
    this.timeline.render(tracks, {selectedId: this.selectedId, editable: (track) => this.canEditTrack(track), reorderable: this.canReorder, structuralLock: this.separation?.result ? (this.separation.busy ? 'Stop separation, then Save project to edit these instruments.' : 'Save project to edit these instruments and enable Undo/Redo.') : '', presetName: (track) => this.toneLabel(track), separateLabel: (track) => (this.owned ? this.separateLabel(track) : ''), ownMix: (track) => this.hasOwnMix(track), author: (track) => this.authorLabel(track)});
    const tempo = this.$('projectTimelineTempo'), label = this.project ? tempoLabel(this.project, signatureOf(this.project.timeSignature)) : null;
    tempo.textContent = label?.text ?? '';
    tempo.title = label?.title ?? '';
    tempo.dataset.bpmSource = label?.source ?? '';
    this.$('projectTracksEmpty').hidden = tracks.length > 0;
    // No ruler or playhead over an empty project: there is nothing to place on it yet.
    this.$('projectTimeline').classList.toggle('no-tracks', !tracks.length);
    this.$('projectTracksEmptyText').textContent = this.canAddTracks ? 'Record a guitar or bass part, or import an audio file.' : 'This project has no tracks yet.';
    this.$('projectTracksEmptyActions').hidden = !this.canAddTracks;
  }

  // The selected track, in the rack dock: a summary line under its sound, or,
  // when its sound is not editable here (accompaniment, shared project), the dock's message.
  renderInspector() {
    this.onTrackSoundContext?.(); // the rack dock follows the selected track
    const track = this.selectedTrack;
    this.recording?.render();
    const meta = this.$('inspectorTrackMeta'), imported = this.$('inspectorImportHelp'), placeholder = this.$('rackDockPlaceholder');
    if (placeholder) this.dockHint ??= placeholder.textContent;
    const summary = track ? [`Track ${twoDigits(this.displayTracks.indexOf(track) + 1)}`, originLabel(track), instrumentLabel(track.instrument), track.audio?.filename ?? 'No audio file'].join(' · ') : '';
    if (meta) meta.textContent = summary;
    if (imported) {
      const metadata = track?.importMetadata;
      imported.hidden = !metadata;
      imported.textContent = metadata?.kind==='youtube' ? `YouTube source: ${metadata.url} · ${metadata.duration} s` : metadata?.kind==='studio_mix' ? `Imported from Studio project ${metadata.sourceProjectId}, mix ${metadata.sourceTrackId}.` : metadata?.kind==='bundled' ? 'Imported from the Play backing library.' : metadata?.kind==='play_backing' ? (metadata.source==='youtube' ? `From a YouTube video saved in Play: ${metadata.url}` : 'Imported from My tracks in Play.') : metadata ? 'Imported from a local file.' : '';
    }
    // Studio home (no project open): no track to select, so no dock at all.
    this.$('rackDock')?.toggleAttribute('data-no-project', !this.project);
    if (!placeholder) return;
    // Accompaniment tracks play as recorded: nothing to say about their sound.
    placeholder.hidden = Boolean(track) && !usesTrackPreset(track);
    if (!track) { placeholder.textContent = this.dockHint; return; }
    if (placeholder.hidden) return;
    const sound = `${this.presetName(track) ? `Preset: ${this.presetName(track)}. ` : ''}${this.toneHelp(track)}`;
    placeholder.textContent = `${track.name} · ${summary}. ${sound}`;
  }

  toneLabel(track) {
    if (!usesTrackPreset(track)) return '';
    const name = this.presetName(track);
    const state = name && this.tones?.status(track.id)?.state;
    return state === 'loading' ? `${name} (loading…)` : state === 'error' ? `${name} (not loaded)` : name;
  }

  toneHelp(track) {
    if (!presetValue(track)) return 'Without a preset, the track plays its recorded audio as is.';
    if (this.tones?.status(track.id)?.state === 'error') return 'This preset could not be loaded: the track plays dry.';
    if (track.inputMonitoring) return 'Input monitoring: your live guitar plays through this preset, in place of the recording.';
    if (liveTrackId(this.project.tracks, this.selectedId) === track.id) {
      return track.audio ? 'Monitoring off. Play auditions the recorded DI through this preset.'
        : 'Monitoring off. Arm the microphone to meter/record DI; enable the speaker to hear yourself.';
    }
    return this.canEditTrack(track) ? 'The recorded DI plays through this preset.' : 'Preset chosen by the track’s author; the DI plays through it.';
  }

  presetName(track) {
    if (track.presetSnapshot) return soundLabel(track.presetSnapshot);
    if (track.factoryPreset) return FACTORY_PRESETS.find((preset) => preset.id === track.factoryPreset)?.name ?? track.factoryPreset;
    if (track.presetId) return this.presets.find((preset) => preset.id === track.presetId)?.name ?? track.presetName ?? 'Account preset';
    return '';
  }

  // Helpers ------------------------------------------------------------------

  replaceSummary(project) {
    const index = this.projects.findIndex((entry) => entry.id === project.id);
    if (index >= 0) this.projects[index] = {...this.projects[index], name: this.saved?.name ?? project.name, bpm: this.saved?.bpm ?? project.bpm,
      tracks: undefined, activeSeparationId: project.activeSeparationId, trackCount: projectTrackCount(project),
      hasTablature: project.hasTablature ?? this.projects[index].hasTablature,
      tablatureSynced: project.tablatureSynced ?? this.projects[index].tablatureSynced};
  }

  linkedProject() {
    try { return this.storage?.getItem(LINKED_PROJECT_KEY) ?? null; } catch { return null; }
  }

  forgetLinkedProject() {
    try { this.storage?.removeItem(LINKED_PROJECT_KEY); } catch { /* Opened once anyway: openLinked is off. */ }
  }

  remember(id) {
    try { this.storage?.setItem(LAST_PROJECT_KEY, String(id)); } catch { /* Not remembered. */ }
  }
}

const field = (labelText, control) => [element('label', {htmlFor: control.id, textContent: labelText}), control];

function instrumentSelect(id, value = 'guitar', instruments = INSTRUMENTS) {
  const select = element('select', {id});
  select.append(...instruments.map(({id: instrument, label}) => new Option(label, instrument)));
  select.value = value;
  const wrapper = document.createElement('tl-select');
  wrapper.append(select);
  wrapper.id = `${id}-wrapper`;
  return {select, wrapper};
}

function roleSelect(id, value, label) {
  const select = element('select', {id});
  select.setAttribute('aria-label', label);
  select.append(...SHARE_ROLES.map(({id: role, label: text}) => new Option(text, role)));
  select.value = value;
  const wrapper = document.createElement('tl-select');
  wrapper.className = 'share-role';
  wrapper.append(select);
  return {select, wrapper};
}

function formActions(dialog, confirmLabel) {
  const cancel = button('Cancel', {value: 'cancel'});
  cancel.onclick = () => dialog.close('cancel');
  return actionsRow(cancel, button(confirmLabel, {type: 'submit', primary: true, value: 'ok'}));
}

// Name + tempo. Resolves {name, bpm}, or null when cancelled.
// onSubmit(values): awaited before closing (Edit project saves at once); a thrown error is shown
// in the dialog, which stays open. Resolves the values, or null when cancelled.
function projectDialog({title, confirmLabel, intro, name = '', bpm = BPM_RANGE.default, timeSignature = '4/4', onSubmit = null}) {
  return new Promise((resolve) => {
    const {dialog, body, id} = createDialog({title, eyebrow: 'Studio', className: 'project-dialog'});
    const form = element('form', {method: 'dialog'});
    const nameInput = element('input', {id: `${id}-name`, required: true, maxLength: 120, value: name, placeholder: 'e.g. Late night ideas',
      autocomplete: 'off'});
    const bpmInput = element('input', {id: `${id}-bpm`, type: 'number', required: true, min: BPM_RANGE.min, max: BPM_RANGE.max, step: 1, value: bpm});
    const signature=element('select',{id:`${id}-signature`});
    for(const value of TIME_SIGNATURES)signature.append(element('option',{value,textContent:value}));
    signature.value=signatureOf(timeSignature);
    const signatureSkin=document.createElement('tl-select');signatureSkin.append(signature);
    const tempo = element('div', {className: 'project-bpm-field'});
    tempo.append(bpmInput, element('strong', {textContent: 'BPM'}));
    // Tempo and time signature share one row.
    const tempoColumn = element('div', {className: 'project-meter-column'});
    tempoColumn.append(element('label', {htmlFor: bpmInput.id, textContent: 'Tempo'}), tempo);
    const signatureColumn = element('div', {className: 'project-meter-column'});
    signatureColumn.append(element('label', {htmlFor: signature.id, textContent: 'Time signature'}), signatureSkin);
    const meterRow = element('div', {className: 'project-meter-row'});
    meterRow.append(tempoColumn, signatureColumn);
    const error = element('p', {className: 'share-error', role: 'alert', hidden: true});
    const actions = formActions(dialog, confirmLabel);
    form.append(element('p', {textContent: intro}), ...field('Project name', nameInput), meterRow, error, actions);
    body.append(form);
    const values = () => ({name: nameInput.value.trim(), bpm: clampBpm(bpmInput.value), timeSignature: signature.value});
    if (onSubmit) form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!nameInput.value.trim()) { nameInput.focus(); return; }
      const submit = actions.querySelector('[type="submit"]');
      error.hidden = true; submit.disabled = true;
      try { await onSubmit(values()); dialog.close('ok'); }
      catch (failure) { error.textContent = `Not saved: ${failure.message}`; error.hidden = false; }
      finally { submit.disabled = false; }
    });
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' && nameInput.value.trim() ? values() : null), {once: true});
    dialog.showModal();
    nameInput.select();
  });
}

// Empty personal guitar/bass part to record into (Add track). Audio files go
// through Import audio. Resolves {name, instrument, origin}, or null.
function trackDialog({eyebrow, defaultName}) {
  return new Promise((resolve) => {
    const {dialog, body, id} = createDialog({title: 'Add a track', eyebrow, className: 'project-dialog'});
    const form = element('form', {method: 'dialog'});
    const nameInput = element('input', {id: `${id}-name`, maxLength: 80, autocomplete: 'off'});
    const {select: instrument, wrapper} = instrumentSelect(`${id}-instrument`, 'guitar', INSTRUMENTS.filter(({id}) => usesPreset(id)));
    const placeholder = () => { nameInput.placeholder = defaultName(instrument.value); };
    instrument.onchange = placeholder;
    placeholder();
    const [instrumentLabel$] = field('Instrument', instrument);
    form.append(element('p', {textContent: 'Add an empty guitar or bass part to record into. To add an audio file, use Import audio.'}),
      ...field('Track name', nameInput), instrumentLabel$, wrapper, formActions(dialog, 'Add track'));
    body.append(form);
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'
      ? {name: nameInput.value.trim(), instrument: instrument.value, origin: 'personal'} : null), {once: true});
    dialog.showModal();
  });
}

// Rename + instrument of an existing track. Resolves {name, instrument}, or null.
function editTrackDialog({track, eyebrow}) {
  return new Promise((resolve) => {
    const {dialog, body, id} = createDialog({title: 'Edit track', eyebrow, className: 'project-dialog'});
    const form = element('form', {method: 'dialog'});
    const nameInput = element('input', {id: `${id}-name`, required: true, maxLength: 80, value: track.name, placeholder: 'e.g. Chorus rhythm',
      autocomplete: 'off'});
    const {select: instrument, wrapper} = instrumentSelect(`${id}-instrument`, track.instrument);
    const [instrumentLabel$] = field('Instrument', instrument);
    const note = element('p', {className: 'host-help', textContent: 'Only personal guitar and bass parts play through a tone preset. Accompaniment audio keeps its recorded sound.'});
    form.append(element('p', {textContent: 'Choose a clear name for this part in your arrangement.'}), ...field('Track name', nameInput),
      instrumentLabel$, wrapper, note, formActions(dialog, 'Apply'));
    body.append(form);
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' && nameInput.value.trim()
      ? {name: nameInput.value.trim(), instrument: instrument.value} : null), {once: true});
    dialog.showModal();
    nameInput.select();
  });
}
