// Safety rail for tests that change herdr (Phase 2 onwards): a client wrapper that refuses to touch any workspace, tab, pane or agent
// the test itself did not create. The refusal happens before anything is sent to the socket.
// Also: assertIsolatedSocket() refuses any socket path outside a throwaway scratch dir (never the live ~/.config/herdr).
import path from 'node:path';

export class GuardError extends Error { constructor(msg) { super(msg); this.name = 'GuardError'; } }

const ID = /^w\d+(?::(?:t|p)\d+)?$/;
const ID_KEYS = ['workspace_id', 'tab_id', 'pane_id', 'target_pane_id', 'source_pane_id', 'target_tab_id', 'target_workspace_id', 'after_workspace_id', 'before_workspace_id'];
// Methods that only look. Everything else must name only owned things.
const READ = /^(ping|session\.snapshot|events\.(subscribe|wait)|(workspace|tab|pane|agent|worktree|layout)\.(list|get|read|current|layout|process_info|neighbor|edges|export|explain)|server\.agent_manifests|integration\.list)$/;
// Methods whose reply names new things that then become owned.
const CREATES = /^(workspace\.create|tab\.create|pane\.split|agent\.start|worktree\.(create|open))$/;

export function assertIsolatedSocket(sock) {
  const p = path.resolve(sock);
  if (!path.isAbsolute(String(sock)) || !p.startsWith('/private/tmp/cc-iso.') || p.includes('/.config/herdr')) throw new GuardError(`refusing to use ${sock}: not a throwaway herdr socket (expected /private/tmp/cc-iso.*)`);
  return p;
}

export class OwnedGuard {
  /** @param client object with request(method, params) */
  constructor(client) { this.client = client; this.ids = new Set(); this.names = new Set(); this.refused = []; }

  adopt(...things) { for (const x of things) (ID.test(x) ? this.ids : this.names).add(x); return this; }
  owns(x) { return this.ids.has(x) || this.names.has(x); }

  _named(params) {
    const out = [];
    for (const k of ID_KEYS) if (typeof params?.[k] === 'string') out.push(params[k]);
    if (typeof params?.target === 'string') out.push(params.target);   // pane id or agent name
    return out;
  }

  _collect(v) {
    if (typeof v === 'string') { if (ID.test(v)) this.ids.add(v); return; }
    if (Array.isArray(v)) return v.forEach(x => this._collect(x));
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (k.endsWith('_id') || typeof x === 'object') this._collect(x);
  }

  async request(method, params = {}, opts) {
    if (!READ.test(method)) {
      // Creating something inside a thing we own is fine; so is any change to a thing we own. Nothing else.
      const foreign = this._named(params).filter(x => !this.owns(x));
      if (foreign.length) {
        this.refused.push({ method, foreign });
        throw new GuardError(`${method} refused: ${foreign.join(', ')} not created by this test (use adopt() on purpose if it really is yours)`);
      }
    }
    const r = await this.client.request(method, params, opts);
    if (CREATES.test(method)) this._collect(r);
    if (method === 'agent.rename' && typeof params.name === 'string') this.names.add(params.name);
    return r;
  }
  snapshot() { return this.client.snapshot(); }
}
