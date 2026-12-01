import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDot, buildChart, toMermaid, toSvg } from '../../tools/tla_chart.mjs';
import { CONFIGS, JAR_SHA256, summary } from '../../tools/tla_check.mjs';
import * as view from '../../model/views.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const tla = read('model/CommandFlow.tla');
const defined = new Set([...tla.matchAll(/^([A-Za-z]\w*)(?:\([^)]*\))?\s*==/gm)].map(m => m[1]));

test('MC01 every configuration names only invariants and properties that the model defines, and both configurations check the same rules', () => {
  const rules = cfg => [...cfg.matchAll(/^\s{2}(\w+)\s*$/gm)].map(m => m[1]);
  const [a, b] = CONFIGS.map(f => read(f));
  assert.ok(rules(a).length >= 9);
  for (const r of rules(a)) assert.ok(defined.has(r), `${r} is not defined in CommandFlow.tla`);
  assert.deepEqual(rules(a), rules(b));
  assert.match(a, /Immediate = FALSE/); assert.match(b, /Immediate = TRUE/);
  assert.match(a, /SPECIFICATION Spec/);
});

test('MC02 the three safety rules are written as rules over every step, not as comments: flagged text, typing into a blocked agent, writes while unarmed', () => {
  for (const name of ['FlaggedLeavesByClick', 'TypesOnlyWhenUnblocked', 'WritesOnlyWhenArmed', 'FlaggedOnlyByClickState', 'NoTypeAfterBlockedRead']) assert.ok(defined.has(name), name);
  for (const name of ['FlaggedLeavesByClick', 'TypesOnlyWhenUnblocked', 'WritesOnlyWhenArmed']) assert.match(tla, new RegExp(`^${name} == \\[\\]\\[`, 'm'));
  for (const f of CONFIGS) { const cfg = read(f); for (const name of ['FlaggedLeavesByClick', 'TypesOnlyWhenUnblocked', 'WritesOnlyWhenArmed']) assert.match(cfg, new RegExp(`^\\s+${name}\\s*$`, 'm')); }
});

test('MC03 every step the view labels is a real action in the model, and every action in Next is either labelled or one the chart hides inside a state', () => {
  const next = tla.slice(tla.indexOf('Next =='), tla.indexOf('Spec =='));
  const actions = [...new Set([...next.matchAll(/\b([A-Z][A-Za-z]+)\b(?=\s*(?:\\\/|\(|\n|$))/g)].map(m => m[1]))].filter(n => defined.has(n) && !['Texts', 'BOOLEAN'].includes(n));
  assert.ok(actions.length >= 20, `found only ${actions.length} actions`);
  const labelled = new Set([...view.step.toString().matchAll(/case '(\w+)'/g)].map(m => m[1]));
  for (const l of labelled) assert.ok(actions.includes(l), `${l} is labelled but not in Next`);
  const inside = ['AgentStarts', 'AgentBlocks', 'AgentFinishes', 'ToggleArmed', 'PanelWrite', 'Clear'];
  for (const a of actions) assert.ok(labelled.has(a) || inside.includes(a), `${a} is neither labelled nor listed as hidden`);
});

const dot = [
  'strict digraph DiskGraph {',
  '1 [label="/\\\\ voice = \\"idle\\"\\n/\\\\ row = \\"none\\"\\n/\\\\ typed = FALSE\\n/\\\\ writeTick = 0",style = filled]',
  '1 -> 2 [label="ListenStart",color="black",fontcolor="black"];',
  '2 [label="/\\\\ voice = \\"listening\\"\\n/\\\\ row = \\"none\\"\\n/\\\\ typed = FALSE\\n/\\\\ writeTick = 0"];',
  '2 -> 2 [label="ToggleArmed",color="black",fontcolor="black"];',
  '2 -> 1 [label="Cancel",color="black",fontcolor="black"];',
  '}',
].join('\n');

test('MC04 the TLC state graph is read into states and steps, and the initial state is the filled one', () => {
  const g = parseDot(dot);
  assert.equal(g.states.size, 2); assert.equal(g.edges.length, 3); assert.equal(g.initial, '1');
  assert.deepEqual(g.states.get('1'), { voice: 'idle', row: 'none', typed: false, writeTick: 0 });
  assert.deepEqual(parseDot('7 [label="/\\\\ row = <<\\"queued\\", \\"none\\">>\\n/\\\\ typed = <<TRUE, FALSE>>"]').states.get('7'), { row: ['queued', 'none'], typed: [true, false] });
});

test('MC05 the chart merges model states into the reader\'s states, hides steps that stay inside one, and refuses an unlabelled step', () => {
  const c = buildChart(parseDot(dot), view);
  assert.deepEqual(c.states.map(s => s.name).sort(), ['Listening', 'Ready for a command']);
  assert.equal(c.initial, 'Ready for a command');
  assert.deepEqual(c.arrows.map(a => a.text).sort(), ['you cancel, or nothing usable is heard', 'you press the mic']);
  assert.ok(c.hidden.includes('ToggleArmed'));
  assert.throws(() => buildChart(parseDot(dot.replace('"ListenStart"', '"Mystery"')), view), /Mystery changes the chart state/);
});

test('MC06 the Mermaid and SVG are made from the chart; the committed files carry every state and arrow of the committed model', () => {
  const c = buildChart(parseDot(dot), { ...view, containers: {} });
  assert.match(toMermaid(c, { ...view, containers: {} }), /^stateDiagram-v2$/m);
  const mmd = read('model/command-flow.mmd'), svg = read('model/command-flow.svg');
  for (const name of Object.keys(view.layout)) { assert.ok(mmd.includes(`state "${name}"`), name); assert.ok(svg.includes(name.split(' ')[0]), name); }
  for (const box of Object.keys(view.containers)) assert.ok(mmd.includes(`state "${box}"`) && svg.includes(box));
  assert.ok((mmd.match(/-->/g) ?? []).length >= 20);
  assert.ok(toSvg(buildChart(parseDot(dot), { ...view, containers: {}, layout: { Listening: [1, 0], 'Ready for a command': [0, 0] } }), { ...view, containers: {}, layout: { Listening: [1, 0], 'Ready for a command': [0, 0] } }).startsWith('<svg'));
});

test('MC07 the jar is pinned by checksum and a TLC summary is read for clean runs, state counts and errors', () => {
  assert.match(JAR_SHA256, /^[0-9a-f]{64}$/);
  assert.deepEqual(summary('Model checking completed. No error has been found.\n2,124 distinct states found'), { clean: true, states: 2124, error: null });
  assert.equal(summary('Progress(9): 10 states generated, 5 distinct states found, 2 left\n20 states generated, 9 distinct states found, 0 states left on queue.').states, 9);
  assert.equal(summary('Error: Invariant X is violated.').clean, false);
  assert.equal(summary('Error: Invariant X is violated.').error, 'Error: Invariant X is violated.');
});

test('MC08 a third configuration checks two commands in flight at once, with the same safety rules', () => {
  const two = read('model/CommandFlowTwo.cfg');
  assert.match(two, /Count = 2/); assert.match(two, /Overlap = TRUE/);
  for (const name of ['FlaggedLeavesByClick', 'TypesOnlyWhenUnblocked', 'WritesOnlyWhenArmed', 'OneRowPerSend', 'QueuedResolves', 'SeenResolves']) assert.match(two, new RegExp(`^\\s+${name}\\s*$`, 'm'));
  assert.ok(CONFIGS.includes('model/CommandFlowTwo.cfg'));
});
