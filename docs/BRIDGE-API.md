# Bridge API: what the page and the pill expect (contract for N4 and N5)

Written by cc-designer for the builder. The page (`ui/app.js`) and the pill (`ui/pill.js`) are already written against this file.
Nothing here is built yet except what is marked **exists**. The page treats every endpoint that is missing as "not connected yet": it shows a plain note, keeps the board working, and logs nothing to the console. So the builder can add the endpoints one at a time.

Companions: `docs/WIRE-ACTIONS.md` (action error codes and herdr behaviour), `core/actions.mjs` (`createActions`), `core/voice_rules.mjs` (send rules), `core/voice.mjs` (frames), `core/safety.mjs`, `docs/DESIGN-UI.md` section 8.

## 0. Conventions
- Base: `http://127.0.0.1:<port>`. One origin serves the page, the pill page and the API. No CORS headers, ever.
- JSON in, JSON out, UTF-8. Requests over 64 KB get `413`. Text fields are limited as listed in section 5.
- Every response carries `cache-control: no-store` and the existing CSP.
- **Static files the bridge must serve** (same CSP, same token rule): `/` (index.html), `/app.css`, `/app.js` (the main page is one script on purpose, so one missing file cannot leave a dead page), and for the pill window `/pill.html`, `/pill.css`, `/pill.js`. Today `FILES` in `core/server.mjs` lists only the first three.
- Success: `{ "ok": true, ... }`. App error: `{ "ok": false, "error": { "code": "...", "message": "...", "field"?: "...", "herdrCode"?: "..." } }`. `message` is plain English for the user, at most 300 characters.
- **How the page tells "endpoint not built" from "request refused":** a `404` or `405` whose body is not JSON (the bridge's `fail()` plain text) means the endpoint does not exist. Anything with a JSON `error.code` is a real answer, including `404` with `unknown_command`. Keep that rule when adding endpoints.
- Ids: workspace `w1`, tab `w1:t2`, pane `w1:p3` (letters allowed, same patterns as `core/actions.mjs`). Command ids are positive integers, unique per bridge run (the voice rules already number them with `seq`). When N8 adds SQLite they become durable and stay integers.

## 1. Auth and CSRF: the rule for every POST
GET and HEAD keep the rules the bridge has today (host check, Origin check when present, token from `?t=` or the cookie). **Every POST adds all of these, and any failure is refused before the body is read:**
1. `Host` is `127.0.0.1:<port>` or `localhost:<port>` (exists).
2. `Origin` header is **required** on POST and must equal `http://<host>` exactly. A missing Origin is `403 bad origin` (today a missing Origin is tolerated for GET; a POST must not be). `Origin: null` is refused.
3. `Sec-Fetch-Site`, when the browser sends it, must be `same-origin` or `none`. `cross-site` and `same-site` are `403`.
4. `Content-Type` must be `application/json` (parameters like `; charset=utf-8` allowed). Anything else is `415`. This keeps plain HTML forms out: they cannot send JSON.
5. Token: the HttpOnly cookie `cc_token_<port>` (exists, `SameSite=Strict`). The **query string token is not accepted on POST** (it ends up in logs and history). The Electron main process, which calls the bridge in process or from Node, may send the token in the header `x-cc-token` instead; the page never does.
6. Methods: only the verbs listed per endpoint. `PUT`, `PATCH`, `DELETE` stay `405`.
7. No endpoint reads a token, path or command from the query string. Ids in paths are matched against `^[0-9]{1,9}$`.
Why: the page lives on loopback, so a hostile website in another tab can still send requests to `127.0.0.1`. Origin plus the SameSite cookie plus JSON-only stop that. The pill window is served by the same bridge, so its requests carry the same Origin and cookie.

**Arming is a human gesture.** `POST /api/armed` must not be reachable from the voice path and must never be triggered by a transcript. Voice can start, stop and cancel a listen, nothing else that writes.

## 2. Bootstrap: `api` in the state frame, then `GET /api/features` (new)
**The page makes no request for the new parts until the bridge says it has them.** A bridge that has them puts `"api": 1` (a positive integer) at the top level of its `state` payload, in both `GET /api/state` and the `state` SSE frame: `{ "model": ..., "connection": ..., "api": 1 }`. Without `api` the page shows "Not connected yet" and sends nothing, so an older bridge sees no stray requests and the browser console stays quiet (a browser logs every 404 as a console error even when the page handles it, which is why the page does not probe).
With `api` present the page calls `GET /api/features` once. One call tells the page what exists. A `404` here (api announced but no features) also shows "Not connected yet"; the "Check again" button retries.
```json
{ "ok": true, "api": 1,
  "features": { "voice": true, "commands": true, "actions": true, "armed": true, "todoActions": false, "paneActions": false,
                "choose": false, "history": false, "accuracy": false, "reports": false },
  "limits": { "maxText": 8000, "maxLabel": 80 },
  "armedTotalMs": 300000,
  "voiceSettings": { "language": "system", "onDevice": true, "shortcut": "Option+Space" } }
```
Each flag is true only when its endpoints are built. The page also calls `GET /api/action/list` (section 3) and enables only the actions listed there, so a drawer control for an action the bridge does not have says "Not available yet".

## 3. Reading
| Request | Answer | Status |
|---|---|---|
| `GET /api/state` | `{ model, connection }` | exists |
| `GET /api/voice` | `{ state: <voice snapshot> \| null }` | exists |
| `GET /api/features` | section 2 | new |
| `GET /api/commands?limit=50` | `{ ok, commands: [Command] }`, newest first, `limit` 1 to 200, default 50 | new |
| `GET /api/armed` | `{ ok, armed: Armed }` | new |
| `GET /api/action/list` | `{ ok, actions: createActions().list() }` (name, label, group, params[], destructive, needsConfirm, notes?) | new |
| `GET /api/command/<id>/candidates` | `{ ok, candidates: [Candidate] }` for a held command (section 8) | new, `features.choose` |
| `GET /api/history?limit=50` | `{ ok, commands: [Command + session], sessions }`, newest first, `limit` 1 to 500 (section 9.1) | exists, `features.history` |
| `GET /api/accuracy` | `{ ok, accuracy: {...} }` (section 9.2) | exists, `features.accuracy` |
| `GET /api/reports` | `{ ok, reports: { enabled, state, sections: [...] } }` (section 9.3) | exists, `features.reports` |

### Voice snapshot (exists, from `core/voice_rules.mjs` `snapshot()`)
```json
{ "state": "idle|listening|hearing|processing|heard|needs_click|editing|sent|cancelled|blocked|error",
  "rev": 41, "id": 7, "text": "...", "partial": "...", "kind": "do|ask|remember|null", "kindSource": "guess|user|null",
  "needsClick": false,
  "safety": { "categories": ["mail","pay"], "explain": "Sends a message...; Pays, buys..." , "words"?: ["email","paid"] },
  "countdown": { "deadline": 1731600000000, "totalMs": 3000, "remainingMs": 2210 },
  "edited": false, "error": { "code": "no_final", "message": "..." } , "blocked": { "reason": "not_authorized", "hint": "Turn on..." },
  "last": { "id": 6, "text": "...", "kind": "ask", "via": "timer", "at": 1731599990000 }, "reason": null }
```
`rev` (exists): a whole number that goes up on every state change within one run of the app. **The page and the pill keep the last `rev` they applied on the current stream and ignore a voice state whose `rev` is lower** (an old frame, or an old answer to a POST, arriving late). A state with no `rev`, or a `rev` that is not a whole number from 0 up, is always applied. The remembered `rev` is forgotten whenever the stream opens again or drops, because a restarted app counts from 1 again; so the first state after a reconnect is always applied. The bridge must send the current state first on every new connection (it does).

`safety.words` is the one addition (optional, at most 20 strings of at most 40 characters): the words from `checkSafety().matches[].text` so the pill and the main window can underline them. Without it both draw the category sentence only. The page uses `countdown.remainingMs` (not `deadline`) and its own clock, so two clocks never need to agree.

### New reads (14 Nov, builder). Each answers `501 not_supported` when its feature is false in `GET /api/features`.
`features` now also has `history`, `accuracy`, `reports` and `choose` (booleans).
- `GET /api/history?limit=100` (1 to 500): `{ ok, commands: [Command + session], sessions: [{ id, startedAt, endedAt, appVersion }] }`. **Older sessions only** (the current session's commands are in `GET /api/commands`), newest first. Read only (a POST is `405`). A command the user removed shows no words: its text, heard, reply and reason are erased in the file. `session` tells which run it came from, because command ids restart every run.
- `GET /api/accuracy`: `{ ok, accuracy: { schema: "cc-accuracy/1", generatedAt, rate, totals: { right, wrong, misheard, unrated, routed, rate }, sessions: [ { session, startedAt, endedAt, right, wrong, misheard, unrated, routed, rate } ] } }`. Only commands that were routed to an agent count. `rate` is `right / (right + wrong)`, or `null` when nothing is rated; `misheard` is counted but never in the rate; `unrated` is routed and not yet rated. A re-route (choose on a routed command) counts as `wrong` for the first routing. Sessions are oldest first. No command text is in it, so it can go to a Data artifact as is.
- `GET /api/reports`: `{ ok, reports: { enabled, state: "off"|"none"|"ok", message, sections: [ { id, title, summary, nextMoves: [string], updatedAt } ], checkedAt, changedAt } }`. `state: "none"` is "No report yet" (folder missing or empty); `"off"` means the app was not given a reports folder (then `features.reports` is false and this answers 501). The sections come from `*.md` files in the folder the app was told about (never read otherwise): title is the first `# ` heading, summary is the first paragraph (or the one under a `Summary` heading), `nextMoves` is the numbered list under a `Next moves` heading (at most 10, 300 characters each). All of it is plain text. A change in the folder shows up within 2 seconds.
- SSE frame `reports` (when reports are on): the same object as `reports` above, sent first on connect and again after each change.
- Voice snapshots (`GET /api/voice`, `voice` frames) now carry `rev`, a number that goes up on every state change. A page that sees a state with a lower `rev` than the last one it applied should ignore it (an old frame or an old answer arriving late).
- **Queued means a router has the command.** A command that is only heard (the countdown is running and Cancel works) or being edited has **no row** in the log yet; the row appears when it is sent (or when it needs a click). Cancelling before that leaves no row.

## 4. Server-sent events: `GET /events` (exists, new frame names marked)
Frames are `event: <name>\ndata: <one JSON line>\n\n`. The page ignores a frame it cannot parse or whose shape it does not know. Frame size stays under 64 KB.
| Event | Data | When |
|---|---|---|
| `state` | `{ model, connection }` | exists: on connect and on every change |
| `voice` | `{ type:"state", state:<snapshot> }`, `{ type:"level", value:0..1 }`, `{ type:"helper", ready:{ mode, locale, onDevice } }` | exists: on connect (state), on every change, level at most 10 per second |
| `command` | `{ type:"snapshot", commands:[Command] }` on connect; then `{ type:"upsert", command:Command }` and `{ type:"remove", id }` | new |
| `armed` | `Armed` (below) | new: on connect, on arm, on disarm, on expiry, and a resync every 30 s |
| `reports` | the same snapshot as `GET /api/reports` (`{ enabled, state, message, sections }`) | exists: on connect and after every change |
Both the page and the pill read `voice`. The pill also accepts its own flat shape (`{state,text,level,...}`) for `?state=` previews and the Electron preload; the bridge only needs to send the shape above.

### Armed
```json
{ "armed": true, "totalMs": 300000, "remainingMs": 241000, "reason": null }
```
`reason` is `null` while armed, and `"user"`, `"timeout"` or `"shutdown"` on the frame that turns it off. The page counts down on its own clock from `remainingMs` and shows `4:01`. A frame always wins over the local count.

### Command
```json
{ "id": 12, "text": "Tell the Growth tab to draft the caption set.", "heard": "tell the growth tab to draft the tick tock caption set",
  "via": "voice", "kind": "do", "kindSource": "guess",
  "target": { "scope": "any" },
  "status": "queued|seen|needs_ok|sent|done|not_done|todo",
  "createdAt": 1731599990000, "updatedAt": 1731599999000,
  "steps": [ { "key": "secretary", "state": "done", "note": "Read it, 20:41:02" },
             { "key": "space", "state": "done", "note": "Acme" },
             { "key": "tab", "state": "done", "note": "Growth" },
             { "key": "orchestrator", "state": "done", "note": "growth-pm, 20:41:09" },
             { "key": "agent", "state": "now", "note": "growth-writer, working" } ],
  "safety": { "categories": [], "explain": "" },
  "reason": null, "reply": null,
  "routedTo": { "pane_id": "wJ:p6", "name": "growth-writer" },
  "edited": false, "rating": null,
  "candidates": [] }
```
- `candidates` (new, 14 Nov, builder): `[]` unless the command is held because the agent is ambiguous or not named. Then it is the agents the user can pick, `[ { "pane_id": "w1:p3", "name": "growth-pm" | null } ]`, at most 50, `name` at most 80 characters. It goes back to `[]` as soon as the command is no longer `needs_ok`. It is in every `command` frame and in `GET /api/commands`, so the page needs no extra call. `POST /api/command/<id>/choose` accepts exactly these `pane_id`s.
- `steps`: exactly the five keys in that order, or `[]` for a Remember (to-do). `state` is `done | now | todo | bypassed | stop`. `note` is at most 120 characters.
- `heard`: the original transcript, only when the text was edited or typed over (otherwise `null`). It is the "I heard:" line.
- `target.scope`: `any` (Secretary decides, default), `workspace` (`workspace_id`), `tab` (`tab_id`), `pane` (`pane_id`). `label` is an optional display name.
- `reason`: why it is held or not done, plain words. `reply`: the last lines of the agent's answer, at most 4000 characters, shown as plain text.
- `rating`: `null | "right" | "wrong" | "misheard"`. `misheard` is left out of routing accuracy.
- `status` words on screen: Queued, Seen, Needs your OK, Sent, Done, Not done, To-do.
- A `needs_click` utterance is also a `Command` with status `needs_ok` as soon as it is flagged, so the main window's "Needs your OK" panel and the log row show it. Approving through the pill (`voice/act approve`) and through `POST /api/command/<id>/approve` is the same action and is idempotent.

## 5. Writing (all POST, all follow section 1)
Text limits: `text` 1 to 8000 characters after trim, no control characters except newline and tab. Anything else is `bad_params`.

### `POST /api/voice/act` (new)
The pill and the main window's mic and chip buttons. Body `{ "act": "...", ...}`:
| act | extra fields | Effect (voice rules call) |
|---|---|---|
| `mic` | | toggle: start, stop, or cancel a pending send (`voice.toggle()`) |
| `cancel` | | `voice.cancel()`; nothing is sent |
| `edit` | | `beginEdit()`: countdown stops, state `editing` |
| `commit` | `text` | `commitEdit(text)`: judged afresh for safety and kind |
| `send` | | `approve()` during a countdown ("Send now") |
| `approve` | | `approve()` on `needs_click` |
| `kind` | `kind: "do"\|"ask"\|"remember"\|"auto"` | `setKind(kind)`; `auto` clears the manual choice |
| `target` | `target` (section 4 shape) | stored on the pending utterance and copied into the command |
| `settings` | | opens System Settings, Privacy and Security (Electron main only; `501 not_supported` from a plain bridge) |
| `reset` | | `reset()` |
Answer: `{ "ok": true, "state": <voice snapshot> }`. If the act does not apply in the current state: `409 { error: { code: "wrong_state" } }` and the snapshot is still returned in `state`. Unknown act: `400 bad_params` with `field: "act"`. `send` and `approve` on an utterance that is not flagged and not counting down are `wrong_state`.

### `POST /api/command` (new)
Typed text, or the main window's "Send" for the box. It enters the **same** state machine as speech (a new entry point, for example `submitText(text, { kind, target })`), so typing gets the same pause, countdown and safety click. The pill and the chip show it through the normal `voice` frames.
Body `{ "text": "...", "kind"?: "do"|"ask"|"remember"|"auto", "target"?: {...}, "sendNow"?: true }`. `sendNow` skips the pause only when the text is not on the safety list; flagged text still waits for a click. Answer `{ "ok": true, "state": <voice snapshot> }`. If a different utterance is pending (heard, needs_click or editing) it is cancelled first, as when a new push-to-talk starts. While listening or hearing: `409 wrong_state`.

### `POST /api/command/<id>/approve` (new)
Approve a command whose status is `needs_ok`. `{ "ok": true, "command": Command }`. Other status: `409 wrong_state`. Unknown id: `404` with JSON `unknown_command`.
### `POST /api/command/<id>/cancel` (new)
"Do not send". Valid for `queued`, `seen`, `needs_ok`. After `sent`: `409 already_sent` (the page then offers "Open the pane" instead).
### `POST /api/command/<id>/rate` (new)
Body `{ "rating": "right" | "wrong" | "misheard" | null }`. `null` clears. Valid once the command has `routedTo`. Answer `{ ok, command }`. The routing-accuracy report ignores `misheard`.
### `POST /api/command/<id>/choose` (new, 14 Nov, builder)
Pick the agent for a command the app could not route by itself. Body `{ "pane_id": "w2:p4" }` or `{ "agent": "admin-b" }` (an agent name; it must be one of the command's choices and unique). The choices for a held command (`status: needs_ok` because more than one agent fits, or none was named) are the agents the app listed in `reason`; the page cannot safely read them from the `reason` text (names only, no pane ids), so it asks `GET /api/command/<id>/candidates` (section 8).
- On a held command the pane must be one of its choices: anything else is `400 bad_params` (`field: "pane_id"` or `"agent"`). The command is then sent there and follows the usual statuses. **Idempotent**: the same pane again (a double click, a retry) answers `200 { ok, command }` and sends nothing more.
- On a command that was already routed (`sent`, `done`, `not_done`) to a different agent this is a **re-route**: the first routing is rated `wrong` automatically (unless the user already rated it), the same text is sent to the new pane (it must run an agent). The same pane again is a no-op.
- `404 unknown_command`, `409 wrong_state` (the command is not held and not routed, or the pane has no agent), `501 not_supported` when `features.choose` is false. Same Origin, token, JSON and size rules as every POST.

### Optional (page shows the buttons only if `features.todoActions`)
`POST /api/command/<id>/done` marks a to-do done, `POST /api/command/<id>/remove` deletes a to-do or a finished row. Both answer `{ ok, command?: Command }` and a `command` frame follows.

### `POST /api/voice/settings` (new)
Body `{ "language"?: "system" | "<locale like en-GB>", "onDevice"?: boolean }`. Locale checked with the same regex as `core/voice.mjs`. Answer `{ ok, voiceSettings }`. The page shows the result of the next `GET /api/features` or this answer, whichever is later. Audio is never stored; the page says so.

### Armed switch (new)
- `GET /api/armed` and the `armed` frame: section 4.
- `POST /api/armed` body `{ "armed": true }` arms for 300000 ms (`ARMED_MS`, one constant). Arming while armed restarts the countdown. `{ "armed": false }` disarms. Answer `{ ok, armed: Armed }`.
- Auto-off at 0. Default decision: **a write does not extend it**, only an explicit second arm does. (Open question for the user.)
- `createActions({ isArmed })` reads this same flag, so `POST /api/action/run` fails with `not_armed` when it is off.
- Armed gates direct control of panes, tabs and workspaces. It does **not** gate the command bar: a spoken or typed command goes through its own rules (pause, countdown, safety click).

### Actions: `POST /api/action/describe` and `POST /api/action/run` (new, thin wrappers over `createActions`)
Body for both: `{ "action": "tab.close", "params": { "tab_id": "w2:t1" } }`. `run` also takes the confirmations as top-level fields, copied into the `ctx` argument:
```json
{ "action": "workspace.close", "params": { "workspace_id": "w3", "close_group": true },
  "confirm": "w3", "confirmGroup": "group", "confirmForeign": true }
```
- `describe(name, params)` is read-only and needs no armed switch. Answer `{ ok: true, description: { title, detail, willClose:{panes,agents}, closeGroup?, closesWorkspace? } }`. The page calls it before showing the typed-confirm box, and shows `detail` as is.
- `run(name, params, ctx)` answer `{ ok: true, result }` where `result` is the herdr result object.
- The page sends `confirm` as the text the user typed (the id or the label), never a value it filled in itself. `confirmGroup` is only sent when the user typed `group`. `confirmForeign` is only sent after a separate explicit click on a "this was not created by this app" warning.
- Actions: workspace.create, rename, focus, move, move_block, close; tab.create, rename, focus, move, close. With `features.paneActions` true (it is on in the app since 14 Nov) the list also has the pane and agent group in section 10. The drawer's Read, Prompt and Keys tabs can use it.

### Error codes and HTTP status
| code | HTTP | Page shows |
|---|---|---|
| `bad_params` (+`field`) | 400 | message, field highlighted |
| `unknown_action` | 400 | "This action is not available." |
| `unknown_target` (+`field`) | 409 | "That is no longer in the session." |
| `no_model` | 503 | "herdr has not answered yet. Try again in a moment." |
| `not_armed` | 403 | the locked-control hint, and focus moves to the armed switch |
| `confirm_required`, `confirm_group_required`, `foreign_confirm_required` | 409 | opens or tightens the typed-confirm box |
| `not_allowed` (new) | 403 | "The app only removes a worktree it created in this run." |
| `no_cli` (new) | 501 | "This build cannot run the herdr command line." |
| `blocked_confirm_required` (new) | 409 | same box, with the line "This agent is waiting for an approval" |
| `herdr_error` (+`herdrCode`) | 502 | message with the herdr code |
| `wrong_state` | 409 | the state it is in, plain words |
| `already_sent` | 409 | "Already sent." |
| `unknown_command` | 404 (JSON) | row refreshes |
| `not_supported` | 501 | "Not supported in this build." |
| `bad_origin`, `bad_host`, `unauthorized` | 403, 403, 401 | "The app refused this page. Reload it from the app." |
| `too_large` | 413 | |
| `bad_content_type` | 415 | |
| `rate_limited` | 429 | wait and retry (suggest 20 writes per second at most per page) |
| `internal` | 500 | message |
Non-JSON `404` or `405`: endpoint missing, see section 0. A network failure shows "Lost the connection to the app", as the board does for a dropped stream.

## 6. What the page does with each piece (so the builder can test against it)
- Main window command bar: box "What I heard" (`textarea`), Send, Details (Kind: Auto/Do/Ask/Remember, Send to), chip with the countdown (from `voice` frames), Cancel, Edit, Send now, and the "Needs your OK" box with Approve and send. The mic button calls `voice/act mic`.
- Command log: from `GET /api/commands` then `command` frames, five-step chain per row, status pill, Right agent, Wrong agent, Misheard, Approve, Do not send.
- Drawer: opens from a tab tile; segmented pane list; Read, Prompt, Keys, Layout; armed switch with `4:59` countdown; typed confirm for close.
- Nothing from a frame is ever put in markup: text only.

## 7. Open questions
1. Does a successful write extend the 5 minutes? Default: no.
2. Is `focus` (workspace.focus, tab.focus) a write that needs arming? It only moves herdr's focus, but the page locks it too, as the user said "every write".
3. Typed commands: same pause as spoken ones (default here), or send at once when not flagged? `sendNow` allows the second.
4. `safety.words` for underlining flagged words (optional, nice to have).
5. Which keys besides Ctrl+C count as destructive (Ctrl+D, Ctrl+Z, Ctrl+\\)? The page types-to-confirm only for Ctrl+C until told otherwise.
6. A held command that is also on the safety list: is one click on "Send to <name>" enough, or Approve first and then the choice? Default: one click, the button names the agent.
7. Rate or remove a command in History (earlier runs)? Not offered today.

## 8. Choose an agent for a held command (`features.choose`)
When the resolver cannot pick one agent it holds the command (`status: "needs_ok"`). The page offers one button per candidate: **Send to growth-pm**, with a small line saying where it is. One click sends it there.
- **`POST /api/command/<id>/choose`** body `{ "pane_id": "w1:p3" }`: **exists** (documented in section 5). The page uses `pane_id` only. A pane that is not a candidate is `400 bad_params` (the page then asks for the list again and shows the message). Answer `{ ok, command }` and a `command` frame follows. Same rules as Approve: not behind the armed switch, one click, never reachable from a spoken word.
- **`GET /api/command/<id>/candidates` (new, asked of the builder).** The page cannot know the candidates today: the router has them (`router.candidates(id)`), but no route or Command field gives them out. This route is one line on top of that (a `candidates` array on the Command would work too, and is a ten line page change; say which you prefer): `{ "ok": true, "candidates": [ { "pane_id": "w1:p3", "name": "growth-pm", "where": "Acme / Growth" } ] }`. `name` and `where` are optional (`where` is the space and tab, so two agents with the same name can be told apart), at most 6 entries, `name`/`where` at most 80 characters, each `pane_id` matching the pane id pattern. Read fresh each time; only panes that still run an agent. A command that is not held: `409 wrong_state`. Unknown id: `404` JSON `unknown_command`. GET with an id in the path is matched against `^[0-9]{1,9}$` like the POSTs. Until it exists, `tools/demo.mjs` serves a stand-in so the morning demo shows the control.
- **A held command that is also on the safety list:** the click on "Send to <name>" counts as the user's OK for both. The button names the exact agent, and the "Why it stopped" line stays above it. **Open question 6.**
- **Degrade:** a plain 404 or 405, or a `501 not_supported`, shows "Not connected yet: the app cannot offer a choice of agents" and keeps Approve and send and Do not send. With `features.choose` false or missing, the page does not ask and draws nothing.
- Re-route (`choose` on a command that was already sent, which rates the first route wrong) is **not offered yet**: the page has Wrong agent and no "send to another agent".

## 9. History, routing accuracy and report sections (all exist)
All three are read only. Each is asked for only when its flag in `features` is true, and shows "Not connected yet" on a 404/405 or `501 not_supported`.

### 9.1 `GET /api/history?limit=50` (`features.history`)
`{ ok, commands: [Command + session], sessions: [{ id, startedAt, endedAt, appVersion }] }`, newest first, `limit` 1 to 500. The app leaves out this run (it is in the log). The page lists the rows: the status word, the rating (Right agent, Wrong agent, Misheard, Not rated), "Session N", the time, who it went to, and a "Why not done" line. "Show more" asks for 50 more up to 200. Read only; rating an old row is not offered (**open question 7**).

### 9.2 `GET /api/accuracy` (`features.accuracy`)
`{ ok, accuracy: { schema: "cc-accuracy/1", generatedAt, rate, totals: { right, wrong, misheard, unrated, routed, rate }, sessions: [ { session, startedAt, endedAt, right, wrong, misheard, unrated, routed, rate } ] } }`, sessions oldest first, no command text.
- The page sorts newest first, works out the rate as `right / (right + wrong)` itself (misheard left out), and draws one stacked bar per session (newest 12), scaled to the longest one. **Right** is solid with a tick, **Wrong** is hatched with a cross, **Not rated** is dotted with a dash: shape, pattern and a word, never colour alone. The counts are written under each bar. The newest session is marked "this run" when its `endedAt` is `null`.
- **Export JSON** shows the app's own `accuracy` object, as received, in a read-only box and copies it to the clipboard when the browser allows. If it cannot copy it says so and the text is there to select.
- The page asks again 300 ms after the user rates a command.

### 9.3 `GET /api/reports` and the `reports` frame (`features.reports`)
`{ ok, reports: { enabled, state: "off"|"none"|"ok", message, sections: [ { id, title, summary, nextMoves: [string], updatedAt } ], checkedAt, changedAt } }`. The same snapshot comes as the `reports` SSE frame on connect and after every change. The page draws one card per section: the title, the summary, **Next moves** as a numbered list. With no section it says "No report yet" (or "Reports are not switched on" for `state: "off"`). After the first load, a section whose title, summary or next moves changed (or that is new) gets an "Updated just now" chip and a ring for 6 seconds (the chip stays with reduced motion) and the live region says "Report updated: <title>". Text is shown as text. Summary 1200, 10 moves of 300 characters, 50 sections.

## 10. Pane and agent actions (`features.paneActions`, new 14 Nov, builder)
Same three routes as section 5 (`GET /api/action/list`, `POST /api/action/describe`, `POST /api/action/run`), same envelope, same armed switch. Every `pane_id` is a herdr pane id such as `w1:p3`; agents are always addressed by their pane id (never by name). Wire names and measurements: `docs/WIRE-ACTIONS.md`.

| action | params (required first) | notes |
|---|---|---|
| `pane.split` | `pane_id`, `direction` (`right`/`down`) | result `pane_info`; the new pane is `result.pane.pane_id` |
| `pane.close` | `pane_id` | **typed confirm** (the pane id or its name). A pane holding an agent, or one the app did not create, also needs `confirmForeign`. Closing the last pane of a tab closes the tab; of the last tab, the workspace (`describe` says which: `closesTab`, `closesWorkspace`) |
| `pane.focus` | `pane_id` | |
| `pane.rename` | `pane_id`, and `label` or `clear: true` | label rules as for tabs (80 chars, no invisible characters) |
| `pane.zoom` | `pane_id`, `mode?` (`on`/`off`/`toggle`, default toggle) | result `pane_zoom` (`zoom.zoomed`) |
| `pane.resize` | `pane_id`, `direction` (`left right up down`), `amount?` (0.01 to 0.5) | |
| `pane.swap` | `source_pane_id`, and `target_pane_id` or `direction` | |
| `pane.move` | `pane_id`, `destination` (`tab`, `new_tab`, `new_workspace`), `tab_id` + `split?` for `tab`, `label?` for `new_tab` | the pane gets a **new id** (`result.move_result.pane.pane_id`) |
| `pane.read` | `pane_id`, `source?` (`visible`, `recent`, `recent_unwrapped` (default), `detection`), `lines?` (1 to 1000, default 50) | **read only: works while disarmed.** `result.read.text` is untrusted terminal text: show it with `textContent`. Cut to 100000 characters (`read.cut: true`) |
| `pane.send_text` | `pane_id`, `text` (at most 4000, no control characters except tab and line break) | see the confirm rules below |
| `pane.send_keys` | `pane_id`, `keys` (1 to 16 names: `Enter Tab Space Backspace Delete Up Down Left Right Home End PageUp PageDown F1-F12`, one printable character, `esc`, `C-x`, `ctrl+x`, `M-x`, `alt+x`) | see the confirm rules below |
| `agent.start` | `pane_id` (an idle shell with no agent), `kind` (one of the 24 herdr kinds), `name` | **always typed confirm.** Starts a real program in the pane. No arguments can be passed |
| `agent.rename` | `pane_id`, `name` | herdr refuses with `agent_launch_pending` for a few seconds after a start |
| `agent.prompt` | `pane_id`, `text` (at most 8000) | submits the text to an idle or working agent |
| `agent.wait` | `pane_id`, `timeout_ms?` (100 to 60000, default 10000), `until?` (list of `idle working blocked done`) | **read only.** Ends in `herdr_error` with `herdrCode: "timeout"` if the state is not reached |
| `agent.explain` | `pane_id` | **read only.** `result.explain` is herdr's rule evidence |

**When the typed pane id is needed (`confirm`).** `describe` answers every pane action with `confirm: { required, reason, type, blocked }`. `type` is the text the user has to type back (the pane id; the pane's name is accepted too). `reason` is plain words for the box. Required for: `pane.close`; `agent.start`; any `pane.send_text` or `pane.send_keys` to a pane with **no agent** (it would go to a shell); any send to a **blocked** agent, which is `blocked_confirm_required` and `blocked: true` (what is typed would answer its approval prompt); `pane.send_keys` with `esc` or any Ctrl/Alt key; `pane.send_text` with a line break. `agent.prompt` needs it only for a blocked agent. Everything else (split, focus, rename, zoom, resize, swap, move, rename agent, a plain prompt, ordinary keys to an idle agent) is one click while armed.
- `GET /api/action/list` entries in this group also carry `readOnly` (runs while disarmed) and `mayNeedConfirm` (the confirm depends on the target or the text; ask `describe`). `needsConfirm` is true for `pane.close` and `agent.start`.
- `describe` never repeats the text or keys that would be sent.
- Pane ids come from the model: a pane that is not in it is `unknown_target`; an agent action on a pane with no agent is `unknown_target` ("holds no agent"). A pane just created by `pane.split` is accepted for a moment before the model shows it.

## 11. What the drawer does with section 10 (designer, 14 Nov)
The page reads `GET /api/action/list` once per features load and builds the Read, Prompt, Keys and Layout tools from it. Nothing about a pane action is hard-coded except where it goes (Read: `pane.read`; Prompt: `agent.prompt`, else `pane.send_text`; Keys: `pane.send_keys`; every other `pane.*` and `agent.*` entry is a card in Layout).
- **Params.** Drawn by `type` (`string`, `boolean`, `integer`, `number`, `string[]`). `pane_id` and `source_pane_id` are filled from the open pane. A param of any other type that is required leaves the action out. Optional params sit under "More options"; if nothing is required, all are shown.
- **Ask: `values` on a param.** The list gives the type name only (`string` for `direction`, `source`, `mode`, `destination`, `kind`), so the page keeps a fallback table of the choices in section 10 (`FALLBACK_VALUES` in `ui/app.js`). If a param carries `values: ["right","down"]` (or `[{value, label}]`) the page uses that instead, and the fallback can go. A `keys` param may carry `values` too, to name the key buttons; an entry (or an action-level `destructiveKeys`) may mark a key as needing the typed id.
- **Write flow.** On every change to a form the page calls `POST /api/action/describe` (about 250 ms after typing) and shows `title` and `detail` as text under "What will happen". It never calls `run` for a write before the matching description has arrived (a first press after an edit only fetches it). If describe fails or the route is missing, nothing is sent.
- **Confirm.** `description.confirm.required === true`, or `destructive`/`needsConfirm` on the list entry, or a `.close` action, opens the typed box. The box says `confirm.reason`. What the user types goes in `confirm`. If a `run` still answers `confirm_required` or `blocked_confirm_required` (the pane changed after the description) the box opens with that message. `foreign_confirm_required` is handled as for tabs.
- **Keys.** The page marks Esc, `ctrl+x`, `C-x` as "asks first" itself (plus anything the app marks) and asks for the typed id for them whatever `describe` says. At most 16 keys per send, as the app takes. The default buttons are enter, esc, tab, up, down, left, right, backspace, ctrl+c.
- **Read.** `pane.read` runs with `POST /api/action/run` and no armed switch (`readOnly: true` in the list). Params: the chosen `source` (default `recent_unwrapped`) and nothing else unless the app lists more. The answer is read from `result.read.text`, then `result.text`. If run answers `not_armed` for a read the page says so and stops polling.
- **Read-only actions with no tab of their own** (`agent.explain`, `agent.wait`) get a card in Layout with no description step and no armed lock. Their `result` is shown as JSON text.
- **Candidates on the command.** `Command.candidates` (`[{pane_id, name}]`) is read as soon as it is there. A null `name` is filled in from the board (the agent's name or kind, and "space / tab"). The page asks `GET /api/command/<id>/candidates` only when the command has no `candidates`.
- **Not done on the page:** `pane.move` and `pane.swap` take a typed pane id in a box (no picker of the other panes), and the page does not follow a moved pane to its new id.

## 11. Server, layout, worktree, machine and notification actions (new 14 Nov, builder)
Always listed by `GET /api/action/list` in the app (the same three routes and envelope as sections 5 and 10). Groups: `server`, `integration`, `machine`, `layout`, `worktree`, `notification`. The full map of what herdr offers, what the app does with it, and what is left out on purpose is `docs/COVERAGE.md` (and `docs/coverage.json`, made by `node tools/coverage.mjs`).

**Reads (work while locked, `readOnly: true`):**
| action | params | result |
|---|---|---|
| `server.status` | none | `{ type: "server_status", version, protocol, capabilities }` |
| `server.agent_manifests` | none | herdr's `agent_manifest_status` |
| `integration.list` | none | `{ type: "integration_list", integrations: [ { target, label, command, available, state } ] }` |
| `machine.list` | none | `{ type: "cli_result", value: [ ...saved SSH machines ] }` (from `herdr machine list --json`) |
| `machine.status` | none | same shape, from `herdr machine status --json` (checks each machine without asking for a password; up to 20 s) |
| `layout.export` | `tab_id` or `pane_id` or neither (focused tab) | `{ type: "layout_export", layout: { workspace_id, tab_id, zoomed, focused_pane_id, root } }`, root is a tree of `{type:"pane", pane_id, cwd, label?}` and `{type:"split", direction, ratio, first, second}` |
| `worktree.list` | `cwd` or `workspace_id` (one of them) | `{ type: "worktree_list", source, worktrees: [...] }`. Opens nothing. |

**Writes (armed):**
| action | params | confirm |
|---|---|---|
| `layout.apply` | `root` (layout tree, see below), then either `workspace_id` (+ `tab_label?`) to open a **new tab**, or `tab_id` to **replace** that tab; `focus?` | A new tab is one click. With `tab_id` the old tab and **its panes are closed** (measured: the tab gets a new id): typed tab id or label, and `confirmForeign` for a tab the app did not create or that holds panes the app did not create. `describe` returns `replacesTab`, `willClose: { panes, agents }`, `willCreate: { panes }` and plain words in `detail`. |
| `worktree.create` | `cwd` (the repository), `branch`, `base?`, `path?`, `label?`, `focus?` | typed branch name. Makes a git branch and a checkout folder and opens it as a workspace (herdr may also open the source repository as a workspace). |
| `worktree.remove` | `workspace_id` | typed workspace id or label. **Only a worktree this app created in this run**, otherwise `403 not_allowed`; no `force`. Deletes the checkout folder; the branch stays. `describe` has `ours: true/false`. |
| `server.reload_config` | none | typed `reload` |
| `notification.show` | `title`, `body?` (one line, 200 chars), `sound?` (`none done request`) | none (armed only). herdr answers `shown: false` when its notifications are off. |

**Layout tree (`layout.apply` `root`).** `{type:"pane", label?, cwd?}` or `{type:"split", direction:"right"|"down", ratio:0.1..0.9, first, second}`. At most 16 panes and 6 levels. A pane node with `command`, `env` or `pane_id` is `400 bad_params` (a command in a layout would start a program).

**Never exposed, on purpose** (these names answer `unknown_action`): `server.stop`, `update`, `channel set`, `config reset-keys`, `machine add / remove / enable / disable / reconnect`, `session stop / delete`, `integration install / uninstall`, plugins, `command.invoke`, the pane report/release agent calls. Reasons are in `docs/COVERAGE.md`.

## 12. Files that go with the next command (`features.attachments`, 15 Nov)

Source: `core/attachments.mjs`, tests `tests/unit/attachments.test.mjs` (AT01 to AT15).

- `GET /api/attachments` answers `{ ok, enabled, max, items: [{ id, name, path, size, kind: "image"|"folder"|"file" }] }`. With the feature off: `enabled: false`, no items.
- `POST /api/attachments` with `{ act: "add", path }` (an absolute path on this Mac; a file in a temporary folder is copied into the app's own `attachments` folder and that copy is listed), `{ act: "remove", id }` or `{ act: "clear" }`. Answers the same shape as the GET, plus `item` for `add`. Refusals: `400 bad_params` with `field: "path"` or `"act"`, `409 wrong_state` (file gone, list full, id not in the list), `413 too_large`, `501 not_supported`.
- `attachments` frame on `GET /events`: the same shape as the GET, once on connect and after every change.
- Bytes with no path (a pasted image) do not go over HTTP. The app window's preload (`electron/preload.cjs`) gives the page `window.ccFiles.pathOf(file)` and `window.ccFiles.save(name, bytes)`; `save` reaches `addBytes` in the main process, which accepts it only from the main window on the bridge's own origin.
- When a command is sent, the list is taken (emptied) and travels as `files: [{ name, path }]` on the command row. The dispatcher adds one sentence with the quoted paths to what the Spaces Orchestrator receives.

## 13. Phone door (`features.phone`, 28 Nov)

Source: `phone/control.mjs`, `phone/gate.mjs`, `phone/devices.mjs`, `phone/tailscale.mjs`; tests `tests/unit/phone_*.test.mjs` (PD, PG, PC, PT, PA).

Desktop API (this bridge, section 1 rules):

- `GET /api/phone` answers `{ ok, supported, enabled, running, port, problem, tailscale: { installed, running, name, serving, public }, address, setup, devices: [{ id, name, createdAt, seenAt }], max, code: { active, until } }`. The pairing code is never in this answer or in the `phone` frame.
- `POST /api/phone` with `{ act: "on" | "off" | "code" | "cancel" | "remove", id }`. `code` answers the same shape plus `pairing: { code, until }`, once. 409 `wrong_state` when the door is off or Funnel is on; 501 without the phone part.
- `phone` frame on `GET /events` after every change.

Phone door (its own server, `127.0.0.1:47650`, reached through `tailscale serve`):

- Answers only for `127.0.0.1:<port>`, `localhost:<port>` and this Mac's ts.net name, and that name only while `tailscale serve` forwards to the door and Funnel is off.
- `GET /`, `/app.js`, `/app.css`, `/icon.svg`, `/manifest.webmanifest`: the phone page. `GET /api/session` answers `{ ok, paired, name }`.
- `POST /api/pair` with `{ code, name }` sets the cookie `cc_phone` (HttpOnly, SameSite=Strict, Secure off loopback). Every other call needs it: `GET /api/board`, `GET /api/commands`, `GET /events` (frames `board`, `commands`), `POST /api/command` with `{ text }` (at most 2000 characters), `POST /api/forget`.
- Every POST needs the page's own origin and JSON; 5 writes a second per phone; bodies up to 16 KB.
- There is no call that approves a held command, runs an action, changes a setting or reads a file.
