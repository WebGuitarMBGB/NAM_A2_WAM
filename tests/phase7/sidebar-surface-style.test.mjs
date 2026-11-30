import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read = path => readFile(new URL(`../../examples/wam/${path}`, import.meta.url), 'utf8');

test('every theme defines its own navigation column surface', async () => {
  const tokens = await read('ui/tokens.css');
  for (const scope of [':root {', ':root[data-theme="light"], :root[data-theme="warm"] {', ':root[data-theme="warm"] {', ':root[data-theme="teal"] {']) {
    const block = tokens.slice(tokens.indexOf(scope), tokens.indexOf('}', tokens.indexOf(scope)));
    assert.match(block, /--tl-sidebar-bg:\s*#[0-9a-f]{6}/, `${scope} sets --tl-sidebar-bg`);
  }
});

test('the navigation column and the rack dock share one surface, forming an L around the workspace', async () => {
  const css = await read('host.css');
  assert.match(css, /\.host-sidebar \{[^}]*background: var\(--tl-sidebar-bg\)/);
  assert.match(css, /\.rack-dock \{ display: flex;[^}]*background: var\(--tl-sidebar-bg\)/);
  assert.match(css, /\.rack-dock > \.rack-header \{ min-height: 0;[^}]*background: var\(--tl-sidebar-bg\); \}/, 'the preset header sits on the dock surface');
  assert.doesNotMatch(css, /\.rack-dock > \.rack-header \{[^}]*--tl-workspace-header/, 'no darker header tint in the dock');
});

test('a hidden navigation entry stays hidden despite the nav item display', async () => {
  const css = await read('host.css');
  assert.match(css, /\.host-nav-item\[hidden\] \{ display: none; \}/, 'non-admin accounts must not see the Admin entry');
});
