"""Automated backend and security tests for pi-web-app.

Runs hermetically with PI_WEB_TESTING=1 and a mocked PiProcess so tests
never spawn a real `pi` subprocess or modify projects-<port>.json.
"""

import importlib.util
import json
import os
import queue
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

# Must be set before importing app so module import doesn't spawn pi.
os.environ["PI_WEB_TESTING"] = "1"

import app as web_app

XHR_HEADERS = {"X-Requested-With": "XMLHttpRequest"}


class FakePiProcess:
    """In-memory stub for PiProcess used by route tests."""

    def __init__(self, cwd: str, session_file: str | None = None):
        self.cwd = cwd
        self.alive = True
        self.stopped = False
        self.session_file = session_file
        self.subscribers: list[queue.Queue] = []
        self.subscribers_lock = threading.Lock()
        self.rpc_calls: list[dict] = []

    def is_alive(self) -> bool:
        return self.alive

    def rpc_request(self, cmd: dict, timeout: float = 30.0) -> dict:
        self.rpc_calls.append(cmd)
        if cmd.get("type") == "get_state":
            return {"success": True, "data": {"sessionFile": self.session_file}}
        return {"success": True, "data": {}}

    def run_bash(self, command: str, exclude_from_context: bool, cmd_id: str | None = None) -> dict:
        return {"success": True, "id": cmd_id or "test-id"}

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=100)
        with self.subscribers_lock:
            self.subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self.subscribers_lock:
            if q in self.subscribers:
                self.subscribers.remove(q)

    def broadcast(self, event: dict) -> None:
        with self.subscribers_lock:
            for q in list(self.subscribers):
                q.put_nowait(event)

    def stop(self) -> None:
        self.stopped = True
        self.alive = False


class BaseAppTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmp.name).resolve()
        self.workspace = self.tmp_root / "workspace"
        self.workspace.mkdir()
        self.project_dir = self.workspace / "proj"
        self.project_dir.mkdir()
        self.outside_dir = self.tmp_root / "outside"
        self.outside_dir.mkdir()
        self.outside_file = self.outside_dir / "secret.txt"
        self.outside_file.write_text("top-secret")

        self.session_dir = self.tmp_root / "sessions"
        self.session_dir.mkdir()
        self.session_file = self.session_dir / "s1.jsonl"
        self.session_file.write_text('{"type":"session"}\n')

        self.registry_path = self.tmp_root / "projects-test.json"
        self.project_entry = {
            "id": "proj0001",
            "name": "proj",
            "path": str(self.project_dir),
        }
        self.registry_path.write_text(json.dumps([self.project_entry]))

        self.orig_workspace = web_app.WORKSPACE_ROOT
        self.orig_registry = web_app.REGISTRY_PATH
        self.orig_current = dict(web_app.current)

        web_app.WORKSPACE_ROOT = self.workspace
        web_app.REGISTRY_PATH = self.registry_path
        self.fake_pi = FakePiProcess(str(self.project_dir), str(self.session_file))
        web_app.current["project"] = dict(self.project_entry)
        web_app.current["pi"] = self.fake_pi

        self.client = web_app.app.test_client()

    def tearDown(self):
        web_app.WORKSPACE_ROOT = self.orig_workspace
        web_app.REGISTRY_PATH = self.orig_registry
        web_app.current.clear()
        web_app.current.update(self.orig_current)
        self._tmp.cleanup()


class TestOriginAndSecurityHeaders(BaseAppTest):
    def test_post_requires_csrf_header(self):
        r = self.client.post("/abort", json={})
        self.assertEqual(r.status_code, 403)
        r_ok = self.client.post("/abort", json={}, headers=XHR_HEADERS)
        self.assertEqual(r_ok.status_code, 200)

    def test_cross_site_blocked_except_navigate_and_valid_raw_subresource(self):
        (self.project_dir / "app.js").write_text("window.SECRET = 1;\n")
        (self.project_dir / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n")

        # Cross-site API request -> 403
        r = self.client.get("/api/projects", headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors"})
        self.assertEqual(r.status_code, 403)

        # Cross-site /raw with wrong token -> 403
        r = self.client.get(
            "/raw/wrong-token/app.js",
            headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script"},
        )
        self.assertEqual(r.status_code, 403)

        # Cross-site /raw with valid token but cors mode -> 403
        r = self.client.get(
            f"/raw/{web_app.RAW_TOKEN}/app.js",
            headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty"},
        )
        self.assertEqual(r.status_code, 403)

        # Cross-site /raw with valid token and passive no-cors subresource -> 200
        with self.client.get(
            f"/raw/{web_app.RAW_TOKEN}/pic.png",
            headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image"},
        ) as r:
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.headers.get("Content-Security-Policy"), "sandbox allow-scripts allow-forms")

        # Cross-site top-level GET navigate -> allowed past origin check
        r = self.client.get(
            "/api/projects",
            headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"},
        )
        self.assertEqual(r.status_code, 200)

    def test_raw_endpoint_requires_valid_token_even_same_origin(self):
        (self.project_dir / "hello.txt").write_text("hi")
        self.assertEqual(self.client.get("/raw/badtoken/hello.txt").status_code, 403)
        with self.client.get(f"/raw/{web_app.RAW_TOKEN}/hello.txt") as r:
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.data, b"hi")

    def test_trusted_hosts_rejects_unknown_host(self):
        r = self.client.get("/api/projects", headers={"Host": "evil.example:5000"})
        self.assertEqual(r.status_code, 400)
        r_ok = self.client.get("/api/projects", headers={"Host": "localhost:5000"})
        self.assertEqual(r_ok.status_code, 200)

    def test_security_headers_and_raw_token_exposure(self):
        r = self.client.get("/api/projects")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(r.headers.get("Referrer-Policy"), "no-referrer")
        self.assertEqual(r.headers.get("Cache-Control"), "no-store")
        self.assertEqual(r.get_json().get("rawToken"), web_app.RAW_TOKEN)

        rs = self.client.get("/state")
        self.assertEqual(rs.status_code, 200)
        self.assertEqual(rs.get_json().get("rawToken"), web_app.RAW_TOKEN)


class TestFilesystemAndSymlinks(BaseAppTest):
    def test_traversal_and_external_symlink_rejected(self):
        (self.project_dir / "ext_link").symlink_to(self.outside_file)
        for url in [
            "/api/file?path=../outside/secret.txt",
            "/api/file?path=ext_link",
            f"/raw/{web_app.RAW_TOKEN}/ext_link",
            "/download/ext_link",
            "/api/diff?path=ext_link",
        ]:
            r = self.client.get(url)
            self.assertEqual(r.status_code, 403, f"expected 403 for {url}, got {r.status_code}")

    def test_delete_unlinks_symlinks_without_touching_targets(self):
        target_dir = self.project_dir / "keep_dir"
        target_dir.mkdir()
        keep_file = target_dir / "important.txt"
        keep_file.write_text("do not delete")

        dir_link = self.project_dir / "dir_link"
        dir_link.symlink_to(target_dir)
        file_link = self.project_dir / "file_link"
        file_link.symlink_to(keep_file)
        dangling_link = self.project_dir / "dangling"
        dangling_link.symlink_to(self.project_dir / "nonexistent")

        for name in ("dir_link", "file_link", "dangling"):
            r = self.client.post("/api/file/delete", json={"path": name}, headers=XHR_HEADERS)
            self.assertEqual(r.status_code, 200, f"failed deleting {name}: {r.data}")
            self.assertFalse((self.project_dir / name).exists())
            self.assertFalse((self.project_dir / name).is_symlink())

        self.assertTrue(target_dir.is_dir())
        self.assertEqual(keep_file.read_text(), "do not delete")

    def test_delete_rejects_root_and_escaped_parent(self):
        ext_dir_link = self.project_dir / "ext_dir"
        ext_dir_link.symlink_to(self.outside_dir)

        for bad in ("", ".", "/"):
            r = self.client.post("/api/file/delete", json={"path": bad}, headers=XHR_HEADERS)
            self.assertEqual(r.status_code, 403)

        r = self.client.post("/api/file/delete", json={"path": "ext_dir/secret.txt"}, headers=XHR_HEADERS)
        self.assertEqual(r.status_code, 403)
        self.assertTrue(self.outside_file.is_file())

    def test_git_status_map_handles_external_and_internal_symlinks(self):
        subprocess.run(["git", "init", "-b", "main"], cwd=self.project_dir, check=True, capture_output=True)
        tracked = self.project_dir / "real.txt"
        tracked.write_text("hello\n")
        subprocess.run(["git", "add", "real.txt"], cwd=self.project_dir, check=True, capture_output=True)
        subprocess.run(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"],
            cwd=self.project_dir,
            check=True,
            capture_output=True,
        )
        # Untracked symlink pointing OUTSIDE repo and another pointing INSIDE repo
        (self.project_dir / "outside_link").symlink_to(self.outside_file)
        (self.project_dir / "internal_link").symlink_to(tracked)

        r = self.client.get("/api/list")
        self.assertEqual(r.status_code, 200)
        by_name = {e["name"]: e for e in r.get_json()["entries"]}
        self.assertEqual(by_name["real.txt"]["git"], "clean")
        self.assertEqual(by_name["internal_link"]["git"], "untracked")

    def test_deleted_file_marks_parent_directory_modified(self):
        subprocess.run(["git", "init", "-b", "main"], cwd=self.project_dir, check=True, capture_output=True)
        sub = self.project_dir / "scripts"
        sub.mkdir()
        (sub / "gone.py").write_text("x\n")
        subprocess.run(["git", "add", "."], cwd=self.project_dir, check=True, capture_output=True)
        subprocess.run(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"],
            cwd=self.project_dir,
            check=True,
            capture_output=True,
        )
        (sub / "gone.py").unlink()

        r = self.client.get("/api/list")
        self.assertEqual(r.status_code, 200)
        by_name = {e["name"]: e for e in r.get_json()["entries"]}
        # The deleted file itself is gone from the listing, but its parent
        # directory must surface the deletion as "modified".
        self.assertNotIn("gone.py", by_name)
        self.assertEqual(by_name["scripts"]["git"], "modified")


class TestInputValidationAndDiffLimits(BaseAppTest):
    def test_non_dict_json_and_bad_types_return_400(self):
        for ep in [
            "/bash",
            "/api/file/delete",
            "/api/file/create",
            "/api/file/save",
            "/api/projects",
            "/set_model",
            "/set_thinking",
        ]:
            r = self.client.post(
                ep,
                data="[1, 2, 3]",
                content_type="application/json",
                headers=XHR_HEADERS,
            )
            self.assertEqual(r.status_code, 400, f"{ep} returned {r.status_code} on list JSON")

        self.assertEqual(
            self.client.post("/api/projects", json={"path": 123}, headers=XHR_HEADERS).status_code,
            400,
        )
        self.assertEqual(
            self.client.post("/api/projects", json={"gitUrl": 123}, headers=XHR_HEADERS).status_code,
            400,
        )
        self.assertEqual(
            self.client.post("/set_model", json={"provider": 1, "modelId": "x"}, headers=XHR_HEADERS).status_code,
            400,
        )
        self.assertEqual(
            self.client.post("/set_thinking", json={"level": 5}, headers=XHR_HEADERS).status_code,
            400,
        )

    def test_null_bytes_return_400(self):
        self.assertEqual(self.client.get("/api/file?path=foo%00bar").status_code, 400)
        self.assertEqual(self.client.get("/api/dirs?path=foo%00bar").status_code, 400)
        self.assertEqual(
            self.client.post("/api/file/delete", json={"path": "foo\x00bar"}, headers=XHR_HEADERS).status_code,
            400,
        )
        self.assertEqual(
            self.client.post("/switch_session", json={"path": "foo\x00.jsonl"}, headers=XHR_HEADERS).status_code,
            400,
        )

    def test_diff_rejects_oversized_and_handles_non_utf8(self):
        big = self.project_dir / "big.txt"
        big.write_bytes(b"a" * (web_app.MAX_PREVIEW_BYTES + 1))
        r = self.client.get("/api/diff?path=big.txt")
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertIsNone(body["diff"])
        self.assertIn("too large", body["error"])

        latin = self.project_dir / "latin.txt"
        latin.write_bytes(b"caf\xe9\n")
        r2 = self.client.get("/api/diff?path=latin.txt")
        self.assertEqual(r2.status_code, 200)
        self.assertIsNone(r2.get_json()["error"])


class TestConcurrencyAndResources(BaseAppTest):
    def test_session_name_cache_concurrent_prune(self):
        with web_app._session_name_cache_lock:
            web_app._session_name_cache.clear()
            for i in range(web_app._SESSION_NAME_CACHE_MAX + 50):
                web_app._session_name_cache[f"/fake/{i}.jsonl"] = (1.0, 10, f"n{i}")

        errors: list[Exception] = []

        def worker(idx: int):
            try:
                for j in range(25):
                    web_app._prune_name_cache({f"/fake/{idx}.jsonl"})
                    with web_app._session_name_cache_lock:
                        web_app._session_name_cache[f"/fake/t{idx}_{j}.jsonl"] = (1.0, 10, "x")
            except (KeyError, RuntimeError) as exc:
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])

    def test_failed_git_clone_never_deletes_existing_dir(self):
        existing = self.workspace / "existing-repo"
        existing.mkdir()
        marker = existing / "precious.txt"
        marker.write_text("keep")

        # Simulate a race where `existing` appears while `git clone` runs and fails.
        def fake_run(*args, **kwargs):
            return subprocess.CompletedProcess(args[0], 128, "", "fatal: clone failed")

        target = self.workspace / "race-repo"
        with mock.patch.object(web_app.subprocess, "run", side_effect=fake_run):
            # Create target right as clone fails via another side effect
            def race_run(*args, **kwargs):
                target.mkdir(exist_ok=True)
                (target / "keep.txt").write_text("safe")
                return fake_run(*args, **kwargs)

            with mock.patch.object(web_app.subprocess, "run", side_effect=race_run):
                r = self.client.post(
                    "/api/projects",
                    json={"gitUrl": "https://example.invalid/org/race-repo.git"},
                    headers=XHR_HEADERS,
                )
        self.assertEqual(r.status_code, 400)
        self.assertTrue((target / "keep.txt").is_file())
        self.assertTrue(marker.is_file())

    def test_sse_stream_terminates_on_terminal_events(self):
        for ev_type in ("stream_overflow", "project_switched", "pi_exited"):
            # Pre-queue the terminal event once subscribed.
            orig_sub = self.fake_pi.subscribe

            def sub_with_event(et=ev_type, sub=orig_sub):
                q = sub()
                q.put_nowait({"type": et})
                return q

            with mock.patch.object(self.fake_pi, "subscribe", side_effect=sub_with_event):
                r = self.client.get("/events")
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.headers.get("Cache-Control"), "no-cache")
                self.assertEqual(r.headers.get("X-Accel-Buffering"), "no")
                body = r.get_data(as_text=True)
                self.assertIn(f'"type": "{ev_type}"', body)

    def test_open_project_stops_new_pi_on_save_failure(self):
        other = self.workspace / "other"
        other.mkdir()
        other_entry = {"id": "proj0002", "name": "other", "path": str(other)}
        self.registry_path.write_text(json.dumps([self.project_entry, other_entry]))

        spawned: list[FakePiProcess] = []

        def fake_spawn(cwd):
            p = FakePiProcess(cwd, str(self.session_file))
            spawned.append(p)
            return p

        with (
            mock.patch.object(web_app, "PiProcess", side_effect=fake_spawn),
            mock.patch.object(web_app, "save_projects", side_effect=OSError("disk full")),
            self.assertLogs(web_app.app.logger, level="ERROR"),
        ):
            r = self.client.post("/api/projects/proj0002/open", headers=XHR_HEADERS)
        self.assertEqual(r.status_code, 500)

        self.assertEqual(len(spawned), 1)
        self.assertTrue(spawned[0].stopped)
        self.assertEqual(web_app.current["project"]["id"], "proj0001")


class TestProjectModelDefault(BaseAppTest):
    """Project-level default model/effort (lastModel/lastThinking).

    Selecting a model or effort in a chat records it as the project's
    default for fresh sessions; projects without a recorded selection
    fall back to pi's global settings default.
    """

    def _registry_entries(self):
        return json.loads(self.registry_path.read_text())

    def test_set_model_persists_project_default(self):
        with self.client.post(
            "/set_model",
            json={"provider": "openrouter", "modelId": "z-ai/glm-5.3"},
            headers=XHR_HEADERS,
        ) as r:
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.get_json()["success"])
        expected = {"provider": "openrouter", "id": "z-ai/glm-5.3"}
        self.assertEqual(self._registry_entries()[0]["lastModel"], expected)
        self.assertEqual(web_app.current["project"]["lastModel"], expected)

    def test_set_model_failure_not_persisted(self):
        with mock.patch.object(
            self.fake_pi,
            "rpc_request",
            return_value={"success": False, "error": "Model not found: x/y"},
        ), self.client.post(
            "/set_model", json={"provider": "x", "modelId": "y"}, headers=XHR_HEADERS
        ) as r:
            self.assertFalse(r.get_json()["success"])
        self.assertNotIn("lastModel", self._registry_entries()[0])

    def test_set_thinking_persists_project_default(self):
        with self.client.post(
            "/set_thinking", json={"level": "high"}, headers=XHR_HEADERS
        ) as r:
            self.assertTrue(r.get_json()["success"])
        self.assertEqual(self._registry_entries()[0]["lastThinking"], "high")
        with mock.patch.object(
            self.fake_pi,
            "rpc_request",
            return_value={"success": False, "error": "unsupported"},
        ):
            self.client.post("/set_thinking", json={"level": "low"}, headers=XHR_HEADERS)
        self.assertEqual(self._registry_entries()[0]["lastThinking"], "high")

    def test_new_session_applies_recorded_default(self):
        entry = dict(self.project_entry)
        entry["lastModel"] = {"provider": "openrouter", "id": "z-ai/glm-5.3"}
        entry["lastThinking"] = "high"
        self.registry_path.write_text(json.dumps([entry]))
        web_app.current["project"] = entry

        with self.client.post("/new_session", json={}, headers=XHR_HEADERS) as r:
            self.assertTrue(r.get_json()["success"])

        types = [c["type"] for c in self.fake_pi.rpc_calls]
        self.assertIn("new_session", types)
        self.assertIn("set_model", types)
        # Model first, then the effort level (levels are model-dependent).
        self.assertLess(types.index("set_model"), types.index("set_thinking_level"))
        model_call = next(c for c in self.fake_pi.rpc_calls if c["type"] == "set_model")
        self.assertEqual(model_call["provider"], "openrouter")
        self.assertEqual(model_call["modelId"], "z-ai/glm-5.3")
        level_call = next(c for c in self.fake_pi.rpc_calls if c["type"] == "set_thinking_level")
        self.assertEqual(level_call["level"], "high")

    def test_new_session_without_default_sends_no_extra_rpc(self):
        with self.client.post("/new_session", json={}, headers=XHR_HEADERS) as r:
            self.assertTrue(r.get_json()["success"])
        self.assertEqual([c["type"] for c in self.fake_pi.rpc_calls], ["new_session"])

    def test_new_session_cancelled_skips_default_and_lastSession(self):
        entry = dict(self.project_entry)
        entry["lastSession"] = str(self.session_file)
        entry["lastModel"] = {"provider": "x", "id": "y"}
        self.registry_path.write_text(json.dumps([entry]))
        web_app.current["project"] = entry

        def rpc(cmd, timeout=30.0):
            self.fake_pi.rpc_calls.append(cmd)
            if cmd["type"] == "new_session":
                return {"success": True, "data": {"cancelled": True}}
            return {"success": True, "data": {}}

        with (
            mock.patch.object(self.fake_pi, "rpc_request", side_effect=rpc),
            self.client.post("/new_session", json={}, headers=XHR_HEADERS) as r,
        ):
            self.assertTrue(r.get_json()["success"])
        self.assertEqual([c["type"] for c in self.fake_pi.rpc_calls], ["new_session"])
        # The session was not replaced, so lastSession must survive.
        self.assertEqual(self._registry_entries()[0].get("lastSession"), str(self.session_file))

    def test_apply_project_model_tolerates_unavailable_model(self):
        p = FakePiProcess(str(self.project_dir))

        def rpc(cmd, timeout=30.0):
            p.rpc_calls.append(cmd)
            if cmd["type"] == "set_model":
                return {"success": False, "error": "Model not found: x/y"}
            return {"success": True, "data": {}}

        with mock.patch.object(p, "rpc_request", side_effect=rpc):
            web_app.apply_project_model(
                p, {"lastModel": {"provider": "x", "id": "y"}, "lastThinking": "high"}
            )
        # The model is gone, but the effort level is still applied.
        self.assertEqual([c["type"] for c in p.rpc_calls], ["set_model", "set_thinking_level"])

    def test_apply_project_model_ignores_malformed_entries(self):
        p = FakePiProcess(str(self.project_dir))
        web_app.apply_project_model(p, {"lastModel": "not-a-dict", "lastThinking": 5})
        self.assertEqual(p.rpc_calls, [])


class TestSessionDeletion(BaseAppTest):
    """Session file deletion: path validation and the busy-agent guard."""

    def _delete(self, paths):
        return self.client.post("/delete_sessions", json={"paths": paths}, headers=XHR_HEADERS)

    def _rpc_state(self, extra):
        def rpc(cmd, timeout=30.0):
            self.fake_pi.rpc_calls.append(cmd)
            if cmd.get("type") == "get_state":
                data = {"sessionFile": str(self.session_file)}
                data.update(extra)
                return {"success": True, "data": data}
            return {"success": True, "data": {}}

        return mock.patch.object(self.fake_pi, "rpc_request", side_effect=rpc)

    def test_deletes_non_active_sessions(self):
        other = self.session_dir / "s2.jsonl"
        other.write_text('{"type":"session"}\n')
        with self._delete([str(other)]) as r:
            body = r.get_json()
        self.assertTrue(body["success"])
        self.assertEqual(body["deleted"], [str(other)])
        self.assertFalse(other.exists())
        self.assertTrue(self.session_file.exists())

    def test_busy_agent_blocks_only_the_active_session(self):
        other = self.session_dir / "s2.jsonl"
        other.write_text('{"type":"session"}\n')
        with (
            self._rpc_state({"isStreaming": True}),
            self._delete([str(self.session_file), str(other)]) as r,
        ):
            body = r.get_json()
        self.assertFalse(body["success"])
        # The idle session is still deleted; the active one is refused.
        self.assertEqual(body["deleted"], [str(other)])
        self.assertEqual(len(body["errors"]), 1)
        self.assertEqual(body["errors"][0]["path"], str(self.session_file))
        self.assertIn("agent is running", body["errors"][0]["error"])
        self.assertTrue(self.session_file.exists())
        self.assertFalse(other.exists())

    def test_idle_agent_allows_active_session_delete(self):
        with (
            self._rpc_state({"isStreaming": False}),
            self._delete([str(self.session_file)]) as r,
        ):
            body = r.get_json()
        self.assertTrue(body["success"])
        self.assertEqual(body["deleted"], [str(self.session_file)])
        self.assertFalse(self.session_file.exists())

    def test_compacting_agent_also_blocks(self):
        with (
            self._rpc_state({"isCompacting": True}),
            self._delete([str(self.session_file)]) as r,
        ):
            body = r.get_json()
        self.assertFalse(body["success"])
        self.assertTrue(self.session_file.exists())


class TestSessionNameResolution(BaseAppTest):
    """_session_name: tail-first scan for the last session_info entry."""

    FILLER_LINE = "x" * 100 + "\n"  # 700 lines ≈ 70 KB > the 64 KB tail window

    def _write(self, content):
        f = self.session_dir / "big.jsonl"
        f.write_text(content)
        st = f.stat()
        return f, st.st_mtime, st.st_size

    def test_last_session_info_found_in_tail(self):
        head = '{"type":"session_info","name":"old"}\n'
        tail = '{"type":"session_info","name":"new"}\n'
        f, mtime, size = self._write(head + self.FILLER_LINE * 700 + tail)
        self.assertEqual(web_app._session_name(f, mtime, size), "new")

    def test_falls_back_to_full_scan_when_tail_has_no_info(self):
        head = '{"type":"session_info","name":"early"}\n'
        f, mtime, size = self._write(head + self.FILLER_LINE * 700)
        self.assertEqual(web_app._session_name(f, mtime, size), "early")

    def test_cleared_name_survives_tail_scan(self):
        # An explicitly cleared name (empty string) is the last entry:
        # it must be returned as-is, not trigger a full-scan fallback that
        # would resurrect the previous name.
        head = '{"type":"session_info","name":"old"}\n'
        tail = '{"type":"session_info","name":""}\n'
        f, mtime, size = self._write(head + self.FILLER_LINE * 700 + tail)
        self.assertEqual(web_app._session_name(f, mtime, size), "")

    def test_small_file_scanned_normally(self):
        f = self.session_dir / "small.jsonl"
        f.write_text('{"type":"session"}\n{"type":"session_info","name":"tiny"}\n')
        st = f.stat()
        self.assertEqual(web_app._session_name(f, st.st_mtime, st.st_size), "tiny")

    def test_no_session_info_yields_none(self):
        f, mtime, size = self._write(self.FILLER_LINE * 700)
        self.assertIsNone(web_app._session_name(f, mtime, size))


class TestSessionsListing(BaseAppTest):
    def test_skips_session_files_that_vanish_mid_listing(self):
        other = self.session_dir / "s2.jsonl"
        other.write_text('{"type":"session"}\n')
        real_stat = Path.stat

        def flaky_stat(p, *args, **kwargs):
            if p.name == "s2.jsonl":
                raise OSError("vanished")
            return real_stat(p, *args, **kwargs)

        with (
            mock.patch.object(Path, "stat", flaky_stat),
            self.client.get("/sessions") as r,
        ):
            paths = [s["path"] for s in r.get_json()["sessions"]]
        self.assertIn(str(self.session_file), paths)
        self.assertNotIn(str(other), paths)


class TestLastFile(BaseAppTest):
    """lastFile persistence: validated and stored project-relative."""

    def _post(self, path):
        return self.client.post(
            "/api/projects/proj0001/last-file", json={"path": path}, headers=XHR_HEADERS
        )

    def _entry(self):
        return json.loads(self.registry_path.read_text())[0]

    def test_stores_normalized_relative_path(self):
        with self._post("docs/../README.md") as r:
            self.assertTrue(r.get_json()["success"])
        self.assertEqual(self._entry()["lastFile"], "README.md")

    def test_absolute_path_is_rerooted(self):
        with self._post("/src/app.js") as r:
            self.assertTrue(r.get_json()["success"])
        self.assertEqual(self._entry()["lastFile"], "src/app.js")

    def test_rejects_escape_root_and_symlink(self):
        link = self.project_dir / "link.md"
        link.symlink_to(self.outside_file)
        self.assertEqual(self._post("../../outside/secret.txt").status_code, 403)
        self.assertEqual(self._post("").status_code, 400)
        self.assertEqual(self._post("link.md").status_code, 403)
        self.assertIsNone(self._entry().get("lastFile"))

    def test_unknown_project_404(self):
        r = self.client.post(
            "/api/projects/nope/last-file", json={"path": "x"}, headers=XHR_HEADERS
        )
        self.assertEqual(r.status_code, 404)


class TestProjectListing(BaseAppTest):
    def test_projects_sorted_by_name_case_insensitive(self):
        entries = [
            {"id": "p2", "name": "zeta", "path": str(self.project_dir / "zeta")},
            self.project_entry,  # "proj" — current project
            {"id": "p3", "name": "Alpha", "path": str(self.project_dir / "alpha")},
        ]
        self.registry_path.write_text(json.dumps(entries))
        with self.client.get("/api/projects") as r:
            self.assertEqual(r.status_code, 200)
            projects = r.get_json()["projects"]
        self.assertEqual([p["name"] for p in projects], ["Alpha", "proj", "zeta"])
        self.assertTrue(projects[1]["current"])
        self.assertFalse(projects[0]["current"])


class TestAutoName(BaseAppTest):
    def _mock_rpc(self, messages: list[dict], session_name: str | None = None):
        def rpc(cmd: dict, timeout: float = 30.0) -> dict:
            self.fake_pi.rpc_calls.append(cmd)
            t = cmd.get("type")
            if t == "get_state":
                return {
                    "success": True,
                    "data": {
                        "sessionFile": str(self.session_file),
                        "sessionName": session_name,
                        "model": {"provider": "openrouter", "id": "test/model"},
                    },
                }
            if t == "get_messages":
                return {"success": True, "data": {"messages": messages}}
            return {"success": True, "data": {}}

        return mock.patch.object(self.fake_pi, "rpc_request", side_effect=rpc)

    def test_auto_name_skips_short_opener(self):
        msgs = [{"role": "user", "content": "hi there"}]
        with self._mock_rpc(msgs), mock.patch.object(web_app.subprocess, "run") as run:
            r = self.client.post("/api/auto_name", json={}, headers=XHR_HEADERS)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"success": False, "error": "not enough content"})
        run.assert_not_called()

    def test_auto_name_names_single_sentence_task(self):
        msgs = [{"role": "user", "content": "please plan a 2-week trip through Poland starting from Berlin"}]
        fake_res = subprocess.CompletedProcess([], 0, stdout='"Poland Trip Plan from Berlin."\n', stderr="")
        with self._mock_rpc(msgs), mock.patch.object(web_app.subprocess, "run", return_value=fake_res) as run:
            r = self.client.post("/api/auto_name", json={}, headers=XHR_HEADERS)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            r.get_json(),
            {"success": True, "name": "Poland Trip Plan from Berlin", "previous": None},
        )
        run.assert_called_once()
        self.assertTrue(
            any(
                c.get("type") == "set_session_name" and c.get("name") == "Poland Trip Plan from Berlin"
                for c in self.fake_pi.rpc_calls
            )
        )

    def test_auto_name_rejects_nonzero_exit(self):
        msgs = [{"role": "user", "content": "please plan a 2-week trip through Poland starting from Berlin"}]
        fake_res = subprocess.CompletedProcess([], 1, stdout="Error: rate limited\n", stderr="429 Too Many Requests\n")
        with (
            self._mock_rpc(msgs),
            mock.patch.object(web_app.subprocess, "run", return_value=fake_res),
            self.assertLogs(web_app.log, level="WARNING"),
        ):
            r = self.client.post("/api/auto_name", json={}, headers=XHR_HEADERS)
        body = r.get_json()
        self.assertFalse(body["success"])
        self.assertIn("429 Too Many Requests", body["error"])
        self.assertFalse(any(c.get("type") == "set_session_name" for c in self.fake_pi.rpc_calls))

    def test_auto_name_force_allows_short_message(self):
        msgs = [{"role": "user", "content": "check tests"}]
        fake_res = subprocess.CompletedProcess([], 0, stdout="Check Tests\n", stderr="")
        with self._mock_rpc(msgs), mock.patch.object(web_app.subprocess, "run", return_value=fake_res):
            r = self.client.post("/api/auto_name", json={"force": True}, headers=XHR_HEADERS)
        self.assertEqual(r.get_json(), {"success": True, "name": "Check Tests", "previous": None})


class TestPortValidation(unittest.TestCase):
    """PORT is validated at startup in both app.py and gunicorn.conf.py."""

    def test_default_port(self):
        with mock.patch.dict(os.environ):
            os.environ.pop("PORT", None)
            self.assertEqual(web_app._config_port(), 5000)

    def test_valid_port(self):
        with mock.patch.dict(os.environ, {"PORT": "5001"}):
            self.assertEqual(web_app._config_port(), 5001)

    def test_garbage_port_exits_loudly(self):
        for bad in ("5000x", "", "-1", "0", "65536", "1.5"):
            with (
                mock.patch.dict(os.environ, {"PORT": bad}),
                self.assertRaises(SystemExit),
            ):
                web_app._config_port()


class TestGunicornConfig(unittest.TestCase):
    def test_resolve_binds(self):
        spec = importlib.util.spec_from_file_location("gunicorn_conf", Path(web_app.APP_ROOT) / "gunicorn.conf.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        self.assertEqual(mod.resolve_binds("127.0.0.1", 5000), ["127.0.0.1:5000"])
        self.assertEqual(mod.resolve_binds("localhost", 5000), ["localhost:5000"])
        self.assertEqual(mod.resolve_binds("0.0.0.0", 5001), ["0.0.0.0:5001"])
        self.assertEqual(
            mod.resolve_binds("192.168.1.50", 5002),
            ["192.168.1.50:5002", "127.0.0.1:5002"],
        )

    def test_resolve_binds_rejects_bad_port(self):
        spec = importlib.util.spec_from_file_location("gunicorn_conf_ports", Path(web_app.APP_ROOT) / "gunicorn.conf.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with self.assertRaises(SystemExit):
            mod.resolve_binds("127.0.0.1", "50x00")
        with self.assertRaises(SystemExit):
            mod.resolve_binds("127.0.0.1", 0)
        with (
            mock.patch.dict(os.environ, {"PORT": "garbage"}),
            self.assertRaises(SystemExit),
        ):
            mod.resolve_binds("127.0.0.1")


if __name__ == "__main__":
    unittest.main()
