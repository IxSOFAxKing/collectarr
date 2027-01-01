"""Plain-language problems found in a config or file before it is saved."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from jsonschema import Draft7Validator

DATA = Path(__file__).parent / "data"
KINDS = {"collections": "collection", "dynamic_collections": "collection", "overlays": "overlay", "queues": "overlay",
         "metadata": "metadata", "playlists": "playlist", "music_playlists": "playlist"}


@lru_cache
def catalog():
    return json.loads((DATA / "catalog.json").read_text("utf-8"))


@lru_cache
def validator(name):
    return Draft7Validator(json.loads((DATA / "schemas" / f"{name}.json").read_text("utf-8")))


def kind_of(name, data):
    if name == "config.yml" or ("libraries" in data and "settings" in data) or ("libraries" in data and "tmdb" in data):
        return "config"
    for key, kind in KINDS.items():
        if key in data:
            return kind
    return "template" if set(data) & {"templates", "external_templates"} else None


def deepest(err):
    """For either/or rules, follow the branch that got furthest."""
    while err.context:
        best = max(err.context, key=lambda e: (len(e.absolute_path), e.validator not in ("type", "required", "const"),
                                               e.validator != "additionalProperties"))
        if len(best.absolute_path) <= len(err.absolute_path) and best.validator in ("type", "required", "const") and len(err.context) > 3:
            break
        err = best
    return err


def show(value):
    text = json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else f"“{value}”"
    return text if len(text) < 60 else text[:57] + "…"


def phrase(err):
    v, want = err.validator, err.validator_value
    if err.instance is None:
        return "This is empty. Fill it in or remove it."
    types = {"string": "text", "integer": "a whole number", "number": "a number", "boolean": "on or off", "array": "a list",
             "object": "a group of settings", "null": "empty"}
    if v == "additionalProperties" and isinstance(err.instance, dict):
        known = err.schema.get("properties", {})
        extra = [k for k in err.instance if k not in known]
        return f"Kometa doesn't have a setting called {', '.join(extra[:4])} here."
    if v == "enum":
        opts = [str(x) for x in want if x not in (None, "")]
        return f"{show(err.instance)} isn't one of the choices" + (f": {', '.join(opts)}." if len(opts) <= 8 else ".")
    if v == "type":
        names = [types.get(t, t) for t in (want if isinstance(want, list) else [want])]
        return f"This should be {' or '.join(names)}, not {show(err.instance)}."
    if v == "required":
        return f"{', '.join(k for k in want if k not in err.instance)} is missing."
    if v in ("minimum", "exclusiveMinimum"):
        return f"This has to be at least {want}."
    if v in ("maximum", "exclusiveMaximum"):
        return f"This can be at most {want}."
    if v == "pattern":
        return f"{show(err.instance)} isn't in the format Kometa expects."
    return f"{show(err.instance)} doesn't match what Kometa expects here."


def schema_problems(kind, data):
    out, seen = [], set()
    for err in validator(kind).iter_errors(data):
        err = deepest(err)
        item = {"level": "warning", "path": [str(p) for p in err.absolute_path], "message": phrase(err)}
        key = (tuple(item["path"]), item["message"])
        if key not in seen:
            seen.add(key)
            out.append(item)
    return sorted(out, key=lambda x: x["path"])[:60]


def config_problems(cfg, store):
    out = []

    def add(level, path, message, step=None):
        out.append({"level": level, "path": path, "message": message, "step": step})

    plex, servers = cfg.get("plex") or {}, cfg.get("media_servers") or {}
    libs = cfg.get("libraries") or {}
    if not servers or any(not (isinstance(v, dict) and (v.get("server") or v.get("servers"))) for v in libs.values()):
        if not plex.get("url") or not plex.get("token"):
            add("error", ["plex"], "Kometa needs your Plex address and token.", "plex")
    if not (cfg.get("tmdb") or {}).get("apikey"):
        add("error", ["tmdb", "apikey"], "Kometa needs a TMDb API key.", "tmdb")
    if not libs:
        add("error", ["libraries"], "Pick at least one library.", "libraries")

    cat = catalog()
    by_id = {c["id"]: c for c in cat["collections"]}
    overlays = {o["id"]: o for o in cat["overlays"]}
    names = {"mdblist": "MDBList", "omdb": "OMDb", "tautulli": "Tautulli", "tracearr": "Tracearr", "mal": "MyAnimeList"}

    def has(service, lib):
        for source in (cfg.get(service), lib.get(service)):
            if isinstance(source, dict) and any(source.get(k) for k in ("apikey", "token", "client_id")):
                return True
        return False

    for name, lib in libs.items():
        lib = lib if isinstance(lib, dict) else {}
        blocks = [(k, b) for k in ("collection_files", "overlay_files", "metadata_files") for b in (lib.get(k) or []) if isinstance(b, dict)]
        if not blocks and not lib.get("operations"):
            add("warning", ["libraries", name], f"{name} has nothing turned on, so Kometa will skip it.", "collections")
        for where, block in blocks:
            id_ = block.get("default")
            entry = (by_id if where == "collection_files" else overlays).get(id_)
            service = entry and entry.get("needs")
            if service and not has(service, lib):
                add("error", ["libraries", name, where], f"{entry['title']} in {name} needs {names[service]}. Add it under Services.", "services")
            tv = block.get("template_variables") or {}
            if id_ == "ratings":
                used = [str(tv.get(f"rating{i}") or "") for i in (1, 2, 3)]
                if not any(used):
                    add("error", ["libraries", name, where], f"The Ratings overlay in {name} has no rating picked, so nothing would show.", "overlays")
                for prefix in ("mdb", "omdb", "mal"):
                    if any(u == prefix or u.startswith(prefix + "_") for u in used):
                        service = {"mdb": "mdblist"}.get(prefix, prefix)
                        if not has(service, lib):
                            add("error", ["libraries", name, where], f"A rating picked for {name} comes from {names[service]}. Add it under Services.", "services")
            missing_file(store, block.get("file"), ["libraries", name, where], add)
    for block in cfg.get("playlist_files") or []:
        if isinstance(block, dict):
            missing_file(store, block.get("file"), ["playlist_files"], add)
            wanted = (block.get("template_variables") or {}).get("libraries")
            wanted = [x.strip() for x in wanted.split(",")] if isinstance(wanted, str) else (wanted or [])
            if block.get("default") == "playlist":
                for lib in wanted or ["Movies", "TV Shows"]:
                    if lib not in libs:
                        add("error", ["playlist_files"], f"Playlists look in a library called {lib}, which isn't set up here.", "playlists")
    return out


def missing_file(store, ref, path, add):
    """config/x.yml in a config means x.yml in the shared config folder."""
    if isinstance(ref, str) and ref.lstrip("/").startswith("config/") and "<<" not in ref:
        name = ref.lstrip("/")[7:]
        if not (store.root / name).exists():
            add("error", path, f"{ref} is listed here, but there's no {name} in the config folder.", "files")
