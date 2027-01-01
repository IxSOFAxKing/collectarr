import json
import os
import shutil
from pathlib import Path

import pytest

from app import checks
from app.main import STARTER, create_app
from app.store import StoreError, edit, parse, plain

HEAD = {"X-Collectarr": "1"}
LOGIN = {"user": "adam", "password": "correct horse"}
CONFIG = """\
# my notes
plex:
  url: http://plex:32400   # the server
  token: PLEXTOKEN1234567890
tmdb:
  apikey: 'abcdef0123456789abcdef0123456789'
libraries:
  Movies:
    collection_files:
    - default: basic   # keep me
    - default: imdb
    - file: config/movies.yml
custom_thing: 1
webhooks:
  error: https://discord.com/api/webhooks/123/verysecret
"""


@pytest.fixture
def folder(tmp_path):
    (tmp_path / "config.yml").write_text(CONFIG)
    (tmp_path / "movies.yml").write_text("collections:\n  Best:   # fav\n    tmdb_popular: 20\n    sync_mode: sync\n")
    return tmp_path


@pytest.fixture
def client(folder):
    c = create_app(folder, container="").test_client()
    assert post(c, "/api/account/create", LOGIN).status_code == 200
    return c


def put(c, url, body):
    return c.put(url, json=body, headers=HEAD)


def post(c, url, body):
    return c.post(url, json=body, headers=HEAD)


# ---- editing keeps what it should -------------------------------------------
def test_unchanged_is_byte_identical():
    assert edit(CONFIG, plain(parse(CONFIG)[0])) == CONFIG


def test_edit_keeps_comments_and_order():
    data = plain(parse(CONFIG)[0])
    data["libraries"]["Movies"]["collection_files"].insert(1, {"default": "genre"})
    data["plex"]["timeout"] = 60
    out = edit(CONFIG, data)
    for bit in ("# my notes", "# the server", "- default: basic   # keep me", "custom_thing: 1", "apikey: 'abcdef"):
        assert bit in out
    assert plain(parse(out)[0]) == data
    assert out.index("default: genre") < out.index("default: imdb")


def test_list_removal_keeps_neighbours():
    data = plain(parse(CONFIG)[0])
    del data["libraries"]["Movies"]["collection_files"][1]
    out = edit(CONFIG, data)
    assert "# keep me" in out and "imdb" not in out


@pytest.mark.parametrize("text", [
    "a:\n  - 1\n  - 2\n", "a:\n- 1\n- 2\n", "a:\n    b:\n        - x: 1\n          y: 2\n", "collections: {}\n", "", "# only a comment\n",
    "metadata:\n  Film:\n    seasons:\n      1:\n        title: One\n", "a: 2020-01-02\nb: yes\nc: 0123\nd: 1.0\n"])
def test_styles(text):
    data = plain(parse(text)[0])
    data["new"] = {"k": ["x", True, 3, None, "yes", "12", "2020-01-01", "a: b", "# no", "<<x>>", "line\nbreak\n", ""]}
    assert plain(parse(edit(text, data))[0]) == data


def test_numeric_keys_stay_numbers():
    text = "metadata:\n  Film:\n    seasons:\n      1:\n        title: One\n"
    data = plain(parse(text)[0])
    data["metadata"]["Film"]["seasons"]["2"] = {"title": "Two"}
    out = edit(text, data)
    assert "\n      2:\n" in out


def test_anchor_edit_refused():
    text = "base: &b\n  x: 1\none:\n  <<: *b\n  y: 2\ntwo: *b\n"
    data = plain(parse(text)[0])
    data["two"]["x"] = 5
    with pytest.raises(StoreError):
        edit(text, data)


def test_kometa_template_round_trip():
    path = Path(os.environ.get("KOMETA_REPO", "/tmp/kometa")) / "config/config.yml.template"
    if not path.exists():
        pytest.skip("no Kometa checkout")
    text = path.read_text()
    data = plain(parse(text)[0])
    data["plex"]["token"] = "x" * 20
    data["libraries"]["Movies"]["overlay_files"].append({"default": "resolution"})
    out = edit(text, data)
    assert plain(parse(out)[0]) == data
    assert out.count("#") == text.count("#")
    before = {" ".join(a.split()) for a in text.splitlines()}  # the template mixes two list indents; edits settle on one
    changed = [a for a in out.splitlines() if " ".join(a.split()) not in before]
    assert len(changed) == 2, changed


# ---- secrets ---------------------------------------------------------------
def test_secrets_never_leave(client):
    for url in ("/api/state", "/api/file?name=config.yml", "/api/files"):
        body = client.get(url).get_data(as_text=True)
        for s in ("PLEXTOKEN", "abcdef0123456789abcdef", "verysecret"):
            assert s not in body, url
    cfg = client.get("/api/state").json["config"]
    cfg["libraries"]["TV"] = {}
    r = post(client, "/api/review", {"config": cfg}).get_data(as_text=True)
    assert "PLEXTOKEN" not in r and "verysecret" not in r


def test_save_puts_secrets_back(client, folder):
    st = client.get("/api/state").json
    st["config"]["plex"]["timeout"] = 90
    assert put(client, "/api/draft", {"config": st["config"], "base": st["base"]}).json["draft"]
    assert post(client, "/api/save", {"config": st["config"], "base": st["base"]}).status_code == 200
    text = (folder / "config.yml").read_text()
    assert "PLEXTOKEN1234567890" in text and "timeout: 90" in text and "hidden-" not in text
    assert client.get("/api/state").json["draft"] is False


def test_secret_moves_with_renamed_library(client, folder):
    st = client.get("/api/state").json
    cfg = st["config"]
    cfg["libraries"]["Movies"]["radarr"] = {"token": "LIBTOKEN99999"}
    put(client, "/api/draft", {"config": cfg, "base": st["base"]})
    cfg = client.get("/api/state").json["config"]
    cfg["libraries"]["Films"] = cfg["libraries"].pop("Movies")
    put(client, "/api/draft", {"config": cfg, "base": st["base"]})
    put(client, "/api/draft", {"config": cfg, "base": st["base"]})
    assert post(client, "/api/save", {"config": cfg, "base": st["base"]}).status_code == 200
    assert "LIBTOKEN99999" in (folder / "config.yml").read_text()


def test_unknown_stand_in_refused(client):
    st = client.get("/api/state").json
    st["config"]["plex"]["token"] = "hidden-" + "0" * 20
    r = post(client, "/api/save", {"config": st["config"], "base": st["base"]})
    assert r.status_code == 409


def test_text_edit_round_trips_secrets(client, folder):
    f = client.get("/api/file?name=config.yml").json
    r = put(client, "/api/file", {"name": "config.yml", "hash": f["hash"], "text": f["text"] + "# end\n"})
    assert r.status_code == 200
    assert (folder / "config.yml").read_text() == CONFIG + "# end\n"


# ---- not clobbering ---------------------------------------------------------
def test_conflict_backup_restore(client, folder):
    st = client.get("/api/state").json
    (folder / "config.yml").write_text(CONFIG + "extra: 1\n")
    body = {"config": st["config"], "base": st["base"]}
    r = post(client, "/api/save", body)
    assert r.status_code == 409 and r.json["kind"] == "changed"
    assert post(client, "/api/save", {**body, "force": True}).status_code == 200
    b = client.get("/api/backups").json["backups"][0]
    assert post(client, f"/api/backups/{b['id']}/restore", {}).status_code == 200
    assert (folder / "config.yml").read_text() == CONFIG + "extra: 1\n"


def test_broken_yaml_is_reported_not_overwritten(client, folder):
    (folder / "config.yml").write_text("plex:\n\turl: x\n\ttoken: 'BROKENTOKEN77'\n")
    st = client.get("/api/state").json
    assert "BROKENTOKEN77" not in client.get("/api/file?name=config.yml").get_data(as_text=True)
    assert "tab" in st["broken"]
    assert put(client, "/api/file", {"name": "movies.yml", "hash": client.get("/api/file?name=movies.yml").json["hash"], "text": "a: [1\n"}).status_code == 400
    assert "Best" in (folder / "movies.yml").read_text()
    assert post(client, "/api/save", {"config": STARTER, "base": st["hash"]}).status_code == 400


@pytest.mark.parametrize("name", ["../x.yml", "/etc/passwd", "a/../../x.yml", ".collectarr/key", "x.txt", "", ".hidden.yml", "..\\x.yml", "link.yml"])
def test_paths_stay_inside(client, folder, tmp_path_factory, name):
    outside = tmp_path_factory.mktemp("out") / "s.yml"
    outside.write_text("a: 1\n")
    (folder / "link.yml").symlink_to(outside)
    assert client.get("/api/file", query_string={"name": name}).status_code in (400, 404)


def test_new_edit_delete_file(client, folder):
    assert post(client, "/api/file", {"name": "sub/mine", "kind": "collection"}).json["name"] == "sub/mine.yml"
    assert post(client, "/api/file", {"name": "sub/mine", "kind": "collection"}).status_code == 409
    f = client.get("/api/file?name=sub/mine.yml").json
    data = {"collections": {"Top": {"tmdb_popular": 20, "sync_mode": "sync"}}}
    r = put(client, "/api/file", {"name": "sub/mine.yml", "hash": f["hash"], "data": data})
    assert r.status_code == 200, r.json
    assert plain(parse((folder / "sub/mine.yml").read_text())[0]) == data
    assert client.delete("/api/file?name=sub/mine.yml", headers=HEAD).status_code == 200
    assert client.delete("/api/file?name=config.yml", headers=HEAD).status_code == 400


# ---- access -----------------------------------------------------------------
def test_first_launch_creates_login(folder):
    app = create_app(folder, container="")
    c, other = app.test_client(), app.test_client()
    for method, url in (("get", "/api/state"), ("get", "/api/file?name=config.yml"), ("post", "/api/run"), ("post", "/api/logout")):
        r = getattr(c, method)(url, headers=HEAD)
        assert r.status_code == 401 and r.json["kind"] == "create", url
    assert c.get("/").status_code == 200 and c.get("/api/health").status_code == 200
    assert post(c, "/api/login", LOGIN).status_code == 401
    assert post(c, "/api/account/create", {"user": "adam", "password": "short"}).status_code == 400
    assert post(c, "/api/account/create", {"user": "  ", "password": "long enough"}).status_code == 400
    assert c.post("/api/account/create", json=LOGIN).status_code == 403
    assert post(c, "/api/account/create", LOGIN).status_code == 200
    assert c.get("/api/state").json["user"] == "adam"
    # only the first one counts
    assert post(other, "/api/account/create", {"user": "eve", "password": "long enough"}).status_code == 409
    assert other.get("/api/state").json["kind"] == "login"
    assert LOGIN["password"] not in (folder / ".collectarr/account.json").read_text()
    assert (folder / ".collectarr/account.json").stat().st_mode & 0o077 == 0


def test_login_change_password_logout(folder):
    app = create_app(folder, container="")
    c, other = app.test_client(), app.test_client()
    post(c, "/api/account/create", LOGIN)
    assert post(other, "/api/login", {**LOGIN, "password": "nope"}).status_code == 401
    assert post(other, "/api/login", {**LOGIN, "user": "eve"}).status_code == 401
    assert post(other, "/api/login", {**LOGIN, "user": "Adam "}).status_code == 200
    assert post(c, "/api/account/password", {"current": "wrong", "password": "brand new one"}).status_code == 403
    assert post(c, "/api/account/password", {"current": LOGIN["password"], "password": "brand new one"}).status_code == 200
    assert c.get("/api/state").status_code == 200
    assert other.get("/api/state").status_code == 401  # signed out by the change
    assert post(other, "/api/login", LOGIN).status_code == 401
    # survives a restart
    again = create_app(folder, container="").test_client()
    assert post(again, "/api/login", {"user": "adam", "password": "brand new one"}).status_code == 200
    assert post(c, "/api/logout", {}).status_code == 200 and c.get("/api/state").status_code == 401


def test_login_limit_and_damage(client, folder):
    for _ in range(10):
        post(client, "/api/login", {"user": "adam", "password": "x"})
    assert post(client, "/api/login", LOGIN).status_code == 429
    (folder / ".collectarr/account.json").write_text("{oops")
    assert client.get("/api/state").status_code == 503
    assert post(client, "/api/account/create", LOGIN).status_code == 503
    (folder / ".collectarr/account.json").unlink()
    assert client.get("/api/state").json["kind"] == "create"


# ---- checks -----------------------------------------------------------------
def test_problems(client):
    st = client.get("/api/state").json
    cfg = json.loads(json.dumps(STARTER))
    msgs = [p["message"] for p in post(client, "/api/review", {"config": cfg}).json["problems"]]
    assert any("Plex address" in m for m in msgs) and any("TMDb" in m for m in msgs)
    cfg = st["config"]
    cfg["settings"] = {"sync_mode": "sideways", "minimum_items": 0}
    cfg["libraries"]["Movies"]["overlay_files"] = [{"default": "ratings", "template_variables": {"rating1": "mdb_tomatoes"}}]
    cfg["libraries"]["Movies"]["collection_files"].append({"file": "config/nope.yml"})
    msgs = " ".join(p["message"] for p in post(client, "/api/review", {"config": cfg}).json["problems"])
    for bit in ("sideways", "at least 1", "MDBList", "nope.yml"):
        assert bit in msgs


def test_starter_matches_schema():
    cfg = json.loads(json.dumps(STARTER))
    cfg["libraries"] = {"Movies": {"collection_files": [{"default": c["id"]} for c in checks.catalog()["collections"]],
                                   "overlay_files": [{"default": o["id"]} for o in checks.catalog()["overlays"]]}}
    assert checks.schema_problems("config", cfg) == []


def test_log_follow(client, folder):
    (folder / "logs").mkdir()
    log = folder / "logs" / "meta.log"
    log.write_text("one PLEXTOKEN1234567890\npart")
    r = client.get("/api/log").json
    assert r["text"].startswith("one hidden-") and "part" not in r["text"]
    log.write_text("one PLEXTOKEN1234567890\npartial done\n")
    assert client.get(f"/api/log?at={r['at']}").json["text"] == "partial done\n"


def test_unwritable(tmp_path):
    shutil.rmtree(tmp_path)
    tmp_path.write_text("not a folder")
    c = create_app(tmp_path, container="").test_client()
    assert c.get("/api/state").status_code == 503


# ---- sign in with Plex, against a stand-in for plex.tv ------------------------
def test_plex_signin(client, monkeypatch):
    from app import services
    seen = {"polls": 0}

    class Reply:
        def __init__(self, body, code=200):
            self.status_code, self.body = code, body

        def json(self):
            return self.body

    def fake(method, url, **kw):
        assert kw["headers"]["X-Plex-Client-Identifier"]
        if method == "POST" and url.endswith("/pins"):
            return Reply({"id": 7, "code": "abc"}, 201)
        if url.endswith("/pins/7"):
            seen["polls"] += 1
            return Reply({"authToken": "ACCOUNT" if seen["polls"] > 1 else None})
        assert url.endswith("/resources") and kw["headers"]["X-Plex-Token"] == "ACCOUNT"
        return Reply([
            {"name": "Mine", "provides": "server", "owned": True, "accessToken": "SERVERTOKEN", "connections": [
                {"address": "1.2.3.4", "port": 32400, "uri": "https://remote", "local": False},
                {"address": "192.168.1.9", "port": 32400, "uri": "https://local", "local": True}]},
            {"name": "Friend", "provides": "server", "owned": False, "connections": []},
            {"name": "Phone", "provides": "player", "owned": True, "connections": []}])

    monkeypatch.setattr(services.requests, "request", fake)
    start = post(client, "/api/plex/signin", {}).json
    assert start["link"].startswith("https://app.plex.tv/auth#?clientID=") and "code=abc" in start["link"]
    assert client.get(f"/api/plex/signin/{start['ticket']}").json == {"done": False}
    assert client.get(f"/api/plex/signin/{start['ticket']}").json["servers"] == [
        {"name": "Mine", "token": "SERVERTOKEN", "urls": ["http://192.168.1.9:32400", "https://local", "https://remote"]}]
    assert client.get(f"/api/plex/signin/{start['ticket']}").status_code == 410


# ---- testing before saving -----------------------------------------------------
TRIAL = {
    "plex": {"url": "http://plex:32400", "token": "T" * 20, "empty_trash": True, "optimize": True},
    "tmdb": {"apikey": "k" * 32}, "settings": {"minimum_items": 5, "create_asset_folders": True},
    "radarr": {"url": "http://r", "token": "R" * 20}, "notifiarr": {"apikey": "N" * 20}, "webhooks": {"error": "notifiarr"},
    "playlist_files": [{"default": "playlist"}],
    "libraries": {
        "Movies": {"operations": {"delete_collections": {"managed": True}}, "radarr": {"add_missing": True}, "schedule": "weekly(sunday)",
                   "plex": {"empty_trash": True}, "metadata_files": [{"folder": "config/edits"}],
                   "collection_files": [{"default": "imdb", "template_variables": {"radarr_add_missing": True, "visible_home": True, "visible_home_popular": True, "use_lowest": False}},
                                        {"file": "config/movies.yml", "schedule": "daily"}]},
        "Shows": {"library_name": "Real Shows", "collection_files": [{"default": "imdb"}]}}}


@pytest.fixture
def staged(folder):
    app = create_app(folder, container="")
    (folder / "movies.yml").write_text("collections:\n  Best:\n    tmdb_popular: 20\n    radarr_add_missing: true\n    server_preroll: x\n    visible_home: true\n")
    (folder / "edits").mkdir()
    (folder / "edits" / "a.yml").write_text("metadata: {}\n")
    return app.staging, folder


def test_trial_touches_only_the_test_library(staged):
    staging, folder = staged
    before = {p: p.read_bytes() for p in folder.glob("*.yml")}
    out = staging.build("trial", TRIAL, "Movies", "Kometa Test")
    assert list(out["libraries"]) == ["Kometa Test"]
    text = (folder / ".collectarr-test/config.yml").read_text() + "".join(p.read_text() for p in (folder / ".collectarr-test/files").rglob("*.yml"))
    for bad in ("radarr", "notifiarr", "webhook", "playlist", "delete_collections", "visible_home", "server_preroll", "schedule: weekly", "true\n    - "):
        assert bad not in text, bad
    lib = out["libraries"]["Kometa Test"]
    assert lib["collection_files"][0]["template_variables"] == {"use_lowest": False}
    assert lib["collection_files"][1]["file"] == "/config/.collectarr-test/files/movies.yml"
    assert lib["metadata_files"][0]["file"].endswith("files/edits/a.yml")
    assert out["plex"]["empty_trash"] is False and lib["plex"]["empty_trash"] is False and out["settings"]["minimum_items"] == 1
    assert before == {p: p.read_bytes() for p in folder.glob("*.yml")}


@pytest.mark.parametrize("target", ["Movies", "movies ", "Real Shows", "Shows", ""])
def test_trial_refuses_production(staged, target):
    with pytest.raises(StoreError):
        staged[0].build("trial", TRIAL, "Movies", target)


def test_trial_keeps_poster_backups(staged):
    staging, folder = staged
    keep = folder / ".collectarr-test/overlays/Kometa Test Original Posters/1.jpg"
    keep.parent.mkdir(parents=True)
    keep.write_text("x")
    staging.build("trial", TRIAL, "Movies", "Kometa Test")
    assert keep.exists()


def test_environment_overrules_container(staged):
    env = staged[0].environment("trial", "Kometa Test")
    for prefix in ("KOMETA_", "PMM_"):
        assert env[prefix + "CONFIG"].endswith(".collectarr-test/config.yml")
        assert env[prefix + "RUN_LIBRARIES"] == "Kometa Test" and env[prefix + "DELETE_COLLECTIONS"] == "false"


def test_start_checks_plex(client, monkeypatch):
    from app import services
    monkeypatch.setattr(services, "check", lambda s, c: {"ok": True, "message": "", "libraries": [
        {"name": "Movies", "type": "movie"}, {"name": "TV Test", "type": "show"}, {"name": "Movie Test", "type": "movie"}]})
    ask = lambda t: post(client, "/api/trial", {"kind": "trial", "source": "Movies", "target": t})
    assert "no library called" in ask("Ghost").json["error"]
    assert "different kinds" in ask("TV Test").json["error"]
    assert "can't be the test library" in ask("Movies").json["error"]
    # A library that's in the saved setup stays off limits even if the draft drops it.
    st = client.get("/api/state").json
    st["config"]["libraries"]["Films"] = st["config"]["libraries"].pop("Movies")
    put(client, "/api/draft", {"config": st["config"], "base": st["base"]})
    r = post(client, "/api/trial", {"kind": "trial", "source": "Films", "target": "Movies"})
    assert "can't be the test library" in r.json["error"]


def test_result_and_freshness(client, folder):
    r = post(client, "/api/trial", {"kind": "check"}).json
    assert r["current"]["kind"] == "check" and "KOMETA_CONFIG=/config/.collectarr-test/config.yml" in r["current"]["command"]
    logs = folder / ".collectarr-test/logs"
    logs.mkdir()
    (logs / "meta.log").write_text("|  Errors (1):   |\n|    bad PLEXTOKEN1234567890 thing   |\n| =========================== |\n|  Result: FAILED |\n| Finished structure Validation |\n")
    got = client.get("/api/trial")
    assert "PLEXTOKEN" not in got.get_data(as_text=True)
    res = got.json["results"]["check"]
    assert res["ok"] is False and res["fresh"] and "thing" in res["problems"][0]["message"]
    post(client, "/api/trial", {"kind": "check"})
    logs.mkdir(exist_ok=True)
    (logs / "meta.log").write_text("|  Result: PASSED |\n| Finished structure Validation |\n")
    st = client.get("/api/state").json
    assert client.get("/api/trial").json["results"]["check"]["ok"]
    assert post(client, "/api/review", {"config": st["config"]}).json["tested"]["check"]["ok"]
    (folder / "movies.yml").write_text("collections: {}\n")
    assert client.get("/api/trial").json["results"]["check"]["fresh"] is False


def test_file_draft_is_tested_then_saved(client, folder):
    f = client.get("/api/file?name=movies.yml").json
    f["data"]["collections"]["New"] = {"tmdb_popular": 5}
    assert put(client, "/api/file/draft", {"name": "movies.yml", "hash": f["hash"], "data": f["data"]}).json["draft"]
    assert "New" not in (folder / "movies.yml").read_text()
    again = client.get("/api/file?name=movies.yml").json
    assert again["draft"] and "New" in again["text"] and "# fav" in again["text"]
    post(client, "/api/trial", {"kind": "check"})
    assert "New" in (folder / ".collectarr-test/files/movies.yml").read_text()
    st = client.get("/api/state").json
    assert post(client, "/api/save", {"config": st["config"], "base": st["base"]}).status_code == 200
    assert "New" in (folder / "movies.yml").read_text() and (folder / "config.yml").read_text() == CONFIG
    assert client.get("/api/trial").json["drafts"] == []


def test_draft_conflict_blocks_save(client, folder):
    f = client.get("/api/file?name=movies.yml").json
    put(client, "/api/file/draft", {"name": "movies.yml", "hash": f["hash"], "text": "collections: {}\n"})
    (folder / "movies.yml").write_text("collections:\n  Other: {}\n")
    st = client.get("/api/state").json
    assert post(client, "/api/save", {"config": st["config"], "base": st["base"]}).status_code == 409
    assert "Other" in (folder / "movies.yml").read_text()


def test_old_data_folder_moves(tmp_path):
    (tmp_path / ".perihelion").mkdir()
    (tmp_path / ".perihelion" / "key").write_bytes(b"k" * 32)
    create_app(tmp_path, container="")
    assert (tmp_path / ".collectarr" / "key").read_bytes() == b"k" * 32
