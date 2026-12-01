import crypto from 'node:crypto';
import { checkSafety, explainSafety } from './safety.mjs';

export const MAX_CARDS = 20;
export const READ_LINES = 80;
export const MAX_ANSWER = 2000;
export const TARGET_TTL_MS = 120000;
const MAX_OPTIONS = 12, MAX_LABEL = 160, MAX_QUESTION = 300, MAX_DETAIL = 1600;

const BOX = /[─-▟■-◿]/g;
const MARK = '[❯▶►›>→]';
const OPTION = new RegExp(`^\\s*(?:${MARK}\\s*)?(\\d{1,2})[.)]\\s+(\\S.*)$`);
const SELECTED = new RegExp(`^\\s*${MARK}`);
const YESNO = /(\(\s*y\s*\/\s*n\s*\)|\[\s*y\s*\/\s*n\s*\]|\(\s*yes\s*\/\s*no\s*\)|\[\s*yes\s*\/\s*no\s*\])/i;
const DECLINE = /^(no|deny|denied|reject|decline|cancel|don'?t|do not|stop|skip)\b/i;
const APPROVE = /^(yes|allow|approve|accept|proceed|continue|ok|okay|run|trust|confirm)\b/i;
const BROAD = /\b(always|don'?t ask|do not ask|never ask|session|remember|permanently|from now|every time|forever|all (?:edits|commands|future))\b/i;
const FREE = /\b(tell|instead|differently|type (?:something|here|your)|something else|chat about|other)\b/i;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const IGNORED = new Set(['injection', 'indirect']);
const TOP = /[\u256d\u250c\u250f\u2554]/;

const clean = (s, max) => String(s ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(BOX, ' ').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const rawLines = text => (typeof text === 'string' ? text : '').slice(-20000).split(/\r?\n/);
const tidy = l => l.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(BOX, ' ').replace(CONTROL, ' ').replace(/\s+$/, '');

const finger = (question, options, yesNo, detail) => crypto.createHash('sha1').update(JSON.stringify([clean(question, 400), options.map(o => [o.n ?? o.key ?? null, o.label]), !!yesNo, clean(detail, 4000)])).digest('hex').slice(0, 12);

function roleOf(label) {
  const free = FREE.test(label);
  if (DECLINE.test(label)) return { role: 'decline', free };
  if (APPROVE.test(label)) return { role: BROAD.test(label) ? 'approve_more' : 'approve', free };
  return { role: 'other', free };
}

/**
 * @param {unknown} text visible text of a pane
 * @returns {{kind:'options'|'yesno'|'text', question:string, detail:string, options:{n:number|null, key:string|null, label:string, selected:boolean, role:string, free:boolean}[], id:string, approve:number|null, decline:number|null, free:number|null, canEsc:boolean}}
 */
export function parsePrompt(text) {
  const raw = rawLines(text);
  const lines = raw.map(tidy);
  const tops = raw.map(l => TOP.test(l));
  const nonEmpty = i => lines[i].trim().length > 0;
  const hits = [];
  for (let i = 0; i < lines.length; i++) { const m = OPTION.exec(lines[i]); if (m) hits.push({ i, n: Number(m[1]), label: m[2], selected: SELECTED.test(lines[i]) }); }
  let run = [];
  for (let k = 0; k < hits.length; k++) {
    if (hits[k].n !== 1) continue;
    const cand = [hits[k]];
    for (let j = k + 1; j < hits.length; j++) { const prev = cand[cand.length - 1]; if (hits[j].n === prev.n + 1 && hits[j].i - prev.i <= 4) cand.push(hits[j]); else if (hits[j].n === 1) break; else if (hits[j].i - prev.i > 4) break; }
    if (cand.length >= 2) run = cand;
  }
  const shape = (belowFirst) => {
    let q = '';
    const d = [];
    let i = belowFirst - 1;
    while (i >= 0 && !nonEmpty(i)) i--;
    if (i >= 0) { q = lines[i].trim(); for (let j = i - 1; j >= Math.max(0, i - 14) && !tops[j]; j--) if (nonEmpty(j)) d.unshift(lines[j].trim()); }
    return { question: clean(q, MAX_QUESTION), detail: d.map(x => clean(x, 200)).filter(Boolean).join('\n').slice(-MAX_DETAIL) };
  };
  if (run.length) {
    const first = run[0].i;
    const { question, detail } = shape(first);
    const options = run.slice(0, MAX_OPTIONS).map(h => {
      let label = h.label;
      const next = lines[h.i + 1];
      if (next && /^\s{4,}\S/.test(next) && !OPTION.test(next) && h.i + 1 < (run.find(x => x.i > h.i)?.i ?? Infinity)) label += ' ' + next.trim();
      label = clean(label, MAX_LABEL);
      return { n: h.n, key: String(h.n), label, selected: h.selected, ...roleOf(label) };
    });
    return finish('options', question, detail, options);
  }
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 8; i--) {
    if (!nonEmpty(i)) continue; seen++;
    if (YESNO.test(lines[i])) {
      const { detail } = shape(i);
      const options = [{ n: null, key: 'y', label: 'Yes', selected: false, role: 'approve', free: false }, { n: null, key: 'n', label: 'No', selected: false, role: 'decline', free: false }];
      return finish('yesno', clean(lines[i], MAX_QUESTION), detail, options);
    }
  }
  let last = lines.length - 1; while (last >= 0 && !/\p{L}/u.test(lines[last])) last--;
  if (last < 0) return finish('text', '', '', []);
  const { detail } = shape(last);
  return finish('text', clean(lines[last], MAX_QUESTION), detail, []);

  function finish(kind, question, detail, options) {
    const find = pred => options.find(pred);
    const approve = find(o => o.role === 'approve');
    const decline = find(o => o.role === 'decline' && !o.free);
    const free = find(o => o.free && o.role !== 'approve');
    return {
      kind, question, detail, options, id: finger(question, options, kind === 'yesno', detail),
      approve: approve ? approve.n ?? approve.key : null,
      decline: decline ? decline.n ?? decline.key : null,
      free: free ? free.n : null,
      canEsc: kind === 'options',
    };
  }
}


const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9 };
const NUM = '(' + Object.keys(WORDS).join('|') + '|[1-9])';
const OPTION_SAID = new RegExp(`^(?:(?:the )?(?:option|number|choice|opcion|numero|la opcion|la)\\s+)?${NUM}(?:\\s+(?:please|por favor))?$`);
const YES_SAID = /^(yes|yeah|yep|approve|approved|allow|go ahead|do it|si|vale|aprobar|apruebo|adelante)(?:\s+(?:please|por favor))?$/;
const NO_SAID = /^(no|nope|decline|deny|reject|cancel|rechazar|denegar|cancelar)$/;
const plainSpeech = t => String(t ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * What a spoken sentence means for the open question. Whole-sentence matches only: "option two", "two", "yes", "no", "approve", "decline"
 * (English and Spanish) pick a button; anything else is typed to the agent as the user's own words.
 * @returns {{answer?:'option'|'approve'|'decline'|'text', option?:number, text?:string, error?:string}}
 */
export function interpretSpoken(text, prompt) {
  const said = typeof text === 'string' ? text.trim() : '';
  if (!said) return { error: 'Nothing was heard.' };
  const plain = plainSpeech(said);
  if (prompt.kind !== 'text') {
    const m = OPTION_SAID.exec(plain);
    if (m) {
      const n = WORDS[m[1]] ?? Number(m[1]);
      if (prompt.kind === 'options' && prompt.options.some(o => o.n === n)) return { answer: 'option', option: n };
      return { error: prompt.kind === 'yesno' ? 'This is a yes or no question. Say yes or no.' : `There is no option ${n} here. Options: 1 to ${Math.max(0, ...prompt.options.map(o => o.n ?? 0))}.` };
    }
    if (YES_SAID.test(plain)) return prompt.approve === null ? { error: 'There is no plain Yes here. Say an option number.' } : { answer: 'approve' };
    if (NO_SAID.test(plain)) return prompt.decline === null && !prompt.canEsc ? { error: 'There is no No here. Type an answer instead.' } : { answer: 'decline' };
    if (prompt.kind === 'yesno') return { error: 'This is a yes or no question. Say yes or no.' };
    if (prompt.free === null) return { error: 'This question only has fixed choices. Say an option number.' };
  }
  return { answer: 'text', text: said.slice(0, MAX_ANSWER) };
}

export function flagsOf(prompt) {
  const text = [prompt.question, prompt.detail, ...prompt.options.map(o => o.label)].filter(Boolean).join('\n').slice(0, 6000);
  const r = checkSafety(text);
  const kept = { ...r, categories: r.categories.filter(c => !IGNORED.has(c)) };
  return { categories: kept.categories, why: kept.categories.length ? explainSafety(kept).slice(0, 300) : '' };
}

class BlockedError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
export { BlockedError };

const sleepMs = ms => new Promise(r => setTimeout(r, ms));
const errText = e => String(e?.detail ?? e?.message ?? e).slice(0, 200);

/**
 * @param {{ client: {request:(...args: any[]) => any}, getModel: ()=>Record<string, any>, now?: ()=>number, sleep?: (ms:number)=>Promise<void>, settleMs?: number }} o
 */
export function createBlocked({ client, getModel, now = () => Date.now(), sleep = sleepMs, settleMs = 2000 }) {
  let target = null;
  const firstSeen = new Map();
  const blockedPanes = () => {
    const out = [];
    for (const w of getModel()?.workspaces ?? []) for (const t of w.tabs ?? []) for (const p of t.panes ?? []) if (p.agent && p.status === 'blocked') out.push({ p, space: w.label, tab: t.label });
    return out;
  };
  const read = async paneId => {
    const r = await client.request('pane.read', { pane_id: paneId, source: 'visible', lines: READ_LINES });
    return String(r?.read?.text ?? '');
  };
  const card = async ({ p, space, tab }) => {
    if (!firstSeen.has(p.id)) firstSeen.set(p.id, now());
    const since = firstSeen.get(p.id);
    let prompt = null, error = null;
    try { prompt = parsePrompt(await read(p.id)); } catch (e) { error = `Could not read the pane: ${errText(e)}`; }
    const flags = prompt ? flagsOf(prompt) : { categories: [], why: '' };
    return { pane_id: p.id, name: p.name ?? p.agent, agent: p.agent, space: clean(space, 80), tab: clean(tab, 80), since, prompt, flagged: flags.categories, why: flags.why, error };
  };
  return {
    setTarget(t) {
      if (!t) { target = null; return null; }
      if (typeof t.pane_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,40}$/.test(t.pane_id)) throw new BlockedError('bad_params', 'pane_id must be a pane id', { field: 'pane_id' });
      if (typeof t.prompt_id !== 'string' || !/^[0-9a-f]{12}$/.test(t.prompt_id)) throw new BlockedError('bad_params', 'prompt_id must come from the question on the card', { field: 'prompt_id' });
      target = { pane_id: t.pane_id, prompt_id: t.prompt_id, at: now() };
      return { ...target };
    },
    hasTarget() { return !!target && now() - target.at <= TARGET_TTL_MS && blockedPanes().some(x => x.p.id === target.pane_id); },
    async answerSpoken(text) {
      const t = target;
      if (!t || now() - t.at > TARGET_TTL_MS) return { ok: false, note: 'No agent is selected any more. Nothing was sent.' };
      const found = blockedPanes().find(x => x.p.id === t.pane_id);
      if (!found) return { ok: false, note: 'That agent is not waiting any more. Nothing was sent.', name: null };
      const name = found.p.name ?? found.p.agent;
      let prompt;
      try { prompt = parsePrompt(await read(t.pane_id)); } catch (e) { return { ok: false, name, note: `Could not read the pane, so nothing was sent: ${errText(e)}` }; }
      if (prompt.id !== t.prompt_id) return { ok: false, name, note: 'The question changed since you looked at it. Nothing was sent. Read the new one and say it again.' };
      const said = interpretSpoken(text, prompt);
      if (said.error || !said.answer) return { ok: false, name, note: `${said.error ?? 'That was not understood.'} Nothing was sent.` };
      try {
        const r = await this.respond({ pane_id: t.pane_id, prompt_id: prompt.id, answer: said.answer, option: said.option, text: said.text });
        return { ok: true, name, cleared: r.cleared, note: r.note, answer: said.answer === 'text' ? 'your words' : said.answer === 'option' ? `option ${said.option}` : said.answer };
      } catch (e) {
        if (e instanceof BlockedError && e.code === 'confirm_required') return { ok: false, name, note: `${e.message.replace(/ Approve it a second time to send it\.$/, '')} Spoken answers do not approve risky requests: click Approve anyway on the card. Nothing was sent.` };
        return { ok: false, name, note: e instanceof BlockedError ? e.message : `Could not answer: ${errText(e)}` };
      }
    },
    async list() {
      const all = blockedPanes();
      const live = new Set(all.map(x => x.p.id));
      for (const k of [...firstSeen.keys()]) if (!live.has(k)) firstSeen.delete(k);
      const cards = await Promise.all(all.slice(0, MAX_CARDS).map(card));
      return { items: cards.sort((a, b) => a.since - b.since), total: all.length, shown: Math.min(all.length, MAX_CARDS) };
    },
    /**
     * @param {{pane_id:string, prompt_id:string, answer:'approve'|'decline'|'option'|'text', option?:number|string, text?:string, confirmFlagged?:boolean}} req
     * @returns {Promise<{cleared:boolean, sent:string[], note:string}>}
     */
    async respond(req) {
      const found = blockedPanes().find(x => x.p.id === req.pane_id);
      if (!found) throw new BlockedError('wrong_state', 'That agent is not waiting any more. Nothing was sent.');
      let text;
      try { text = await read(req.pane_id); } catch (e) { throw new BlockedError('herdr_error', `Could not read the pane, so nothing was sent: ${errText(e)}`); }
      const prompt = parsePrompt(text);
      if (prompt.id !== req.prompt_id) throw new BlockedError('wrong_state', 'The question changed while you were looking. Nothing was sent. Read the new one and answer again.');
      const flags = flagsOf(prompt);

      let steps, label, declining = false;
      const byKey = k => prompt.options.find(o => String(o.n ?? o.key) === String(k));
      if (req.answer === 'approve') {
        if (prompt.approve === null) throw new BlockedError('bad_params', 'There is no plain "Yes" here. Pick one of the options, or open the pane.', { field: 'answer' });
        steps = [{ keys: [String(prompt.approve)] }]; label = byKey(prompt.approve)?.label ?? 'Yes';
      } else if (req.answer === 'decline') {
        declining = true;
        if (prompt.decline !== null) { steps = [{ keys: [String(prompt.decline)] }]; label = byKey(prompt.decline)?.label ?? 'No'; }
        else if (prompt.canEsc) { steps = [{ keys: ['Escape'], noEnter: true }]; label = 'Escape (cancel)'; }
        else throw new BlockedError('bad_params', 'There is no "No" here. Type an answer, or open the pane.', { field: 'answer' });
      } else if (req.answer === 'option') {
        const o = byKey(req.option);
        if (!o) throw new BlockedError('bad_params', 'That option is not in the question any more.', { field: 'option' });
        declining = o.role === 'decline';
        steps = [{ keys: [String(o.n ?? o.key)] }]; label = o.label;
      } else if (req.answer === 'text') {
        const t = typeof req.text === 'string' ? req.text : '';
        if (!t.trim()) throw new BlockedError('bad_params', 'Type something to send.', { field: 'text' });
        if (t.length > MAX_ANSWER) throw new BlockedError('bad_params', `The answer is too long (at most ${MAX_ANSWER} characters).`, { field: 'text' });
        if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(t.replace(/[\t]/g, ' '))) throw new BlockedError('bad_params', 'The answer has hidden or control characters. Retype it.', { field: 'text' });
        if (prompt.kind === 'options') {
          if (prompt.free === null) throw new BlockedError('bad_params', 'This question only has fixed choices. Pick one, or open the pane to type.', { field: 'text' });
          steps = [{ keys: [String(prompt.free)] }, { text: t }, { keys: ['Enter'] }];
        } else if (prompt.kind === 'yesno') {
          throw new BlockedError('bad_params', 'This is a yes or no question. Use Approve or Decline.', { field: 'text' });
        } else steps = [{ text: t }, { keys: ['Enter'] }];
        label = 'your answer';
      } else throw new BlockedError('bad_params', 'answer must be approve, decline, option or text', { field: 'answer' });

      if (!declining && flags.categories.length && req.confirmFlagged !== true) {
        throw new BlockedError('confirm_required', `This request touches: ${flags.why}. Approve it a second time to send it.`, { flagged: flags.categories });
      }
      const again = blockedPanes().find(x => x.p.id === req.pane_id);
      if (!again) throw new BlockedError('wrong_state', 'That agent stopped waiting just now. Nothing was sent.');

      const sent = [];
      try {
        for (const s of steps) {
          if (s.keys) { await client.request('pane.send_keys', { pane_id: req.pane_id, keys: s.keys }); sent.push(s.keys.join('+')); }
          else { await client.request('pane.send_text', { pane_id: req.pane_id, text: s.text }); sent.push('your text'); }
        }
      } catch (e) { throw new BlockedError('herdr_error', `Sending failed after ${sent.length ? sent.join(', ') : 'nothing'}: ${errText(e)}`); }

      const settle = async () => {
        const end = now() + settleMs;
        for (;;) {
          await sleep(Math.min(250, settleMs));
          if (!blockedPanes().find(x => x.p.id === req.pane_id)) return { cleared: true };
          let pr = null; try { pr = parsePrompt(await read(req.pane_id)); } catch { /* keep waiting */ }
          if (pr && pr.id !== prompt.id) return { cleared: false, prompt: pr };
          if (now() >= end) return { cleared: false, prompt: pr };
        }
      };
      let st = await settle();
      const key = steps[0]?.keys?.[0];
      const lastIsEnter = steps[steps.length - 1]?.keys?.[0] === 'Enter';
      const highlighted = st.prompt && st.prompt.kind === 'options' && st.prompt.options.some(o => o.selected && o.key === key);
      if (!st.cleared && st.prompt && st.prompt.id === prompt.id && !lastIsEnter && highlighted) {
        try { await client.request('pane.send_keys', { pane_id: req.pane_id, keys: ['Enter'] }); sent.push('Enter'); } catch (e) { throw new BlockedError('herdr_error', `Sending Enter failed: ${errText(e)}`); }
        st = await settle();
      }
      if (st.cleared) return { cleared: true, sent, note: `Sent "${label}". The agent is working again.` };
      if (st.prompt && st.prompt.id !== prompt.id) return { cleared: false, sent, note: `Sent "${label}". The agent now asks something else; see the new card.` };
      return { cleared: false, sent, note: `Sent "${label}", but the agent still shows the same question. Open its pane to check.` };
    },
  };
}
