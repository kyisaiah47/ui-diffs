[← Back to README](../README.md)

# 1. Same frame, two columns

*The script captures the before state from the base revision and the after state from the working tree with the same viewport, route, state and scroll, then places them side by side.*

<img src="../assets/rule-1.png" width="100%" alt="The image has three panels. In panel 1, a tall grey screen and a short tilted green screen stand at different sizes, and a red X marks them. In panel 2, the robot lifts the green screen level with the grey one. In panel 3, one wide board holds the grey screen and the green screen side by side at the same size, and the robot stands beside it.">

The page is useful only when the two columns differ in one way: the change. All other conditions must match so the reader compares the same screen, state and size.

## Before is the base revision

The baseline is the version that the change replaces. `shoot.mjs` builds the baseline from git so the agent uses the selected revision.

```json
"before": { "rev": "HEAD", "start": "npm run dev -- --port {port}" }
```

The script adds a detached worktree for `rev` in a temp folder, links the repository's `node_modules` into it, runs the start command on a free port, waits for a response, captures the page, stops the server and removes the worktree. When the change is committed, use the commit before it. When a baseline server already runs, such as production or a preview deploy, use `"before": { "url": "https://..." }`.

A draft or variant that the human never chose is not a baseline. A page built from that version answers no defined comparison.

## After is the working tree

```json
"after": { "start": "npm run dev -- --port {port}" }
```

The URL can point to the dev server that already serves the working tree.

## The same frame on both sides

The script uses the same steps for each change and viewport.

1. The script uses the same viewport: desktop 1440x900 at scale 1, phone 390x844 at scale 2 with a mobile user agent and touch, or a custom size.
2. The script uses the same route (`beforeRoute` covers a route that moved).
3. The script reduces motion, freezes animations and transitions, and loads web fonts.
4. The script uses the same `actions` to reach the state that the change addresses: an open menu, a filled form, or an error.
5. The script uses the same scroll position and places the first marked element in the middle of the screen.

The script takes a first-screen screenshot of each side. The script can also take a full-page capture and place it behind a link because a strip thousands of pixels tall becomes unreadable in a column.

## Two columns, readable

The page places before on the left and after on the right. The page shows phone frames at phone width. The page zooms desktop frames to the changed region, which includes every marked element on both sides with padding and is at least 760 CSS pixels wide. The page uses the same rectangle on both sides so the frames remain comparable. Desktop pairs span the full width of the change's card. Double-clicking a frame shows the whole screenshot at full size.

```js
const crop = zoom && vp.width > 600
  ? focusCrop([got.before?.boxes || [], got.after?.boxes || []], vp.width, vp.height)
  : null;
```

## Identical columns are refused

If the before and after screenshots are byte-identical in every viewport, the capture shows no change. The script usually captured the wrong route, the wrong state, or the same server twice. The page adds a warning at the top of that change, and the script exits 3 so the agent can fix the spec.

---

[Next →](02-every-change-numbered.md) (2. Every change is numbered)
