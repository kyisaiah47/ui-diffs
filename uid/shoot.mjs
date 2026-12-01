#!/usr/bin/env node
// ui-diffs shoot: capture BEFORE and AFTER of each UI change at desktop and phone size, mark the
// changed elements, and write ONE self-contained HTML review page. Then open it for the human.
//
//   node uid/shoot.mjs <spec.json> [--out <file.html>] [--no-open] [--session-id <id>]
//   node uid/shoot.mjs open <file.html>       open an existing page and record that it was opened
//
// BEFORE comes from the base revision: either a running baseline URL ("before": {"url": ...}) or
// a throwaway git worktree of a revision with your dev server started in it
// ("before": {"rev": "HEAD", "start": "npm run dev -- --port {port}"}). AFTER comes from the working
// tree: a running URL, or the same "start" command run in the repo itself.
//
// The browser is any Chromium you point it at: "browser": {"cdp": "http://127.0.0.1:9222"} (or
// UI_DIFFS_CDP) attaches to a running one and only opens and closes its own tab; "browser":
// {"executablePath": "..."} (or UI_DIFFS_CHROME) launches one. Needs puppeteer-core.
//
// The page is opened with the command in UI_DIFFS_OPEN, the spec's "open", or "open" in the config
// file (~/.config/ui-diffs/config.json), called with the file path as its one argument.
//
// Exit codes: 0 page written; 2 bad spec or setup; 3 page written but a change is unfit to show
// (before and after identical, or a marked element missing). The page says why at the top of it.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPage, focusCrop } from './page.mjs';

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

// Stops animations, transitions, carets and smooth scrolling so both sides land on the same frame.
const FREEZE_CSS = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';

// A capture never hands a link to another app: activating an anchor whose href is not http(s) or
// in-page (mailto:, tel:, sms:, app schemes) is cancelled and recorded on window.__blockedExternalHrefs.
const LINK_GUARD = `document.addEventListener('click', function (e) {
  var a = e.target && e.target.closest && e.target.closest('a[href]');
  if (a && !/^(https?:|#|\\/|\\.|\\?)/i.test(a.getAttribute('href') || '')) {
    e.preventDefault(); e.stopPropagation();
    (window.__blockedExternalHrefs = window.__blockedExternalHrefs || []).push(a.href);
  }
}, true);`;

export const sha1 = (buf) => createHash('sha1').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function stateDir() {
  const d = process.env.UI_DIFFS_STATE || path.join(os.homedir(), '.local', 'state', 'ui-diffs');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** UI_DIFFS_CONFIG, then .ui-diffs.json in dir, then ~/.config/ui-diffs/config.json. */
export function loadConfig(dir = process.cwd()) {
  for (const f of [process.env.UI_DIFFS_CONFIG, path.join(dir, '.ui-diffs.json'), path.join(os.homedir(), '.config', 'ui-diffs', 'config.json')]) {
    if (f && fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } }
  }
  return {};
}

export function record(entry) {
  fs.appendFileSync(path.join(stateDir(), 'pages.jsonl'), JSON.stringify({ time: Date.now() / 1000, ...entry }) + '\n');
}

export function gitTop(dir) {
  try { return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}

async function waitUp(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' }); if (r.status < 500) return true; } catch { /* not yet */ }
    await sleep(400);
  }
  return false;
}

/**
 * Make one side reachable. Returns { base, label, stop }.
 *   { url }                         a server that is already running
 *   { rev, start, port?, install? } a detached git worktree of rev, with start run inside it
 *   { start, port? }                start run in the repo (the working tree)
 * node_modules from the repo is linked into a worktree unless "linkNodeModules": false.
 */
export async function prepareSide(name, side, repo, { log = () => {}, timeoutMs = 180000 } = {}) {
  if (!side) throw new Error(`spec.${name} is required`);
  if (side.url && !side.start) return { base: side.url.replace(/\/$/, ''), label: side.label || side.url, stop: async () => {} };
  if (!side.start) throw new Error(`spec.${name} needs "url", or "start" (with "rev" for a base revision)`);
  let cwd = repo || process.cwd(), tree = null;
  if (side.rev) {
    if (!repo) throw new Error(`spec.${name}.rev needs a git repo`);
    tree = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `ui-diffs-${name}-`)), 'tree');
    execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', tree, side.rev], { stdio: 'ignore' });
    const sub = side.cwd ? path.relative(repo, path.resolve(repo, side.cwd)) : '';
    cwd = path.join(tree, sub);
    for (const nm of side.linkNodeModules === false ? [] : [...new Set(['node_modules', path.join(sub, 'node_modules')])]) {
      const src = path.join(repo, nm), dst = path.join(tree, nm);
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.symlinkSync(src, dst, 'dir');
    }
    log(`${name}: worktree of ${side.rev} at ${tree}`);
  } else if (side.cwd) cwd = path.resolve(repo || process.cwd(), side.cwd);
  const port = side.port || await freePort();
  const stopTree = () => {
    if (!tree) return;
    try { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', tree], { stdio: 'ignore' }); } catch { fs.rmSync(tree, { recursive: true, force: true }); }
    fs.rmSync(path.dirname(tree), { recursive: true, force: true });
  };
  if (side.install) {
    log(`${name}: ${side.install}`);
    try { execFileSync('/bin/sh', ['-c', side.install], { cwd, stdio: 'ignore', timeout: timeoutMs }); } catch (e) { stopTree(); throw new Error(`${name}: "${side.install}" failed: ${e.message}`); }
  }
  const cmd = side.start.replaceAll('{port}', String(port));
  const child = spawn('/bin/sh', ['-c', cmd], { cwd, detached: true, stdio: 'ignore', env: { ...process.env, PORT: String(port), ...(side.env || {}) } });
  const base = (side.url || `http://127.0.0.1:${port}`).replace(/\/$/, '');
  const stop = async () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    await sleep(300);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    stopTree();
  };
  log(`${name}: ${cmd}  (waiting for ${base}${side.ready || '/'})`);
  if (!await waitUp(base + (side.ready || '/'), side.timeoutMs || timeoutMs)) { await stop(); throw new Error(`${name}: ${base} never answered after "${cmd}"`); }
  return { base, label: side.label || (side.rev ? `${side.rev} (base revision)` : 'working tree'), stop };
}

/** Attach to (cdp) or launch (executablePath) a Chromium. Returns { browser, done }. */
export async function openBrowser(cfg = {}, driver) {
  const lib = driver || (await import('puppeteer-core')).default;
  const cdp = cfg.cdp || process.env.UI_DIFFS_CDP;
  if (cdp) {
    const opts = /^wss?:/.test(cdp) ? { browserWSEndpoint: cdp } : { browserURL: cdp };
    const browser = await lib.connect({ ...opts, defaultViewport: null, protocolTimeout: 180000 });
    return { browser, done: async () => { try { await browser.disconnect(); } catch { /* closed */ } } };
  }
  const executablePath = cfg.executablePath || process.env.UI_DIFFS_CHROME;
  if (!executablePath) throw new Error('no browser: set browser.cdp or UI_DIFFS_CDP (attach), or browser.executablePath or UI_DIFFS_CHROME (launch)');
  const browser = await lib.launch({ executablePath, headless: cfg.headless ?? true, args: ['--mute-audio', ...(cfg.args || [])] });
  return { browser, done: async () => { try { await browser.close(); } catch { /* closed */ } } };
}

export const isLocal = (u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/.test(u);

/** Abort blocked hosts (analytics), and with proxyLocal answer localhost requests from this machine,
 *  for a browser that runs elsewhere (a VM, a container) and cannot reach this machine's localhost. */
async function routeRequests(page, { block = [], proxyLocal = false }) {
  if (!block.length && !proxyLocal) return;
  const blocked = block.map((b) => new RegExp(b));
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    try {
      if (blocked.some((rx) => rx.test(url))) return await req.abort();
      if (!proxyLocal || !isLocal(url)) return await req.continue();
      const headers = Object.fromEntries(Object.entries(req.headers()).filter(([k]) => !/^(host|connection|accept-encoding)$/i.test(k)));
      const res = await fetch(url, { method: req.method(), headers, body: req.postData() ?? undefined, redirect: 'manual' });
      const out = {};
      res.headers.forEach((v, k) => { if (!/^(content-encoding|content-length|transfer-encoding|connection)$/i.test(k)) out[k] = v; });
      await req.respond({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
    } catch { try { await req.abort(); } catch { /* handled */ } }
  });
}

/** Steps that put the page in the state the change is about. A control is reached by keyboard
 *  (focus, then Enter or Space), which is also how the LINK_GUARD above sees it. */
async function act(page, a) {
  if (a.type === 'focus') await page.focus(a.selector);
  else if (a.type === 'activate') { await page.focus(a.selector); await page.keyboard.press(a.key || 'Enter'); }
  else if (a.type === 'type') { await page.focus(a.selector); await page.keyboard.type(a.text, { delay: 20 }); }
  else if (a.type === 'hover') await page.hover(a.selector);
  else if (a.type === 'press') await page.keyboard.press(a.key);
  else if (a.type === 'wait') await page.waitForSelector(a.selector, { timeout: a.timeoutMs || 15000 });
  else if (a.type === 'eval') await page.evaluate(a.script);
  else if (a.type === 'scroll') await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), a.selector);
  else throw new Error(`unknown action type "${a.type}" (focus, activate, type, hover, press, wait, eval, scroll)`);
  await sleep(a.waitMs ?? 600);
}

/** One frame: load, settle, run the change's actions, put the anchor element in view, measure every
 *  marked element, and take a first-screen screenshot (plus the full page when asked). */
export async function capture(page, { url, vp, change, settleMs = 800 }) {
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor ?? 1, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch });
  if (vp.userAgent) await page.setUserAgent(vp.userAgent);
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
  await page.addStyleTag({ content: FREEZE_CSS });
  await page.evaluate(() => document.fonts && document.fonts.ready.then(() => true));
  await sleep(settleMs);
  for (const a of change.actions || []) await act(page, a);
  const sels = (change.marks || []).map((m) => m.selector);
  const anchor = change.anchor ?? sels[0];
  if (anchor && change.scroll !== false) {
    await page.evaluate((s) => { const el = document.querySelector(s); if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' }); }, anchor);
    await sleep(250);
  }
  const boxes = await page.evaluate((list) => list.map((s) => {
    const el = s && document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }), sels);
  const shot = await page.screenshot({ type: 'png' });
  const full = change.full ? await page.screenshot({ type: 'jpeg', quality: 72, fullPage: true }) : null;
  return { shot: Buffer.from(shot), full: full ? Buffer.from(full) : null, boxes };
}

const dataUri = (buf, type) => `data:image/${type};base64,${buf.toString('base64')}`;

export function defaultOut(spec, repo) {
  const slug = String(spec.title || 'ui').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'ui';
  const day = new Date().toISOString().slice(0, 10);
  return path.join(repo || process.cwd(), spec.outDir || 'ui-diffs', `${day}-${slug}`, 'index.html');
}

/** The configured opener as [command, args], or null when none is configured. */
export function openCommand(file, configured = '', env = process.env) {
  const cmd = env.UI_DIFFS_OPEN || configured;
  if (!cmd) return null;
  return ['/bin/sh', ['-c', `${cmd} "$1"`, 'ui-diffs-open', file]];
}

/** Open the page for the human and record it. Returns false when no opener is configured. */
export function openPage(file, { configured = loadConfig(path.dirname(file)).open || '', spawnImpl = spawn, log = (m) => console.error(m) } = {}) {
  const c = openCommand(file, configured);
  if (!c) {
    log(`ui-diffs: no opener configured. Set UI_DIFFS_OPEN (or "open" in ~/.config/ui-diffs/config.json) to the command that opens a file in your browser, then run: node ${process.argv[1] || 'uid/shoot.mjs'} open ${file}`);
    return false;
  }
  const child = spawnImpl(c[0], c[1], { detached: true, stdio: 'ignore' });
  child.unref?.();
  record({ event: 'open', html: path.resolve(file), opened: true });
  return true;
}

export function validate(spec) {
  if (!Array.isArray(spec.changes) || !spec.changes.length) throw new Error('spec.changes must list at least one change');
  spec.changes.forEach((c, i) => {
    if (!c.title) throw new Error(`changes[${i}] needs a title`);
    if (!c.caption) throw new Error(`changes[${i}] (${c.title}) needs a caption: what changed and why it is better, in a sentence or two`);
    if (!(c.marks || []).length) throw new Error(`changes[${i}] (${c.title}) needs at least one mark: {"selector": "...", "note": "what changed here"}`);
    c.marks.forEach((m, j) => { if (!m.selector || !m.note) throw new Error(`changes[${i}].marks[${j}] needs a selector and a note`); });
  });
}

/** Run a whole spec. deps let tests swap the browser driver and the opener. */
export async function run(spec, { specDir = process.cwd(), out, open = true, sessionId = '', driver, opener = openPage, log = (m) => console.error(m) } = {}) {
  validate(spec);
  const cfg = loadConfig(specDir);
  const bcfg = { ...(cfg.browser || {}), ...(spec.browser || {}) };
  const repo = gitTop(spec.repo ? path.resolve(specDir, spec.repo) : specDir);
  const file = path.resolve(out || (spec.out ? path.resolve(specDir, spec.out) : defaultOut(spec, repo)));
  const sides = {};
  let unfit = 0;
  const changes = [];
  const { browser, done } = await openBrowser(bcfg, driver);
  try {
    sides.before = await prepareSide('before', spec.before, repo, { log });
    sides.after = await prepareSide('after', spec.after, repo, { log });
    const page = await browser.newPage();
    try {
      await page.evaluateOnNewDocument(LINK_GUARD);
      await page.emulateMediaFeatures?.([{ name: 'prefers-reduced-motion', value: 'reduce' }, ...(spec.colorScheme ? [{ name: 'prefers-color-scheme', value: spec.colorScheme }] : [])]);
      await routeRequests(page, { block: spec.block || cfg.block || [], proxyLocal: !!bcfg.proxyLocal });
      for (const c of spec.changes) {
        const frames = [], warnings = [];
        for (const v of c.viewports || spec.viewports || ['desktop', 'phone']) {
          const vp = typeof v === 'string' ? VIEWPORTS[v] : v;
          if (!vp) throw new Error(`unknown viewport "${v}"`);
          const vname = typeof v === 'string' ? v : (v.name || `${v.width}x${v.height}`);
          const got = {};
          for (const s of ['before', 'after']) {
            if (s === 'before' && c.new) { got[s] = null; continue; }
            const route = (s === 'before' && c.beforeRoute) || c.route || '/';
            log(`  ${c.title} · ${vname} · ${s}  ${sides[s].base}${route}`);
            got[s] = await capture(page, { url: sides[s].base + route, vp, change: c, settleMs: spec.settleMs });
          }
          const mk = (g) => g && { src: dataUri(g.shot, 'png'), full: g.full ? dataUri(g.full, 'jpeg') : null, width: vp.width, height: vp.height,
            marks: c.marks.map((m, j) => ({ n: j + 1, box: g.boxes[j] })) };
          const identical = !!(got.before && got.after && sha1(got.before.shot) === sha1(got.after.shot));
          c.marks.forEach((m, j) => {
            const side = m.side || 'after';
            if (side !== 'before' && got.after && !got.after.boxes[j]) warnings.push(`${vname}: marker ${j + 1} (${m.selector}) was not found in AFTER, so it points at nothing.`);
            if (side === 'before' && got.before && !got.before.boxes[j]) warnings.push(`${vname}: marker ${j + 1} (${m.selector}) was not found in BEFORE.`);
          });
          // zoom wide frames to the changed region (the same region on both sides); "zoom": false shows the whole screen
          const zoom = c.zoom ?? spec.zoom ?? true;
          const crop = zoom && vp.width > 600 ? focusCrop([got.before?.boxes || [], got.after?.boxes || []], vp.width, vp.height, typeof zoom === 'object' ? zoom : {}) : null;
          frames.push({ viewport: vname, width: vp.width, height: vp.height, identical, crop, before: mk(got.before), after: mk(got.after) });
        }
        const identical = frames.length > 0 && frames.every((f) => f.identical);
        if (identical || warnings.length) unfit++;
        changes.push({ title: c.title, caption: c.caption, route: c.route || '/', files: c.files || [], identical, warnings,
          beforeLabel: sides.before.label, afterLabel: sides.after.label, notes: c.marks.map((m, j) => ({ n: j + 1, note: m.note })), frames });
      }
    } finally { try { await page.close(); } catch { /* gone */ } }
  } finally {
    for (const s of Object.values(sides)) await s.stop();
    await done();
  }
  const meta = [
    `Before: ${sides.before.label}. After: ${sides.after.label}.`,
    `Captured ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC with reduced motion and animations frozen. Each frame is the first screen, scrolled so the first marked element is in view.`,
    'Numbered markers in the left gutter point at the outlined element. The numbered notes say what changed there.',
  ];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildPage({ title: spec.title || 'UI changes, before and after', summary: spec.summary || '', meta, changes }));
  // What this page covers, by content hash, so the Stop hook can tell a current page from a stale one.
  const covered = {};
  for (const f of spec.changes.flatMap((c) => c.files || [])) {
    const abs = path.resolve(repo || specDir, f);
    try { covered[fs.realpathSync(abs)] = sha1(fs.readFileSync(abs)); } catch { covered[abs] = null; }
  }
  record({ event: 'page', html: file, repo, session: sessionId, files: covered, unfit, opened: false });
  log(`wrote ${file}  (${changes.length} change${changes.length === 1 ? '' : 's'}${unfit ? `, ${unfit} UNFIT: read the warning at the top of each` : ''})`);
  if (open) opener(file, { configured: spec.open || cfg.open || '' });
  return { file, unfit, changes };
}

export async function main(argv) {
  if (argv[0] === 'open') {
    if (!argv[1] || !fs.existsSync(argv[1])) { console.error('usage: shoot.mjs open <file.html>'); return 2; }
    return openPage(path.resolve(argv[1])) ? 0 : 2;
  }
  const args = { open: true };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-open') args.open = false;
    else if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--session-id') args.sessionId = argv[++i];
    else rest.push(argv[i]);
  }
  if (!rest[0]) { console.error('usage: shoot.mjs <spec.json> [--out file.html] [--no-open] [--session-id id]\n       shoot.mjs open <file.html>'); return 2; }
  let spec;
  try { spec = JSON.parse(fs.readFileSync(rest[0], 'utf8')); } catch (e) { console.error(`cannot read spec: ${e.message}`); return 2; }
  args.sessionId ||= process.env.CLAUDE_SESSION_ID || process.env.CODEX_THREAD_ID || '';
  try {
    const r = await run(spec, { ...args, specDir: path.dirname(path.resolve(rest[0])) });
    console.log(r.file);
    return r.unfit ? 3 : 0;
  } catch (e) { console.error(`ui-diffs: ${e.message}`); return 2; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
