// ui-diffs page builder: turns captured before/after frames into ONE self-contained HTML file.
// Pure function, no I/O, so it is tested without a browser.
//
//   buildPage({ title, summary, meta, changes: [Change] }) -> html string
//
//   Change = { title, caption, route, files: [path], notes: [{ n, note }], warnings: [string],
//              identical: bool, beforeLabel, afterLabel,
//              frames: [{ viewport: 'desktop'|'phone'|string, width, height, crop: {x,y,w,h}|null,
//                         identical: bool, before: Frame|null, after: Frame|null }] }
//   Frame  = { src (data: URI), width, height (CSS px of the frame), full: data URI|null,
//              marks: [{ n, box: { x, y, w, h } | null }] }
//
// The layout ("editorial"): a serif title and lede, a pill list of the changes, then one white card
// per change. Inside a card: kicker, serif heading, caption; the wide (desktop) pair across the full
// card width; then the phone pair beside a sticky "What changed" list. Rules it keeps, each from a
// complaint seen in real reviews:
//  - before and after sit side by side, same viewport, same scroll position;
//  - numbered pins sit in a gutter LEFT of each frame with a short leader, and the changed element is
//    outlined (red in before, green in after): nothing is painted across the text under review;
//  - wide frames are zoomed to the changed region (same region on both sides);
//  - clicking a pin, or a note in the list, opens a bubble BESIDE the frame (never over the outlined
//    element) with what changed and why; Esc or a click elsewhere closes it; hover links pin and note;
//  - frames are first-screen captures; the full page, when captured, is behind a <details>;
//  - a change whose before and after are pixel-identical, or whose marker points at nothing, carries a
//    warning at the top of its card.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pct = (v, of) => (Math.max(0, Math.min(of, v)) / of * 100);
const f2 = (v) => v.toFixed(2);

/**
 * The region of a wide frame worth showing: the union of every marked element on BOTH sides, padded,
 * at least minWidth wide, clamped to the frame. The same rectangle is used for before and after so the
 * two columns stay comparable. Returns null (show the whole frame) when nothing is marked in view or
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

/** Outlines and gutter pins for one frame, in percent of the shown region. Pins are spread at least
 *  32 screen px apart at the column width the frame is shown at, so marks on one row never overlap. */
export function overlays(frame, view, ci, side, colWidth) {
  const items = [];
  for (const { n, box } of frame.marks || []) {
    if (!box) continue;
    const b = { x: box.x - view.x, y: box.y - view.y, w: box.w, h: box.h };
    if (!(b.y + b.h > 0 && b.y < view.h && b.x < view.w && b.x + b.w > 0)) {
      const where = b.y >= view.h ? 'below' : (b.y + b.h <= 0 ? 'above' : 'beside');
      items.push({ n, off: where });
      continue;
    }
    const top = pct(b.y, view.h), left = pct(b.x, view.w);
    items.push({ n, top, left, w: pct(b.x + b.w, view.w) - left, h: pct(b.y + b.h, view.h) - top, y: pct(b.y + Math.min(b.h, 28) / 2, view.h) });
  }
  const placed = items.filter((i) => !i.off).sort((a, b) => a.y - b.y);
  const gap = 32 / (colWidth * view.h / view.w) * 100;
  for (let i = 1; i < placed.length; i++) if (placed[i].y - placed[i - 1].y < gap) placed[i].y = placed[i - 1].y + gap;
  const over = placed.length ? placed[placed.length - 1].y - 96 : 0;
  if (over > 0) for (const p of placed) p.y = Math.max(4, p.y - over);
  const label = side === 'before' ? 'Before' : 'After';
  return items.map((i) => (i.off
    ? `<button type="button" class="pin pin-${side} off" data-c="${ci}" data-n="${i.n}" data-side="${side}" aria-expanded="false" aria-label="${label}, marker ${esc(i.n)} (${i.off} this frame)" title="Marker ${esc(i.n)} is ${i.off} this frame" style="top:${i.off === 'below' ? 'calc(100% - 14px)' : '14px'}">${esc(i.n)}</button>`
    : `<span class="ol ol-${side}" data-c="${ci}" data-n="${i.n}" style="left:${f2(i.left)}%;top:${f2(i.top)}%;width:${f2(i.w)}%;height:${f2(i.h)}%"></span>`
      + `<span class="lead lead-${side}" style="top:${f2(i.y)}%"></span>`
      + `<button type="button" class="pin pin-${side}" data-c="${ci}" data-n="${i.n}" data-side="${side}" aria-expanded="false" aria-label="${label}, marker ${esc(i.n)}" style="top:${f2(i.y)}%">${esc(i.n)}</button>`)).join('');
}

function shot(frame, f, ci, side, colWidth) {
  if (!frame) return `<div class="shot empty"><p>${side === 'before' ? 'The element was not on the page before this change.' : 'Not captured.'}</p></div>`;
  const view = f.crop || { x: 0, y: 0, w: frame.width, h: frame.height };
  const alt = `${side === 'before' ? 'Before' : 'After'}, ${f.viewport} ${frame.width}x${frame.height}${f.crop ? `, region ${f.crop.w}x${f.crop.h} at ${f.crop.x},${f.crop.y}` : ''}`;
  const img = f.crop
    ? `<div class="crop" style="aspect-ratio:${view.w}/${view.h}"><img src="${frame.src}" alt="${esc(alt)}" style="width:${f2(frame.width / view.w * 100)}%;left:${f2(-view.x / view.w * 100)}%;top:${f2(-view.y / view.h * 100)}%"></div>`
    : `<img class="plain" src="${frame.src}" width="${frame.width}" height="${frame.height}" alt="${esc(alt)}">`;
  const full = frame.full ? `<details><summary>Full page</summary><img src="${frame.full}" alt="${esc(alt)}, full page" loading="lazy"></details>` : '';
  return `<div class="shot"><div class="img">${img}${overlays(frame, view, ci, side, colWidth)}</div>${full}</div>`;
}

function pair(c, f, ci) {
  const phone = f.width <= 600;
  const label = phone ? `Phone · ${f.width} × ${f.height}` : `${f.viewport === 'desktop' ? 'Desktop' : esc(f.viewport)} · ${f.width} × ${f.height}${f.crop ? ', zoomed to the change' : ''}`;
  const col = phone ? 330 : 560;
  return `<div class="pairwrap ${phone ? 'phone' : 'wide'}"><p class="vp">${label}${f.identical ? ' <em>no visible difference</em>' : ''}</p><div class="pair">`
    + `<div><div class="lab b"><i></i>Before <span>${esc(c.beforeLabel || '')}</span></div>${shot(f.before, f, ci, 'before', col)}</div>`
    + `<div><div class="lab a"><i></i>After <span>${esc(c.afterLabel || '')}</span></div>${shot(f.after, f, ci, 'after', col)}</div></div></div>`;
}

function section(c, ci, total) {
  const warn = [
    ...(c.identical ? ['Before and after are pixel-identical in every viewport. The capture shows the wrong state, the wrong route, or the same server on both sides. Fix the capture before showing this to anyone.'] : []),
    ...(c.warnings || []),
  ];
  const frames = c.frames || [];
  const wide = frames.filter((f) => f.width > 600), phone = frames.filter((f) => f.width <= 600);
  const notes = `<aside class="rail"><h3>What changed</h3><ol class="notes">${(c.notes || []).map((n) => `<li><button type="button" class="note" data-note data-c="${ci}" data-n="${esc(n.n)}"><span class="num">${esc(n.n)}</span><span class="txt">${esc(n.note)}</span></button></li>`).join('')}</ol>`
    + ((c.files || []).length ? `<p class="files">${c.files.map(esc).join(' · ')}</p>` : '') + '</aside>';
  return `<section id="c${ci + 1}"><p class="kicker">Change ${ci + 1} of ${total}</p><h2>${esc(c.title)}</h2>`
    + (c.route ? `<p class="route"><code>${esc(c.route)}</code></p>` : '')
    + (c.caption ? `<p class="cap">${esc(c.caption)}</p>` : '')
    + (warn.length ? `<ul class="warn">${warn.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '')
    + wide.map((f) => pair(c, f, ci)).join('')
    + `<div class="lower">${phone.map((f) => pair(c, f, ci)).join('') || '<div></div>'}${notes}</div></section>`;
}

const SANS = 'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
const SERIF = 'ui-serif,"New York",Georgia,serif';

const CSS = `
:root{--bg:#f7f5f0;--card:#fff;--ink:#1b1d1f;--mute:#6b6f73;--soft:#45484c;--line:#ebe7de;--line2:#e1ddd3;--before:#e5484d;--after:#1f9d63;--glow:rgba(31,157,99,.25);--fill:rgba(31,157,99,.08);--notehl:#eef6f1;--focus:#1a56db;--warn:#fff4e5;--warn-ink:#6a4300}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 ${SANS}}
header{padding:56px clamp(20px,5vw,72px) 28px}h1{font:500 clamp(30px,3.4vw,46px)/1.12 ${SERIF};letter-spacing:-.015em;margin:0 0 14px}
.lede{font-size:18px;color:var(--soft);margin:0 0 10px}.meta{font-size:13px;color:#7a7d80;margin:0;padding:0;list-style:none}.meta li{margin:2px 0}
.toc{display:flex;flex-wrap:wrap;gap:8px;margin:22px 0 0;padding:0;list-style:none}.toc a{display:inline-flex;gap:8px;align-items:center;padding:6px 12px;border:1px solid var(--line2);border-radius:999px;background:#fff;color:inherit;text-decoration:none;font-size:14px}.toc b{font-weight:650;color:var(--after)}
section{margin:0 clamp(12px,3vw,48px) 28px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:clamp(20px,3vw,40px)}
.kicker{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--after);font-weight:650;margin:0 0 6px}
h2{font:500 28px/1.2 ${SERIF};margin:0 0 8px;letter-spacing:-.01em}.route{margin:0 0 6px;color:var(--mute)}code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}.cap{font-size:17px;color:var(--soft);margin:0 0 24px}
.warn{background:var(--warn);color:var(--warn-ink);border:1px solid #f0c27a;border-radius:10px;padding:10px 14px 10px 32px;margin:0 0 20px}
.vp{font-size:13px;color:#7a7d80;margin:0 0 10px;font-weight:600}.vp em{font-style:normal;color:var(--before);margin-left:6px}
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;margin-bottom:28px}
.pairwrap.phone .pair{grid-template-columns:repeat(2,minmax(0,400px))}
.lower{display:grid;grid-template-columns:minmax(0,824px) minmax(260px,1fr);gap:40px;align-items:start}
.rail{position:sticky;top:20px}.rail h3{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#7a7d80;margin:0 0 8px;font-weight:650}
@media (max-width:1280px){.lower{grid-template-columns:minmax(0,1fr)}.rail{position:static}}
@media (max-width:760px){.pair,.pairwrap.phone .pair{grid-template-columns:minmax(0,1fr)}}
.lab{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650;margin-bottom:8px}.lab i{width:8px;height:8px;border-radius:50%}.lab.b i{background:var(--before)}.lab.a i{background:var(--after)}.lab span{font-weight:400;color:#7a7d80}
.shot .img{position:relative;margin-left:40px}.crop{position:relative;overflow:hidden;border-radius:10px}.crop img{position:absolute;max-width:none;height:auto;display:block}
.img img.plain{display:block;width:100%;height:auto;border-radius:10px}.shot .crop,.shot img.plain{box-shadow:0 0 0 1px #e6e2d8,0 6px 20px rgba(30,25,10,.06)}
.empty p{color:#7a7d80;margin:40px 0;text-align:center}
.ol{position:absolute;border:2px solid transparent;border-radius:6px;pointer-events:none;transition:box-shadow .12s,background .12s}.ol-before{border-color:var(--before)}.ol-after{border-color:var(--after)}
.ol.hl,.ol.active{box-shadow:0 0 0 4px var(--glow);background:var(--fill)}
.pin{position:absolute;left:-40px;transform:translateY(-50%);width:26px;height:26px;border-radius:50%;border:0;padding:0;font:700 12px/26px ${SANS};text-align:center;cursor:pointer;color:#fff;box-shadow:0 0 0 2px #fff,0 2px 6px rgba(0,0,0,.25);transition:transform .12s}
.pin-before{background:var(--before)}.pin-after{background:var(--after)}.pin.off{opacity:.55}
.pin:hover,.pin.hl,.pin[aria-expanded=true]{transform:translateY(-50%) scale(1.15)}.pin:focus-visible,.note:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.lead{position:absolute;left:-14px;width:14px;height:2px;transform:translateY(-50%);pointer-events:none}.lead-before{background:var(--before)}.lead-after{background:var(--after)}
.notes{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.note{all:unset;box-sizing:border-box;display:flex;gap:10px;align-items:flex-start;width:100%;cursor:pointer;border-radius:8px;padding:6px 8px}.note .txt{font-size:15px}
.note .num{flex:none;display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--after);color:#fff;font-weight:700;font-size:12px;margin-top:2px}
.note.hl,.note.active{background:var(--notehl)}
.files{margin:8px 0 0;font:12.5px/1.6 ui-monospace,Menlo,monospace;color:#7a7d80}
details{margin:8px 0 0 40px}summary{cursor:pointer;font-size:13px;color:var(--mute)}details img{display:block;width:100%;height:auto;margin-top:8px;border-radius:8px}
.bubble{position:absolute;z-index:50;width:min(340px,calc(100vw - 24px));background:#fff;color:var(--ink);border:1px solid #e4e2dc;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.18);padding:12px 14px;font:14px/1.5 ${SANS}}
.bubble[hidden]{display:none}.b-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.b-num{flex:none;display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;color:#fff;font-weight:700;font-size:12px;background:var(--after)}.b-num.before{background:var(--before)}
.b-title{font-weight:650;font-size:13px;color:var(--mute)}.b-x{margin-left:auto;border:0;background:none;color:var(--mute);font-size:20px;line-height:1;cursor:pointer;padding:0 2px}
.b-note{margin:0 0 8px;font-size:15px}.b-why{margin:0;font-size:13px;color:var(--mute)}.b-why b{color:var(--ink);font-weight:650;margin-right:4px}
.b-side{margin:8px 0 0;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute)}
dialog.zoom{padding:0;border:0;background:transparent;max-width:96vw;max-height:96vh}dialog.zoom::backdrop{background:rgba(0,0,0,.82)}dialog.zoom img{display:block;max-width:none;cursor:zoom-out}
`;

// Bubble placement: beside the frame that holds the pin (right of it, else left of it, else below,
// else above), skipping any spot that would cover an outline of the same mark in either column.
export const BUBBLE_JS = `
(function () {
  var data = JSON.parse(document.getElementById('uid-notes').textContent);
  var bub = document.createElement('div'); bub.className = 'bubble'; bub.setAttribute('role', 'dialog'); bub.hidden = true;
  document.body.appendChild(bub);
  var open = null;
  function sel(c, n) { return '[data-c="' + c + '"][data-n="' + n + '"]'; }
  function mark(c, n, cls, on) { document.querySelectorAll(sel(c, n)).forEach(function (e) { e.classList.toggle(cls, on); }); }
  function hits(a, b) { return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; }
  function place(pin) {
    var frame = (pin.closest('.img') || pin).getBoundingClientRect();
    var bw = bub.offsetWidth, bh = bub.offsetHeight, vw = document.documentElement.clientWidth, g = 14;
    var pr = pin.getBoundingClientRect(), py = Math.max(8, pr.top + pr.height / 2 - 24);
    var keep = [].map.call(document.querySelectorAll('.ol' + sel(pin.dataset.c, pin.dataset.n)), function (e) { return e.getBoundingClientRect(); });
    var spots = [
      { left: frame.right + g, top: py },
      { left: frame.left - 40 - bw - g, top: py },
      { left: frame.left, top: frame.bottom + g },
      { left: frame.left, top: frame.top - bh - g }
    ];
    var pick = null;
    for (var i = 0; i < spots.length && !pick; i++) {
      var s = spots[i], r = { left: s.left, top: s.top, right: s.left + bw, bottom: s.top + bh };
      if (r.left < 8 || r.right > vw - 8) continue;
      if (keep.some(function (k) { return hits(r, k); })) continue;
      pick = s;
    }
    if (!pick) pick = { left: Math.max(8, Math.min(vw - bw - 8, frame.left)), top: frame.bottom + g };
    bub.style.left = (pick.left + window.scrollX) + 'px'; bub.style.top = (pick.top + window.scrollY) + 'px';
  }
  function txt(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  function show(pin) {
    close(false);
    var c = pin.dataset.c, n = pin.dataset.n, ch = data[c], before = pin.dataset.side === 'before';
    bub.innerHTML = '<div class="b-head"><span class="b-num' + (before ? ' before' : '') + '">' + txt(n) + '</span><span class="b-title">' + txt(ch.title) + '</span><button type="button" class="b-x" aria-label="Close">\\u00d7</button></div>'
      + '<p class="b-note">' + txt(ch.notes[n] || '') + '</p>' + (ch.caption ? '<p class="b-why"><b>Why</b>' + txt(ch.caption) + '</p>' : '')
      + '<p class="b-side">' + (before ? 'Before' : 'After') + ' column</p>';
    bub.hidden = false; place(pin);
    mark(c, n, 'active', true); pin.setAttribute('aria-expanded', 'true'); open = pin;
    bub.querySelector('.b-x').onclick = function () { close(true); };
  }
  function close(refocus) {
    if (!open) return;
    var p = open; bub.hidden = true; mark(p.dataset.c, p.dataset.n, 'active', false); p.setAttribute('aria-expanded', 'false'); open = null;
    if (refocus) p.focus();
  }
  document.addEventListener('click', function (e) {
    var p = e.target.closest('.pin');
    if (p) { e.stopPropagation(); if (open === p) close(false); else show(p); return; }
    var li = e.target.closest('[data-note]');
    if (li) {
      var pins = [].filter.call(document.querySelectorAll('.pin' + sel(li.dataset.c, li.dataset.n)), function (x) { return x.offsetParent; });
      var pin = pins.filter(function (x) { return x.dataset.side === 'after'; })[0] || pins[0];
      if (pin) { pin.scrollIntoView({ block: 'center' }); pin.focus({ preventScroll: true }); show(pin); }
      return;
    }
    if (!e.target.closest('.bubble')) close(false);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && open) close(true); });
  window.addEventListener('resize', function () { if (open) place(open); });
  function hover(e, on) { var t = e.target.closest && e.target.closest('.pin,[data-note]'); if (t) mark(t.dataset.c, t.dataset.n, 'hl', on); }
  document.addEventListener('mouseover', function (e) { hover(e, true); });
  document.addEventListener('mouseout', function (e) { hover(e, false); });
  document.addEventListener('focusin', function (e) { hover(e, true); });
  document.addEventListener('focusout', function (e) { hover(e, false); });
  var d = document.createElement('dialog'); d.className = 'zoom'; d.innerHTML = '<img alt="">'; document.body.appendChild(d);
  document.addEventListener('dblclick', function (e) { var i = e.target.closest('.img'); if (!i) return; var im = i.querySelector('img'); d.firstChild.src = im.src; d.firstChild.alt = im.alt; d.showModal(); });
  d.addEventListener('click', function () { d.close(); });
})();`;

export function buildPage({ title = 'UI changes, before and after', summary = '', meta = [], changes = [] }) {
  const notes = JSON.stringify(changes.map((c) => ({ title: c.title || '', caption: c.caption || '', notes: Object.fromEntries((c.notes || []).map((n) => [n.n, n.note])) })))
    .replace(/</g, '\\u003c');
  const toc = changes.length > 1 ? `<ul class="toc">${changes.map((c, i) => `<li><a href="#c${i + 1}"><b>${i + 1}</b>${esc(c.title)}</a></li>`).join('')}</ul>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="generator" content="ui-diffs"><title>${esc(title)}</title>
<style>${CSS}</style></head><body>
<header><h1>${esc(title)}</h1><p class="lede">${summary ? esc(summary) + ' ' : ''}Click a numbered marker to see what changed and why. Double-click a screenshot to see it full size.</p>
<ul class="meta">${meta.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>${toc}</header>
${changes.map((c, i) => section(c, i, changes.length)).join('\n')}
<script type="application/json" id="uid-notes">${notes}</script>
<script>${BUBBLE_JS}</script>
</body></html>
`;
}
