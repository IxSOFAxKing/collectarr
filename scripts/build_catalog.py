#!/usr/bin/env python3
"""Refresh app/data from a checkout of the Kometa repository.

    git clone --depth 1 https://github.com/Kometa-Team/Kometa.git /tmp/kometa
    python3 scripts/build_catalog.py /tmp/kometa

Reads Kometa's own docs, defaults and JSON schemas, so the wizard always offers
what that Kometa version offers. Nothing here is typed in by hand except the
grouping and a few plain-language descriptions.
"""
import json
import re
import sys
from pathlib import Path

import yaml

OUT = Path(__file__).resolve().parent.parent / "app" / "data"
SCHEMAS = ["config", "collection", "overlay", "metadata", "playlist", "template"]

GROUPS = {
    "Charts and lists": ["basic", "imdb", "tmdb", "letterboxd", "simkl", "tautulli", "tracearr", "anilist", "myanimelist", "other_chart", "separator_chart"],
    "Themes and franchises": ["franchise", "universe", "seasonal", "based", "genre"],
    "Where it streams and who made it": ["streaming", "network", "studio"],
    "People": ["actor", "director", "producer", "writer"],
    "Time and place": ["year", "decade", "country", "region", "continent"],
    "Quality and languages": ["resolution", "aspect", "audio_language", "subtitle_language"],
    "Awards": ["oscars", "golden", "emmy", "bafta", "cannes", "sundance", "venice", "berlinale", "tiff", "choice", "spirit", "sag", "pca", "cesar", "nfr", "razzie", "separator_award"],
    "Age ratings": ["content_rating_us", "content_rating_uk", "content_rating_cs", "content_rating_au", "content_rating_nz", "content_rating_de", "content_rating_mal"],
    "Housekeeping": ["collectionless"],
}
# Services a default cannot work without.
NEEDS = {"tautulli": "tautulli", "tracearr": "tracearr", "myanimelist": "mal", "content_rating_cs": "mdblist", "commonsense": "mdblist"}


# id: (title, description). Kometa's own wording is used for anything not listed.
WORDS = {
    "basic": ("New releases", "Newly released titles and new episodes."),
    "imdb": ("IMDb charts", "Top 250, most popular and lowest rated on IMDb."),
    "tmdb": ("TMDb charts", "Popular, top rated, trending and airing now on TMDb."),
    "letterboxd": ("Letterboxd lists", "Well-known Letterboxd lists, such as the Top 500 and AFI 100."),
    "simkl": ("Simkl trending", "What's trending on Simkl today, this week and this month."),
    "tautulli": ("Popular on your server", "What your own viewers watch most, from Tautulli."),
    "tracearr": ("Watch history", "What your viewers watch, finish and rewatch, from Tracearr."),
    "anilist": ("AniList charts", "Popular, seasonal, top rated and trending anime."),
    "myanimelist": ("MyAnimeList charts", "Popular, favorite and top rated anime."),
    "other_chart": ("Other critics' picks", "Common Sense, Metacritic, Rotten Tomatoes and StevenLu picks."),
    "separator_chart": ("Chart divider", "A labeled divider above the chart collections."),
    "franchise": ("Franchises", "One collection per series, such as James Bond or Toy Story."),
    "universe": ("Universes", "Marvel, Star Wars, Wizarding World and other shared worlds."),
    "seasonal": ("Holidays and seasons", "Christmas, Halloween and more. Each shows up at its time of year."),
    "based": ("Based on…", "Titles based on books, comics, true stories or video games."),
    "genre": ("Genres", "One collection per genre, with near-duplicates merged."),
    "streaming": ("Streaming services", "Titles you own that are also on Netflix, Max, Disney+ and others."),
    "network": ("TV networks", "Shows grouped by the network that aired them."),
    "studio": ("Studios", "Titles grouped by the studio that made them."),
    "actor": ("Actors", "The actors who appear most in your library."),
    "director": ("Directors", "The directors who appear most in your library."),
    "producer": ("Producers", "The producers who appear most in your library."),
    "writer": ("Writers", "The writers who appear most in your library."),
    "year": ("Best of each year", "The best rated titles from each recent year."),
    "decade": ("Best of each decade", "The best rated titles from each decade."),
    "country": ("Countries", "Titles grouped by the country they come from."),
    "region": ("World regions", "Titles grouped by region, such as Nordic or Latin America."),
    "continent": ("Continents", "Titles grouped by the continent they come from."),
    "resolution": ("Resolution", "4K, 1080p, 720p and so on."),
    "aspect": ("Aspect ratio", "Widescreen, academy, IMAX and other picture shapes."),
    "audio_language": ("Audio languages", "Titles grouped by the audio languages you have."),
    "subtitle_language": ("Subtitle languages", "Titles grouped by the subtitles you have."),
    "oscars": ("Academy Awards", "Best Picture and Best Director winners, plus each year's winners."),
    "golden": ("Golden Globes", "Best Picture and Best Director winners, plus each year's winners."),
    "emmy": ("Emmys", "Emmy winners, overall and by year."),
    "bafta": ("BAFTAs", "BAFTA best film winners, overall and by year."),
    "cannes": ("Cannes", "Palme d'Or winners and each year's winners."),
    "sundance": ("Sundance", "Grand Jury winners and each year's winners."),
    "venice": ("Venice", "Golden Lion winners and each year's winners."),
    "berlinale": ("Berlin", "Golden Bear winners and each year's winners."),
    "tiff": ("Toronto", "People's Choice winners and each year's winners."),
    "choice": ("Critics' Choice", "Best Picture winners and each year's winners."),
    "spirit": ("Independent Spirit", "Best Feature winners and each year's winners."),
    "sag": ("Screen Actors Guild", "Award winners, overall and by year."),
    "pca": ("People's Choice", "Award winners, overall and by year."),
    "cesar": ("César Awards", "Best Film winners and each year's winners."),
    "nfr": ("National Film Registry", "Films preserved by the US Library of Congress."),
    "razzie": ("Razzies", "Golden Raspberry winners: the worst of each year."),
    "separator_award": ("Award divider", "A labeled divider above the award collections."),
    "content_rating_us": ("US age ratings", "G, PG, PG-13, R, TV-14, TV-MA and so on."),
    "content_rating_uk": ("UK age ratings", "U, PG, 12, 15 and 18."),
    "content_rating_cs": ("Common Sense ages", "Grouped by Common Sense Media's age advice."),
    "content_rating_au": ("Australian age ratings", "Grouped by Australian classification."),
    "content_rating_nz": ("New Zealand age ratings", "Grouped by New Zealand classification."),
    "content_rating_de": ("German age ratings", "Grouped by FSK rating."),
    "content_rating_mal": ("MyAnimeList age ratings", "Grouped by MyAnimeList rating."),
    "collectionless": ("Not in a collection", "Keeps titles visible when Plex hides items that belong to collections."),
}
OVERLAY_WORDS = {
    "resolution": ("Resolution and edition", "4K, HDR, Dolby Vision, plus editions such as IMAX or Director's Cut."),
    "audio_codec": ("Audio format", "Dolby Atmos, DTS-X, TrueHD and so on."),
    "ratings": ("Ratings", "Up to three scores from IMDb, Rotten Tomatoes, TMDb and others."),
    "ribbon": ("Award ribbon", "A corner ribbon for award winners and top-list titles."),
    "video_format": ("Source quality", "Remux, Blu-ray, WEB, HDTV or DVD, read from the file name."),
    "streaming": ("Streaming service", "The logo of a service that also has the title."),
    "runtimes": ("Runtime", "How long the movie or episode is."),
    "mediastinger": ("After-credits scene", "Marks movies with a scene during or after the credits."),
    "status": ("Show status", "Airing, returning, canceled or ended."),
    "network": ("Network logo", "The network that airs the show."),
    "studio": ("Studio logo", "The studio that made it."),
    "aspect": ("Aspect ratio", "The shape of the picture, such as 2.35."),
    "language_count": ("Dual or multi audio", "Marks titles with two or more audio languages."),
    "languages": ("Language flags", "A flag for each audio or subtitle language."),
    "versions": ("Multiple versions", "Marks titles you have more than one copy of."),
    "direct_play": ("Direct play only", "Marks titles your server won't transcode."),
    "episode_info": ("Episode number", "Season and episode number on episode cards."),
    "commonsense": ("Common Sense age", "Common Sense Media's age advice."),
    "content_rating_us_movie": ("US movie rating", "G, PG, PG-13, R and so on."),
    "content_rating_us_show": ("US TV rating", "TV-G, TV-14, TV-MA and so on."),
    "content_rating_uk": ("UK age rating", "The BBFC rating."),
    "content_rating_au": ("Australian age rating", "The Australian classification."),
    "content_rating_nz": ("New Zealand age rating", "The New Zealand classification."),
    "content_rating_de": ("German age rating", "The FSK rating."),
}
# Kometa's documentation has these two the wrong way round; the values here are from the overlay file.
POSITIONS = {"aspect": {"ho": 0, "vo": 150}}


def clean(text):
    text = text.replace('\\"', '"').replace("\\'", "'").split("\\n")[0].split("\n")[0]
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[`*]", "", text).strip()
    return text


def sentence(text):
    text = re.sub(r"^(dynamically )?create ", "", clean(text))
    text = text.replace("in your library.", "in your library").rstrip(".")
    return text[:1].upper() + text[1:] + "." if text else ""


def var(doc, name):
    m = re.search(r'"%s":\s*"((?:[^"\\]|\\.)*)"' % name, doc)
    return clean(m[1]) if m else ""


def table_keys(doc):
    """Rows such as | `IMDb Popular` | `popular` | ... |"""
    keys = []
    for line in doc.splitlines():
        m = re.match(r"^\|\s*`?([^`|]+?)`?\s*\|\s*`([^`]+)`\s*\|", line.strip())
        if m and "<<" not in m[1] + m[2] and not m[2].startswith("--"):
            key = clean(m[2])
            if re.fullmatch(r"[\w.+-]+", key) and key not in [k for k, _ in keys]:
                keys.append((key, clean(m[1])))
    return keys


def main(repo):
    docs = repo / "docs" / "defaults"
    (OUT / "schemas").mkdir(parents=True, exist_ok=True)
    schemas = {}
    for name in SCHEMAS:
        schemas[name] = json.loads((repo / "json-schema" / f"{name}-schema.json").read_text())
        (OUT / "schemas" / f"{name}.json").write_text(json.dumps(schemas[name], separators=(",", ":")))
    defs = schemas["config"]["definitions"]

    # Which template variables belong to which default (Kometa encodes this as a chain of if/then/else).
    vars_for, node = {}, defs["kometa-default-collection-path"]["allOf"][0]
    while "if" in node:
        d = node["if"]["properties"]["default"]
        for name in d.get("enum", [d.get("const")]):
            vars_for[name] = node["then"]["properties"]["template_variables"]["$ref"].split("/")[-1]
        node = node.get("else", {})

    guide = dict((p, t) for t, p in re.findall(r"- \[([^\]]+)\]\(([\w/]+\.md)\)", (docs / "guide.md").read_text()))
    award_tpl = (repo / "docs/templates/defaults/award.md").read_text()
    supported = set(defs["kometa-default-collection-path"]["properties"]["default"]["enum"])

    found = {}
    for folder in ("award", "chart", "both", "movie", "show"):
        for path in sorted((docs / folder).glob("*.md")):
            doc = path.read_text()
            stem = path.stem
            id_ = var(doc, "CODE_NAME") or stem
            if id_ not in supported:
                print("  skipped, not in schema:", id_)
                continue
            types = [t.strip().lower() for t in var(doc, "LIBRARY_TYPE").split(",") if t.strip()] or ["movie", "show"]
            keys = table_keys(doc.split("base/mid.md")[0])
            title = var(doc, "FULL_NAME") or var(doc, "COLLECTION") or guide.get(f"{folder}/{path.name}", stem)
            title = re.sub(r" \((Movie|Show)\)$", "", title)
            if folder == "award":
                block = re.search(rf"<!--{id_}-->(.*?)<!--{id_}-->", award_tpl, re.S)
                keys = table_keys(block[1]) if block else []
            title, desc = WORDS.get(id_, (title, sentence(var(doc, "DESCRIPTION"))))
            if id_ in found:  # movie and show variants of one default
                found[id_]["types"] = sorted(set(found[id_]["types"]) | set(types))
                for k in keys:
                    if k[0] not in [x[0] for x in found[id_]["keys"]]:
                        found[id_]["keys"].append(k)
                continue
            source = repo / "defaults" / folder / f"{id_}.yml"
            text = source.read_text() if source.exists() else ""
            off = [k for k in re.findall(r"^\s+use_(\w+): false", text, re.M) if k in dict(keys)]
            found[id_] = {"id": id_, "off": off, "title": title, "desc": desc, "types": types, "keys": keys,
                          "vars": vars_for.get(id_, "template-variables-collections"),
                          "needs": NEEDS.get(id_), "docs": f"{folder}/{stem}"}

    collections = []
    for group, ids in GROUPS.items():
        for id_ in ids:
            if id_ in found:
                collections.append({**found.pop(id_), "group": group})
    collections += [{**v, "group": "Other"} for v in found.values()]

    overlays = []
    supported = set(defs["kometa-default-overlay-path"]["properties"]["default"]["enum"])
    for path in sorted((docs / "overlays").glob("*.md")):
        doc = path.read_text()
        id_ = var(doc, "CODE_NAME")
        if id_ not in supported:
            continue

        def num(name):
            m = re.search(r"\d+", var(doc, name))
            return int(m[0]) if m else None

        def first(name):
            return var(doc, name).split("/")[0]

        title, desc = OVERLAY_WORDS.get(id_, (var(doc, "OVERLAY_NAME"), sentence(var(doc, "DESCRIPTION"))))
        overlays.append({
            "id": id_, "title": title, "desc": desc,
            "levels": [x.strip().lower() for x in var(doc, "OVERLAY_LEVEL").split(",")],
            "keys": table_keys(doc.split("base/mid.md")[0]),
            "pos": {"ha": first("HORIZONTAL_ALIGN"), "ho": num("HORIZONTAL_OFFSET"), "va": first("VERTICAL_ALIGN"),
                    "vo": num("VERTICAL_OFFSET"), "w": num("BACK_WIDTH"), "h": num("BACK_HEIGHT"), **POSITIONS.get(id_, {})},
            "needs": NEEDS.get(id_), "docs": f"overlays/{path.stem}"})

    overlays.sort(key=lambda o: list(OVERLAY_WORDS).index(o["id"]) if o["id"] in OVERLAY_WORDS else 99)

    builders = {}
    for service, items in json.loads((repo / "docs/files/builders.json").read_text()).items():
        for b in items:
            builders[b["builder"]] = {"service": service, "desc": clean(b["description"]),
                                      "movies": b["works_with_movies"] == "Yes", "shows": b["works_with_shows"] == "Yes"}

    catalog = {"kometa": (repo / "VERSION").read_text().strip(), "collections": collections, "overlays": overlays,
               "playlists": table_keys((docs / "playlist.md").read_text().split("## Config")[0]), "builders": builders}
    (OUT / "catalog.json").write_text(json.dumps(catalog, indent=1, ensure_ascii=False))
    print(f"Kometa {catalog['kometa']}: {len(collections)} collection sets, {len(overlays)} overlays, "
          f"{len(catalog['playlists'])} playlists, {len(builders)} builders")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
