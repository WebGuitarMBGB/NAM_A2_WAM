import {toneMonitoringGain} from './LiveMonitoring.js';
import {inputGainDialog} from './InputGainView.js';
import {OfflinePresetRenderer} from './projects/OfflinePresetRenderer.js';
import {createOfflinePresetRack} from './projects/OfflinePresetRack.js';
import './backing-track-player/BackingTrackPlayerElement.js';
import {StudioBackingLibrary, useYoutubeInTone, useBackingInTone} from './projects/StudioBackingLibrary.js';
import {BackingTrackMix} from './backing-track-player/BackingTrackMix.js';
import {linkPlayAlong, linkSpaceKey} from './backing-track-player/PlayAlong.js';
import {PlayAlongMemory} from './backing-track-player/PlayAlongMemory.js';
import {SongPresets, linkSongPresets} from './backing-track-player/SongPresets.js';
import {toast} from './ui/components/tl-toast.js';
import initializeWamHost from '../../third_party/wam-examples/packages/sdk/src/initializeWamHost.js';
import NamPlugin from '../../src/nam-wam/index.js';
import CabinetPlugin from '../../src/cabinet-wam/index.js';
import ModelFavorites from '../../src/nam-wam/ModelFavorites.js';
import ImpulseResponseLibrary from '../../src/cabinet-wam/ImpulseResponseLibrary.js';
import SourceManager, {DEFAULT_SOURCE_TRIM_DB} from './SourceManager.js';
import OutputDeviceManager from './OutputDeviceManager.js';
import {readAudioDevicePreferences, saveAudioDevicePreferences, resolveInputPreference} from './AudioDevicePreferences.js';
import {FxChain} from './FxChain.js';
import {FxRack} from './FxRack.js';
import {FxRackView} from './FxRackView.js';
import {EngineStatus} from './EngineStatus.js';
import {SettingsView, SETTINGS_ORDER} from './SettingsView.js';
import {TrackControlStyle} from './ui/TrackControlStyle.js';
import {registerAppearance} from './ui/Appearance.js';
import {Workspaces} from './Workspaces.js';
import {HostNav} from './HostNav.js';
import {AudioDevicesStatus} from './AudioDevicesStatus.js';
import {registerStudioSettings} from './projects/StudioSettings.js';
import {StudioLayout} from './projects/StudioLayout.js';
import {RackDock} from './RackDock.js';
import {PlayLive} from './PlayLive.js';
import {ProjectsWorkspace, takeLinkedProject} from './projects/ProjectsWorkspace.js';
import {StudioPlayer as ProjectPlayer} from './projects/StudioPlayer.js';
import {TrackSoundEditor} from './projects/TrackSoundEditor.js';
import {TrackSource, TrackTones} from './projects/TrackTones.js';
import Renderer from './source-separation/vendor/wavesurfer/renderer.js';
import {guardCalibrationAudio} from './projects/recording/CalibrationAudioGuard.js';
import {TunerView} from './TunerView.js';
import {WamPluginRegistry} from './WamPluginRegistry.js';
import {setupAccount} from './account/index.js';
import {installSaveShortcut} from './SaveShortcut.js';
import {installTonelabSkin} from './wamPlugins/utils/tonelab-skin.js';
const TONE3000_CALLBACK_CHANNEL = 'nam-a2-wam.tone3000.callback';
const TONE3000_CALLBACK_STORAGE_KEY = 'nam-a2-wam.tone3000.callback';

installTonelabSkin();

const $ = (selector) => document.querySelector(selector);
// Factory and TONE3000 NAM A2 captures are published at 48 kHz. Request the
// same rate so the WASM core does not reject otherwise valid models.
const context = new AudioContext({latencyHint: 'interactive', sampleRate: 48000});
let plugin;
let node;
let cabinetPlugin;
let cabinetNode;
let sourceManager;
let trackSoundEditor;
let savedState;
const audioPreferences = readAudioDevicePreferences();
let selectedDeviceId = audioPreferences.inputDeviceId;
let selectedInputChannel = audioPreferences.inputChannel;
let liveInputEnabled = false;
let outputDeviceManager;
let chain, chainView, rack, trackTones, playAlong, playLive;
let projects;
// The open project plays beside the rack's live guitar, in both workspaces.
const projectPlayer = new ProjectPlayer(context);
// An audio alert (recovery, no input device) opens Settings on Audio.
let audioStatus = null;
const settings = new SettingsView({button: $('#settingsButton'), prefer: () => audioStatus?.alert ? 'audio' : null});
registerAppearance(settings, undefined, new TrackControlStyle());
const engine = new EngineStatus({element: $('#engineStatus'), context});
const hostNav = new HostNav({nav: $('#hostSidebar'), toggle: $('#hostNavToggle')});
const workspaces = new Workspaces({control: hostNav});
audioStatus = new AudioDevicesStatus({item: $('#settingsButton'), recover: $('#recoverAudio'), input: $('#inputDevice')});
new StudioLayout({densityControl: $('#projectTrackDensity')});
const rackDock = new RackDock({button: $('#rackDockToggle'), dock: $('#rackDock')});
const linkedProject = takeLinkedProject();
if (linkedProject) workspaces.show('projects');
// Settings > Audio: what the browser chose (it does not let a page set the buffer size).
const milliseconds = (seconds) => Number.isFinite(seconds) && seconds > 0 ? `${(seconds * 1000).toFixed(1)} ms` : 'Not reported';
settings.addSection({id: 'audio', label: 'Audio', icon: 'audio', order: SETTINGS_ORDER.audio, element: $('#audioDevicesBody'), render: (container) => {
  const facts = document.createElement('dl');
  facts.className = 'settings-facts';
  const latency = (context.baseLatency || 0) + (context.outputLatency || 0);
  for (const [term, value] of [['Sample rate', `${context.sampleRate.toLocaleString()} Hz`], ['Engine', {running: 'Running', suspended: 'Idle (starts with live input or playback)'}[context.state] || 'Offline'],
    ['Processing latency', milliseconds(context.baseLatency)], ['Output latency', milliseconds(context.outputLatency)],
    ['Estimated output delay', milliseconds(latency)]]) {
    facts.append(Object.assign(document.createElement('dt'), {textContent: term}), Object.assign(document.createElement('dd'), {textContent: value}));
  }
  const note = Object.assign(document.createElement('p'), {className: 'host-help',
    textContent: 'The browser sets these values for the selected output device. NAM A2 models run at 48 kHz.'});
  container.append(note, facts);
}});
settings.addSection({id: 'advanced', label: 'Advanced', icon: 'settings', order: SETTINGS_ORDER.advanced, element: $('#settingsAdvanced')});



// One-off host messages are toasts (the engine badge carries the lasting state);
// long ones stay up long enough to be read.
function message(text, error = false) {
  toast(text, {tone: error ? 'danger' : 'accent', duration: Math.max(error ? 6000 : 2400, text.length * 45)});
}

// Developer tools (guitar source in the navigation column) need FRETWORK_DEV_TOOLS=1 in web/.env;
// Rails says so in <meta name="fretwork-dev-tools">. The static server.mjs page has no such meta.
const devTools = document.querySelector('meta[name="fretwork-dev-tools"]')?.content === 'true';
// Rails offers the YouTube import only to users granted it (users.youtube_import).
const youtubeImport = document.querySelector('meta[name="fretwork-youtube-import"]')?.content !== 'false';

// Dry guitar files for the guitar source, listed by the development host only. Without developer
// tools or files, the source block stays hidden and the source stays Live input.
async function discoverFiles() {
  let files=[];
  if (devTools) {
    try { const response = await fetch('/api/test-audio-files', {cache: 'no-store'}); if (response.ok) files=await response.json(); }
    catch { /* Optional development-host audio catalog; Factory catalogs are plugin manifests. */ }
  }
  const selector = $('#audioSource');
  selector.replaceChildren(new Option('Live input', 'live'));
  for (const filename of files) selector.add(new Option(filename, `file:${filename}`));
  $('#discovery').textContent = files.length ? `${files.length} dry guitar audio file(s) discovered dynamically` : '';
  $('#playSource').hidden = !files.length;
  return files;
}

async function refreshDevices(requestPermission = false) {
  const previous = selectedDeviceId || $('#inputDevice').value;
  const inputs = await sourceManager.enumerateInputs({requestPermission});
  const selector = $('#inputDevice');
  selector.replaceChildren();
  inputs.forEach((device, index) => selector.add(new Option(device.label || `Audio input ${index + 1}`, device.deviceId)));
  const choice = resolveInputPreference(inputs, previous, selectedInputChannel);
  selector.value = choice.deviceId;
  selectedInputChannel = choice.channel;
  selectedDeviceId = selector.value;
  if (!inputs.length) message('No audio input device is available', true);
  return inputs;
}

async function refreshOutputs(options = {}) {
  const outputs = await outputDeviceManager.refresh(options);
  const selector = $('#outputDevice');
  selector.replaceChildren(new Option('System default', ''));
  outputs.forEach((device, index) => selector.add(new Option(device.label || `Audio output ${index + 1}`, device.deviceId)));
  selector.value = outputs.some((device) => device.deviceId === outputDeviceManager.selectedDeviceId) ? outputDeviceManager.selectedDeviceId : '';
  if (outputs.length && outputs.every((device) => !device.label)) {
    $('#outputSupport').textContent = 'Output names are hidden by the browser until output permission is granted. Click “Choose / authorize output”.';
  }
  return outputs;
}

function refreshInputChannels(channelCount=1,deviceLabel='') {
  const count=Math.max(1,Math.trunc(Number(channelCount)||1)),selector=$('#inputChannel'),scarlett2i2=/scarlett\s*2i2/iu.test(deviceLabel)&&count>=4;
  selector.replaceChildren(...Array.from({length:count},(_,index)=>new Option(scarlett2i2?(index<2?`Physical input ${index+1}`:`Loopback ${index-1} — do not use`):`Input ${index+1}`,String(index))));
  selectedInputChannel=Math.min(selectedInputChannel,count-1);
  selector.value=String(selectedInputChannel);
  $('#inputChannelRow').hidden=false;
  if(chain)chain.lane.input.channelIndex=selectedInputChannel;
  rack?.changed();
  $('#inputChannelStatus').textContent=count===1?'The browser opened a mono stream (1 channel). Check the interface and macOS audio configuration if you expect two inputs.':`${count} capture channels available. Each chain can select an available input channel.`;
}

// Before microphone permission every input is anonymous (deviceId ''), so
// opening one shows the browser prompt, where the user may pick another
// device (e.g. the sound card). Adopt the device the browser actually opened:
// otherwise the devicechange refresh that follows the grant cannot find ''
// and falls back to the system default (often a mono built-in microphone).
async function adoptOpenedInput(deviceId) {
  if (!deviceId || deviceId === selectedDeviceId) return;
  selectedDeviceId = deviceId;
  saveAudioDevicePreferences({inputDeviceId: deviceId, inputChannel: selectedInputChannel});
  await refreshDevices(false);
}

async function detectSelectedInputChannels() {
  if (liveInputEnabled || $('#audioSource').value !== 'live' || !$('#inputDevice').options.length) return;
  const probingDevice = selectedDeviceId;
  $('#inputChannel').replaceChildren(new Option('Detecting channels…', ''));
  $('#inputChannel').disabled = true;
  $('#inputChannelRow').hidden = false;
  $('#inputChannelStatus').textContent='Detecting input channels (monitoring off)…';
  try {
    const input = await sourceManager.activateLive(probingDevice, 0, {monitor:false});
    // An anonymous probe stays valid even if the post-permission refresh
    // already replaced the '' device id meanwhile.
    const stillSelected = selectedDeviceId === probingDevice || !probingDevice;
    if (input && stillSelected && !liveInputEnabled && $('#audioSource').value === 'live') {
      if (!probingDevice) await adoptOpenedInput(input.deviceId);
      refreshInputChannels(input.channelCount,input.label);
      $('#inputChannel').disabled = false;
    }
  } catch(error) {
    if (selectedDeviceId === probingDevice && !liveInputEnabled && $('#audioSource').value === 'live') {
      $('#inputChannel').replaceChildren(new Option('Channels unavailable', ''));
      $('#inputChannelStatus').textContent=`Cannot detect channels: ${error.message}`;
    }
  }
}

function syncSourceTrim() {
  const value = trackSoundEditor?.active ? sourceManager.trimDb.live : sourceManager.activeTrimDb;
  $('#sourceTrim').value = value;
  $('#sourceTrim').dispatchEvent(new Event('change'));
  $('#sourceTrimValue').textContent = `${value.toFixed(1)} dB`;
}

function setPlayerEnabled(enabled) {
  for (const control of document.querySelectorAll('.player-control')) control.disabled = !enabled;
  $('#playerPanel').hidden = !enabled;
  $('#inputDevice').disabled = enabled;
  $('#inputChannel').disabled = enabled;

}

function syncLiveInputButton() {
  const button = $('#enableLive');
  button.textContent = liveInputEnabled ? 'Disable live input' : 'Enable live input';
  button.setAttribute('aria-pressed', String(liveInputEnabled));
  button.classList.toggle('live-active', liveInputEnabled);
  playLive?.sync();
}

async function activateSelectedLiveInput() {
  if (!$('#inputDevice').options.length) await refreshDevices(false);
  if (!$('#inputDevice').options.length) throw new Error('No audio input device is available');
  // selectedDeviceId may be '' (no permission yet): the prompt opens the device the user picks.
  const requestedDeviceId = selectedDeviceId;
  const stream = await sourceManager.activateLive(selectedDeviceId, selectedInputChannel);
  if (!stream) return false;
  const activeInput = sourceManager.liveInput;
  if (!requestedDeviceId) await adoptOpenedInput(activeInput?.deviceId);
  refreshInputChannels(activeInput?.channelCount, activeInput?.label);
  $('#inputChannel').disabled = false;
  if (activeInput?.channelCount === 1) {
    const detail = sourceManager.captureDiagnostics;
    $('#inputChannelStatus').textContent = `${activeInput.label || 'Selected input'}: requested ${detail.requestedChannels} channels, browser supplied 1. ${detail.channelNegotiationError || 'The browser did not provide a stereo stream.'}`;
  }
  liveInputEnabled = true;
  syncLiveInputButton();
  syncSourceTrim();
  message(`Live input active: ${activeInput?.label || $('#inputDevice').selectedOptions[0]?.textContent || selectedDeviceId} · input ${Number(activeInput?.channelIndex || 0) + 1}/${activeInput?.channelCount || 1}`);
  return true;
}

async function disableLiveInput(status = 'Live input disabled') {
  await sourceManager.disconnectCurrent();
  liveInputEnabled = false;
  syncLiveInputButton();
  if (status) message(status);
}

// quiet: live input is being enabled right after, which has its own message.
async function selectSource({quiet = false} = {}) {
  const value = $('#audioSource').value;
  if (value === 'live') {
    setPlayerEnabled(false);
    await disableLiveInput(quiet ? null : 'Live input ready. Click Enable live input to start monitoring.');
  } else {
    liveInputEnabled = false;
    syncLiveInputButton();
    setPlayerEnabled(true);
    const filename = value.slice(5);
    await sourceManager.activateFile(`./assets/audio/${encodeURIComponent(filename)}`);
    syncSourceTrim();
    message(`Dry guitar audio ready: ${filename}`);
  }
}

async function initialize() {
  if (context.sampleRate !== 48000) {
    message(`Audio context is ${context.sampleRate} Hz; NAM A2 models require 48000 Hz. Reload with a browser/device that supports a 48 kHz AudioContext.`);
  }
  NamPlugin.configureTone3000(window.NAM_A2_WAM_CONFIG?.tone3000 || {});
  CabinetPlugin.configureTone3000(window.NAM_A2_WAM_CONFIG?.tone3000 || {});
  // Before createGui(): the GUIs pick their favorites/preferences stores up here.
  const accountIntegration = setupAccount({NamPlugin, CabinetPlugin, ModelFavorites, ImpulseResponseLibrary});
  const syncAdminLink = () => { $('#adminLink').hidden = !accountIntegration.account?.user?.admin; };
  syncAdminLink(); accountIntegration.account?.addEventListener('change', syncAdminLink);
  projects = new ProjectsWorkspace({api: accountIntegration.account?.api ?? null, account: accountIntegration.account,
    requestSignIn: () => $('#accountSignIn').click(), report: message,
    player: projectPlayer, createRenderer: (options) => new Renderer(options), liveInputEnabled: () => liveInputEnabled, openLinked: linkedProject, youtubeImport});
  // Clicking Studio again in the navigation leads to the project list (Home).
  hostNav.addEventListener('home', () => void projects.home());
  // Clicking Play again leads to the backing track library, the same way.
  hostNav.addEventListener('library', () => playAlong?.setView('library'));
  void projects.load();
  const [groupId] = await initializeWamHost(context, 'nam-a2-phase3-host');
  plugin = await NamPlugin.createInstance(groupId, context, {});
  node = plugin.audioNode;
  cabinetPlugin = await CabinetPlugin.createInstance(groupId, context, {});
  cabinetNode = cabinetPlugin.audioNode;
  node.onprocessorerror = (event) => { window.phase3ProcessorError = 'AudioWorklet processor error'; message(window.phase3ProcessorError, true); };
  const registry=new WamPluginRegistry();
  try{await registry.load(new URL('./wamPlugins/plugins.json',import.meta.url));}catch(error){message(error.message,true);}
  chain=new FxChain({context,registry,groupId});
  await chain.initialize(plugin,cabinetPlugin);
  plugin.toneSession.identity='nam';cabinetPlugin.toneSession.identity='cabinet';
  await Promise.all([plugin.toneSession.complete(),cabinetPlugin.toneSession.complete()]);
  sourceManager = new SourceManager({audioContext: context, wamNode: chain.input, player: $('#player')});
  outputDeviceManager = new OutputDeviceManager({audioContext: context});
  window.phase3Debug = {context, node, plugin, cabinetNode, cabinetPlugin, sourceManager, outputDeviceManager, chain, projects};
  // A lane: NAM + cabinet + its pedals. prefix/identity: Tone's lane B.
  const createLane=async(prefix='b-',identity=true)=>{
    let nam,cab,b;
    try{
      nam=await NamPlugin.createInstance(groupId,context,{});
      cab=await CabinetPlugin.createInstance(groupId,context,{});
      b=new FxChain({context,registry,groupId});await b.initialize(nam,cab,prefix);
      if(identity){nam.toneSession.identity='b-nam';cab.toneSession.identity='b-cabinet';}return b;
    }catch(error){if(b)b.destroy();else{nam?.audioNode.destroy?.();cab?.audioNode.destroy?.();}throw error;}
  };
  rack=new FxRack({context,a:chain,source:sourceManager,createLane:()=>createLane()});
  window.phase3Debug.rack=rack;
  // Studio uses only track monitoring. Keep physical capture available for
  // arming/meters, but never sum the Tone rack into Studio monitoring.
  const toneGate=context.createGain();
  toneGate.connect(context.destination);
  // Play along (Play): a backing track mixed with the guitar, before toneGate.
  // Below Play live, above the rack dock: the library opens downwards (placement="top").
  playAlong=document.createElement('backing-track-player');playAlong.setAttribute('placement','top');$('#playAlongCard').append(playAlong);
  playLive=new PlayLive({context,input:chain.input,source:sourceManager,workspaces,isLive:()=>liveInputEnabled});
  const studioLibrary=new StudioBackingLibrary({account:accountIntegration.account});
  await playAlong.initialize({audioContext:context,library:studioLibrary,
    importYoutube: projects.available && youtubeImport ? () => projects.youtubeImportDialog({onImported: job => useYoutubeInTone({job,library:studioLibrary,player:playAlong,projectPlayer,workspaces})}) : null,
    offerYoutube: youtubeImport});
  // Play header, like Studio's: the open track's name and details, or Play over the library.
  const playHeader=({title,meta,actions})=>{$('#playTitle').textContent=title??'Play';$('#playTitle').title=title??'';$('#playMeta').textContent=meta??'';$('#playMeta').title=meta??'';
    // The open track's actions: Separate instruments and Download MP3 / Delete in ⋯; Rename (the user's own
    // tracks) is the pencil next to the title, as for a Studio project.
    $('#playTrackActions').hidden=!actions;$('#playRename').hidden=!actions?.rename;if(!actions)return;
    $('#playSeparate').disabled=!actions.separate;$('#playRename').disabled=actions.busy;
    $('#playDownload').disabled=!actions.download;$('#playDownload').lastChild.textContent=actions.downloading?'Preparing MP3…':'Download MP3';
    $('#playDelete').hidden=!actions.delete;$('#playDelete').disabled=actions.busy;};
  $('#playSeparate').addEventListener('click',()=>playAlong.separateInstruments());
  $('#playRename').addEventListener('click',()=>playAlong.act(()=>playAlong.renameTrack()));
  $('#playDownload').addEventListener('click',()=>playAlong.act(()=>playAlong.downloadMp3()));
  $('#playDelete').addEventListener('click',()=>playAlong.act(()=>playAlong.deleteTrack()));
  playAlong.addEventListener('headline-change',({detail})=>playHeader(detail));playHeader(playAlong.headline);
  playAlong.addEventListener('view-change',({detail})=>playLive.setOverTrack(detail.view==='track'));playLive.setOverTrack(playAlong.view==='track');
  $('#playImport').addEventListener('click',()=>playAlong.openImport());$('#playImport').disabled=false;
  projects.onUseMix=entry=>useBackingInTone({entry,library:studioLibrary,player:playAlong,projectPlayer,workspaces});
  projects.renderMixExport();
  accountIntegration.account?.addEventListener('change',()=>{
    studioLibrary.clearAccount();
    if(playAlong.engine.track?.id?.startsWith('upload-'))playAlong.engine.clear();
    projects.mixExporter.invalidate();
    playAlong.renderList();playAlong.sync();
    studioLibrary.list().then(()=>{playAlong.renderList();playAlong.sync();}).catch(error=>message(error.message,true));
  });
  playAlong.addEventListener('separate-instruments',async({detail})=>{
    if(await projects.importFromTone(detail.track,detail.file)){projectPlayer.pause();workspaces.show('projects');}
  });
  const playAlongMix=new BackingTrackMix(context,rack.output,playAlong,{destination:toneGate});
  linkPlayAlong({engine:playAlong.engine,projectPlayer,workspaces});
  linkSpaceKey({engine:playAlong.engine,projectPlayer,workspaces,isTrackEditing:()=>!!trackSoundEditor?.active,run:(operation)=>playAlong.act(operation)});
  // The last track and settings come back without playing (the download does not hold up the rack).
  void new PlayAlongMemory({player:playAlong,account:accountIntegration.account}).restore();
  projectPlayer.output.connect(context.destination);
  // A track rack is a whole preset rack (lanes A and B), fed by the player.
  const createTrackRack=async()=>new FxRack({context,a:await createLane('',false),source:new TrackSource(),createLane:()=>createLane('b-',false)});
  projects.mixExporter.sampleRate=()=>context.sampleRate;
  // A track's account preset: from the user's library when it is theirs (even
  // before the project is saved), otherwise through the track, readable by
  // every member (a contributor's preset on their track, the owner's elsewhere).
  const accountTrackPreset=(track,projectId)=>{
    const {api}=accountIntegration.account;
    return projects.presets.some(preset=>preset.id===track.presetId)?api.getPreset(track.presetId):api.getTrackPreset(projectId,track.id);
  };
  trackTones=new TrackTones({context,player:projectPlayer,createRack:createTrackRack,
    resolvePreset:async(track,projectId)=>{
      if (track.presetSnapshot) return structuredClone(track.presetSnapshot);
      const {state}=track.factoryPreset?await accountIntegration.factoryStore.get(track.factoryPreset):await accountTrackPreset(track,projectId);
      return state.nam&&!state.a&&!state.entries?legacyPresetToRack(state):state;
    }});
  projects.mixExporter.toneRenderer=new OfflinePresetRenderer({
    createRack:(offlineContext,state,{check})=>createOfflinePresetRack(offlineContext,state,{registry,check}),
    resolveSound:async track=>{
      if(track.presetSnapshot)return{state:structuredClone(track.presetSnapshot),provenance:{snapshotId:track.snapshotId,updatedAt:track.updatedAt}};
      const result=track.factoryPreset?await accountIntegration.factoryStore.get(track.factoryPreset):await accountTrackPreset(track,track.projectId??projects.project.id);
      const state=result.state.nam&&!result.state.a&&!result.state.entries?await legacyPresetToRack(result.state):result.state;
      return{state,provenance:{presetId:track.presetId??null,factoryPreset:track.factoryPreset??null,updatedAt:track.updatedAt,presetUpdatedAt:result.updatedAt??null}};
    }
  });
  projects.renderMixExport();
  let calibrationMuted=false;
  const syncMonitoring=()=>{
    const id=workspaces.current==='projects'?projectPlayer.liveId:null;
    // A track shown in the rack dock keeps Studio's monitoring: its insert is the dock's rack.
    projectPlayer.setLiveInput(id===null?null:sourceManager.sourceTrim);
    toneGate.gain.setTargetAtTime(toneMonitoringGain({workspace:workspaces.current, calibrationMuted}),context.currentTime,.01);
  };
  projectPlayer.addEventListener('statechange',syncMonitoring);
  workspaces.addEventListener('change',syncMonitoring);
  accountIntegration.presetStore?.addEventListener('change',({detail})=>void projects.presetChanged(detail));
  Object.assign(window.phase3Debug,{projectPlayer,trackTones,playAlong,playAlongMix});
  chainView=new FxRackView(rack,message);
  window.phase3Debug.tuner=new TunerView({context,registry,groupId,source:sourceManager,rack,button:$('#tunerButton')});
  await discoverFiles();
  await refreshDevices(false);
  if (outputDeviceManager.supported) {
    const outputs = await refreshOutputs({includeAuthorized:false});
    if (audioPreferences.outputDeviceId && outputs.some(device => device.deviceId === audioPreferences.outputDeviceId)) {
      try { await outputDeviceManager.select(audioPreferences.outputDeviceId); }
      catch { await outputDeviceManager.select(''); }
      await refreshOutputs();
    }
    $('#outputSupport').textContent = 'Output selection uses AudioContext.setSinkId().';
  } else {
    $('#outputDevice').disabled = true;
    $('#authorizeOutput').disabled = true;
    $('#outputSupport').textContent = 'This browser does not support AudioContext output-device selection; using system default.';
  }
  $('#authorizeOutput').hidden = !outputDeviceManager.authorizationSupported;
  setPlayerEnabled(false);
  syncLiveInputButton();
  let deviceRefresh = Promise.resolve();
  let wasRunning = context.state === 'running';
  let recovery = null;
  const recoverAudio = () => {
    if (recovery) return recovery;
    $('#recoverAudio').hidden = false;
    $('#recoverAudio').disabled = true;
    recovery = (async () => {
      // A broken renderer may leave a browser promise pending indefinitely.
      let timer;
      try {
        await Promise.race([outputDeviceManager.recover(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Audio recovery timed out. Reconnect the output and reload the page if recovery still fails.')), 4000);
        })]);
        $('#outputDevice').value = '';
        $('#recoverAudio').hidden = true;
        message('Audio recovered using the system default output.');
      } catch (error) { message(error.message, true); }
      finally { clearTimeout(timer); $('#recoverAudio').disabled = false; recovery = null; }
    })();
    return recovery;
  };
  $('#recoverAudio').onclick = recoverAudio;
  context.addEventListener('statechange', () => {
    if (context.state === 'running') { wasRunning = true; return; }
    if (wasRunning && (liveInputEnabled || !$('#player').paused || projectPlayer.playing || playAlong?.engine.playing)) {
      message(`Audio engine ${context.state}. Attempting recovery…`, true);
      recoverAudio();
    }
  });
  // A device change, or Refresh devices in Settings > Audio.
  const syncDevices = () => {
    deviceRefresh = deviceRefresh.catch(() => {}).then(async () => {
    const wasLive = liveInputEnabled;
    const old = selectedDeviceId;
    const devices = await refreshDevices(false);
    if (wasLive && !devices.some((device) => device.deviceId === old)) {
      await disableLiveInput('Selected input disconnected. Select an input and enable live input again.');
      refreshInputChannels();
    }
    if (outputDeviceManager.supported) await refreshOutputs({includeAuthorized: false});
    if (wasRunning && context.state !== 'running') await recoverAudio();
    }).catch(async (error) => { message(`Audio device change failed: ${error.message}`, true); await recoverAudio(); });
    return deviceRefresh;
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', syncDevices);
  $('#refreshDevices').onclick = async () => {
    $('#refreshDevices').disabled = true;
    try { await syncDevices(); message('Audio devices refreshed.'); } finally { $('#refreshDevices').disabled = false; }
  };
  $('#audioSource').onchange = () => selectSource().catch((error) => message(error.message, true));
  $('#chainOutputGain').oninput=()=>{
    const db=chain.setOutputDb($('#chainOutputGain').value);
    $('#chainOutputGainValue').textContent=`${db.toFixed(1)} dB`;
  };
  $('#sourceTrim').oninput = () => {
    const value = sourceManager.setTrimDb(Number($('#sourceTrim').value), trackSoundEditor?.active||$('#audioSource').value === 'live' ? 'live' : 'file');
    $('#sourceTrimValue').textContent = `${value.toFixed(1)} dB`;trackSoundEditor?.syncInputGain();presets.scheduleCheck();
  };
  const autoGain = (getChannel, getGain, apply) => {
    try { inputGainDialog({context,source:sourceManager,getChannel,getGain,apply,allowed:()=>!projects.recording?.busy&&!trackSoundEditor?.busy&&!calibrationMuted}); }
    catch(error) { message(error.message,true); }
  };
  $('#chainInputAuto').onclick=()=>autoGain(()=>sourceManager.liveInput?.channelIndex, ()=>sourceManager.trimDb.live, db=>{
    sourceManager.setTrimDb(db, 'live');
    syncSourceTrim();
    trackSoundEditor?.syncInputGain();
    presets.scheduleCheck();
  });
  $('#chainBInputAuto').onclick=()=>{
    if(rack.route)return message('Chain B uses the routed signal from A. Adjust Input A instead.',true);
    autoGain(()=>rack.route ? null : rack.channelB, ()=>rack.inputDbB, db=>rack.setInputDbB(db));
  };
  $('#chainInputReset').onclick=()=>{
    const mode=trackSoundEditor?.active||$('#audioSource').value==='live'?'live':'file';
    $('#sourceTrim').value=DEFAULT_SOURCE_TRIM_DB[mode];
    $('#sourceTrim').dispatchEvent(new Event('input',{bubbles:true}));
  };
  $('#chainOutputReset').onclick=()=>{
    $('#chainOutputGain').value=0;
    $('#chainOutputGain').dispatchEvent(new Event('input',{bubbles:true}));
  };
  $('#enableLive').disabled=false;
  $('#enableLive').onclick = async () => {
    $('#enableLive').disabled=true;
    try {
      if (liveInputEnabled) {
        await disableLiveInput();
        return;
      }
      $('#audioSource').value='live';
      setPlayerEnabled(false);
      const resumed=context.resume();
      await selectSource({quiet: true});
      await resumed;
      selectedDeviceId=$('#inputDevice').value;
      await activateSelectedLiveInput();
    }
    catch (error) { liveInputEnabled=false; syncLiveInputButton(); message(error.message, true); }
    finally { $('#enableLive').disabled=false; }
  };
  $('#inputDevice').onchange = async () => {
    selectedDeviceId = $('#inputDevice').value;
    selectedInputChannel=0;
    saveAudioDevicePreferences({inputDeviceId:selectedDeviceId,inputChannel:0});
    refreshInputChannels();
    $('#inputChannelStatus').textContent='Enable live input to detect the channels of this device.';
    if ($('#audioSource').value !== 'live') return;
    if (!liveInputEnabled) {
      await detectSelectedInputChannels();
      return;
    }
    try {
      await context.resume();
      await activateSelectedLiveInput();
    } catch(error) { await disableLiveInput(); message(`Cannot select audio input: ${error.message}`,true); }
  };
  $('#inputChannel').onchange=async()=>{
    selectedInputChannel=Math.max(0,Number($('#inputChannel').value)||0);
    chain.lane.input.channelIndex=selectedInputChannel;
    saveAudioDevicePreferences({inputDeviceId:selectedDeviceId,inputChannel:selectedInputChannel});
    if($('#audioSource').value!=='live'||!selectedDeviceId||!liveInputEnabled)return;
    try{sourceManager.selectLiveChannel(selectedInputChannel);playLive?.sync();}
    catch(error){await disableLiveInput();message(`Cannot select input channel: ${error.message}`,true);}
  };
  $('#outputDevice').onchange = async () => {
    try { await outputDeviceManager.select($('#outputDevice').value); saveAudioDevicePreferences({outputDeviceId:outputDeviceManager.selectedDeviceId}); }
    catch (error) { message(`Cannot select audio output: ${error.message}`, true); await refreshOutputs(); }
  };
  $('#authorizeOutput').onclick = async () => {
    try { await context.resume(); await outputDeviceManager.authorize(); await refreshOutputs(); saveAudioDevicePreferences({outputDeviceId:outputDeviceManager.selectedDeviceId}); }
    catch (error) { message(`Audio output authorization failed: ${error.message}`, true); }
  };
  $('#play').onclick = async () => { await context.resume(); await $('#player').play(); };
  $('#pause').onclick = () => $('#player').pause();
  $('#stop').onclick = () => { $('#player').pause(); $('#player').currentTime = 0; };
  $('#loop').onchange = () => { $('#player').loop = $('#loop').checked; };
  $('#seek').oninput = () => { if (Number.isFinite($('#player').duration)) $('#player').currentTime = Number($('#seek').value) * $('#player').duration; };
  $('#player').ontimeupdate = () => { if (Number.isFinite($('#player').duration) && $('#player').duration) $('#seek').value = $('#player').currentTime / $('#player').duration; };
  $('#saveState').onclick = async () => {
    savedState = await rack.getState();
    $('#stateSize').textContent = `${new TextEncoder().encode(JSON.stringify(savedState)).byteLength.toLocaleString()} serialized bytes`;
  };
  $('#restoreState').onclick = async () => {
    if (!savedState) return message('Save state first', true);
    chainView.close();
    try{await rack.setState(savedState);syncSourceTrim();}
    catch(error){message(`Session restore: ${error.message}`,true);return;}
    message('WAM state restored');
  };
  // Presets saved before the FX rack hold only lane A's NAM and cabinet
  // ({version: 1, nam, cabinet}). Rebuild a whole rack from them, so loading
  // one also removes pedals, lane B and chain gains instead of keeping
  // whatever the current rack has. Updating such a preset upgrades it.
  const legacyPresetToRack = async ({nam, cabinet}) => {
    const current = await rack.getState();
    const entry = (kind, pluginState) => {
      const existing = current.a.entries.find((candidate) => candidate.kind === kind);
      return existing && pluginState ? {...existing, state: pluginState, bypass: Number(pluginState.parameterValues?.bypass?.value) >= .5} : null;
    };
    return {...current, a: {...current.a, entries: [entry('nam', nam), entry('cabinet', cabinet)].filter(Boolean)},
      b: null, visible: false, route: null, enabledB: false, mutedA: false, panA: 0, panB: 0, inputDbB: 0, outputDbA: 0, outputDbB: 0};
  };
  // Plugin editors are created on demand by FxChain; the account reloads the
  // favorites/preferences of whichever NAM and cabinet editors are open.
  const accountGuis = () => [rack.a, rack.b].filter(Boolean).flatMap((lane) => lane.entries)
    .filter((entry) => entry.kind === 'nam' || entry.kind === 'cabinet').map((entry) => entry.gui).filter(Boolean);
  const presets = await accountIntegration.attach({settings, guis: accountGuis, report: message,
    // A preset is the whole rack, exactly what "Save WAM state" captures.
    captureState: () => rack.getState(),
    watchRack: (listener) => rack.addEventListener('change', listener),
    applyState: async (state) => {
      chainView.close();
      await rack.setState(state.nam && !state.a && !state.entries ? await legacyPresetToRack(state) : state);
      syncSourceTrim();
    },
    suggestName: async () => (await node.getState()).model?.name?.replace(/\.nam$/iu, '') || ''});
  // ⌘S / Ctrl+S: Save Preset in Play, Save project in Studio.
  const saveShortcut=installSaveShortcut({workspaces,buttons:{tone:()=>$('#presetSaveButton'),projects:()=>$('#projectSave')}});
  presets.saveShortcut=saveShortcut;presets.render();
  Object.assign($('#projectSave'),{title:`Save project (${saveShortcut.label})`}).setAttribute('aria-keyshortcuts',saveShortcut.aria);
  // Factory presets build on the default rack, known once the presets are attached.
  projects.attachTones(trackTones);
  // In Play, each backing track opens the rack on its preset.
  const songPresets=new SongPresets({account:accountIntegration.account});
  void linkSongPresets({player:playAlong,presets,songs:songPresets,dock:rackDock,isPlay:()=>workspaces.current==='tone',report:message})
    .catch(error=>message(`Song preset not loaded: ${error.message}`,true));
  Object.assign(window.phase3Debug,{songPresets});
  registerStudioSettings({settings,projectPanel:$('#studioOptionsPanel'),recordPanel:$('#recordOptionsPanel')});
  // The rack dock shows the selected guitar/bass track in Studio (CSS: body[data-track-sound-edit]).
  trackSoundEditor=new TrackSoundEditor({workspace:projects,rack,source:sourceManager,presets,workspaces,context,route:()=>{syncMonitoring();syncSourceTrim();},view:editor=>{
    document.body.dataset.trackSoundEdit=String(!!editor.active);
  }});
  void trackSoundEditor.sync();
  window.phase3Debug.trackSoundEditor=trackSoundEditor;
  projects.attachRecording({context, groupId, source: sourceManager, rack, monitoringChanged:syncMonitoring, beginCalibration: () => {
    calibrationMuted=true;
    const release=guardCalibrationAudio({context,source:sourceManager,outputs:[toneGate,projectPlayer.output],
      pause:()=>{ window.phase3Debug.tuner?.close(); projectPlayer.preview?.pause();projectPlayer.base.pause();playAlong.engine.pause();sourceManager.player.pause();syncMonitoring(); },
      disableInput:()=>disableLiveInput('Remove the loopback cable and reconnect your instrument before enabling live input.')});
    return async()=>{ await release();calibrationMuted=false;syncMonitoring(); };
  }, enableLive: async () => {
    const resumed = context.resume();
    if (!liveInputEnabled) { $('#audioSource').value = 'live'; setPlayerEnabled(false); selectedDeviceId = $('#inputDevice').value; await activateSelectedLiveInput(); }
    await resumed;
  }, lock: locked => {
    syncMonitoring();
    hostNav.disabled = locked; $('#settingsButton').disabled = locked;
    $('#enableLive').disabled = locked;
    $('#audioDevicesBody').inert = locked;
  }});
  engine.ready();
  message('Chain ready. Click a photo to edit, or + to insert an effect.');
  // Programmatic selection during refreshDevices does not fire onchange.
  // Probe the initially displayed device too, after all controls are ready.
  if (!new URLSearchParams(location.search).has('auto')) void detectSelectedInputChannels();
  if (new URLSearchParams(location.search).has('auto')) await automatedValidation();
}

async function waitQuanta(count) {
  const seconds = count * 128 / context.sampleRate;
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 100));
}

async function compareConvolverReference(ir) {
  const signalLength = 512;
  const outputLength = ir.length + signalLength - 1;
  const offline = new OfflineAudioContext(1, outputLength, context.sampleRate);
  const signal = offline.createBuffer(1, signalLength, context.sampleRate);
  const input = signal.getChannelData(0);
  for (let i = 0; i < signalLength; ++i) input[i] = 0.04 * Math.sin(0.071 * i) + (i === 0 ? 0.5 : 0);
  const irBuffer = offline.createBuffer(1, ir.length, context.sampleRate);
  irBuffer.copyToChannel(ir, 0);
  const convolver = offline.createConvolver();
  convolver.normalize = false;
  convolver.buffer = irBuffer;
  const source = offline.createBufferSource(); source.buffer = signal; source.connect(convolver).connect(offline.destination); source.start();
  const actual = (await offline.startRendering()).getChannelData(0);
  const checked = Math.min(4096, outputLength);
  let maxError = 0, sumSquares = 0;
  for (let n = 0; n < checked; ++n) {
    let expected = 0;
    const first = Math.max(0, n - ir.length + 1), last = Math.min(signalLength - 1, n);
    for (let k = first; k <= last; ++k) expected += input[k] * ir[n - k];
    const error = actual[n] - expected;
    maxError = Math.max(maxError, Math.abs(error)); sumSquares += error * error;
  }
  return {normalize:false, checkedSamples:checked, maxError, rmsError:Math.sqrt(sumSquares / checked)};
}

async function automatedValidation() {
  await context.resume();
  const oscillator = new OscillatorNode(context, {frequency: 220});
  const gain = new GainNode(context, {gain: 0.05});
  oscillator.connect(gain).connect(node);
  oscillator.start();
  const container = await fetch('../../third_party/NeuralAmpModelerCore/example_models/A2.nam').then((r) => r.json());
  const full = JSON.stringify(container.config.submodels[1].model);
  const lite = JSON.stringify(container.config.submodels[0].model);
  const first = await node.loadModelText(full, 'A2-Full.nam');
  const irResponse = await fetch('../../src/cabinet-wam/IRs/TWIN%20REVERB%20__%20CLEAN.wav');
  const irBuffer = await context.decodeAudioData(await irResponse.arrayBuffer());
  const cabinetLoad = await cabinetNode.loadImpulseResponse(irBuffer.getChannelData(0), 'TWIN REVERB __ CLEAN.wav');
  const convolverReference = await compareConvolverReference(irBuffer.getChannelData(0));
  const stateValues = {inputGain:6,outputGain:-3,bypass:0,noise:-42,noiseEnabled:0,bass:7.2,middle:3.4,treble:8.1,
    toneEnabled:0,eqEnabled:1,eqPre:1,eq1Freq:85,eq1Gain:2.5,eq1Q:.8,eq2Freq:230,eq2Gain:-3,eq2Q:1.2,
    eq3Freq:710,eq3Gain:1.5,eq3Q:1.6,eq4Freq:1750,eq4Gain:4,eq4Q:.9,eq5Freq:4100,eq5Gain:-2,eq5Q:2.1,
    eq6Freq:9200,eq6Gain:3.5,eq6Q:.65};
  const wamValues = (values) => Object.fromEntries(Object.entries(values).map(([id,value])=>[id,{id,value,normalized:false}]));
  await node.setParameterValues(wamValues(stateValues));
  const state = await node.getState();
  await node.loadModelText(lite, 'A2-Lite.nam');
  await node.setParameterValues(wamValues(Object.fromEntries(Object.keys(stateValues).map((id)=>[id,0]))));
  await node.setState(state);
  const restored = await node.getState();
  await node.startDiagnostic();
  await cabinetNode.startDiagnostic();
  await waitQuanta(4000);
  const performance = await node.stopDiagnostic();
  const cabinetPerformance = await cabinetNode.stopDiagnostic();
  oscillator.stop(); gain.disconnect();
  let mismatchRejected = false;
  const mismatch = structuredClone(container.config.submodels[1].model);
  mismatch.sample_rate = context.sampleRate === 48000 ? 44100 : 48000;
  try { await node.loadModelText(JSON.stringify(mismatch), 'mismatch.nam'); }
  catch (error) { mismatchRejected = /sample-rate mismatch/.test(error.message); }
  const params = await node.getParameterValues(false);
  const status = await node.getNamStatus();
  const stateParametersRestored = Object.entries(stateValues).every(([id,value])=>Math.abs(params[id].value-value)<1e-5);
  window.phase3Result = {first, performance, cabinetLoad, convolverReference, cabinetPerformance, cabinetStatus:await cabinetNode.getCabinetStatus(), mismatchRejected, status,
    stateRestored: restored.model?.name === 'A2-Full.nam' && stateParametersRestored,
    stateParametersRestored,
    discoveredFiles: [...$('#audioSource').options].slice(1).map((option) => option.textContent),
    cabinetUsesOneAudioWorkletNode:cabinetNode instanceof AudioWorkletNode, completedAt:new Date().toISOString()};
  $('#automatedResult').textContent = JSON.stringify(window.phase3Result, null, 2);
  document.documentElement.dataset.phase3 = 'complete';
}

// TONE3000 may deliberately use `noopener` on the hosted picker link.  In
// that case the callback tab has no opener, but it is still on this same
// origin and can relay through BroadcastChannel.
const tone3000PopupCallback = /[?&](?:code|error|canceled)=/u.test(window.location.search);
const tone3000HasOpener = Boolean(window.opener && window.opener !== window);
const tone3000PopupMode = sessionStorage.getItem('nam-a2-wam.tone3000.popup') === '1';
const tone3000SameTabCallback = tone3000PopupCallback && !tone3000HasOpener &&
  !tone3000PopupMode &&
  Boolean(sessionStorage.getItem('nam-a2-wam.tone3000.state'));
if (tone3000PopupCallback && (tone3000HasOpener || tone3000PopupMode || !tone3000SameTabCallback)) {
  const callback = {type:TONE3000_CALLBACK_CHANNEL, href:window.location.href};
  try {
    localStorage.setItem(TONE3000_CALLBACK_STORAGE_KEY, JSON.stringify({...callback, nonce: `${Date.now()}-${Math.random()}`}));
    window.setTimeout(() => localStorage.removeItem(TONE3000_CALLBACK_STORAGE_KEY), 2000);
  } catch { /* Continue with the channel/opener relays if storage is unavailable. */ }
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(TONE3000_CALLBACK_CHANNEL);
    // The host may need one event-loop turn to receive the callback after the
    // redirect. Repeat briefly so a slow tab activation does not lose it.
    [0, 150, 500, 1000].forEach((delay) => window.setTimeout(() => channel.postMessage(callback), delay));
    window.setTimeout(() => channel.close(), 1500);
  }
  if (window.opener && !window.opener.closed) window.opener.postMessage(callback, window.location.origin);
  document.body.innerHTML = '<p style="font:16px system-ui;padding:2rem">Returning to Fretwork…</p>';
  window.setTimeout(() => window.close(), 1600);
} else {
  // Some embedded browsers collapse window.open() into the current tab. In
  // that case sessionStorage survives and initialize() lets the plugin GUI
  // consume the callback directly from window.location.
  initialize().catch((error) => { window.phase3Error = String(error.stack || error); engine.fail(); message(window.phase3Error, true); document.documentElement.dataset.phase3 = 'error'; });
}
