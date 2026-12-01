# herdr Command Center

A desktop window for [herdr](https://herdr.dev). It shows every workspace, tab, pane and agent of a herdr
session on one live board, and lets you send work to your agents by typing or by speaking.

It is an early release (0.0.1). It talks to terminal herdr 0.9.3 or newer over herdr's local socket.

## What it does

- **Live board and map.** All spaces, tabs and agents with their status (working, waiting for you, done, idle),
  updated as herdr reports changes.
- **Commands.** Type or speak a command. It goes to one agent you name, or to a "Spaces Orchestrator" agent
  that works out the right space, tab and agent and passes on a clear task.
- **A safety hold.** Commands that delete, push, pay, email, install or change credentials are held until you
  click to approve them. Nothing that changes herdr runs unless the armed switch is on.
- **Command log.** Each command shows where it went, its status and the agent's reply.
- **Controls.** Open, rename, move and close spaces, tabs and panes from the window.
- **Voice (macOS).** A floating microphone pill with on-device speech recognition.

`docs/USER-GUIDE.md` explains each part.

## Install as a herdr plugin

    herdr plugin install qcklex/herdr-command-center

Then run the action **Open Command Center** from a herdr workspace or pane. The window opens on the herdr
session the action was run from.

The install needs Node.js and npm. It downloads Electron (about 250 MB). On macOS with Apple's Command Line
Tools it also builds the speech helper; without them spoken commands are off and typed commands still work.

## Platforms

| System | State |
|---|---|
| macOS (Apple silicon) | Supported. Everything, including voice. |
| Linux | Not listed as a plugin platform yet. From source, the window, board and typed commands pass their tests on Ubuntu, Fedora, Debian, openSUSE and Rocky. No voice. On Ubuntu, Electron's sandbox helper needs `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox`. |
| Windows | Not tested. |

## Run from source

    npm ci
    node node_modules/electron/install.js   # fetches Electron's program
    npm run app                             # window on your herdr session
    npm run app:demo                        # the whole app on a throwaway herdr with sample data

## The usual ways to use it

1. **Watch.** Leave the window open next to your terminal. Agents that wait for you are marked, and a
   notification says so when the window is not in front.
2. **Send a task.** Type or say "tell the builder to run the tests". Check the text, and it is sent after a short
   pause you can cancel.
3. **Let the orchestrator route it.** Say what you want without naming an agent. The Spaces Orchestrator reads it,
   picks the destination, and reports back in the log. Its role brief is in
   `docs/agents/spaces-orchestrator-brief.md`.
4. **Approve risky work.** A held command appears under "Needs your OK" with the reason. Approve it or cancel it.
5. **Arrange herdr.** Turn the armed switch on, then open, rename, move or close spaces, tabs and panes.

## Spaces, orchestrators and the Spaces Orchestrator

The Command Center assumes you organise herdr like this:

    You → Command Center → Spaces Orchestrator → space → tab → that tab's orchestrator → agent

- A **space** is a herdr workspace, usually one per project or area ("Growth", "Research").
- Each space, and each tab in it, has an **orchestrator**: its lead agent. The app treats an agent called
  `orchestrator`, `lead`, `chief` or `pm` (for example `growth-lead`) as the lead, or the only agent when there is
  just one. The lead takes a task and hands parts of it to the worker agents beside it.
- The **Spaces Orchestrator** is one extra agent that sits above all spaces. It lives in its own space, also
  called "Spaces Orchestrator", and its agent name is `spaces-orchestrator`.

### What the Spaces Orchestrator does

Whatever you type or say is sent to the Spaces Orchestrator inside an envelope: your words, the destination you
fixed (if any), and the instruction to understand it first. No other agent receives your raw words. For each
command it:

1. Works out what you mean, fixing dictation slips ("web lead" is probably `web-lead`).
2. Picks the space, tab and agent, preferring a tab's orchestrator over a worker pane.
3. Writes a clear task in its own words and sends it there with `herdr agent prompt`.
4. Replies in at most three lines: what it understood, where it sent it (space › tab › agent) and the status.
   The Command Center shows that reply, and the route, next to your command in the log.

For a status question it reads the relevant pane and answers; it sends nothing. If more than one agent could fit,
it asks you one short question instead of guessing. It never answers an approval for a blocked agent.

### Choosing the destination yourself

The order is: a target on that command, then **Details › Send to**, then a space selected on the map, then the
Spaces Orchestrator decides.

- **Click a space on the map.** What you say or type next is for that space's orchestrator. A bar above the input
  names who gets it before anything is sent. The choice lapses after 10 minutes.
- **Details › Send to.** Pick a pane, a tab or a space as the fixed destination.
- **A blocked agent.** Approve, decline or a typed answer goes straight to that agent as keystrokes for its dialog.

If the Spaces Orchestrator is missing, or the destination you fixed is gone, nothing is sent and the log says so.

### Setting it up

1. In herdr, create a space called "Spaces Orchestrator" and start an agent in it named `spaces-orchestrator`.
2. Give that agent the role brief in `docs/agents/spaces-orchestrator-brief.md` as its first message. It answers
   `READY`.
3. In each other space, name the lead agent so it can be recognised (`<space>-lead`, `<space>-pm`, `orchestrator`).

## Tests

    npm test                         # type check, lint, feature map, unit tests; no herdr needed
    npm run test:isolated            # starts a throwaway herdr in a scratch folder
    npm run model                    # checks the TLA+ model of the command flow (needs Java)

Isolated tests never touch your real herdr session.

## Licence

Apache License 2.0. Copyright 2026 Celeeerity LTD. See `LICENSE` and `NOTICE`.
