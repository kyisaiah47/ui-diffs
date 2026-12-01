#!/usr/bin/env python3
"""ui-diffs guard: a coding agent that changed UI files may not end its session until a before/after
review page covering those changes exists and was opened for the human.

    guard.py start      SessionStart hook: records when this session began
    guard.py check      Stop hook: blocks the stop while a UI file this session changed has no
                        current, opened ui-diffs page
    guard.py skip --session-id ID "<reason>"
                        the escape hatch: records a reason, lets the stop through, and the agent
                        must say that reason to the human in its final message

Works with Claude Code and Codex: both send hook JSON on stdin and read {"decision": "block",
"reason": ...} from a Stop hook. Standard library only, Python 3.8+.

What counts as a UI change: a path a write tool call in this session's transcript targeted (Edit,
Write, MultiEdit, an apply_patch header, a shell redirect, cp/mv/tee/sed -i) that matches ui_globs,
matches no exclude_globs, still exists, and was modified inside this session's window.

What covers it: a page record (written by shoot.mjs to <state>/pages.jsonl) made inside this
session's window that lists the path with the SAME content hash it has now. Editing the file after
the page was made makes the page stale, and the stop is blocked again. With require_open (default
on) the page must also have been opened.

The guard fails open: any error of its own lets the stop through and prints the error to stderr.
"""
import fnmatch
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

DEFAULTS = {
    "ui_globs": ["*.tsx", "*.jsx", "*.vue", "*.svelte", "*.astro", "*.css", "*.scss", "*.sass",
                 "*.less", "*.styl", "*.html", "*.htm", "*.erb", "*.hbs", "*.njk", "*.liquid",
                 "*.twig", "*.blade.php", "tailwind.config.*"],
    "exclude_globs": ["*/node_modules/*", "*/dist/*", "*/build/*", "*/.next/*", "*/coverage/*",
                      "*/vendor/*", "*/ui-diffs/*", "*.test.*", "*.spec.*", "*.stories.*",
                      "*/__tests__/*", "*/tests/*", "*/test/*", "*/fixtures/*"],
    "roots": [],                 # only paths under these count; empty means anywhere
    "max_blocks": 3,             # 0 = block until resolved
    "slack_seconds": 120,
    "skip_ttl_minutes": 240,
    "require_open": True,
}

EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
SHELL_TOOLS = {"Bash", "exec_command", "shell", "local_shell", "exec"}
PATH_TOKEN = r"[A-Za-z0-9_./~@+-]+"
SHELL_WRITE = [
    re.compile(r"(?<![0-9&<])>>?\s*(" + PATH_TOKEN + ")"),
    re.compile(r"\btee\s+(?:-a\s+)?(" + PATH_TOKEN + ")"),
    re.compile(r"\b(?:sed|perl)\s+-[a-zA-Z]*i[^\s]*\s+(?:-e\s+)?(?:(?:'[^']*'|\"[^\"]*\")\s+)+(" + PATH_TOKEN + ")"),
    re.compile(r"\b(?:cp|mv|install)\s+(?:-[A-Za-z]+\s+)*" + PATH_TOKEN + r"\s+(" + PATH_TOKEN + ")"),
]
PATCH_HEADER = re.compile(r"^\*\*\* (?:Add File|Update File|Move to): (.+)$", re.M)
CD = re.compile(r"(?:^|[;&|]\s*|\n\s*)cd\s+(" + PATH_TOKEN + ")")
LAZY = ("out of scope", "not asked", "wasn't asked", "was not asked", "didn't ask", "later",
        "follow-up", "follow up", "not my task", "not requested", "no time", "trivial", "n/a")


# ---------------------------------------------------------------- config and state

def state_dir():
    d = Path(os.environ.get("UI_DIFFS_STATE") or Path.home() / ".local" / "state" / "ui-diffs")
    d.mkdir(parents=True, exist_ok=True)
    return d


def expand(p):
    return os.path.realpath(os.path.expanduser(str(p)))


def load_config(cwd=None):
    """UI_DIFFS_CONFIG, then .ui-diffs.json in the session's cwd, then ~/.config/ui-diffs/config.json.
    The same file holds shoot.mjs settings (browser, open); the guard ignores keys it does not know."""
    cfg = dict(DEFAULTS)
    candidates = [os.environ.get("UI_DIFFS_CONFIG")]
    if cwd:
        candidates.append(os.path.join(cwd, ".ui-diffs.json"))
    candidates.append(str(Path.home() / ".config" / "ui-diffs" / "config.json"))
    for c in candidates:
        if c and os.path.isfile(c):
            with open(c) as fh:
                cfg.update(json.load(fh))
            break
    cfg["roots"] = [expand(r) for r in cfg.get("roots") or []]
    return cfg


def safe_id(sid):
    return bool(sid) and sid != "nosession" and re.fullmatch(r"[A-Za-z0-9._-]+", sid) is not None


def sha1_file(p):
    h = hashlib.sha1()
    with open(p, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def repo_root(path):
    p = os.path.dirname(path)
    while True:
        if os.path.exists(os.path.join(p, ".git")):
            return p
        parent = os.path.dirname(p)
        if parent == p:
            return None
        p = parent


def is_ui(path, cfg):
    """path is absolute and real. Globs without a slash match the file name; globs with one match
    "/" + the path relative to its repo (or the absolute path outside a repo)."""
    if cfg["roots"] and not any(path == r or path.startswith(r.rstrip("/") + "/") for r in cfg["roots"]):
        return False
    root = repo_root(path)
    rel = "/" + os.path.relpath(path, root) if root else path
    name = os.path.basename(path)

    def hit(globs):
        return any(fnmatch.fnmatch(name if "/" not in g else rel, g) for g in globs)
    return hit(cfg["ui_globs"]) and not hit(cfg["exclude_globs"])


# ---------------------------------------------------------------- the transcript

def parse_ts(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


class Session:
    """Which paths this session wrote, when it started, and its last reply."""

    def __init__(self, cwd):
        self.cwd = cwd
        self.started = None
        self.written = set()
        self.last_reply = ""

    def note(self, token, base):
        token = token.strip().strip("'\"`,()[]{}").rstrip(":;")
        if not token or token.startswith("-") or token.startswith("/dev/") or "$" in token or token.startswith("&"):
            return
        p = os.path.expanduser(token)
        if not os.path.isabs(p):
            p = os.path.join(base or self.cwd or os.getcwd(), p)
        self.written.add(os.path.normpath(p))

    def shell(self, cmd, base):
        cds = CD.findall(cmd)
        if cds:
            first = os.path.expanduser(cds[0])
            base = first if os.path.isabs(first) else os.path.join(base or self.cwd or "", first)
        for rx in SHELL_WRITE:
            for m in rx.finditer(cmd):
                self.note(m.group(1), base)
        for m in PATCH_HEADER.finditer(cmd):
            self.note(m.group(1), base)

    def read(self, path):
        if not path or not os.path.isfile(path):
            return self
        size = os.path.getsize(path)
        with open(path, "rb") as fh:
            if size > 50_000_000:
                fh.seek(size - 50_000_000)
                fh.readline()
            lines = fh.read().decode("utf-8", "replace").splitlines()
        shell_cwd = self.cwd
        for line in lines:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            if self.started is None and row.get("timestamp"):
                self.started = parse_ts(row["timestamp"])
            if isinstance(row.get("cwd"), str) and row.get("type") in ("user", "assistant"):
                shell_cwd = row["cwd"]
            msg = row.get("message") if isinstance(row.get("message"), dict) else None
            if msg and isinstance(msg.get("content"), list):          # Claude Code
                for b in msg["content"]:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "tool_use":
                        name, inp = b.get("name") or "", b.get("input") or {}
                        if name in EDIT_TOOLS:
                            fp = inp.get("file_path") or inp.get("notebook_path")
                            if isinstance(fp, str):
                                self.note(fp, shell_cwd)
                        elif name in SHELL_TOOLS and isinstance(inp.get("command"), str):
                            self.shell(inp["command"], shell_cwd)
                    elif b.get("type") == "text" and row.get("type") == "assistant":
                        self.last_reply = b.get("text") or self.last_reply
            payload = row.get("payload") if row.get("type") == "response_item" else None
            if isinstance(payload, dict):                                # Codex
                kind = payload.get("type")
                if kind in ("function_call", "custom_tool_call", "local_shell_call"):
                    self.codex_call(payload)
                elif kind == "message" and payload.get("role") == "assistant":
                    text = " ".join(c.get("text", "") for c in payload.get("content") or [] if isinstance(c, dict))
                    if text.strip():
                        self.last_reply = text
        if self.started is None:
            try:
                self.started = os.path.getctime(path)
            except OSError:
                pass
        return self

    def codex_call(self, payload):
        raw = payload.get("arguments") or payload.get("input") or payload.get("action") or ""
        args = raw
        if isinstance(raw, str):
            try:
                args = json.loads(raw)
            except ValueError:
                args = raw
        base = self.cwd
        if isinstance(args, dict):
            base = args.get("workdir") or args.get("cwd") or base
            cmd = args.get("cmd") or args.get("command") or args.get("input") or ""
            if isinstance(cmd, list):
                cmd = " ".join(str(c) for c in cmd)
        else:
            cmd = str(args).replace('\\"', '"').replace("\\n", "\n")
        self.shell(cmd, base)


def window_start(sid, session, cfg):
    starts = []
    if safe_id(sid):
        try:
            starts.append(float((state_dir() / "sessions" / (sid + ".start")).read_text().strip()))
        except (OSError, ValueError):
            pass
    if session.started:
        starts.append(session.started)
    if not starts:
        return None
    return min(starts) - float(cfg.get("slack_seconds", 120))


# ---------------------------------------------------------------- pages and skips

def page_records(since):
    """(pages, opened): pages made since `since` as {html, files}, and the set of opened html paths."""
    pages, opened = [], set()
    try:
        rows = (state_dir() / "pages.jsonl").read_text().splitlines()
    except OSError:
        return pages, opened
    for row in rows:
        try:
            r = json.loads(row)
        except ValueError:
            continue
        if not isinstance(r, dict) or float(r.get("time") or 0) < since:
            continue
        html = r.get("html") or ""
        if r.get("opened"):
            opened.add(html)
        if r.get("event") == "page":
            pages.append(r)
    return pages, opened


def active_skip(sid, cfg):
    if not safe_id(sid):
        return None
    ttl = float(cfg.get("skip_ttl_minutes", 240)) * 60
    found = None
    try:
        rows = (state_dir() / "skips.tsv").read_text().splitlines()
    except OSError:
        return None
    for row in rows:
        parts = row.split("\t", 2)
        if len(parts) != 3 or parts[1] != sid:
            continue
        try:
            age = time.time() - float(parts[0])
        except ValueError:
            continue
        if 0 <= age <= ttl and parts[2].strip():
            found = parts[2].strip()
    return found


def norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


# ---------------------------------------------------------------- the check

def ui_changes(session, start, cfg):
    out = []
    for p in sorted(session.written):
        try:
            real = expand(p)
            if not os.path.isfile(real) or os.path.getmtime(real) < start:
                continue
        except OSError:
            continue
        if is_ui(real, cfg):
            out.append(real)
    return out


def classify(paths, pages, opened, require_open):
    """Split the session's UI paths into (missing, stale, unopened). A path is covered by the
    newest page that lists it with its current hash."""
    missing, stale, unopened = [], [], []
    for p in paths:
        try:
            now = sha1_file(p)
        except OSError:
            continue
        listed = [r for r in pages if p in (r.get("files") or {})]
        current = [r for r in listed if (r.get("files") or {}).get(p) == now]
        if current:
            if require_open and not any(r.get("html") in opened for r in current):
                unopened.append((p, current[-1].get("html")))
        elif listed:
            stale.append((p, listed[-1].get("html")))
        else:
            missing.append(p)
    return missing, stale, unopened


def block(reason):
    print(json.dumps({"decision": "block", "reason": reason}))
    return 0


def cmd_check(event):
    if os.environ.get("UI_DIFFS_SKIP"):
        return 0
    cwd = event.get("cwd") or os.getcwd()
    cfg = load_config(cwd)
    sid = event.get("session_id") or "nosession"
    session = Session(cwd).read(event.get("transcript_path"))
    if not session.written:
        return 0
    start = window_start(sid, session, cfg)
    if start is None:
        return 0
    pages, opened = page_records(start)
    page_files = {expand(r.get("html")) for r in pages if r.get("html")}
    paths = [p for p in ui_changes(session, start, cfg) if p not in page_files]
    if not paths:
        return 0
    missing, stale, unopened = classify(paths, pages, opened, cfg.get("require_open", True))
    here = Path(__file__).resolve()
    shoot = here.parent / "shoot.mjs"

    skip = active_skip(sid, cfg)
    if skip:
        reply = event.get("last_assistant_message") or session.last_reply or ""
        mark = state_dir() / "sessions" / (sid + ".told")
        if (missing or stale or unopened) and reply and norm(skip) not in norm(reply) and not mark.exists():
            mark.parent.mkdir(parents=True, exist_ok=True)
            mark.write_text("1")
            return block("You skipped the before/after page for this session's UI changes. The human has "
                         "to hear why. Say this reason in your final reply, in these words:\n\n  " + skip)
        return 0
    if not (missing or stale or unopened):
        return 0

    counter = state_dir() / "sessions" / (sid + ".blocks")
    counter.parent.mkdir(parents=True, exist_ok=True)
    try:
        n = int(counter.read_text().strip() or 0)
    except (OSError, ValueError):
        n = 0
    lines = []
    lines += ["  no page      " + p for p in missing[:20]]
    lines += ["  stale page   %s  (edited after %s)" % (p, h) for p, h in stale[:20]]
    lines += ["  not opened   %s  (%s)" % (p, h) for p, h in unopened[:20]]
    limit = int(cfg.get("max_blocks", 3))
    if limit and n >= limit:
        print(json.dumps({"systemMessage": "ui-diffs: this session ended with UI changes and no current, "
                          "opened before/after page after %d reminders:\n%s" % (n, "\n".join(lines))}))
        return 0
    counter.write_text(str(n + 1))
    if unopened and not (missing or stale):
        return block("Your before/after page exists but the human has not seen it. Open it:\n\n%s\n\n"
                     "       node %s open <page.html>\n\nThen tell the human it is open and what it shows."
                     % ("\n".join(lines), shoot))
    return block(
        "You changed UI files in this session and there is no current before/after page for them:\n\n%s\n\n"
        "Before you reply, show the human what changed (the ui-diffs skill has the details):\n"
        "  1. Write a spec: before = the base revision (\"rev\": \"HEAD\" plus your dev server's start "
        "command, or a running baseline URL), after = the working tree; one change per visible change, "
        "each with a route, a caption saying what changed and why it is better, the files above, and a "
        "mark (selector + note) on every changed element.\n"
        "  2. Run: node %s <spec.json>\n"
        "     It captures desktop and phone, writes one HTML page with the two columns side by side and "
        "numbered notes, and opens it. Exit code 3 means a pair is identical or a marker points at nothing: "
        "fix the spec, do not show that page.\n"
        "  3. Look at the page yourself before you tell the human it is open.\n\n"
        "If these files changed nothing a person can see (a refactor with identical output, a comment, a "
        "test-only stylesheet), do both:\n"
        "       python3 %s skip --session-id %s \"<what changed and why nothing visible did>\"\n"
        "and say that same reason to the human in your final message."
        % ("\n".join(lines), shoot, here, sid))


def cmd_start(event):
    sid = event.get("session_id") or ""
    if not safe_id(sid):
        return 0
    f = state_dir() / "sessions" / (sid + ".start")
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists():
        f.write_text(str(time.time()))
    return 0


def cmd_skip(argv):
    sid = os.environ.get("UI_DIFFS_SESSION") or os.environ.get("CLAUDE_SESSION_ID") or os.environ.get("CODEX_THREAD_ID") or ""
    if argv[:1] == ["--session-id"]:
        if len(argv) < 2:
            print("--session-id needs a value", file=sys.stderr)
            return 2
        sid, argv = argv[1], argv[2:]
    if not safe_id(sid):
        print("REFUSED: a skip must name its session. Pass --session-id <id> as the Stop hook printed it.", file=sys.stderr)
        return 2
    reason = " ".join(argv).strip()
    if not reason:
        print('usage: guard.py skip --session-id <id> "<what changed and why nothing visible did>"', file=sys.stderr)
        return 2
    if any(c in reason for c in "\t\n\r"):
        print("REFUSED: the reason must fit on one line.", file=sys.stderr)
        return 2
    low = reason.lower()
    if any(w in low for w in LAZY):
        print('REFUSED: "%s" is not a reason. Make the page, or say what changed and why a person would see '
              "no difference." % reason, file=sys.stderr)
        return 3
    if len(reason) < 25:
        print("REFUSED: say what changed and why nothing visible did (25 characters or more).", file=sys.stderr)
        return 3
    with open(state_dir() / "skips.tsv", "a") as fh:
        fh.write("%d\t%s\t%s\n" % (time.time(), sid, reason))
    print("recorded for session %s: no before/after page: %s" % (sid, reason))
    print("Now say that reason to the human in your final message. The record is not the telling.")
    return 0


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "skip":
        return cmd_skip(argv[2:])
    if cmd not in ("check", "start"):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        raw = sys.stdin.read()
        event = json.loads(raw) if raw.strip() else {}
        if not isinstance(event, dict):
            event = {}
        return cmd_check(event) if cmd == "check" else cmd_start(event)
    except Exception as e:  # fail open: a broken guard never traps a session
        print("ui-diffs guard error (stop allowed): %s: %s" % (type(e).__name__, e), file=sys.stderr)
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
