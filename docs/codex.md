[← Back to README](../README.md)

# Codex setup

Codex sends a Stop hook the same JSON fields as Claude Code and accepts the same `{"decision": "block", "reason": ...}` response, so the same script works. The hook reads Codex rollout transcripts directly, including `apply_patch` file headers, `exec_command` and `shell` calls with their `workdir`, and the last assistant message.

Clone this repository, install its dependency, and copy the config and skill:

```sh
git clone https://github.com/kyisaiah47/ui-diffs ~/.ui-diffs
cd ~/.ui-diffs && npm install
mkdir -p ~/.config/ui-diffs ~/.agents/skills
cp ~/.ui-diffs/uid/config.example.json ~/.config/ui-diffs/config.json
test ! -e ~/.agents/skills/ui-diffs && cp -R ~/.ui-diffs/skills/ui-diffs ~/.agents/skills/ui-diffs
```

Set `browser` and `open` in the config.

Merge `examples/codex/hooks.json` into `~/.codex/hooks.json` and keep any existing hooks. Codex may ask you to trust the new hooks the first time they run.

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "python3 ~/.ui-diffs/uid/guard.py start", "timeout": 10 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "python3 ~/.ui-diffs/uid/guard.py check", "timeout": 60, "statusMessage": "Checking UI changes have a before/after page..." } ] }
    ]
  }
}
```

`skip` reads the session ID from `--session-id` or from `CODEX_THREAD_ID` when Codex sets it. The block message always prints the full command with the ID filled in.

A Codex run with no transcript, such as an ephemeral `codex exec`, records no writes, so the hook allows it to stop. The repository also includes a plugin manifest for Codex plugin directories.

---

[← Prev](claude-code.md) (Claude Code setup)
