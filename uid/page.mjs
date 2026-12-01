// ui-diffs page builder: turns captured before/after frames into ONE self-contained HTML file.
// Pure function, no I/O, so it is tested without a browser.
//
//   buildPage({ title, summary, meta, changes: [Change] }) -> html string
//
//   Change = { id, title, caption, route, files: [path], notes: [{ n, note }],
//              warnings: [string], identical: bool,
//              frames: [{ viewport: 'desktop'|'phone'|string, width, height, crop: {x,y,w,h}|null,
//                         before: Frame|null, after: Frame|null }] }
//   Frame  = { src (data: URI), width, height (CSS px of the frame), full: data URI|null,
//              marks: [{ n, box: { x, y, w, h } | null }] }
//
// Layout rules the page enforces (each one answers a complaint seen in real reviews):
//  - before and after sit side by side in two columns, same viewport, same scroll position;
//  - numbered markers sit in a gutter LEFT of the frame, and each changed element gets an outline box
//    with a small number tab: nothing is painted across the text being reviewed;
//  - wide frames are zoomed to the changed region (same region on both sides), whole screen behind a
//    <details>, so a 1440px capture is not shrunk to unreadable text;
//  - frames are first-screen captures (no 9000px strips); the full page is behind a <details>;
//  - phone frames are shown at phone width, not stretched; nothing is clipped (the gutter holds the
//    marker, the outline is drawn inside the image box);
//  - a change whose before and after are pixel-identical is flagged at the top of its section.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pct = (v, of) => (Math.max(0, Math.min(of, v)) / of * 100);
const f2 = (v) => v.toFixed(2);

/**
 * The region of a wide frame worth showing: the union of every marked element on BOTH sides, padded,
 * at least minWidth wide (so a 1440px desktop frame is shown about twice as large as the whole
 * screen would be), clamped to the frame. The same rectangle is used for before and after so the two
 * columns stay comparable. Returns null (show the whole frame) when nothing is marked in view or
 * the region would be most of the frame anyway.
 */
export function focusCrop(boxLists, width, height, { pad = 48, minWidth = 760, minHeight = 300 } = {}) {
  const boxes = boxLists.flat().filter((b) => b && b.y + b.h > 0 && b.y < height && b.x < width && b.x + b.w > 0);
  if (!boxes.length) return null;
  let x0 = Math.min(...boxes.map((b) => b.x)) - pad, y0 = Math.min(...boxes.map((b) => b.y)) - pad;
  let x1 = Math.max(...boxes.map((b) => b.x + b.w)) + pad, y1 = Math.max(...boxes.map((b) => b.y + b.h)) + pad;
  const grow = (a, b, min, max) => {
    if (b - a < min) { const c = (a + b) / 2; a = c - min / 2; b = c + min / 2; }
    if (a < 0) { b -= a; a = 0; }
    if (b > max) { a -= b - max; b = max; }
    return [Math.max(0, a), Math.min(max, b)];
  };
  [x0, x1] = grow(x0, x1, Math.min(minWidth, width), width);
  [y0, y1] = grow(y0, y1, Math.min(minHeight, height), height);
  if ((x1 - x0) * (y1 - y0) > 0.8 * width * height) return null;
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
}

/** Overlays for one frame, in percent of the shown region (the crop, or the whole frame).
 *  Gutter markers are spread apart so two marks on one row never hide each other; each outline box
 *  carries a small tab with its number, so a marker that had to move still names its element. */
function markers(frame, view, colWidth) {
  const items = [];
  for (const { n, box } of frame.marks || []) {
    if (!box) continue;
    const b = { x: box.x - view.x, y: box.y - view.y, w: box.w, h: box.h };
    const inView = b.y + b.h > 0 && b.y < view.h && b.x < view.w && b.x + b.w > 0;
    if (!inView) { items.push({ n, off: b.y >= view.h ? 'below' : (b.y + b.h <= 0 ? 'above' : 'beside') }); continue; }
    const top = pct(b.y, view.h), left = pct(b.x, view.w);
    const y = pct(b.y + Math.min(b.h, 28) / 2, view.h);
    items.push({ n, top, left, w: pct(b.x + b.w, view.w) - left, h: pct(b.y + b.h, view.h) - top, y, y0: y });
  }
  // a marker is 26px tall on screen: keep 30px between markers at the column width the frame is shown at
  const placed = items.filter((i) => !i.off).sort((a, b) => a.y - b.y);
  const gap = 30 / (colWidth * view.h / view.w) * 100;
  for (let i = 1; i < placed.length; i++) if (placed[i].y - placed[i - 1].y < gap) placed[i].y = placed[i - 1].y + gap;
  const over = placed.length ? placed[placed.length - 1].y - 97 : 0;
  if (over > 0) for (const p of placed) p.y = Math.max(3, p.y - over);
  // a box needs its own number tab only when its marker moved off its row or another box shares the row
  for (const p of placed) {
    p.tab = Math.abs(p.y - p.y0) > 0.5 || placed.some((q) => q !== p && q.top < p.top + p.h && p.top < q.top + q.h);
  }
  return items.map((i) => (i.off
    ? `<span class="mark off" style="top:${i.off === 'below' ? 'calc(100% - 14px)' : '14px'}" title="Marker ${esc(i.n)} is ${i.off} this frame">${esc(i.n)}</span>`
    : `<span class="box" style="left:${f2(i.left)}%;top:${f2(i.top)}%;width:${f2(i.w)}%;height:${f2(i.h)}%">${i.tab ? `<b class="tab">${esc(i.n)}</b>` : ''}</span>`
      + `<span class="lead" style="top:${f2(i.y)}%"></span><span class="mark" style="top:${f2(i.y)}%">${esc(i.n)}</span>`)).join('');
}

function figure(side, frame, viewport, label, crop, colWidth = 620) {
  const name = side === 'before' ? 'Before' : 'After';
  if (!frame) return `<figure class="shot missing"><figcaption>${name}</figcaption><p class="empty">${side === 'before' ? 'Not present before this change.' : 'Not captured.'}</p></figure>`;
  const view = crop || { x: 0, y: 0, w: frame.width, h: frame.height };
  const alt = `${name}, ${esc(viewport)} ${frame.width}x${frame.height}${crop ? `, region ${crop.w}x${crop.h} at ${crop.x},${crop.y}` : ''}`;
  const img = crop
    ? `<div class="crop" style="aspect-ratio:${view.w}/${view.h}"><img src="${frame.src}" alt="${alt}" style="width:${f2(frame.width / view.w * 100)}%;left:${f2(-view.x / view.w * 100)}%;top:${f2(-view.y / view.h * 100)}%"></div>`
    : `<img src="${frame.src}" width="${frame.width}" height="${frame.height}" alt="${alt}">`;
  const more = [
    crop ? `<details><summary>Whole screen</summary><img src="${frame.src}" alt="${name}, whole ${esc(viewport)} screen" loading="lazy"></details>` : '',
    frame.full ? `<details><summary>Full page</summary><img src="${frame.full}" alt="${name}, full page, ${esc(viewport)}" loading="lazy"></details>` : '',
  ].join('');
  return `<figure class="shot"><figcaption>${name}<span>${esc(label)}</span></figcaption>`
    + `<div class="frame"><div class="img">${img}${markers(frame, view, colWidth)}</div></div>${more}</figure>`;
}

function section(c, i) {
  const warn = [
    ...(c.identical ? ['Before and after are pixel-identical in every viewport. The capture shows the wrong state, the wrong route, or the same server on both sides. Fix the capture before showing this to anyone.'] : []),
    ...(c.warnings || []),
  ];
  const frames = (c.frames || []).map((f) => {
    const label = `${f.viewport} ${f.width}x${f.height}${f.crop ? ', zoomed to the changed region' : ''}`;
    return `<div class="pair ${f.viewport === 'phone' ? 'phone' : 'wide'}"><h4>${esc(label)}${f.identical ? ' <em>no visible difference</em>' : ''}</h4><div class="sides">`
      + figure('before', f.before, f.viewport, c.beforeLabel || '', f.crop, f.width <= 600 ? 380 : 620) + figure('after', f.after, f.viewport, c.afterLabel || '', f.crop, f.width <= 600 ? 380 : 620) + '</div></div>';
  }).join('');
  const notes = (c.notes || []).map((n) => `<li><span class="num">${esc(n.n)}</span><div>${esc(n.note)}</div></li>`).join('');
  const files = (c.files || []).length ? `<p class="files">${c.files.map((f) => `<code>${esc(f)}</code>`).join(' ')}</p>` : '';
  return `<section id="c${i + 1}"><h2><span class="cnum">${i + 1}</span>${esc(c.title)}</h2>`
    + (c.route ? `<p class="route"><code>${esc(c.route)}</code></p>` : '')
    + (c.caption ? `<p class="caption">${esc(c.caption)}</p>` : '')
    + (warn.length ? `<ul class="warn">${warn.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '')
    + (notes ? `<ol class="notes">${notes}</ol>` : '')
    + frames + files + '</section>';
}

export function buildPage({ title = 'UI changes, before and after', summary = '', meta = [], changes = [] }) {
  const toc = changes.length > 1 ? `<nav><ol>${changes.map((c, i) => `<li><a href="#c${i + 1}">${esc(c.title)}</a></li>`).join('')}</ol></nav>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="generator" content="ui-diffs"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f5f6f4;--card:#fff;--ink:#16191a;--mute:#5d6669;--line:#d6dbd9;--mark:#ffcf33;--mark-ink:#1b1600;--box:#ff9f1a;--warn:#fff1d6;--warn-ink:#5a3a00}
@media (prefers-color-scheme:dark){:root{--bg:#111415;--card:#1a1e20;--ink:#e8ecec;--mute:#9aa4a6;--line:#2e3538;--warn:#3a2c10;--warn-ink:#ffdf9e}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
header,section{padding:28px clamp(14px,3vw,40px)}header{border-bottom:1px solid var(--line)}
h1{font-size:28px;line-height:1.2;margin:0 0 8px}.summary{font-size:17px;margin:0 0 8px}
.meta{color:var(--mute);font-size:14px;margin:0;padding:0;list-style:none}.meta li{margin:2px 0}
nav ol{margin:12px 0 0;padding-left:22px;font-size:15px}a{color:inherit}
section{border-bottom:1px solid var(--line)}
h2{font-size:22px;margin:0 0 4px;display:flex;align-items:center;gap:10px}
.cnum{display:inline-grid;place-items:center;min-width:30px;height:30px;border-radius:8px;background:var(--ink);color:var(--bg);font-size:15px}
.route{margin:0 0 6px;color:var(--mute)}.caption{font-size:17px;margin:0 0 10px}
.warn{background:var(--warn);color:var(--warn-ink);border:1px solid var(--box);border-radius:8px;padding:10px 14px 10px 32px;margin:10px 0}
.notes{list-style:none;padding:0;margin:12px 0 4px}.notes li{display:flex;gap:10px;align-items:flex-start;margin:0 0 8px}
.num{flex:none;display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--mark);color:var(--mark-ink);font-weight:700;font-size:13px;box-shadow:0 0 0 2px rgba(0,0,0,.65)}
h4{font-size:14px;color:var(--mute);margin:20px 0 8px;font-weight:600}h4 em{font-style:normal;color:var(--box);margin-left:6px}
.sides{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;align-items:start}
.phone .sides{grid-template-columns:repeat(2,minmax(0,430px))}
@media (max-width:820px){.sides,.phone .sides{grid-template-columns:minmax(0,1fr)}}
.shot{margin:0;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px 12px}
figcaption{font-weight:700;font-size:14px;margin:0 0 8px;display:flex;justify-content:space-between;gap:8px}figcaption span{font-weight:400;color:var(--mute)}
.frame{padding-left:40px}.img{position:relative}
.img img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:4px}
.crop{position:relative;overflow:hidden;border:1px solid var(--line);border-radius:4px}.img .crop img{position:absolute;max-width:none;height:auto;border:0;border-radius:0}
.box{position:absolute;border:2px solid var(--box);border-radius:4px;pointer-events:none;box-shadow:0 0 0 1px rgba(0,0,0,.35)}
.tab{position:absolute;left:0;top:0;transform:translate(-50%,-50%);min-width:15px;height:15px;padding:0 3px;border-radius:8px;background:var(--box);color:#1b1000;font:700 10px/15px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 1px rgba(0,0,0,.35)}
.lead{position:absolute;left:-14px;width:14px;height:2px;background:var(--box);transform:translateY(-50%);pointer-events:none}
.mark{position:absolute;left:-40px;transform:translateY(-50%);width:26px;height:26px;border-radius:50%;background:var(--mark);color:var(--mark-ink);font:700 13px/26px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px rgba(0,0,0,.65)}
.mark.off{opacity:.55}
.empty{color:var(--mute);margin:30px 0;text-align:center}
details{margin-top:8px}summary{cursor:pointer;font-size:14px;color:var(--mute)}details img{display:block;width:100%;height:auto;margin-top:8px;border:1px solid var(--line)}
.img img{cursor:zoom-in}dialog{padding:0;border:0;max-width:96vw;max-height:96vh;background:transparent}dialog::backdrop{background:rgba(0,0,0,.8)}dialog img{display:block;max-width:none;cursor:zoom-out}
.files{margin:14px 0 0;color:var(--mute);font-size:13px;display:flex;flex-wrap:wrap;gap:6px}
code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
</style></head><body>
<header><h1>${esc(title)}</h1>${summary ? `<p class="summary">${esc(summary)}</p>` : ''}
<ul class="meta">${meta.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>${toc}</header>
${changes.map(section).join('\n')}
<dialog id="zoom"><img alt=""></dialog>
<script>
// click a frame to see the whole screenshot at full size; click again or press Escape to close
var d = document.getElementById('zoom');
document.addEventListener('click', function (e) {
  var t = e.target;
  if (t.closest && t.closest('dialog')) { d.close(); return; }
  if (t.tagName === 'IMG' && t.closest('.img')) { d.firstChild.src = t.src; d.firstChild.alt = t.alt; d.showModal(); }
});
</script>
</body></html>
`;
}
