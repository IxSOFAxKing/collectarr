"""Connection checks. Each returns {"ok": bool, "message": str, ...details}."""
from __future__ import annotations

from urllib.parse import quote, urlsplit

import requests

TIMEOUT = 12
PRODUCT = "Collectarr for Kometa"


class CheckFailed(Exception):
    pass


def base_url(value, name):
    value = (value or "").strip().rstrip("/")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise CheckFailed(f"Enter the full {name} address, starting with http:// or https://.")
    return value


def need(value, message):
    value = str(value or "").strip()
    if not value:
        raise CheckFailed(message)
    return value


def call(name, url, *, bad_key="", method="GET", raw=False, **kw):
    """One request, with failures explained in terms of what to fix."""
    host = urlsplit(url).hostname or ""
    try:
        r = requests.request(method, url, timeout=TIMEOUT, **kw)
    except requests.exceptions.SSLError:
        raise CheckFailed(f"{name} answered, but its security certificate isn't trusted. Use its http:// address, or turn off "
                          "certificate checking for it.") from None
    except requests.exceptions.ConnectTimeout:
        raise CheckFailed(f"No answer from {host}. Check the address and that this machine can reach it.") from None
    except requests.exceptions.ConnectionError:
        hint = (" Inside Docker, localhost means this container, so use the server's network address instead."
                if host in ("localhost", "127.0.0.1", "::1") else " Check the address and port, and that it's running.")
        raise CheckFailed(f"Couldn't connect to {name} at {host}.{hint}") from None
    except requests.exceptions.RequestException:
        raise CheckFailed(f"The request to {name} failed. Check the address.") from None
    if r.status_code in (401, 403):
        raise CheckFailed(bad_key or f"{name} rejected the key. Copy it again and check for missing characters.")
    if r.status_code == 404:
        raise CheckFailed(f"Something answered at {host}, but it doesn't look like {name}. Check the address, port and any base path.")
    if r.status_code == 429:
        raise CheckFailed(f"{name} says there have been too many requests. Wait a few minutes and test again.")
    if r.status_code >= 400:
        raise CheckFailed(f"{name} returned an error (HTTP {r.status_code}).")
    if raw:
        return r
    try:
        return r.json()
    except ValueError:
        raise CheckFailed(f"Something answered at {host}, but it doesn't look like {name}. Check the address and port.") from None


def plex(c):
    url = base_url(c.get("url"), "Plex")
    if urlsplit(url).hostname == "app.plex.tv":
        raise CheckFailed("app.plex.tv is the web player. Enter your own server's address, such as http://192.168.1.20:32400.")
    token = need(c.get("token"), "Enter a Plex token, or sign in with Plex to fill it in.")
    kw = {"headers": {"X-Plex-Token": token, "Accept": "application/json"}, "verify": c.get("verify_ssl") is not False,
          "bad_key": "Plex rejected the token. It has to belong to the account that owns the server."}
    info = call("Plex", url + "/", **kw).get("MediaContainer", {})
    sections = call("Plex", url + "/library/sections", **kw).get("MediaContainer", {}).get("Directory", [])
    kinds = {"movie": "movie", "show": "show", "artist": "music"}
    libs = [{"name": s["title"], "type": kinds[s["type"]]} for s in sections if s.get("type") in kinds]
    name = info.get("friendlyName", "Plex")
    count = f"{len(libs)} librar{'y' if len(libs) == 1 else 'ies'}"
    return {"message": f"Connected to {name}. Found {count}.", "server": name, "version": info.get("version", ""), "libraries": libs}


def tmdb(c):
    key = need(c.get("apikey"), "Enter a TMDb API key.")
    if len(key) > 60:
        raise CheckFailed("That looks like the long read access token. Kometa needs the shorter one, labelled API Key.")
    call("TMDb", "https://api.themoviedb.org/3/configuration", params={"api_key": key})
    return {"message": "TMDb accepted the key."}


def arr(name):
    def check(c):
        url = base_url(c.get("url"), name)
        head = {"X-Api-Key": need(c.get("token"), f"Enter the {name} API key. It's under Settings, General in {name}.")}
        info = call(name, url + "/api/v3/system/status", headers=head)
        if info.get("appName") not in (None, name):
            raise CheckFailed(f"That address is {info['appName']}, not {name}.")
        profiles = call(name, url + "/api/v3/qualityprofile", headers=head)
        roots = call(name, url + "/api/v3/rootfolder", headers=head)
        return {"message": f"Connected to {name} {info.get('version', '')}.".replace(" .", "."),
                "choices": {"quality_profile": [p["name"] for p in profiles], "root_folder_path": [r["path"] for r in roots]}}
    return check


def tautulli(c):
    url = base_url(c.get("url"), "Tautulli")
    key = need(c.get("apikey"), "Enter the Tautulli API key. It's under Settings, Web Interface in Tautulli.")
    r = call("Tautulli", url + "/api/v2", params={"apikey": key, "cmd": "get_server_info"},
             bad_key="Tautulli rejected the API key.").get("response", {})
    if r.get("result") != "success":
        raise CheckFailed("Tautulli rejected the API key.")
    return {"message": f"Connected to Tautulli, watching {(r.get('data') or {}).get('pms_name', 'Plex')}."}


def seerr(c):
    url = base_url(c.get("url"), "Seerr")
    call("Seerr", url + "/api/v1/settings/main", headers={"X-Api-Key": need(c.get("apikey"), "Enter the Seerr API key.")})
    return {"message": "Connected to Seerr."}


def omdb(c):
    r = call("OMDb", "https://www.omdbapi.com/", params={"apikey": need(c.get("apikey"), "Enter an OMDb API key."), "i": "tt0111161"})
    if r.get("Response") == "False":
        raise CheckFailed(f"OMDb said: {r.get('Error', 'the key was rejected')}")
    return {"message": "OMDb accepted the key."}


def mdblist(c):
    r = call("MDBList", "https://api.mdblist.com/user", params={"apikey": need(c.get("apikey"), "Enter an MDBList API key.")})
    limit = r.get("api_requests")
    return {"message": "MDBList accepted the key." + (f" Your daily limit is {limit:,} requests." if isinstance(limit, int) else "")}


def github(c):
    head = {"Authorization": "Bearer " + need(c.get("token"), "Enter a GitHub token.")}
    call("GitHub", "https://api.github.com/rate_limit", headers=head)
    return {"message": "GitHub accepted the token."}


def gotify(c):
    call("Gotify", base_url(c.get("url"), "Gotify") + "/version")
    return {"message": "Gotify is reachable. The token is only checked when Kometa sends a message."}


CHECKS = {"plex": plex, "tmdb": tmdb, "radarr": arr("Radarr"), "sonarr": arr("Sonarr"), "tautulli": tautulli, "seerr": seerr,
          "omdb": omdb, "mdblist": mdblist, "github": github, "gotify": gotify}


def check(service, settings):
    try:
        return {"ok": True, **CHECKS[service](settings)}
    except CheckFailed as e:
        return {"ok": False, "message": str(e)}
    except (KeyError, TypeError, AttributeError):
        return {"ok": False, "message": "It answered with something unexpected. Check that the address points at the right app."}


# ---- Sign in with Plex -----------------------------------------------------
PLEX_TV = "https://plex.tv/api/v2"


def plex_headers(client_id, token=None):
    head = {"Accept": "application/json", "X-Plex-Product": PRODUCT, "X-Plex-Client-Identifier": client_id}
    if token:
        head["X-Plex-Token"] = token
    return head


def pin_start(client_id):
    pin = call("Plex", PLEX_TV + "/pins", method="POST", data={"strong": "true"}, headers=plex_headers(client_id))
    link = (f"https://app.plex.tv/auth#?clientID={quote(client_id)}&code={quote(pin['code'])}"
            f"&context%5Bdevice%5D%5Bproduct%5D={quote(PRODUCT)}")
    return pin["id"], link


def pin_token(client_id, pin_id):
    return call("Plex", f"{PLEX_TV}/pins/{int(pin_id)}", headers=plex_headers(client_id)).get("authToken")


def plex_servers(client_id, token):
    out = []
    found = call("Plex", PLEX_TV + "/resources", params={"includeHttps": 1, "includeRelay": 0}, headers=plex_headers(client_id, token))
    for r in found:
        if "server" not in r.get("provides", "") or not r.get("owned"):
            continue
        urls = []
        for conn in sorted(r.get("connections", []), key=lambda x: not x.get("local")):
            if conn.get("local"):
                urls.append(f"http://{conn['address']}:{conn['port']}")
            urls.append(conn["uri"])
        out.append({"name": r["name"], "token": r.get("accessToken") or token, "urls": list(dict.fromkeys(urls))})
    return out
