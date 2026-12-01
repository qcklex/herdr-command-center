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

## Tests

    npm test                         # type check, lint, feature map, unit tests; no herdr needed
    npm run test:isolated            # starts a throwaway herdr in a scratch folder
    npm run model                    # checks the TLA+ model of the command flow (needs Java)

Isolated tests never touch your real herdr session.

## Licence

Apache License 2.0. Copyright 2026 Celeeerity LTD. See `LICENSE` and `NOTICE`.
