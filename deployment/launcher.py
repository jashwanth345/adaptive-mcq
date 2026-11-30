"""Friendly Windows entry point; reuse a healthy, already-running application."""
import json
import subprocess
import sys
from urllib.request import ProxyHandler, build_opener

from backend.app.config import ConfigurationError, load_settings
from deployment.local import ROOT, OperationBusy, OperationError, operation_lock


def healthy(settings):
    host = settings.api_host
    if ":" in host:
        host = f"[{host}]"
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(
            f"http://{host}:{settings.api_port}/api/v1/health/ready", timeout=3
        ) as response:
            result = json.load(response)
            if not isinstance(result, dict) or result.get("status") != "ready":
                return False
        with opener.open(settings.frontend_origin, timeout=3) as response:
            return response.status == 200
    except (OSError, ValueError):
        return False


def main():
    try:
        settings = load_settings()
        try:
            with operation_lock():
                pass
        except OperationBusy:
            if healthy(settings):
                print(f"Already running: {settings.frontend_origin}", flush=True)
                print("Use that address in your browser. To restart, press Ctrl+C in the original launcher window first.")
                return 0
            raise OperationError(
                "Another startup, backup or recovery operation holds this project's lock. "
                "The website is not ready yet. Check the original terminal and wait for it to finish; "
                "stop a running website with Ctrl+C there before restarting. "
                "Do not delete data/operator.lock. See docs/local-development.md."
            ) from None
        # The actual supervisor acquires the lock again and retains it for its lifetime.
        # A concurrent launch between this check and startup still cannot bypass it.
        manifest = ROOT / "models/ollama/manifests/registry.ollama.ai/library/qwen2.5/0.5b-instruct-q4_K_M"
        commands = [[sys.executable, "-m", "deployment.ai"]] if manifest.is_file() and settings.generator_mode == settings.verifier_mode == "ollama" else [
            [sys.executable, "-m", "deployment.native", "start"],
            [sys.executable, "-m", "deployment.local", "start"],
        ]
        for command in commands:
            result = subprocess.run(command, cwd=ROOT, check=False)
            if result.returncode:
                return result.returncode
        return 0
    except (OperationError, ConfigurationError) as error:
        print(str(error), file=sys.stderr)
        return 1
    except OSError:
        print("Could not access local startup files. Check folder permissions and docs/local-development.md.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
