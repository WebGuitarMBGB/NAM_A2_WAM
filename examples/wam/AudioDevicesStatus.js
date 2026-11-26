// Audio devices live in Settings > Audio (index.html, #audioDevicesBody);
// main.js keeps driving their controls (#inputDevice, #recoverAudio...) by id.
// This flags the Settings button when audio needs recovering or no input
// device is listed, and main.js then opens Settings on Audio (prefer).
export class AudioDevicesStatus {
  constructor({item, recover = null, input = null, Observer = globalThis.MutationObserver}) {
    Object.assign(this, {item, recover, input});
    this.title = item.title || 'Settings';
    if (Observer) {
      const observer = new Observer(() => this.render());
      if (recover) observer.observe(recover, {attributes: true, attributeFilter: ['hidden']});
      if (input) observer.observe(input, {childList: true});
    }
    this.render();
  }

  get alert() {
    if (this.recover && !this.recover.hidden) return 'Audio needs recovering';
    if (this.input && !this.input.options?.length) return 'No audio input device';
    return '';
  }

  render() {
    const alert = this.alert;
    if (alert) this.item.dataset.alert = '';
    else delete this.item.dataset.alert;
    this.item.title = alert ? `${this.title}: ${alert.toLowerCase()}` : this.title;
  }
}
