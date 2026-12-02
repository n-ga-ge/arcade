#!/usr/bin/env python3
"""Give every game a page of its own, and the site a plain list of them.

  python3 -I tools/site/steps/50-games.py <dist>
  python3 -I tools/site/steps/50-games.py --self-test

  /games/<slug>/   one game: what it is, how far it gets here, its screenshot
                   from the latest automated run, how to play it, its keys,
                   its multiplayer, and the link that starts it
  /games/          every game by title, each linked to its page

The front page builds its cards in the browser from /catalog/index.json, and a
link to a game is /play/?g=<slug>: the player, which is the same page for
every game and says nothing about any of them. A search engine therefore had
one page to read for the whole catalogue. These pages are that reading matter,
written out as plain HTML from the same catalogue the front page and the
player use: /catalog/games/<slug>.json (the entry) and /catalog/index.json
(the automated test's result). They are what /sitemap.xml lists for a game,
and the share Worker names a game's page as the canonical address of its
player link.

A game nobody has tried ("untested") has no page, as it has no card on the
front page.

The pages use the front page's style sheet (the rules under "A game's own
page" in site/style.css) and take the masthead from the 404 page and the
footer from the front page, so there is one copy of each. Each page carries
its description, its share picture (the screenshot, when there is one) and
structured data (schema.org VideoGame and BreadcrumbList, as JSON-LD);
70-head.py adds the icons, the canonical address and the other share tags.

The build stops when the front page or the 404 page lacks a part these pages
are made of, or when two games would get the same address.
"""
import html
import json
import os
import re
import sys

ORIGIN = "https://n-ga.ge"        # as in 70-head.py
SITE_NAME = "n-ga.ge"
SOURCE_URL = "https://github.com/n-ga-ge/arcade"
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
SHOT = {"width": 176, "height": 208}    # the screenshots CI takes are the N-Gage's screen
DESCRIPTION_LIMIT = 220

# The words of site/js/model.js; a page and the front page's card must agree.
STATUSES = {
    "ingame": ("Playable", "Gets into the game and can be played.", "Playable in the browser"),
    "menu": ("Menus only", "The main menu works, but the game itself does not start.", "Gets to its menus in the browser"),
    "boots": ("Boots", "Shows its own first screens and gets no further.", "Starts in the browser"),
    "broken": ("Not working", "Does not start, or crashes.", "Does not work in the browser yet"),
}
ORDER = list(STATUSES)
PLATFORMS = {
    "ngage": ("N-Gage", "the Nokia N-Gage"),
    "ngage2": ("N-Gage 2.0", "N-Gage 2.0, Nokia's game service for its S60 phones"),
}
MULTIPLAYER = {"untested": "not tried yet", "broken": "not working", "connects": "two players reach each other", "plays": "works"}
MODES = ("bluetooth", "arena", "hotseat")
LEVELS = {key: value[0] for key, value in STATUSES.items()}

# The N-Gage's keys, in the order a controls table lists them.
KEYS = [("up", "Up"), ("down", "Down"), ("left", "Left"), ("right", "Right"), ("ok", "OK"),
        ("lsk", "Left soft key"), ("rsk", "Right soft key"),
        ("1", "1"), ("2", "2"), ("3", "3"), ("4", "4"), ("5", "5"), ("6", "6"), ("7", "7"), ("8", "8"), ("9", "9"),
        ("star", "*"), ("0", "0"), ("hash", "#"), ("clear", "C"), ("a", "Game key A"), ("b", "Game key B")]
# KeyboardEvent.code values that do not read as a key's name by themselves.
CODES = {"ArrowUp": "↑", "ArrowDown": "↓", "ArrowLeft": "←", "ArrowRight": "→", "Escape": "Esc", "Backquote": "`",
         "BracketLeft": "[", "BracketRight": "]", "Minus": "-", "Equal": "=", "Comma": ",", "Period": ".", "Slash": "/",
         "Semicolon": ";", "Quote": "'", "Backslash": "\\", "Delete": "Del", "Insert": "Ins"}


def fail(message):
    sys.exit(f"50-games: {message}")


def esc(text):
    return html.escape(str(text), quote=True)


def clip(text, limit):
    """Cut at a word, as the share Worker does for a link's preview."""
    flat = re.sub(r"\s+", " ", str(text)).strip()
    if len(flat) <= limit:
        return flat
    cut = re.sub(r"\s+\S*$", "", flat[: limit - 1])
    return re.sub(r"[,;:]$", "", cut) + "…"


def key_name(code):
    """"KeyW" is W, "Digit4" is 4, "Numpad4" is Numpad 4, "ShiftLeft" is Left Shift."""
    if code in CODES:
        return CODES[code]
    for prefix, shown in (("Key", ""), ("Digit", ""), ("Numpad", "Numpad ")):
        if code.startswith(prefix) and len(code) > len(prefix):
            return shown + re.sub(r"(?<=[a-z])(?=[A-Z])", " ", code[len(prefix):])
    side = re.fullmatch(r"(Shift|Control|Alt|Meta)(Left|Right)", code)
    if side:
        return f"{side.group(2)} {'Ctrl' if side.group(1) == 'Control' else side.group(1)}"
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", code)


def json_ld(value):
    # "<" never appears as itself, so the text cannot end the script element.
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return f'<script type="application/ld+json">{text}</script>'


def shown_title(game):
    """The title as a search result needs it: four games exist for both
    platforms under one name."""
    return f"{game['title']} (N-Gage 2.0)" if game.get("platform") == "ngage2" else game["title"]


def describe(game):
    """What a search result or a link's preview says about the game: the words
    the share Worker gives a player link."""
    facts = " · ".join(str(part) for part in (game.get("year"), game.get("genre"), game.get("publisher")) if part)
    platform = PLATFORMS[game["platform"]][0]
    lead = f"{platform} · {facts}" if facts else f"{platform} game"
    note = f": {game['statusNote']}" if game.get("statusNote") else "."
    return clip(f"{lead}. {STATUSES[game['status']][2]}{note}", DESCRIPTION_LIMIT)


def glyph(name, kind):
    return f'<svg class="{kind}" aria-hidden="true" focusable="false"><use href="#{name}"/></svg>'


def status_badge(status):
    return f'<p class="status status-{status}">{glyph("sig-" + status, "sig")}<span>{esc(STATUSES[status][0])}</span></p>'


def ci_passes(ci):
    return ci.get("passAll") if isinstance(ci.get("passAll"), bool) else ci.get("pass") is True


def ci_block(ci, when):
    if not isinstance(ci, dict):
        return ""
    passes = ci_passes(ci)
    name = "pass" if passes else "fail"
    browsers = ["Chromium"] + [{"firefox": "Firefox"}.get(key, key) for key in sorted(ci.get("browsers") or {})]
    reached = LEVELS.get(ci.get("reached"), str(ci.get("reached") or "nothing"))
    told = f'The latest automated run{f" ({when})" if when else ""} started the game in {" and ".join(browsers)}'
    told += f' and reached "{reached}".' if passes else f': it reached "{reached}" in Chromium and did not pass.'
    return ('<section class="detail-block" aria-label="Automated test">'
            f'<p class="ci ci-{name}">{glyph("ci-" + name, "ci-mark")}<span>CI {"passing" if passes else "failing"}</span></p>'
            f"<p>{esc(told)}</p></section>")


def mode_text(mode, multiplayer):
    players = multiplayer.get("players")
    if mode == "bluetooth":
        return f"Bluetooth, up to {players} players" if isinstance(players, int) else "Bluetooth"
    if mode == "arena":
        return ("N-Gage Arena, online: between the players of a room on this site" if multiplayer.get("online")
                else "N-Gage Arena: not available, its servers are gone")
    return "Several players on one device"


def multiplayer_section(game):
    multiplayer = game.get("multiplayer")
    if not isinstance(multiplayer, dict):
        return ""
    modes = [mode for mode in MODES if mode in (multiplayer.get("modes") or [])]
    if not modes:
        return ""
    lines = ['<ul>' + "".join(f"<li>{esc(mode_text(mode, multiplayer))}</li>" for mode in modes) + "</ul>"]
    if multiplayer.get("menu"):
        lines.append(f"<p>In the game: {esc(multiplayer['menu'])}</p>")
    if "bluetooth" in modes:
        lines.append(f"<p>Bluetooth play on this site, between two visitors in one room: {esc(MULTIPLAYER.get(multiplayer.get('status'), MULTIPLAYER['untested']))}.</p>")
    if "arena" in modes and multiplayer.get("online") in MULTIPLAYER:
        lines.append(f"<p>Online play on this site: {esc(MULTIPLAYER[multiplayer['online']])}.</p>")
    if multiplayer.get("statusNote"):
        lines.append(f'<p class="note">{esc(multiplayer["statusNote"])}</p>')
    return '<section class="game-part" aria-labelledby="multiplayer"><h2 id="multiplayer">Multiplayer</h2>' + "".join(lines) + "</section>"


def controls_section(game):
    controls = game.get("controls")
    standard = ("The keyboard, gamepad and touch layout can be seen and changed in the player's Controls dialog; "
                '<a href="/docs/playing/">how to play</a> has the rest.')
    if not isinstance(controls, dict) or not controls.get("actions"):
        layout = "the phone's" if game["platform"] == "ngage2" else "the N-Gage's"
        return ('<section class="game-part" aria-labelledby="controls"><h2 id="controls">Controls</h2>'
                f"<p>The game is played with {layout} own keys in the player's standard layout. {standard}</p></section>")
    actions, keyboard = controls["actions"], controls.get("keyboard") or {}
    rows = []
    for key, label in KEYS:
        if key not in actions:
            continue
        cells = f'<th scope="row">{esc(label)}</th><td>{esc(actions[key])}</td>'
        if keyboard:
            # A layout need not name every key: the others keep the player's standard ones.
            own = " ".join(f"<kbd>{esc(key_name(code))}</kbd>" for code in keyboard.get(key) or [])
            cells += "<td>" + (own or '<span class="keys-standard">standard key</span>') + "</td>"
        rows.append(f"<tr>{cells}</tr>")
    head = '<th scope="col">N-Gage key</th><th scope="col">In the game</th>' + ('<th scope="col">Keyboard</th>' if keyboard else "")
    out = ['<section class="game-part" aria-labelledby="controls"><h2 id="controls">Controls</h2>']
    if controls.get("source"):
        out.append(f"<p>{esc(controls['source'])}</p>")
    out.append(f'<div class="keys-box"><table class="keys"><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table></div>')
    for note in controls.get("notes") or []:
        out.append(f"<p>{esc(note)}</p>")
    out.append(f"<p>{standard}</p></section>")
    return "".join(out)


def notes_section(game):
    notes = [note for note in game.get("notes") or [] if isinstance(note, str) and note.strip()]
    if not notes:
        return ""
    return ('<section class="game-part" aria-labelledby="notes"><h2 id="notes">How to play</h2><ul>'
            + "".join(f"<li>{esc(note)}</li>" for note in notes) + "</ul></section>")


def enhance_section(game):
    enhance = game.get("enhance")
    if not isinstance(enhance, dict) or not enhance.get("engine"):
        return ""
    words = "checked in play" if enhance.get("status") == "verified" else "experimental"
    out = ('<section class="game-part" aria-labelledby="enhance"><h2 id="enhance">Sharper 3D</h2>'
           f"<p>The player can draw this game's 3D above the N-Gage's 176×208 pixels (Display, 3D resolution). It is {words}.</p>")
    if enhance.get("note"):
        out += f'<p class="note">{esc(enhance["note"])}</p>'
    return out + "</section>"


def intro(game):
    """One sentence saying what the game is, from the facts the entry has."""
    publisher, year = game.get("publisher"), game.get("year")
    made = f", published by {publisher}{f' in {year}' if year else ''}" if publisher else f", released in {year}" if year else ""
    return (f"{game['title']} is a game for {PLATFORMS[game['platform']][1]}{made}. It runs here in the browser on the EKA2L1 "
            "emulator, with keyboard, gamepad and touch controls; nothing is installed.")


def game_page(game, parts, games, version, when):
    slug, title, status = game["slug"], game["title"], game["status"]
    address = f"/games/{slug}/"
    play = f"/play/?g={slug}"
    name = shown_title(game)
    page_title = (f"Play {name} in your browser · {SITE_NAME}" if status == "ingame" else f"{name} · N-Gage games on {SITE_NAME}")
    description = describe(game)
    ci = game.get("ci") if isinstance(game.get("ci"), dict) else None
    shot = game.get("shot")

    if shot:
        alt = f"Screenshot of {title} from the latest automated run"
        screen = (f'<div class="screen"><img width="{SHOT["width"]}" height="{SHOT["height"]}" alt="{esc(alt)}" '
                  f'src="/catalog/{esc(shot)}{"?v=" + esc(version) if version else ""}"></div>')
        share = (f'<meta property="og:image" content="{ORIGIN}/catalog/{esc(shot)}">\n'
                 f'<meta property="og:image:width" content="{SHOT["width"]}">\n<meta property="og:image:height" content="{SHOT["height"]}">\n'
                 f'<meta property="og:image:alt" content="{esc(title)} running on {SITE_NAME}">\n')
    else:
        screen = '<div class="screen screen-empty"><span class="noshot">No screenshot</span></div>'
        share = ""

    facts = []
    if game.get("genre"):
        facts.append(("Genre", esc(game["genre"])))
    if game.get("publisher"):
        facts.append(("Publisher", esc(game["publisher"])))
    if game.get("year"):
        facts.append(("Released", esc(game["year"])))
    facts.append(("Platform", "N-Gage 2.0, on a Nokia 5320 phone" if game["platform"] == "ngage2" else "N-Gage"))
    link = lambda other: f'<a href="/games/{esc(other["slug"])}/">{esc(other["title"])}</a>'
    base = games.get(game.get("variantOf")) if game.get("variantOf") != slug else None
    if base:
        facts.append(("Variant of", link(base)))
    variants = [other for other in games.values() if other.get("variantOf") == slug and other["slug"] != slug]
    if variants:
        facts.append(("Variants" if len(variants) > 1 else "Variant", ", ".join(link(other) for other in variants)))
    if game.get("uid"):
        facts.append(("App UID", f"<code>{esc(game['uid'])}</code>"))

    data = {"@context": "https://schema.org", "@graph": [
        {"@type": "VideoGame", "@id": f"{ORIGIN}{address}#game", "name": title, "url": f"{ORIGIN}{address}",
         "description": description, "gamePlatform": [PLATFORMS[game["platform"]][0], "Web browser"],
         "playMode": ["SinglePlayer"] + (["MultiPlayer"] if isinstance(game.get("multiplayer"), dict) and game["multiplayer"].get("modes") else [])},
        {"@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": SITE_NAME, "item": f"{ORIGIN}/"},
            {"@type": "ListItem", "position": 2, "name": "Games", "item": f"{ORIGIN}/games/"},
            {"@type": "ListItem", "position": 3, "name": name, "item": f"{ORIGIN}{address}"}]}]}
    about = data["@graph"][0]
    if game.get("genre"):
        about["genre"] = game["genre"]
    if game.get("publisher"):
        about["publisher"] = {"@type": "Organization", "name": game["publisher"]}
    if game.get("year"):
        about["datePublished"] = str(game["year"])
    if shot:
        about["image"] = f"{ORIGIN}/catalog/{shot}"

    note = f'<p class="note">{esc(game["statusNote"])}</p>' if game.get("statusNote") else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(page_title)}</title>
<meta name="description" content="{esc(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#e7e5df" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#15171c" media="(prefers-color-scheme: dark)">
<!-- Written by tools/site/steps/50-games.py from the catalogue entry. -->
<link rel="stylesheet" href="{esc(parts['style'])}">
{share}{json_ld(data)}
</head>
<body>
<a class="skip" href="#game">Skip to the game</a>
{parts['defs']}
{parts['masthead']}
<main id="game" class="wrap game" tabindex="-1">
  <nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">{SITE_NAME}</a></li><li><a href="/games/">Games</a></li><li aria-current="page">{esc(name)}</li></ol></nav>
  <article class="game-card">
    <div class="detail-shot">{screen}</div>
    <div class="detail-text">
      <h1 class="detail-title">{esc(title)}</h1>
      <p class="game-intro">{esc(intro(game))}</p>
      <div class="detail-actions"><a class="button primary" href="{esc(play)}">{'Try it anyway' if status == 'broken' else 'Play in the browser'}</a></div>
      <section class="detail-block" aria-label="Status">{status_badge(status)}<p>{esc(STATUSES[status][1])}</p>{note}</section>
      {ci_block(ci, when)}
      <dl class="facts">{"".join(f"<dt>{term}</dt><dd>{definition}</dd>" for term, definition in facts)}</dl>
    </div>
  </article>
  {notes_section(game)}
  {controls_section(game)}
  {multiplayer_section(game)}
  {enhance_section(game)}
  <p class="game-more"><a href="/games/">All games</a> · <a href="/docs/playing/">How to play</a> · <a href="/docs/troubleshooting/">When a game runs badly</a></p>
</main>
{parts['footer']}
</body>
</html>
"""


def sort_title(game):
    """"The Sims" files under S, as on the front page."""
    return (re.sub(r"^(the|a|an)\s+", "", game["title"], flags=re.I).casefold(), game["slug"])


def list_page(games, parts):
    count = len(games)
    playable = sum(1 for game in games.values() if game["status"] == "ingame")
    description = (f"All {count} Nokia N-Gage and N-Gage 2.0 games on {SITE_NAME}, by title: each has a page saying how far it gets "
                   "in the browser, how to play it and which keys it uses.")
    groups = []
    for platform, (label, _) in PLATFORMS.items():
        listed = sorted((game for game in games.values() if game["platform"] == platform), key=sort_title)
        if not listed:
            continue
        rows = []
        for game in listed:
            by = " · ".join(str(part) for part in (game.get("publisher"), game.get("year"), game.get("genre")) if part)
            rows.append(f'<li><a href="/games/{esc(game["slug"])}/">{esc(game["title"])}</a>'
                        + (f'<span class="game-by">{esc(by)}</span>' if by else "")
                        + status_badge(game["status"]).replace("<p ", "<span ").replace("</p>", "</span>") + "</li>")
        groups.append(f'<section class="game-part" aria-labelledby="{platform}"><h2 id="{platform}">{esc(label)} '
                      f'<span class="game-count">{len(listed)}</span></h2><ul class="game-list">{"".join(rows)}</ul></section>')
    data = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": 1, "name": SITE_NAME, "item": f"{ORIGIN}/"},
        {"@type": "ListItem", "position": 2, "name": "Games", "item": f"{ORIGIN}/games/"}]}
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>All N-Gage games in the browser, A to Z · {SITE_NAME}</title>
<meta name="description" content="{esc(description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#e7e5df" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#15171c" media="(prefers-color-scheme: dark)">
<!-- Written by tools/site/steps/50-games.py from the catalogue. -->
<link rel="stylesheet" href="{esc(parts['style'])}">
{json_ld(data)}
</head>
<body>
<a class="skip" href="#games">Skip to the games</a>
{parts['defs']}
{parts['masthead']}
<main id="games" class="wrap game" tabindex="-1">
  <nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">{SITE_NAME}</a></li><li aria-current="page">Games</li></ol></nav>
  <h1 class="detail-title">All games</h1>
  <p class="game-intro">{count} N-Gage games run in the browser here, {playable} of them playable. Each title leads to the game's page: how far it gets, how to play it, its keys. The <a href="/">front page</a> has them as cards, with a search and filters.</p>
  {"".join(groups)}
</main>
{parts['footer']}
</body>
</html>
"""


def site_parts(front, lost):
    """The pieces these pages share with the front page and the 404 page."""
    def take(page, pattern, what, where):
        found = re.search(pattern, page, re.S)
        if not found:
            fail(f"{where} has no {what}: the games' pages are made of it")
        return found.group(0)
    style = re.search(r'<link rel="stylesheet" href="([^"]+)">', front)
    if not style:
        fail("the front page names no style sheet: the games' pages use it")
    footer = take(front, r'<footer class="colophon">.*?</footer>', '<footer class="colophon">', "the front page")
    # The line about the test results is filled in by the front page's script.
    footer = re.sub(r'\s*<p id="build"[^>]*></p>', "", footer)
    return {
        "style": html.unescape(style.group(1)),
        "defs": take(front, r'<svg class="defs".*?</svg>', '<svg class="defs">', "the front page"),
        "masthead": take(lost, r'<header class="masthead">.*?</header>', '<header class="masthead">', "the 404 page"),
        "footer": footer,
    }


def load(dist):
    """The games that get a page: the public entry, with the test's result and
    the screenshot's address from the index."""
    with open(os.path.join(dist, "catalog", "index.json"), encoding="utf-8") as fh:
        index = json.load(fh)
    results = {entry.get("slug"): entry.get("ci") for entry in index.get("games") or []}
    commit = index.get("commit") if isinstance(index.get("commit"), str) and re.fullmatch(r"[0-9a-fA-F]{7,40}", index.get("commit") or "") else None
    version = commit[:12] if commit else str(index.get("generated") or "")
    when = ""
    day = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(index.get("generated") or ""))
    if day:
        months = "January February March April May June July August September October November December".split()
        when = f"{int(day.group(3))} {months[int(day.group(2)) - 1]} {day.group(1)}"
    games = {}
    folder = os.path.join(dist, "catalog", "games")
    for name in sorted(os.listdir(folder)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(folder, name), encoding="utf-8") as fh:
            game = json.load(fh)
        slug = game.get("slug")
        if not isinstance(slug, str) or not SLUG.fullmatch(slug):
            fail(f"catalog/games/{name}: \"{slug}\" cannot be part of an address")
        if slug in games:
            fail(f"catalog/games/{name}: a second game with the slug {slug}")
        if game.get("status") not in STATUSES:
            continue
        game["platform"] = game.get("platform") if game.get("platform") in PLATFORMS else "ngage"
        ci = results.get(slug)
        game["ci"] = ci if isinstance(ci, dict) else None
        shot = ci.get("shot") if isinstance(ci, dict) else None
        game["shot"] = shot if isinstance(shot, str) and re.fullmatch(r"shots/[a-z0-9-]+\.png", shot) and os.path.isfile(os.path.join(dist, "catalog", shot)) else None
        games[slug] = game
    return games, version, when


def build(dist):
    with open(os.path.join(dist, "index.html"), encoding="utf-8") as fh:
        front = fh.read()
    with open(os.path.join(dist, "404.html"), encoding="utf-8") as fh:
        lost = fh.read()
    parts = site_parts(front, lost)
    games, version, when = load(dist)
    if os.path.exists(os.path.join(dist, "games")):
        fail("the site already has a /games/ folder")
    for slug, game in games.items():
        target = os.path.join(dist, "games", slug)
        os.makedirs(target)
        with open(os.path.join(target, "index.html"), "w", encoding="utf-8") as fh:
            fh.write(game_page(game, parts, games, version, when))
    os.makedirs(os.path.join(dist, "games"), exist_ok=True)
    with open(os.path.join(dist, "games", "index.html"), "w", encoding="utf-8") as fh:
        fh.write(list_page(games, parts))
    print(f"games: a page for each of {len(games)} games, and the list of them at /games/")


def self_test():
    import tempfile
    checks = []
    with tempfile.TemporaryDirectory() as dist:
        os.makedirs(os.path.join(dist, "catalog", "games"))
        os.makedirs(os.path.join(dist, "catalog", "shots"))
        with open(os.path.join(dist, "index.html"), "w") as fh:
            fh.write('<html><head><link rel="stylesheet" href="/s/abc/style.css"></head><body><svg class="defs"><symbol id="sig-ingame"/></svg>'
                     '<footer class="colophon"><p id="build" class="build"></p><p>About.</p></footer></body></html>')
        with open(os.path.join(dist, "404.html"), "w") as fh:
            fh.write('<html><body><header class="masthead"><a href="/">home</a></header></body></html>')
        with open(os.path.join(dist, "catalog", "shots", "one.png"), "wb") as fh:
            fh.write(b"png")
        entries = [
            {"slug": "one", "title": 'One <b> & "Two"', "status": "ingame", "statusNote": "Plays </script>.", "publisher": "Nokia", "year": 2004,
             "genre": "Racing", "uid": "0x1", "notes": ["Press <5>."], "multiplayer": {"modes": ["bluetooth", "arena"], "players": 4, "status": "plays"},
             "controls": {"source": "Its help.", "actions": {"5": "Fire", "up": "Go", "rsk": "Back"}, "keyboard": {"5": ["KeyX", "Numpad5"], "up": ["ArrowUp"]}}},
            {"slug": "one-b", "title": "One B", "status": "broken", "platform": "ngage2", "variantOf": "one", "controls": None},
            {"slug": "none", "title": "Nobody tried", "status": "untested"},
        ]
        for entry in entries:
            with open(os.path.join(dist, "catalog", "games", entry["slug"] + ".json"), "w") as fh:
                json.dump(entry, fh)
        with open(os.path.join(dist, "catalog", "index.json"), "w") as fh:
            json.dump({"generated": "2026-12-02T09:20:48Z", "commit": "13528ac54819d801ea5ece7b896fd8ed328e1456", "games": [
                {"slug": "one", "ci": {"pass": True, "passAll": True, "reached": "ingame", "shot": "shots/one.png", "browsers": {"firefox": {"pass": True}}}},
                {"slug": "one-b", "ci": {"pass": False, "reached": "boots", "shot": "shots/missing.png"}}]}, fh)
        build(dist)
        read = lambda *path: open(os.path.join(dist, *path), encoding="utf-8").read()
        one, other, listed = read("games", "one", "index.html"), read("games", "one-b", "index.html"), read("games", "index.html")
        checks += [
            (not os.path.exists(os.path.join(dist, "games", "none")), "an untested game has no page"),
            ("<title>Play One &lt;b&gt; &amp; &quot;Two&quot; in your browser · n-ga.ge</title>" in one, "the title names the game, escaped"),
            ("<b>" not in one and "</script>." not in one, "catalogue text never becomes markup"),
            ('"description":"N-Gage · 2004 · Racing · Nokia. Playable in the browser: Plays \\u003c/script>."' in one, "structured data cannot end its script element"),
            ('href="/play/?g=one"' in one and 'href="/s/abc/style.css"' in one, "the page links the player and the site's style sheet"),
            ('<meta property="og:image" content="https://n-ga.ge/catalog/shots/one.png">' in one and 'src="/catalog/shots/one.png?v=13528ac54819"' in one, "the screenshot is the picture and the share picture"),
            ("og:image" not in other and "No screenshot" in other, "a picture the run never wrote is left out"),
            ("<kbd>X</kbd> <kbd>Numpad 5</kbd>" in one and "<kbd>↑</kbd>" in one, "keyboard codes are shown as keys"),
            ('<td>Go</td><td><kbd>↑</kbd></td>' in one and '<td>Back</td><td><span class="keys-standard">standard key</span></td>' in one, "a key the layout leaves out keeps the standard one"),
            (one.index('<th scope="row">Up</th>') < one.index('<th scope="row">5</th>'), "the keys are in the N-Gage's order"),
            ("Bluetooth, up to 4 players" in one and "its servers are gone" in one, "multiplayer in the front page's words"),
            ("2 December 2026" in one and "Chromium and Firefox" in one and "CI passing" in one, "the automated test's result and day"),
            ("CI failing" in other and "One B (N-Gage 2.0) · N-Gage games on n-ga.ge" in other, "a game that does not play says so, and names its platform"),
            ('Variant of</dt><dd><a href="/games/one/">' in other and 'Variant</dt><dd><a href="/games/one-b/">One B</a>' in one, "variants link each other"),
            ('<p id="build"' not in one and "<p>About.</p>" in one and '<header class="masthead">' in one, "masthead and footer are the site's"),
            ('href="/games/one/"' in listed and 'href="/games/one-b/"' in listed and "Nobody tried" not in listed, "the list has every game with a page"),
            (key_name("ShiftLeft") == "Left Shift" and key_name("PageUp") == "Page Up" and key_name("Digit0") == "0", "key names"),
            (len(clip("word " * 100, 50)) <= 50 and clip("a b", 50) == "a b", "long text is cut at a word"),
        ]
    failed = [name for good, name in checks if not good]
    for name in failed:
        print(f"FAIL {name}")
    print(f"50-games self-test: {len(checks) - len(failed)} of {len(checks)} passed")
    sys.exit(1 if failed else 0)


def main():
    if len(sys.argv) == 2 and sys.argv[1] == "--self-test":
        self_test()
    if len(sys.argv) != 2:
        sys.exit(__doc__.split("\n\n")[1])
    build(os.path.abspath(sys.argv[1]))


if __name__ == "__main__":
    main()
