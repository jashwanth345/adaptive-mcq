import io
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from deployment import launcher, local


class LauncherTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.settings = SimpleNamespace(api_host="127.0.0.1", api_port=8000, frontend_origin="http://localhost:5173", generator_mode="mock", verifier_mode="mock")
        for target, value in [("deployment.local.ROOT", self.root), ("deployment.launcher.ROOT", self.root)]:
            mocked = patch(target, value)
            mocked.start()
            self.addCleanup(mocked.stop)
        mocked = patch.object(launcher, "load_settings", return_value=self.settings)
        mocked.start()
        self.addCleanup(mocked.stop)

    def test_busy_launcher_does_not_spawn(self):
        for ready in [True, False]:
            with self.subTest(ready=ready), patch.object(launcher, "healthy", return_value=ready), patch.object(launcher.subprocess, "run") as run:
                out, err = io.StringIO(), io.StringIO()
                with local.operation_lock(), redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(launcher.main(), 0 if ready else 1)
                run.assert_not_called()
                self.assertEqual("Already running" in out.getvalue(), ready)
                if not ready:
                    self.assertIn("Do not delete", err.getvalue())

    def test_stale_file_allows_normal_start(self):
        with local.operation_lock():
            pass
        with patch.object(launcher.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertEqual(launcher.main(), 0)
            self.assertEqual([call.args[0][2:] for call in run.call_args_list], [["deployment.native", "start"], ["deployment.local", "start"]])

    def test_ai_mode_preserved(self):
        self.settings.generator_mode = self.settings.verifier_mode = "ollama"
        model = self.root / "models/ollama/manifests/registry.ollama.ai/library/qwen2.5/0.5b-instruct-q4_K_M"
        model.parent.mkdir(parents=True)
        model.touch()
        with patch.object(launcher.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertEqual(launcher.main(), 0)
            self.assertEqual([call.args[0][2:] for call in run.call_args_list], [["deployment.ai"]])

    def test_database_failure_does_not_start_application(self):
        with patch.object(launcher.subprocess, "run", return_value=SimpleNamespace(returncode=7)) as run:
            self.assertEqual(launcher.main(), 7)
            self.assertEqual(run.call_count, 1)

    def test_health_requires_ready_api_and_working_frontend(self):
        for payload, status, expected in [
            (b'{"status":"ready"}', 200, True),
            (b'{"status":"unavailable"}', 200, False),
            (b'{"status":"ready"}', 503, False),
            (b'not json', 200, False),
            (b'[]', 200, False),
        ]:
            def open_url(url, **kwargs):
                stream = io.BytesIO(payload)
                stream.status = status
                return stream
            with self.subTest(payload=payload, status=status), patch.object(launcher, "build_opener", return_value=SimpleNamespace(open=open_url)):
                self.assertEqual(launcher.healthy(self.settings), expected)

    def test_unreachable_application_is_not_healthy(self):
        def open_url(*args, **kwargs):
            raise OSError("unavailable")
        with patch.object(launcher, "build_opener", return_value=SimpleNamespace(open=open_url)):
            self.assertFalse(launcher.healthy(self.settings))


if __name__ == "__main__":
    unittest.main()
