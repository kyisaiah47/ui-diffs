"""End-to-end tests for the Stop hook. Each test builds a throwaway git repo in a temp dir, writes a
fake transcript in Claude Code or Codex format, writes page records the way shoot.mjs does, and runs
the hook as a subprocess the way the host would."""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GUARD = ROOT / "uid" / "guard.py"


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")


def sha1(p):
    return hashlib.sha1(Path(p).read_bytes()).hexdigest()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(os.path.realpath(self.tmp.name))
        self.state = self.root / "state"
        self.env = dict(os.environ, UI_DIFFS_STATE=str(self.state), UI_DIFFS_CONFIG=str(self.root / "config.json"),
                        HOME=str(self.root / "home"))
        for k in ("UI_DIFFS_SKIP", "UI_DIFFS_SESSION", "CLAUDE_SESSION_ID", "CODEX_THREAD_ID"):
            self.env.pop(k, None)
        (self.root / "home").mkdir()
        self.config({})
        self.repo = self.root / "app"
        (self.repo / "src").mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.css = self.repo / "src" / "site.css"
        self.tsx = self.repo / "src" / "Button.tsx"
        self.py = self.repo / "src" / "api.py"
        for p in (self.css, self.tsx, self.py):
            p.write_text("one\n")
        self.calls = []
        self.sid = "sess-1"

    def tearDown(self):
        self.tmp.cleanup()

    def config(self, cfg):
        (self.root / "config.json").write_text(json.dumps(cfg))

    # ---- transcripts
    def edit(self, path):
        self.calls.append({"type": "assistant", "timestamp": iso(time.time() - 60), "cwd": str(self.repo),
                           "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": str(path)}}]}})

    def bash(self, command):
        self.calls.append({"type": "assistant", "timestamp": iso(time.time() - 60), "cwd": str(self.repo),
                           "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {"command": command}}]}})

    def say(self, text):
        self.calls.append({"type": "assistant", "timestamp": iso(time.time()), "message": {"content": [{"type": "text", "text": text}]}})

    def transcript(self):
        t = self.root / "t.jsonl"
        t.write_text("\n".join(json.dumps(c) for c in self.calls) + "\n")
        return t

    # ---- page records, as shoot.mjs writes them
    def page(self, files, html=None, opened=True, at=None):
        html = str(html or self.repo / "ui-diffs" / "p" / "index.html")
        self.state.mkdir(exist_ok=True)
        with open(self.state / "pages.jsonl", "a") as fh:
            fh.write(json.dumps({"time": at or time.time(), "event": "page", "html": html,
                                 "files": {str(f): sha1(f) for f in files}, "unfit": 0, "opened": False}) + "\n")
            if opened:
                fh.write(json.dumps({"time": at or time.time(), "event": "open", "html": html, "opened": True}) + "\n")
        return html

    def run_hook(self, cmd="check", event=None, args=()):
        ev = {"session_id": self.sid, "transcript_path": str(self.transcript()), "cwd": str(self.repo)}
        ev.update(event or {})
        r = subprocess.run([sys.executable, str(GUARD), cmd, *args], input=json.dumps(ev), capture_output=True,
                           text=True, env=self.env)
        return r

    def check(self, **ev):
        r = self.run_hook(event=ev)
        self.assertEqual(r.returncode, 0, r.stderr)
        out = r.stdout.strip()
        return json.loads(out) if out else None


class TestDetects(Base):
    def test_ui_edit_without_page_blocks(self):
        self.edit(self.css)
        out = self.check()
        self.assertEqual(out["decision"], "block")
        self.assertIn("no page      " + str(self.css), out["reason"])
        self.assertIn("shoot.mjs", out["reason"])
        self.assertIn("skip --session-id sess-1", out["reason"])

    def test_non_ui_edit_passes(self):
        self.edit(self.py)
        self.assertIsNone(self.check())

    def test_reader_session_passes(self):
        self.say("I read the code.")
        self.assertIsNone(self.check())

    def test_old_file_passes(self):
        self.edit(self.css)
        old = time.time() - 7200
        os.utime(self.css, (old, old))
        self.assertIsNone(self.check())

    def test_excluded_paths_pass(self):
        for rel in ("node_modules/x/a.css", "src/Button.test.tsx", "ui-diffs/2026-11-30-x/index.html", "tests/fixture.html"):
            p = self.repo / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("x")
            self.edit(p)
        self.assertIsNone(self.check())

    def test_custom_globs(self):
        self.config({"ui_globs": ["*.py"]})
        self.edit(self.py)
        self.assertEqual(self.check()["decision"], "block")

    def test_shell_redirect_counts(self):
        self.bash("cd %s && echo 'a{}' > src/site.css" % self.repo)
        self.assertIn(str(self.css), self.check()["reason"])

    def test_codex_apply_patch_counts(self):
        self.calls.append({"timestamp": iso(time.time() - 60), "type": "response_item", "payload": {
            "type": "custom_tool_call", "name": "apply_patch",
            "input": "*** Begin Patch\n*** Update File: %s\n@@\n-one\n+two\n*** End Patch" % self.tsx}})
        self.assertIn(str(self.tsx), self.check()["reason"])

    def test_deleted_file_passes(self):
        self.edit(self.css)
        self.css.unlink()
        self.assertIsNone(self.check())


class TestCoverage(Base):
    def test_current_opened_page_passes(self):
        self.edit(self.css)
        self.edit(self.tsx)
        self.page([self.css, self.tsx])
        self.assertIsNone(self.check())

    def test_partial_page_blocks_on_the_rest(self):
        self.edit(self.css)
        self.edit(self.tsx)
        self.page([self.css])
        out = self.check()
        self.assertIn(str(self.tsx), out["reason"])
        self.assertNotIn("no page      " + str(self.css), out["reason"])

    def test_edit_after_page_is_stale(self):
        self.edit(self.css)
        self.page([self.css])
        self.css.write_text("two\n")
        out = self.check()
        self.assertIn("stale page   " + str(self.css), out["reason"])

    def test_unopened_page_blocks_with_open_command(self):
        self.edit(self.css)
        self.page([self.css], opened=False)
        out = self.check()
        self.assertIn("not opened", out["reason"])
        self.assertIn("shoot.mjs open", out["reason"])

    def test_require_open_off(self):
        self.config({"require_open": False})
        self.edit(self.css)
        self.page([self.css], opened=False)
        self.assertIsNone(self.check())

    def test_page_from_before_the_session_does_not_count(self):
        self.edit(self.css)
        self.page([self.css], at=time.time() - 7200)
        self.assertEqual(self.check()["decision"], "block")

    def test_the_page_itself_is_never_a_ui_change(self):
        html = self.repo / "review" / "index.html"
        html.parent.mkdir()
        html.write_text("<html>")
        self.edit(self.css)
        self.edit(html)
        self.page([self.css], html=html)
        self.assertIsNone(self.check())


class TestEscapeHatch(Base):
    def test_skip_lets_stop_through_once_reason_is_said(self):
        self.edit(self.css)
        reason = "renamed a CSS custom property; computed styles are identical"
        r = self.run_hook("skip", args=["--session-id", self.sid, reason])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.say("Done.")
        out = self.check()
        self.assertEqual(out["decision"], "block")
        self.assertIn(reason, out["reason"])
        self.assertIsNone(self.check())   # reminded once only

    def test_skip_with_reason_in_reply_passes(self):
        self.edit(self.css)
        reason = "renamed a CSS custom property; computed styles are identical"
        self.run_hook("skip", args=["--session-id", self.sid, reason])
        self.say("No page: " + reason + ".")
        self.assertIsNone(self.check())

    def test_last_assistant_message_field_is_used(self):
        self.edit(self.css)
        reason = "only a comment changed inside the stylesheet header"
        self.run_hook("skip", args=["--session-id", self.sid, reason])
        self.say("something else")
        self.assertIsNone(self.check(last_assistant_message="Skipped: " + reason))

    def test_lazy_and_short_reasons_refused(self):
        for bad in ("out of scope", "will do it later", "trivial change to the css file here", "wip"):
            r = self.run_hook("skip", args=["--session-id", self.sid, bad])
            self.assertEqual(r.returncode, 3, bad)
        self.edit(self.css)
        self.assertEqual(self.check()["decision"], "block")

    def test_skip_needs_a_session(self):
        r = self.run_hook("skip", args=["a reason that is long enough to be accepted"])
        self.assertEqual(r.returncode, 2)

    def test_skip_belongs_to_its_session(self):
        self.run_hook("skip", args=["--session-id", "other", "renamed a CSS custom property; no visual change"])
        self.edit(self.css)
        self.assertEqual(self.check()["decision"], "block")


class TestLimits(Base):
    def test_max_blocks_then_warns(self):
        self.config({"max_blocks": 2})
        self.edit(self.css)
        self.assertEqual(self.check()["decision"], "block")
        self.assertEqual(self.check()["decision"], "block")
        out = self.check()
        self.assertNotIn("decision", out)
        self.assertIn("systemMessage", out)

    def test_env_skip(self):
        self.env["UI_DIFFS_SKIP"] = "1"
        self.edit(self.css)
        self.assertIsNone(self.check())

    def test_fails_open_on_bad_input(self):
        r = subprocess.run([sys.executable, str(GUARD), "check"], input="{not json", capture_output=True, text=True, env=self.env)
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout.strip(), "")
        self.assertIn("stop allowed", r.stderr)

    def test_fails_open_on_broken_config(self):
        (self.root / "config.json").write_text("{broken")
        self.edit(self.css)
        r = self.run_hook()
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout.strip(), "")

    def test_start_records_time(self):
        r = self.run_hook("start")
        self.assertEqual(r.returncode, 0)
        self.assertTrue((self.state / "sessions" / "sess-1.start").exists())


if __name__ == "__main__":
    unittest.main()
