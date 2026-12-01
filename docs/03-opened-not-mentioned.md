[← Back to README](../README.md)

# 3. Opened, not mentioned

*The script opens the page for the human. A path in chat does not count.*

<img src="../assets/rule-3.png" width="100%" alt="The image has three panels. In panel 1, the robot pushes the two-column board into a filing drawer, and a red X marks it. In panel 2, the robot carries the board toward a hand reaching in. In panel 3, the hand holds the board up and the robot waves.">

A review page that remains in a folder until someone finds its path is not available for review. The script opens the page as part of the capture process.

## The script opens it

After writing the page, `shoot.mjs` runs the configured opener with the file path as its one argument and records the open in `<state>/pages.jsonl`. The opener is the command that you set:

```jsonc
// ~/.config/ui-diffs/config.json
{ "open": "open -a Firefox" }
```

You can also set the opener with `UI_DIFFS_OPEN` in the environment. A tool that reuses an existing tab for the same file can show the page again after each rebuild.

With `--no-open`, or with no opener configured, the script writes the page but does not open it. `node uid/shoot.mjs open <page.html>` opens the page later and records the open.

## The hook checks it

With `require_open` enabled, the stop hook does not allow the session to end when a page covers the session's UI files but the page was never opened:

```text
Your before/after page exists but the human has not seen it. Open it:

  not opened   /home/you/app/src/styles/search.css  (/home/you/app/ui-diffs/2026-11-30-search/index.html)

       node /path/to/uid/shoot.mjs open <page.html>
```

## The agent looks first

The skill tells the agent to inspect the page before it reports that the page is open. The agent checks every marker against the element named by its note, checks the change in the after column, and checks that nothing is cut off. The script checks identical pairs and missing selectors. The script cannot determine whether a caption is true.

---

[← Prev](02-every-change-numbered.md) (2. Every change is numbered) | [Next →](04-checked-at-the-stop.md) (4. Checked at the stop)
