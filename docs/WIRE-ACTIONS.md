# herdr wire notes: workspace and tab actions (measured, not guessed)

Measured 2026-11-13 on herdr 0.9.3, protocol 22, against throwaway headless servers (see `tests/harness/isolated_herdr.mjs`).
Parameter names also checked against the bundled schema (`herdr api schema --json`, `schemas.request.$defs`).
The same facts are asserted by `tests/isolated/actions.test.mjs` (AI01 to AI13). Companion to `docs/WIRE.md`.

## Parameters per method
| Method | Params (required in bold) | Result `type` | Notes |
|---|---|---|---|
| `workspace.create` | `label`, `cwd`, `focus` (default false), `env`, `source_workspace_id` | `workspace_created` (`workspace`, `tab`, `root_pane`) | all optional. No label gives `"~"`. `label: null` is accepted; `label: 5` is `invalid_request`. |
| `workspace.rename` | **`workspace_id`**, **`label`** | `workspace_info` | |
| `workspace.focus` | **`workspace_id`** | `workspace_info` | `target` is rejected (`missing field workspace_id`). |
| `workspace.move` | **`workspace_id`**, **`insert_index`** | `workspace_list` | see index rule below |
| `workspace.move_block` | **`workspace_ids`** (array), `before_workspace_id` | `workspace_list` | no `before_workspace_id` moves the block to the end |
| `workspace.close` | **`workspace_id`**, `close_group` (boolean) | `ok` | `close_group: "yes"` is `invalid_request` (must be a real boolean) |
| `tab.create` | `workspace_id`, `label`, `cwd`, `focus` (default false), `env` | `tab_created` (`tab`, `root_pane`) | **`workspace_id` is optional on the wire**: omitted, the tab landed in `w1`, which was both the focused and the first workspace, so which rule herdr uses is unmeasured. The app always sends it. No label gives the position number (`"4"`). |
| `tab.rename` | **`tab_id`**, **`label`** | `tab_info` | |
| `tab.focus` | **`tab_id`** | `tab_info` | also moves workspace focus: focusing `w3:t1` made `w3` the focused workspace |
| `tab.move` | **`tab_id`**, **`insert_index`** | `tab_list` | within the tab's own workspace |
| `tab.close` | **`tab_id`** | `ok` | |

## Gotchas that shaped `core/actions.mjs`
- **herdr silently ignores unknown params.** `workspace.create {bogus:1}` succeeded; `tab.move {workspace_id:"w2"}` succeeded and did nothing with it. So the app builds the herdr params from a whitelist and rejects unknown names itself.
- **herdr validates almost nothing about labels.** Empty string, 500 characters and `"multi\nline\ttab"` were all accepted for `workspace.rename` and `tab.rename`. An empty tab label then shows as blank. The app enforces 1 to 80 characters, trimmed, no control characters.
- **`cwd` is not checked.** `workspace.create {cwd:"/nonexistent/zzz"}` succeeds. The app only requires an absolute path.
- **`insert_index` is "insert before the item currently at that index"; `count` means the end.** Measured on [A,B,C,D] for every item and index 0 to 4. Moving A to 2 gives BACD, to 3 gives BCAD, to 4 gives BCDA. An index equal to the item's own position or one above it changes nothing. Valid range is 0 to count inclusive; `99` fails with `workspace_move_failed` / `tab_move_failed` "insert_index 99 is out of bounds". Negative or non-integer is `invalid_request` ("expected usize"). The app allows 0 to count.
- **Closing the only tab of a workspace closes the workspace.** `tab.close w2:t1` on a one-tab workspace removed `w2`. The app's `describe` flags this (`closesWorkspace`) and treats it as closing the workspace for the foreign check.
- **Tab `number` is a creation number, not a position.** After `tab.move`, `session.snapshot.tabs` is in the new order but the `number` fields stay (`w1:t2#2, w1:t1#1`). Workspaces are different: `number` is renumbered by position after a move. Anything that sorts tabs by `number` shows the old order (see the report: `core/model.mjs`).
- **Auto-numbered tab labels follow position.** A tab with no explicit label shows its current position: after moving `w1:t1` from first to second, its label changed from `"1"` to `"2"`. Only explicitly labelled tabs keep their text.
- **Ids are not reused** within a server run: after closing `w1`, `w6` and `w7` the next workspace was `w8`. Tab ids likewise (`w1:t3` closed, next `w1:t4`).
- `workspace.close` with `close_group: true` on a workspace that is not in a worktree group closes only that workspace. What it closes for a real worktree group is **unmeasured** (needs `worktree.create`, phase 2d).
- Closing a workspace that holds a detected agent succeeds with no refusal; the agent disappears from `agent.list`.
- Closing the last workspace leaves a valid empty snapshot (no focus ids).
- Focus after a close moves to the next workspace (closing the focused `w3` focused `w4`).

## Error codes seen (new ones)
| Code | When |
|---|---|
| `workspace_not_found` | any workspace method with an unknown id (`workspace w99 not found`) |
| `tab_not_found` | any tab method with an unknown id (`tab w1:t99 not found`), including a well-formed id in a workspace that does not exist |
| `workspace_move_failed` | `insert_index N is out of bounds` |
| `tab_move_failed` | `insert_index N is out of bounds` |
| `workspace_move_block_failed` | empty `workspace_ids`; `before_workspace_id must not be part of workspace_ids` |
| `invalid_request` | wrong field name or JSON type; the message names the field (`missing field insert_index`, `expected usize`, `expected a boolean`) |

## App-level error codes (`core/actions.mjs`, class `ActionError`)
`unknown_action`, `bad_params` (has `field`), `not_armed`, `no_model`, `unknown_target` (has `field`), `confirm_required`, `confirm_group_required`, `foreign_confirm_required`, `herdr_error` (has `herdrCode`, the herdr or client code above), `internal`.

## Still unmeasured
- `close_group` against a real worktree group.
- Whether `tab.move` across workspaces is intended (the extra `workspace_id` was ignored; the app does not offer it).
- `workspace.report_metadata`, `tab.get/list` edge cases (not used by the action layer).

## Pane and agent calls (N11, measured 14 Nov in the throwaway herdr)
Same rule as above: herdr ignores params it does not know, so a wrong name does not fail, it just does nothing. These are the names that were seen to work.

| Call | Params that work | Result `type` | Notes |
|---|---|---|---|
| `pane.split` | `target_pane_id`, `direction` (`right`/`down`) | `pane_info` | `pane_id` alone is ignored by split (no error and a different pane may be split: always send `target_pane_id`). `ratio` exists on the CLI, not used. |
| `pane.focus` | `pane_id` | `pane_info` | Missing `pane_id` is `invalid_request`. A `direction` is accepted by the CLI (neighbour); the app does not use it. |
| `pane.rename` | `pane_id`, `label` | `pane_info` | `label: null` clears it. `name` and `clear` are ignored. Empty and 300 character labels are accepted; the app limits the label to 80 characters. |
| `pane.zoom` | `pane_id`, optional `mode` (`"on"`, `"off"`) | `pane_zoom` (`zoom.zoomed`) | No `mode` toggles. `on`, `off`, `zoomed`, `toggle`, `state`, `enabled` are all ignored (they toggle). Zooming also focuses the pane. |
| `pane.resize` | `pane_id`, `direction` (`left right up down`), optional `amount` (float) | `pane_resize` | `amount` 0.1 moved a split by about 8 columns on a 120 wide tab; default is smaller. |
| `pane.swap` | `source_pane_id`, plus `target_pane_id` or `direction` | `pane_swap` | `pane_id` is **not** the source: it gives `invalid_pane_swap: missing source_pane_id`. |
| `pane.move` | `pane_id`, `destination` object: `{type:"tab", tab_id, split:"right"|"down"}`, `{type:"new_tab", label?}`, `{type:"new_workspace"}` | `pane_move` | The pane id changes when it moves (`w1:p2` became `w2:p1` in a new workspace): read `move_result.pane.pane_id`. `split` is required for `type: tab`. A `split`/`workspace` type is rejected. |
| `pane.close` | `pane_id` | `ok` | Closing a pane that holds an agent succeeds, no warning. Closing it twice is `pane_not_found`. |
| `pane.read` | `pane_id`, `source` (required), `lines` | `pane_read` | A missing `source` is `invalid_request`. `visible` and `detection` report `truncated:false`. |
| `pane.send_text` | `pane_id`, `text` | `ok` | Literal text. A trailing `\n` presses Enter. Empty text is accepted. |
| `pane.send_keys` | `pane_id`, `keys` (array of strings) | `ok` | `key` (singular) is `invalid_request`. Seen to work: `C-c`, `ctrl+c`, `esc`, `escape`, `Up`, `Enter`, `a`, `F5`. `Ctrl-C` and `bogus-key` are `invalid_key`. An empty array is accepted. |
| `agent.start` | `name`, `kind`, `pane_id` | `agent_started` | The pane must be an idle shell: a busy one is `agent_pane_busy`; an unknown kind is `unsupported_agent_kind`. The agent shows `launch_pending: true` until herdr detects it. `args` is accepted but the app does not pass it. Kinds: pi claude codex gemini cursor devin agy cline omp mastracode opencode copilot kimi kiro droid amp grok hermes kilo qodercli qwen letta maki muse. |
| `agent.wait` | `target`, `timeout_ms`, optional `until` (array of states) | `agent_info` | Without `until` it waits for blocked or idle. `state`, `states`, `status` are ignored. A miss is error code `timeout`, after about `timeout_ms` + 150 ms. |
| `agent.explain` | `target` | `agent_explain` | A pane with no detected agent is `agent_explain_unavailable`. |
| `agent.focus` | `target` | `agent_info` | |

Measured side effects and errors for the pane group:
- **Closing the last pane of a tab closes the tab; closing the last pane of the last tab closes the workspace** (14 Nov, throwaway). `describe(pane.close)` reports `closesTab` and `closesWorkspace`.
- `agent.rename` right after `agent.start` fails with `agent_launch_pending` ("agent name cannot change while startup is pending") until `agent.get` shows `launch_pending` gone (about 1 to 4 s with the stub).
- New error codes seen: `invalid_key` (unknown key name), `agent_pane_busy` (`agent.start` on a pane that is not an available shell), `unsupported_agent_kind`, `invalid_pane_swap` (missing `source_pane_id`), `agent_explain_unavailable` (no detected agent), `agent_launch_pending`.
- App-level code added: `blocked_confirm_required` (a send to an agent whose status is `blocked`).

## Server, layout and worktree calls (N12, measured 14 Nov in the throwaway herdr and a throwaway git repo)
| Call | Params that work | Result `type` | Notes |
|---|---|---|---|
| `ping` | none | `pong` | `version`, `protocol`, `capabilities`. The app's `server.status`. |
| `server.agent_manifests` | none | `agent_manifest_status` | |
| `server.reload_config` | none | `config_reload` | `status: "applied"`, `diagnostics: []` |
| `integration.list` | none | `integration_list` | `integrations[]` with `target label command available state` |
| `layout.export` | `tab_id` or `pane_id` or neither | `layout_export` | neither means the focused tab |
| `layout.apply` | `root`, and `tab_id` or `workspace_id` (+ `tab_label`), `focus` | `layout_apply` | **With `tab_id` it replaces the tab**: the old tab and its panes are gone and the new tab has a new id (`w1:t1` became `w1:t2`). With `workspace_id` a new tab is added and nothing is lost. With neither, a new tab opens in the focused workspace. Pane node fields: `label`, `cwd`, `command` (array), `env`, `pane_id`; the app sends only `label` and `cwd`. |
| `worktree.list` | `cwd` or `workspace_id` | `worktree_list` | Read only: it opened no workspace. A `workspace_id` that is not in a git work tree is `not_git_worktree`. |
| `worktree.create` | `cwd`, `branch`, `base?`, `path?`, `label?`, `focus` | `worktree_created` | Opens the new workspace **and** a workspace for the source repository (`w2:repo`). A path that exists is `worktree_create_failed` with git's message. The branch is created. |
| `worktree.remove` | `workspace_id`, `force` | `worktree_removed` | Closes the workspace and **deletes the checkout folder**; the branch stays. A workspace that is not a linked worktree is `not_linked_worktree`. The app never sends `force`. |
| `notification.show` | `title`, `body?`, `sound` (`none done request`), `position?` | `notification_show` | `shown: false, reason: "disabled"` in the throwaway. |
CLI only (no socket method): `herdr machine list --json` and `herdr machine status --json` print JSON arrays (`[]` with no saved machines). The app runs exactly these two argument lists, with no shell (`core/herdr_cli.mjs`). Note: `herdr status server --json` reaches the **real** socket whatever HOME is set to, so the app does not use it.
