export const DEFAULTS = Object.freeze({ commands: true, blocked: true, finished: false, problems: true });
export const GROUPS = Object.freeze(Object.keys(DEFAULTS));

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function cleanSettings(v, base = DEFAULTS) {
  const out = { ...base };
  if (v && typeof v === 'object') for (const k of GROUPS) if (typeof v[k] === 'boolean') out[k] = v[k];
  return out;
}

/** @param {{ send?: (n:{title:string, body:string, tag:string}) => void, settings?: () => Record<string, any>, now?: () => number, minGapMs?: number, maxBatch?: number }} o */
export function createNotifier({ send, settings = () => DEFAULTS, now = Date.now, minGapMs = 4000, maxBatch = 3 } = {}) {
  const lastSent = new Map();
  const seenCmd = new Map();
  const panes = new Map();
  let baseline = false, wasConnected = null, voiceProblem = false;

  const on = g => { try { return cleanSettings(settings())[g] === true; } catch { return false; } };
  function emit(group, tag, title, body) {
    if (!on(group)) return false;
    const t = now();
    if (t - (lastSent.get(tag) ?? -Infinity) < minGapMs) return false;
    lastSent.set(tag, t);
    for (const [k, at] of lastSent) if (t - at > 10 * minGapMs) lastSent.delete(k);
    try { send({ title: clip(title, 80), body: clip(body, 180), tag }); } catch { /* showing a notification must never break the app */ }
    return true;
  }

  return {
    command(ev) {
      if (!ev || ev.type !== 'upsert' || !ev.command) return;
      const c = ev.command;
      if (seenCmd.get(c.id) === c.status) return;
      seenCmd.set(c.id, c.status);
      if (seenCmd.size > 500) seenCmd.delete(seenCmd.keys().next().value);
      if (c.status === 'needs_ok') emit('commands', `cmd:${c.id}:ok`, 'Needs your OK', `${clip(c.text, 100)}${c.reason ? ' — ' + clip(c.reason, 70) : ''}`);
      else if (c.status === 'done') emit('commands', `cmd:${c.id}:done`, 'Done', `${clip(c.text, 80)}${c.reply ? ' — ' + clip(c.reply, 90) : ''}`);
      else if (c.status === 'not_done') emit('commands', `cmd:${c.id}:nd`, 'Not done', `${clip(c.text, 80)}${c.reason ? ' — ' + clip(c.reason, 90) : ''}`);
    },

    model(model) {
      const blocked = [], finished = [], seen = new Set();
      for (const ws of model?.workspaces ?? []) for (const tab of ws.tabs ?? []) for (const p of tab.panes ?? []) {
        if (!p.agent) continue;
        seen.add(p.id);
        const prev = panes.get(p.id), cur = p.status;
        panes.set(p.id, cur);
        if (!baseline || prev === cur) continue;
        const where = `${ws.label ?? ws.id} › ${tab.label ?? tab.id}`;
        const name = p.name || p.agent;
        if (cur === 'blocked') blocked.push({ name, where });
        else if (cur === 'done' && (prev === 'working' || prev === 'blocked')) finished.push({ name, where });
      }
      for (const id of [...panes.keys()]) if (!seen.has(id)) panes.delete(id);
      const first = !baseline; baseline = true;
      if (first) return;
      const batch = (group, list, one, many, tag) => {
        if (!list.length) return;
        if (list.length <= maxBatch) for (const a of list) emit(group, `${tag}:${a.name}:${a.where}`, one(a), a.where);
        else emit(group, `${tag}:many`, many(list.length), list.slice(0, 4).map(a => a.name).join(', ') + ', and more');
      };
      batch('blocked', blocked, a => `${a.name} is waiting for you`, n => `${n} agents are waiting for you`, 'blocked');
      batch('finished', finished, a => `${a.name} finished`, n => `${n} agents finished`, 'finished');
    },

    connection(st) {
      const c = !!(st && st.connected);
      const was = wasConnected; wasConnected = c;
      if (was === null || was === c) return;
      if (c) emit('problems', 'conn:up', 'herdr is back', 'The board is live again.');
      else emit('problems', 'conn:down', 'herdr is not answering', 'The board will fill in by itself when it is back.');
    },

    voice(ev) {
      if (!ev) return;
      if (ev.type === 'state' && ev.state) {
        const s = ev.state.state;
        if (s === 'blocked' && !voiceProblem) { voiceProblem = true; emit('problems', 'voice:blocked', 'Microphone is blocked', 'Open Command Center and press "Allow microphone and speech".'); }
        else if (s === 'error' && !voiceProblem) { voiceProblem = true; emit('problems', 'voice:error', 'The microphone stopped', clip(ev.state.error?.message, 120) || 'Try again.'); }
        else if (s !== 'blocked' && s !== 'error') voiceProblem = false;
      } else if (ev.type === 'permission' && ev.auth && ev.auth.speech === 'authorized' && ev.auth.microphone === 'authorized') {
        emit('problems', 'voice:ready', 'Microphone is ready', 'Press Option+Space and speak.');
      }
    },

    test() { try { send({ title: 'Command Center', body: 'Notifications work. This is a test.', tag: 'test' }); return true; } catch { return false; } },
  };
}
