[← Back to README](../README.md)

# Claude Code setup

## Plugin

Install the plugin from a Claude Code session:

```text
/plugin marketplace add kyisaiah47/ui-diffs
/plugin install ui-diffs@ui-diffs
```

Install the capture dependency in the plugin folder that Claude Code shows after installation:

```sh
cd <plugin folder> && npm install
```

The plugin registers `guard.py start` on `SessionStart`, registers `guard.py check` on `Stop`, and adds the `ui-diffs` skill.

## By hand

Clone this repository to a stable path, install its dependency, and add the hooks from `examples/claude-code/settings.json` to `~/.claude/settings.json`:

```sh
git clone https://github.com/kyisaiah47/ui-diffs ~/.ui-diffs
cd ~/.ui-diffs && npm install
mkdir -p ~/.claude/skills && cp -R ~/.ui-diffs/skills/ui-diffs ~/.claude/skills/ui-diffs
```

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "python3 ~/.ui-diffs/uid/guard.py start", "timeout": 10 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "python3 ~/.ui-diffs/uid/guard.py check", "timeout": 60 } ] }
    ]
  }
}
```

## Config

Both scripts read the first configuration file that they find:

1. The scripts read `UI_DIFFS_CONFIG`.
2. The scripts read `.ui-diffs.json` in the working directory.
3. The scripts read `~/.config/ui-diffs/config.json`.

| Key | Default | Meaning |
|-----|---------|---------|
| `browser.cdp` | none | CDP URL (`http://host:port` or `ws://...`) of a running Chromium. The script opens and closes only its own tab. Also `UI_DIFFS_CDP`. |
| `browser.executablePath` | none | A Chromium to launch, headless, when no CDP URL is set. Also `UI_DIFFS_CHROME`. |
| `browser.proxyLocal` | `false` | Answer `localhost` requests from this machine, for a browser in a VM or container. |
| `open` | none | Command that opens a file in your browser. Also `UI_DIFFS_OPEN`. |
| `block` | `[]` | Regular expressions for request URLs to abort during capture, such as analytics. |
| `ui_globs` | see `uid/config.example.json` | Files that count as UI. A glob without `/` matches the file name. A glob with `/` matches the path from the repo root. |
| `exclude_globs` | tests, stories, fixtures, build output, `ui-diffs/` | Files that never count. |
| `roots` | `[]` (anywhere) | Only paths under these folders count. |
| `require_open` | `true` | A page must have been opened to cover a file. |
| `max_blocks` | `3` | Blocks before the stop goes through with a message. `0` blocks until resolved. |
| `slack_seconds` | `120` | Clock skew allowed between the transcript and the filesystem. |
| `skip_ttl_minutes` | `240` | How long a skip lasts. |

The system stores session start times, block counts, page records and skips under `~/.local/state/ui-diffs/` or `UI_DIFFS_STATE`.

## Checking it

Edit a stylesheet in a new session and ask the agent to stop. The stop hook blocks the session and lists the path. The tests run the hook and capture script end to end.

```sh
npm test
```

---

[Next →](codex.md) (Codex setup)
