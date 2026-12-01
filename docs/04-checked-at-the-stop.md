[← Back to README](../README.md)

# 4. Checked at the stop

*A Stop hook blocks the end of a session when the session changed UI files but has no current page. The hook provides an escape hatch that the agent must state aloud.*

<img src="../assets/rule-4.png" width="100%" alt="The image has three panels. In panel 1, the robot walks toward an open door past a green screen, and a red X stops it. In panel 2, the robot hands a blank note card to a hand reaching in. In panel 3, the hand holds the note card while the robot walks out through the door.">

The model weighs an instruction to always make the page as context, and a long task can take priority. A Stop hook runs outside the model when the session tries to end and reads the session's actions.

## What counts as a UI change

`guard.py check` reads the session transcript. A path counts when all of these conditions hold:

1. A write tool call in this session targeted the path: Edit, Write or MultiEdit in Claude Code, an `apply_patch` header in Codex, or a shell redirect, `tee`, `cp`, `mv` or `sed -i`.
2. The path matches `ui_globs` by default, including `*.tsx`, `*.jsx`, `*.vue`, `*.svelte`, `*.astro`, `*.css`, `*.scss`, `*.html`, templates and `tailwind.config.*`, and it matches no `exclude_globs`, including tests, stories, fixtures, `node_modules`, build output and the `ui-diffs/` output folder.
3. The path still exists and the session modified it inside the session window.

The hook never blocks a session that wrote no matching path. The hook never blocks a reviewer or judge session that only reads.

## What covers it

`shoot.mjs` records each page with the SHA-1 of every file in its specs' `files` lists. A page made inside the session window covers a path when its spec lists the path with its current hash. Editing the file after page creation makes the page stale:

```text
  stale page   /home/you/app/src/styles/search.css  (edited after /home/you/app/ui-diffs/2026-11-30-search/index.html)
```

The page that the human opens therefore shows the current code.

## The escape hatch

Some UI-file edits produce no visible change, including a refactor with identical output, a renamed CSS custom property and a type-only change in a `.tsx` file. The agent records the reason:

```sh
python3 ~/.ui-diffs/uid/guard.py skip --session-id 7f3c... \
  "renamed the --space-2 custom property; computed styles are identical"
```

The next stop proceeds, but the agent must state the reason to the human. The hook reads the final message from `last_assistant_message` or from the transcript, and blocks once more when the reason is missing. `skip` rejects "out of scope", "later", "trivial" and reasons under 25 characters. A skip applies to one session and expires after `skip_ttl_minutes`.

## Failing open

The hook reminds the agent and does not trap the session. Any hook error, including a broken config or an unreadable transcript, allows the stop and prints the error to stderr. After `max_blocks` blocks, with a default of 3, the hook allows the stop and lists what remains. Set `max_blocks` to 0 to block until the issue is resolved. `UI_DIFFS_SKIP=1` disables the hook for a process, such as a tool that starts its own headless sessions.

---

[← Prev](03-opened-not-mentioned.md) (3. Opened, not mentioned)
