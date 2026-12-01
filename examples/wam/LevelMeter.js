// Peak metering for faders with a level meter (tl-slider[meter]): Studio tracks, Studio master,
// Play backing track. A 2-channel tap (mono sources up-mix to both sides) feeds a splitter and two
// small analysers; it never connects to the destination. Only 256-sample windows are read.
export function createLevelTap(context, nodes) {
  const tap = context.createGain();
  Object.assign(tap, {channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers'});
  const splitter = context.createChannelSplitter(2);
  const analysers = [0, 1].map(index => { const analyser = context.createAnalyser(); analyser.fftSize = 256; splitter.connect(analyser, index); return analyser; });
  tap.connect(splitter);
  for (const node of nodes) node.connect(tap);
  return {context, tap, splitter, analysers, nodes, samples: new Float32Array(256)};
}
// [left, right] linear peaks, scaled by `gain` (e.g. a normalisation applied downstream).
export function readLevelTap(entry, gain = 1) {
  const peaks = [0, 0];
  if (entry && entry.context.state !== 'suspended') entry.analysers.forEach((analyser, index) => {
    analyser.getFloatTimeDomainData(entry.samples);
    let peak = 0; for (const value of entry.samples) peak = Math.max(peak, Math.abs(value));
    peaks[index] = peak * gain;
  });
  return peaks;
}
export function releaseLevelTap(entry) {
  for (const node of entry.nodes) try { node.disconnect(entry.tap); } catch { /* source already gone */ }
  entry.tap.disconnect(); entry.splitter.disconnect(); for (const analyser of entry.analysers) analyser.disconnect();
}

// Meter display on a −60…0 dBFS scale (fractions 0…1 of a fader track): instant rise, 24 dB/s fall,
// clip light held 1.5s.
export class MeterBallistics {
  constructor() { this.levels = [0, 0]; this.at = 0; this.clipUntil = 0; }
  update(left, right = left, now = performance.now()) {
    const fall = (this.at ? Math.min(.25, (now - this.at) / 1000) : 0) * .4; this.at = now;
    const fraction = peak => peak > .001 ? Math.min(1, Math.max(0, (20 * Math.log10(peak) + 60) / 60)) : 0;
    this.levels = [left, right].map((peak, index) => Math.max(fraction(peak), this.levels[index] - fall));
    if (Math.max(left, right) >= 1) this.clipUntil = now + 1500;
    return {left: this.levels[0], right: this.levels[1], clipping: now < this.clipUntil};
  }
}

// Draws peaks into a metered fader and keeps its hidden role="meter" on the raw loudest reading
// (attributes only touched when the 0.1 dB value changes).
export function showLevel(fader, meter, ballistics, left, right = left) {
  const level = ballistics.update(left, right); fader?.setLevels?.(level.left, level.right, level.clipping);
  if (!meter) return;
  const peak = Math.max(left, right), db = peak > .00001 ? Math.max(-60, 20 * Math.log10(peak)) : -60;
  const value = String(Math.round(Math.min(0, db) * 10) / 10);
  if (meter.getAttribute('aria-valuenow') === value) return;
  meter.setAttribute('aria-valuenow', value);
  meter.setAttribute('aria-valuetext', peak > .00001 ? `${db.toFixed(1)} dBFS` : 'Silence');
}
