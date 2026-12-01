[← Back to README](../README.md)

# 2. Every change is numbered

*The page gives each changed element a marker and a note. The page gives each change a caption that states why the after state is better.*

<img src="../assets/rule-2.png" width="100%" alt="The image has three panels. In panel 1, a hand searches a two-column board with a magnifying glass, and a red X marks it. In panel 2, the robot pins round markers beside the green screen, each with a short line to an outlined block. In panel 3, the board has three markers linked to outlined blocks, a stack of note cards sits below it, and a hand gives a thumbs-up.">

Two screenshots side by side do not identify the difference. A one-pixel padding change, a recoloured badge or a moved link can be hard to see. The annotations identify each change.

## The spec requires them

`shoot.mjs` refuses a spec when a change has no caption, when a change has no marks, or when a mark has no selector or note:

```text
ui-diffs: changes[0] (Search bar) needs a caption: what changed and why it is better, in a sentence or two
ui-diffs: changes[0] (Search bar) needs at least one mark: {"selector": "...", "note": "what changed here"}
```

The caption answers the reviewer's first question: is the after state better, and why. "Updated styles" does not answer that question.

## Markers never cover the work

The page represents each mark with three elements on the frame:

- The page places a numbered marker in a gutter to the left of the screenshot, at the element's height, with a short leader.
- The page places an outline around the element.
- The page colours the outline red in the before column and green in the after column.

The page does not paint across the text under review. When two marks share a row, the page separates the markers by at least 32 screen pixels. When a marked element falls outside the frame, the page places a faded marker at the top or bottom edge and identifies that position.

Clicking a marker or its note in the list opens a bubble beside the frame. The bubble shows the note and the change's caption. The bubble never covers an outline of the same mark. The element has a glow in both columns. Esc or a click elsewhere closes the bubble. Hovering a marker highlights its note. Hovering a note highlights its marker.

The page repeats the numbers in the notes under the change's caption. Each frame number has a note, and each note has a number.

## A marker that points at nothing is a warning

The browser measures selectors on both sides. If a mark's selector matches nothing in AFTER, the page reports the problem at the top of the change and the script exits 3. A removed element uses `"side": "before"`, and the script checks that selector in BEFORE instead.

```text
desktop: marker 1 (.badge) was not found in AFTER, so it points at nothing.
```

---

[← Prev](01-same-frame-two-columns.md) (1. Same frame, two columns) | [Next →](03-opened-not-mentioned.md) (3. Opened, not mentioned)
