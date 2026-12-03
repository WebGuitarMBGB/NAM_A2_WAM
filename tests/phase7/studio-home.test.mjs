import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ProjectsWorkspace} from '../../examples/wam/projects/ProjectsWorkspace.js';

function workspace({project = {id: 1, name: 'Jam', owned: true}, dirty = false, busy = false} = {}) {
  const w = Object.create(ProjectsWorkspace.prototype);
  Object.defineProperty(w, 'dirty', {get: () => dirty});
  Object.assign(w, {project, recording: busy ? {busy: true} : null, saving: false, renders: 0, events: [],
    render() { this.renders++; }, setProject(next) { this.project = next; }, confirmPreviewDiscard: async () => true});
  w.dispatchEvent = (event) => { w.events.push(event.detail?.project ?? null); return true; };
  return w;
}

test('Home closes the open project and tells the navigation', async () => {
  const w = workspace();
  assert.equal(await w.home(), true);
  assert.equal(w.project, null);
  assert.deepEqual(w.events, [null]);
});

test('Home is refused while recording, and keeps a project whose preview is not discarded', async () => {
  const busy = workspace({busy: true});
  assert.equal(await busy.home(), false);
  assert.equal(busy.project.name, 'Jam');
  const preview = workspace();
  preview.confirmPreviewDiscard = async () => false;
  assert.equal(await preview.home(), false);
  assert.equal(preview.project.name, 'Jam');
});

test('Studio loads on Home; only a shared-project link opens one, once signed in', async () => {
  const opened = [];
  const make = (openLinked, signedIn) => {
    const w = Object.create(ProjectsWorkspace.prototype);
    Object.assign(w, {openLinked, account: {signedIn}, api: {available: true, listProjects: async () => [{id: 7}, {id: 9}], listPresets: async () => []},
      storage: {getItem: () => '9'}, report() {}, render() {}, setProject() {}, open: async (id) => opened.push(id)});
    w.dispatchEvent = () => true;
    return w;
  };
  await make(false, true).load();
  assert.deepEqual(opened, []);
  const guest = make(true, false);
  await guest.load();
  assert.equal(guest.openLinked, true, 'the link waits for sign-in');
  guest.account.signedIn = true;
  await guest.load();
  assert.deepEqual(opened, [9]);
  assert.equal(guest.openLinked, false);
});

test('a project list answered after the account changed does not replace the new account list', async () => {
  const answers = [];
  const w = Object.create(ProjectsWorkspace.prototype);
  const reports = [], renders = [];
  Object.assign(w, {openLinked: false, account: {signedIn: true},
    api: {available: true, listProjects: () => new Promise((resolve, reject) => answers.push({resolve, reject})), listPresets: async () => []},
    report: (message) => reports.push(message), render() { renders.push(this.projects.map((project) => project.name)); }, setProject() {}});
  w.dispatchEvent = () => true;
  const previous = w.load(), current = w.load();
  answers[1].resolve([{id: 26, name: 'zzz'}]);
  await current;
  answers[0].resolve([{id: 24, name: 'Owner project'}, {id: 23, name: 'Another'}]);
  await previous;
  assert.deepEqual(w.projects.map((project) => project.name), ['zzz']);
  assert.deepEqual(renders, [['zzz']]);

  const failed = w.load(), next = w.load();
  answers[3].resolve([{id: 26, name: 'zzz'}]);
  await next;
  answers[2].reject(new Error('Sign in to continue.'));
  await failed;
  assert.deepEqual(reports, [], 'the previous account error is not reported either');
});

test('Studio has no breadcrumb, and the canvas holds the project list', async () => {
  const html = await readFile(new URL('../../examples/wam/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /studio-breadcrumb|studioCrumbHome/);
  assert.match(html, /<section class="studio-home" id="studioHome" aria-label="Projects" hidden>/);
  assert.doesNotMatch(html, /id="projectSelect"|id="trackInspector"|id="inspectorPreset"/);
  const workspace = await readFile(new URL('../../examples/wam/projects/ProjectsWorkspace.js', import.meta.url), 'utf8');
  assert.match(workspace, /this\.\$\('projectNew'\)\.hidden = Boolean\(this\.project\)/, 'New project only on Home');
});

test('Delete never deletes a shared project', async () => {
  const deleted = [], reports = [];
  const w = Object.create(ProjectsWorkspace.prototype);
  Object.assign(w, {saving: false, projects: [{id: 1, name: 'Mine', owned: true, trackCount: 2}, {id: 2, name: 'Theirs', owned: false, trackCount: 1}],
    api: {deleteProject: async (id) => deleted.push(id)}, report: (text) => reports.push(text), render() {}});
  await w.deleteProject(w.projects[1]);
  assert.deepEqual(deleted, []);
});

test('Delete project lives in the open project ⋯ menu, not in the Home table', async () => {
  for (const path of ['../../examples/wam/index.html', '../../web/app/views/rack/show.html.erb']) {
    const html = await readFile(new URL(path, import.meta.url), 'utf8');
    assert.match(html, /<tl-menu id="projectMore"[\s\S]*id="projectDelete"[\s\S]*<\/tl-menu>/, path);
  }
  const workspace = await readFile(new URL('../../examples/wam/projects/ProjectsWorkspace.js', import.meta.url), 'utf8');
  assert.doesNotMatch(workspace, /'Action'\]|studio-project-action/);
});

// Minimal DOM where every dialog is confirmed as soon as it opens.
function confirmingDocument() {
  const element = () => new Proxy({listeners: {}, classList: {add() {}, remove() {}, toggle() {}}, style: {}, dataset: {}}, {get(target, key) {
    if (key in target) return target[key];
    if (key === 'addEventListener') return (type, listener) => { target.listeners[type] = listener; };
    if (key === 'showModal') return () => { target.returnValue = 'ok'; queueMicrotask(() => target.listeners.close?.()); };
    return () => {};
  }, set(target, key, value) { target[key] = value; return true; }});
  return {body: element(), createElement: element};
}

test('Deleting the open project goes back to Home', async () => {
  const deleted = [], previous = globalThis.document;
  let loads = 0;
  const project = {id: 7, name: 'Open', owned: true, tracks: []};
  const w = Object.create(ProjectsWorkspace.prototype);
  Object.assign(w, {saving: false, project, projects: [project], report() {},
    api: {deleteProject: async (id) => deleted.push(id)}, load: async () => { loads += 1; }});
  globalThis.document = confirmingDocument();
  try { await w.deleteProject(); } finally { globalThis.document = previous; }
  assert.deepEqual(deleted, [7]);
  assert.equal(loads, 1);
});
