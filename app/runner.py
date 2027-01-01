"""Starts Kometa inside its own container, over the Docker socket.

Off unless KOMETA_CONTAINER is set and the socket is mounted. Only these things
are ever asked of Docker: look at that one container, start Kometa in it, and
see whether that run has finished.
"""
from __future__ import annotations

import http.client
import json
import os
import socket
from urllib.parse import quote

MODES = {"all": None, "collections": "--collections-only", "overlays": "--overlays-only",
         "operations": "--operations-only", "playlists": "--playlists-only", "metadata": "--metadata-only"}
# kometa.py lives in / in the official image and /app/kometa in LinuxServer's.
FIND = ('for d in / /app/kometa /app; do if [ -f "$d/kometa.py" ]; then cd "$d"; '
        'for p in /.venv/bin/python3 /lsiopy/bin/python3 python3; do if command -v "$p" >/dev/null 2>&1; then exec "$p" kometa.py "$@"; fi; done; '
        'fi; done; echo "kometa.py not found" >&2; exit 127')


# Older versions ignore options they don't know, so make sure the check exists before relying on it.
FIND_CHECK = FIND.replace('cd "$d"; ', 'cd "$d"; grep -q "validate-schema" kometa.py || exit 64; ')


class RunnerError(Exception):
    pass


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("docker", timeout=15)
        self.unix = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.unix)


class Runner:
    def __init__(self, container, sock="/var/run/docker.sock"):
        self.container, self.sock = container, sock
        self.exec_id = None
        self.mode = None

    @property
    def enabled(self):
        return bool(self.container) and os.path.exists(self.sock)

    def api(self, method, path, body=None):
        conn = UnixHTTP(self.sock)
        try:
            conn.request(method, path, json.dumps(body) if body is not None else None, {"Content-Type": "application/json"})
            r = conn.getresponse()
            data = r.read()
        except PermissionError:
            raise RunnerError("This app can see the Docker socket but isn't allowed to use it.") from None
        except OSError as e:
            raise RunnerError(f"Docker didn't answer: {e}") from None
        finally:
            conn.close()
        try:
            out = json.loads(data) if data else {}
        except ValueError:
            out = {}
        if r.status == 404 and path.startswith("/containers/"):
            raise RunnerError(f"There's no container called {self.container}. Check KOMETA_CONTAINER in the compose file.")
        if r.status >= 400:
            raise RunnerError(out.get("message", f"Docker returned an error ({r.status})."))
        return out

    def status(self):
        if not self.enabled:
            return {"enabled": False, "configured": bool(self.container)}
        out = {"enabled": True, "container": self.container, "running": False, "mode": self.mode}
        try:
            out["up"] = self.api("GET", f"/containers/{quote(self.container, safe='')}/json")["State"]["Running"]
            if self.exec_id:
                info = self.api("GET", f"/exec/{self.exec_id}/json")
                out["running"], out["exit"] = info["Running"], info.get("ExitCode")
        except RunnerError as e:
            out["error"] = str(e)
        return out

    def start(self, mode="all", libraries=(), ignore_schedules=False):
        if mode not in MODES:
            raise RunnerError("Unknown run type.")
        self.ready()
        args = ["--run"]
        if MODES[mode]:
            args.append(MODES[mode])
        if libraries:
            args += ["--run-libraries", "|".join(libraries)]
        if ignore_schedules:
            args.append("--ignore-schedules")
        # Passed as separate arguments, never joined into the script text.
        made = self.api("POST", f"/containers/{quote(self.container, safe='')}/exec", {"Cmd": ["sh", "-c", FIND, "kometa", *args]})
        return self.launch(made["Id"], mode)

    def launch(self, exec_id, mode):
        self.exec_id, self.mode = exec_id, mode
        self.api("POST", f"/exec/{exec_id}/start", {"Detach": True})
        return self.status()

    def ready(self):
        if not self.enabled:
            raise RunnerError("Running Kometa from here isn't set up. See the README.")
        state = self.status()
        if state.get("error"):
            raise RunnerError(state["error"])
        if state["running"]:
            raise RunnerError("Kometa is already running. Wait for it to finish.")
        if not state["up"]:
            raise RunnerError(f"The {self.container} container is stopped. Start it first.")

    def start_test(self, kind, env):
        """env carries every option, because Kometa lets the container's own variables overrule flags."""
        self.ready()
        made = self.api("POST", f"/containers/{quote(self.container, safe='')}/exec", {
            "Cmd": ["sh", "-c", FIND_CHECK if kind == "check" else FIND, "kometa"], "Env": [f"{k}={v}" for k, v in env.items()]})
        return self.launch(made["Id"], "test-" + kind)
