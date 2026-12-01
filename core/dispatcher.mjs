import { resolve, stepsFor, agentsOf } from './resolver.mjs';
import { readLedgerCached, lookup } from './ledger.mjs';
import { cleanFiles } from './attachments.mjs';

const pad = n => String(n).padStart(2, '0');
const clockTime = at => { const d = new Date(at); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const oneLine = s => String(s ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/ {2,}/g, ' ').trim();
const errText = e => (e && (e.message || e.code)) ? String(e.message || e.code).slice(0, 300) : 'Unknown error';
const isIdle = st => st === 'idle' || st === 'done';

export function newLines(beforeText, afterText) {
  const b = String(beforeText ?? '').split('\n'), a = String(afterText ?? '').split('\n');
  const trimEnd = arr => { while (arr.length && !arr[arr.length - 1].trim()) arr.pop(); return arr; };
  trimEnd(b); trimEnd(a);
  let best = 0;
  for (let k = Math.min(b.length, a.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) if (b[b.length - k + i] !== a[i]) { same = false; break; }
    if (same) { best = k; break; }
  }
  return a.slice(best);
}

/**
 * @param {{client?:{request:(...args: any[]) => any}, getModel?:()=>Record<string, any>, commands?:Record<string, any>, clock?:{now():number}, sleep?:(ms:number)=>Promise<void>,
 *   pollMs?:number, seenGraceMs?:number, askWaitMs?:number, doFollowMs?:number, readLines?:number,
 *   secretary?:{target:string}|null, ledgerFile?:string|null, understanding?:boolean}} o
 *   understanding: every prompt goes to the Spaces Orchestrator (secretary.target) inside an envelope that carries the user's words, the destination they fixed (if any) and
 *   the instruction to understand it first; no prompt is ever sent to another agent as the user's raw words. Off by default (tests); the app turns it on.
 */
export function createDispatcher({
  client, getModel, commands, clock = { now: () => Date.now() }, sleep = ms => new Promise(r => setTimeout(r, ms)),
  pollMs = 250, seenGraceMs = 3000, askWaitMs = 5 * 60_000, doFollowMs = 60 * 60_000, readLines = 40, secretary = null, ledgerFile = null, understanding = false,
} = {}) {
  if (!client || typeof client.request !== 'function') throw new Error('createDispatcher needs a herdr client');
  const jobs = new Map();
  let disposed = false;

  const put = (id, patch) => commands.upsert({ id, ...patch });
  const ensureRow = (job) => {
    if (commands.has(job.id)) return;
    commands.upsert({ id: job.id, text: job.text, via: job.cmd.via === 'voice' ? 'voice' : 'typed', kind: job.kind, target: job.target, safety: job.cmd.safety ?? { categories: [], explain: '' }, edited: job.cmd.edited === true, status: 'queued', ...(job.files.length && { files: job.files }) });
  };
  const readTail = async (target) => {
    try { const r = await client.request('agent.read', { target, source: 'recent_unwrapped', lines: readLines }); return String(r?.read?.text ?? ''); } catch { return ''; }
  };
  const getAgent = async (target) => (await client.request('agent.get', { target }))?.agent ?? null;
  // Followers of the same agent share one agent.get per poll interval (a hundred waiting commands do not make a hundred requests a tick).
  const shared = new Map();
  const getAgentShared = (target) => {
    const hit = shared.get(target);
    if (hit && clock.now() - hit.at < pollMs / 2) return hit.p;
    const p = getAgent(target); shared.set(target, { at: clock.now(), p });
    if (shared.size > 500) for (const k of shared.keys()) { shared.delete(k); if (shared.size <= 400) break; }
    return p;
  };
  const routedOf = p => ({ pane_id: p.pane_id, name: p.name ?? '' });

  function finish(job, patch) { job.state = 'finished'; if (patch) put(job.id, patch); }

  async function hold(job, r) {
    job.state = 'held'; job.held = r;
    const note = r.candidates?.length ? `${r.reason} (${r.candidates.map(c => c.name ?? c.pane_id ?? c.tab ?? c.workspace).slice(0, 6).join(', ')})` : r.reason;
    put(job.id, { status: 'needs_ok', reason: note.slice(0, 600), candidates: (r.candidates ?? []).filter(c => typeof c.pane_id === 'string'), steps: stepsFor(r, { at: clockTime(clock.now()) }) });
  }

  async function route(job) {
    const model = getModel?.() ?? { workspaces: [] };
    if (understanding) return viaUnderstanding(job, model);
    const r = resolve(model, { text: job.text, target: job.target });
    if (!r.ok) {
      if (r.kind === 'ambiguous') return hold(job, r);
      if (r.kind === 'undecided' && secretary?.target) return deliverToSecretary(job);
      if (r.kind === 'undecided') return hold(job, { ...r, kind: 'ambiguous', reason: 'No agent is named. Pick one, or type the agent name.', candidates: agentsOf(model).map(x => ({ pane_id: x.p.id, name: x.p.name ?? null, agent: x.p.agent ?? null, workspace: x.w.label ?? x.w.id, tab: x.t.label ?? x.t.id })) });
      return finish(job, { status: 'not_done', reason: r.reason, steps: stepsFor({ ...r }, { at: '' }) });
    }
    job.resolved = r;
    return deliver(job, r.pane.pane_id, { r });
  }


  const nameOf = p => String(p?.name ?? p?.pane_id ?? 'agent').replace(/[\p{Cc}\p{Cf}"]/gu, ' ').slice(0, 60);
  const lab = v => String(v ?? '').replace(/[\p{Cc}\p{Cf}"]/gu, ' ').slice(0, 60);
  function describeDestination(target, model) {
    if (!target || target.scope === 'any') return null;
    const r = resolve(model, { text: '', target });
    const sub = target.scope === 'pane' ? '' : (target.scope === 'tab' ? 'the orchestrator of that tab: ' : 'the orchestrator (lead agent) of that space: ');
    if (r.ok) return { text: `${sub}agent "${nameOf(r.pane)}" (pane ${r.pane.pane_id}) in space "${lab(r.pane.workspace)}", tab "${lab(r.pane.tab)}"`, label: `${nameOf(r.pane)} (${lab(r.pane.workspace)})` };
    if (r.kind === 'ambiguous') {
      const names = (r.candidates ?? []).slice(0, 8).map(c => `"${nameOf(c)}" (pane ${c.pane_id ?? '?'})`).join(', ');
      const where = target.scope === 'tab' ? 'that tab' : 'that space';
      return { text: `${where} only (${lab(r.reason)} Choose its orchestrator among: ${names || 'its agents'}; if you cannot tell, ask the user one short question)`, label: where };
    }
    return { error: `${r.reason ?? 'The destination is not there any more.'} Nothing was sent.` };
  }
  const filesNote = job => (job.files?.length ? ` the user attached ${job.files.length === 1 ? 'a file' : `${job.files.length} files`}. Give ${job.files.length === 1 ? 'this exact path' : 'these exact paths'} to the agent that gets the task, so it can open ${job.files.length === 1 ? 'it' : 'them'}: ${job.files.map(f => JSON.stringify(f.path)).join(', ')}.` : '');
  function buildEnvelope(job, dest) {
    const said = JSON.stringify(String(job.text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ')).slice(0, 9000);
    const where = dest ? ` Destination chosen by the user (fixed, do not change it): ${dest.text}.` : ' No destination was chosen: pick the space, tab and agent yourself, and if more than one fits ask the user one short question.';
    return `[From the user via Command Center #${job.id}. Understand it first; never pass their words on unchanged.] The user said (${job.kind}): ${said}.${filesNote(job)}${where} They dictate, so fix slips and names. Write it as a clear task for the destination and send it with herdr agent prompt (a question about status: read the agent and answer, send nothing). Reply in at most three lines: what you understood, where you sent it (space \u203a tab \u203a agent), and its status.`;
  }
  async function viaUnderstanding(job, model) {
    if (!secretary?.target) return finish(job, { status: 'not_done', reason: 'No Spaces Orchestrator is set, so nothing was sent. Every prompt goes through it.', steps: stepsFor({ ok: false, kind: 'missing', reason: 'No Spaces Orchestrator', stop: 'secretary' }, { at: '' }) });
    const dest = describeDestination(job.target, model);
    if (dest?.error) return finish(job, { status: 'not_done', reason: dest.error, steps: stepsFor({ ok: false, kind: 'missing', reason: 'Destination gone', stop: 'space' }, { at: '' }) });
    job.viaSecretary = true; job.destination = dest?.text ?? null;
    return deliver(job, secretary.target, { secretary: true, envelope: buildEnvelope(job, dest), note: dest ? `Understands it, sends to ${dest.label}` : 'Understands it, decides where' });
  }

  async function deliverToSecretary(job) {
    const target = secretary.target;
    job.viaSecretary = true;
    return deliver(job, target, { secretary: true });
  }

  async function deliver(job, target, { r = null, secretary: viaSec = false, envelope = null, note = 'Spaces Orchestrator decides' } = {}) {
    const at = clockTime(clock.now());
    let info;
    try { info = await getAgent(target); } catch (e) { return finish(job, { status: 'not_done', reason: understanding && viaSec ? `Could not reach the Spaces Orchestrator, so nothing was sent: ${errText(e)}` : `Could not reach the agent: ${errText(e)}`, steps: stepsFor({ ok: false, kind: 'missing', reason: 'Agent not reachable', stop: 'agent', bypassed: r?.bypassed }, { at }) }); }
    if (!info) return finish(job, { status: 'not_done', reason: understanding && viaSec ? 'The Spaces Orchestrator is not there, so nothing was sent.' : 'That agent is not there any more.', steps: stepsFor({ ok: false, kind: 'missing', reason: 'Agent gone', stop: 'agent', bypassed: r?.bypassed }, { at }) });
    const name = info.name ?? info.pane_id ?? target;
    const routedTo = routedOf(info);
    if (info.agent_status === 'blocked') return blockedStop(job, name, r, at, routedTo);

    const before = await readTail(target);
    const sentText = envelope ?? ((viaSec ? `[From the user via Command Center #${job.id}] ${job.text}` : job.text) + filesNote(job));
    const secretaryStep = viaSec ? { key: 'secretary', state: 'now', note: String(note).slice(0, 110) } : null;
    const baseSteps = r ? stepsFor(r, { at, phase: 'routing' }) : [{ key: 'secretary', state: 'now', note: String(note).slice(0, 110) }, ...['space', 'tab', 'orchestrator', 'agent'].map(key => ({ key, state: 'todo', note: '' }))];
    put(job.id, { status: 'seen', reason: null, routedTo: viaSec ? null : routedTo, steps: baseSteps });
    if (job.aborted) return finish(job, { status: 'not_done', reason: 'Cancelled before it was sent.' });

    try {
      await client.request('agent.prompt', { target, text: sentText });
    } catch (e) {
      if (e?.code === 'agent_blocked') return blockedStop(job, name, r, at, routedTo);
      return finish(job, { status: 'not_done', reason: `Could not send: ${errText(e)}`, steps: stepsFor({ ok: false, kind: 'missing', reason: 'Not sent', stop: 'agent', bypassed: r?.bypassed }, { at }) });
    }
    const sentAt = clockTime(clock.now());
    job.sentOnce = true;
    job.state = 'following'; job.busyAtSend = info.agent_status === 'working'; job.target_ = target; job.name = name; job.before = before; job.sentText = sentText; job.sentAt = clock.now();
    put(job.id, { status: 'sent', routedTo: viaSec ? null : routedTo, steps: secretaryStep ? [secretaryStep, ...baseSteps.slice(1)] : (r ? stepsFor(r, { at: sentAt, phase: 'sent' }).map(s => (s.key === 'agent' || s.key === 'orchestrator') && s.state === 'now' ? { ...s, note: `${name}, sent ${sentAt}` } : s) : baseSteps) });
    job.follow = follow(job, r).catch(() => { /* a follow error must not reach the caller; the row keeps its last state */ });
    return null;
  }

  function blockedStop(job, name, r, at, routedTo) {
    const reason = `${name} is blocked and waiting for input. Nothing was sent. Open the pane to answer it.`;
    const steps = r ? stepsFor(r, { at, phase: 'stop' }).map(s => (s.state === 'stop' ? { ...s, note: 'Blocked, needs you' } : s)) : stepsFor({ ok: false, kind: 'missing', reason: 'Blocked, needs you', stop: 'agent' }, { at });
    return finish(job, { status: 'not_done', reason, routedTo: job.viaSecretary ? null : routedTo, steps });
  }

  async function follow(job, r) {
    const target = job.target_;
    const limit = job.kind === 'ask' ? askWaitMs : doFollowMs;
    const deadline = clock.now() + limit;
    let sawWorking = false, last = null, firstIdleAt = null, blockedShown = false;
    let idleSeen = !job.busyAtSend;
    const stepsAt = (phase, note) => {
      const at = clockTime(clock.now());
      const base = r ? stepsFor(r, { at, phase }) : null;
      if (!base) return undefined;
      return base.map(s => ((s.key === 'agent' || s.key === 'orchestrator') && ['now', 'done', 'stop'].includes(s.state) ? { ...s, note: note ?? s.note } : s));
    };
    const replaced = () => jobs.get(job.id) !== job;          // a re-route took the row over: this follower must not write to it any more
    while (!disposed && !job.aborted && !replaced() && clock.now() < deadline) {
      await sleep(pollMs);
      if (disposed || job.aborted || replaced()) break;
      if (ledgerFile && job.viaSecretary && !job.ledgerSeen) {
        const hit = lookup(readLedgerCached(ledgerFile), job.id, getModel?.());
        if (hit && hit.pane_id) {
          job.ledgerSeen = true;
          const at = clockTime(clock.now());
          const who = hit.name ?? hit.pane_id;
          const via = hit.chain.length ? hit.chain.join(' > ') : '';
          put(job.id, { routedTo: { pane_id: hit.pane_id, name: hit.name ?? '' }, steps: [
            { key: 'secretary', state: 'done', note: `Routed, ${at}` }, { key: 'space', state: 'done', note: '' }, { key: 'tab', state: 'done', note: '' },
            { key: 'orchestrator', state: 'bypassed', note: via }, { key: 'agent', state: 'now', note: who }] });
        }
      }
      let info;
      try { info = await getAgentShared(target); } catch (e) {
        if (e?.code === 'agent_not_found' || e?.code === 'pane_not_found' || /not found/i.test(e?.message ?? '')) { put(job.id, { status: 'not_done', reason: 'The agent went away before it answered.' }); job.state = 'finished'; return; }
        continue;
      }
      if (!info) { put(job.id, { status: 'not_done', reason: 'The agent went away before it answered.' }); job.state = 'finished'; return; }
      const st = info.agent_status;
      if (st === 'blocked') {
        if (!blockedShown) { blockedShown = true; put(job.id, { status: 'not_done', reason: `${job.name} stopped and is waiting for input. Open the pane to answer it.`, steps: stepsAt('stop', 'Blocked, needs you') }); }
        continue;
      }
      if (blockedShown) { blockedShown = false; put(job.id, { status: 'sent', reason: null, steps: stepsAt('sent', `${job.name}, working`) }); }
      if (st === 'working') {
        if (idleSeen && !sawWorking) { sawWorking = true; put(job.id, { steps: stepsAt('sent', `${job.name}, working`) }); }
        firstIdleAt = null; continue;
      }
      if (!isIdle(st)) continue;
      const tail = await readTail(target);
      const fresh = newLines(job.before, tail);
      const reply = replyOf(fresh, job.sentText);
      const ownEcho = lastEcho(fresh, job.sentText) >= 0;
      if (!idleSeen) { idleSeen = true; if (!ownEcho) { last = tail; continue; } }
      if (sawWorking || (reply && tail === last && (!job.busyAtSend || ownEcho))) {
        const at = clockTime(clock.now());
        put(job.id, { status: 'done', reason: null, reply: reply ?? null, steps: stepsAt('done', `${job.name}, answered ${at}`) });
        job.state = 'finished'; return;
      }
      last = tail;
      firstIdleAt ??= clock.now();
      if (!reply && clock.now() - firstIdleAt >= seenGraceMs) {
        put(job.id, { steps: stepsAt('sent', `${job.name}, sent, no reply seen`) });
        job.state = 'finished'; return;
      }
    }
    if (replaced()) { job.state = 'finished'; return; }
    if (job.aborted) { put(job.id, { steps: stepsAt('sent', `${job.name}, stopped waiting`) }); job.state = 'finished'; return; }
    if (!disposed) put(job.id, { steps: stepsAt('sent', `${job.name}, still working`) });
    job.state = 'finished';
  }

  const echoOf = (line, sentText) => {
    const want = oneLine(sentText).slice(0, 200); if (!want) return false;
    const got = oneLine(line).replace(/^[^\p{L}\p{N}]{1,6}/u, '').trim();
    return got === want || (want.length >= 200 && got.startsWith(want));
  };
  function lastEcho(lines, sentText) { for (let i = lines.length - 1; i >= 0; i--) if (echoOf(lines[i], sentText)) return i; return -1; }
  function replyOf(lines, sentText) {
    let out = [...lines];
    const e = lastEcho(out, sentText);
    if (e >= 0) out = out.slice(e + 1);
    while (out.length && !out[0].trim()) out.shift();
    const text = out.join('\n').trim();
    return text || null;
  }

  async function reroute(oldJob, row, paneId) {
    oldJob.aborted = true;
    const next = { id: oldJob.id, cmd: oldJob.cmd, kind: oldJob.kind, text: oldJob.text, target: { scope: 'pane', pane_id: paneId }, files: oldJob.files, state: 'new', aborted: false, follow: null, chosen: paneId, rerouted: true };
    jobs.set(next.id, next);
    if (row.rating == null) put(next.id, { rating: 'wrong' });
    await route(next);
    return true;
  }

  const api = {
    async send(cmd) {
      if (disposed || !cmd || !Number.isInteger(cmd.id) || cmd.id <= 0) return false;
      if (jobs.has(cmd.id)) return false;
      const row = commands.get(cmd.id);
      const kind = ['do', 'ask', 'remember'].includes(cmd.kind) ? cmd.kind : (row?.kind ?? 'do');
      const job = { id: cmd.id, cmd, kind, text: oneLine(cmd.text ?? row?.text ?? ''), target: cmd.target ?? row?.target ?? { scope: 'any' }, files: cleanFiles(cmd.files), state: 'new', aborted: false, follow: null };
      jobs.set(job.id, job);
      if (jobs.size > 1000) for (const [k, j] of jobs) { if (j.state === 'finished' || (j.state === 'held' && !commands.has(k))) { jobs.delete(k); if (jobs.size <= 800) break; } }
      ensureRow(job);
      if (job.files.length) put(job.id, { files: job.files });
      if (job.target?.scope && job.target.scope !== 'any' && commands.get(job.id)?.target?.scope === 'any') put(job.id, { target: job.target });
      if (!job.text) { finish(job, { status: 'not_done', reason: 'There was no text to send.' }); return true; }
      if (kind === 'remember') { finish(job, { status: 'todo', reason: null, steps: [], kind: 'remember' }); return true; }
      try { await route(job); } catch (e) { finish(job, { status: 'not_done', reason: `Could not route it: ${errText(e)}` }); }
      return true;
    },
    approve(id) {
      const job = jobs.get(id);
      if (!job || job.state !== 'held') return false;
      job.state = 'new';
      const p = route(job).catch(e => finish(job, { status: 'not_done', reason: `Could not route it: ${errText(e)}` }));
      job.retry = p;
      return true;
    },
    candidates(id) {
      const job = jobs.get(id);
      if (!job || job.state !== 'held') return null;
      return (job.held?.candidates ?? []).filter(c => typeof c.pane_id === 'string').map(c => ({ pane_id: c.pane_id, name: c.name ?? null }));
    },
    async choose(id, paneId) {
      const job = jobs.get(id);
      if (!job || typeof paneId !== 'string') return false;
      if (job.chosen === paneId) return true;
      if (job.state === 'held') {
        const ok = (job.held?.candidates ?? []).some(c => c.pane_id === paneId);
        if (!ok) return false;
        job.state = 'new'; job.chosen = paneId; job.target = { scope: 'pane', pane_id: paneId };
        await route(job);
        return true;
      }
      const row = commands.get(id);
      if (!row || !['sent', 'done', 'not_done'].includes(row.status) || job.kind === 'remember') return false;
      if (job.cancelled || !job.sentOnce) return false;                          // cancelled, refused or never sent: a late pick must not type it into an agent
      if (row.routedTo?.pane_id === paneId) return true;
      if (!agentsOf(getModel?.() ?? {}).some(x => x.p.id === paneId)) return false;
      return reroute(job, row, paneId);
    },
    cancel(id) {
      const job = jobs.get(id);
      if (!job) return false;
      job.aborted = true; if (!job.sentOnce) job.cancelled = true;
      if (job.state === 'held' || job.state === 'new') { finish(job, { status: 'not_done', reason: 'Cancelled before it was sent.', steps: commands.get(id)?.steps?.map((s, i) => (i === 0 ? { ...s, state: 'stop', note: 'Cancelled' } : s)) }); }
      return true;
    },
    owns(id) { return jobs.has(id); },
    async idle() { for (let i = 0; i < 50; i++) { await Promise.all([...jobs.values()].map(j => Promise.all([j.follow, j.retry]))); if (![...jobs.values()].some(j => j.state === 'following' || j.state === 'new')) return; } },
    jobCount: () => jobs.size,
    dispose() { disposed = true; for (const j of jobs.values()) j.aborted = true; },
  };
  api.router = { approve: id => api.approve(id), cancel: id => api.cancel(id), owns: id => api.owns(id), candidates: id => api.candidates(id), choose: (id, paneId) => api.choose(id, paneId) };
  return api;
}
