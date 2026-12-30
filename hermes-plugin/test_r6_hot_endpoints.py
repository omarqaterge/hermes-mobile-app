"""Round 6 unit tests for plugin hot endpoints (ETag/304, dir-mtime fast-path, cache invalidation),
memory reclamation, Patch 0013 resilience, cron_ticker idle tuning, and phone script invariants.

Run with: python3 -m unittest hermes-plugin/test_r6_hot_endpoints.py
"""
from __future__ import annotations

import importlib.util
import inspect
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
PLUGIN_DIR = REPO / "hermes-plugin" / "hermes-mobile"
PHONE_DIR = REPO / "phone"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


class TestRound6HotEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._orig_home = os.environ.get("HOME")
        cls._orig_hermes_home = os.environ.get("HERMES_HOME")
        cls.tmp = Path(tempfile.mkdtemp(prefix="hm-r6-test-"))
        cls.home = cls.tmp / "home"
        cls.hermes_home = cls.home / ".hermes"
        (cls.hermes_home / "memories").mkdir(parents=True, exist_ok=True)
        (cls.hermes_home / "mobile" / "uploads").mkdir(parents=True, exist_ok=True)
        os.environ["HOME"] = str(cls.home)
        os.environ["HERMES_HOME"] = str(cls.hermes_home)

        cls.canvas = _load("hm_canvas", PLUGIN_DIR / "canvas.py")
        cls.canvas.ROOT = cls.hermes_home / "mobile" / "canvas"
        cls.library = _load("hm_library", PLUGIN_DIR / "library.py")
        cls.library.ROOT = cls.hermes_home / "mobile" / "library"
        cls.gallery = _load("hm_gallery", PLUGIN_DIR / "gallery.py")
        cls.checkpoints = _load("hm_checkpoints", PLUGIN_DIR / "checkpoints.py")
        cls.chat_search = _load("hm_chat_search", PLUGIN_DIR / "chat_search.py")
        cls.chat_search.HERMES = str(cls.hermes_home)
        cls.cron_ticker = _load("hm_cron_ticker_r6", PLUGIN_DIR / "cron_ticker.py")
        cls.plugin_init = _load("hm_plugin_init_r6", PLUGIN_DIR / "__init__.py")
        cls.papi = _load("hm_plugin_api_r6", PLUGIN_DIR / "dashboard" / "plugin_api.py")

        # Point plugin_api at our isolated modules and home
        sys.modules["hm_canvas"] = cls.canvas
        sys.modules["hm_library"] = cls.library
        sys.modules["hm_gallery"] = cls.gallery
        sys.modules["hm_checkpoints"] = cls.checkpoints
        sys.modules["hm_chat_search"] = cls.chat_search

        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.include_router(cls.papi.router, prefix="/api/plugins/hermes-mobile")
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        if cls._orig_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = cls._orig_home
        if cls._orig_hermes_home is None:
            os.environ.pop("HERMES_HOME", None)
        else:
            os.environ["HERMES_HOME"] = cls._orig_hermes_home
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # ── 1. GET /canvas: 1-stat dir-mtime fast-path, pre-encoded bytes, ETag + 304 ──
    def test_canvas_etag_304_and_dir_mtime_fast_path(self):
        sid = "r6-canvas-sess"
        r0 = self.client.get("/api/plugins/hermes-mobile/canvas", params={"session": sid})
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r0.json(), {"docs": []})
        self.assertIn("etag", r0.headers)
        r0_304 = self.client.get(
            "/api/plugins/hermes-mobile/canvas",
            params={"session": sid},
            headers={"If-None-Match": r0.headers["etag"]},
        )
        self.assertEqual(r0_304.status_code, 304)

        # Create doc -> ETag changes
        doc = self.canvas.create(sid, "Plan", "# Hello", by="agent")
        r1 = self.client.get("/api/plugins/hermes-mobile/canvas", params={"session": sid})
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(len(r1.json()["docs"]), 1)
        etag1 = r1.headers["etag"]
        self.assertNotEqual(etag1, r0.headers["etag"])
        self.assertEqual(r1.headers.get("cache-control"), "no-cache")

        # Matching ETag -> 304
        r1_304 = self.client.get(
            "/api/plugins/hermes-mobile/canvas",
            params={"session": sid},
            headers={"If-None-Match": etag1},
        )
        self.assertEqual(r1_304.status_code, 304)

        # Age dir mtime > 2s -> 1-stat fast-path must NOT call os.scandir
        d = self.canvas._dir(sid)
        old_ts = time.time() - 10.0
        os.utime(d, (old_ts, old_ts))
        # Prime cache with aged dir mtime
        r_aged = self.client.get("/api/plugins/hermes-mobile/canvas", params={"session": sid})
        self.assertEqual(r_aged.status_code, 200)
        aged_etag = r_aged.headers["etag"]
        with mock.patch.object(self.canvas.os, "scandir", side_effect=AssertionError("scandir must be skipped on 1-stat hit")):
            hit = self.canvas.peek_list_docs_bytes(sid)
            self.assertIsNotNone(hit)
            r_fast = self.client.get(
                "/api/plugins/hermes-mobile/canvas",
                params={"session": sid},
                headers={"If-None-Match": aged_etag},
            )
            self.assertEqual(r_fast.status_code, 304)

        # Mutating doc invalidates cache & changes ETag (even within 2s guard)
        self.canvas.write(sid, doc["id"], "# Updated", by="user")
        r2 = self.client.get(
            "/api/plugins/hermes-mobile/canvas",
            params={"session": sid},
            headers={"If-None-Match": aged_etag},
        )
        self.assertEqual(r2.status_code, 200)
        self.assertNotEqual(r2.headers["etag"], aged_etag)
        self.assertEqual(r2.json()["docs"][0]["rev"], 2)

    # ── 2. GET /activity: async route + plain def helper + os.kill + ETag/304 ──
    def test_activity_etag_304_and_invalidation(self):
        self.assertFalse(inspect.iscoroutinefunction(self.papi.get_activity))
        self.assertTrue(inspect.iscoroutinefunction(self.papi._activity_route))

        act_path = self.papi._activity_path()
        if act_path.exists():
            act_path.unlink()

        r0 = self.client.get("/api/plugins/hermes-mobile/activity")
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r0.json(), {"items": [], "waiting": []})
        etag0 = r0.headers["etag"]
        r0_304 = self.client.get("/api/plugins/hermes-mobile/activity", headers={"If-None-Match": etag0})
        self.assertEqual(r0_304.status_code, 304)

        # Write live entry for current PID
        act_path.parent.mkdir(parents=True, exist_ok=True)
        now = time.time()
        payload = {
            str(os.getpid()): {
                "at": now,
                "items": [{"session": "s-act", "text": "Working", "short": "Working", "profile": "default", "ts": now}],
                "waiting": [],
            }
        }
        act_path.write_text(json.dumps(payload), encoding="utf-8")
        r1 = self.client.get("/api/plugins/hermes-mobile/activity", headers={"If-None-Match": etag0})
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(len(r1.json()["items"]), 1)
        etag1 = r1.headers["etag"]
        self.assertNotEqual(etag1, etag0)
        r1_304 = self.client.get("/api/plugins/hermes-mobile/activity", headers={"If-None-Match": etag1})
        self.assertEqual(r1_304.status_code, 304)
        act_path.unlink()

    # ── 3. GET /memory: async route + stamp cache + ETag/304 + invalidation ──
    def test_memory_etag_304_and_invalidation(self):
        self.assertTrue(inspect.iscoroutinefunction(self.papi._memory_route))
        mem_file = self.hermes_home / "memories" / "MEMORY.md"
        mem_file.write_text("first fact\n", encoding="utf-8")

        class _FakeStore:
            def __init__(self, p: Path):
                self.p = p

            def _entries_for(self, target):
                if target != "memory":
                    return []
                txt = self.p.read_text(encoding="utf-8") if self.p.exists() else ""
                return [x for x in txt.splitlines() if x.strip()]

            def _char_count(self, target):
                return sum(len(x) for x in self._entries_for(target))

            def _char_limit(self, target):
                return 2200 if target == "memory" else 1375

            def add(self, target, content):
                with open(self.p, "a", encoding="utf-8") as f:
                    f.write(content + "\n")
                return {"ok": True}

        with mock.patch.object(self.papi, "_store", side_effect=lambda profile=None: _FakeStore(mem_file)):
            r1 = self.client.get("/api/plugins/hermes-mobile/memory")
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json()["memory"]["entries"], ["first fact"])
            etag1 = r1.headers["etag"]

            r1_304 = self.client.get("/api/plugins/hermes-mobile/memory", headers={"If-None-Match": etag1})
            self.assertEqual(r1_304.status_code, 304)

            # POST /memory invalidates cache immediately
            rp = self.client.post("/api/plugins/hermes-mobile/memory", json={"action": "add", "target": "memory", "content": "second fact"})
            self.assertEqual(rp.status_code, 200)
            r2 = self.client.get("/api/plugins/hermes-mobile/memory", headers={"If-None-Match": etag1})
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.json()["memory"]["entries"], ["first fact", "second fact"])
            self.assertNotEqual(r2.headers["etag"], etag1)

    # ── 4. GET /library: async route + dir-mtime fast-path + ETag/304 ──
    def test_library_etag_304_and_dir_mtime_fast_path(self):
        self.assertTrue(inspect.iscoroutinefunction(self.papi._library_route))
        saved = self.library.save({"id": "d1", "title": "Guide", "type": "markdown", "content": "abc"}, "Docs", "s1")
        r1 = self.client.get("/api/plugins/hermes-mobile/library")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(len(r1.json()["items"]), 1)
        etag1 = r1.headers["etag"]

        r1_304 = self.client.get("/api/plugins/hermes-mobile/library", headers={"If-None-Match": etag1})
        self.assertEqual(r1_304.status_code, 304)

        # Age dir mtime > 2s -> 1-stat fast-path skips scandir
        old_ts = time.time() - 10.0
        os.utime(self.library.ROOT, (old_ts, old_ts))
        r_aged = self.client.get("/api/plugins/hermes-mobile/library")
        aged_etag = r_aged.headers["etag"]
        with mock.patch.object(self.library.os, "scandir", side_effect=AssertionError("scandir must be skipped on aged dir hit")):
            self.assertIsNotNone(self.library.peek_list_bytes())
            r_fast = self.client.get("/api/plugins/hermes-mobile/library", headers={"If-None-Match": aged_etag})
            self.assertEqual(r_fast.status_code, 304)

        # Delete invalidates cache
        self.library.delete(saved["id"])
        r2 = self.client.get("/api/plugins/hermes-mobile/library", headers={"If-None-Match": aged_etag})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()["items"], [])
        self.assertNotEqual(r2.headers["etag"], aged_etag)

    # ── 5. GET /gallery: async route + dir-mtime cache + ETag/304 ──
    def test_gallery_etag_304_and_invalidation(self):
        self.assertTrue(inspect.iscoroutinefunction(self.papi._gallery_route))
        self.canvas.create("r6-gal-1", "Alpha Note", "unique_alpha_word", by="agent")
        r1 = self.client.get("/api/plugins/hermes-mobile/gallery")
        self.assertEqual(r1.status_code, 200)
        etag1 = r1.headers["etag"]
        self.assertTrue(any(i["title"] == "Alpha Note" for i in r1.json()["items"]))

        r1_304 = self.client.get("/api/plugins/hermes-mobile/gallery", headers={"If-None-Match": etag1})
        self.assertEqual(r1_304.status_code, 304)

        # Adding a canvas doc invalidates gallery default cache
        self.canvas.create("r6-gal-2", "Beta Note", "unique_beta_word", by="agent")
        r2 = self.client.get("/api/plugins/hermes-mobile/gallery", headers={"If-None-Match": etag1})
        self.assertEqual(r2.status_code, 200)
        self.assertNotEqual(r2.headers["etag"], etag1)
        self.assertTrue(any(i["title"] == "Beta Note" for i in r2.json()["items"]))

        # Search query also gets ETag + 304
        rq = self.client.get("/api/plugins/hermes-mobile/gallery", params={"q": "unique_beta_word"})
        self.assertEqual(rq.status_code, 200)
        self.assertEqual(len(rq.json()["items"]), 1)
        rq_304 = self.client.get("/api/plugins/hermes-mobile/gallery", params={"q": "unique_beta_word"}, headers={"If-None-Match": rq.headers["etag"]})
        self.assertEqual(rq_304.status_code, 304)

    # ── 6. GET /checkpoints: async route + warm cache skips git fork + ETag/304 ──
    def test_checkpoints_etag_304_and_no_git_fork_on_warm_hit(self):
        self.assertTrue(inspect.iscoroutinefunction(self.papi._checkpoints_route))
        # Empty session -> ETag + 304
        r0 = self.client.get("/api/plugins/hermes-mobile/checkpoints", params={"session": "no-cp-yet"})
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r0.json(), {"folders": []})
        r0_304 = self.client.get(
            "/api/plugins/hermes-mobile/checkpoints",
            params={"session": "no-cp-yet"},
            headers={"If-None-Match": r0.headers["etag"]},
        )
        self.assertEqual(r0_304.status_code, 304)

        # Bad session id -> 400
        r_bad = self.client.get("/api/plugins/hermes-mobile/checkpoints", params={"session": "../bad"})
        self.assertEqual(r_bad.status_code, 400)

        # Real shadow git repo + ledger entry
        wd = self.tmp / "proj"
        wd.mkdir(exist_ok=True)
        (wd / "hello.txt").write_text("v1\n", encoding="utf-8")
        base = self.tmp / "cp-base"
        repo = base / "store"
        repo.mkdir(parents=True, exist_ok=True)
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "t@example.com",
        }
        subprocess.run(["git", "--git-dir", str(repo), "init", "--bare", "-q"], check=True, env=env)
        subprocess.run(["git", "--git-dir", str(repo), "--work-tree", str(wd), "add", "hello.txt"], check=True, env=env)
        tree = subprocess.check_output(["git", "--git-dir", str(repo), "write-tree"], text=True, env=env).strip()
        commit = subprocess.check_output(
            ["git", "--git-dir", str(repo), "commit-tree", tree, "-m", "before edit"], text=True, env=env
        ).strip()
        ref = self.checkpoints.ref_name(str(wd))
        subprocess.run(["git", "--git-dir", str(repo), "update-ref", ref, commit], check=True, env=env)
        date = subprocess.check_output(
            ["git", "--git-dir", str(repo), "log", "-1", "--format=%aI", ref], text=True, env=env
        ).strip()

        sid = "cp-warm-sess"
        self.checkpoints.write_entry(
            sid,
            {"ts": time.time(), "workdir": str(wd), "base": str(base), "tree": tree, "date": date, "file": str(wd / "hello.txt"), "reason": "before edit"},
        )
        # Cold call populates cache
        r1 = self.client.get("/api/plugins/hermes-mobile/checkpoints", params={"session": sid})
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(len(r1.json()["folders"]), 1)
        etag1 = r1.headers["etag"]

        # Warm call MUST NOT fork git (subprocess.run)
        with mock.patch.object(self.checkpoints.subprocess, "run", side_effect=AssertionError("git must not be forked on warm cache hit")):
            r1_warm = self.client.get("/api/plugins/hermes-mobile/checkpoints", params={"session": sid})
            self.assertEqual(r1_warm.status_code, 200)
            self.assertEqual(r1_warm.headers["etag"], etag1)
            r1_304 = self.client.get(
                "/api/plugins/hermes-mobile/checkpoints",
                params={"session": sid},
                headers={"If-None-Match": etag1},
            )
            self.assertEqual(r1_304.status_code, 304)

        # Deleting ledger invalidates cache
        self.checkpoints.delete_ledger(sid)
        r2 = self.client.get("/api/plugins/hermes-mobile/checkpoints", params={"session": sid}, headers={"If-None-Match": etag1})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json(), {"folders": []})

    # ── 7. GET /chat-files: async route + db/wal + uploads stamp cache + ETag/304 ──
    def test_chat_files_etag_304_and_invalidation(self):
        self.assertTrue(inspect.iscoroutinefunction(self.papi._chat_files_route))
        db = self.hermes_home / "state.db"
        con = sqlite3.connect(str(db))
        con.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, title TEXT, started_at REAL, last_active_at REAL)")
        con.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, timestamp REAL)")
        up_file = self.hermes_home / "mobile" / "uploads" / "sample.txt"
        up_file.write_text("hi", encoding="utf-8")
        con.execute("INSERT OR REPLACE INTO sessions VALUES ('s-cf', 'Chat 1', 100.0, 100.0)")
        con.execute("INSERT INTO messages (session_id, role, content, tool_calls, timestamp) VALUES ('s-cf', 'user', ?, '', 100.0)", (f"@file:{up_file}",))
        con.commit()
        con.close()

        r1 = self.client.get("/api/plugins/hermes-mobile/chat-files")
        self.assertEqual(r1.status_code, 200)
        etag1 = r1.headers["etag"]
        self.assertEqual(len(r1.json()["items"]), 1)

        r1_304 = self.client.get("/api/plugins/hermes-mobile/chat-files", headers={"If-None-Match": etag1})
        self.assertEqual(r1_304.status_code, 304)

        # Adding a second message updates state.db stamp -> invalidates cache
        up2 = self.hermes_home / "mobile" / "uploads" / "second.txt"
        up2.write_text("hi2", encoding="utf-8")
        con = sqlite3.connect(str(db))
        con.execute("INSERT INTO messages (session_id, role, content, tool_calls, timestamp) VALUES ('s-cf', 'user', ?, '', 200.0)", (f"@file:{up2}",))
        con.commit()
        con.close()
        r2 = self.client.get("/api/plugins/hermes-mobile/chat-files", headers={"If-None-Match": etag1})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(len(r2.json()["items"]), 2)
        self.assertNotEqual(r2.headers["etag"], etag1)

    # ── 8. Memory reclamation & Patch 0013 resilience ──
    def test_memory_reclamation_and_patch_0013_resilience(self):
        # Safe no-op on macOS / non-glibc
        self.papi._reclaim_memory_now()
        self.plugin_init._reclaim_memory_now()

        # slow_background_polls must stay resilient when Patch 0013 removes poll_interval_seconds or uses immutable queue
        self.papi._extras_slowed.clear()
        event_driven_rt = types.SimpleNamespace(_wake_event=object())  # no poll_interval_seconds

        class _ReadOnlyQueue:
            __slots__ = ()

            def get(self, block=True, timeout=None):
                return None

        changed = self.papi.slow_background_polls(
            groups=types.SimpleNamespace(_service=types.SimpleNamespace(runtime=event_driven_rt)),
            registry=types.SimpleNamespace(completion_queue=_ReadOnlyQueue()),
        )
        self.assertEqual(changed, {})
        self.assertIn("room", self.papi._extras_slowed)
        self.assertIn("notif", self.papi._extras_slowed)

    # ── 9. cron_ticker idle tuning ──
    def test_cron_ticker_idle_tuning(self):
        self.assertEqual(self.cron_ticker.WAKE_CHECK, 600)
        self.assertEqual(self.cron_ticker.IDLE_TICK_MAX, 3600.0)
        # No due job -> sleeps up to IDLE_TICK_MAX (3600s)
        t_idle = self.cron_ticker.Ticker(next_wake_fn=lambda: 0.0)
        self.assertEqual(t_idle._effective_timeout(60.0), 3600.0)
        # Due job in 120s -> wakes ~115s (clamped >= timeout)
        now = time.time()
        t_due = self.cron_ticker.Ticker(next_wake_fn=lambda: now + 120.0)
        eff = t_due._effective_timeout(60.0)
        self.assertGreaterEqual(eff, 110.0)
        self.assertLessEqual(eff, 120.0)
        # Poke still wakes immediately
        t0 = time.monotonic()
        self.cron_ticker.threading.Timer(0.05, t_idle.poke).start()
        t_idle.wait(60.0)
        self.assertLess(time.monotonic() - t0, 1.0)

    # ── 10. Phone scripts & hermes_memory_sync invariants ──
    def test_phone_script_invariants(self):
        deb_txt = (PHONE_DIR / "hermes-debian").read_text(encoding="utf-8")
        self.assertIn("unset PROOT_NO_SECCOMP", deb_txt)
        self.assertNotIn('cat "$HOME/.hermes-mobile/distro"', deb_txt)
        self.assertIn('read -r d < "$HOME/.hermes-mobile/distro"', deb_txt)

        svc_txt = (PHONE_DIR / "hermes-services").read_text(encoding="utf-8")
        dash_line = next(l for l in svc_txt.splitlines() if l.startswith("run_loop dashboard "))
        self.assertIn("dashboard --host 127.0.0.1 --port 9119", dash_line)
        self.assertNotIn("bash -lc", dash_line)
        for env_kv in (
            "MALLOC_ARENA_MAX=2",
            "MALLOC_MMAP_THRESHOLD_=131072",
            "MALLOC_TRIM_THRESHOLD_=131072",
            "HERMES_DASHBOARD_SELFTEST_INTERVAL=0",
            "HERMES_DISABLE_EAGER_WARMUP=1",
            "HERMES_AUTO_ARCHIVE_INITIAL_DELAY_S=3600",
            "HERMES_WATCHER_MIN_TICK_S=2.0",
            "HERMES_WATCHER_IDLE_TICK_S=60.0",
            "HERMES_STATUS_CACHE_TTL_S=10",
            "HERMES_DISABLE_NOUS_KEEPALIVE=1",
            "HERMES_GATEWAY_HEARTBEAT_REFRESH_S=0",
            "HERMES_UVICORN_IDLE_LOOP=1",
            "HERMES_LOOP_HEARTBEAT_S=0",
            "HERMES_SQLITE_CACHE_KB=2000",
            "HERMES_ANYIO_THREADS=12",
            "HERMES_THREAD_STACK_KB=512",
            "HERMES_DISPLAY_LEASE_POLL_S=30",
        ):
            self.assertIn(env_kv, dash_line)
        self.assertIn("HM_MEMSYNC_POLL:-300", svc_txt)
        cron_line = next(l for l in svc_txt.splitlines() if l.startswith("run_loop cron-ticker "))
        self.assertIn("MALLOC_MMAP_THRESHOLD_=131072", cron_line)
        self.assertIn("MALLOC_TRIM_THRESHOLD_=131072", cron_line)

        # hermes_memory_sync.py GIT_OPTIONAL_LOCKS=0 on read-only git calls
        ms = _load("hm_memory_sync_r6", PHONE_DIR / "hermes_memory_sync.py")
        seen_envs = []

        def _fake_run(cmd, **kw):
            seen_envs.append((cmd[3], kw["env"].get("GIT_OPTIONAL_LOCKS")))
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")

        with mock.patch.object(ms.subprocess, "run", side_effect=_fake_run):
            ms.git("status", "--porcelain", check=False)
            ms.git("diff", "--cached", "--quiet", check=False)
            ms.git("commit", "-m", "x", check=False)
        self.assertEqual(seen_envs, [("status", "0"), ("diff", "0"), ("commit", None)])


if __name__ == "__main__":
    unittest.main()
