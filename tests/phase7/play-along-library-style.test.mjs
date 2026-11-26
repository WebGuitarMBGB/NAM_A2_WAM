import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read = path => readFile(new URL(`../../examples/wam/${path}`, import.meta.url), 'utf8');

test('library rows carry no LED dot: dots are kept for on/off switches', async () => {
  const [css, element] = await Promise.all([read('backing-track-player/backing-track-player.css'), read('backing-track-player/BackingTrackPlayerElement.js')]);
  assert.doesNotMatch(css, /#list button>i/);
  assert.match(element, /button\.append\(cell\('span','name',track\.title\)\)/);
  assert.match(css, /\.led-toggle\[aria-pressed=true\]/, 'the Loop switch keeps its LED');
});

test('the open track stands out: strong tint kept on hover, 3px bar and accent title', async () => {
  const css = await read('backing-track-player/backing-track-player.css');
  assert.match(css, /#list tbody tr\[aria-selected=true\]:has\(td:not\(\.empty\)\):hover\{background:var\(--tl-accent-tint-strong/);
  assert.match(css, /#list tr\[aria-selected=true\] td\.title\{box-shadow:inset 3px 0 0 var\(--tl-accent/);
  // As specific as the base title rule (#list td.title button), and later, so the accent wins.
  assert.ok(css.indexOf('#list td.title button[aria-pressed=true]{color:var(--tl-accent') > css.indexOf('#list td.title button{'));
});

test('in Play the column header stays on top of the scrolling rows', async () => {
  const css = await read('backing-track-player/backing-track-player.css');
  assert.match(css, /#list thead th\{position:sticky;top:0;/);
  assert.doesNotMatch(css, /:host\(\[placement=top\]\) #list thead th\{position:static/);
  assert.match(css, /:host\(\[placement=top\]\) #list thead th\{background:var\(--tl-surface-1/, 'the header takes the solid card surface');
});

test('a track is renamed from a pencil next to its title, as a Studio project', async () => {
  const [html, main] = await Promise.all([read('index.html'), read('main.js')]);
  const titleRow = html.slice(html.indexOf('<h2 id="playTitle">'), html.indexOf('id="playMeta"'));
  assert.match(titleRow, /<tl-icon-button id="playRename" icon="edit"[^>]*aria-label="Rename track"[^>]*hidden>/);
  const actions = html.slice(html.indexOf('id="playTrackActions"'), html.indexOf('</header>', html.indexOf('id="playTrackActions"')));
  assert.doesNotMatch(actions, /playRename/);
  // Hidden on the library too, not only when a track without rename is open.
  assert.match(main, /\$\('#playRename'\)\.hidden=!actions\?\.rename;if\(!actions\)return;/);
});
