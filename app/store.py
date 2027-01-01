"""Reading, editing and writing Kometa's YAML files without losing anything.

Three rules hold everywhere in this file:
  * comments, quoting and unknown keys survive an edit;
  * tokens never leave the server: the browser sees "hidden-…" stand-ins;
  * nothing is overwritten without a backup, or if it changed underneath us.
"""
from __future__ import annotations

import datetime as dt
import difflib
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import threading
from pathlib import Path

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq
from ruamel.yaml.error import YAMLError
from ruamel.yaml.scalarstring import LiteralScalarString

SECRET_KEYS = {"token", "apikey", "api_key", "password", "client_secret", "access_token", "refresh_token",
               "user_token", "authorization_code", "pin"}
SECRET_URL = re.compile(r"https?://\S*(discord(app)?\.com/api/webhooks|hooks\.slack\.com|/webhook)\S*", re.I)
MAYBE_SECRET = re.compile(r"(%s)[\"']?\s*:|webhook|hooks\.slack" % "|".join(sorted(SECRET_KEYS)), re.I)
HIDDEN = re.compile(r"hidden-[0-9a-f]{20}")
SKIP_DIRS = {"logs", "assets", "cache", "overlays", ".collectarr", "node_modules", "__pycache__"}
KEEP_BACKUPS = 40


class StoreError(Exception):
    """Something the person can act on. The message is shown as is."""

    def __init__(self, message, status=400, **extra):
        super().__init__(message)
        self.status, self.extra = status, extra


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:24]


def key_str(key) -> str:
    if isinstance(key, bool):
        return "true" if key else "false"
    return "" if key is None else str(key)


def plain(node):
    """ruamel's tree as ordinary JSON-friendly values."""
    if isinstance(node, dict):
        return {key_str(k): plain(v) for k, v in node.items()}
    if isinstance(node, (list, tuple, set)):
        return [plain(v) for v in node]
    if node is None or isinstance(node, bool):
        return node
    if isinstance(node, int):
        return int(node)
    if isinstance(node, float):
        return float(node)
    if isinstance(node, dt.datetime):
        return node.isoformat(sep=" ")
    return str(node)


def same(a, b) -> bool:
    """Equality that keeps true and 1 (and 1 and 1.0) apart."""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(a, float) or isinstance(b, float):
        num = (int, float)
        return isinstance(a, num) and isinstance(b, num) and not isinstance(a, bool) and not isinstance(b, bool) and a == b
    return type(a) is type(b) and a == b


def fresh(value):
    """A new value, ready to be put into a ruamel tree."""
    if isinstance(value, dict):
        out = CommentedMap()
        for k, v in value.items():
            out[new_key(k)] = fresh(v)
        return out
    if isinstance(value, list):
        out = CommentedSeq()
        for v in value:
            out.append(fresh(v))
        return out
    if isinstance(value, str) and "\n" in value:
        return LiteralScalarString(value)
    return value


def new_key(key: str):
    return int(key) if re.fullmatch(r"0|[1-9]\d{0,15}", key) else key


def merge(node, new):
    """Return node changed to equal `new`, touching only what differs."""
    if same(plain(node), new):
        return node
    if isinstance(node, CommentedMap) and isinstance(new, dict):
        names = {key_str(k): k for k in node}
        for name, key in names.items():
            if name not in new:
                try:
                    del node[key]
                except KeyError:  # came from a YAML merge key; caught by the check after dumping
                    pass
        for name, value in new.items():
            if name in names:
                key = names[name]
                merged = merge(node[key], value)
                if merged is not node[key]:
                    node[key] = merged
            else:
                node[new_key(name)] = fresh(value)
        return node
    if isinstance(node, CommentedSeq) and isinstance(new, list):
        old = [json.dumps(plain(v), sort_keys=True) for v in node]
        want = [json.dumps(v, sort_keys=True) for v in new]
        ops = difflib.SequenceMatcher(a=old, b=want, autojunk=False).get_opcodes()
        for op, a0, a1, b0, b1 in reversed(ops):
            if op == "equal":
                continue
            shared = min(a1 - a0, b1 - b0)
            for i in range(a1 - 1, a0 + shared - 1, -1):
                del node[i]
            for off, i in enumerate(range(b0 + shared, b1)):
                node.insert(a0 + shared + off, fresh(new[i]))
            for i in range(shared):
                node[a0 + i] = merge(node[a0 + i], new[b0 + i])
        return node
    return fresh(new)


def style(text: str) -> tuple[int, int]:
    """(spaces per level, spaces before a list dash), going by the first example of each in the file."""
    mapping = offset = None
    parent = None  # indentation of the last line that ended in a bare "key:"
    for line in text.splitlines():
        body = line.strip()
        if not body or body.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if parent is not None:
            if body.startswith("- "):
                offset = indent - parent if offset is None else offset
            elif indent > parent and mapping is None:
                mapping = indent - parent
        parent = indent if re.search(r"^[^-].*:\s*(#.*)?$", body) else None
        if mapping is not None and offset is not None:
            break
    return min(mapping or 2, 8), min(max(offset or 0, 0), 8)


def parse(text: str):
    """Text to (tree, yaml) with the file's own indentation kept."""
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 100000
    mapping, offset = style(text)
    yaml.indent(mapping=mapping, sequence=offset + 2, offset=offset)
    try:
        data = yaml.load(text)
    except YAMLError as e:
        raise StoreError(explain_yaml_error(e), kind="syntax") from None
    except Exception as e:  # ruamel raises plain errors on a few malformed inputs
        raise StoreError(f"This file could not be read as YAML: {e}", kind="syntax") from None
    if data is None:
        data = CommentedMap()
    if not isinstance(data, CommentedMap):
        raise StoreError("This file does not hold named settings at the top level, so it is not a Kometa file.", kind="syntax")
    return data, yaml


def explain_yaml_error(e) -> str:
    mark = getattr(e, "problem_mark", None)
    where = f"Line {mark.line + 1}: " if mark else ""
    problem = (getattr(e, "problem", None) or str(e)).strip()
    if "\\t" in problem:
        problem = "there is a tab here. YAML only allows spaces."
    elif "duplicate key" in problem:
        problem = problem.split("\n")[0].split(" with value")[0] + ". Each name can appear only once."
    return where + problem


def dump(data, yaml) -> str:
    buf = io.StringIO()
    yaml.dump(data, buf)
    return buf.getvalue()


def edit(text: str, new: dict) -> str:
    """Apply `new` to `text`, then prove the result reads back as `new`."""
    data, yaml = parse(text)
    if same(plain(data), new):
        return text
    if data:
        out = dump(merge(data, new), yaml)
    else:  # empty or comments only: keep the comments, add the content
        head = text if not text or text.endswith("\n") else text + "\n"
        out = head + dump(fresh(new), yaml)
    back, _ = parse(out)
    if not same(plain(back), new):
        raise StoreError("This file uses YAML shortcuts (anchors or merge keys) that the form can't change safely. "
                         "Use the Text view for this edit.", status=422, kind="anchors")
    return out


class Store:
    def __init__(self, config_dir, data_dir=None):
        self.root = Path(config_dir).resolve()
        self.data = Path(data_dir).resolve() if data_dir else self.root / ".collectarr"
        old = self.root / ".perihelion"  # this app's first name
        if not data_dir and old.is_dir() and not self.data.exists():
            try:
                old.rename(self.data)
            except OSError:
                pass
        self.lock = threading.RLock()
        self._key = None
        self._seen = {}  # file name -> (stamp, secrets), so the folder isn't re-read on every request

    # ---- private folder -------------------------------------------------
    def private(self, *parts) -> Path:
        self.data.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = self.data.joinpath(*parts)
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        return path

    def key(self) -> bytes:
        if self._key is None:
            path = self.private("key")
            if not path.exists():
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "wb") as fh:
                    fh.write(secrets.token_bytes(32))
            self._key = path.read_bytes()
        return self._key

    # ---- secrets --------------------------------------------------------
    def stand_in(self, value: str) -> str:
        return "hidden-" + hmac.new(self.key(), value.encode(), "sha256").hexdigest()[:20]

    @staticmethod
    def find_secrets(node, key="", out=None) -> set:
        out = set() if out is None else out
        if isinstance(node, dict):
            for k, v in node.items():
                Store.find_secrets(v, key_str(k), out)
        elif isinstance(node, list):
            for v in node:
                Store.find_secrets(v, key, out)
        elif node is not None and not isinstance(node, bool):
            value = str(node)
            if value and "<<" not in value and not HIDDEN.fullmatch(value) and (
                    key.lower() in SECRET_KEYS or SECRET_URL.fullmatch(value)):
                out.add(value)
        return out

    @staticmethod
    def secrets_in(text: str) -> set:
        if not MAYBE_SECRET.search(text):
            return set()
        try:
            return Store.find_secrets(plain(parse(text)[0]))
        except StoreError:  # broken YAML still mustn't show its tokens
            loose = re.findall(r"(\w+)[\"']?\s*:[ \t]*([^\s#]+)", text)
            return Store.find_secrets([{k: v.strip("\"'")} for k, v in loose]) | {m[0] for m in SECRET_URL.finditer(text)}

    def known_secrets(self) -> set:
        found = set()
        draft = self.read_draft()
        if draft:
            self.find_secrets(draft["config"], out=found)
        try:
            for d in json.loads((self.data / "file-drafts.json").read_text("utf-8")).values():
                found |= self.secrets_in(d["text"])
        except (OSError, ValueError):
            pass
        for name in self.yaml_files():
            try:
                path = self.path(name)
                stat = path.stat()
                stamp = (stat.st_mtime_ns, stat.st_size)
                if self._seen.get(name, (None,))[0] != stamp:
                    text = path.read_text("utf-8")
                    here = self.secrets_in(text)
                    self._seen[name] = (stamp, here)
                found |= self._seen[name][1]
            except (StoreError, OSError, UnicodeDecodeError):
                continue
        return found

    def hide(self, node, key=""):
        if isinstance(node, dict):
            return {k: self.hide(v, k) for k, v in node.items()}
        if isinstance(node, list):
            return [self.hide(v, key) for v in node]
        if node is not None and not isinstance(node, bool) and self.find_secrets(node, key):
            return self.stand_in(str(node))
        return node

    def hide_text(self, text: str, extra=()) -> str:
        for value in sorted({*self.known_secrets(), *extra}, key=len, reverse=True):
            if len(value) >= 6:
                text = text.replace(value, self.stand_in(value))
        return text

    def reveal(self, node):
        """Swap stand-ins back for the real values, in data or in text."""
        lookup = None

        def swap(m):
            nonlocal lookup
            if lookup is None:
                lookup = {self.stand_in(v): v for v in self.known_secrets()}
            if m[0] not in lookup:
                raise StoreError("A saved token is no longer on file. Type it in again, then save.", status=409, kind="secret")
            return lookup[m[0]]

        def walk(x):
            if isinstance(x, dict):
                return {k: walk(v) for k, v in x.items()}
            if isinstance(x, list):
                return [walk(v) for v in x]
            return HIDDEN.sub(swap, x) if isinstance(x, str) else x
        return walk(node)

    # ---- files ----------------------------------------------------------
    def path(self, name: str, must_exist=False) -> Path:
        name = (name or "").strip().replace("\\", "/")
        parts = name.split("/")
        if not name or name.startswith("/") or any(p in ("", ".", "..") or p.startswith(".") for p in parts):
            raise StoreError("That file name isn't allowed. Use a name such as movies.yml or collections/movies.yml.")
        if not name.lower().endswith((".yml", ".yaml")):
            raise StoreError("File names must end in .yml.")
        path = (self.root / name).resolve()
        if not path.is_relative_to(self.root) or path.is_relative_to(self.data):
            raise StoreError("That file is outside Kometa's config folder.")
        if must_exist and not path.is_file():
            raise StoreError(f"{name} isn't in the config folder any more.", status=404)
        return path

    def yaml_files(self) -> list[str]:
        out = []
        for base, dirs, names in os.walk(self.root):
            depth = len(Path(base).relative_to(self.root).parts)
            dirs[:] = [] if depth >= 4 else sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
            out += [str((Path(base) / n).relative_to(self.root)) for n in sorted(names)
                    if n.lower().endswith((".yml", ".yaml")) and not n.startswith(".")]
            if len(out) > 1000:
                break
        return out

    def read(self, name: str) -> tuple[str, str]:
        raw = self.path(name, must_exist=True).read_bytes()
        try:
            return raw.decode("utf-8-sig"), digest(raw)
        except UnicodeDecodeError:
            raise StoreError(f"{name} isn't saved as UTF-8 text, so it can't be opened here.") from None

    def write(self, name: str, text: str, expect: str | None, reason="edit") -> str:
        """expect: the hash the edit was based on, or None for a new file."""
        with self.lock:
            path = self.path(name)
            exists = path.exists()
            if exists and expect is None:
                raise StoreError(f"{name} already exists.", status=409, kind="exists")
            if exists:
                if digest(path.read_bytes()) != expect:
                    raise StoreError(f"{name} changed on disk after you opened it.", status=409, kind="changed")
                self.backup(name, reason)
            elif expect is not None:
                raise StoreError(f"{name} was removed from the config folder after you opened it.", status=409, kind="changed")
            data = text.encode("utf-8")
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                self.replace(path, data)
            except PermissionError:
                raise StoreError("This app isn't allowed to write to the config folder. Run it as the same user as Kometa "
                                 "(see “user” in the compose file).", status=403) from None
            except OSError as e:
                raise StoreError(f"{name} could not be saved: {e.strerror}.", status=500) from None
            return digest(data)

    @staticmethod
    def replace(path: Path, data: bytes):
        stat = path.stat() if path.exists() else path.parent.stat()
        mode = (stat.st_mode & 0o777) if path.exists() else 0o644
        tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp, mode)
            try:
                os.chown(tmp, stat.st_uid, stat.st_gid)
            except OSError:
                pass
            os.replace(tmp, path)
        except OSError:
            tmp.unlink(missing_ok=True)
            if not path.exists() or not os.access(path, os.W_OK):
                raise
            path.write_bytes(data)  # a file mounted on its own can't be swapped, only rewritten

    def delete(self, name: str):
        with self.lock:
            path = self.path(name, must_exist=True)
            if name == "config.yml":
                raise StoreError("config.yml can't be deleted from here.")
            self.backup(name, "delete")
            path.unlink()

    # ---- backups --------------------------------------------------------
    def backup(self, name: str, reason: str):
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        target = self.private("backups", f"{stamp}_{reason}_{name.replace('/', '~')}")
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(self.path(name).read_bytes())
        mine = [b for b in self.backups() if b["file"] == name]
        for old in mine[KEEP_BACKUPS:]:
            self.private("backups", old["id"]).unlink(missing_ok=True)

    def backups(self) -> list[dict]:
        out = []
        for p in sorted(self.private("backups", "x").parent.iterdir(), reverse=True):
            m = re.fullmatch(r"(\d{8}-\d{6}-\d{6})_([a-z]+)_(.+)", p.name)
            if m:
                when = dt.datetime.strptime(m[1], "%Y%m%d-%H%M%S-%f")
                out.append({"id": p.name, "file": m[3].replace("~", "/"), "reason": m[2],
                            "when": when.astimezone().isoformat(timespec="seconds"), "size": p.stat().st_size})
        return out

    def backup_text(self, id_: str) -> tuple[str, str]:
        match = next((b for b in self.backups() if b["id"] == id_), None)
        if not match:
            raise StoreError("That backup is gone.", status=404)
        return match["file"], self.private("backups", id_).read_text("utf-8-sig")

    def restore(self, id_: str) -> str:
        with self.lock:
            name, text = self.backup_text(id_)
            path = self.path(name)
            self.write(name, text, digest(path.read_bytes()) if path.exists() else None, "restore")
            return name

    # ---- draft of config.yml -------------------------------------------
    def read_draft(self):
        try:
            return json.loads((self.data / "draft.json").read_text("utf-8"))
        except (OSError, ValueError):
            return None

    def write_draft(self, config: dict, base: str | None):
        with self.lock:
            self.replace_private("draft.json", json.dumps({"config": config, "base": base}, ensure_ascii=False))

    def drop_draft(self):
        with self.lock:
            (self.data / "draft.json").unlink(missing_ok=True)

    def replace_private(self, name: str, text: str):
        path = self.private(name)
        tmp = path.with_name(f"{name}.{secrets.token_hex(4)}.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
