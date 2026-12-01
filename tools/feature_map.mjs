import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGate } from './heavy_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AREAS = ['voice', 'routing', 'dispatch', 'reports', 'control', 'view', 'platform', 'phone'];
const KINDS = ['unit', 'isolated', 'command'];
const PROOF_LIMIT_MS = 10 * 60 * 1000;
const MODULE_DIRS = [['core', '.mjs'], ['electron', '.mjs'], ['ui', '.js'], ['tools', '.mjs']];

const listDir = (root, dir, ext) => { try { return fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith(ext)).sort().map(f => `${dir}/${f}`); } catch { return []; } };

/**
 * @param {Record<string, any>} map
 * @param {string} [root]
 * @returns {string[]} problems, empty when the map is sound
 */
export function checkMap(map, root = ROOT) {
  const problems = [];
  const seen = new Set(), codeSeen = new Set(), testSeen = new Set();
  const features = Array.isArray(map?.features) ? map.features : [];
  if (!features.length) problems.push('features: none');
  for (const f of features) {
    const at = `feature ${f?.id ?? '?'}`;
    if (typeof f?.id !== 'string' || !/^[a-z]+\.[a-z0-9-]+$/.test(f.id)) { problems.push(`${at}: id must look like area.name`); continue; }
    if (seen.has(f.id)) problems.push(`${at}: duplicate id`);
    seen.add(f.id);
    if (!AREAS.includes(f.area) || f.id.split('.')[0] !== f.area) problems.push(`${at}: area must be one of ${AREAS.join(', ')} and match the id`);
    for (const k of ['name', 'reach']) if (typeof f[k] !== 'string' || !f[k].trim()) problems.push(`${at}: ${k} is empty`);
    if (!Array.isArray(f.code) || !f.code.length) problems.push(`${at}: code is empty`);
    for (const c of f.code ?? []) { codeSeen.add(c); if (!fs.existsSync(path.join(root, c))) problems.push(`${at}: code file ${c} does not exist`); }
    if (!Array.isArray(f.proof) || !f.proof.length) problems.push(`${at}: no proof`);
    for (const p of f.proof ?? []) {
      if (!KINDS.includes(p?.kind)) { problems.push(`${at}: proof kind must be one of ${KINDS.join(', ')}`); continue; }
      if (p.kind === 'command') { if (typeof p.cmd !== 'string' || !p.cmd.trim()) problems.push(`${at}: command proof without cmd`); continue; }
      if (!Array.isArray(p.files) || !p.files.length) { problems.push(`${at}: ${p.kind} proof without files`); continue; }
      const text = [];
      for (const file of p.files) {
        testSeen.add(file);
        const full = path.join(root, file);
        if (!fs.existsSync(full)) { problems.push(`${at}: test file ${file} does not exist`); continue; }
        text.push(fs.readFileSync(full, 'utf8'));
      }
      for (const id of p.ids ?? []) {
        if (!new RegExp('[\'"`]' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(text.join('\n'))) problems.push(`${at}: no test named ${id} in ${p.files.join(', ')}`);
      }
    }
  }
  for (const [dir, ext] of MODULE_DIRS) for (const f of listDir(root, dir, ext)) if (!codeSeen.has(f)) problems.push(`module ${f} belongs to no feature`);
  for (const f of [...listDir(root, 'tests/unit', '.test.mjs'), ...listDir(root, 'tests/isolated', '.test.mjs')]) if (!testSeen.has(f)) problems.push(`test ${f} proves no feature`);
  const cov = map?.herdr_commands;
  if (!cov || cov.source !== 'docs/coverage.json') problems.push('herdr_commands must point at docs/coverage.json');
  else {
    let rows;
    try { rows = JSON.parse(fs.readFileSync(path.join(root, cov.source), 'utf8')); } catch { rows = null; }
    if (!Array.isArray(rows) || !rows.length) problems.push('docs/coverage.json is not a list of rows');
    else for (const r of rows) if ((r.status === 'exposed' || r.status === 'exposed-read') && !r.test) problems.push(`coverage row ${r.cli || r.socket_method}: exposed with no test`);
    for (const file of cov.proof?.files ?? []) if (!fs.existsSync(path.join(root, file))) problems.push(`herdr_commands: ${file} does not exist`);
    if (!(cov.proof?.files ?? []).length) problems.push('herdr_commands: no proof files');
  }
  return problems;
}

export function proofCommand(p) {
  if (p.kind === 'command') return { cmd: '/bin/sh', args: ['-c', p.cmd], env: {}, heavy: p.heavy === true };
  const args = ['--test', '--test-reporter=tap'];
  if (p.kind === 'isolated') args.push('--test-concurrency=1');
  if (p.ids?.length) args.push(`--test-name-pattern=^(${p.ids.join('|')})\\b`);
  args.push(...p.files);
  return { cmd: process.execPath, args, env: p.kind === 'isolated' ? { HERDR_TEST_ISOLATED: '1' } : {}, heavy: p.kind === 'isolated' };
}

const count = (out, k) => +(out.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? 0);

function runOne(c, children) {
  return new Promise(resolve => {
    const child = spawn(c.cmd, c.args, { cwd: ROOT, env: { ...process.env, ...c.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const limit = setTimeout(() => { out += `\nnot ok - proof did not finish within ${PROOF_LIMIT_MS / 60000} minutes and was stopped\n`; child.kill('SIGKILL'); }, PROOF_LIMIT_MS);
    child.on('close', code => { clearTimeout(limit); children.delete(child); resolve({ code: code ?? 1, pass: count(out, 'pass'), fail: count(out, 'fail'), todo: count(out, 'todo'), out }); });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/feature-map.json'), 'utf8'));
  const problems = checkMap(map);
  if (problems.length) { for (const p of problems) console.log('PROBLEM ' + p); console.log(`feature map: ${problems.length} problem(s)`); process.exit(1); }
  if (!argv.includes('--run')) { console.log(`feature map ok: ${map.features.length} features`); return; }

  const heavy = argv.includes('--heavy');
  const only = argv.includes('--only') ? new Set(String(argv[argv.indexOf('--only') + 1]).split(',')) : null;
  const gate = createGate({ label: 'herdr-command-center feature map run' });
  const children = new Set();
  gate.installHandlers(() => { for (const c of children) c.kill('SIGTERM'); });
  if (heavy) {
    if (gate.stopped()) { console.log('STOP file present; not running.'); process.exit(3); }
    const why = gate.refusal();
    if (why) { console.log(why); process.exit(3); }
    gate.take();
  }
  let failed = 0, skipped = 0, ran = 0;
  const jobs = [{ id: 'herdr_commands', proofs: [{ kind: 'unit', files: map.herdr_commands.proof.files }] }, ...map.features.map(f => ({ id: f.id, proofs: f.proof }))];
  for (const job of jobs) {
    if (only && !only.has(job.id)) continue;
    ran++;
    let pass = 0, fail = 0, todo = 0, skip = 0;
    for (const p of job.proofs) {
      const c = proofCommand(p);
      if (c.heavy && !heavy) { skip++; continue; }
      const r = await runOne(c, children);
      if (p.kind === 'command') { if (r.code === 0) pass++; else { fail++; console.log(r.out.split('\n').slice(-15).join('\n')); } continue; }
      pass += r.pass; fail += r.fail + (r.code !== 0 && !r.fail ? 1 : 0); todo += r.todo;
      if (r.code !== 0) console.log(r.out.split('\n').filter(l => /^not ok|^# Subtest/.test(l)).slice(0, 8).join('\n'));
      if (r.pass + r.todo === 0 && r.code === 0) { fail++; console.log(`${job.id}: proof ran no test (${p.files.join(', ')})`); }
    }
    if (fail) failed++;
    skipped += skip;
    console.log(`${fail ? 'FAIL' : skip && !pass ? 'SKIP' : 'PASS'}  ${job.id.padEnd(34)} ${pass} passed, ${fail} failed${todo ? `, ${todo} known gaps` : ''}${skip ? `, ${skip} heavy proof(s) not run (use --heavy)` : ''}`);
  }
  gate.release();
  console.log(`feature map run: ${ran - failed} of ${ran} features green${failed ? `, ${failed} FAILED` : ''}${skipped ? `, ${skipped} heavy proof(s) skipped` : ''}`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
