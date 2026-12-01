[← Back to README](../README.md)

# Threat model

UI diffs checks whether an agent forgot to show a visual change. UI diffs does not check whether an agent is trying to hide one.

## What it catches

- The session edited UI files and tries to end with no page.
- The page was made before the last edit to a file that it covers.
- The page was written but never opened.
- The columns are byte-identical in every viewport.
- The marker's selector matches nothing in the column that it should identify.
- The agent used a skip with no reason, a stock excuse as the reason, or a reason that the agent never told the human.

## What it does not catch

- A spec lists the right files but captures the wrong page or state. The page passes the hook. The identical-pair check catches the error only when the two captures match exactly.
- A caption is wrong. The hook cannot determine whether "the after is better" is true. The human reads the caption.
- A build generator or build step writes UI files outside a tool call that the hook can see.
- An agent edits the page records, skip records or hook. The state files are plain text in the user's state folder.
- The session ends while `max_blocks` is reached. The stop proceeds and the message lists what remains.

## Capture safety

- The CDP connection opens one tab, closes that tab, and disconnects without closing the browser.
- The launcher uses `--mute-audio` and closes the browser that it launched.
- The page cancels activation of an anchor when its `href` is not `http(s)` or in-page, including `mailto:`, `tel:` and app schemes. The page records the blocked href on `window.__blockedExternalHrefs`, so the capture does not hand the link to another app.
- `block` aborts analytics and tracking requests, so captures send no events.
- The base-revision worktree is a detached checkout in a temp folder. The script removes it after the capture, including when a server fails to start.

---

[← Back to README](../README.md)
