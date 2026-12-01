import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 47650;
export const LIMITS = Object.freeze({ body: 16 * 1024, text: 2000, perSecond: 5, streamsPerDevice: 4, commands: 50 });
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/;
const COOKIE = 'cc_phone';
/** @type {Record<string, [number, string]>} */
const WHY = {
  rate: [429, 'Too many tries. Wait a minute.'],
  no_code: [409, 'There is no pairing code right now. Make a new one in the Command Center on the Mac.'],
  wrong: [403, 'That code is not right.'],
  full: [409, 'Too many phones are paired. Remove one in the Command Center on the Mac.'],
};

/** @param {unknown} v */
const str = (v, n = 80) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, n) : '');

/** @param {Record<string, any>|null|undefined} model the app's board model @returns the part of it a phone screen shows */
export function boardOf(model) {
  const spaces = [];
  for (const w of Array.isArray(model?.workspaces) ? model.workspaces : []) {
    const tabs = [];
    for (const t of Array.isArray(w?.tabs) ? w.tabs : []) {
      const agents = [];
      for (const p of Array.isArray(t?.panes) ? t.panes : []) { if (p?.agent) agents.push({ name: str(p.name) || str(p.agent), status: str(p.status, 20) || 'unknown' }); }
      tabs.push({ label: str(t?.label), agents });
    }
    spaces.push({ label: str(w?.label), status: str(w?.status, 20) || 'unknown', tabs });
  }
  return { spaces: spaces.slice(0, 60) };
}

/** @param {Record<string, any>} c a row of the command log @returns the part of it a phone screen shows */
export function rowOf(c) {
  return {
    id: c.id, text: str(c.text, 8000), status: str(c.status, 20), kind: str(c.kind, 20), via: str(c.via, 10),
    reason: c.reason ? str(c.reason, 600) : null, reply: typeof c.reply === 'string' ? c.reply.slice(0, 4000) : null,
    to: c.routedTo?.name ? str(c.routedTo.name) : null, at: Number.isFinite(c.createdAt) ? c.createdAt : 0,
    why: c.status === 'needs_ok' ? str(c.safety?.explain, 400) : '',
  };
}

/** @param {string|undefined} header */
function cookieOf(header) {
  if (typeof header !== 'string' || header.length > 4096) return '';
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim(); }
  return '';
}

/**
 * The phone door: a small server for the phone page. It listens on this Mac only; `tailscale serve` is what a phone reaches it through.
 * It can send a command and read the board and the command log. It cannot approve a held command, run an action or read a file.
 * @param {{
 *   devices: Record<string, any>, port?: number, uiDir?: string, hosts?: () => string[], heartbeatMs?: number, now?: () => number,
 *   getModel: () => Record<string, any>|null|undefined, onBoard?: (fn: () => void) => (() => void),
 *   commands: {list: (n: number) => Record<string, any>[], subscribe: (fn: (...a: any[]) => void) => (() => void)},
 *   submit: (text: string) => {ok: true}|{ok: false, message: string},
 * }} o
 *   hosts: the names the phone may use for this Mac (its Tailscale name). A request for any other name is refused.
 *   submit: hands the text to the same route a typed command takes on the Mac.
 */
export async function createPhoneGate({ devices, port = DEFAULT_PORT, uiDir = UI_DIR, hosts = () => [], heartbeatMs = 20000, now = () => Date.now(), getModel, onBoard, commands, submit }) {
  /** @type {Set<{res: http.ServerResponse, device: string}>} */
  const streams = new Set();
  /** @type {Map<string, number[]>} */
  const hits = new Map();
  let bound = 0;

  /** @param {string} name @param {unknown} obj */
  const frame = (name, obj) => `event: ${name}\ndata: ${JSON.stringify(obj)}\n\n`;
  const boardFrame = () => frame('board', boardOf(getModel()));
  const commandsFrame = () => frame('commands', { commands: commands.list(LIMITS.commands).map(rowOf) });
  /** @param {string} text */
  const push = text => { for (const s of streams) { try { s.res.write(text); } catch { /* the stream is closing */ } } };
  /** @type {ReturnType<typeof setTimeout>|null} */
  let boardTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let commandsTimer = null;
  const boardSoon = () => { boardTimer ??= setTimeout(() => { boardTimer = null; push(boardFrame()); }, 250); };
  const commandsSoon = () => { commandsTimer ??= setTimeout(() => { commandsTimer = null; push(commandsFrame()); }, 150); };
  const offBoard = onBoard?.(boardSoon);
  const offCommands = commands.subscribe(commandsSoon);
  const offDevices = devices.subscribe(() => {
    const alive = new Set(devices.list().map((/** @type {{id: string}} */ d) => d.id));
    for (const s of [...streams]) { if (!alive.has(s.device)) { streams.delete(s); s.res.end(); } }
  });
  const beat = setInterval(() => push(': keep\n\n'), heartbeatMs);
  beat.unref?.();

  /** @param {string} host */
  const loopback = host => host === `127.0.0.1:${bound}` || host === `localhost:${bound}`;
  /** @param {string} host */
  const hostOk = host => loopback(host) || (HOST_RE.test(host) && hosts().includes(host));
  /** @param {string} key */
  const rateOk = key => {
    const t = now(), list = (hits.get(key) ?? []).filter(x => x > t - 1000);
    if (list.length >= LIMITS.perSecond) { hits.set(key, list); return false; }
    list.push(t); hits.set(key, list);
    if (hits.size > 200) hits.clear();
    return true;
  };

  const server = http.createServer((req, res) => {
    const base = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' };
    /** @param {number} status @param {unknown} obj @param {Record<string, string>} [extra] */
    const json = (status, obj, extra = {}) => { res.writeHead(status, { ...base, 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(JSON.stringify(obj)); };
    /** @param {number} status @param {string} code @param {string} message */
    const refuse = (status, code, message) => { req.resume(); json(status, { ok: false, error: { code, message } }); };

    const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : '';
    if (!hostOk(host)) return refuse(403, 'bad_host', 'This address is not one the Command Center answers on.');
    const origin = `${loopback(host) ? 'http' : 'https'}://${host}`;
    let url;
    try { url = new URL(req.url ?? '/', origin); } catch { return refuse(400, 'bad_request', 'Bad address.'); }
    const viaTailscale = !loopback(host);
    const header = req.headers['tailscale-user-login'];
    const login = viaTailscale && typeof header === 'string' && /^[^\s]+@[^\s]+$/.test(header) && header.length <= 254 ? header.toLowerCase() : '';
    if (viaTailscale && !login) return refuse(403, 'no_identity', 'This request did not come through Tailscale from a signed-in device.');
    const held = devices.check(cookieOf(req.headers.cookie));
    const device = held && (!viaTailscale || held.login === login) ? held : null;
    const cookie = (/** @type {string} */ value, /** @type {number} */ age) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${loopback(host) ? '' : '; Secure'}`;

    if (req.method === 'GET' || req.method === 'HEAD') {
      const file = FILES.get(url.pathname);
      if (file) {
        let body;
        try { body = fs.readFileSync(path.join(uiDir, file[0])); } catch { return refuse(500, 'internal', 'The phone page is missing from this build.'); }
        res.writeHead(200, { ...base, 'Content-Type': file[1] });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      if (url.pathname === '/api/session') return json(200, { ok: true, paired: !!device, name: device?.name ?? null });
      if (!device) return refuse(401, 'unauthorized', 'This phone is not paired.');
      if (url.pathname === '/api/board') return json(200, { ok: true, ...boardOf(getModel()) });
      if (url.pathname === '/api/commands') return json(200, { ok: true, commands: commands.list(LIMITS.commands).map(rowOf) });
      if (url.pathname === '/events') {
        if (req.headers.origin && req.headers.origin !== origin) return refuse(403, 'bad_origin', 'This page did not come from the Command Center.');
        if ([...streams].filter(s => s.device === device.id).length >= LIMITS.streamsPerDevice) return refuse(429, 'rate_limited', 'Too many open pages on this phone.');
        res.writeHead(200, { ...base, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
        res.write(boardFrame() + commandsFrame());
        const s = { res, device: device.id };
        streams.add(s);
        req.on('close', () => streams.delete(s));
        return undefined;
      }
      return refuse(404, 'not_found', 'Nothing here.');
    }

    if (req.method !== 'POST') return refuse(405, 'bad_method', 'Not allowed.');
    if (req.headers.origin !== origin) return refuse(403, 'bad_origin', 'This page did not come from the Command Center.');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return refuse(403, 'bad_origin', 'This request came from another site.');
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return refuse(415, 'bad_content_type', 'Send JSON.');
    if (!rateOk(device?.id ?? 'pairing')) return refuse(429, 'rate_limited', 'Too many requests. Wait a moment.');
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0, over = false;
    req.on('data', d => { size += d.length; if (size > LIMITS.body) over = true; else chunks.push(d); });
    req.on('error', () => {});
    req.on('end', () => {
      if (over) return json(413, { ok: false, error: { code: 'too_large', message: 'That is too long.' } });
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { ok: false, error: { code: 'bad_request', message: 'Send a JSON object.' } });
      try {
        if (url.pathname === '/api/pair') {
          const r = devices.pair(body.code, body.name, login);
          if (!r.ok) { const [status, message] = WHY[r.why]; return json(status, { ok: false, error: { code: r.why, message } }); }
          return json(200, { ok: true, name: r.name }, { 'Set-Cookie': cookie(r.key, 31536000) });
        }
        if (!device) return json(401, { ok: false, error: { code: 'unauthorized', message: 'This phone is not paired.' } });
        if (url.pathname === '/api/command') {
          const text = typeof body.text === 'string' ? body.text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
          if (!text) return json(400, { ok: false, error: { code: 'bad_params', message: 'Say or type a command first.' } });
          if (text.length > LIMITS.text) return json(413, { ok: false, error: { code: 'too_large', message: `A command can be at most ${LIMITS.text} characters.` } });
          const r = submit(text);
          if (!r.ok) return json(409, { ok: false, error: { code: 'wrong_state', message: str('message' in r ? r.message : '', 200) || 'The Command Center could not take that right now.' } });
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/forget') {
          devices.revoke(device.id);
          return json(200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
        }
        return json(404, { ok: false, error: { code: 'not_found', message: 'Nothing here.' } });
      } catch {
        return json(500, { ok: false, error: { code: 'internal', message: 'Something went wrong in the Command Center.' } });
      }
    });
    return undefined;
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.maxHeadersCount = 60;

  await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '127.0.0.1', () => ok(undefined)); });
  const addr = server.address();
  bound = addr && typeof addr === 'object' ? addr.port : port;

  return {
    port: bound,
    url: `http://127.0.0.1:${bound}/`,
    streams: () => streams.size,
    async close() {
      clearInterval(beat);
      if (boardTimer) clearTimeout(boardTimer);
      if (commandsTimer) clearTimeout(commandsTimer);
      offBoard?.(); offCommands(); offDevices();
      for (const s of streams) s.res.end();
      streams.clear();
      server.closeAllConnections?.();
      await new Promise(ok => server.close(() => ok(undefined)));
    },
  };
}
