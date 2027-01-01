"""Test copies of a setup, kept apart from the one Kometa uses every night.

Two kinds of test:
  check  Kometa reads the whole setup and reports mistakes. It never contacts your libraries.
  trial  One library's setup runs for real, but pointed at a separate test library.

Everything lives in .collectarr-test inside the config folder. Kometa keeps its log, cache and
poster backups next to the config it was given, so those stay separate too.
"""
from __future__ import annotations

import copy
import json
import re
import shutil
import time

from .store import Store, StoreError, digest, edit, parse, plain

FOLDER = ".collectarr-test"
BLOCKS = ("collection_files", "overlay_files", "metadata_files")
# Things a trial must not do: reach other apps, send messages, or change what people see on their home screens.
OUTSIDE = re.compile(r"(^|_)(radarr|sonarr|lidarr|seerr)(_|$)|webhook|^server_preroll$|^visible_(home|shared)|^sync_to_users$|^delete_collections_named$")
SECTIONS_OUT = ("webhooks", "notifiarr", "gotify", "ntfy", "radarr", "sonarr", "lidarr", "seerr", "playlist_files", "people_posters")
LIBRARY_KEEPS = {*BLOCKS, "settings", "plex", "tautulli", "tracearr", "template_variables", "run_order"}
SERVER_WIDE = ("clean_bundles", "empty_trash", "optimize")


def without_outside(node):
    if isinstance(node, dict):
        return {k: without_outside(v) for k, v in node.items() if not OUTSIDE.search(k)}
    if isinstance(node, list):
        return [without_outside(v) for v in node]
    return node


def local(ref) -> str | None:
    """config/x.yml, as written in a config, is x.yml in the shared folder."""
    if isinstance(ref, str) and ref.lstrip("/").startswith("config/") and "<<" not in ref:
        return ref.lstrip("/")[7:].strip("/")
    return None


def production_names(config) -> set:
    names = set()
    for name, lib in (config.get("libraries") or {}).items():
        names.add(name.strip().lower())
        if isinstance(lib, dict) and lib.get("library_name"):
            names.add(str(lib["library_name"]).strip().lower())
    return names


class Staging:
    def __init__(self, store: Store, mounted_at="/config"):
        self.store, self.mounted_at = store, mounted_at.rstrip("/")
        self.root = store.root / FOLDER
        self.config_path = f"{self.mounted_at}/{FOLDER}/config.yml"  # as the Kometa container sees it

    # ---- drafts of other files ------------------------------------------
    def drafts(self) -> dict:
        try:
            return json.loads((self.store.data / "file-drafts.json").read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    def set_draft(self, name, text=None, base=None):
        with self.store.lock:
            drafts = self.drafts()
            if text is None:
                if drafts.pop(name, None) is None:
                    return
            else:
                drafts[name] = {"text": text, "base": base}
            self.store.replace_private("file-drafts.json", json.dumps(drafts, ensure_ascii=False))

    def conflicts(self) -> list[str]:
        """Drafts whose file changed on disk after the draft was started."""
        out = []
        for name, d in self.drafts().items():
            path = self.store.path(name)
            if (digest(path.read_bytes()) if path.exists() else None) != d["base"]:
                out.append(name)
        return out

    def publish(self):
        for name, d in self.drafts().items():
            path = self.store.path(name)
            self.store.write(name, d["text"], digest(path.read_bytes()) if path.exists() else None, "save")
            self.set_draft(name)

    def fingerprint(self, config) -> str:
        """Identifies exactly what a test covered, so an old result isn't shown for new settings."""
        files = {}
        for block in self._blocks(config):
            for name in self._files_of(block):
                files[name] = self._text(name)
        return digest(json.dumps([config, files], sort_keys=True, ensure_ascii=False).encode())

    # ---- building a test copy -------------------------------------------
    @staticmethod
    def _blocks(config):
        for lib in (config.get("libraries") or {}).values():
            if isinstance(lib, dict):
                for key in BLOCKS:
                    yield from (b for b in lib.get(key) or [] if isinstance(b, dict))
        yield from (b for b in config.get("playlist_files") or [] if isinstance(b, dict))

    def _text(self, name):
        draft = self.drafts().get(name)
        if draft:
            return draft["text"]
        try:
            return self.store.path(name).read_text("utf-8-sig")
        except (OSError, StoreError, UnicodeDecodeError):
            return None

    def _files_of(self, block) -> list[str]:
        name = local(block.get("file"))
        if name:
            return [name]
        folder = local(block.get("folder"))
        if folder is None:
            return []
        names = {*self.store.yaml_files(), *self.drafts()}
        return sorted(n for n in names if n.startswith(folder + "/") and "/" not in n[len(folder) + 1:])

    def _stage_file(self, name, strip) -> str:
        text = self._text(name)
        if text is None:
            raise StoreError(f"The setup uses {name}, but it isn't in the config folder.", status=409)
        if strip:
            text = edit("", without_outside(plain(parse(text)[0])))
        else:
            parse(text)
        target = self.root / "files" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        self.store.replace(target, text.encode())
        return f"{self.mounted_at}/{FOLDER}/files/{name}"

    def _stage_blocks(self, blocks, strip):
        out = []
        for block in blocks:
            if not isinstance(block, dict):
                out.append(block)
                continue
            names = self._files_of(block)
            if not names:
                out.append(block)
            for name in names:
                rest = {k: v for k, v in block.items() if k not in ("file", "folder")}
                out.append({"file": self._stage_file(name, strip), **rest})
        return out

    def build(self, kind, config, source=None, target=None) -> dict:
        config = copy.deepcopy(config)
        if kind == "trial":
            config = self._trial(config, source, target)
        with self.store.lock:
            self.root.mkdir(exist_ok=True)
            # Poster backups must survive between trials, or overlays could no longer be taken off.
            shutil.rmtree(self.root / "files", ignore_errors=True)
            shutil.rmtree(self.root / "logs", ignore_errors=True)
            for lib in (config.get("libraries") or {}).values():
                for key in BLOCKS:
                    if isinstance(lib, dict) and isinstance(lib.get(key), list):
                        lib[key] = self._stage_blocks(lib[key], kind == "trial")
            if isinstance(config.get("playlist_files"), list):
                config["playlist_files"] = self._stage_blocks(config["playlist_files"], False)
            self.store.replace(self.root / "config.yml", edit("# A test copy made by Collectarr. Changes here are overwritten.\n", config).encode())
        return config

    @staticmethod
    def _trial(config, source, target):
        libs = config.get("libraries") or {}
        lib = libs.get(source)
        if not isinstance(lib, dict):
            raise StoreError("Pick a library to copy the setup from.")
        if not target:
            raise StoreError("Pick a test library.")
        if target.strip().lower() in production_names(config):
            raise StoreError(f"{target} is one of the libraries in your setup, so it can't be the test library.")
        if lib.get("server") or lib.get("servers"):
            raise StoreError("Trials only work for libraries on your main Plex server.")
        lib = without_outside({k: v for k, v in lib.items() if k in LIBRARY_KEEPS})
        if not any(lib.get(k) for k in BLOCKS):
            raise StoreError(f"{source} has no collections or overlays to try.")
        out = without_outside({k: v for k, v in config.items() if k not in SECTIONS_OUT and k not in ("libraries", "media_servers")})
        for where in (out, lib):
            if isinstance(where.get("plex"), dict):
                where["plex"].update({k: False for k in SERVER_WIDE})
            quiet = {"create_asset_folders": False, "dimensional_asset_rename": False, "download_url_assets": False}
            if where is out or isinstance(where.get("settings"), dict):
                # A test library is small, so a minimum size would hide most collections.
                where["settings"] = {**(where.get("settings") or {}), **quiet, "minimum_items": 1, "save_report": False}
                where["settings"].pop("auto_sort_hubs", None)
        out["libraries"] = {target: lib}
        return out

    def environment(self, kind, target=None) -> dict:
        """Kometa lets environment variables overrule its options, so every one that matters is set here."""
        off = dict.fromkeys(("DELETE_COLLECTIONS", "DELETE_LABELS", "DELETE_COLLECTIONS_LABELS", "TESTS", "COLLECTIONS_ONLY", "METADATA_ONLY",
                             "PLAYLISTS_ONLY", "OPERATIONS_ONLY", "OVERLAYS_ONLY", "PLEX_ONLY", "SILO_ONLY", "EMBY_ONLY", "JELLYFIN_ONLY"), "false")
        blank = dict.fromkeys(("RUN_COLLECTIONS", "RUN_FILES", "RUN_SERVERS", "RESUME", "VALIDATE_FILE", "VALIDATE_DIR", "SCHEMA_PATH"), "")
        check = kind == "check"
        on = {"CONFIG": self.config_path, "RUN": "true", "NO_COUNTDOWN": "true", "READ_ONLY_CONFIG": "true", "NO_MISSING": "true",
              "IGNORE_SCHEDULES": "true", "VALIDATE": str(check).lower(), "VALIDATE_SCHEMA": str(check).lower(), "VALIDATE_LEVEL": "structure",
              "RUN_LIBRARIES": "" if check else target}
        values = {**off, **blank, **on}
        # PMM_ is the prefix from before Kometa was renamed; it still counts when the new name is empty.
        return {**{f"KOMETA_{k}": v for k, v in values.items()}, **{f"PMM_{k}": v for k, v in values.items()}}

    def command(self, container, kind) -> str:
        flags = "--validate --validate-schema" if kind == "check" else "--run --ignore-schedules --no-missing --read-only-config"
        return (f"docker exec -it -e KOMETA_CONFIG={self.config_path} -e KOMETA_VALIDATE={str(kind == 'check').lower()} "
                f"{container or 'kometa'} /.venv/bin/python3 kometa.py {flags}")

    # ---- results --------------------------------------------------------
    def record(self) -> dict:
        try:
            return json.loads((self.store.data / "tests.json").read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    def _save(self, record):
        self.store.replace_private("tests.json", json.dumps(record, ensure_ascii=False))

    def begin(self, kind, config, source=None, target=None):
        mark = self.fingerprint(config)
        self.build(kind, config, source, target)
        record = self.record()
        record.pop("current", None)
        record["current"] = {"kind": kind, "source": source, "target": target, "fingerprint": mark, "started": time.time()}
        self._save(record)

    def cancel(self):
        record = self.record()
        record.pop("current", None)
        self._save(record)

    def settle(self, running: bool | None, exit_code=None):
        """Turn the log into a result once the run is over. running is None when we can't see the container."""
        with self.store.lock:
            record = self.record()
            now = record.get("current")
            if not now or running:
                return record
            path = self.root / "logs" / "meta.log"
            text = path.read_text("utf-8", "replace") if path.is_file() else ""
            over = re.search(r"Finished .*(Run|Validation)", text) or "[CRITICAL]" in text
            if running is None and not over:
                return record
            found = problems_in(text)
            passed = re.search(r"Result:\s*PASSED", text) if now["kind"] == "check" else re.search(r"Finished .*Run", text)
            critical = any(p["level"] == "critical" for p in found)
            ok = bool(passed) and not critical and exit_code in (None, 0) and not (now["kind"] == "check" and any(p["level"] == "error" for p in found))
            reason = None
            if not text:
                reason = ("This Kometa version has no check feature. Update Kometa to 3.0 or later." if exit_code == 64
                          else "Kometa stopped before it wrote a log. Check the container's own log.")
            elif not passed and not found:
                reason = "Kometa stopped before it finished. The log shows how far it got."
            result = {**now, "ok": ok, "finished": time.time(), "problems": found[:60], "count": len(found), "reason": reason}
            record.pop("current")
            record[now["kind"]] = result
            self._save(record)
            return record


def problems_in(log: str) -> list[dict]:
    out, seen = [], set()
    lines = log.splitlines()
    # A validation report lists its errors as plain lines between two headings.
    m = re.search(r"Errors \(\d+\):(.*?)(Warnings \(\d+\):|={20})", log, re.S)
    if m:
        for raw in m[1].splitlines():
            text = clean(raw)
            if text and text not in seen:
                seen.add(text)
                out.append({"level": "error", "message": text})
    for raw in lines:
        m = re.search(r"\[(ERROR|CRITICAL)\]\s*\|?(.*)", raw)
        text = clean(m[2]) if m else ""
        if not text or text in seen or re.match(r"(Errors \(|Result:|Traceback)", text):
            continue
        seen.add(text)
        out.append({"level": m[1].lower(), "message": text})
    return out


def clean(line: str) -> str:
    line = re.sub(r"^\[[\d\-: ,]+\]\s*\[[^\]]*\]\s*\[\w+\]\s*", "", line.strip())
    return line.strip("| \t").strip("= ").strip()
