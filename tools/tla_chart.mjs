import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureJar, runTlc, summary } from './tla_check.mjs';
import * as view from '../model/views.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const unescape = s => s.replace(/\\(["\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
const value = t => (t === 'TRUE' ? true : t === 'FALSE' ? false : /^-?\d+$/.test(t) ? Number(t) : t.startsWith('"') ? JSON.parse(t) : /^<<.*>>$/.test(t) ? (t.slice(2, -2).trim() ? t.slice(2, -2).split(',').map(x => value(x.trim())) : []) : t);

/**
 * @param {string} dot  TLC -dump dot,actionlabels output
 * @returns {{states: Map<string, Record<string, any>>, edges: {from: string, to: string, action: string}[], initial: string | null}}
 */
export function parseDot(dot) {
  const states = new Map(), edges = [];
  let initial = null;
  for (const line of dot.split('\n')) {
    const n = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"/.exec(line);
    if (n) {
      const vars = {};
      for (const l of unescape(n[2]).split('\n')) { const m = /^\/\\ (\w+) = (.*)$/.exec(l); if (m) vars[m[1]] = value(m[2]); }
      states.set(n[1], vars);
      if (/style = filled/.test(line)) initial = n[1];
      continue;
    }
    const e = /^(-?\d+) -> (-?\d+) \[label="([^"]*)"/.exec(line);
    if (e) edges.push({ from: e[1], to: e[2], action: e[3] });
  }
  return { states, edges, initial };
}

/** @param {ReturnType<typeof parseDot>} g @param {typeof view} v */
export function buildChart(g, v) {
  const label = new Map(), groups = new Map(), arrows = new Map(), hidden = new Set();
  let superseded = 0;
  const nameOf = id => { const s = g.states.get(id); if (!s) throw new Error(`edge to unknown state ${id}`); const l = v.state(s); label.set(id, l); (groups.get(l) ?? groups.set(l, new Set()).get(l)).add(v.group(s)); return l; };
  for (const id of g.states.keys()) nameOf(id);
  for (const e of g.edges) {
    const a = label.get(e.from), b = label.get(e.to);
    const text = v.step(e.action, g.states.get(e.from), g.states.get(e.to));
    if (a === b) { hidden.add(e.action); continue; }
    if (text === false) { superseded++; continue; }
    if (text === null) throw new Error(`action ${e.action} changes the chart state (${a} to ${b}) but has no label`);
    arrows.set(`${a}\u0000${b}\u0000${text}`, { from: a, to: b, text });
  }
  if (g.initial === null || !label.has(g.initial)) throw new Error('the state graph has no initial state');
  const list = [...arrows.values()];
  const lifted = [];
  for (const [name, kids] of Object.entries(v.containers ?? {})) {
    const groups = new Map();
    for (const a of list) if (kids.includes(a.from) && !kids.includes(a.to)) { const k = `${a.to}\u0000${a.text}`; (groups.get(k) ?? groups.set(k, []).get(k)).push(a); }
    for (const group of groups.values()) {
      if (!kids.every(k => group.some(a => a.from === k))) continue;
      for (const a of group) list.splice(list.indexOf(a), 1);
      lifted.push({ from: name, to: group[0].to, text: group[0].text });
    }
  }
  list.push(...lifted);
  const states = [...new Set(label.values())].map(name => ({ name, group: groups.get(name).size === 1 ? [...groups.get(name)][0] : null }));
  return { states, arrows: list, initial: label.get(g.initial), hidden: [...hidden].sort(), superseded };
}

const mid = name => 's' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const esc = s => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const wrap = (text, n = 20) => { const lines = []; let cur = ''; for (const w of text.split(' ')) { if (cur && (cur + ' ' + w).length > n) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; } if (cur) lines.push(cur); return lines; };

/** @param {ReturnType<typeof buildChart>} c @param {typeof view} v */
export function toMermaid(c, v) {
  const boxes = v.containers ?? {};
  const parentOf = name => Object.keys(boxes).find(k => boxes[k].includes(name));
  const out = ['---', `title: ${v.title}`, '---', 'stateDiagram-v2'];
  const decl = s => `state "${s.name}" as ${mid(s.name)}`;
  const arrow = a => `${mid(a.from)} --> ${mid(a.to)}: ${a.text}`;
  for (const s of c.states) if (!parentOf(s.name)) out.push(`  ${decl(s)}`);
  for (const [name, kids] of Object.entries(boxes)) {
    out.push(`  state "${name}" as ${mid(name)} {`);
    for (const s of c.states) if (kids.includes(s.name)) out.push(`    ${decl(s)}`);
    for (const a of c.arrows) if (kids.includes(a.from) && kids.includes(a.to)) out.push(`    ${arrow(a)}`);
    out.push('  }');
  }
  out.push(`  [*] --> ${mid(c.initial)}`);
  for (const a of c.arrows) { const pf = parentOf(a.from), pt = parentOf(a.to); if (!(pf && pf === pt)) out.push(`  ${arrow(a)}`); }
  for (const s of c.states) if (s.group) out.push(`  classDef ${s.group} fill:${v.colors[s.group]},color:#101418`);
  for (const s of c.states) if (s.group) out.push(`  class ${mid(s.name)} ${s.group}`);
  return out.join('\n') + '\n';
}

/** @param {ReturnType<typeof buildChart>} c @param {typeof view} v */
export function toSvg(c, v) {
  const W = 176, H = 46, GX = 190, GY = 122, PAD = 60, TOP = 150;
  const boxes = v.containers ?? {};
  const shape = new Map();
  for (const s of c.states) {
    const at = v.layout[s.name];
    if (!at) throw new Error(`no layout position for "${s.name}"`);
    shape.set(s.name, { x: PAD + 40 + at[0] * (W + GX) + W / 2, y: TOP + at[1] * (H + GY) + H / 2, w: W, h: H });
  }
  for (const [name, kids] of Object.entries(boxes)) {
    const k = kids.map(n => shape.get(n)).filter(Boolean);
    if (!k.length) continue;
    const x0 = Math.min(...k.map(p => p.x - p.w / 2)) - 22, x1 = Math.max(...k.map(p => p.x + p.w / 2)) + 22;
    const y0 = Math.min(...k.map(p => p.y - p.h / 2)) - 40, y1 = Math.max(...k.map(p => p.y + p.h / 2)) + 22;
    shape.set(name, { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, box: true });
  }
  const all = [...shape.values()];
  const top = Math.min(...all.map(p => p.y - p.h / 2)), bottom = Math.max(...all.map(p => p.y + p.h / 2));
  const right = Math.max(...all.map(p => p.x + p.w / 2));
  const colOf = name => v.layout[name]?.[0] ?? 0;
  const rowOf = name => v.layout[name]?.[1] ?? 0;
  const edges = [], parts = [], labels = [];
  const hit = (p, q) => { const dx = q.x - p.x, dy = q.y - p.y, t = Math.min(dx ? (p.w / 2) / Math.abs(dx) : Infinity, dy ? (p.h / 2) / Math.abs(dy) : Infinity); return { x: p.x + dx * t, y: p.y + dy * t }; };
  const path = (d, extra = '') => `<path d="${d}" fill="none" stroke="#8b96a0" stroke-width="1.4" stroke-linejoin="round" ${extra} marker-end="url(#ah)"/>`;
  const label = (text, x, y) => {
    const lines = wrap(text), w = Math.max(...lines.map(l => l.length)) * 6 + 12, h = lines.length * 13 + 6;
    labels.push(`<rect x="${(x - w / 2).toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h}" rx="5" fill="#101418" stroke="#2a323a"/>` + lines.map((l, i) => `<text x="${x.toFixed(1)}" y="${(y - h / 2 + 15 + i * 13).toFixed(1)}" text-anchor="middle" font-size="11" fill="#dfe5ea">${esc(l)}</text>`).join(''));
  };
  const lane = a => {
    const f = shape.get(a.from), t = shape.get(a.to);
    if (f.box || t.box) return null;
    const dc = colOf(a.to) - colOf(a.from);
    if (Math.abs(dc) < 2) return null;
    return { dir: dc < 0 || rowOf(a.to) >= 2 ? 'bottom' : 'top', far: Math.max(colOf(a.from), colOf(a.to)) };
  };
  const lanes = { top: [], bottom: [] };
  for (const a of c.arrows) { const l = lane(a); if (l) lanes[l.dir].push({ a, far: l.far }); else edges.push(a); }
  lanes.bottom.sort((p, q) => p.far - q.far); lanes.top.sort((p, q) => p.far - q.far);
  lanes.top.forEach(({ a }, i) => {
    const f = shape.get(a.from), t = shape.get(a.to), y = top - 26 - i * 34, sx = f.x - 40 + (i - lanes.top.length + 1) * 22;
    parts.push(path(`M${sx},${f.y - f.h / 2} V${y} H${t.x} V${t.y - t.h / 2 - (t.box ? 0 : 0)}`));
    label(a.text, (sx + t.x) / 2, y);
  });
  const rBottom = shape.get(Object.keys(v.layout).find(k => colOf(k) === 0));
  lanes.bottom.forEach(({ a }, i) => {
    const f = shape.get(a.from), t = shape.get(a.to), y = bottom + 30 + i * 36;
    const back = colOf(a.to) < colOf(a.from);
    const sx = back ? f.x : rBottom.x - 70 + (lanes.bottom.length - 1 - i) * 22, ex = back ? rBottom.x - 70 + (lanes.bottom.length - 1 - i) * 22 : t.x;
    const sy = f.y + f.h / 2, ey = (back ? t : t).y + t.h / 2;
    parts.push(path(`M${sx},${sy} V${y} H${ex} V${ey}`));
    label(a.text, (sx + ex) / 2 + (back ? 0 : 0), y);
  });
  const same = new Map(), seen = new Map(), touchesBox = new Set();
  for (const a of edges) { const k = `${a.from}|${a.to}`; same.set(k, (same.get(k) ?? 0) + 1); if (shape.get(a.from).box) touchesBox.add(a.to); if (shape.get(a.to).box) touchesBox.add(a.from); }
  for (const a of edges) {
    const k = `${a.from}|${a.to}`, i = seen.get(k) ?? 0; seen.set(k, i + 1);
    let f = shape.get(a.from), t = shape.get(a.to);
    let labelDy = 0;
    if (f.box || t.box) { labelDy = -9; const y = (f.box ? t.y : f.y) - 14; f = { ...f, y: f.box ? y : f.y }; t = { ...t, y: t.box ? y : t.y }; }
    else if (touchesBox.has(a.from) || touchesBox.has(a.to)) { labelDy = 12; f = { ...f, y: f.y + 12 }; t = { ...t, y: t.y + 12 }; }
    const s = hit(f, t), e = hit(t, f);
    const nx = -(e.y - s.y), ny = e.x - s.x, len = Math.hypot(nx, ny) || 1;
    const n = same.get(k), reverse = same.has(`${a.to}|${a.from}`);
    const bend = (i - (n - 1) / 2) * 46 + (reverse ? 50 : 0);
    const cx = (s.x + e.x) / 2 + (nx / len) * bend, cy = (s.y + e.y) / 2 + (ny / len) * bend;
    parts.push(path(`M${s.x.toFixed(1)},${s.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${e.x.toFixed(1)},${e.y.toFixed(1)}`));
    label(a.text, cx, cy + labelDy);
  }
  const under = [];
  for (const [name] of Object.entries(boxes)) { const b = shape.get(name); under.push(`<rect x="${(b.x - b.w / 2).toFixed(1)}" y="${(b.y - b.h / 2).toFixed(1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" rx="16" fill="#171d23" stroke="#2f3a44"/><text x="${(b.x - b.w / 2 + 16).toFixed(1)}" y="${(b.y - b.h / 2 + 24).toFixed(1)}" font-size="13" font-weight="700" fill="#8fa0ac">${esc(name)}</text>`); }
  const nodes = c.states.map(s => { const p = shape.get(s.name); return `<rect x="${p.x - W / 2}" y="${p.y - H / 2}" width="${W}" height="${H}" rx="12" fill="${s.group ? v.colors[s.group] : '#3a4a52'}"/>` + wrap(s.name, 22).map((l, i, all) => `<text x="${p.x}" y="${(p.y + 4 + (i - (all.length - 1) / 2) * 14).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="600" fill="#101418">${esc(l)}</text>`).join(''); });
  const i = shape.get(c.initial);
  const start = `<circle cx="${i.x - W / 2 - 44}" cy="${i.y}" r="6" fill="#cfd6dc"/><path d="M${i.x - W / 2 - 38},${i.y} L${i.x - W / 2},${i.y}" stroke="#8b96a0" stroke-width="1.4" marker-end="url(#ah)"/>`;
  const width = Math.ceil(right + PAD), height = Math.ceil(bottom + 30 + Math.max(1, lanes.bottom.length) * 36 + 20);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="-apple-system,Helvetica,Arial,sans-serif"><title>${esc(v.title)}</title><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#8b96a0"/></marker></defs><rect width="100%" height="100%" fill="#101418"/><text x="${PAD}" y="${PAD - 14}" font-size="17" font-weight="700" fill="#eceff1">${esc(v.title)}</text>${under.join('')}${parts.join('')}${nodes.join('')}${start}${labels.join('')}</svg>\n`;
}

async function generate() {
  await ensureJar();
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'cc-chart-'));
  try {
    const dotFile = path.join(dir, 'graph.dot');
    const { code, out } = await runTlc('model/CommandFlow.cfg', ['-dump', 'dot,actionlabels', dotFile]);
    if (code !== 0 || !summary(out).clean) throw new Error('TLC found a problem; fix the model before drawing it:\n' + out.split('\n').slice(-30).join('\n'));
    const chart = buildChart(parseDot(fs.readFileSync(dotFile, 'utf8')), view);
    return { chart, mmd: toMermaid(chart, view), svg: toSvg(chart, view) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function main() {
  const check = process.argv.includes('--check');
  const { chart, mmd, svg } = await generate();
  const files = { 'model/command-flow.mmd': mmd, 'model/command-flow.svg': svg };
  if (check) {
    const stale = Object.entries(files).filter(([f, text]) => !fs.existsSync(path.join(ROOT, f)) || fs.readFileSync(path.join(ROOT, f), 'utf8') !== text).map(([f]) => f);
    if (stale.length) { console.log(`stale: ${stale.join(', ')}; run node tools/tla_chart.mjs`); process.exit(1); }
    console.log(`chart up to date: ${chart.states.length} states, ${chart.arrows.length} arrows`);
    return;
  }
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(ROOT, f), text);
  console.log(`wrote model/command-flow.mmd and model/command-flow.svg: ${chart.states.length} states, ${chart.arrows.length} arrows; steps inside one state: ${chart.hidden.join(', ')}; superseding steps hidden: ${chart.superseded}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
