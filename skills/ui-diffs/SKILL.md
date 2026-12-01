---
name: ui-diffs
description: Make an annotated before/after review page for UI changes - two columns, desktop and phone, numbered markers on every changed element, a caption per change - and open it for the human. Use after any change a person can see (components, styles, templates, layout, copy on a page), when asked to "show me before and after", "compile the UI changes in an HTML page", "2 columns and annotate", or to preview a proposed UI change before implementing it, and whenever the ui-diffs Stop hook blocks a stop.
---

# UI diffs

A code diff shows the human what changed in the code. A UI diff shows what changed on the screen. After any change a person can see, make one HTML page that puts BEFORE and AFTER side by side, marks every changed element with a number, says what changed and why it is better, and open it for the human. Do this without being asked.

`<ui-diffs>` below is the folder that holds `uid/shoot.mjs` and `uid/guard.py`: the plugin root, the clone (for example `~/.ui-diffs`), or this skill's own folder when a `uid/` link sits next to this file.

The `ui-diffs` Stop hook (`uid/guard.py check`) blocks the end of a session that changed UI files until a page covers them with their current content and the page has been opened.

## Make the page

1. **List the visible changes.** One entry per thing a person would notice, not per file. Five CSS files that restyle one button make one change. One file that moves a menu and recolours a badge makes two changes.
2. **Choose BEFORE.** Use the base revision of this work: `"before": {"rev": "HEAD", "start": "<dev server command with {port}>"}` builds a throwaway git worktree of HEAD and serves it. If the work is already committed, use the commit before it (`"rev": "HEAD~1"` or the merge base). If a baseline server is already running (production, a preview deploy), use `"before": {"url": "..."}`. Never use a variant or draft the human did not choose as the baseline.
3. **Choose AFTER.** Use the working tree: `"after": {"start": "<same command>"}` or the URL of the dev server already running from it.
4. **Write the spec** (JSON, anywhere outside the source tree):

   ```json
   {
     "title": "Search page: one-line search and open-now badges",
     "before": { "rev": "HEAD", "start": "npm run dev -- --port {port}" },
     "after":  { "start": "npm run dev -- --port {port}" },
     "changes": [
       { "title": "Search is one pill with a primary button",
         "route": "/search",
         "caption": "Three stacked fields read as a form; one pill with a coloured button reads as a search and is a third of the height.",
         "files": ["src/components/Search.tsx", "src/styles/search.css"],
         "marks": [
           { "selector": "form.search", "note": "Fields share one rounded bar; on phones the query takes the first row." },
           { "selector": "form.search button", "note": "Primary colour instead of grey, so the action is obvious." }
         ] }
     ]
   }
   ```

   - `caption` says what changed and why it is better. "Updated styles" is not a caption.
   - `marks` lists every changed element, each with a selector that exists in AFTER and a note. A removed element gets `"side": "before"`.
   - `files` lists every UI file behind the change. The Stop hook checks this list.
   - `actions` reach the state the change is about (an open menu, a filled form, an error): `focus`, `activate` (focus, then Enter), `type`, `hover`, `press`, `wait`, `scroll`, `eval`. Use the same actions on both sides.
   - `"new": true` marks a page or component that did not exist before. The before column says so.
   - `beforeRoute` handles a route that moved. `"full": true` adds the full page behind a link. `"viewports": ["desktop"]` limits a change to one size. The default is desktop 1440x900 and phone 390x844.
5. **Run it:** `node <ui-diffs>/uid/shoot.mjs spec.json`. It captures both sides at each size, writes one self-contained HTML file (default `ui-diffs/<date>-<title>/index.html` in the repo), and opens it with the configured opener.
6. **Read the exit code.** `3` means a pair is pixel-identical or a marker points at nothing. The page shows a warning at the top of that change. The likely cause is the wrong route, the wrong state, both sides served from the same tree, or a stale selector. Fix the spec and run it again. Never show a page with an identical pair.
7. **Look at the page yourself** before you tell the human it is open. Check that every marker sits on the element its note describes, that the after column shows the change, and that nothing is cut off.
8. **Tell the human** in one short paragraph that the page is open, with one line per change. Include the path.

After any further edit to those files, run the spec again. The hook treats a page made before the last edit as stale.

## What makes a good page

- Two columns, before on the left and after on the right. Both use the same viewport, route, state and scroll position.
- Desktop and phone. A change that only matters at one size can say so with `viewports`.
- Each frame is the first screen, scrolled to the change and zoomed to the changed region on desktop. Never a 9000px strip. The full page goes behind a link.
- Markers sit in the gutter, and each changed element gets an outline (red in before, green in after). Nothing is painted across the text under review. Clicking a marker or a note opens a bubble beside the frame with the note and the caption.
- Every number on a frame has a note, and every note has a number on a frame.
- The page is opened for the human. A file path in chat is not a review.

## Setup the tool needs

- A Chromium. Attach to a running browser with `"browser": {"cdp": "http://127.0.0.1:9222"}` or `UI_DIFFS_CDP`. The script then opens and closes only its own tab. To launch one, use `"browser": {"executablePath": "..."}` or `UI_DIFFS_CHROME`. When the browser runs in a VM or container and cannot reach this machine's localhost, add `"proxyLocal": true`. Requests to localhost are then fetched from this machine.
- An opener. Set `UI_DIFFS_OPEN`, or set `"open"` in `~/.config/ui-diffs/config.json`, to the command that opens a file in the human's browser. Without one, run `node <ui-diffs>/uid/shoot.mjs open <page.html>` once it is configured. The hook counts a page as opened only through one of these two paths.
- `"block": ["posthog\\.com", "googletagmanager"]` keeps analytics from firing during captures.

## When there is nothing to show

If the session's UI-file edits changed nothing a person can see, such as a refactor with identical output, a comment, or a type-only change in a `.tsx` file, record why instead of making a page:

    python3 <ui-diffs>/uid/guard.py skip --session-id <id> "<what changed and why nothing visible did>"

Say that same reason to the human in your final message. The hook checks for it. It refuses "out of scope", "later", "trivial" and reasons under 25 characters.

## Never

- Never mark up a screenshot by hand, or make a page with images and no markers.
- Never use a baseline the human did not choose.
- Never edit the page records, the skip records or the hook to get past it.
