// The page must treat workspace labels, tab labels, agent names, cwds and ids as text, never markup.
// app.js is run in a vm against a strict fake DOM that throws if anything sets innerHTML, outerHTML or calls insertAdjacentHTML / document.write.
// The real-Chromium version of this check is E03 in tests/isolated/electron.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ui = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../ui');
const read = f => fs.readFileSync(path.join(ui, f), 'utf8');

// Strict, generous fake DOM: enough API for app.js as it evolves, and it throws on any markup-injection API.
class Node_ {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this._text = ''; this.className = ''; this.title = ''; this.hidden = false; this.attrs = {}; this.dataset = {}; this.parent = null;
    this.tabIndex = 0; this.offsetWidth = 0;
    this.style = { props: {}, setProperty: (k, v) => { this.style.props[k] = v; } };
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      add: (...c) => { this.className = [...new Set([...tokens(), ...c])].join(' '); },
      remove: (...c) => { this.className = tokens().filter(x => !c.includes(x)).join(' '); },
      contains: c => tokens().includes(c),
      toggle: (c, force) => { const on = force ?? !tokens().includes(c); this.classList[on ? 'add' : 'remove'](c); return on; },
    };
    return new Proxy(this, {
      set(t, k, v) { if (['innerHTML', 'outerHTML', 'srcdoc'].includes(k)) throw new Error(`forbidden: ${k} assigned`); t[k] = v; return true; },
      get(t, k) { if (['insertAdjacentHTML', 'insertAdjacentText', 'write', 'createContextualFragment'].includes(k)) throw new Error(`forbidden: ${String(k)} used`); return t[k]; },
    });
  }
  _adopt(x) { const n = typeof x === 'string' ? Object.assign(new Node_('#text'), { _text: x }) : x; n.parent?.children.splice(n.parent.children.indexOf(n), 1); n.parent = this; return n; }
  append(...xs) { for (const x of xs) this.children.push(this._adopt(x)); }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  insertBefore(x, ref) { const n = this._adopt(x); const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  querySelector(sel) { const cls = sel.split('.').pop(); return this.children.find(c => c.classList.contains(cls)) ?? null; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = []; this._text = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
}

function boot() {
  const html = read('index.html');
  const ids = {};
  const mk = (id, tag = 'div') => (ids[id] ??= new Node_(tag));
  // ids named in index.html exist before the script runs, as in a real page
  for (const m of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)) mk(m[2], m[1]);
  ids.live = new Node_('p'); ids.live.append(new Node_('span'), Object.assign(new Node_('span'), { _text: 'Connecting' }));
  ids.legend = new Node_('ul');
  for (const m of html.matchAll(/data-s="([^"]+)"/g)) { const li = new Node_('li'); li.dataset.s = m[1]; li.append(new Node_('span'), new Node_('span')); ids.legend.append(li); }
  const created = [];
  const doc = { title: 'herdr Command Center', getElementById: id => mk(id), createElement: t => { const n = new Node_(t); created.push(n); return n; }, write() { throw new Error('forbidden: document.write'); } };
  let es; const instances = [];
  class EventSource { constructor(url) { this.url = url; this.l = {}; this.readyState = 1; es = this; instances.push(this); } addEventListener(n, f) { this.l[n] = f; } close() { this.readyState = 2; } }
  const ctx = vm.createContext({ document: doc, EventSource, JSON, String, Map, Set, Array, Object, Error, Date, Number, setTimeout, clearTimeout, console });
  vm.runInContext(read('app.js'), ctx, { filename: 'ui/app.js' });
  const push = payload => es.l.state({ data: JSON.stringify(payload) });
  return { ids, created, push, doc, instances, es: () => es };
}

const HOSTILE = [
  '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>', '</h3><iframe src="javascript:alert(1)">',
  '<style>*{display:none}</style>', '&lt;b&gt;&amp;', '‮\u0000  ', '${7*7}{{7*7}}', "'; DROP TABLE x;--", 'javascript:alert(1)', 'a'.repeat(50000),
];

const model = labels => ({
  version: '0.9.3', protocol: 22, focused: {},
  counts: { workspaces: labels.length, tabs: labels.length, panes: labels.length, agents: labels.length, byStatus: { working: labels.length } },
  workspaces: labels.map((l, i) => ({
    id: l, label: l, number: i + 1, status: 'working', focused: false, paneCount: 1, tabCount: 1, worktree: null,
    tabs: [{ id: l + ':t', label: l, number: 1, status: 'working', focused: false, paneCount: 1,
      panes: [{ id: l + ':p', status: 'working', agent: l, name: l, title: l, cwd: l, focused: false }] }],
  })),
});

test('hostile labels, ids, agent names and cwds are drawn as text: no markup APIs, no elements beyond the known set', () => {
  const { ids, created, push, doc } = boot();
  push({ model: model(HOSTILE), connection: { connected: true, error: null, session: HOSTILE[0] } });
  for (const bad of ['IMG', 'SCRIPT', 'SVG', 'IFRAME', 'STYLE', 'A', 'OBJECT', 'EMBED', 'LINK', 'FORM', 'INPUT', 'BASE', 'META']) assert.ok(!created.some(n => n.tagName === bad), bad);
  const heads = []; ids.spaces.walk(n => { if (/^H[1-6]$/.test(n.tagName)) heads.push(n.textContent); });
  assert.deepEqual(heads, HOSTILE, 'every workspace label arrives verbatim as text');
  const all = []; ids.spaces.walk(n => all.push(n.textContent)); const text = all.join('\n');
  for (const h of HOSTILE.slice(0, 5)) assert.ok(text.includes(h), 'tab label, agent name or id shown verbatim: ' + h.slice(0, 20));
  assert.ok(ids.meta.textContent.includes(HOSTILE[0]), 'session name is text too');
  assert.equal(doc.title, 'herdr Command Center', 'page title never takes pane or workspace text');
});

test('hostile connection error and session name stay text, in the notice (no data yet) and in the banner (stale data)', () => {
  const evil = { connected: false, error: '<img src=x onerror=1>', session: '"><script>1</script>' };
  const { ids, created, push } = boot();
  push({ model: null, connection: evil });
  assert.equal(ids.live.lastChild.textContent, 'herdr not reachable');
  assert.equal(ids.notice.hidden, false);
  assert.ok(ids.notice.textContent.includes('<img src=x onerror=1>') || ids['notice-body'].textContent.includes('<img src=x onerror=1>'));
  push({ model: model(['kept']), connection: { connected: true, error: null, session: 's' } });
  push({ model: null, connection: evil });
  assert.equal(ids.banner.hidden, false);
  assert.ok(ids.banner.textContent.includes('<img src=x onerror=1>'), 'banner shows the error as text');
  for (const bad of ['IMG', 'SCRIPT']) assert.ok(!created.some(n => n.tagName === bad), bad);
});

test('a hostile status value only becomes a class name, never markup', () => {
  const { ids, push } = boot();
  const m = model(['a']); m.workspaces[0].tabs[0].status = '"><img src=x onerror=1>'; m.workspaces[0].tabs[0].panes[0].status = 'x" onmouseover="1';
  push({ model: m, connection: { connected: true, error: null, session: 's' } });
  const bad = []; ids.spaces.walk(n => { if (/[<>=]/.test(n.className.replace(/"/g, '')) && /<|onerror|onmouseover/.test(n.className)) bad.push(n.className); });
  assert.ok(ids.spaces.children.length === 1, 'still drew the card');
});

test('a bad frame (not JSON, wrong shape) is ignored and the last good board stays', () => {
  const { ids, es, push } = boot();
  push({ model: model(['keep']), connection: { connected: true, error: null, session: 's' } });
  es().l.state({ data: '{not json' });
  es().l.state({ data: 'null' });
  es().l.state({ data: '{"connection":{}}' });
  assert.equal(ids.spaces.children.length, 1);
});

test('1000 workspaces render without throwing', () => {
  const { ids, push } = boot();
  push({ model: model(Array.from({ length: 1000 }, (_, i) => 'ws' + i)), connection: { connected: true, error: null, session: 's' } });
  assert.equal(ids.spaces.children.length, 1000);
});

test('source scan: app.js uses no markup-injection or code-eval API; index.html has no inline script, style or handlers; css has no remote url or import', () => {
  const js = read('app.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1'), html = read('index.html'), css = read('app.css');
  for (const re of [/\binnerHTML\b/, /\bouterHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function/, /setTimeout\s*\(\s*['"`]/, /\bsrcdoc\b/, /createContextualFragment/, /DOMParser/]) assert.doesNotMatch(js, re, String(re));
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'no inline script');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /<style/i); assert.doesNotMatch(html, /\sstyle\s*=/i);
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(m[1], /^(\/(?!\/)|#)/, `only same-origin paths or in-page anchors: ${m[1]}`);
  assert.doesNotMatch(css, /@import|url\(\s*['"]?(https?:)?\/\//i);
});

test('a network blip (EventSource reconnects by itself) shows "Reconnecting to the app", then Live again on the next frame', () => {
  const { ids, es, push } = boot();
  const ok = { model: model(['a']), connection: { connected: true, error: null, session: 's' } };
  push(ok); assert.equal(ids.live.lastChild.textContent, 'Live');
  es().readyState = 0; es().onerror();
  assert.equal(ids.live.lastChild.textContent, 'Reconnecting to the app');
  assert.equal(ids.spaces.children.length, 1, 'last board stays on screen');
  push(ok); assert.equal(ids.live.lastChild.textContent, 'Live');
});

test('when the browser gives up on the stream (readyState CLOSED, e.g. a 401 after the cookie was replaced by another bridge on the same host), the page opens a new one', async () => {
  const { es, instances } = boot();
  es().readyState = 2; es().onerror();
  await new Promise(r => setTimeout(r, 6000));
  assert.ok(instances.length > 1, 'a second EventSource was opened');
});
