<div align="center">

<img src="assets/banner.png" width="100%" alt="ui-diffs: annotated before and after visual changes">

[![Works with Claude Code · Codex](https://img.shields.io/badge/works%20with-Claude%20Code%20%C2%B7%20Codex-111111)](#quickstart)
[![License: source-available](https://img.shields.io/badge/license-source--available-lightgrey)](LICENSE)

</div>

> **ui diffs** *noun*
> An annotated before-and-after page shows every visual change a coding agent made. The old and new screens appear side by side at desktop and phone size. A numbered note marks each changed element. A person reads the page before the change counts. It is a review page, not pixel-diff visual regression testing.
>
> Agents show you a code diff before a change counts. UI diffs shows you the corresponding UI diff.

UI diffs belongs to the same family as [permission-slips](https://github.com/kyisaiah47/permission-slips) and [commit-on-exit](https://github.com/kyisaiah47/commit-on-exit). Permission-slips guards what an agent may start. Commit-on-exit guards how a session finishes its git work. UI diffs guards how a session hands over a visible change.

## The problem

A coding agent changes a component, stylesheet or template and reports "done". The diff it shows is code. A person who wants to see the current screen must start the app, find the page, reach the right state and remember the previous screen.

People request a before-and-after page by hand after every UI change. The request is the same each time: screenshots before and after, two columns, annotations that state what changed, and an opened page. The agent forgets the request by the next change.

A generated page fails in the same few ways:

- The annotations are missing or cover the text they describe.
- The two columns show the same screen because the capture used the wrong route, the wrong state or the same server twice.
- The baseline is a draft that nobody chose instead of the real previous version.
- The capture uses the wrong viewport, shrinks a desktop screen until its text is unreadable or produces a strip thousands of pixels tall.
- The frames are clipped, so the borders and markers are cut off.
- The page is written to disk but never opened.

A prompt line that says "always show before and after" does not hold. The model treats it as context, and a long task outweighs it.

**How can an agent show every visual change it made, the way it shows a code diff, without being asked?**

## How it works

<img src="assets/how-it-works.png" width="100%" alt="The image has three panels. In panel 1, the robot finishes a green screen and walks toward an open door, and a red X stops it. In panel 2, the robot shows a two-column board, a grey screen on the left and the green screen on the right, to a grey hand reaching in. In panel 3, the hand gives a thumbs-up beside the board and the robot walks out through the door.">

The skill tells the agent how to make the page. A script captures both versions and builds the page. A Stop hook ensures that the process happens.

1. The agent lists the visible changes and writes a short spec. The spec names the route, gives a caption that states what changed and why, names a selector and note for each changed element, and lists the files behind the change.
2. `shoot.mjs` serves BEFORE from a throwaway git worktree of the base revision or a running baseline URL. It serves AFTER from the working tree. It captures each change at desktop 1440x900 and phone 390x844 in any Chromium you point it at.
3. It writes one self-contained HTML file. Each change gets a card with the before and after side by side. Numbered markers appear in the gutter. Each changed element has a red outline in before and a green outline in after. Each card has a list of notes. Clicking a marker or a note opens a bubble beside the frame. The bubble states what changed and why. The script opens the page with your configured opener.
4. When the session tries to end, `guard.py check` reads the transcript for UI files the session wrote. It blocks the stop until a page lists each file with its current content hash and the page has been opened.

```mermaid
sequenceDiagram
    actor Human
    participant Agent
    participant Shoot as shoot.mjs
    participant Check as guard.py check<br/>(Stop)

    Agent->>Agent: Edit src/Search.tsx, search.css
    Agent->>Check: try to stop
    Check-->>Agent: block: 2 UI files, no current page
    Agent->>Shoot: spec.json
    Shoot->>Shoot: worktree of HEAD (before), working tree (after)
    Shoot->>Shoot: capture desktop + phone, mark, build page
    Shoot->>Human: open page
    Agent->>Check: try to stop
    Check-->>Agent: allow (page lists both files at their current hash, opened)
    Agent->>Human: final message
```

## The four rules

| # | Rule | One line |
|---|------|----------|
| 1 | [Same frame, two columns](docs/01-same-frame-two-columns.md) | Before is the base revision and after is the working tree, captured with the same viewport, route, state and scroll, side by side. |
| 2 | [Every change is numbered](docs/02-every-change-numbered.md) | Each changed element gets a marker and a note, and each change gets a caption that says why it is better. |
| 3 | [Opened, not mentioned](docs/03-opened-not-mentioned.md) | The page is opened for the human. A path in chat does not count. |
| 4 | [Checked at the stop](docs/04-checked-at-the-stop.md) | A Stop hook blocks the end of a session whose UI changes have no current page, with an escape hatch the agent must say out loud. |

## Quickstart

Install the plugin in Claude Code, then install the capture dependency in the plugin folder. For Codex, see the Codex setup guide. ([Claude Code](docs/claude-code.md), [Codex](docs/codex.md))

```text
/plugin marketplace add kyisaiah47/ui-diffs
/plugin install ui-diffs@ui-diffs
```

Tell it which browser to capture and how to open a page:

```jsonc
// ~/.config/ui-diffs/config.json  (or .ui-diffs.json in a project)
{
  "browser": { "cdp": "http://127.0.0.1:9222" },  // or { "executablePath": "/path/to/chrome" }
  "open": "open -a Firefox"                         // any command that takes a file path
}
```

The opener has no built-in default. Set `open` in the config, or `UI_DIFFS_OPEN` in the environment, to the command that opens a file in your browser:

```sh
export UI_DIFFS_OPEN="open -a Safari"           # macOS
export UI_DIFFS_OPEN="firefox --new-tab"        # Linux
export UI_DIFFS_OPEN="cmd.exe /c start firefox" # Windows (Git Bash or WSL)
```

A spec for one change:

```json
{
  "title": "Search page: one-line search",
  "before": { "rev": "HEAD", "start": "npm run dev -- --port {port}" },
  "after":  { "start": "npm run dev -- --port {port}" },
  "changes": [
    { "title": "Search is one pill with a primary button", "route": "/search",
      "caption": "Three stacked fields read as a form; one pill reads as a search and is a third of the height.",
      "files": ["src/components/Search.tsx", "src/styles/search.css"],
      "marks": [ { "selector": "form.search", "note": "Fields share one rounded bar." },
                 { "selector": "form.search button", "note": "Primary colour instead of grey." } ] }
  ]
}
```

```sh
node uid/shoot.mjs spec.json
```

A session that edits a UI file and tries to stop without a page is blocked:

```text
You changed UI files in this session and there is no current before/after page for them:

  no page      /home/you/app/src/components/Search.tsx
  no page      /home/you/app/src/styles/search.css
```

## Commands

| Command | Where it runs | What it does |
|---------|---------------|--------------|
| `node uid/shoot.mjs <spec.json>` | the agent | Captures before and after, writes the page, opens it. Exit 3 when a pair is identical or a marker points at nothing. |
| `node uid/shoot.mjs open <page.html>` | the agent | Opens an existing page and records that it was opened. |
| `guard.py start` | `SessionStart` hook | Records when the session began. |
| `guard.py check` | `Stop` hook | Blocks the stop while a UI file this session changed has no current, opened page. |
| `guard.py skip --session-id ID "<reason>"` | the agent | Records why the UI-file edits changed nothing visible and lets the stop through. |

## Prior art

Several tools already capture or compare screenshots for an agent: Vercel's before-and-after CLI, the "Before and After Visual Diffs" skill, Diffy's Claude skill and Argent's screenshot-diff. They capture or compare screenshots when someone asks. UI diffs adds a rule and a guard. The page is part of finishing a UI change, and a Stop hook checks that it exists, is current and was opened.

UI diffs is not visual regression testing. A regression suite compares pixels against a stored baseline and fails a build when they differ. UI diffs expects a difference and explains it to a person.

## What it isn't

- **A pixel-diff gate.** It never fails a build because pixels changed. It flags only a pair with no difference because that pair shows nothing.
- **A screenshot dump.** A frame without a numbered note on the changed element is not a UI diff. The script refuses a spec without captions and marks.
- **An auto-capture hook.** The hook never captures anything. It blocks the stop and states what remains. The agent writes the captions because it knows what the change was for.

## Limits

This guards against an agent forgetting to show its work, not against an agent faking a page. The full threat model is on its own page. ([threat model](docs/threat-model.md))

- Ownership comes from the transcript. A UI file written by a build step or generator that the hook cannot see in a tool call is not counted.
- Coverage comes from the file list in the spec. A spec that lists a file but captures the wrong page passes the hook. The identical-pair and missing-marker checks catch the common cases.
- The action set reaches a state only through keyboard input and pointer position: `focus`, `activate` (focus, then Enter), `type`, `hover`, `press`, `wait`, `scroll` and `eval`. The action set has no click action, so a control that responds only to a mouse click cannot be reached yet.
- `max_blocks` (default 3) lets the stop proceed after that many blocks and prints what remains. Set it to 0 to block until the issue is resolved.

## Testing

The tests need Node 20+ and Python 3.8+. The capture tests use a fake browser driver against two real `python3 -m http.server` processes. One process runs in a git worktree of HEAD, and one runs in the working tree. The hook tests run the hook as a subprocess against fake Claude Code and Codex transcripts.

```sh
npm test
```

## Also by the author

- [permission-slips](https://github.com/kyisaiah47/permission-slips): Scoped, expiring grants for risky agent actions, issued only by a prompt you type.
- [commit-on-exit](https://github.com/kyisaiah47/commit-on-exit): A coding agent may not end its session with its own changes uncommitted or unpushed.

## License

Copyright 2026 Isaiah Kim. The skills license in LICENSE permits installation, use, and private adaptation. [LICENSE](LICENSE) · [PRIVACY.md](PRIVACY.md)
