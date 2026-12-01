import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const JAR = path.join(ROOT, 'tools/tla/tla2tools.jar');
export const JAR_URL = 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar';
export const JAR_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
export const CONFIGS = ['model/CommandFlow.cfg', 'model/CommandFlowImmediate.cfg', 'model/CommandFlowTwo.cfg'];

export async function ensureJar() {
  const ok = () => fs.existsSync(JAR) && crypto.createHash('sha256').update(fs.readFileSync(JAR)).digest('hex') === JAR_SHA256;
  if (ok()) return;
  const res = await fetch(JAR_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`could not download tla2tools.jar: HTTP ${res.status}`);
  fs.mkdirSync(path.dirname(JAR), { recursive: true });
  fs.writeFileSync(JAR, Buffer.from(await res.arrayBuffer()));
  if (!ok()) { fs.rmSync(JAR); throw new Error('tla2tools.jar does not match the pinned sha256; removed it'); }
}

/**
 * @param {string} config path relative to the repo root
 * @param {string[]} [extra] extra TLC arguments
 * @returns {Promise<{code: number, out: string}>}
 */
export function runTlc(config, extra = []) {
  const meta = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'cc-tlc-'));
  return new Promise(resolve => {
    const child = spawn('nice', ['java', '-cp', JAR, 'tlc2.TLC', '-workers', '1', '-metadir', meta, ...extra, '-config', path.join(ROOT, config), path.join(ROOT, 'model/CommandFlow.tla')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => { fs.rmSync(meta, { recursive: true, force: true }); resolve({ code: code ?? 1, out }); });
  });
}

export const summary = out => ({
  clean: /Model checking completed\. No error has been found\./.test(out),
  states: +([...out.matchAll(/(\d[\d,]*) distinct states found/g)].at(-1)?.[1] ?? '0').replace(/,/g, ''),
  error: out.split('\n').find(l => /^Error:/.test(l)) ?? null,
});

async function main() {
  await ensureJar();
  let bad = 0;
  for (const cfg of CONFIGS) {
    const { code, out } = await runTlc(cfg);
    const s = summary(out);
    const ok = code === 0 && s.clean;
    if (!ok) { bad++; console.log(out.split('\n').slice(-40).join('\n')); }
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${cfg}  ${s.states} distinct states${s.error ? `  ${s.error}` : ''}`);
  }
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
