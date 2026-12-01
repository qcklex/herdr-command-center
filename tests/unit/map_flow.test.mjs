// The prompt animation in the map: reading the orchestrator's reply as text, and the wiring in ui/map.js (source checks).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const map = fs.readFileSync(path.join(root, 'ui/map.js'), 'utf8');
const block = map.slice(map.indexOf('// BEGIN parse-allocation'), map.indexOf('// END parse-allocation'));
const parse = new Function(`${block}\nreturn parseAllocation;`)();
const A = ['web-lead', 'builder', 'a31', 'growth-writer'], T = ['Captions', 'Web', 'tab 2'], S = ['Growth', 'Acme', 'Festival 2027'];

test('MF01 parseAllocation reads "space > tab > agent" from a reply, however it is punctuated', () => {
  assert.deepEqual(parse('Sent to Growth › Captions › growth-writer. It is working.', A, T, S), { agent: 'growth-writer', tab: 'Captions', space: 'Growth' });
  assert.deepEqual(parse('Growth > tab 2 > a31 (idle)', A, T, S), { agent: 'a31', tab: 'tab 2', space: 'Growth' });
  assert.deepEqual(parse('**Festival 2027** → `Web` → `web-lead`\nStatus: working', A, T, S), { agent: 'web-lead', tab: 'Web', space: 'Festival 2027' });
});
test('MF02 it never guesses: no chain, an unknown agent, or a name that is only part of another word gives null', () => {
  assert.deepEqual(parse('Done, thanks.', A, T, S), { agent: null, tab: null, space: null });
  assert.equal(parse('Growth › Captions › somebody-else', A, T, S).agent, null);
  assert.equal(parse('Growth › Captions › the builders', A, T, S).agent, null, '"builders" is not "builder"');
  assert.equal(parse('Growth › Captions › pre-builder', A, T, S).agent, null);
  assert.deepEqual(parse('', A, T, S), { agent: null, tab: null, space: null }); assert.deepEqual(parse(null, A, T, S), { agent: null, tab: null, space: null });
});
test('MF03 text is data: a reply with markup, a very long reply, or odd characters only ever yields names from the lists', () => {
  const r = parse('<img src=x onerror=alert(1)> › <b>Captions</b> › web-lead' + ' x'.repeat(5000), A, T, S);
  assert.ok([null, ...A].includes(r.agent)); assert.ok([null, ...T].includes(r.tab)); assert.ok([null, ...S].includes(r.space));
  assert.doesNotThrow(() => parse('a › b › (((', ['(((', '[x', 'a.b*'], ['['], ['\\']));
});
test('MF04 the map draws the arc inside the map, from the middle node (the Spaces Orchestrator), only for a command that went through it', () => {
  assert.match(map, /function arcFlight\(from, to, caption\)/);
  assert.match(map, /arcFlight\(sn, hit\.node/);
  assert.match(map, /!c\.routedTo && orch && c\.reply/);                  // direct routes keep the old Secretary-to-agent packet
  assert.match(map, /const flow = el\('div', 'map-flow'\)/); assert.match(map, /stage\.append\([^)]*flow\)/);   // the caption is inside the stage
  assert.match(map, /tickArcs\(dt\)/); assert.match(map, /packets\.length \|\| arcs\.length/);   // drawn on demand: the loop runs while an arc is alive
  assert.match(map, /clearArcs\(\); \}/);                                   // a rebuilt map leaves no arc behind
  assert.doesNotMatch(map, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
});

test('MF05 the names on the map match herdr: the middle node is the Spaces Orchestrator, the space holding that agent is not drawn twice, and every other space keeps its herdr name', () => {
  assert.match(map, /const HUB_NAME = 'Spaces Orchestrator';/);
  assert.match(map, /kind: 'Secretary', name: HUB_NAME/);
  assert.match(map, /filter\(w => w\.id !== orchId\)/);
  assert.doesNotMatch(map, /ORCH_SHOWN_AS/);                              // no space is shown under another space's name
  assert.match(map, /const nm = isDivider\(ws\.label\) \? '\(divider\)' : \(ws\.label \|\| ws\.id\)/);
  assert.match(map, /JSON\.stringify\(\[orchId, wss\.map/);              // a rebuilt map when the orchestrator appears or moves
});
test("MF06 the map has no 'You' node: the Spaces Orchestrator is the top of the chain", () => {
  assert.ok(!/kind:\s*'You'|kind === 'You'/.test(map));
  assert.ok(!/\bYou:\s*\.\d/.test(map));
  assert.match(map, /kind: 'Secretary', name: HUB_NAME/);
});
test('MF07 colours are compared by their parts: THREE.Color has no distanceTo, and calling it threw on every orb frame', () => {
  assert.ok(!/\.value\.distanceTo\(c[AB]\)/.test(map));
});
