import {define, shadow} from '../define.js';
import {ValuePopup, popupHtml, popupStyles, popupText} from '../value-popup.js';

// <tl-slider bipolar><input id="pan" type="range" min="-1" max="1" step=".01" value="0" aria-label="Pan"></tl-slider>
// Horizontal fader around a native range input kept in the light DOM, like tl-knob: app code keeps its
// id, .value, min/max/step, oninput/onchange, disabled, aria-* and keyboard behaviour. The slider draws
// the track and handles pointer drag (shift = fine). `bipolar` fills from the centre (pan, balance).
// `size="lg"`: a 22px pill track with the thumb inside it (channel-strip volume).
// `popup="Volume"`: "Volume: 72" under the thumb while hovered, dragged or used from the keyboard, in
// place of the focus ring (the input's data-popup-value, e.g. "−3.2 dB", replaces the number; see value-popup.js).
// `meter`: an L/R level meter drawn in the track under the thumb (DAW channel fader). The host's animation
// loop calls setLevels(left, right, clipping) with fractions 0…1 of the track; it only sets custom properties.
// --meter-warn / --meter-clip move the yellow and red zones (default 77% / 92%, like tl-meter).
const styles = popupStyles + `
  :host { position: relative; display: block; min-width: 60px; height: 18px; touch-action: none; user-select: none; cursor: pointer; }
  :host([data-disabled]) { opacity: .35; cursor: not-allowed; }
  [part="track"] { position: absolute; left: 0; right: 0; top: calc(50% - 2px); height: 4px; border-radius: var(--tl-radius-pill);
    background: var(--tl-surface-6); box-shadow: inset 0 0 0 1px var(--tl-border); }
  [part="fill"] { position: absolute; top: 0; bottom: 0; border-radius: inherit; background: var(--tl-accent); }
  [part="thumb"] { position: absolute; top: calc(50% - 7px); width: 14px; height: 14px; margin-left: -7px; border-radius: 50%;
    background: var(--tl-text); border: 2px solid var(--tl-surface-1); box-shadow: 0 0 0 1px var(--tl-border-strong), 0 1px 3px #0008; }
  :host(:focus-within) [part="thumb"] { box-shadow: var(--tl-focus-ring); }
  :host(:hover:not([data-disabled])) [part="thumb"] { background: var(--tl-accent-hover); }
  :host([size="lg"]) { height: 22px; }
  :host([size="lg"]) [part="track"] { top: 0; height: 100%; background: var(--tl-surface-4); box-shadow: inset 0 0 0 1px var(--tl-border), inset 0 2px 5px #0006; }
  :host([size="lg"]) [part="fill"] { background: var(--tl-accent-tint-strong); }
  :host([size="lg"]) [part="thumb"] { top: 0; width: 22px; height: 22px; margin-left: -11px; border: 1px solid #777e79;
    background: linear-gradient(145deg, #8b928d, #555b57); box-shadow: 0 2px 5px #0006, inset 0 1px #ffffff40; }
  :host([size="lg"]:hover:not([data-disabled])) [part="thumb"] { background: linear-gradient(145deg, #a0a7a2, #626864); }
  :host([size="lg"]:focus-within) [part="thumb"] { box-shadow: var(--tl-focus-ring); }
  :host([popup][size="lg"]:focus-within) [part="thumb"] { box-shadow: 0 2px 5px #0006, inset 0 1px #ffffff40; }
  :host([popup]:not([size="lg"]):focus-within) [part="thumb"] { box-shadow: 0 0 0 1px var(--tl-border-strong), 0 1px 3px #0008; }
  [part="meter"] { display: none; position: absolute; left: 3px; right: 3px; top: calc(50% - 4px); height: 8px; flex-direction: column; justify-content: space-between;
    pointer-events: none; }
  :host([meter]) [part="meter"] { display: flex; }
  :host([meter]) [part="fill"] { opacity: .45; }
  :host([meter][size="lg"]) [part="meter"] { left: 6px; right: 6px; top: calc(50% - 4px); }
  [part="meter"] i { height: 3px; border-radius: 2px; background: linear-gradient(90deg, var(--tl-meter-ok) 0 var(--meter-warn, 77%),
    var(--tl-meter-warn) var(--meter-warn, 77%) var(--meter-clip, 92%), var(--tl-meter-clip) var(--meter-clip, 92%));
    clip-path: inset(0 calc((1 - var(--level)) * 100%) 0 0 round 2px); }
  [part="meter"] .l { --level: var(--meter-l, 0); }
  [part="meter"] .r { --level: var(--meter-r, 0); }
  :host([meter]:not([size="lg"])) [part="track"] { top: calc(50% - 5px); height: 10px; background: var(--tl-surface-sunken); }
  :host([meter]:not([size="lg"])) [part="fill"] { display: none; }
  :host([meter]:not([size="lg"])) [part="meter"] { left: 2px; right: 2px; top: 1px; bottom: 1px; height: auto; }
  :host([data-clipping]) [part="track"] { box-shadow: inset 0 0 0 1px var(--tl-meter-clip), 0 0 4px var(--tl-meter-clip); }
  ::slotted(input) { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; margin: 0 !important;
    opacity: 0 !important; pointer-events: none !important; }
`;
const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

export class TlSlider extends HTMLElement {
  constructor() {
    super();
    shadow(this, styles, `<div part="track"><span part="fill"></span><span part="meter" aria-hidden="true"><i class="l"></i><i class="r"></i></span></div><span part="thumb"></span><slot></slot>${popupHtml}`);
    this.popup = new ValuePopup(this, () => this.shadowRoot.querySelector('[part="thumb"]'));
    this.addEventListener('input', () => this.render());
    this.addEventListener('change', () => this.render());
    this.addEventListener('pointerdown', e => this.drag(e));
    this.shadowRoot.querySelector('slot').addEventListener('slotchange', () => this.connectInput());
  }
  connectedCallback() { this.connectInput(); }
  disconnectedCallback() { this.popup.hide(); }
  connectInput() {
    const input = this.querySelector(':scope > input[type="range"]');
    if (!input || input === this.input) return this.render();
    this.input = input;
    // `input.disabled = …` reflects to the attribute; mirror it on the host for styling.
    this.observer?.disconnect();
    this.observer = new MutationObserver(() => this.render());
    this.observer.observe(input, {attributes: true, attributeFilter: ['disabled', 'min', 'max']});
    const slider = this;  // programmatic `input.value = x` (no event) must still move the thumb
    Object.defineProperty(input, 'value', {configurable: true, get() { return valueDescriptor.get.call(this); }, set(v) { valueDescriptor.set.call(this, v); slider.render(); }});
    this.render();
  }
  // The thumb travels inside the track so it never overhangs the host box.
  thumb() { return this.getAttribute('size') === 'lg' ? 22 : 14; }
  range() { return {min: Number(this.input?.min || 0), max: Number(this.input?.max || 100)}; }
  ratio(value = Number(this.input?.value ?? 0)) { const {min, max} = this.range(); return max > min ? (value - min) / (max - min) : 0; }
  render() {
    if (!this.input) return;
    this.toggleAttribute('data-disabled', this.input.disabled);
    const r = this.ratio(), from = this.hasAttribute('bipolar') ? .5 : 0, fill = this.shadowRoot.querySelector('[part="fill"]');
    fill.style.left = `${Math.min(r, from) * 100}%`;
    fill.style.width = `${Math.abs(r - from) * 100}%`;
    const t = this.thumb();
    this.shadowRoot.querySelector('[part="thumb"]').style.left = `calc(${t / 2}px + (100% - ${t}px) * ${r})`;
    const unit = this.getAttribute('unit');
    this.popup.update(popupText(this.input, `${this.input.value}${unit ? ` ${unit}` : ''}`));
  }
  // Fractions of the track (the caller picks the dB scale). Mono: right defaults to left.
  setLevels(left, right = left, clipping = false) {
    const clamp = v => Math.min(1, Math.max(0, Number(v) || 0));
    this.style.setProperty('--meter-l', clamp(left).toFixed(4));
    this.style.setProperty('--meter-r', clamp(right).toFixed(4));
    this.toggleAttribute('data-clipping', Boolean(clipping));
  }
  drag(event) {
    if (!this.input || this.input.disabled || event.button > 0) return;
    event.preventDefault();
    this.input.focus({preventScroll: true});
    this.setPointerCapture(event.pointerId);
    const {min, max} = this.range();
    let moved = false, last = event.clientX, value = Number(this.input.value);
    this.popup.drag(true);
    const set = v => {
      const before = this.input.value;
      this.input.value = Math.min(max, Math.max(min, v));
      if (this.input.value !== before) { moved = true; this.input.dispatchEvent(new Event('input', {bubbles: true})); }
    };
    const t = this.thumb();
    const at = x => { const box = this.getBoundingClientRect(); return min + (max - min) * Math.min(1, Math.max(0, (x - box.left - t / 2) / Math.max(1, box.width - t))); };
    set(value = at(event.clientX));
    const move = e => {
      // Shift: fine relative motion (10× slower) from the current value instead of jumping to the pointer.
      value = e.shiftKey ? value + (at(e.clientX) - at(last)) / 10 : at(e.clientX);
      last = e.clientX;
      set(value);
    };
    const up = () => {
      this.removeEventListener('pointermove', move); this.removeEventListener('pointerup', up); this.removeEventListener('pointercancel', up);
      if (moved) this.input.dispatchEvent(new Event('change', {bubbles: true}));
      this.popup.drag(false);
    };
    this.addEventListener('pointermove', move); this.addEventListener('pointerup', up); this.addEventListener('pointercancel', up);
  }
}
define('tl-slider', TlSlider);
