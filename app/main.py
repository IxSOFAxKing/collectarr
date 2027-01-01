"""Collectarr: a setup screen and file editor for Kometa."""
from __future__ import annotations

import difflib
import hmac
import logging
import os
import re
import secrets
import threading
import time
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory, session

from . import checks, services
from .account import Account
from .runner import Runner, RunnerError
from .staging import FOLDER, Staging, production_names
from .store import Store, StoreError, digest, edit, parse, plain, same

log = logging.getLogger("collectarr")
VERSION = "0.3.0"
HEADER = ("# yaml-language-server: $schema=https://raw.githubusercontent.com/kometa-team/kometa/master/json-schema/config-schema.json\n"
          "# Written by Collectarr. You can still edit this file by hand: your comments are kept.\n\n")
STARTER = {
    "libraries": {},
    "settings": {
        "run_order": ["operations", "metadata", "collections", "overlays"], "cache": True, "cache_expiration": 60,
        "asset_directory": ["config/assets"], "asset_folders": True, "asset_depth": 0, "create_asset_folders": False,
        "prioritize_assets": False, "sync_mode": "append", "minimum_items": 1, "default_collection_order": "release",
        "delete_below_minimum": True, "delete_not_scheduled": False, "missing_only_released": False,
        "show_unmanaged": True, "show_missing": True, "save_report": False, "playlist_sync_to_users": None, "verify_ssl": True},
    "plex": {"url": None, "token": None, "timeout": 60, "db_cache": 40, "clean_bundles": False, "empty_trash": False, "optimize": False, "verify_ssl": True},
    "tmdb": {"apikey": None, "language": "en", "cache_expiration": 60, "region": None},
}
STARTER_FILES = {"collection": "collections", "overlay": "overlays", "metadata": "metadata", "playlist": "playlists"}


def create_app(config_dir=None, data_dir=None, container=None, sock="/var/run/docker.sock"):
    env = os.environ.get
    store = Store(config_dir or env("CONFIG_DIR", "/config"), data_dir or env("DATA_DIR") or None)
    runner = Runner(container if container is not None else env("KOMETA_CONTAINER", ""), sock)
    staging = Staging(store, env("KOMETA_CONFIG_DIR", "/config"))
    account = Account(store)
    static = Path(__file__).parent / "static"
    app = Flask(__name__, static_folder=None)
    app.config.update(MAX_CONTENT_LENGTH=8 * 1024 * 1024, SESSION_COOKIE_NAME="collectarr", SESSION_COOKIE_HTTPONLY=True,
                      SESSION_COOKIE_SAMESITE="Strict", PERMANENT_SESSION_LIFETIME=30 * 86400)
    app.json.sort_keys = False
    app.store, app.runner, app.staging, app.account = store, runner, staging, account
    setup_error = None
    try:
        app.secret_key = hmac.new(store.key(), b"session", "sha256").digest()
    except OSError as e:
        setup_error = f"The config folder ({store.root}) can't be written to: {e.strerror}. Check the volume and user in the compose file."
        app.secret_key = secrets.token_bytes(32)
        log.error(setup_error)
    pins, fails, gate = {}, [], threading.Lock()

    # ---- access ---------------------------------------------------------
    @app.before_request
    def guard():
        if not request.path.startswith("/api/"):
            return None
        # A page on another site can't add this header, so it can't act through someone's browser.
        if request.method != "GET" and request.headers.get("X-Collectarr") != "1":
            return jsonify(error="This request didn't come from the app."), 403
        if request.path == "/api/health":
            return None
        if setup_error:
            return jsonify(error=setup_error, kind="setup"), 503
        if request.path in ("/api/login", "/api/account/create"):
            return None
        who = account.read()
        if who is None:
            return jsonify(error="Create a login first.", kind="create"), 401
        if session.get("id") != who["id"]:
            return jsonify(error="Sign in first.", kind="login"), 401
        return None

    @app.after_request
    def headers(r):
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["X-Frame-Options"] = "SAMEORIGIN"
        r.headers["Referrer-Policy"] = "no-referrer"
        r.headers["Content-Security-Policy"] = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
                                                "object-src 'none'; base-uri 'none'; frame-ancestors 'self'")
        r.headers["Cache-Control"] = "no-store" if request.path.startswith("/api/") else "no-cache"
        return r

    @app.errorhandler(StoreError)
    def store_error(e):
        return jsonify(error=str(e), **e.extra), e.status

    @app.errorhandler(RunnerError)
    def runner_error(e):
        return jsonify(error=str(e)), 409

    @app.errorhandler(services.CheckFailed)
    def check_error(e):
        return jsonify(error=str(e)), 502

    @app.errorhandler(500)
    def crash(e):
        return jsonify(error="Something broke in the app. The container log has the details."), 500

    def body(*needed):
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or any(k not in data for k in needed):
            raise StoreError("The request was incomplete. Reload the page and try again.")
        return data

    def as_config(value):
        if not isinstance(value, dict):
            raise StoreError("The request was incomplete. Reload the page and try again.")
        return store.reveal(value)

    def sign_in(who):
        session.clear()
        session.permanent = True
        session["id"] = who["id"]
        return jsonify(user=who["user"])

    def attempt(user, password):
        """Check a password, with a limit on wrong tries."""
        with gate:
            now = time.time()
            fails[:] = [t for t in fails if now - t < 300]
            if len(fails) >= 10:
                raise StoreError("Too many tries. Wait five minutes.", status=429)
            who = account.check(str(user), str(password))
            if not who:
                fails.append(now)
            return who

    @app.post("/api/account/create")
    def account_create():
        data = body("user", "password")
        return sign_in(account.create(str(data["user"]), str(data["password"])))

    @app.post("/api/login")
    def login():
        data = body("user", "password")
        who = attempt(data["user"], data["password"])
        return sign_in(who) if who else (jsonify(error="That user name or password isn't right."), 401)

    @app.post("/api/logout")
    def logout():
        session.clear()
        return jsonify(ok=True)

    @app.post("/api/account/password")
    def account_password():
        data = body("current", "password")
        if not attempt(account.read()["user"], data["current"]):
            raise StoreError("The current password isn't right.", status=403)
        return sign_in(account.change(str(data["password"])))

    @app.get("/api/health")
    def health():
        return (jsonify(ok=False, error=setup_error), 503) if setup_error else jsonify(ok=True)

    # ---- config.yml -----------------------------------------------------
    def disk_config():
        """(text, hash, data) of config.yml, or (None, None, None)."""
        if not (store.root / "config.yml").is_file():
            return None, None, None
        text, h = store.read("config.yml")
        return text, h, plain(parse(text)[0])

    def render(config, text):
        return edit(text, config) if text is not None else edit(HEADER, config)

    @app.get("/api/state")
    def state():
        broken = None
        try:
            text, h, disk = disk_config()
        except StoreError as e:
            if e.extra.get("kind") != "syntax":
                raise
            broken, disk, h = str(e), None, store.read("config.yml")[1]
        draft = store.read_draft()
        config = draft["config"] if draft and not broken else disk
        return jsonify(
            version=VERSION, kometa=checks.catalog()["kometa"], exists=h is not None, broken=broken, hash=h,
            config=store.hide(config if config is not None else STARTER),
            draft=bool(draft) and not broken, stale=bool(draft and not broken and draft.get("base") != h), base=draft["base"] if draft and not broken else h,
            user=account.read()["user"], runner=runner.status(), log=last_run(store.root), writable=os.access(store.root, os.W_OK))

    @app.put("/api/draft")
    def draft_put():
        data = body("config")
        config = as_config(data["config"])
        try:
            current = disk_config()[2]
        except StoreError:
            current = None
        if current is not None and same(current, config):
            store.drop_draft()
            return jsonify(draft=False)
        store.write_draft(config, data.get("base"))
        return jsonify(draft=True)

    @app.delete("/api/draft")
    def draft_delete():
        store.drop_draft()
        return jsonify(ok=True)

    @app.post("/api/review")
    def review():
        config = as_config(body("config")["config"])
        text, _, _ = disk_config()
        out = render(config, text)
        problems = checks.config_problems(config, store) + checks.schema_problems("config", config)
        extra = store.find_secrets(config)
        mark = staging.fingerprint(config)
        tested = {k: {"ok": v["ok"], "when": v["finished"]} for k, v in settled().items() if k != "current" and v["fingerprint"] == mark}
        return jsonify(tested=tested, drafts=sorted(staging.drafts()), yaml=store.hide_text(out, extra), diff=store.hide_text(diff(text or "", out), extra), problems=store.hide(problems))

    @app.post("/api/save")
    def save():
        data = body("config", "base")
        config = as_config(data["config"])
        with store.lock:
            text, h, _ = disk_config()
            base = h if data.get("force") else data["base"]
            late = staging.conflicts()
            if late and not data.get("force"):
                raise StoreError(f"{', '.join(late)} changed on disk after you started editing.", status=409, kind="changed")
            if h != base:
                raise StoreError("config.yml changed on disk after you opened it.", status=409, kind="changed")
            out = render(config, text)
            staging.publish()  # files first, so the new config never points at a file that isn't there
            h = store.write("config.yml", out, base, "save") if out != text else h
            store.drop_draft()
        return jsonify(hash=h, config=store.hide(config))

    # ---- reference data -------------------------------------------------
    @app.get("/api/catalog")
    def get_catalog():
        return jsonify(checks.catalog())

    @app.get("/api/schema/<name>")
    def schema(name):
        if name not in ("config", "collection", "overlay", "metadata", "playlist", "template"):
            raise StoreError("Unknown file type.", status=404)
        return send_from_directory(checks.DATA / "schemas", f"{name}.json", mimetype="application/json")

    # ---- other files ----------------------------------------------------
    @app.get("/api/files")
    def files():
        used = {}
        try:
            cfg = store.read_draft() or {"config": disk_config()[2] or {}}
            for lib, block in [*((n, b) for n, v in (cfg["config"].get("libraries") or {}).items() if isinstance(v, dict)
                                 for k in ("collection_files", "overlay_files", "metadata_files") for b in (v.get(k) or [])),
                               *(("Playlists", b) for b in cfg["config"].get("playlist_files") or [])]:
                if isinstance(block, dict) and isinstance(block.get("file"), str):
                    used.setdefault(block["file"].lstrip("/").removeprefix("config/"), []).append(lib)
        except StoreError:
            pass
        out = []
        for name in store.yaml_files():
            item = {"name": name, "used": sorted(set(used.get(name, []))), "kind": None, "count": 0}
            try:
                data = plain(parse(store.read(name)[0])[0])
                item["kind"] = checks.kind_of(name, data)
                main = STARTER_FILES.get(item["kind"])
                item["count"] = len(data.get(main) or {}) if main else 0
            except StoreError as e:
                item["error"] = str(e)
            out.append(item)
        drafts = staging.drafts()
        for item in out:
            item["draft"] = item["name"] in drafts
        return jsonify(files=out, folder=str(store.root))

    @app.get("/api/file")
    def file_get():
        name = request.args.get("name", "")
        text, h = store.read(name)
        draft = staging.drafts().get(name) if "saved" not in request.args else None
        if draft:
            text, h = draft["text"], draft["base"]
        out = {"name": name, "hash": h, "text": store.hide_text(text, store.secrets_in(text)), "draft": bool(draft)}
        try:
            data = plain(parse(text)[0])
            out.update(data=store.hide(data), kind=checks.kind_of(name, data))
        except StoreError as e:
            out.update(data=None, kind=None, error=str(e))
        return jsonify(out)

    def file_result(data):
        """What a pending edit would write: (current text, new text)."""
        name = data["name"]
        old = store.read(name)[0] if store.path(name).exists() else ""
        draft = staging.drafts().get(name)
        if "text" in data:
            new = store.reveal(str(data["text"]).replace("\r\n", "\n"))
        else:
            new = edit(draft["text"] if draft else old, as_config(data["data"]))
        return old, new

    @app.post("/api/file/check")
    def file_check():
        data = body("name")
        old, new = file_result(data)
        parsed = plain(parse(new)[0])
        kind = checks.kind_of(data["name"], parsed)
        problems = checks.schema_problems(kind, parsed) if kind else []
        extra = store.find_secrets(parsed)
        return jsonify(kind=kind, problems=store.hide(problems), text=store.hide_text(new, extra), data=store.hide(parsed),
                       diff=store.hide_text(diff(old, new), extra))

    @app.put("/api/file")
    def file_put():
        data = body("name", "hash")
        _, new = file_result(data)
        parsed = plain(parse(new)[0])  # never save something Kometa can't read
        h = store.write(data["name"], new, data["hash"], "edit")
        staging.set_draft(data["name"])
        if data["name"] == "config.yml":
            store.drop_draft()
        return jsonify(hash=h, text=store.hide_text(new), data=store.hide(parsed), kind=checks.kind_of(data["name"], parsed))

    @app.put("/api/file/draft")
    def file_draft():
        """Keep an edit for testing without touching the file Kometa uses."""
        data = body("name", "hash")
        if data["name"] == "config.yml":
            raise StoreError("Changes to config.yml are kept as a draft by the setup steps.")
        old, new = file_result(data)
        parse(new)
        staging.set_draft(data["name"], None if new == old else new, data["hash"])
        return jsonify(draft=new != old)

    @app.delete("/api/file/draft")
    def file_draft_drop():
        staging.set_draft(request.args.get("name", ""))
        return jsonify(ok=True)

    @app.post("/api/file")
    def file_new():
        data = body("name", "kind")
        if data["kind"] not in STARTER_FILES:
            raise StoreError("Pick what the file is for.")
        name = str(data["name"]).strip()
        name = name if name.lower().endswith((".yml", ".yaml")) else name + ".yml"
        store.write(name, f"{STARTER_FILES[data['kind']]}: {{}}\n", None)
        return jsonify(name=name)

    @app.delete("/api/file")
    def file_delete():
        store.delete(request.args.get("name", ""))
        staging.set_draft(request.args.get("name", ""))
        return jsonify(ok=True)

    @app.get("/api/backups")
    def backups():
        return jsonify(backups=store.backups())

    @app.get("/api/backups/<id_>")
    def backup_get(id_):
        name, text = store.backup_text(id_)
        now = store.read(name)[0] if store.path(name).exists() else ""
        return jsonify(file=name, diff=store.hide_text(diff(now, text), store.secrets_in(text)))

    @app.post("/api/backups/<id_>/restore")
    def backup_restore(id_):
        name = store.restore(id_)
        if name == "config.yml":
            store.drop_draft()
        staging.set_draft(name)
        return jsonify(file=name)

    # ---- connections ----------------------------------------------------
    @app.post("/api/test/<service>")
    def test(service):
        if service not in services.CHECKS:
            raise StoreError("There's no test for that service.", status=404)
        return jsonify(services.check(service, as_config(body("settings")["settings"])))

    @app.post("/api/plex/signin")
    def plex_signin():
        client = hmac.new(store.key(), b"plex-client", "sha256").hexdigest()[:32]
        pin, link = services.pin_start(client)
        ticket = secrets.token_urlsafe(16)
        pins.clear()
        pins[ticket] = (client, pin)
        return jsonify(ticket=ticket, link=link)

    @app.get("/api/plex/signin/<ticket>")
    def plex_poll(ticket):
        if ticket not in pins:
            raise StoreError("That sign-in expired. Start it again.", status=410)
        client, pin = pins[ticket]
        token = services.pin_token(client, pin)
        if not token:
            return jsonify(done=False)
        pins.pop(ticket, None)
        # The token goes to the page once so it can be put in the form; after the next autosave it's hidden like the rest.
        return jsonify(done=True, servers=services.plex_servers(client, token))

    # ---- running --------------------------------------------------------
    @app.get("/api/run")
    def run_status():
        return jsonify(runner.status())

    @app.post("/api/run")
    def run_start():
        data = body()
        libs = [str(x) for x in data.get("libraries") or []]
        return jsonify(runner.start(data.get("mode", "all"), libs, bool(data.get("ignore_schedules"))))

    # ---- testing --------------------------------------------------------
    def current_config():
        draft = store.read_draft()
        return draft["config"] if draft else disk_config()[2] or {}

    def settled():
        if not staging.record().get("current"):
            return staging.record()
        state = runner.status()
        mine = state.get("mode") == "test-" + staging.record()["current"]["kind"]
        known = state["enabled"] and mine and not state.get("error")
        return staging.settle(state["running"] if known else None, state.get("exit") if known else None)

    def test_state():
        record, config = settled(), current_config()
        mark = staging.fingerprint(config)
        now = record.get("current")
        return {"runner": runner.status(), "drafts": sorted(staging.drafts()),
                "current": {**now, "command": staging.command(runner.container, now["kind"])} if now else None,
                "results": {k: {**v, "problems": [{**p, "message": store.hide_text(p["message"])} for p in v["problems"]], "fresh": v["fingerprint"] == mark} for k, v in record.items() if k != "current"}}

    @app.get("/api/trial")
    def test_get():
        return jsonify(test_state())

    @app.post("/api/trial")
    def test_start():
        data = body("kind")
        kind, source, target = data["kind"], data.get("source"), data.get("target")
        if kind not in ("check", "trial"):
            raise StoreError("Unknown kind of test.")
        if runner.enabled:
            runner.ready()
        config = current_config()
        if kind == "trial":
            # Look at the real server, not the page: the library must exist, match, and not be one in use.
            lib = (config.get("libraries") or {}).get(source)
            own = lib.get("plex") if isinstance(lib, dict) and isinstance(lib.get("plex"), dict) else {}
            seen = services.check("plex", {**(config.get("plex") or {}), **own})
            if not seen["ok"]:
                raise StoreError(seen["message"])
            kinds = {x["name"]: x["type"] for x in seen["libraries"]}
            if target not in kinds:
                raise StoreError(f"Plex has no library called {target}.")
            saved = disk_config()[2] or {}
            if target.strip().lower() in production_names(saved) | production_names(config):
                raise StoreError(f"{target} is one of the libraries in your setup, so it can't be the test library.")
            real = (lib or {}).get("library_name") or source
            if real in kinds and kinds[real] != kinds[target]:
                raise StoreError(f"{target} and {source} hold different kinds of media. Pick a test library of the same kind.")
        staging.begin(kind, config, source, target)
        if runner.enabled:
            try:
                runner.start_test(kind, staging.environment(kind, target))
            except RunnerError:
                staging.cancel()
                raise
        return jsonify(test_state())

    @app.delete("/api/trial")
    def test_cancel():
        if runner.status().get("running"):
            raise StoreError("Kometa is still running the test. Wait for it to finish.", status=409)
        staging.cancel()
        return jsonify(test_state())

    @app.get("/api/log")
    def read_log():
        path = store.root / FOLDER / "logs" / "meta.log" if "test" in request.args else store.root / "logs" / "meta.log"
        if not path.is_file():
            return jsonify(exists=False, text="", at=0)
        size = path.stat().st_size
        at = request.args.get("at", type=int)
        fresh_start = at is None or at > size or at < 0
        start = max(0, size - 200_000) if fresh_start else max(at, size - 1_000_000)
        with path.open("rb") as fh:
            fh.seek(start)
            raw = fh.read(1_000_000)
        cut = raw.rfind(b"\n") + 1  # whole lines only; the rest comes next time
        raw = raw[:cut]
        text = raw.decode("utf-8", "replace")
        if fresh_start and start:
            text = text.split("\n", 1)[-1]
        return jsonify(exists=True, reset=fresh_start, text=store.hide_text(text), at=start + cut, changed=path.stat().st_mtime)

    # ---- pages ----------------------------------------------------------
    @app.get("/")
    def index():
        return send_from_directory(static, "index.html")

    @app.get("/<path:name>")
    def asset(name):
        return send_from_directory(static, name)

    return app


def diff(old, new):
    return "".join(difflib.unified_diff(old.splitlines(True), new.splitlines(True), "now", "after", n=2))


def last_run(root):
    """When Kometa last wrote its log, and which version it was."""
    path = root / "logs" / "meta.log"
    try:
        with path.open("rb") as fh:
            head = fh.read(20_000).decode("utf-8", "replace")
        m = re.search(r"Version:\s*v?(\d+\.\d+\.\d+[^\s|]*)", head)
        return {"when": path.stat().st_mtime, "version": m[1] if m else None}
    except OSError:
        return None


def main():
    from waitress import serve
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    app = create_app()
    port = int(os.environ.get("PORT", "7272"))
    if os.environ.get("APP_PASSWORD"):
        log.warning("APP_PASSWORD is no longer used. Create your login in the browser, then remove it from the compose file.")
    try:
        if app.account.read() is None:
            log.info("No login yet: open the page to create one.")
    except StoreError as e:
        log.error(e)
    log.info("Collectarr %s is on port %s, editing %s", VERSION, port, app.store.root)
    serve(app, host="0.0.0.0", port=port, threads=8, ident=None)


if __name__ == "__main__":
    main()
