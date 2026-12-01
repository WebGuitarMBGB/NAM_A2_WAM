import {define, shadow} from '../define.js';
import './tl-icon-button.js';

// <tl-help label="About roles"><p>…</p></tl-help> — a small (?) button whose tooltip holds the
// light-DOM children. Hover or keyboard focus shows it, leaving hides it; a click pins it open
// until a press outside, Esc or a second click. The panel is a popover (top layer, above modal
// dialogs), placed under the button and kept inside the viewport.
const styles = `
  :host { display: inline-flex; vertical-align: middle; }
  [part="trigger"] { width: 20px; height: 20px; border-radius: 50%; color: var(--tl-text-muted); }
  [part="tip"] { margin: 0; inset: auto; position: fixed; max-width: min(320px, calc(100vw - 16px)); padding: 10px 12px;
    border: 1px solid var(--tl-border); border-radius: var(--tl-radius-md); background: var(--tl-surface-2);
    color: var(--tl-text-2); box-shadow: var(--tl-shadow-panel); font-size: var(--tl-fs-sm); line-height: 1.5; }
`;

export class TlHelp extends HTMLElement {
  static observedAttributes = ['label'];
  constructor() {
    super();
    const root = shadow(this, styles, '<tl-icon-button part="trigger" icon="help" size="sm" variant="ghost" aria-expanded="false"></tl-icon-button><div part="tip" popover role="tooltip"><slot></slot></div>');
    this.trigger = root.querySelector('[part="trigger"]');
    this.tip = root.querySelector('[part="tip"]');
    this.pinned = false;
    // Light dismiss closes the tip on a press outside it, the button included: a press on the
    // button while pinned only closes it.
    let wasPinned = false;
    this.trigger.addEventListener('pointerdown', () => { wasPinned = this.pinned && this.open; });
    this.trigger.addEventListener('click', () => {
      if (wasPinned) { wasPinned = false; this.close(); return; }
      this.show();
      this.pinned = true;
    });
    this.trigger.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') this.show(); });
    this.trigger.addEventListener('pointerleave', () => { if (!this.pinned) this.close(); });
    this.trigger.addEventListener('focus', () => { if (this.trigger.matches(':focus-visible')) this.show(); });
    this.trigger.addEventListener('blur', () => { if (!this.pinned) this.close(); });
    this.tip.addEventListener('toggle', (event) => {
      const open = event.newState === 'open';
      this.trigger.setAttribute('aria-expanded', String(open));
      if (!open) this.pinned = false;
    });
    window.addEventListener('resize', () => this.close());
  }
  connectedCallback() { this.attributeChangedCallback(); }
  attributeChangedCallback() {
    const label = this.getAttribute('label') || 'Help';
    this.trigger.setAttribute('aria-label', label);
  }

  get open() { return this.tip.matches(':popover-open'); }

  show() {
    if (!this.open) this.tip.showPopover();
    const anchor = this.trigger.getBoundingClientRect(), box = this.tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - box.width / 2, innerWidth - box.width - 8));
    const below = anchor.bottom + 6, above = anchor.top - box.height - 6;
    this.tip.style.left = `${left}px`;
    this.tip.style.top = `${below + box.height > innerHeight - 8 && above > 8 ? above : below}px`;
  }

  close() { if (this.open) this.tip.hidePopover(); }
}
define('tl-help', TlHelp);
