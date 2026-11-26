import {SETTINGS_ORDER} from '../SettingsView.js';
import {appendTrackControlPreference} from './TrackControlStyle.js';
export function registerAppearance(settings, appearance = globalThis.NamAppearance, trackControls = null) {
  settings.addSection({id: 'general', label: 'General', icon: 'sliders', order: SETTINGS_ORDER.general, render(container) {
    const heading = document.createElement('h3'); heading.textContent = 'General';
    const subheading = document.createElement('h4'); subheading.className = 'settings-subheading'; subheading.textContent = 'Appearance';
    const label = document.createElement('label'); label.htmlFor = 'appearanceTheme'; label.textContent = 'Theme';
    const select = document.createElement('select'); select.id = 'appearanceTheme';
    for (const [value, text] of [['dark', 'Lime'], ['teal', 'Teal'], ['light', 'Studio Light'], ['warm', 'Warm Studio'], ['system', 'Follow system']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; select.append(option);
    }
    select.value = appearance.preference;
    select.onchange = () => appearance.set(select.value);
    const sync = () => { select.value = appearance.preference; };
    globalThis.addEventListener('nam-appearance-change', sync);
    const note = document.createElement('p'); note.className = 'host-help';
    note.textContent = 'Applies to Play, Studio and host dialogs. Saved on this browser. Plugin interfaces may keep their own appearance.';
    // tl-select skins the native select, like the Audio device menus.
    const skin = document.createElement('tl-select'); skin.append(select);
    const field = document.createElement('div'); field.className = 'appearance-field'; field.append(label, skin);
    container.append(heading, subheading, field, note);
    const release=trackControls?appendTrackControlPreference(container,trackControls):null;
    return () => {globalThis.removeEventListener('nam-appearance-change', sync);release?.();};
  }});
}
