# Collectarr

A setup screen and file editor for [Kometa](https://kometa.wiki), in its own container next to Kometa. It writes `config.yml` for you and edits your other Kometa files, with forms instead of YAML.

Unofficial. Not made by the Kometa team, and not related to [RiffSphere/Collectarr](https://github.com/RiffSphere/Collectarr), a Radarr script with the same name.

## Install

1. Save [`docker-compose.yml`](docker-compose.yml) on your Docker host, or point Komodo at this repository.
2. Make sure both containers use the same config folder. If you already run Kometa, delete the `kometa` service and point Collectarr's volume at your existing config folder.
3. Run `docker compose up -d`.
4. Open `http://YOUR-SERVER:7272` and create your login. Do this right away: until a login exists, whoever opens the page first can create it.

If you have a `config.yml` already, it's loaded and your comments are kept.

## Update

```
docker compose pull && docker compose up -d
```

Every push to `main` builds a new `latest` image. To run from source instead, clone the repository and use `docker build -t collectarr .`.

## What it does

| Page | Use it for |
| --- | --- |
| Setup steps | Plex sign-in, TMDb, libraries, collections, overlays with a draggable preview, playlists, services, upkeep, test, save |
| Files | Making and editing collection, overlay, playlist and metadata files, as a form or as text |
| All settings | Anything in `config.yml` that the steps leave out, including Jellyfin, Emby and Silo servers |
| Run and log | The latest Kometa log, and an optional Run button |
| Backups | Looking at and restoring earlier versions of any file |

Changes in the setup steps are a draft until you press **Save to Kometa**. Edits in Files can be kept as drafts the same way with **Test first**.

## Testing before you save

The Test step works on a separate copy in `.collectarr-test`, with its own log, cache and poster backups. `config.yml` isn't changed.

- **Check my setup** has Kometa read everything and report mistakes, without touching your libraries. Needs Kometa 3.0 or later.
- **Run trial** builds the real collections and overlays from one library's setup in a *test library* you pick. Make one in Plex first, for example “Kometa Test” with a few titles copied into its own folder. Libraries in your setup can't be picked.

A trial leaves out upkeep jobs, playlists, Radarr, Sonarr, Seerr, notifications and home screen pins, and turns off Plex's server-wide cleanup options. Files linked by web address are used as they are.

With the Docker socket connected both are one click. Without it, the page shows a command to run on the host and picks up the result from the log.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `7272` | Port inside the container |
| `CONFIG_DIR` | `/config` | Kometa's config folder |
| `DATA_DIR` | `CONFIG_DIR/.collectarr` | Drafts, backups and the key that hides tokens |
| `KOMETA_CONFIG_DIR` | `/config` | Where the Kometa container has the config folder mounted |
| `KOMETA_CONTAINER` | none | Kometa's container name. Turns on the Run and Test buttons if the Docker socket is mounted too. |

**The Run and Test buttons** need `/var/run/docker.sock`. Access to that socket amounts to root on the Docker host, so it's off by default. Create your login before you turn it on.

## Login

There's one login, created on first launch. Change the password or sign out from the start page. If you forget it, remove the login and create a new one (your settings stay):

```
docker exec collectarr rm /config/.collectarr/account.json
```

## Safety

- The password is stored only as a salted hash. Ten wrong tries in five minutes pause signing in.
- Tokens and keys are never sent back to the browser. You see `hidden-…` or "Saved" instead.
- Every overwrite or delete makes a backup first (the last 40 per file). Backups contain your tokens, like `config.yml` itself.
- If a file changed on disk since you opened it, you're asked before anything is replaced.
- After each edit the new file is read back and compared with what you asked for before it's saved.
- The page itself is plain HTTP. For access from outside your network, use a VPN or an HTTPS proxy.

## Updating for a new Kometa version

The options come from Kometa's own schemas and docs, currently 3.0.0. To refresh them:

```
pip install pyyaml
git clone --depth 1 https://github.com/Kometa-Team/Kometa.git /tmp/kometa
python3 scripts/build_catalog.py /tmp/kometa
```

## Development

```
pip install -r requirements.txt pytest
CONFIG_DIR=./config python3 -m app.main
KOMETA_REPO=/tmp/kometa python3 -m pytest tests
```


## Credits

`app/data` is derived from [Kometa](https://github.com/Kometa-Team/Kometa) (MIT, © meisnate12); see `app/data/LICENSE-kometa`. The typeface is Schibsted Grotesk (SIL Open Font License, `app/static/font-license.txt`).
