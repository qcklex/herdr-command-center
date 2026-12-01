import { checkSafety, explainSafety } from './safety.mjs';

export const PAUSE_MS = 1500;
export const DO_COUNTDOWN_MS = 3000;
export const FINAL_TIMEOUT_MS = 8000;
export const MAX_TEXT = 8000;
export const KINDS = Object.freeze(['do', 'ask', 'remember']);

const REMEMBER = /^(?:(?:please |hey |ok |okay )?(?:remember|remind me|don't forget|do not forget|make a note|note that|note to self|add (?:this )?to (?:my|the) (?:list|todos?|to-?do)|apunta|recuerda|recuerdame|no olvides|anota)\b)/;
const ASK_START = /^(?:(?:please |hey |ok |okay )?(?:what|what's|whats|where|who|whom|when|why|how|which|is|are|was|were|do|does|did|can|could|would|should|will|show|tell me|list|status|any|has|have|had|que|donde|quien|cuando|por que|como|cual|cuanto|muestra|dime)\b)/;
const MUTATING = /\b(?:restart|reboot|kill|delet|remov|clos|stop|push|deploy|install|creat|renam|mov|merg|commit|pay|purchas|book|email|reply|forward|post|cancel|send|run|start|launch|build|fix|chang|updat|set|add|writ|edit|clean|clear|reset|wip|eras|drop|publish|ship|shut|quit|exit|kick|focus|split|swap|zoom|resiz|answer|approv|confirm|continu|resum|paus|abort|interrupt|prompt|execut|buy|bought)(?:e|es|ed|d|s|ing|ning|ping|ting|ped|ted|ion)?\b/;
const STATE_QUESTION = /^(?:(?:please |hey |ok |okay )?)(?:who|whom|what|what's|whats|when|why|how|which|where|is|are|was|were|did|has|does)\b/;
const REQUEST = /\b(?:(?:can|could|would|will|won't|shall)\s+(?:you|u)|why (?:don't|not) you|please|go ahead|want you to|i need you to|let's|lets|how about|what about|why not|you should|you must|if you|you able|able to)\b/;
const CLAUSE_ACTION = new RegExp('^(?:please )?' + MUTATING.source);
const CONNECTORS = /\s*(?:;|,|\band then\b|\bthen\b|\band also\b|\balso\b|\band now\b|\bnow\b|\band\b)\s*/;
const CLAUSE_SPLIT = new RegExp('[?.!]+\\s+|' + CONNECTORS.source);

export function guessKind(text) {
  const t = String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return 'do';
  if (REMEMBER.test(t)) {
    const later = t.split(CONNECTORS).slice(1);
    return later.some(c => MUTATING.test(c)) ? 'do' : 'remember';
  }
  if (/^(?:tell|ask)\b(?! me\b)/.test(t)) return 'do';
  if (STATE_QUESTION.test(t) && !REQUEST.test(t) && !t.split(CLAUSE_SPLIT).slice(1).some(c => CLAUSE_ACTION.test(c.trim()))) return 'ask';
  const question = t.endsWith('?') || ASK_START.test(t);
  if (question && !MUTATING.test(t)) return 'ask';
  return 'do';
}

function wordsOf(check) {
  const out = [];
  for (const m of Array.isArray(check?.matches) ? check.matches : []) {
    const w = typeof m?.text === 'string' ? m.text.trim() : '';
    if (w && w.length <= 40 && !out.includes(w)) out.push(w);
    if (out.length >= 20) break;
  }
  return out;
}

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: h => clearTimeout(h) };

/**
 * @param {{
 *   clock?: {now():number, setTimeout(fn:(...args: any[]) => any, ms:number):any, clearTimeout(h:any):void},
 *   onSend?: (cmd:{id:number, text:string, kind:string, via:'timer'|'click', safety:Record<string, any>, edited:boolean}) => (void|Promise<void>),
 *   safety?: (text:string) => {safe:boolean, categories:string[]},
 *   kindOf?: (text:string) => string,
 *   pauseMs?: number, doMs?: number, finalTimeoutMs?: number, immediate?: boolean,
 * }} [opts]
 */
export function createVoiceRules({ clock = realClock, onSend = () => {}, safety = checkSafety, kindOf = guessKind, pauseMs = PAUSE_MS, doMs = DO_COUNTDOWN_MS, finalTimeoutMs = FINAL_TIMEOUT_MS, immediate = false } = {}) {
  const wait = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 3600000 ? v : d);
  pauseMs = wait(pauseMs, PAUSE_MS); doMs = wait(doMs, DO_COUNTDOWN_MS); finalTimeoutMs = wait(finalTimeoutMs, FINAL_TIMEOUT_MS);
  const listeners = new Set();
  let s = fresh();
  let timer = null, finalTimer = null, seq = 0, rev = 0, sendChain = Promise.resolve();
  let sendOnFinal = false;

  function fresh() {
    return { state: 'idle', id: 0, text: '', partial: '', kind: null, kindSource: null, safety: null, deadline: null, countdownMs: null, edited: false, error: null, blocked: null, last: null, reason: null, source: null, heard: null, target: null };
  }
  const isHeard = () => s.state === 'heard';
  const clear = () => { if (timer !== null) { clock.clearTimeout(timer); timer = null; } if (finalTimer !== null) { clock.clearTimeout(finalTimer); finalTimer = null; } };
  const snapshot = () => ({
    rev, state: s.state, id: s.id, text: s.state === 'hearing' || s.state === 'listening' ? s.partial : s.text, partial: s.partial,
    kind: s.kind, kindSource: s.kindSource, needsClick: s.state === 'needs_click',
    safety: s.safety ? { categories: s.safety.categories, explain: s.safety.safe ? '' : explainSafety(s.safety), words: wordsOf(s.safety) } : null,
    countdown: s.deadline === null ? null : { deadline: s.deadline, totalMs: s.countdownMs, remainingMs: Math.max(0, s.deadline - clock.now()) },
    edited: s.edited, error: s.error, blocked: s.blocked, last: s.last, reason: s.reason,
    source: s.source, heard: s.heard, target: s.target,
  });
  const emit = (event) => { const snap = snapshot(); for (const f of [...listeners]) { try { f(snap, event); } catch { /* a bad listener must not break the machine */ } } };
  const go = (state, event, patch = {}) => { Object.assign(s, patch, { state }); if (state !== 'listening' && state !== 'hearing' && state !== 'processing') sendOnFinal = false; rev += 1; emit(event ?? state); return true; };

  function delayFor(kind) { return kind === 'do' ? doMs : pauseMs; }

  function arm(text, event) {
    clear();
    const t = text.trim();
    if (!t) return go('idle', 'nothing_heard', { text: '', partial: '', deadline: null, countdownMs: null, safety: null, kind: null });
    if (t.length > MAX_TEXT) return go('error', 'too_long', { text: t.slice(0, 200), deadline: null, countdownMs: null, error: { code: 'too_long', message: `the command is longer than ${MAX_TEXT} characters` } });
    const check = safety(t);
    const kind = s.kindSource === 'user' && KINDS.includes(s.kind) ? s.kind : kindOf(t);
    const kindSource = s.kindSource === 'user' ? 'user' : 'guess';
    if (!check.safe) return go('needs_click', event, { text: t, partial: '', safety: check, kind, kindSource, deadline: null, countdownMs: null, error: null });
    const ms = delayFor(kind);
    const deadline = clock.now() + ms;
    timer = clock.setTimeout(() => { timer = null; if (s.state === 'heard') fire('timer'); }, ms);
    return go('heard', event, { text: t, partial: '', safety: check, kind, kindSource, deadline, countdownMs: ms, error: null });
  }

  // The one place a command leaves the machine. Safety is checked again here so the timer path can never send a flagged text.
  function fire(via) {
    const text = s.text;
    const check = safety(text);
    if (via === 'timer' && !check.safe) return go('needs_click', 'safety_recheck', { safety: check, deadline: null, countdownMs: null });
    clear();
    const cmd = { id: s.id, text, kind: s.kind, via, safety: check, edited: s.edited };
    go('sent', 'sent', { deadline: null, countdownMs: null, last: { id: cmd.id, text, kind: cmd.kind, via, at: clock.now() } });
    const failed = e => { if (s.id === cmd.id && s.state === 'sent') go('error', 'send_failed', { error: { code: 'send_failed', message: String(e?.message ?? e).slice(0, 300) }, last: null }); };
    try { const r = onSend(cmd); if (r && typeof r.then === 'function') sendChain = r.then(() => {}, failed); } catch (e) { failed(e); }
    return true;
  }

  const api = {
    snapshot,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    listenStart() {
      if (s.state === 'listening' || s.state === 'hearing') return false;
      const superseded = s.state === 'heard' || s.state === 'needs_click' || s.state === 'editing';
      clear();
      const id = ++seq;
      s = Object.assign(fresh(), { id, last: s.last, kindSource: null, source: 'voice' });
      if (superseded) emit('superseded');
      return go('listening', 'listening');
    },
    /** @param {string} text @param {{kind?:string, target?:any, sendNow?:boolean}} [o] */
    submitText(text, { kind, target, sendNow } = {}) {
      if (s.state === 'listening' || s.state === 'hearing' || s.state === 'processing') return false;
      if (typeof text !== 'string' || !text.trim()) return false;
      clear();
      const superseded = s.state === 'heard' || s.state === 'needs_click' || s.state === 'editing';
      const id = ++seq;
      s = Object.assign(fresh(), { id, last: s.last, source: 'typed', target: target ?? null });
      if (KINDS.includes(kind)) { s.kind = kind; s.kindSource = 'user'; }
      if (superseded) emit('superseded');
      arm(text, 'heard');
      if ((sendNow === true || immediate) && s.state === 'heard') fire('click');
      return true;
    },
    setTarget(target) {
      if (s.state !== 'heard' && s.state !== 'needs_click' && s.state !== 'editing') return false;
      s.target = target ?? null;
      return go(s.state, 'target_changed');
    },
    clearKind() {
      if (s.state !== 'heard' && s.state !== 'needs_click' && s.state !== 'editing') return false;
      s.kindSource = null; s.kind = kindOf(s.text);
      if (s.state === 'heard') return arm(s.text, 'kind_changed');
      return go(s.state, 'kind_changed');
    },
    /** @param {string} text @param {{id?:number}} [o] */
    partial(text, { id } = {}) {
      if (id !== undefined && id !== s.id) return false;
      if (s.state !== 'listening' && s.state !== 'hearing') return false;
      if (typeof text !== 'string') return false;
      return go('hearing', 'partial', { partial: text.slice(0, MAX_TEXT) });
    },
    listenStop() {
      if (s.state !== 'listening' && s.state !== 'hearing') return false;
      clear();
      finalTimer = clock.setTimeout(() => {
        finalTimer = null;
        if (s.state !== 'processing') return;
        go('error', 'no_final', { text: s.partial, error: { code: 'no_final', message: 'no final transcript arrived; edit what was heard or try again' } });
      }, finalTimeoutMs);
      return go('processing', 'processing');
    },
    /** @param {string} text @param {{id?:number}} [o] */
    final(text, { id } = {}) {
      if (id !== undefined && id !== s.id) return false;      // a late final from an older push-to-talk must not become this utterance
      if (s.state !== 'listening' && s.state !== 'hearing' && s.state !== 'processing') return false;
      if (typeof text !== 'string') return false;
      const now = immediate || sendOnFinal;
      const ok = arm(text, 'heard');
      // Immediate: safe text leaves at once (no pause, no countdown). Flagged text still waits for a click: that rule never changes.
      if (now && isHeard()) fire('click');
      return ok;
    },
    sendWhenHeard() {
      if (s.state !== 'listening' && s.state !== 'hearing' && s.state !== 'processing') return false;
      sendOnFinal = true;
      return true;
    },
    toggle() {
      if (s.state === 'listening' || s.state === 'hearing') return api.listenStop();
      if (s.state === 'heard' || s.state === 'needs_click' || s.state === 'editing') return api.cancel();
      if (s.state === 'processing') return false;
      return api.listenStart();
    },
    cancel() {
      if (s.state === 'idle' || s.state === 'sent' || s.state === 'cancelled') return false;
      clear();
      return go('cancelled', 'cancelled', { deadline: null, countdownMs: null, partial: '' });
    },
    approve() {
      if (s.state !== 'heard' && s.state !== 'needs_click') return false;
      return fire('click');
    },
    beginEdit() {
      const editable = s.state === 'heard' || s.state === 'needs_click' || ((s.state === 'error' || s.state === 'cancelled') && !!s.text);
      if (!editable) return false;
      clear();
      return go('editing', 'editing', { deadline: null, countdownMs: null });
    },
    commitEdit(text) {
      if (s.state !== 'editing' || typeof text !== 'string') return false;
      if (s.edited !== true && s.source === 'voice' && s.heard === null && text.trim() !== s.text) s.heard = s.text;
      s.edited = true;
      const ok = arm(text, 'edited');
      if (immediate && isHeard()) fire('click');
      return ok;
    },
    setKind(kind) {
      if (!KINDS.includes(kind)) return false;
      if (s.state !== 'heard' && s.state !== 'needs_click' && s.state !== 'editing') return false;
      s.kind = kind; s.kindSource = 'user';
      if (s.state === 'heard') return arm(s.text, 'kind_changed');
      return go(s.state, 'kind_changed');
    },
    blocked(reason, hint) {
      clear();
      return go('blocked', 'blocked', { blocked: { reason: String(reason ?? 'unknown').slice(0, 80), hint: String(hint ?? '').slice(0, 300) }, deadline: null, countdownMs: null });
    },
    fail(code, message) {
      if (s.state === 'sent' || s.state === 'idle' || s.state === 'cancelled') return false;
      clear();
      return go('error', 'error', { text: s.text || s.partial, error: { code: String(code ?? 'error').slice(0, 60), message: String(message ?? '').slice(0, 300) }, deadline: null, countdownMs: null });
    },
    reset() {
      clear();
      s = Object.assign(fresh(), { id: s.id, last: s.last });
      return go('idle', 'idle');
    },
    settled: () => sendChain,
    dispose() { clear(); listeners.clear(); },
  };
  return api;
}
