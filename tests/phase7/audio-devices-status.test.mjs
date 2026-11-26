import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {AudioDevicesStatus} from '../../examples/wam/AudioDevicesStatus.js';
import {SettingsView, SETTINGS_ORDER} from '../../examples/wam/SettingsView.js';

function fixture({recoverHidden = true, options = 1} = {}) {
  const item = {dataset: {}, title: 'Settings'};
  const recover = {hidden: recoverHidden};
  const input = {options: {length: options}};
  let notify;
  class Observer { constructor(callback) { notify = callback; } observe() {} }
  const status = new AudioDevicesStatus({item, recover, input, Observer});
  return {status, item, recover, input, notify: () => notify()};
}

test('the Settings button flags recovery and a missing input device', () => {
  const f = fixture();
  assert.equal('alert' in f.item.dataset, false);
  assert.equal(f.item.title, 'Settings');
  f.recover.hidden = false; f.notify();
  assert.equal('alert' in f.item.dataset, true);
  assert.equal(f.item.title, 'Settings: audio needs recovering');
  f.recover.hidden = true; f.input.options.length = 0; f.notify();
  assert.equal(f.item.title, 'Settings: no audio input device');
  f.input.options.length = 2; f.notify();
  assert.equal('alert' in f.item.dataset, false);
  assert.equal(f.item.title, 'Settings');
});

test('Settings opens on Audio while audio needs attention, otherwise on the last section', () => {
  const button = {setAttribute() {}, disabled: false};
  let alert = '';
  const view = new SettingsView({button, home: null, prefer: () => alert ? 'audio' : null});
  const opened = [];
  view.open = (id) => opened.push(id);
  view.current = 'studio';
  button.onclick();
  alert = 'Audio needs recovering';
  button.onclick();
  assert.deepEqual(opened, ['studio', 'audio']);
});

test('sections follow one order: General, Audio, Recording, Studio, Account, Advanced', async () => {
  assert.deepEqual(Object.entries(SETTINGS_ORDER).sort((a, b) => a[1] - b[1]).map(([id]) => id),
    ['general', 'audio', 'recording', 'studio', 'account', 'advanced']);
  const button = {setAttribute() {}, disabled: true};
  const view = new SettingsView({button, home: null});
  for (const id of ['advanced', 'account', 'studio', 'recording', 'audio', 'general']) view.addSection({id, order: SETTINGS_ORDER[id]});
  assert.deepEqual(view.sections.map((section) => section.id), ['general', 'audio', 'recording', 'studio', 'account', 'advanced']);
  // Every owner registers with the shared order, never a literal that could tie.
  for (const path of ['main.js', 'ui/Appearance.js', 'projects/StudioSettings.js', 'account/index.js', 'account/AccountPanel.js']) {
    const source = await readFile(new URL(`../../examples/wam/${path}`, import.meta.url), 'utf8');
    for (const [, order] of source.matchAll(/addSection\(\{[^}]*?order:\s*([^,}]+)/g)) assert.match(order.trim(), /^SETTINGS_ORDER\.\w+$/, path);
  }
});

test('a section can show its markup and add rendered content below it', () => {
  const appended = [];
  const content = {replaceChildren() { appended.length = 0; }, append(...nodes) { appended.push(...nodes); }};
  const element = {hidden: true, parentElement: null};
  const button = {setAttribute() {}, disabled: true};
  const view = new SettingsView({button, home: null});
  view.addSection({id: 'audio', order: 2, element, render: (container) => { container.append('facts'); return () => appended.push('cleaned'); }});
  Object.assign(view, {dialog: {}, content, current: 'audio'});
  view.refresh('audio');
  assert.deepEqual(appended, [element, 'facts']);
  assert.equal(element.hidden, false);
  view.cleanup();
  assert.equal(appended.at(-1), 'cleaned');
});

test('device controls live in Settings > Audio, outside the navigation column, with no popup left', async () => {
  const html = await readFile(new URL('../../examples/wam/index.html', import.meta.url), 'utf8');
  const sidebar = html.slice(html.indexOf('<aside class="host-sidebar"'), html.indexOf('</aside>'));
  const audio = html.slice(html.indexOf('id="audioDevicesBody"'), html.indexOf('id="settingsAdvanced"'));
  assert.ok(html.indexOf('id="settingsPanels"') < html.indexOf('id="audioDevicesBody"'));
  for (const id of ['inputDevice', 'outputDevice', 'authorizeOutput', 'refreshDevices', 'recoverAudio']) {
    assert.match(audio, new RegExp(`id="${id}"`));
    assert.doesNotMatch(sidebar, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(html, /audioDevicesDialog|data-nav="devices"/);
});

test('every Settings help text has one size, nested or not', async () => {
  const css = await readFile(new URL('../../examples/wam/host.css', import.meta.url), 'utf8');
  assert.match(css, /\.settings-content \.host-help \{ font-size: var\(--tl-fs-sm\); \}/);
  assert.doesNotMatch(css, /\.settings-content > \.host-help/);
});
