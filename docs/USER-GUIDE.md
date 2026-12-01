# Command Center: a one-page guide

You talk to the Secretary. It works out which space, tab and agent should get your words, and tells you what happened.
You use two things: the **pill** (a small mic on the edge of your screen) and the **main window** (the map, the board and a log).
Reading always works. Changing anything has a lock on it (see "The armed switch").

## Starting, and your herdr session

The app sits on top of herdr. When it starts it looks for your **latest running herdr session** (your default one if it runs), opens it in **Ghostty** (unless a Ghostty window already shows herdr: then it opens nothing and uses that one) and shows the same session live in its window. If no session is running it starts a **new one from scratch** (named like `cc-261114-1631`), opens it in Ghostty and the welcome tour explains how to work in it: open a space, start agents, choose the Secretary, talk. **Open in Ghostty** in the tour (or Cmd+Shift+G in the menu) opens it again.

## The welcome tour

Shown once, then any time from **How it works** at the top. Five short steps: what the app is, who does what (You, Secretary, space, tab and orchestrator, agent), talking to it (with the microphone button), staying in control, and spaces. **Skip** is on every step, and Esc skips too.

## The map

The map is the first thing in the window. It never shows everything at once, so it stays readable with many tabs and panes.

- **Overview.** You, the Secretary and every space. A space shows how many agents it has, and a red **! n** when n of them are waiting for you. Each agent is a small coloured dot around its space (blue working, red waiting for you, green done, grey idle).
- **Open a space.** Click it, or press the left and right arrow keys. Only that space unfolds: its tabs fan out, and each tab's agents fan out again. The other spaces dim. Click a tab or an agent for its card (status, chain, what it is doing, its folder, the next move).
- **Go back.** Esc (click the map once so it has the keyboard), a click on empty space, or the line at the top (**All spaces › Space › Tab**).
- **Waiting for you · N.** The red button at the top right jumps to the next waiting agent, wherever it is.
- **Drag** to turn, **scroll** to zoom. The ball at the bottom left shows what the microphone is doing (idle, listening, working, sent, needs you). It is not a button: you talk with the big mic in the command panel, the pill, or Option+Space.
- Names that are only dashes (herdr's divider lines) are left out, see "Spaces" below.

### The prompt travelling inside the map

The middle node of the map is the **Spaces Orchestrator**. The herdr space that holds that agent is not drawn a second time; every other space keeps its herdr name (the Secretary space is called Secretary). Click the middle node to see the herdr space, the agent and what it is doing. When a command goes through, a light runs from You to the middle node. When the orchestrator answers with where it sent the prompt (for example "Growth > Captions > web-lead"), a glowing arc carries the prompt from the middle node (Spaces Orchestrator) to that agent, and a caption at the bottom right of the map names the agent and the words. If that space is not open the light lands on the space. If the reply names no agent, only the orchestrator pulses. Commands that name an agent directly keep the plain Secretary-to-agent light. With "reduce motion" on, the arc is drawn without the moving light.

### The to-do drawer

When a space is open, a drawer appears on the right of the map with that space's to-do list, organised by tab: one block per tab of that space (a to-do always belongs to a tab; there is no whole-space block). Each tab block shows the tab's status and which agents are waiting for you. Tick a box when it is done, press **x** to remove a to-do, or type in the box and press **Add**. Click a tab's name to select it on the map. A to-do from before this change (saved without a tab), or one whose tab was renamed or closed, shows in a last block, **Not on a tab**, where it can still be ticked or removed. **Close** (or Esc) closes the space and the drawer.
The list is kept by space and tab **name**, as plain text in the app's own data folder (`todos.json`), so it survives restarts. Nothing in it is sent to any agent.

## Spaces: open, close, look inside, hide

At the bottom of the page, **More**, then **Spaces**. Opening, closing and hiding live here; the board above is for reading.

- **Open a space**: type a name, press the button. It appears in herdr and Ghostty at once. Needs Armed on.
- **Look inside**: tabs, agents and the last lines the busiest pane printed (refreshed every 3 seconds).
- **Close space**: you type the space's name to confirm; everything inside it ends. Needs Armed on.
- **Show dividers**: herdr lets you name a space `-----` to draw a line in its sidebar. Those are left out of the map, board, counts and notifications by default. Tick **Show dividers** to see them.
- **Hide from Command Center**: on any space. It only hides it here (nothing changes in herdr or Ghostty, no Armed needed). Hidden spaces are listed under **Hidden by you** with **Show again**. The choice is remembered between runs.

## Notifications

macOS banners, shown only while this window is not in front. In **More**, **Notifications**: *My commands* (needs your OK, done, not done), *Agents waiting for me*, *Agents that finished* (off by default, it is noisy with many agents) and *Problems* (herdr stops answering, microphone blocked). **Send a test notification** checks it. The first time, macOS asks to allow notifications: answer Allow.

## The menu bar and the microphone

- **Settings** (Cmd+,) opens the voice settings. **File, Microphone** lists your inputs with the current one ticked. If the default input is a virtual one (for example a remote-desktop sound device) the page warns you and offers **Use MacBook Pro Microphone** (your built-in one).
- **Allow microphone and speech** asks macOS for both permissions. They are two separate lists in System Settings, Privacy and Security (Microphone, Speech Recognition). If one says "not asked yet" while the other is on, press the button again and answer Allow to both.
- Under **Voice settings** in the main window: microphone, language, and the on-device switch.

## The pill

The real pill, from the running app: idle, hearing you, heard, and needs your OK. The pill in these pictures sits on the left screen edge.

Mic blocked, Listening and Problem look like the others, with their own word and shape:

| What you see | What it means | What you do |
|---|---|---|
| A small mic | Idle. Not listening. | Click it, or press **Option+Space** from any app. |
| **Listening**, green bars | The mic is open. | Speak. |
| **Hearing you** | Your words are showing as you speak. | Click the mic again when you are done. |
| **Heard**, blue "Sends in 3 s" | Your words are ready and the timer is running. | Do nothing and it sends. Or press **Cancel**, **Edit** or **Send now**. |
| **Needs your OK**, red | The words touch something on the safety list. There is no timer. | Press **Approve and send**, or **Cancel**. |
| **Mic blocked**, dashed | macOS is not letting this app use the mic. | **Open System Settings**, or **Type instead** in the main window. |
| **Problem** | The recogniser stopped. | Edit what was heard, or try again. |

The pill sits flat against the screen edge. Audio is never saved, only the text.

## Speaking a command

1. Click the mic, or press Option+Space. In the main window you can also press and hold the big mic while you speak, and let go to stop.
2. Say it in plain words: "Tell the Growth tab to draft the captions", "What is blocked right now?", "Remember to check the refund on Monday."
   Dictation uses **Apple's newer on-device engine** (SpeechAnalyzer, macOS 26) whenever its model for your language is already installed on the Mac (English is). Audio stays on the Mac, nothing is downloaded or paid for, and this engine needs only the Microphone permission. For a language whose model is not installed (for example Spanish) the older Apple engine is used instead. Voice settings says which engine ran last.
3. Your words show up as you speak. **Pauses are fine**: if you stop to think, the microphone stays open and what you say next is added to the same command, not a second one. The listening limit is 3 minutes.
4. When you are done, press **Send** (or click the mic, or Option+Space). The microphone stops and the command goes **at once**: no pause, no countdown. If the words are on the safety list (delete, push, email, pay ...), nothing is sent until you press **Approve and send**.
5. It goes to the log. You do not pick a kind (Do, Ask, Remember) or a target. The Spaces Orchestrator decides. Open **Details** only if you want to change it. It then says "Changed by you".

When you press **Send**, the words leave the box (they are in the Command log) and move into **History**, a small drawer under the box that stays closed until you click it. It lists the prompts you sent, newest first, with the time and kind. **Use again** puts one back in the box (it does not send it), **x** removes one, and **Clear history** needs a second click to confirm. History is kept as text only (never audio) in `prompts.json` in the app's data folder, up to 200 prompts, so it survives restarts.

You can also type in the box and press **Send** (or Ctrl+Enter). Typed text goes at once too, and flagged words still wait for your click.

### Sending screenshots and files with a command

Drop a screenshot, a file or a folder **anywhere on the window**. You can also paste an image into the box (after Cmd+Ctrl+Shift+4), or press **Attach files**. Each one shows under the box with its name and a **Remove** link.

- They go with your **next** command, spoken or typed, and then the list empties. Up to 10 at a time.
- The agent does not get the file itself, it gets the **exact path** on this Mac, so it can open the file. The Spaces Orchestrator is told to hand the paths to the agent that gets the task.
- A normal file is passed on where it is (nothing is copied). A screenshot dragged from the corner thumbnail, or a pasted image, has no lasting place of its own, so the app keeps a copy in `~/Library/Application Support/herdr-command-center/attachments/` and passes that path on. Copies older than 30 days are removed when the app starts.
- The log row of the command says **Attached:** and the file names.
- This works in the Command Center app window. In a plain browser tab the page cannot learn where a file is, and says so.

### Where the prompt goes

Sending is **on** in the packaged app. A command that names an agent ("tell web-lead ...") goes straight to it. A command that names none goes to the **Spaces Orchestrator**, an agent in its own space, also called "Spaces Orchestrator" (its role brief is `docs/agents/spaces-orchestrator-brief.md`). It decides the space, tab and agent, and answers in the log. If two agents could fit, the command is held as **Needs your OK** and you pick. An agent that is blocked waiting for you is never typed into.
Change the receiving agent under **More > Send prompts to** (a name or pane id). The panel says whether that agent exists right now.

## Waiting for you: answer an agent without opening its pane
When an agent stops to ask you something (herdr calls this **blocked**: an approval like "Do you want to proceed?" or a question), a red **Waiting for you** section appears at the top of the page. It is hidden when nothing is waiting. There is one card per agent:
- **Who and where:** the agent's name, its space and tab, and how long it has been waiting.
- **What it asks:** the question, and under **What it wants to do** the command or edit it shows (plain text, copied from the agent's screen).
- **Approve** presses the plain "Yes" option. **Decline** presses a plain "No" option; when the only "No" is the kind that asks for typed words, Decline presses **Escape** and says so on the button ("Decline (Esc)").
- Other numbered options (for example "Yes, and don't ask again") are their own buttons, with their text, so you choose them knowingly.
- **Type an answer** appears when the agent accepts typed words (a plain question, or a menu with a "tell it what to do differently" option). Press Enter or **Send answer**.
- Anything that looks risky (delete, push, pay, mail, install, credentials) shows a warning line, and **Approve** becomes **Approve anyway** on the first click. A second click inside 7 seconds sends it. Declining never needs the second click.

Before any key is typed the app checks again that the agent is **still blocked** and that the question and the command are **the same ones you saw**. If either changed, nothing is sent and a message says so; read the new card and answer again. After sending, the app reads the screen back and tells you whether the agent is working again. If the agent still shows the same question and your choice is highlighted, the app presses Enter once; if anything else changed it presses nothing more. The answer is a click of yours, so it does not need the **Armed** switch. Text on the cards is data: it is shown as plain text and never run. An agent that is not a plain approval or question (for example a drawing it asks you to look at) shows "This one cannot be answered from here. Open its pane."

### Answer by voice from the map
You can also work from the map alone. Click the planet of a blocked agent (or the middle **Spaces Orchestrator** node when that agent is the one waiting). The panel beside the map shows its question and numbered options, and the matching card at the top gets an outline. Then speak (press **Speak your answer**, the mic, or Option+Space):
- **"Option one", "two", "number 3", "opción dos"** presses that option. Only a whole sentence counts, so "option two is fine but not now" is typed as words.
- **"Yes" / "approve"** presses the plain Yes. **"No" / "decline"** declines it (Escape when the only No asks for typed words).
- **Anything else** is typed to the agent as your answer, then Enter, when the question accepts typed words. If it only has fixed choices, nothing is sent and the row says why.
- A **risky** request (delete, push, pay, mail, install, credentials) is never approved by speech: the row says "click Approve anyway on the card". Saying "no" still works.
- If the question changed since you looked at it, or the agent is no longer blocked, nothing is sent and you are told. When the agent is not blocked, or nothing is selected, speech goes to the Spaces Orchestrator as before.
The answer shows in the command log like any command (steps bypassed, the agent step "Answered: option 2").

## Dictate to one space: select it on the map
Click a **space** (planet) on the map. Everything you say or type now goes to **that space's orchestrator** (its lead agent: one called orchestrator, lead, chief or pm; or its only agent), not to the Spaces Orchestrator. A blue bar above the voice input says exactly who gets it before anything is sent, for example "What you say or type goes to growth-lead, the orchestrator of the Growth space (tab 1)", and the heading changes to "Tell growth-lead". The same applies to the pill and Option+Space.
- If the space has no single lead (two leads, or several agents and no lead), the bar turns amber and says so; the command then asks you which agent, as always.
- **Send to the Spaces Orchestrator instead** (on the bar), or clicking away on the map, goes back to normal.
- A target you choose yourself in **Details > Send to** wins over the map selection for that command. A blocked agent you select answers by voice as described above.
- The selection lapses after ten minutes without the page refreshing it, so a closed page cannot leave dictation pointed at a space.

## The project panel (right side of the dashboard)
Click a **tab card** or a **space header** on the dashboard. The card or header gets a green outline and a panel opens on the right. Selecting also points what you say or type at it, exactly like selecting on the map (the blue bar above the voice input says who gets the words).
- **A space:** an overview with one row per tab: its project folder, the latest render as a small picture, how many apps are running, and the title of what was asked. Click a row to open that tab.
- **A tab:** three views.
  - **Live app:** a running app of that project, shown inside the panel so you can click through it and test the feature. It lists only servers that are already running and were started from the project's folder (it never starts anything). If the app refuses to be shown inside another page, the panel gives its address to open in your browser. **Reload app** loads it again after an agent changed something.
  - **Latest render:** the newest screenshot-like picture in the project folders, or in the `screenshots` folder next to them (a task folder keeps its shots next to the worktree). Icons, logos and build output are ignored. Click the picture for full size.
  - **What to test:** the newest `brief.md`, `fix-brief.md`, `task.md` or QA brief next to the project (or, only if there is none, a plan or build note), as a plain list. It is the newest file found, not a record of what the agents are doing right now.
- A tab whose agents run from your home folder has no project folder, and the panel says so. The panel refreshes itself every few seconds while open. Reading only: nothing in the project is changed.

## Tooltips
Hold the cursor over any button (or tab to it) and a small note says what it is for. Escape hides it.

## Every prompt is understood first
No agent ever receives your raw words. Whatever you type or dictate goes to the **Spaces Orchestrator** in an envelope with your words, the destination you fixed (if any) and the instruction to understand it, fix dictation slips and write a clear task. It sends the task on, and replies in three lines: what it understood, where it went (space > tab > agent), and the status.
- **Details > Send to** is obeyed: a pane, tab or space you pick there is the fixed destination, for typed and spoken commands alike (it lapses after 10 minutes, like a space selected on the map). The order is: a target on that very command, then Details > Send to, then the space selected on the map, then the Spaces Orchestrator decides.
- If the Spaces Orchestrator is not set or not there, or the destination you fixed is gone, **nothing is sent** and the row says so.
- Answers to a blocked agent (the Approve/Decline buttons, the typed answer box, "option two") are keystrokes for an approval dialog, not prompts, and still go straight to that agent.

## The To-do drawer: second brain, Notion and your tabs
Under the voice input there is a **To-do** drawer, separate from **History** (History keeps the prompts you sent; To-do shows what is still open). Its title shows how many items are open across three sources. The drawer only reads; it never writes to the vault or to Notion.

**1. Second brain** (the Obsidian vault at `~/Desktop/second-brain`)
- Every open checkbox (`- [ ]`) on the pages under `projects`, on `tasks.md`, and on the `todo-*` pages in `notes`, grouped as **Projects** and **Tasks**, one block per page. The folder and the sources are set in `core/vault_todos.mjs`.
- Limits: pages over 600 KB are skipped, at most 200 items per page and 800 in all. Lines are only as current as the page.

**2. Notion**
- Every unticked to-do on the Notion pages you choose, with the heading it sits under. Sub-pages and databases inside a page are not opened.
- The app needs its own read-only connection, because Notion gives no access without one. To connect:
  1. In Notion: Settings > Connections > Develop or manage integrations > New integration. Name it "Command Center", give it **Read content** only, and copy its secret.
  2. On each page to show: the `...` menu > Connections > add "Command Center".
  3. In Terminal, save the secret in the macOS Keychain (it asks you to paste it, and it is never written to a file): `security add-generic-password -s herdr-command-center -a notion-token -w`
  4. List the pages in `~/Library/Application Support/herdr-command-center/notion.json`, as `{"pages": ["<page link or id>"]}` (at most 10).
- Until then the drawer says "Notion is not connected yet". The app only sends read requests to `api.notion.com`, at most once a minute while the drawer is open.

**3. Your tabs**
- The to-dos you added to a tab in this app ("To-do by tab" on the map), grouped by space and tab. Tick or remove them there.

Done items are counted but not listed. The drawer refreshes about once a minute while open.

## What each status means

> **Sending is on in the packaged app** (since the evening of 14 Nov): a command really goes to a herdr agent, by default the Spaces Orchestrator.
> Saved history, routing accuracy and space reports are still off and say "Not switched on in this build".

Each command in the **Command log** has one status. Every status has a shape and a word, never colour alone.

| Status | Meaning |
|---|---|
| **Queued** | The Secretary has it and has not started. |
| **Seen** | The Secretary read it and is working out where it goes. |
| **Needs your OK** | It is on the safety list and waiting for your click. Nothing is sent until you press **Approve and send**. |
| **Sent** | It reached an agent. The agent is working on it. |
| **Done** | The agent finished. The last lines of its reply are shown. |
| **Not done** | It did not happen. The reason is written under it, for example "the agent is blocked on an approval". |
| **To-do** | A "Remember" note. It stays in the log and nothing is sent to any agent. |

The five dots under a command show its route: Secretary, Space, Tab, Orchestrator, Agent. A dashed dot was skipped. If the
Secretary picked the wrong agent, press **Wrong agent**. If it misheard you, press **Misheard**. That tells us which one it was.

## When more than one agent fits

> Not switched on in the app you open today (it needs sending to be on). Seen working only in `npm run app:demo`.

If your words could go to two or more agents, the Secretary does not guess. The command waits under **Needs your OK** with a line "More than one agent fits. Pick one:" and one button per agent, with its space and tab under the name. One click on **Send to <agent>** sends it there. **Do not send** cancels it. Approve alone cannot choose.

## History, routing accuracy and space reports (in More, except the reports)

> **Read this first: these three parts are not switched on in the app you open today.**
> In `npm run app` and in the packaged .app the history store and the reports folder are off, so **History**, **Routing accuracy** and **Space reports** show the box
> "Not switched on in this build" and nothing else. Nothing is broken. They work in `npm run app:demo` (made-up data) and in the tests.

Below the log:
- **Routing accuracy** shows, for each run of the app, one bar: Right agent (solid, tick), Wrong agent (hatched, cross), Not rated yet (dotted, dash). The big number is Right divided by Right plus Wrong. Misheard is not counted. **Export JSON** shows the numbers as text you can copy.
- **History** lists commands from earlier runs. It is read only.
- **Space reports** (near the top of the board) show one card per space: a short summary and numbered Next moves. A card that just changed has an "Updated just now" tag for a few seconds. With no report yet it says so.

## The armed switch

Open any tab on the board to see its drawer. At the top is **Armed**.

- **Off** (the normal state): you can read everything, including pane text. Every change is locked and greyed out: new tab, rename, move, focus, close, and anything you would send to a pane.
- **On**: the buttons work, and a countdown shows how long is left. It starts at 5:00 and switches itself off at 0:00.
- Closing a pane, tab or workspace asks you to **type its id** first. Sending Esc or Ctrl+C to a pane asks the same.
- Only you can turn it on, with a click. Speaking never turns it on.

## The pane drawer: Read, Prompt, Keys, Layout

Click a tab on the board. Its drawer opens beside the board (over it on a narrow window). At the top is a row of buttons, one per pane in the tab. The pane you pick is the one every tool below acts on. Each tool shows only if the app offers it. If it does not, the tab says "Not connected yet".

- **Read** shows the text of the pane, as plain text. Choose where to read from: the visible screen, recent lines, recent lines unwrapped, or what herdr detects. It refreshes by itself every 3 seconds while this tab is open. Reading works with the armed switch off, because it changes nothing.
- **Prompt** is a box for what the agent should do. Under it, "What will happen" is the app's own description of the send, shown before you can press the button. For an agent pane it sends a prompt. For a plain shell pane it types the text and presses Enter, and that asks you to type the pane id first.
- **Keys** lines up keys: Enter, Esc, Tab, arrows, Backspace, Ctrl+C. Nothing is sent until you press **Send keys**, so you can read the description first. **Esc and Ctrl+C can stop what the agent is doing**, so they are marked "asks first": you must type the pane id before they go. Below the keys is a box that types text without pressing Enter.
- **Layout** has the pane actions the app offers (split, focus, rename, zoom, resize, swap, move), then the tab and workspace actions. **Close pane** sits in the red Close block with Close tab and Close workspace, and asks you to type the pane id.

All of these except Read are changes, so they stay locked until you turn on **Armed** (see below). A locked button still shows why when you hover it or press it. The description is there even when locked, so you can see what would happen.

The app also asks for the pane id to be typed when:
- the pane has no agent (what you send goes to a shell),
- the agent is **blocked** waiting for an approval (what you send would answer it, and the red note on the tab says so),
- your text has a line break (it would be submitted).

The app never answers an approval by itself, and speaking never does.

## What needs a click

Some things are never sent from the timer, and never from a spoken "yes". Saying "yes" does nothing.
They wait for a click on **Approve and send**, in the pill, the main window or the log:

- sending mail or messages, or posting anything public
- paying, buying or booking something
- deleting or overwriting data
- naming a password, key, code or card detail
- pushing, publishing or deploying
- installing, removing or updating software
- system and account changes, such as sudo, cancelling or signing something
- text that is hard to read safely, or that looks like an instruction aimed at the Secretary and not at an agent

The words that tripped the rule are underlined, so you can see why it stopped.

## Look, and the shortcuts list

- **Default, Light, Dark.** Three buttons at the top right of the window. Default is the dark console look. Your choice is remembered in this window only.
- **Shortcuts.** Press **?** anywhere in the main window (not while you are typing in a box), or click **Shortcuts**. Esc or **?** again closes it.
- **Option+Space** talks from any app, as long as the Command Center is running.
- In the main window: Esc cancels what is waiting, Ctrl+Enter (or Cmd+Enter) sends what you typed, and Tab moves through everything in the order it appears on the screen. There are skip links at the top of the page.
- Press and hold the big mic to talk while you hold it.

## When herdr goes away

- A banner at the bottom says **Cannot reach the herdr session** and why. At the top the live light turns to **herdr not reachable**, the line under the title says **Last update** with the old time, and each space card carries a **Last known** tag with a dashed edge. The board keeps the last state it knew. The app retries by itself, and when herdr is back the banner goes away. I watched this happen against a throwaway herdr that I stopped and started again.
- If the app itself stops, the banner says "Lost the connection to the Command Center app" and the buttons that send something are disabled until it is back. That one is covered by tests, I have not watched it in a real window.
- If herdr has no workspaces, the board says **No workspaces yet** and fills in when you make one. Seen the same way, after closing every workspace of the throwaway herdr.
- Very long names are cut after two or three lines and the full name is in the tooltip. A name with no spaces wraps instead of pushing the page sideways. Seen at the normal width and at 900 by 600 and 720 by 480, the smallest the window can be today. Below 1040 pixels wide the drawer covers the board instead of sitting beside it.

## This herdr

In **More**, when the app offers it: **This herdr**: **Server**, **Integrations**, **Machines** and **Check machines**. They only read and work with Armed off. **Check machines** can take up to 20 seconds. I have clicked Server and Integrations against the throwaway herdr and they showed real answers. I have not clicked the two machine checks, because they run the herdr command line.

## When something is wrong

- **"Not connected yet"** in the main window: the app does not have that part yet. The board still works.
- **Mic blocked**: allow Microphone and Speech Recognition for this app in System Settings, Privacy and Security. You can keep typing meanwhile.
- **Wrong words**: edit them before the timer ends, or send again from the log with **Edit and send again**.
- **Language and privacy**: the language follows your Mac. "On this Mac" recognition keeps speech on the machine. If you turn it off, speech may go to an online service while you talk.

## Using the Command Center from your iPhone

The phone is a second way in to the same app: you say or type a command on the phone, it takes the same route as one typed on the Mac, and the replies show on the phone.

How it connects:

- The Mac app has a "phone door": a small server that listens on the Mac itself only. It is off until you turn it on.
- Tailscale carries your phone to that door over your own private network, with HTTPS. Nothing is opened to the internet. Tailscale Funnel (the public option) must stay off; if it is on, the door refuses to answer.

Set-up, once:

1. Open Tailscale on the Mac and on the iPhone, signed in to the same account.
2. In the Mac app, open the Phone drawer and press Turn on. The drawer shows which steps are done.
3. Run the one command the drawer shows, once, in Terminal: `tailscale serve --bg --https=443 http://127.0.0.1:47650`. If Tailscale says HTTPS is not enabled, turn on HTTPS certificates in your Tailscale admin page and run it again.
4. Press Pair a phone. The drawer shows an address and a code that is good for 5 minutes and for one phone.
5. On the iPhone, open that address in Safari, type the code, then use Share, Add to Home Screen.

On the phone:

- Talk fills the box with what you said; check it and press Send. If Talk is not there, use the microphone key on the keyboard.
- "Commands and replies" shows each command, where it went and what the agent answered.
- "Waiting for you on the Mac" lists commands that need your OK (mail, payments, deletes, pushes, installs). They can only be approved on the Mac.
- Board shows your spaces and agents and which ones need you.

To remove a phone, press Remove next to it in the Phone drawer, or Unpair this phone on the phone. Turning the door off stops every phone at once.
