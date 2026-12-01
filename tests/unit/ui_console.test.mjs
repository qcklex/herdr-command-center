// The console look and the calmer map: structure and rules checked from the source (no browser needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('ui/index.html'), css = read('ui/app.css'), map = read('ui/map.js'), spaces = read('ui/spaces.js'), notify = read('ui/notify.js');

test('CN01 the console look is the default; light is opt-in and no system-dark media rule decides the colours any more', () => {
  const head = css.slice(0, css.indexOf('*{box-sizing'));
  assert.match(head, /--bg:#090c0f/);
  assert.match(head, /:root\[data-theme="light"\]\{/);
  assert.doesNotMatch(head, /prefers-color-scheme/);
  assert.match(html, /data-theme-set="auto"[^>]*>Default</);
});

test('CN02 the page order is: map, command bar, board, log, reports, then one collapsed More', () => {
  const at = id => html.indexOf(`id="${id}"`);
  assert.ok(at('command') < at('spaces') && at('spaces') < at('log-section') && at('log-section') < at('reports-section') && at('reports-section') < at('more'));
  assert.match(html, /<details class="more" id="more">/);
  assert.ok(!/<details class="more" id="more" open/.test(html), 'More starts closed');
  assert.match(html, /<details class="vset" id="vset">/);   // voice settings are tucked away too
  for (const id of ['acc-section', 'hist-section', 'sys-section', 'more-body']) assert.ok(at(id) > at('more'), `${id} is inside More`);
  assert.equal((html.match(/<details/g) || []).length, (html.match(/<\/details>/g) || []).length);
});

test('CN03 the Spaces manager and the notification switches live in More, and poll only while More is open', () => {
  assert.match(spaces, /getElementById\('more-body'\)/);
  assert.match(spaces, /moreEl && !moreEl\.open/);
  assert.match(notify, /getElementById\('acc-section'\)/);
});

test('CN04 the map opens on an overview and unfolds one space at a time', () => {
  for (const w of ['setFocus', 'buildBloom', 'applyDim', 'crumbsRender', 'waitBtn', 'planLabels']) assert.match(map, new RegExp(w));
  assert.match(map, /Escape/); assert.match(map, /ArrowRight/);
  // tabs and agents are only created for the opened space
  assert.match(map, /function buildBloom/); assert.doesNotMatch(map, /for \(const t of tabs\) \{\s*const ts/);
});

test('CN05 the map is light on the machine: draws on demand, pauses when hidden, one live stream, capped pixel ratio', () => {
  assert.match(map, /if \(document\.hidden \|\| !visible\)/);
  assert.match(map, /new IntersectionObserver/);
  assert.match(map, /dirty \|\| now - last >= gap/);
  assert.match(map, /Math\.min\(window\.devicePixelRatio \|\| 1, 1\.5\)/);
  assert.match(map, /powerPreference: 'low-power'/);
  assert.doesNotMatch(css.slice(css.indexOf('@keyframes ring'), css.indexOf('@keyframes ring') + 120), /drop-shadow/);   // no filter animation on status glyphs
  assert.match(map, /addEventListener\('state'/);             // board changes come from the stream
  assert.doesNotMatch(map, /setInterval\(pollState, 2000\)/);   // the old two-second poll is gone
  assert.match(map, /orbState === 'idle' \? Infinity : 33/);          // the idle orb is drawn once and breathes with CSS
});

test('CN06 the map still only reads, writes with textContent, and never evaluates text', () => {
  assert.doesNotMatch(map, /innerHTML|insertAdjacentHTML|eval\(|new Function|document\.write/);
  assert.equal((map.match(/post\('/g) || []).length, 1);        // the to-do drawer (its own endpoint); the orb only shows the state
  assert.doesNotMatch(map, /\/api\/voice\/act/);
  assert.match(map, /post\('\/api\/todos', body\)/);
});

test('CN07 the Send-prompts-to panel is its own plain-DOM script, and Send works while the mic is open (page and pill)', () => {
  const sendto = read('ui/sendto.js'), app = read('ui/app.js'), pill = read('ui/pill.js');
  assert.doesNotMatch(sendto, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
  assert.match(sendto, /\/api\/dispatch/); assert.match(sendto, /sendTo/);
  assert.match(app, /\['listening', 'hearing', 'processing'\]\.includes\(vs\.state\)\) \{ await voiceAct\('send'\)/);
  assert.match(pill, /st === 'listening' \|\| st === 'hearing'\) acts\.append\(button\('Cancel', 'cancel'\), button\('Send', 'send', 'primary'\)\)/);
});

test('CN08 the map inspector is dark in every theme, so its buttons and values carry their own light colours (not the light theme ink)', () => {
  assert.match(css, /\.map-insp \.btn,\.map-insp \.btn\.ghost\{background:rgba\(255,255,255,\.07\);color:#eceff1/);
  assert.match(css, /\.map-insp\{color:#e6ebee\}/);
});

test('CN09 the Kind switch and the accuracy bars do not share a style name, so the bars cannot squash the switch over "Send to"', () => {
  const bare = [...css.matchAll(/(?:^|[},])\s*\.seg\s*\{([^}]*)\}/g)].map(m => m[1]);
  assert.equal(bare.length, 1);
  assert.doesNotMatch(bare[0], /overflow|white-space|inline-flex/);
  assert.match(html, /<fieldset class="field seg" id="cmd-kind">/);
  assert.equal((html.match(/class="seg /g) || []).length, 0);
  assert.equal((html.match(/class="accseg (?:right|wrong|unrated)"/g) || []).length, 3);
  assert.match(css, /\.bar\{[^}]*\}\n\.accseg\{/);
});
