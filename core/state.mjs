import { EventEmitter } from 'node:events';
import { buildModel } from './model.mjs';

export const LIFECYCLE = [
  'workspace.created', 'workspace.updated', 'workspace.renamed', 'workspace.moved', 'workspace.reordered', 'workspace.closed', 'workspace.focused',
  'tab.created', 'tab.closed', 'tab.focused', 'tab.renamed', 'tab.moved',
  'pane.created', 'pane.closed', 'pane.updated', 'pane.focused', 'pane.moved', 'pane.exited', 'pane.agent_detected',
  'layout.updated', 'worktree.created', 'worktree.opened', 'worktree.removed',
];

export class StateCache extends EventEmitter {
  /** @param client object with snapshot() and subscribe(subs, {onEvent,onClose}) like HerdrClient
   *  @param {{pollMs?:number, settleMs?:number}} opts pollMs: safety-net re-read; settleMs: batch events for this long */
  constructor(client, { pollMs = 3000, settleMs = 15 } = {}) {
    super();
    this.client = client; this.pollMs = pollMs; this.settleMs = settleMs;
    this.model = null; this.connected = false; this.error = null;
    this.stats = { snapshots: 0, events: 0, resubscribes: 0 };
    this._last = ''; this._inflight = null; this._dirty = false; this._timer = null; this._poll = null;
    this._sub = null; this._subKey = null; this._gen = 0; this._subscribing = false; this._stopped = true;
  }

  async start() {
    this._stopped = false;
    await this.refresh();
    if (this.pollMs > 0) this._poll = setInterval(() => this.refresh(), this.pollMs);
    return this;
  }

  stop() {
    this._stopped = true;
    clearInterval(this._poll); clearTimeout(this._timer);
    this._gen++;
    this._sub?.close(); this._sub = null; this._subKey = null;
  }

  refresh() {
    if (this._inflight) { this._dirty = true; return this._inflight; }
    this._inflight = this._run().finally(() => { this._inflight = null; });
    return this._inflight;
  }

  async _run() {
    do {
      this._dirty = false;
      let snap;
      try { snap = await this.client.snapshot(); this.stats.snapshots++; }
      catch (e) { this._setStatus(false, e.message); this._dropSub(); return; }
      this._apply(snap);
    } while (this._dirty && !this._stopped);
  }

  _apply(snap) {
    const model = buildModel(snap);
    const json = JSON.stringify(model);
    const changed = json !== this._last;
    this._last = json; this.model = model;
    this._setStatus(true, null);
    if (changed) this.emit('change', model);
    this._ensureSub();
  }

  _setStatus(connected, error) {
    if (connected === this.connected && error === this.error) return;
    this.connected = connected; this.error = error;
    this.emit('status', { connected, error });
  }

  _schedule() {
    if (this._timer || this._stopped) return;
    this._timer = setTimeout(() => { this._timer = null; this.refresh(); }, this.settleMs);
  }

  _dropSub() { this._gen++; this._sub?.close(); this._sub = null; this._subKey = null; }

  async _ensureSub() {
    if (this._stopped || this._subscribing || !this.model) return;
    const ids = this.model.workspaces.flatMap(w => w.tabs.flatMap(t => t.panes.map(p => p.id))).sort();
    const key = ids.join(',');
    if (this._sub && key === this._subKey) return;
    this._subscribing = true;
    this._dropSub();
    const gen = this._gen;
    const subs = [...LIFECYCLE.map(type => ({ type })), ...ids.map(pane_id => ({ type: 'pane.agent_status_changed', pane_id }))];
    try {
      const sub = await this.client.subscribe(subs, {
        onEvent: () => { this.stats.events++; this._schedule(); },
        onClose: err => {
          if (gen !== this._gen) return;
          this._sub = null; this._subKey = null;
          this.emit('subscription-lost', err);
          this._schedule();
        },
      });
      if (gen !== this._gen) { sub.close(); }
      else { this._sub = sub; this._subKey = key; this.stats.resubscribes++; this._schedule(); }
    } catch {
      this._subKey = null;
      this._schedule();
    } finally {
      this._subscribing = false;
      if (this._subKey === null && !this._stopped && this.connected) setTimeout(() => this._ensureSub(), 250);
    }
  }
}
