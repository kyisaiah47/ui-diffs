// Tests for the capture script and the page builder, with a fake browser driver. The fake "renders"
// a page by fetching its HTML and uses those bytes as the screenshot, so a real before/after server
// pair (a git worktree of HEAD and the working tree, each served by python3 -m http.server) is
// exercised end to end without any browser.
//   node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPage, BUBBLE_JS } from '../uid/page.mjs';
import { run, validate, openCommand, isLocal, defaultOut } from '../uid/shoot.mjs';

function fakeDriver(log = []) {
  const page = {
    html: '', vp: null,
    async setViewport(vp) { this.vp = vp; },
    async setUserAgent() {},
    async goto(url) { log.push(url); this.html = await (await fetch(url)).text(); },
    async addStyleTag() {},
    async evaluateOnNewDocument(src) { log.push(`guard:${src.includes('__blockedExternalHrefs')}`); },
    async emulateMediaFeatures() {},
    async setRequestInterception() {},
    on() {},
    async focus() {}, async hover() {}, async waitForSelector() {},
    keyboard: { async press() {}, async type() {} },
    async evaluate(fn, arg) {
      if (Array.isArray(arg)) return arg.map((s) => (this.html.includes(`class="${s.slice(1)}"`) ? { x: 40, y: 120, w: 300, h: 40 } : null));
      return undefined;
    },
    async screenshot({ fullPage }) { return Buffer.from(`${fullPage ? 'full:' : ''}${this.vp.width}:${this.html}`); },
    async close() { log.push('page-closed'); },
  };
  return {
    log,
    async connect(opts) { log.push(`connect:${opts.browserURL}`); return { newPage: async () => page, disconnect: () => log.push('disconnected') }; },
    async launch() { throw new Error('tests never launch a browser'); },
  };
}

function fixtureRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uid-test-')));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1 class="title">Old title</h1>\n');
  fs.writeFileSync(path.join(dir, 'site.css'), 'h1{color:gray}\n');
  git('add', 'index.html', 'site.css');
  git('commit', '-q', '-m', 'init');
  return dir;
}

const SERVE = 'python3 -m http.server {port} --bind 127.0.0.1';

function spec(over = {}) {
  return {
    title: 'Title badge',
    browser: { cdp: 'http://127.0.0.1:1' },
    before: { rev: 'HEAD', start: SERVE },
    after: { start: SERVE },
    changes: [{ title: 'New badge beside the title', route: '/index.html', caption: 'Adds a badge so the status is visible without opening the page.',
      files: ['index.html', 'site.css'], marks: [{ selector: '.badge', note: 'The new badge.' }, { selector: '.title', note: 'Title unchanged, now with room for the badge.' }] }],
    ...over,
  };
}

function withState(fn) {
  return async () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'uid-state-'));
    const prev = { s: process.env.UI_DIFFS_STATE, c: process.env.UI_DIFFS_CONFIG, o: process.env.UI_DIFFS_OPEN };
    process.env.UI_DIFFS_STATE = state;
    process.env.UI_DIFFS_CONFIG = path.join(state, 'none.json');
    delete process.env.UI_DIFFS_OPEN;
    try { await fn(state); } finally {
      for (const [k, v] of [['UI_DIFFS_STATE', prev.s], ['UI_DIFFS_CONFIG', prev.c], ['UI_DIFFS_OPEN', prev.o]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}

test('before comes from a worktree of HEAD, after from the working tree', withState(async (state) => {
  const repo = fixtureRepo();
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1 class="title">Old title <span class="badge">New</span></h1>\n');
  fs.writeFileSync(path.join(repo, 'site.css'), 'h1{color:black}\n');
  const driver = fakeDriver();
  const opened = [];
  const r = await run(spec(), { specDir: repo, driver, opener: (f) => opened.push(f), log: () => {} });
  assert.equal(r.unfit, 0);
  assert.equal(opened[0], r.file);
  assert.ok(r.file.startsWith(path.join(repo, 'ui-diffs')));
  const html = fs.readFileSync(r.file, 'utf8');
  assert.equal((html.match(/<div class="img">/g) || []).length, 4, 'desktop and phone, two sides each');
  assert.ok(!/src="(?!data:)/.test(html), 'self-contained: no external image');
  const shots = [...new Set([...html.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map((m) => m[1]))].map((b) => Buffer.from(b, 'base64').toString());
  assert.ok(shots[0].includes('Old title') && !shots[0].includes('badge'), 'before is HEAD');
  assert.ok(shots[1].includes('class="badge"'), 'after is the working tree');
  assert.ok(driver.log.includes('guard:true') && driver.log.includes('page-closed') && driver.log.includes('disconnected'));
  // the worktree is gone and the repo has no leftover worktree registration
  assert.equal(execFileSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length, 1);
  const rec = fs.readFileSync(path.join(state, 'pages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rec[0].event, 'page');
  assert.deepEqual(Object.keys(rec[0].files).sort(), [path.join(repo, 'index.html'), path.join(repo, 'site.css')]);
}));

test('identical before and after is flagged and exits unfit', withState(async () => {
  const repo = fixtureRepo();
  const s = spec();
  s.changes[0].marks = [{ selector: '.title', note: 'Title.' }];
  const r = await run(s, { specDir: repo, driver: fakeDriver(), opener: () => {}, log: () => {} });
  assert.equal(r.unfit, 1);
  assert.ok(r.changes[0].identical);
  assert.match(fs.readFileSync(r.file, 'utf8'), /pixel-identical/);
}));

test('a marker that points at nothing in AFTER is a warning', withState(async () => {
  const repo = fixtureRepo();
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1 class="title">New title</h1>\n');
  const r = await run(spec(), { specDir: repo, driver: fakeDriver(), opener: () => {}, log: () => {} });
  assert.equal(r.unfit, 1);
  assert.match(r.changes[0].warnings[0], /marker 1 \(\.badge\) was not found in AFTER/);
}));

test('a running baseline URL and one viewport', withState(async () => {
  const repo = fixtureRepo();
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1 class="title">x <b class="badge">y</b></h1>\n');
  const driver = fakeDriver();
  const s = spec({ viewports: ['desktop'], out: 'review.html' });
  // before: the same python server, started by the test, standing in for "a running baseline"
  const r = await run({ ...s, before: { rev: 'HEAD', start: SERVE, label: 'main' } }, { specDir: repo, driver, open: false, log: () => {} });
  assert.equal(r.file, path.join(repo, 'review.html'));
  assert.equal(r.changes[0].frames.length, 1);
  assert.match(fs.readFileSync(r.file, 'utf8'), /Before: main\. After: working tree\./);
}));

test('spec validation demands captions and marks with notes', () => {
  assert.throws(() => validate({ changes: [] }), /at least one change/);
  assert.throws(() => validate({ changes: [{ title: 'a', marks: [{ selector: 'x', note: 'n' }] }] }), /caption/);
  assert.throws(() => validate({ changes: [{ title: 'a', caption: 'c' }] }), /at least one mark/);
  assert.throws(() => validate({ changes: [{ title: 'a', caption: 'c', marks: [{ selector: 'x' }] }] }), /selector and a note/);
});

test('opener comes only from configuration', () => {
  assert.equal(openCommand('/x.html', '', {}), null);
  assert.deepEqual(openCommand('/x.html', 'my-viewer', {}), ['/bin/sh', ['-c', 'my-viewer "$1"', 'ui-diffs-open', '/x.html']]);
  assert.equal(openCommand('/x.html', 'a', { UI_DIFFS_OPEN: 'b' })[1][1], 'b "$1"');
});

test('localhost detection for proxyLocal', () => {
  for (const u of ['http://localhost:3000/', 'http://127.0.0.1:5173/a', 'http://localhost']) assert.ok(isLocal(u), u);
  for (const u of ['https://example.com/', 'http://localhost.example.com/']) assert.ok(!isLocal(u), u);
});

test('default output path is dated and slugged inside the repo', () => {
  const p = defaultOut({ title: 'Search bar: state picker!' }, '/r');
  assert.match(p, /^\/r\/ui-diffs\/\d{4}-\d{2}-\d{2}-search-bar-state-picker\/index\.html$/);
});

test('page: house rules (no body-text width caps, no one-side borders)', () => {
  const html = buildPage({ changes: [] });
  const css = html.replace(/@media\s*\([^)]*\)/g, '');
  const capped = [...css.matchAll(/([^{}]+)\{[^}]*max-width\s*:[^}]*\}/g)].map((m) => m[1].trim()).filter((sel) => !/img|dialog/.test(sel));
  assert.deepEqual(capped, [], 'no max-width on text');
  const sides = [...css.matchAll(/border-(?:left|right|top|bottom)\s*:([^;}]*)/g)].map((m) => m[1].trim());
  assert.ok(sides.every((v) => v === '1px solid var(--line)'), `only 1px hairline dividers on one side: ${sides}`);
});

test('focusCrop: union of both sides, padded, at least minWidth, clamped, null when it is most of the frame', async () => {
  const { focusCrop } = await import('../uid/page.mjs');
  const c = focusCrop([[{ x: 100, y: 100, w: 50, h: 20 }], [{ x: 300, y: 140, w: 40, h: 20 }]], 1440, 900);
  assert.deepEqual(c, { x: 0, y: 0, w: 760, h: 300 });
  const mid = focusCrop([[{ x: 1000, y: 600, w: 100, h: 40 }]], 1440, 900);
  assert.equal(mid.w, 760); assert.ok(mid.x + mid.w <= 1440 && mid.y + mid.h <= 900);
  assert.equal(focusCrop([[{ x: 0, y: 0, w: 1440, h: 900 }]], 1440, 900), null);
  assert.equal(focusCrop([[null], []], 1440, 900), null);
  assert.equal(focusCrop([[{ x: 0, y: 2000, w: 10, h: 10 }]], 1440, 900), null, 'boxes below the fold do not count');
});

const F = (marks, w = 1000, h = 500) => ({ src: 'data:image/png;base64,AA', width: w, height: h, marks });

test('page: gutter pins, outlines, off-frame pins, escaping, two columns', () => {
  const html = buildPage({ title: 'T <script>', changes: [{ title: 'C', caption: 'why', notes: [{ n: 1, note: 'a' }, { n: 2, note: 'b' }],
    frames: [{ viewport: 'desktop', width: 1000, height: 500, before: F([{ n: 1, box: null }]), after: F([{ n: 1, box: { x: 100, y: 50, w: 200, h: 20 } }, { n: 2, box: { x: 0, y: 900, w: 10, h: 10 } }]) }] }] });
  assert.match(html, /T &lt;script&gt;/);
  assert.match(html, /class="ol ol-after" data-c="0" data-n="1" style="left:10\.00%;top:10\.00%;width:20\.00%;height:4\.00%"/);
  assert.match(html, /<button type="button" class="pin pin-after" data-c="0" data-n="1" data-side="after" aria-expanded="false" aria-label="After, marker 1" style="top:12\.00%">1<\/button>/);
  assert.match(html, /class="pin pin-after off"[^>]*title="Marker 2 is below this frame"/);
  assert.match(html, /\.pair\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});

test('page: notes are buttons tied to their pins, and the note data is embedded as JSON', () => {
  const html = buildPage({ changes: [{ title: 'A</script><b>', caption: 'c', notes: [{ n: 1, note: 'first' }],
    frames: [{ viewport: 'desktop', width: 1000, height: 500, before: F([]), after: F([{ n: 1, box: { x: 10, y: 10, w: 10, h: 10 } }]) }] }] });
  assert.match(html, /<button type="button" class="note" data-note data-c="0" data-n="1"><span class="num">1<\/span><span class="txt">first<\/span><\/button>/);
  const json = html.match(/<script type="application\/json" id="uid-notes">([\s\S]*?)<\/script>/)[1];
  assert.ok(!json.includes('</script>'), 'a title cannot close the data script');
  assert.deepEqual(JSON.parse(json), [{ title: 'A</script><b>', caption: 'c', notes: { 1: 'first' } }]);
  assert.match(html, /bubble/);
  assert.match(html, /e\.key === 'Escape'/);
});

test('page: desktop pairs span the card, phone pairs sit beside the notes rail', () => {
  const html = buildPage({ changes: [{ title: 'L', notes: [{ n: 1, note: 'x' }], frames: [
    { viewport: 'desktop', width: 1440, height: 900, crop: { x: 0, y: 0, w: 760, h: 300 }, before: F([], 1440, 900), after: F([], 1440, 900) },
    { viewport: 'phone', width: 390, height: 844, before: null, after: F([], 390, 844) }] }] });
  const sec = html.slice(html.indexOf('<section'));
  assert.ok(sec.indexOf('pairwrap wide') < sec.indexOf('class="lower"'), 'desktop pair comes before the lower row');
  assert.ok(sec.indexOf('class="lower"') < sec.indexOf('pairwrap phone') && sec.indexOf('pairwrap phone') < sec.indexOf('class="rail"'));
  assert.match(sec, /zoomed to the change/);
  assert.match(sec, /aspect-ratio:760\/300/);
  assert.match(sec, /The element was not on the page before this change\./);
});

test('page: two marks on one row get pins at least 32 screen px apart', () => {
  const html = buildPage({ changes: [{ title: 'Row', frames: [{ viewport: 'phone', width: 390, height: 844, before: null,
    after: F([{ n: 1, box: { x: 20, y: 300, w: 350, h: 40 } }, { n: 2, box: { x: 280, y: 305, w: 80, h: 30 } }], 390, 844) }] }] });
  const tops = [...html.matchAll(/class="pin pin-after"[^>]*style="top:([\d.]+)%"/g)].map((m) => +m[1]);
  assert.equal(tops.length, 2);
  assert.ok(tops[1] - tops[0] >= 32 / (330 * 844 / 390) * 100 - 0.01, `pins spread: ${tops}`);
});

test('page: the bubble script places the bubble beside the frame and avoids the outlines', () => {
  assert.match(BUBBLE_JS, /frame\.right \+ g/);
  assert.match(BUBBLE_JS, /keep\.some\(function \(k\) \{ return hits\(r, k\); \}\)/);
});
