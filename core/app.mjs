import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StateCache } from './state.mjs';
import { createDispatcher } from './dispatcher.mjs';
import { createReports } from './reports.mjs';
import { createBridge } from './server.mjs';
import { createVoice } from './voice.mjs';
import { createArmed } from './armed.mjs';
import { createActions } from './actions.mjs';
import { createCli } from './herdr_cli.mjs';
import { createCommandStore } from './commands.mjs';
import { createBlocked } from './blocked.mjs';
import { createMapSelect, createChosenTarget } from './mapselect.mjs';
import { createPreview } from './preview.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const DEFAULT_LISTEN_BIN = path.join(ROOT, 'native/cc-listen/bin/cc-listen');

/**
 * @param {{
 *   client?: {request:(...args: any[]) => any, [k:string]:any}, session?: string, port?: number, uiDir?: string, listenBin?: string, onSend?: (...args: any[]) => any,
 *   stubText?: string, voice?: boolean, onOpenSettings?: (...args: any[]) => any, onVoiceSettings?: (...args: any[]) => any, bridge?: Record<string, any>, spawn?: (...args: any[]) => any,
 *   allowStub?: boolean, dispatch?: boolean|Record<string, any>, store?: Record<string, any>|null, reportsDir?: string|null, immediate?: boolean,
 *   prompts?: Record<string, any>|null, blocked?: boolean, vaultTodos?: Record<string, any>|null, notionTodos?: Record<string, any>|null, attachments?: Record<string, any>|null,
 * }} o
 *   dispatch: when set (true or dispatcher options), commands are routed to herdr agents (core/dispatcher.mjs) and the bridge gets it as its router. Off by default: nothing is sent to an agent.
 *   reportsDir: absolute path of the Control Center report sections folder. Off (never read) unless given. Only the app's owner decides to pass it.
 *   store: an open core/store.mjs store; every change to the command log is written to it. The caller closes it.
 *   immediate: a command that is not flagged leaves the moment the final text is in (no pause, no countdown). Flagged text still needs a click. The real app turns it on.
 *   prompts: a core/prompts.mjs list; every prompt that is sent is kept in it for the History drawer.
 *   notionTodos: a core/notion_todos.mjs reader; the same drawer shows its list (read only). Off when not given.
 *   vaultTodos: a core/vault_todos.mjs reader; the "To-do" drawer shows its list (read only). Off when not given.
 *   attachments: a core/attachments.mjs list; the files in it leave with the next command that is sent. Off when not given.
 *   blocked: false turns off the "Waiting for you" cards (reading the panes of blocked agents and answering them with a click). On by default.
 *   allowStub: lets the voice manager run the helper's stub mode (tests and smoke runs). Off in the real app.
 *   stubText: when set, every listen uses the helper's stub mode with this text (tests; never touches the microphone).
 */
export async function startApp({ client, session = 'default', port = 0, uiDir = path.join(ROOT, 'ui'), listenBin = DEFAULT_LISTEN_BIN, onSend, stubText, allowStub = stubText !== undefined, dispatch, store, reportsDir = null, voice: withVoice = true, immediate = false, prompts = null, blocked: withBlocked = true, vaultTodos = null, notionTodos = null, attachments = null, onOpenSettings, onVoiceSettings, bridge: bridgeOptions = {}, spawn } = {}) {
  const state = new StateCache(client);
  await state.start();
  const commands = createCommandStore();
  const armed = createArmed();
  const actions = createActions({ client, getModel: () => state.model, isArmed: () => armed.isArmed(), paneActions: true, systemActions: true, cli: createCli() });
  const dispatcher = dispatch ? createDispatcher({ client, getModel: () => state.model, commands, understanding: true, ...(dispatch === true ? {} : dispatch) }) : null;
  const detachStore = store ? store.attach(commands) : null;
  const reports = reportsDir ? createReports({ dir: reportsDir }).start() : null;
  const storeApi = store ? {
    history: ({ limit }) => ({ commands: store.history({ limit, exceptSession: store.sessionId }), sessions: store.sessions(50) }),
    accuracy: () => store.accuracy(),
  } : {};
  const remember = cmd => { try { prompts?.add({ text: cmd.text, kind: cmd.kind }); } catch { /* the history must never stop a send */ } };
  const blocked = withBlocked ? createBlocked({ client, getModel: () => state.model }) : null;
  const spoken = new Set();
  const answerSpokenCmd = cmd => {
    spoken.add(cmd.id);
    const step = (key, state, note) => ({ key, state, note });
    const steps = (state, note) => [step('secretary', 'bypassed', 'Answered from the map'), step('space', 'bypassed', ''), step('tab', 'bypassed', ''), step('orchestrator', 'bypassed', ''), step('agent', state, note)];
    commands.upsert({ id: cmd.id, text: cmd.text, via: (() => { try { const v = voice?.snapshot(); return v && v.id === cmd.id && v.source === 'typed' ? 'typed' : 'voice'; } catch { return 'voice'; } })(), kind: 'do', kindSource: 'guess', status: 'seen', reason: null, safety: cmd.safety ?? { categories: [], explain: '' }, steps: steps('now', 'Answering') });
    blocked.answerSpoken(cmd.text).then(r => {
      const name = r.name ? String(r.name).slice(0, 60) : 'the agent';
      commands.upsert({ id: cmd.id, status: r.ok ? 'done' : 'not_done', reason: r.ok ? null : r.note, reply: r.ok ? `${name}: ${r.note}` : null, steps: steps(r.ok ? 'done' : 'stop', r.ok ? `Answered: ${r.answer}` : 'Not sent') });
    }).catch(() => commands.upsert({ id: cmd.id, status: 'not_done', reason: 'Could not answer. Nothing was sent.', steps: steps('stop', 'Not sent') }));
  };
  const spokenOn = !!(dispatcher && blocked);
  const preview = createPreview({ getModel: () => state.model, selfPorts: () => [bridge?.port] });
  const mapSelect = dispatcher ? createMapSelect({ getModel: () => state.model }) : null;
  const chosenTarget = dispatcher ? createChosenTarget() : null;
  const phoneIds = new Set();
  let fromPhone = false;
  const sendHook = cmd => {
    remember(cmd); onSend?.(cmd);
    if (spokenOn && blocked.hasTarget()) { answerSpokenCmd(cmd); return; }
    let routed = cmd;
    let own = null; try { const v = voice?.snapshot(); own = v && v.id === cmd.id ? v.target : null; } catch { /* no snapshot */ }
    const picked = (own && own.scope !== 'any' ? own : null) ?? chosenTarget?.target() ?? mapSelect?.target();
    if (picked) routed = { ...cmd, target: picked };
    const files = attachments && !fromPhone && !phoneIds.has(cmd.id) ? attachments.take() : [];
    if (files.length) routed = { ...routed, files: files.map(f => ({ name: f.name, path: f.path })) };
    dispatcher?.send(routed).catch(() => { /* the row keeps its last state */ });
  };
  const router = dispatcher ? { ...dispatcher.router, owns: id => spoken.has(id) || dispatcher.router.owns(id) } : null;
  const voice = withVoice ? createVoice({ bin: listenBin, onSend: sendHook, allowStub, rulesOptions: { immediate }, ...(spawn && { spawn }) }) : null;
  const BUSY = ['listening', 'hearing', 'processing', 'heard', 'needs_click', 'editing'];
  /** @param {string} text a command typed or spoken on a paired phone @returns {{ok: true}|{ok: false, message: string}} */
  const phoneSubmit = text => {
    if (!voice) return { ok: false, message: 'This Command Center cannot take commands.' };
    if (BUSY.includes(voice.snapshot().state)) return { ok: false, message: 'The Mac is in the middle of another command. Try again in a moment.' };
    fromPhone = true;
    let ok;
    try { ok = voice.submitText(text, { sendNow: true }); } finally { fromPhone = false; }
    if (!ok) return { ok: false, message: 'The Command Center could not take that right now.' };
    phoneIds.add(voice.snapshot().id);
    if (phoneIds.size > 500) phoneIds.delete(phoneIds.values().next().value);
    return { ok: true };
  };
  const voiceStart = stubText === undefined ? undefined : () => ({ mode: 'stub', stubText, stubDelayMs: 50 });
  const bridge = await createBridge({ state, uiDir, session, port, voice, armed, actions, commands, ...(router && { router }), ...(prompts && { prompts }), ...(blocked && { blocked }), ...(mapSelect && { mapSelect }), preview, ...(chosenTarget && { chosenTarget }), ...(vaultTodos && { vaultTodos }), ...(notionTodos && { notionTodos }), ...(attachments && { attachments }), ...storeApi, ...(reports && { reports }), onOpenSettings, onVoiceSettings, ...(voiceStart && { voiceStart }), ...bridgeOptions });
  return {
    state, voice, armed, actions, commands, dispatcher, store, reports, blocked, mapSelect, chosenTarget, preview, attachments, phoneSubmit, bridge, url: bridge.url,
    async stop() { try { state.stop(); } catch { /* ignore */ } try { voice?.dispose(); } catch { /* ignore */ } try { armed.dispose(); } catch { /* ignore */ } try { dispatcher?.dispose(); } catch { /* ignore */ } try { detachStore?.(); } catch { /* ignore */ } try { reports?.stop(); } catch { /* ignore */ } await bridge.close(); },
  };
}
