import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export class HerdrError extends Error {
  constructor(method, code, message) {
    super(`${method}: ${code}: ${message}`);
    this.name = 'HerdrError';
    this.method = method;
    this.code = code;
    this.detail = message;
  }
}

/**
 * Resolve the socket path. Order: explicit socket, session name, HERDR_SOCKET_PATH, HERDR_SESSION, default.
 * @param {{socket?:string, session?:string, env?:NodeJS.ProcessEnv, home?:string}} [o]
 */
export function socketPath({ socket, session, env = process.env, home = os.homedir() } = {}) {
  if (socket) return socket;
  const base = env.HERDR_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'herdr');
  if (session && session !== 'default') return path.join(base, 'sessions', session, 'herdr.sock');
  if (session === 'default') return path.join(base, 'herdr.sock');
  if (env.HERDR_SOCKET_PATH) return env.HERDR_SOCKET_PATH;
  if (env.HERDR_SESSION && env.HERDR_SESSION !== 'default') return path.join(base, 'sessions', env.HERDR_SESSION, 'herdr.sock');
  return path.join(base, 'herdr.sock');
}

let counter = 0;
const nextId = () => `cc_${process.pid}_${++counter}`;
const MAX_LINE = 16 * 1024 * 1024;

function lineReader(sock, onLine, onProblem) {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', chunk => {
    buf += chunk;
    if (buf.length > MAX_LINE) { onProblem(new HerdrError('read', 'too_large', 'response line too large')); sock.destroy(); return; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) onLine(line);
    }
  });
}

export class HerdrClient {
  /** @param {{socket?:string, session?:string, timeoutMs?:number}} opts */
  constructor(opts = {}) {
    this.path = socketPath(opts);
    this.timeoutMs = opts.timeoutMs ?? 5000;
  }

  request(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId();
      const sock = net.createConnection(this.path);
      let settled = false;
      const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); sock.destroy(); fn(v); };
      const timer = timeoutMs > 0 ? setTimeout(() => done(reject, new HerdrError(method, 'timeout', `no reply in ${timeoutMs} ms`)), timeoutMs) : null;
      sock.on('connect', () => sock.write(JSON.stringify({ id, method, params }) + '\n'));
      sock.on('error', (/** @type {NodeJS.ErrnoException} */ e) => done(reject, new HerdrError(method, 'connect_failed', e.code ? `${e.code} ${this.path}` : e.message)));
      sock.on('close', () => done(reject, new HerdrError(method, 'closed', 'herdr closed the connection before replying')));
      lineReader(sock, line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return done(reject, new HerdrError(method, 'bad_json', line.slice(0, 120))); }
        if (msg.id !== id && msg.id !== '') return;
        if (msg.error) return done(reject, new HerdrError(method, msg.error.code, msg.error.message));
        done(resolve, msg.result);
      }, e => done(reject, e));
    });
  }

  ping() { return this.request('ping'); }
  snapshot() { return this.request('session.snapshot').then(r => r.snapshot ?? r); }

  /**
   * Open a long-lived subscription.
   * @param {Record<string, any>[]} subscriptions e.g. [{type:'pane.agent_status_changed'}]
   * @param {{onEvent:(ev:Record<string, any>)=>void, onClose?:(err?:HerdrError)=>void, timeoutMs?:number}} h
   * Resolves with {ack, close()} once herdr acknowledges. Later lines go to onEvent.
   * `events_lost` errors arrive via onClose(err) with err.code === 'events_lost'.
   */
  subscribe(subscriptions, { onEvent, onClose = () => {}, timeoutMs = this.timeoutMs }) {
    return new Promise((resolve, reject) => {
      const id = nextId();
      const sock = net.createConnection(this.path);
      let acked = false, closed = false;
      const finish = err => { if (closed) return; closed = true; clearTimeout(timer); sock.destroy(); if (acked) onClose(err); else reject(err ?? new HerdrError('events.subscribe', 'closed', 'closed before ack')); };
      const timer = setTimeout(() => finish(new HerdrError('events.subscribe', 'timeout', 'no ack')), timeoutMs);
      sock.on('connect', () => sock.write(JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions } }) + '\n'));
      sock.on('error', (/** @type {NodeJS.ErrnoException} */ e) => finish(new HerdrError('events.subscribe', 'connect_failed', e.code ? `${e.code} ${this.path}` : e.message)));
      sock.on('close', () => finish());
      lineReader(sock, line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return finish(new HerdrError('events.subscribe', 'bad_json', line.slice(0, 120))); }
        if (msg.error) return finish(new HerdrError('events.subscribe', msg.error.code, msg.error.message));
        if (!acked) { acked = true; clearTimeout(timer); resolve({ ack: msg.result, close: () => finish() }); return; }
        try { onEvent(msg); } catch { /* handler errors must not kill the stream */ }
      }, e => finish(e));
    });
  }
}
