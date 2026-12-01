import {createLevelTap, readLevelTap, releaseLevelTap} from '../LevelMeter.js';

// Post-fader L/R level for every visible track, including accompaniment and transient
// separation voices, plus the Studio master. Read about 30 times a second while the page
// is visible (requestAnimationFrame), never whole PCM.
const FRAME_MS = 33;
export class TrackMeters {
  constructor({context, player, timeline}) {
    Object.assign(this, {context, player, timeline}); this.entries = new Map();
    if (typeof requestAnimationFrame === 'function') {
      let last = 0;
      const tick = (now) => { this.frame = requestAnimationFrame(tick); if (now - last >= FRAME_MS) { last = now; this.update(); } };
      this.frame = requestAnimationFrame(tick);
    } else { this.timer = setInterval(() => this.update(), 100); this.timer.unref?.(); }
  }
  release(id, entry) { releaseLevelTap(entry); this.entries.delete(id); }
  // The Studio master: everything the Studio plays goes through player.output (master gain included).
  updateMaster() {
    const output = this.player.output; if (!output || !this.onMaster) return;
    if (this.master?.nodes[0] !== output) { if (this.master) releaseLevelTap(this.master); this.master = createLevelTap(this.context, [output]); }
    this.onMaster(...readLevelTap(this.master));
  }
  update() {
    this.updateMaster();
    const rows = this.timeline.rows;
    for (const [id, entry] of this.entries) if (!rows.has(id)) this.release(id, entry);
    for (const [id, row] of rows) {
      const preview = this.player.preview;
      const input = this.inputFor?.(id);
      const nodes = input ? [input] : preview ? (preview.voices ?? []).filter(v => v.id === row.track.streamId).map(v => v.pan)
        : [this.player.channels.get(id)?.pan].filter(Boolean);
      let entry = this.entries.get(id);
      if (entry && (entry.nodes.length !== nodes.length || nodes.some(node => !entry.nodes.includes(node)))) { this.release(id, entry); entry = null; }
      if (!entry && nodes.length) { entry = createLevelTap(this.context, nodes); this.entries.set(id, entry); }
      const peaks = readLevelTap(entry, preview && !input ? preview.normalizationNode?.gain.value ?? 1 : 1);
      this.timeline.setLevel(id, peaks[0], peaks[1]);
    }
  }
  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame); clearInterval(this.timer);
    for (const [id, entry] of this.entries) this.release(id, entry);
    if (this.master) releaseLevelTap(this.master);
  }
}
