// Shared by tests/unit/ui_*.test.mjs (not a test itself). A strict fake DOM built from the real ui/index.html,
// a scripted fetch, a fake EventSource and a fake clock, so ui/app.js can be driven without a browser.
// The fake nodes throw on innerHTML, outerHTML, srcdoc, insertAdjacent* and document.write, like the check in ui_inert.test.mjs.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const uiDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
export const read = f => fs.readFileSync(path.join(uiDir, f), 'utf8');

const FORBID_SET = ['innerHTML', 'outerHTML', 'srcdoc'];
const FORBID_GET = ['insertAdjacentHTML', 'insertAdjacentText', 'write', 'createContextualFragment'];
const VOID = new Set(['meta', 'link', 'input', 'br', 'hr', 'img', 'rect', 'path']);
const ENT = { '&nbsp;': ' ', '&ntilde;': 'ñ', '&ccedil;': 'ç', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };
const decode = s => s.replace(/&[a-z]+;/g, m => ENT[m] ?? m);
const camel = k => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export class FakeNode {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this._text = ''; this.className = ''; this.title = ''; this.hidden = false;
    this.attrs = {}; this.dataset = {}; this.parent = null; this.tabIndex = 0; this.offsetWidth = 0; this.value = ''; this.checked = false; this.open = false; this.disabled = false; this.type = '';
    this.listeners = {};
    this.style = { props: {}, setProperty: (k, v) => { this.style.props[k] = v; } };
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      add: (...c) => { this.className = [...new Set([...tokens(), ...c])].join(' '); },
      remove: (...c) => { this.className = tokens().filter(x => !c.includes(x)).join(' '); },
      contains: c => tokens().includes(c),
      toggle: (c, force) => { const on = force ?? !tokens().includes(c); this.classList[on ? 'add' : 'remove'](c); return on; },
    };
    return new Proxy(this, {
      set(t, k, v) { if (FORBID_SET.includes(k)) throw new Error(`forbidden: ${k} assigned`); t[k] = v; return true; },
      get(t, k, r) { if (FORBID_GET.includes(k)) throw new Error(`forbidden: ${String(k)} used`); return Reflect.get(t, k, r); },
    });
  }
  _adopt(x) { const n = typeof x === 'string' ? Object.assign(new FakeNode('#text', this.doc), { _text: x }) : x; n.parent?.children.splice(n.parent.children.indexOf(n), 1); n.parent = this; return n; }
  append(...xs) { for (const x of xs) this.children.push(this._adopt(x)); }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  insertBefore(x, ref) { const n = this._adopt(x); const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  // Enough selector for the page scripts: ':scope > .cls' (direct children), '.cls', 'tag', and space-separated descendants of those.
  querySelectorAll(sel) {
    if (sel.startsWith(':scope >')) { const cls = sel.split('.').pop(); return this.children.filter(c => c.classList.contains(cls)); }
    const parts = sel.trim().split(/\s+/);
    const is = (n, p) => (p.startsWith('.') ? n.classList.contains(p.slice(1)) : n.tagName === p.toUpperCase());
    let pool = [this];
    for (const p of parts) { const next = []; for (const root of pool) root.walk(n => { if (n !== root && is(n, p) && !next.includes(n)) next.push(n); }); pool = next; }
    return pool;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { const m = /^\[data-([a-z]+)\]$/.exec(sel); for (let n = this; n; n = n.parent) if (m && n.dataset?.[m[1]] !== undefined) return n; return null; }
  getBoundingClientRect() { return { width: 120, height: 40 }; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = []; this._text = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { this.doc.activeElement = this; }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
  /** Fire the listeners of one event type. Returns a promise that settles after the handlers' own promises. */
  async fire(type, ev = {}) {
    const e = Object.assign({ type, target: this, preventDefault() {}, stopPropagation() {} }, ev);
    for (const f of this.listeners[type] || []) await f(e);
  }
  find(pred) { let hit; this.walk(n => { if (!hit && pred(n)) hit = n; }); return hit; }   // undefined when nothing matches, like Array.find
  all(pred) { const out = []; this.walk(n => { if (pred(n)) out.push(n); }); return out; }
}

function parseInto(html, doc, root) {
  const stack = [root];
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g)) {
    const tok = m[0];
    if (tok.startsWith('<!--')) continue;
    const top = stack.at(-1);
    if (tok.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
    if (tok.startsWith('<')) {
      const tag = /^<([a-zA-Z0-9]+)/.exec(tok)[1].toLowerCase();
      if (tag === 'script' || tag === 'html' || tag === 'head' || tag === 'body' || tag === 'title' || tag === 'meta' || tag === 'link') continue;
      const n = new FakeNode(tag, doc);
      for (const a of tok.slice(tag.length + 1).matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
        const [, k, raw] = a; const v = raw === undefined ? '' : decode(raw);
        if (k === 'id') { n.attrs.id = v; doc.byId[v] = n; }
        else if (k === 'class') n.className = v;
        else if (k === 'hidden') n.hidden = true;
        else if (k === 'checked') n.checked = true;
        else if (k === 'value') n.value = v;
        else if (k === 'type') { n.type = v; n.attrs.type = v; }
        else if (k === 'title') n.title = v;
        else if (k === 'tabindex') n.tabIndex = Number(v);
        else if (k.startsWith('data-')) n.dataset[camel(k.slice(5))] = v;
        else if (k === 'disabled') n.disabled = true;
        else n.attrs[k] = v;
      }
      n.parent = top; top.children.push(n);
      if (!VOID.has(tag) && !tok.endsWith('/>')) stack.push(n);
      continue;
    }
    const text = decode(tok);
    if (!text.trim()) continue;
    const t = new FakeNode('#text', doc); t._text = text.replace(/\s+/g, ' '); t.parent = top; top.children.push(t);
  }
}

export class FakeEventSource {
  static CLOSED = 2;
  constructor(url) { this.url = url; this.l = {}; this.readyState = 1; FakeEventSource.last = this; FakeEventSource.all.push(this); }
  addEventListener(n, f) { this.l[n] = f; }
  close() { this.readyState = 2; }
  /** Send a frame as the bridge would: name + JSON payload (or a raw string). */
  send(name, payload) { this.l[name]?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) }); }
  open() { this.onopen?.(); }
}
FakeEventSource.all = [];

/**
 * @param {{ route?: (method:string, path:string, body:any) => (null|{status?:number, json?:any, text?:boolean}), noFetch?:boolean }} o
 * route returns null for "no such endpoint" (a plain 404).
 */
export function boot({ route = () => null, noFetch = false, ctxExtra = {} } = {}) {
  const html = read('index.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  const doc = { byId: {}, created: [], activeElement: null, title: 'herdr Command Center', listeners: {} };
  const root = new FakeNode('body', doc); doc.body = root;
  parseInto(body, doc, root);
  doc.documentElement = new FakeNode('html', doc);
  doc.getElementById = id => doc.byId[id] ?? (doc.byId[id] = new FakeNode('div', doc));
  doc.createElement = t => { const n = new FakeNode(t, doc); doc.created.push(n); return n; };
  doc.write = () => { throw new Error('forbidden: document.write'); };
  doc.addEventListener = (t, f) => { (doc.listeners[t] ||= []).push(f); };
  doc.fire = async (t, ev = {}) => { for (const f of doc.listeners[t] || []) await f(Object.assign({ type: t, preventDefault() {} }, ev)); };

  // fake clock: timers run only when the test advances time
  const clock = { t: 1_700_000_000_000, timers: [], seq: 0 };
  const setT = (fn, ms = 0) => { const id = ++clock.seq; clock.timers.push({ id, at: clock.t + ms, fn }); return id; };
  const clearT = id => { clock.timers = clock.timers.filter(x => x.id !== id); };
  const advance = ms => {
    const end = clock.t + ms;
    for (;;) {
      clock.timers.sort((a, b) => a.at - b.at);
      const next = clock.timers[0];
      if (!next || next.at > end) break;
      clock.timers.shift(); clock.t = Math.max(clock.t, next.at); next.fn();
    }
    clock.t = end;
  };
  class FDate extends Date { static now() { return clock.t; } }

  const calls = [], consoleErrors = [];
  const fetchFn = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const bodyObj = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ method, path: url, body: bodyObj, headers: opts.headers ? { ...opts.headers } : {} });
    const r = route(method, url, bodyObj);
    if (r && r.down) throw new TypeError('network down');
    if (!r) return { status: 404, ok: false, headers: { get: () => 'text/plain' }, json: async () => { throw new Error('not json'); } };
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: () => 'application/json' }, json: async () => r.json };
  };
  const cons = { log() {}, warn() {}, error: (...a) => consoleErrors.push(a.join(' ')), info() {}, debug() {} };
  FakeEventSource.all = []; FakeEventSource.last = null;
  const ctx = vm.createContext({ document: doc, EventSource: FakeEventSource, JSON, String, Map, Set, Array, Object, Error, Date: FDate, Number, Promise, Math, RegExp, setTimeout: setT, clearTimeout: clearT, console: cons, ...(noFetch ? {} : { fetch: fetchFn }), ...ctxExtra });
  vm.runInContext(read('app.js'), ctx, { filename: 'ui/app.js' });
  const es = () => FakeEventSource.last;
  const $ = id => doc.getElementById(id);
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  const push = payload => es().send('state', payload);
  return { doc, $, es, calls, consoleErrors, advance, clock, settle, push, ctx, created: doc.created };
}

export const BOARD = labels => ({
  version: '0.9.3', protocol: 22, focused: {},
  counts: { workspaces: labels.length, tabs: labels.length, panes: labels.length, agents: labels.length, byStatus: { working: labels.length } },
  workspaces: labels.map((l, i) => ({
    id: 'w' + (i + 1), label: l, number: i + 1, status: 'working', focused: false, paneCount: 2, tabCount: 2, worktree: null,
    tabs: [0, 1].map(k => ({ id: 'w' + (i + 1) + ':t' + (k + 1), label: l + ' tab ' + (k + 1), number: k + 1, status: 'working', focused: false, paneCount: 1,
      panes: [{ id: 'w' + (i + 1) + ':p' + (k + 1), status: 'working', agent: 'claude', name: 'agent-' + (k + 1), title: 't', cwd: '/x', focused: false }] })),
  })),
});
export const CONN = { connected: true, error: null, session: 's' };

/** The pill page (ui/pill.html + ui/pill.js). `search` is the query string; `ccPill` is the optional Electron preload object. */
export function bootPill({ search = '', ccPill, route = () => null, noEventSource = false, reduceMotion = false } = {}) {
  const html = read('pill.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  const doc = { byId: {}, created: [] };
  const root = new FakeNode('body', doc); doc.body = root;
  parseInto(body, doc, root);
  doc.documentElement = new FakeNode('html', doc);
  doc.documentElement = new FakeNode('html', doc);
  doc.getElementById = id => doc.byId[id] ?? (doc.byId[id] = new FakeNode('div', doc));
  doc.createElement = t => { const n = new FakeNode(t, doc); doc.created.push(n); return n; };
  doc.createElementNS = (ns, t) => { const n = new FakeNode(t, doc); doc.created.push(n); return n; };
  doc.createDocumentFragment = () => new FakeNode('#fragment', doc);
  const clock = { t: 1_700_000_000_000, timers: [], seq: 0 };
  const setT = (fn, ms = 0) => { const id = ++clock.seq; clock.timers.push({ id, at: clock.t + ms, fn, every: 0 }); return id; };
  const setI = (fn, ms) => { const id = ++clock.seq; clock.timers.push({ id, at: clock.t + ms, fn, every: ms }); return id; };
  const clearT = id => { clock.timers = clock.timers.filter(x => x.id !== id); };
  const advance = ms => {
    const end = clock.t + ms;
    for (;;) {
      clock.timers.sort((a, b) => a.at - b.at);
      const next = clock.timers[0];
      if (!next || next.at > end) break;
      clock.t = Math.max(clock.t, next.at);
      if (next.every) next.at += next.every; else clock.timers.shift();
      next.fn();
    }
    clock.t = end;
  };
  class FDate extends Date { static now() { return clock.t; } }
  const calls = [];
  FakeEventSource.all = []; FakeEventSource.last = null;
  const fetchFn = async (url, opts = {}) => { calls.push({ method: opts.method, path: url, body: opts.body ? JSON.parse(opts.body) : undefined }); return { status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) }; };
  const g = { document: doc, location: { search }, URLSearchParams, matchMedia: () => ({ matches: reduceMotion }), requestAnimationFrame: f => f(), setTimeout: setT, clearTimeout: clearT, setInterval: setI, clearInterval: clearT, fetch: fetchFn, JSON, String, Map, Set, Array, Object, Error, Date: FDate, Number, Math, RegExp, Promise, console: { log() {}, warn() {}, error() {} } };
  if (!noEventSource) g.EventSource = FakeEventSource;
  const ctx = vm.createContext(g); ctx.window = ctx;
  if (ccPill) ctx.ccPill = ccPill;
  vm.runInContext(read('pill.js'), ctx, { filename: 'ui/pill.js' });
  const $ = id => doc.getElementById(id);
  return { doc, $, es: () => FakeEventSource.last, calls, advance, clock, created: doc.created, ctx, pill: () => $('slot').children[0] };
}
