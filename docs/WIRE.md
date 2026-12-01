# herdr wire notes (measured, not guessed)

Measured 2026-11-12 on herdr 0.9.3, protocol 22, against a throwaway headless server
(scratch HOME and XDG dirs). The same facts are asserted by `tests/isolated/wire.test.mjs`
(W01 to W15), so a herdr update that changes one will fail a test. Anything in DESIGN.md marked
"verify" is settled here.

## Transport
- Newline-delimited JSON on the Unix socket. Request `{"id","method","params"}`; reply `{"id","result":{"type":...}}` or `{"id","error":{"code","message"}}`.
- One request per connection works and is stateless (W15). Long-lived only for `events.subscribe`.
- `ping` returns `{type:"pong", version, protocol, capabilities:{live_handoff, detached_server_daemon, endpoint_protocol_generation, surface_interest, health_check, ssh_agent_registration}}`.

## A headless server is enough for tests
`herdr server` (with `HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME` pointed at a scratch dir) starts with no TUI client and no PTY.
Socket: `$XDG_CONFIG_HOME/herdr/herdr.sock`. It starts with **zero workspaces**; `session.snapshot`
gives empty lists and no `focused_*` ids. `server.stop` shuts it down cleanly. The tab-dragger
harness's Python PTY is not needed.

## Result shapes (`result.type`)
| Call | `type` | payload key |
|---|---|---|
| `session.snapshot` | `session_snapshot` | `snapshot`: `version protocol focused_workspace_id focused_tab_id focused_pane_id workspaces tabs panes layouts agents` |
| `workspace.create` | `workspace_created` | `workspace`, `tab`, `root_pane` |
| `workspace.list / rename` | `workspace_list / workspace_info` | `workspaces[] / workspace` |
| `tab.create` | `tab_created` | `tab`, `root_pane` |
| `tab.list / rename` | `tab_list / tab_info` | `tabs[] / tab` |
| `pane.split / get` | `pane_info` | `pane` |
| `pane.list` | `pane_list` | `panes[]` |
| `pane.read` | `pane_read` | `read`: `pane_id workspace_id tab_id source format text revision truncated` |
| `agent.list / get / rename` | `agent_list / agent_info` | `agents[] / agent` |
| `agent.read` | `pane_read` (same as pane.read) | `read` |
| `agent.explain` | `agent_explain` | `explain` (matched rules and evidence) |
| send_text, send_keys, close, report_agent, release_agent, server.stop | `ok` | none |

Layout (in the snapshot): per tab `{workspace_id, tab_id, zoomed, area:{x,y,width,height}, focused_pane_id, panes:[{pane_id, focused, rect}], splits:[{id, direction, ratio, rect, ...}]}`.
Workspace, tab and pane ids are `w1`, `w1:t1`, `w1:p1`. A new tab's first pane takes the next pane number (`w1:p2`), so pane numbers are per workspace, not per tab.
A fresh workspace's first tab is labelled `"1"`.

## Parameter gotchas (all produce `invalid_request` with a message naming the field)
- `tab.close` takes `tab_id` (not `target`). `tab.rename` takes `tab_id`, `label`. `pane.close` takes `pane_id`. `workspace.close` takes `workspace_id`.
- Agent calls (`agent.get/read/prompt/wait/rename/send_keys/explain`) take `target`, which is a unique agent name or the pane id.
- **`pane.read` source on the socket is `recent_unwrapped`** (underscore). The CLI flag is `recent-unwrapped`; sending the dash form over the socket is rejected (W07). Sources: `visible recent recent_unwrapped detection`.
- `recent` and `recent_unwrapped` report `truncated: true` even for a short pane (more scrollback exists than was requested); `visible` and `detection` report false. Do not treat `truncated` as an error.
- An unknown method returns `invalid_request` with the full list of valid method names in the message.

## Error codes seen
`invalid_request`, `pane_not_found`, `agent_not_found`, `timeout` (from `agent.prompt` with `wait`). Client-side codes added by `core/herdr_client.mjs`: `connect_failed`, `timeout`, `closed`, `bad_json`, `too_large`.
Note herdr's own `timeout` (the agent never settled) and the client's `timeout` (no reply at all) share a name; the client's `HerdrError.method` and message tell them apart.

## Events
- Subscribe with dotted names: `{"type":"tab.created"}`; ack is `{"type":"subscription_started"}`.
- Pushed lines: `{"event":"tab_created","data":{"type":"tab_created", ...}}`. Lifecycle events use **underscores** in `event`, and `pane.agent_status_changed` keeps its **dot** in `event`. Always normalise (replace `.` with `_`) before matching.
- Seen: `tab_created`, `tab_renamed`, `tab_closed` (`{tab_id, workspace_id}` only), `pane_created` (full pane), `pane_closed`, `layout_updated` (`{layout}` for one tab), `workspace_renamed` (`{label, workspace_id}`), `pane.agent_status_changed` (`{agent, agent_status, pane_id, workspace_id}`), `pane_agent_detected`.
- **`pane.agent_status_changed` requires `pane_id` in the subscription (W10); there is no global agent-status feed.** `pane.output_matched` and `pane.scroll_changed` also need a pane. Subscribing to a pane that does not exist rejects the entire request (W11).
  Consequence for the design: the state cache subscribes globally to lifecycle events, and adds one `pane.agent_status_changed` subscription per pane it knows, re-creating the subscription connection when panes appear or disappear. A cheap fallback while that is built is re-snapshotting on `pane.created/closed` and on a 1 to 2 s tick for status.
- Events carry the changed object, but the design still treats them as invalidation signals and re-reads the snapshot, because snapshots and events share no sequence number.

## Agents without an LLM (how tests fake them)
- `pane.report_agent` on a pane with **no** matching foreground process is accepted (`ok`) but immediately released (events show status `unknown` and `released: true`); `agent.list` stays empty.
- Putting an executable named like a supported agent (`claude`) in the pane's foreground makes herdr detect it: `agent.list` shows `{agent:"claude", agent_status:"unknown"}`. Then `pane.report_agent {source, agent:"claude", state}` sticks, and the status follows it (`working`, `idle`, `blocked`, ...). The harness's `stubAgent()` does exactly this with a 3-line shell script.
- **`pane.report_agent` `state` accepts only `idle`, `working`, `blocked`, `unknown`.** `done` is rejected (`invalid_request`): herdr derives `done` itself (an `idle` agent whose completion has not been seen yet), so a stub can never be forced to `done` and the UI must treat `done` as read-only server state.
- `agent.rename {target: paneId, name}` gives it a name; afterwards both the name and the pane id work as `target`.
- `agent.prompt` types the text into the pane and presses Enter; the stub echoes `stub heard: ...` (W12). With `wait`, it waits for a settled state; a stub held at `working` times out with code `timeout` (W13).

## Still unmeasured
- `events_lost` (cannot be forced cheaply; covered by the fake-server unit test only).
- `agent.start` (needs a real agent binary), `worktree.*`, `layout.apply`, `integration.*`, `plugin.*`, `--machine` forwarding.
- Behaviour of `agent.prompt` against a `blocked` agent (`agent_blocked` per the skill; test after report_agent `blocked`).
- Differences on 0.9.5.
