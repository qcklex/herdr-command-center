import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCommandStore, fromVoiceSnapshot, cleanTarget } from './commands.mjs';
import { MAX_TEXT } from './voice_rules.mjs';
import { INPUT_RE } from './voice.mjs';
import { ActionError } from './actions.mjs';
import { BlockedError } from './blocked.mjs';
import { applyView, changeView, cleanView } from './view.mjs';
import { AttachError } from './attachments.mjs';

export const API_VERSION = 1;
export const MAX_BODY = 64 * 1024;
export const MAX_FRAME = 60 * 1024;
export const RATE_PER_SECOND = 20;
export const DESCRIBE_RATE_FACTOR = 5;

const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']], ['/app.css', ['app.css', 'text/css; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/pill.html', ['pill.html', 'text/html; charset=utf-8']], ['/pill.css', ['pill.css', 'text/css; charset=utf-8']], ['/pill.js', ['pill.js', 'text/javascript; charset=utf-8']],
  ['/welcome.js', ['welcome.js', 'text/javascript; charset=utf-8']], ['/notify.js', ['notify.js', 'text/javascript; charset=utf-8']], ['/sendto.js', ['sendto.js', 'text/javascript; charset=utf-8']], ['/phone.js', ['phone.js', 'text/javascript; charset=utf-8']], ['/waiting.js', ['waiting.js', 'text/javascript; charset=utf-8']], ['/selection.js', ['selection.js', 'text/javascript; charset=utf-8']], ['/preview.js', ['preview.js', 'text/javascript; charset=utf-8']], ['/tips.js', ['tips.js', 'text/javascript; charset=utf-8']], ['/vtodo.js', ['vtodo.js', 'text/javascript; charset=utf-8']], ['/attach.js', ['attach.js', 'text/javascript; charset=utf-8']], ['/audio.js', ['audio.js', 'text/javascript; charset=utf-8']], ['/map.js', ['map.js', 'text/javascript; charset=utf-8']], ['/vendor/three.min.js', ['vendor/three.min.js', 'text/javascript; charset=utf-8']], ['/spaces.js', ['spaces.js', 'text/javascript; charset=utf-8']],
]);
const MAX_BACKLOG = 512 * 1024;
const CSP = "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src http://127.0.0.1:* http://localhost:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const LOCALE_RE = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,2}$/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const KIND_WORDS = ['do', 'ask', 'remember'];

const HTTP_STATUS = {
  bad_params: 400, unknown_action: 400, unknown_target: 409, no_model: 503, not_armed: 403,
  confirm_required: 409, blocked_confirm_required: 409, confirm_group_required: 409, foreign_confirm_required: 409, herdr_error: 502,
  not_allowed: 403, no_cli: 501, wrong_state: 409, already_sent: 409, unknown_command: 404, not_supported: 501,
  bad_origin: 403, bad_host: 403, unauthorized: 401, too_large: 413, bad_content_type: 415, rate_limited: 429, internal: 500,
};

class ApiError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
const bad = (field, message) => new ApiError('bad_params', message, { field });

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookies = h => Object.fromEntries((h ?? '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.hasOwn(o, k);

const single = v => typeof v === 'string' && !v.includes(',');

/**
 * @param {{
 *   state: Record<string, any>, uiDir: string, session?: string, token?: string, port?: number, host?: string, heartbeatMs?: number,
 *   voice?: Record<string, any>|null, actions?: {list:(...args: any[]) => any, describe:(...args: any[]) => any, run:(...args: any[]) => any, paneActions?: boolean}|null,
 *   armed?: {isArmed:(...args: any[]) => any, snapshot:(...args: any[]) => any, arm:(...args: any[]) => any, disarm:(...args: any[]) => any, subscribe:(...args: any[]) => any, totalMs:number}|null,
 *   commands?: ReturnType<typeof createCommandStore>, router?: {approve?:(...args: any[]) => any, cancel?:(...args: any[]) => any, owns?:(id:number)=>boolean, candidates?:(id:number)=>Record<string, any>[]|null, choose?:(id:number, paneId:string)=>Promise<boolean>}|null,
 *   history?: ((o:{limit:number})=>{commands:Record<string, any>[], sessions:Record<string, any>[]})|null, accuracy?: (()=>Record<string, any>)|null,
 *   reports?: {snapshot:(...args: any[]) => any, subscribe:(...args: any[]) => any, refresh?:(...args: any[]) => any}|null,
 *   view?: {get:()=>Record<string, any>, set:(v:Record<string, any>)=>void}|null,
 *   voiceSettings?: Record<string, any>, onVoiceSettings?: (s:Record<string, any>)=>void, voiceStart?: ()=>Record<string, any>, onOpenSettings?: ()=>void, onAct?: (act:string)=>void,
 *   shortcut?: string, todoActions?: boolean, ratePerSecond?: number, voiceIntervalMs?: number, resyncMs?: number,
 *   launch?: Record<string, any>|null, prefs?: Record<string, any>|null, notify?: Record<string, any>|null, dispatchTarget?: Record<string, any>|null,
 *   todos?: Record<string, any>|null, prompts?: Record<string, any>|null, blocked?: Record<string, any>|null, preview?: Record<string, any>|null, onOpenUrl?: ((url:string)=>void)|null,
 *   mapSelect?: Record<string, any>|null, chosenTarget?: Record<string, any>|null, vaultTodos?: Record<string, any>|null, notionTodos?: Record<string, any>|null, attachments?: Record<string, any>|null, phone?: Record<string, any>|null,
 * }} o
 */
export async function createBridge({
  state, uiDir, session = 'default', token = crypto.randomBytes(24).toString('hex'), port = 0, host = '127.0.0.1', heartbeatMs = 15000, voice = null,
  actions = null, armed = null, commands = createCommandStore(), router = null, history = null, accuracy = null, reports = null,
  voiceSettings = {}, onVoiceSettings = null, launch = null, prefs = null, notify = null, view = null, voiceStart = null, dispatchTarget = null, todos = null, prompts = null, blocked = null, preview = null, onOpenUrl = null, mapSelect = null, chosenTarget = null, vaultTodos = null, notionTodos = null, attachments = null, phone = null, onOpenSettings = null, onAct = null, shortcut = 'Option+Space', todoActions = false,
  ratePerSecond = RATE_PER_SECOND, voiceIntervalMs = 100, resyncMs = 30000,
}) {
  const clients = new Set();
  const settings = { language: 'system', onDevice: true, inputDevice: 'default', shortcut, ...voiceSettings };
  const shownModel = () => (view ? applyView(state.model, view.get()) : state.model);
  const payload = () => ({ model: shownModel(), connection: { connected: state.connected, error: state.error, session }, api: API_VERSION });
  const frame = (name, obj) => `event: ${name}\ndata: ${JSON.stringify(obj)}\n\n`;
  const broadcastRaw = data => {
    for (const r of clients) {
      if (r.writableLength > MAX_BACKLOG) { clients.delete(r); r.destroy(); continue; }   // a reader that stopped reading must not grow memory
      r.write(data);
    }
  };
  const broadcast = (name, obj) => broadcastRaw(frame(name, obj));
  const push = () => broadcast('state', payload());
  state.on('change', push); state.on('status', push);

  const sizeOk = s => Buffer.byteLength(s) <= MAX_FRAME;
  const voiceFrame = snap => {
    let ev = { type: 'state', state: snap }, f = frame('voice', ev);
    if (sizeOk(f)) return f;
    ev = { type: 'state', state: { ...snap, text: String(snap.text ?? '').slice(0, 4000), partial: String(snap.partial ?? '').slice(0, 4000) } };
    f = frame('voice', ev);
    return sizeOk(f) ? f : frame('voice', { type: 'state', state: { ...snap, text: String(snap.text ?? '').slice(0, 1000), partial: '', last: null } });
  };
  let hearingTimer = null, hearingLatest = null, hearingSentAt = 0;
  const flushHearing = () => { if (hearingTimer) { clearTimeout(hearingTimer); hearingTimer = null; } if (hearingLatest) { const s = hearingLatest; hearingLatest = null; hearingSentAt = Date.now(); broadcastRaw(voiceFrame(s)); } };
  const sendVoiceState = snap => {
    if (snap.state !== 'hearing') { hearingLatest = null; if (hearingTimer) { clearTimeout(hearingTimer); hearingTimer = null; } broadcastRaw(voiceFrame(snap)); return; }
    hearingLatest = snap;
    if (voiceIntervalMs <= 0) return flushHearing();
    const wait = hearingSentAt + voiceIntervalMs - Date.now();
    if (wait <= 0) return flushHearing();
    if (!hearingTimer) { hearingTimer = setTimeout(() => { hearingTimer = null; flushHearing(); }, wait); hearingTimer.unref?.(); }
  };
  const approvedByClick = new Set();
  const routerOwns = id => { try { return !!router && typeof router.owns === 'function' && router.owns(id) === true; } catch { return false; } };
  let liveId = 0;
  const syncCommand = snap => {
    if (!snap || !(snap.id > 0)) return;
    if (snap.id !== liveId) {
      const old = liveId ? commands.get(liveId) : null;
      if (old && ['queued', 'needs_ok'].includes(old.status) && !routerOwns(liveId)) commands.upsert({ id: liveId, status: 'not_done', reason: 'Replaced by a newer command.', steps: old.steps.length ? old.steps.map((x, i) => (i === 0 ? { ...x, state: 'stop', note: 'Replaced' } : x)) : [] });
      liveId = snap.id;
    }
    if (routerOwns(snap.id)) { if (snap.state === 'sent') approvedByClick.add(snap.id); return; }
    const cur = commands.get(snap.id);
    if (cur && ['sent', 'seen', 'done', 'todo'].includes(cur.status)) return;
    const patch = fromVoiceSnapshot(snap, { exists: !!cur, now: Date.now() });
    if (patch) commands.upsert(patch);
    if (snap.state === 'sent' && patch) approvedByClick.add(snap.id);
  };
  const offVoice = voice ? voice.subscribe(ev => {
    try {
      if (ev?.type === 'state') { try { syncCommand(ev.state); } catch { /* the log must never break the voice path */ } sendVoiceState(ev.state); }
      else broadcast('voice', ev);
    } catch { /* an event that cannot be sent (circular, BigInt) is dropped; later frames still go */ }
  }) : null;
  const offReports = reports ? reports.subscribe(snap => { try { broadcast('reports', snap); } catch { /* a frame that cannot be sent is dropped */ } }) : null;
  const offCommands = commands.subscribe(ev => {
    if (ev.type === 'upsert') broadcast('command', { type: 'upsert', command: ev.command });
    else if (ev.type === 'remove') broadcast('command', { type: 'remove', id: ev.id });
  });
  const commandSnapshot = () => {
    let list = commands.list(50);
    while (list.length && !sizeOk(frame('command', { type: 'snapshot', commands: list }))) list = list.slice(0, Math.floor(list.length / 2));
    return { type: 'snapshot', commands: list };
  };
  const attachInfo = () => ({ ok: true, enabled: !!attachments, max: attachments ? attachments.max : 0, items: attachments ? attachments.list() : [] });
  const offAttach = attachments ? attachments.subscribe(() => { try { broadcast('attachments', attachInfo()); } catch { /* a frame that cannot be sent is dropped */ } }) : null;
  const offArmed = armed ? armed.subscribe(a => broadcast('armed', a)) : null;
  const resync = armed ? setInterval(() => broadcast('armed', armed.snapshot()), resyncMs) : null;
  resync?.unref?.();

  const phoneInfo = async () => (phone ? { ok: true, supported: true, ...(await phone.info()) } : { ok: true, supported: false, enabled: false, running: false, devices: [] });
  const offPhone = phone ? phone.subscribe(() => { phoneInfo().then(i => broadcast('phone', i), () => { /* a frame that cannot be made is dropped */ }); }) : null;
  const features = () => ({
    ok: true, api: API_VERSION,
    features: { voice: !!voice, commands: true, actions: !!actions, armed: !!armed, todoActions: !!todoActions, todoList: !!todos, promptHistory: !!prompts, blockedAnswers: !!blocked, projectPanel: !!preview, mapTarget: !!mapSelect, vaultTodos: !!vaultTodos, notionTodos: !!notionTodos, attachments: !!attachments, phone: !!phone, chosenTarget: !!chosenTarget, paneActions: !!(actions && actions.paneActions === true), history: !!history, accuracy: !!accuracy, reports: !!(reports && reports.snapshot().enabled), choose: !!(router && router.choose) },
    limits: { maxText: MAX_TEXT, maxLabel: 80 },
    armedTotalMs: armed ? armed.totalMs : 300000,
    voiceSettings: { language: settings.language, onDevice: settings.onDevice, inputDevice: settings.inputDevice, shortcut: settings.shortcut },
  });

  const viewInfo = () => { const m = shownModel(); return { ok: true, supported: !!view, view: view ? cleanView(view.get()) : cleanView(null), hidden: m?.hidden ?? [] }; };

  const GET = {
    '/api/state': () => payload(),
    '/api/voice': () => ({ state: voice ? voice.snapshot() : null }),
    '/api/features': () => features(),
    '/api/launch': () => ({ ok: true, launch: launch ? launch.info() : { mode: 'none', note: 'Not started from the desktop app.' } }),
    '/api/notify': () => ({ ok: true, notify: notify ? { supported: notify.supported !== false, settings: notify.get() } : { supported: false, settings: null } }),
    '/api/prefs': () => ({ ok: true, prefs: prefs ? prefs.get() : { welcomeSeen: true } }),
    '/api/todos': () => ({ ok: true, enabled: !!todos, persistent: !!(todos && todos.persistent), items: todos ? todos.list() : [] }),
    '/api/blocked': () => (blocked ? blocked.list().then(r => ({ ok: true, enabled: true, ...r })).catch(e => { throw new ApiError('herdr_error', `Could not read the waiting agents: ${String(e?.detail ?? e?.message ?? e).slice(0, 200)}`); }) : { ok: true, enabled: false, items: [], total: 0, shown: 0 }),
    '/api/map/target': () => ({ ok: true, enabled: !!mapSelect, target: mapSelect ? mapSelect.describe() : null }),
    '/api/preview': q => {
      if (!preview) return { ok: true, enabled: false };
      const tabId = q.get('tab_id'), spaceId = q.get('space_id');
      if ((tabId === null) === (spaceId === null)) throw bad('tab_id', 'Give either tab_id or space_id.');
      if (tabId !== null) { if (!cleanTarget({ scope: 'tab', tab_id: tabId })) throw bad('tab_id', 'tab_id must be a tab id'); return preview.tab(tabId); }
      if (!cleanTarget({ scope: 'workspace', workspace_id: spaceId })) throw bad('space_id', 'space_id must be a space id');
      return preview.space(spaceId);
    },
    '/api/vault-todos': () => (vaultTodos ? vaultTodos.read() : { ok: true, enabled: false, found: false, areas: [], open: 0, done: 0, truncated: false }),
    '/api/notion-todos': () => (notionTodos ? notionTodos.read() : { ok: true, enabled: false, connected: false, configured: false, pages: [], open: 0, done: 0, truncated: false, problem: null }),
    '/api/attachments': () => attachInfo(),
    '/api/phone': () => phoneInfo(),
    '/api/prompts': () => ({ ok: true, enabled: !!prompts, persistent: !!(prompts && prompts.persistent), items: prompts ? prompts.list() : [] }),
    '/api/dispatch': () => {
      const target = typeof dispatchTarget === 'function' ? dispatchTarget() : null;
      const enabled = !!router && !!target;
      let found = null;
      if (enabled) { found = false; for (const w of state.model?.workspaces ?? []) for (const t of w.tabs ?? []) for (const p of t.panes ?? []) if (p.agent && (p.name === target || p.id === target)) found = true; }
      return { ok: true, enabled, target: enabled ? target : null, found };
    },
    '/api/view': () => viewInfo(),
    '/api/voice/inputs': () => { const v = needVoice(); if (typeof v.listInputs !== 'function') throw new ApiError('not_supported', 'This build cannot list microphones.'); return v.listInputs().then(r => ({ ok: !r.error, ...r, selected: settings.inputDevice })); },
    '/api/voice/auth': () => { const v = needVoice(); return v.authStatus().then(auth => ({ ok: true, auth })); },
    '/api/commands': q => {
      let limit = 50;
      if (q.has('limit')) {
        const raw = q.get('limit');
        if (!/^[0-9]{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 200) throw bad('limit', 'limit must be a whole number from 1 to 200');
        limit = Number(raw);
      }
      return { ok: true, commands: commands.list(limit) };
    },
    '/api/history': q => {
      if (!history) throw new ApiError('not_supported', 'This build keeps no history file.');
      let limit = 100;
      if (q.has('limit')) { const raw = q.get('limit'); if (!/^[0-9]{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 500) throw bad('limit', 'limit must be a whole number from 1 to 500'); limit = Number(raw); }
      const h = history({ limit });
      return { ok: true, commands: h.commands, sessions: h.sessions };
    },
    '/api/accuracy': () => { if (!accuracy) throw new ApiError('not_supported', 'This build keeps no ratings file.'); return { ok: true, accuracy: accuracy() }; },
    '/api/reports': () => { if (!reports) throw new ApiError('not_supported', 'Reports are not switched on.'); return { ok: true, reports: reports.snapshot() }; },
    '/api/armed': () => { if (!armed) throw new ApiError('not_supported', 'This build has no armed switch.'); return { ok: true, armed: armed.snapshot() }; },
    '/api/action/list': () => { if (!actions) throw new ApiError('not_supported', 'This build has no actions.'); return { ok: true, actions: actions.list() }; },
  };

  const wrongState = (what, snap) => new ApiError('wrong_state', what, { state: snap });
  const needVoice = () => { if (!voice) throw new ApiError('not_supported', 'This build has no voice part.'); return voice; };
  const kindOfBody = (v, field) => {
    if (v === undefined) return undefined;
    if (v === 'auto') return 'auto';
    if (typeof v !== 'string' || !KIND_WORDS.includes(v)) throw bad(field, 'kind must be do, ask, remember or auto');
    return v;
  };
  const cleanText = (v, field = 'text') => {
    if (typeof v !== 'string') throw bad(field, 'text must be a string');
    const t = v.trim();
    if (!t || !t.replace(/[\s\p{Cf}]/gu, '')) throw bad(field, 'text must not be empty');
    if (t.length > MAX_TEXT) throw bad(field, `text must be at most ${MAX_TEXT} characters`);
    if (TEXT_CONTROL.test(t)) throw bad(field, 'text must not contain control characters');
    return t;
  };
  const targetOf = (v, field = 'target') => { const t = cleanTarget(v); if (!t) throw bad(field, 'target is not one the app understands'); return t; };
  const sig = s => JSON.stringify([s.state, s.id, s.text, s.kind, s.kindSource, s.edited, s.target]);
  const knownNames = () => {
    const names = ['herdr', 'Spaces Orchestrator'];
    for (const w of state.model?.workspaces ?? []) {
      names.push(w?.label);
      for (const t of w?.tabs ?? []) { names.push(t?.label); for (const p of t?.panes ?? []) names.push(p?.name); }
    }
    return names.filter(n => typeof n === 'string');
  };
  const startOptions = () => (typeof voiceStart === 'function' ? voiceStart() : { ...(settings.language !== 'system' && { locale: settings.language }), ...(settings.onDevice === false && { allowServer: true }), ...(settings.inputDevice && settings.inputDevice !== 'default' && { inputDevice: settings.inputDevice }), vocab: knownNames() });

  function voiceAct(body) {
    if (body && body.act === 'permission') {
      const v = needVoice();
      if (typeof v.requestPermission !== 'function') throw new ApiError('not_supported', 'This build cannot ask for microphone permission.');
      return v.requestPermission().then(auth => ({ ok: true, auth, state: v.snapshot() }));
    }
    const out = voiceActInner(body);
    if (typeof onAct === 'function' && typeof body.act === 'string') { try { onAct(body.act); } catch { /* the app's hook must not break the answer */ } }
    return out;
  }
  function voiceActInner(body) {
    const v = needVoice();
    if (typeof body.act !== 'string') throw bad('act', 'act must be a string');
    const before = v.snapshot();
    let r;
    switch (body.act) {
      case 'mic': r = v.toggle(startOptions()); break;
      case 'cancel': r = v.cancel(); break;
      case 'edit': r = v.beginEdit(); break;
      case 'commit': r = v.commitEdit(cleanText(body.text)); break;
      case 'send': {
        const live = before.state === 'listening' || before.state === 'hearing' || before.state === 'processing';
        if (before.state !== 'heard' && !(live && typeof v.sendNow === 'function')) throw wrongState('There is nothing to send yet.', before);
        r = typeof v.sendNow === 'function' ? v.sendNow() : v.approve();
        break;
      }
      case 'approve': if (before.state !== 'needs_click') throw wrongState('Nothing is waiting for your OK.', before); r = v.approve(); break;
      case 'kind': { const k = kindOfBody(body.kind, 'kind'); if (k === undefined) throw bad('kind', 'kind is required'); r = k === 'auto' ? v.clearKind() : v.setKind(k); break; }
      case 'target': r = v.setTarget(targetOf(body.target)); break;
      case 'settings':
        if (typeof onOpenSettings !== 'function') throw new ApiError('not_supported', 'Opening System Settings only works inside the Command Center app.');
        try { onOpenSettings(); } catch { throw new ApiError('internal', 'System Settings could not be opened.'); }
        return { ok: true, state: v.snapshot() };
      case 'reset': r = v.reset(); break;
      default: throw bad('act', 'unknown act');
    }
    const after = v.snapshot();
    if (r === false && sig(before) === sig(after)) throw wrongState(`That does not apply while the state is "${before.state}".`, after);
    return { ok: true, state: after };
  }

  function typed(body) {
    const v = needVoice();
    if (typeof v.submitText !== 'function') throw new ApiError('not_supported', 'This build does not take typed commands.');
    const text = cleanText(body.text);
    const kind = kindOfBody(body.kind, 'kind');
    const target = body.target === undefined ? undefined : targetOf(body.target);
    if (body.sendNow !== undefined && typeof body.sendNow !== 'boolean') throw bad('sendNow', 'sendNow must be true or false');
    const st = v.snapshot().state;
    if (st === 'listening' || st === 'hearing' || st === 'processing') throw wrongState('Still listening. Stop the mic first.', v.snapshot());
    const ok = v.submitText(text, { kind: kind === 'auto' ? undefined : kind, target, sendNow: body.sendNow === true });
    if (!ok) throw wrongState('The app could not take that text right now.', v.snapshot());
    return { ok: true, state: v.snapshot() };
  }

  const idOf = s => Number(s);
  async function commandAct(id, what, body) {
    const cmd = commands.get(id);
    if (!cmd) throw new ApiError('unknown_command', 'That command is not in the log any more.');
    const live = voice ? voice.snapshot() : null;
    const isLive = !!live && live.id === id;
    switch (what) {
      case 'approve': {
        if (cmd.status === 'needs_ok') {
          if (isLive && live.state === 'needs_click') voice.approve();
          else if (router && typeof router.approve === 'function') router.approve(id);
          else throw wrongState('That command can no longer be approved here.', null);
        } else if (!(approvedByClick.has(id) && ['sent', 'seen', 'done', 'todo'].includes(cmd.status))) {
          throw wrongState(`That command is "${cmd.status}", not waiting for your OK.`, null);
        }
        return { ok: true, command: commands.get(id) };
      }
      case 'cancel': {
        if (cmd.status === 'sent') throw new ApiError('already_sent', 'It was already sent.');
        if (!['queued', 'seen', 'needs_ok'].includes(cmd.status)) throw wrongState(`That command is "${cmd.status}" and cannot be cancelled.`, null);
        if (isLive && ['heard', 'needs_click', 'editing'].includes(live.state)) voice.cancel();
        else if (router && typeof router.cancel === 'function') router.cancel(id);
        else commands.upsert({ id, status: 'not_done', reason: 'Cancelled before it was sent.' });
        return { ok: true, command: commands.get(id) };
      }
      case 'rate': {
        if (!own(body, 'rating')) throw bad('rating', 'rating is required (right, wrong, misheard or null)');
        if (body.rating !== null && !['right', 'wrong', 'misheard'].includes(body.rating)) throw bad('rating', 'rating must be right, wrong, misheard or null');
        if (!cmd.routedTo) throw wrongState('It has not been sent to an agent yet, so there is nothing to rate.', null);
        return { ok: true, command: commands.upsert({ id, rating: body.rating }) };
      }
      case 'done': {
        if (!todoActions) throw new ApiError('not_supported', 'To-do actions are not on in this build.');
        if (cmd.status !== 'todo') throw wrongState('Only a to-do can be marked done.', null);
        return { ok: true, command: commands.upsert({ id, status: 'done' }) };
      }
      case 'choose': {
        if (!router || typeof router.choose !== 'function') throw new ApiError('not_supported', 'Choosing an agent is not on in this build.');
        const pick = body.pane_id ?? body.agent;
        if (typeof pick !== 'string' || !pick || pick.length > 80 || /\p{Cc}/u.test(pick)) throw bad(own(body, 'pane_id') ? 'pane_id' : 'agent', 'pane_id (or agent, an agent name) must be text');
        if (own(body, 'pane_id') && !/^w[A-Za-z0-9_-]{1,32}:p[A-Za-z0-9_-]{1,32}$/.test(body.pane_id)) throw bad('pane_id', 'pane_id looks wrong');
        const list = typeof router.candidates === 'function' ? router.candidates(id) : null;
        let paneId = /^w[A-Za-z0-9_-]{1,32}:p[A-Za-z0-9_-]{1,32}$/.test(pick) ? pick : null;
        if (!paneId) { const hit = (list ?? []).filter(c => c.name === pick); if (hit.length !== 1) throw bad('agent', hit.length ? 'More than one agent has that name. Use pane_id.' : 'That agent is not one of the choices.'); paneId = hit[0].pane_id; }
        if (cmd.status === 'needs_ok' && list && !list.some(c => c.pane_id === paneId)) throw bad(own(body, 'pane_id') ? 'pane_id' : 'agent', 'That agent is not one of the choices for this command.');
        if (cmd.status === 'needs_ok' && !list) throw wrongState('That command is not waiting for a choice.', null);
        const done = await router.choose(id, paneId);
        if (!done) throw wrongState('That agent could not be chosen for this command.', null);
        return { ok: true, command: commands.get(id) };
      }
      case 'remove': {
        if (!todoActions) throw new ApiError('not_supported', 'To-do actions are not on in this build.');
        if (!['todo', 'done', 'not_done'].includes(cmd.status)) throw wrongState('Only a to-do or a finished row can be removed.', null);
        commands.remove(id);
        return { ok: true };
      }
      default: throw new ApiError('unknown_command', 'unknown');
    }
  }

  function setSettings(body) {
    const next = {};
    if (body.language !== undefined) {
      if (typeof body.language !== 'string' || !(body.language === 'system' || LOCALE_RE.test(body.language))) throw bad('language', 'language must be "system" or a locale like en-GB');
      next.language = body.language;
    }
    if (body.onDevice !== undefined) { if (typeof body.onDevice !== 'boolean') throw bad('onDevice', 'onDevice must be true or false'); next.onDevice = body.onDevice; }
    if (body.inputDevice !== undefined) {
      if (typeof body.inputDevice !== 'string' || !(body.inputDevice === 'default' || INPUT_RE.test(body.inputDevice))) throw bad('inputDevice', 'inputDevice must be "default" or a microphone id from the list');
      next.inputDevice = body.inputDevice;
    }
    if (!Object.keys(next).length) throw bad('language', 'give language, onDevice or inputDevice');
    Object.assign(settings, next);
    try { onVoiceSettings?.({ ...settings }); } catch { /* the app's own callback must not break the answer */ }
    return { ok: true, voiceSettings: { language: settings.language, onDevice: settings.onDevice, inputDevice: settings.inputDevice, shortcut: settings.shortcut } };
  }

  function setArmed(body) {
    if (!armed) throw new ApiError('not_supported', 'This build has no armed switch.');
    if (typeof body.armed !== 'boolean') throw bad('armed', 'armed must be true or false');
    return { ok: true, armed: body.armed ? armed.arm() : armed.disarm('user') };
  }

  function actionParams(body) {
    if (!actions) throw new ApiError('not_supported', 'This build has no actions.');
    if (typeof body.action !== 'string') throw bad('action', 'action must be a string');
    if (body.params !== undefined && !isObject(body.params)) throw bad('params', 'params must be an object');
    return [body.action, body.params ?? {}];
  }
  const POSTS = {
    '/api/voice/act': voiceAct,
    '/api/command': typed,
    '/api/voice/settings': setSettings,
    '/api/armed': setArmed,
    '/api/launch/ghostty': () => {
      if (!launch) throw new ApiError('not_supported', 'Opening Ghostty only works inside the Command Center app.');
      try { return { ok: true, launch: launch.openCurrent() }; } catch (e) { throw new ApiError('not_supported', e?.message ? String(e.message).slice(0, 200) : 'Ghostty could not be opened.'); }
    },
    '/api/notify': body => {
      if (!notify) throw new ApiError('not_supported', 'Notifications only work inside the Command Center app.');
      const patch = {};
      for (const k of ['commands', 'blocked', 'finished', 'problems']) { if (body[k] !== undefined) { if (typeof body[k] !== 'boolean') throw bad(k, `${k} must be true or false`); patch[k] = body[k]; } }
      return { ok: true, notify: { supported: notify.supported !== false, settings: notify.set(patch) } };
    },
    '/api/notify/test': () => {
      if (!notify) throw new ApiError('not_supported', 'Notifications only work inside the Command Center app.');
      return { ok: true, shown: notify.test() === true };
    },
    '/api/view': body => {
      if (!view) throw new ApiError('not_supported', 'This build cannot hide spaces.');
      const req = {};
      if (body.showDividers !== undefined) { if (typeof body.showDividers !== 'boolean') throw bad('showDividers', 'showDividers must be true or false'); req.showDividers = body.showDividers; }
      for (const k of ['hide', 'show']) if (body[k] !== undefined) { if (typeof body[k] !== 'string' || !body[k].trim() || body[k].length > 80) throw bad(k, `${k} must be a space name`); req[k] = body[k]; }
      view.set(changeView(view.get(), req));
      push();
      return viewInfo();
    },
    '/api/command/target': body => {
      if (!chosenTarget) throw new ApiError('not_supported', 'Keeping the chosen target is not on in this build.');
      let t = null;
      if (body.target !== null && body.target !== undefined) { t = cleanTarget(body.target); if (!t) throw bad('target', 'target is not one the app understands'); }
      chosenTarget.set(t);
      return { ok: true, target: chosenTarget.target() };
    },
    '/api/preview/open': async body => {
      if (!preview || typeof onOpenUrl !== 'function') throw new ApiError('not_supported', 'Opening the browser only works inside the Command Center app.');
      const tabId = body.tab_id, port = body.port;
      if (typeof tabId !== 'string' || !cleanTarget({ scope: 'tab', tab_id: tabId })) throw bad('tab_id', 'tab_id must be a tab id');
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('port', 'port must be a port number');
      const d = await preview.tab(tabId);
      if (!Array.isArray(d?.apps) || !d.apps.some(a => a.port === port)) throw new ApiError('unknown_target', 'That app is not running for this tab any more.');
      try { onOpenUrl(`http://127.0.0.1:${port}/`); } catch { throw new ApiError('internal', 'The browser could not be opened.'); }
      return { ok: true };
    },
    '/api/map/target': body => {
      if (!mapSelect) throw new ApiError('not_supported', 'Choosing a space on the map is not on in this build.');
      const given = ['workspace_id', 'tab_id', 'pane_id'].filter(k => body[k] !== null && body[k] !== undefined);
      if (given.length) {
        try { mapSelect.set(Object.fromEntries(given.map(k => [k, body[k]]))); } catch (e) { if (e && e.code === 'bad_params') throw bad(e.field ?? 'workspace_id', e.message); throw e; }
      } else mapSelect.set(null);
      return { ok: true, target: mapSelect.describe() };
    },
    '/api/blocked/target': body => {
      if (!blocked) throw new ApiError('not_supported', 'Answering waiting agents is not on in this build.');
      if (body.pane_id === null || body.pane_id === undefined) { blocked.setTarget(null); return { ok: true, target: null }; }
      try { blocked.setTarget({ pane_id: body.pane_id, prompt_id: body.prompt_id }); } catch (e) { if (e instanceof BlockedError) throw bad(e.extra?.field ?? 'pane_id', e.message); throw e; }
      return { ok: true, target: body.pane_id };
    },
    '/api/blocked/respond': async body => {
      if (!blocked) throw new ApiError('not_supported', 'Answering waiting agents is not on in this build.');
      if (typeof body.pane_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,40}$/.test(body.pane_id)) throw bad('pane_id', 'pane_id must be a pane id');
      if (typeof body.prompt_id !== 'string' || !/^[0-9a-f]{12}$/.test(body.prompt_id)) throw bad('prompt_id', 'prompt_id must come from the question on the card');
      if (!['approve', 'decline', 'option', 'text'].includes(body.answer)) throw bad('answer', 'answer must be approve, decline, option or text');
      if (body.confirmFlagged !== undefined && typeof body.confirmFlagged !== 'boolean') throw bad('confirmFlagged', 'confirmFlagged must be true or false');
      if (body.answer === 'option' && !(Number.isInteger(body.option) && body.option >= 1 && body.option <= 99) && !(typeof body.option === 'string' && /^[yn]$/.test(body.option))) throw bad('option', 'option must be an option number');
      if (body.answer === 'text' && typeof body.text !== 'string') throw bad('text', 'text must be text');
      try {
        const r = await blocked.respond({ pane_id: body.pane_id, prompt_id: body.prompt_id, answer: body.answer, option: body.option, text: body.text, confirmFlagged: body.confirmFlagged === true });
        return { ok: true, ...r };
      } catch (e) {
        if (e instanceof BlockedError) throw new ApiError(own(HTTP_STATUS, e.code) ? e.code : 'internal', e.message, e.extra);
        throw e;
      }
    },
    '/api/phone': async body => {
      if (!phone) throw new ApiError('not_supported', 'The phone door is not in this build.');
      if (body.act === 'on' || body.act === 'off') { await phone.turn(body.act === 'on'); return phoneInfo(); }
      if (body.act === 'code') { const r = await phone.newCode(); if (!r.ok) throw wrongState(r.message, null); return { ...(await phoneInfo()), pairing: { code: r.code, until: r.until } }; }
      if (body.act === 'cancel') { phone.cancelCode(); return phoneInfo(); }
      if (body.act === 'remove') { if (typeof body.id !== 'string') throw bad('id', 'id must be text'); if (!phone.revoke(body.id)) throw wrongState('That phone is not paired any more.', null); return phoneInfo(); }
      throw bad('act', 'act must be on, off, code, cancel or remove');
    },
    '/api/attachments': async body => {
      if (!attachments) throw new ApiError('not_supported', 'Attaching files is not on in this build.');
      try {
        if (body.act === 'add') { const item = await attachments.addPath(body.path); return { ...attachInfo(), item }; }
        if (body.act === 'remove') { if (typeof body.id !== 'string') throw bad('id', 'id must be text'); if (!attachments.remove(body.id)) throw wrongState('That file is not attached any more.', null); return attachInfo(); }
        if (body.act === 'clear') { attachments.clear(); return attachInfo(); }
      } catch (e) {
        if (e instanceof AttachError) throw e.code === 'bad_path' ? bad('path', e.message) : e.code === 'too_large' ? new ApiError('too_large', e.message) : new ApiError('wrong_state', e.message);
        throw e;
      }
      throw bad('act', 'act must be add, remove or clear');
    },
    '/api/prompts': body => {
      if (!prompts) throw new ApiError('not_supported', 'The prompt history is not on in this build.');
      if (body.act === 'clear') { prompts.clear(); return { ok: true, items: [] }; }
      if (body.act === 'remove') { if (typeof body.id !== 'string') throw bad('id', 'id must be text'); if (!prompts.remove(body.id)) throw wrongState('that prompt is not there any more', null); return { ok: true, items: prompts.list() }; }
      throw bad('act', 'act must be remove or clear');
    },
    '/api/todos': body => {
      if (!todos) throw new ApiError('not_supported', 'The to-do list is not on in this build.');
      if (typeof body.act !== 'string') throw bad('act', 'act must be add, done, undone or remove');
      try {
        switch (body.act) {
          case 'add': return { ok: true, item: todos.add({ space: body.space, tab: body.tab, text: body.text }), items: todos.list() };
          case 'done': case 'undone': if (typeof body.id !== 'string') throw bad('id', 'id must be text'); return { ok: true, item: todos.setDone(body.id, body.act === 'done'), items: todos.list() };
          case 'remove': if (typeof body.id !== 'string') throw bad('id', 'id must be text'); todos.remove(body.id); return { ok: true, items: todos.list() };
          default: throw bad('act', 'act must be add, done, undone or remove');
        }
      } catch (e) {
        if (e instanceof ApiError) throw e;
        const field = { bad_space: 'space', bad_tab: 'tab', bad_text: 'text' }[e?.code];
        if (field) throw bad(field, e.message);
        if (e?.code === 'not_found') throw wrongState(e.message, null);
        throw bad('act', String(e?.message ?? e).slice(0, 200));
      }
    },
    '/api/prefs': body => {
      if (!prefs) throw new ApiError('not_supported', 'This build does not remember settings.');
      const out = {};
      if (body.sendTo !== undefined) {
        if (typeof body.sendTo !== 'string' || !body.sendTo.trim() || body.sendTo.trim().length > 80 || /[\p{Cc}\p{Cf}]/u.test(body.sendTo)) throw bad('sendTo', 'sendTo must be an agent name or pane id (up to 80 characters)');
        out.sendTo = body.sendTo.trim();
      }
      for (const k of ['welcomeSeen']) { if (body[k] !== undefined) { if (typeof body[k] !== 'boolean') throw bad(k, `${k} must be true or false`); out[k] = body[k]; } }
      return { ok: true, prefs: prefs.set(out) };
    },
    '/api/action/describe': body => { const [a, p] = actionParams(body); return { ok: true, description: actions.describe(a, p) }; },
    '/api/action/run': async body => {
      const [a, p] = actionParams(body);
      const ctx = {};
      if (body.confirm !== undefined) { if (typeof body.confirm !== 'string' || body.confirm.length > 200) throw bad('confirm', 'confirm must be text'); ctx.confirm = body.confirm; }
      if (body.confirmGroup !== undefined) { if (typeof body.confirmGroup !== 'string' || body.confirmGroup.length > 40) throw bad('confirmGroup', 'confirmGroup must be text'); ctx.confirmGroup = body.confirmGroup; }
      if (body.confirmForeign !== undefined) { if (typeof body.confirmForeign !== 'boolean') throw bad('confirmForeign', 'confirmForeign must be true or false'); ctx.confirmForeign = body.confirmForeign; }
      const r = await actions.run(a, p, ctx);
      return { ok: true, result: r?.result ?? r };
    },
  };
  const COMMAND_PATH = /^\/api\/command\/([0-9]{1,9})\/(approve|cancel|rate|done|remove|choose)$/;

  const bucket = limit => {
    const hits = [];
    return () => {
      const now = Date.now();
      while (hits.length && now - hits[0] >= 1000) hits.shift();
      if (hits.length >= limit) return false;
      hits.push(now); return true;
    };
  };
  const rateOk = bucket(ratePerSecond), describeOk = bucket(ratePerSecond * DESCRIBE_RATE_FACTOR);

  const server = http.createServer((req, res) => {
    const plain = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(msg); };
    const bound = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
    const hostOk = req.headers.host === `127.0.0.1:${bound}` || req.headers.host === `localhost:${bound}`;
    const base = { 'cache-control': 'no-store', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    const json = (status, obj) => { const s = JSON.stringify(obj); res.writeHead(status, { ...base, 'content-type': 'application/json; charset=utf-8' }); res.end(s); };
    const jsonError = (e) => {
      const known = e instanceof ApiError || e instanceof ActionError;     // ActionError messages are written for the user; anything else is not shown
      const code = known && own(HTTP_STATUS, e.code) ? e.code : 'internal';
      const message = known ? e.message : 'Something went wrong inside the app.';
      const err = { code, message: String(message).slice(0, 300) };
      const x = e instanceof ApiError ? e.extra : (known ? e : null);
      if (x?.field) err.field = String(x.field).slice(0, 60);
      if (x?.herdrCode) err.herdrCode = String(x.herdrCode).slice(0, 60);
      const out = { ok: false, error: err };
      if (e instanceof ApiError && e.extra && own(e.extra, 'state') && e.extra.state) out.state = e.extra.state;
      json(HTTP_STATUS[code] ?? 500, out);
    };
    /** Throw the request body away (bounded: 1 MB, 2 s) so a client that is still sending can read our answer and reuse the connection. */
    const drain = () => {
      let seen = 0;
      req.on('data', d => { seen += d.length; if (seen > 1024 * 1024) req.destroy(); });
      const kill = setTimeout(() => req.destroy(), 2000); kill.unref?.();
      res.on('close', () => clearTimeout(kill));
    };
    const refuse = e => { jsonError(e); drain(); };
    const plainDrain = (code, msg) => { plain(code, msg); drain(); };

    let url;
    try { url = new URL('http://x' + (req.url.startsWith('/') ? req.url : '/')); } catch { return hostOk ? plain(400, 'bad request') : plain(403, 'bad host'); }

    const isPost = req.method === 'POST';
    if (!hostOk) return isPost ? refuse(new ApiError('bad_host', 'This page was not opened from the app.')) : plain(403, 'bad host');

    if (isPost) {
      if (req.url.startsWith('//')) return refuse(bad(undefined, 'bad request'));
      const pathname = url.pathname;
      const cm = COMMAND_PATH.exec(pathname);
      const known = own(POSTS, pathname) || cm;
      if (!known && (own(GET, pathname) || pathname === '/events' || FILES.has(pathname))) return plainDrain(405, 'not a write endpoint');
      const o = req.headers.origin;
      if (!single(o) || o !== `http://${req.headers.host}`) return refuse(new ApiError('bad_origin', 'This page did not come from the app.'));
      const sf = req.headers['sec-fetch-site'];
      if (sf !== undefined && sf !== 'same-origin' && sf !== 'none') return refuse(new ApiError('bad_origin', 'This request came from another site.'));
      const ct = req.headers['content-type'];
      if (typeof ct !== 'string' || !/^application\/json\s*(;.*)?$/i.test(ct)) return refuse(new ApiError('bad_content_type', 'The request must be JSON.'));
      const given = req.headers['x-cc-token'] ?? cookies(req.headers.cookie)[`cc_token_${bound}`];
      if (!same(given, token)) return refuse(new ApiError('unauthorized', 'The app did not recognise this page. Reload it from the app.'));
      const len = req.headers['content-length'];
      if (len !== undefined && (!/^[0-9]{1,12}$/.test(len) || Number(len) > MAX_BODY)) return refuse(new ApiError('too_large', 'That request is too big.'));
      if (!known) return plainDrain(404, 'not found');
      if (!(pathname === '/api/action/describe' ? describeOk() : rateOk())) return refuse(new ApiError('rate_limited', 'Too many requests. Wait a moment.'));

      const chunks = []; let size = 0, over = false;
      const timer = setTimeout(() => { req.destroy(); }, 5000); timer.unref?.();
      req.on('data', d => { size += d.length; if (size > MAX_BODY) { over = true; chunks.length = 0; } else if (!over) chunks.push(d); });
      req.on('error', () => clearTimeout(timer));
      req.on('end', async () => {
        clearTimeout(timer);
        try {
          if (over) throw new ApiError('too_large', 'That request is too big.');
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { throw bad(undefined, 'The body must be JSON.'); }
          if (!isObject(body)) throw bad(undefined, 'The body must be a JSON object.');
          let out;
          if (cm) out = await commandAct(idOf(cm[1]), cm[2], body);
          else out = await POSTS[pathname](body);
          json(200, out);
        } catch (e) { jsonError(e); }
      });
      return;
    }

    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return plain(403, 'bad origin');
    if (req.method !== 'GET' && req.method !== 'HEAD') return plainDrain(405, 'read-only');
    if (req.url.startsWith('//')) return plain(400, 'bad request');
    const queryOk = same(url.searchParams.get('t'), token);
    if (!queryOk && !same(cookies(req.headers.cookie)[`cc_token_${bound}`], token)) return plain(401, 'token required: open the URL printed at startup');
    if (queryOk) base['set-cookie'] = `cc_token_${bound}=${token}; HttpOnly; SameSite=Strict; Path=/`;

    if (own(GET, url.pathname)) {
      try {
        const out = GET[url.pathname](url.searchParams);
        if (out && typeof out.then === 'function') return out.then(v => json(200, v), e => jsonError(e));
        return json(200, out);
      } catch (e) { return jsonError(e); }
    }
    if (own(POSTS, url.pathname) || COMMAND_PATH.test(url.pathname)) return plain(405, 'POST only');
    if (url.pathname === '/events') {
      if (req.method !== 'GET') return plain(405, 'GET only');
      res.writeHead(200, { ...base, 'content-type': 'text/event-stream', connection: 'keep-alive' });
      res.write(`retry: 1000\n${frame('state', payload())}${voice ? voiceFrame(voice.snapshot()) : ''}${frame('command', commandSnapshot())}${armed ? frame('armed', armed.snapshot()) : ''}${reports ? frame('reports', reports.snapshot()) : ''}${attachments ? frame('attachments', attachInfo()) : ''}`);
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/preview/image') {
      const tabId = url.searchParams.get('tab_id');
      if (!preview || !tabId || !cleanTarget({ scope: 'tab', tab_id: tabId })) return plain(404, 'not found');
      return preview.image(tabId).then(img => {
        if (!img) return plain(404, 'no render');
        res.writeHead(200, { ...base, 'content-type': img.type, 'content-length': img.size, 'content-security-policy': "default-src 'none'; sandbox" });
        if (req.method === 'HEAD') return res.end();
        const rs = fs.createReadStream(img.file); rs.on('error', () => res.destroy()); rs.pipe(res);
      }, () => plain(404, 'no render'));
    }
    const file = FILES.get(url.pathname);
    if (!file) return plain(404, 'not found');
    fs.readFile(path.join(uiDir, file[0]), (err, buf) => {
      if (err) return plain(500, 'ui file missing');
      res.writeHead(200, { ...base, 'content-type': file[1] }); res.end(req.method === 'HEAD' ? undefined : buf);
    });
  });

  const beat = setInterval(() => { for (const r of clients) { if (r.writableLength > MAX_BACKLOG) { clients.delete(r); r.destroy(); } else r.write(': keep-alive\n\n'); } }, heartbeatMs);
  await new Promise((ok, bad2) => { server.once('error', bad2); server.listen(port, host, () => ok(undefined)); });
  const bound = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  return {
    port: bound, token, url: `http://127.0.0.1:${bound}/?t=${token}`, commands,
    voiceAct: body => voiceAct(isObject(body) ? body : {}),
    setVoiceSettings: body => setSettings(isObject(body) ? body : {}),
    getVoiceSettings: () => ({ ...settings }),
    close: () => new Promise(r => {
      clearInterval(beat); if (resync) clearInterval(resync); if (hearingTimer) clearTimeout(hearingTimer);
      offVoice?.(); offCommands(); offReports?.(); offArmed?.(); offAttach?.(); offPhone?.(); state.off('change', push); state.off('status', push);
      try { armed?.disarm('shutdown'); } catch { /* ignore */ }
      for (const c of clients) c.end(); server.close(r); server.closeAllConnections();
    }),
  };
}
