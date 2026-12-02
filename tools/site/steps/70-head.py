#!/usr/bin/env python3
"""Give every page of the site the same icons and share tags.

  python3 -I tools/site/steps/70-head.py <dist>

The front page, the 404 page, the documentation and the player come from three
places (site/, tools/site/steps/30-docs.py, the fork's shell/index.html), so
what a browser tab, a home screen or a link preview shows of them is decided
here, once, for all of them. Each page keeps its own <title>, description and
theme colours; this step adds the rest before </head>:

  icons      /favicon.ico, /favicon.svg, /apple-touch-icon.png, /site.webmanifest
             (any icon link a page brought is replaced by these)
  canonical  https://n-ga.ge<address>, not on a page that asks not to be indexed
  share      Open Graph and the X card: the page's title and description, and
             /og.png (1200x630, drawn by tools/site/brand.mjs), or the picture
             a page names itself with og:image tags (a game's page names its
             screenshot); a small one makes the card a "summary"
  data       on the front page, schema.org WebSite as JSON-LD: the name a
             search engine shows for the site

The player's page is the fork's, made for any host: here it gets the site's
title (the player puts the running game's name in front of it) and a
description. A link to one game, /play/?g=<slug>, has the same page for
every game, so its preview would be the player's; the share Worker
(cloudflare/share-worker/) puts the game's title, description and screenshot
into its share tags on the live site.

It also writes /robots.txt and /sitemap.xml. The sitemap lists every page a
search engine may list, by its canonical address: the front page, the games'
pages (50-games.py), the documentation, the player. A link to one game,
/play/?g=<slug>, is not listed: its canonical address is the game's page.
Each address carries, as <lastmod>, the time of the last commit that changed
what the page is made from (SOURCES below): the catalogue entry for a game's
page, the Markdown file for a page of the documentation. That needs the
repository's history, so a shallow checkout or a folder that is no checkout
gets a sitemap without dates rather than one with wrong ones.

The build stops when a page has no <title>, an indexed page has no
description, two indexed pages have the same title (tools/games/validate.py
keeps two games from having one), or a file named here is missing from the
site. Two with the same description are only named.
"""
import datetime
import html
import json
import os
import re
import subprocess
import sys

ORIGIN = "https://n-ga.ge"
SITE_NAME = "n-ga.ge"
IMAGE = {"path": "/og.png", "width": 1200, "height": 630,
         "alt": "The n-ga.ge wordmark beside a stack of N-Gage game cards: N-Gage games, playable in the browser."}
ICONS = ["/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/site.webmanifest",
         "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", IMAGE["path"]]
# Pages whose own head does not say what the site needs: the player's page is
# the fork's and names no site. "title" replaces the page's <title>.
OVERRIDES = {
    "play/index.html": {
        "title": SITE_NAME,
        "share_title": "Play an N-Gage game · n-ga.ge",
        "description": "The n-ga.ge player: the EKA2L1 emulator compiled to WebAssembly, running Nokia N-Gage games "
                       "in the browser with keyboard, gamepad and touch controls.",
    },
}
# Folders of the site that hold no pages of their own.
SKIP = ("play/b/", "s/")
# What each page is made from, in the repository: the sitemap dates a page by
# the last commit that changed any of it. A folder ends in "/". A page that
# matches nothing here (the player's, which is the fork's) gets no date.
SOURCES = [
    (r"index\.html", ["site/", "catalog/games/"]),
    (r"games/index\.html", ["catalog/games/"]),
    (r"games/([a-z0-9-]+)/index\.html", ["catalog/games/{0}.json"]),
    (r"docs/index\.html", ["docs/public/index.md"]),
    (r"docs/([^/]+)/index\.html", ["docs/public/{0}.md"]),
]
DATED = ("site", "catalog/games", "docs/public")    # the folders SOURCES names
# A share picture narrower than this is shown as a thumbnail beside the text.
LARGE_CARD = 600


def attr(text):
    return html.escape(text, quote=True)


def address(relative):
    """The page's address on the site, or None for the 404 page."""
    if relative == "404.html":
        return None
    if relative == "index.html":
        return "/"
    if relative.endswith("/index.html"):
        return "/" + relative[: -len("index.html")]
    return "/" + relative


def meta_content(head, key, value):
    for tag in re.findall(r"<meta\b[^>]*>", head, re.I):
        if re.search(rf'\b{key}="{re.escape(value)}"', tag, re.I):
            found = re.search(r'\bcontent="([^"]*)"', tag)
            return html.unescape(found.group(1)) if found else ""
    return None


def head_of(relative, page):
    start, end = page.find("<head>"), page.find("</head>")
    if start < 0 or end < start:
        sys.exit(f"70-head: {relative} has no <head>")
    return start + len("<head>"), end


def own_picture(head, dist):
    """The share picture a page names itself (og:image and its size and text),
    or None. It must be a file of the site."""
    address = meta_content(head, "property", "og:image")
    if not address:
        return None
    if not address.startswith(ORIGIN + "/") or not os.path.isfile(os.path.join(dist, address[len(ORIGIN) + 1:].split("?")[0])):
        sys.exit(f"70-head: a page names the share picture {address}, which is no file of the site")
    try:
        width, height = int(meta_content(head, "property", "og:image:width")), int(meta_content(head, "property", "og:image:height"))
    except (TypeError, ValueError):
        sys.exit(f"70-head: the share picture {address} needs og:image:width and og:image:height")
    return {"url": address, "width": width, "height": height, "alt": meta_content(head, "property", "og:image:alt") or ""}


def structured(value):
    # "<" never appears as itself, so the text cannot end the script element.
    return '<script type="application/ld+json">' + json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c") + "</script>"


def rewrite(relative, page, dist):
    where = relative
    start, end = head_of(where, page)
    head = page[start:end]
    override = OVERRIDES.get(relative, {})

    if "title" in override:
        head, count = re.subn(r"<title>.*?</title>", f"<title>{html.escape(override['title'])}</title>", head, flags=re.S)
        if not count:
            sys.exit(f"70-head: {where} has no <title>")
    title = re.search(r"<title>(.*?)</title>", head, re.S)
    if not title or not title.group(1).strip():
        sys.exit(f"70-head: {where} has no <title>")
    title = html.unescape(title.group(1).strip())

    if "description" in override:
        head = re.sub(r'<meta name="description"[^>]*>\n?', "", head)
        head = head.replace("</title>", f'</title>\n<meta name="description" content="{attr(override["description"])}">', 1)
    description = meta_content(head, "name", "description")
    robots = meta_content(head, "name", "robots") or ""
    indexed = "noindex" not in robots and address(relative) is not None
    if indexed and not description:
        sys.exit(f"70-head: {where} has no <meta name=\"description\">: every page that search engines list needs one")

    picture = own_picture(head, dist) or {"url": ORIGIN + IMAGE["path"], **IMAGE}
    # One set of icons for the whole site: drop whatever the page brought.
    head = re.sub(r'<link\b[^>]*\brel="(?:icon|shortcut icon|apple-touch-icon|manifest|canonical)"[^>]*>\n?', "", head)
    head = re.sub(r'<meta\b[^>]*\b(?:property="og:|name="twitter:|name="application-name"|name="apple-mobile-web-app-title")[^>]*>\n?', "", head)

    tags = [
        '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
        '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
        '<link rel="manifest" href="/site.webmanifest">',
        f'<meta name="application-name" content="{SITE_NAME}">',
        f'<meta name="apple-mobile-web-app-title" content="{SITE_NAME}">',
    ]
    url = ORIGIN + address(relative) if address(relative) else None
    if url and indexed:
        tags.append(f'<link rel="canonical" href="{attr(url)}">')
    share_title = override.get("share_title", title)
    tags += [
        '<meta property="og:type" content="website">',
        f'<meta property="og:site_name" content="{SITE_NAME}">',
        f'<meta property="og:title" content="{attr(share_title)}">',
    ]
    if description:
        tags.append(f'<meta property="og:description" content="{attr(description)}">')
    if url:
        tags.append(f'<meta property="og:url" content="{attr(url)}">')
    tags += [
        f'<meta property="og:image" content="{attr(picture["url"])}">',
        f'<meta property="og:image:width" content="{picture["width"]}">',
        f'<meta property="og:image:height" content="{picture["height"]}">',
    ]
    if picture["alt"]:
        tags.append(f'<meta property="og:image:alt" content="{attr(picture["alt"])}">')
    tags.append(f'<meta name="twitter:card" content="{"summary_large_image" if picture["width"] >= LARGE_CARD else "summary"}">')
    if relative == "index.html":
        tags.append(structured({"@context": "https://schema.org", "@type": "WebSite", "name": SITE_NAME, "url": ORIGIN + "/"}))
    head = head.rstrip("\n") + "\n<!-- icons and share tags: tools/site/steps/70-head.py -->\n" + "\n".join(tags) + "\n"
    listed = {"url": url, "title": title, "description": description} if indexed else None
    return page[:start] + head + page[end:], listed


def commit_times(root):
    """When each file SOURCES can name last changed: path ->
    the newest commit's time. None when the history cannot say: no checkout,
    no git, or a shallow one, where every file would date from its one commit."""
    try:
        git = lambda *args: subprocess.run(["git", "-C", root, *args], check=True, capture_output=True, text=True).stdout
        if git("rev-parse", "--is-shallow-repository").strip() != "false":
            return None
        log = git("log", "--format=%x00%cI", "--name-only", "--", *DATED)
    except (OSError, subprocess.CalledProcessError):
        return None
    times = {}
    for commit in log.split("\0")[1:]:
        lines = commit.strip().split("\n")
        when = datetime.datetime.fromisoformat(lines[0]).astimezone(datetime.timezone.utc)
        for path in filter(None, lines[1:]):
            if path not in times or when > times[path]:
                times[path] = when
    return times


def last_change(relative, times):
    """The time for a page's <lastmod>, or None."""
    for pattern, paths in SOURCES:
        match = re.fullmatch(pattern, relative)
        if not match:
            continue
        wanted = [path.format(*match.groups()) for path in paths]
        found = [when for path, when in times.items() if any(path == want or (want.endswith("/") and path.startswith(want)) for want in wanted)]
        return max(found) if found else None
    return None


def sitemap(dist, pages, times):
    """pages: [(the page's file, its canonical address)]. The front page first."""
    entries, dated = [], 0
    for relative, url in sorted(pages, key=lambda page: (page[1] != ORIGIN + "/", page[1])):
        when = last_change(relative, times) if times else None
        dated += when is not None
        stamp = f"<lastmod>{when.strftime('%Y-%m-%dT%H:%M:%SZ')}</lastmod>" if when else ""
        entries.append(f"  <url><loc>{html.escape(url)}</loc>{stamp}</url>")
    with open(os.path.join(dist, "sitemap.xml"), "w", encoding="utf-8") as fh:
        fh.write('<?xml version="1.0" encoding="UTF-8"?>\n'
                 '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "\n".join(entries) + "\n</urlset>\n")
    with open(os.path.join(dist, "robots.txt"), "w", encoding="utf-8") as fh:
        # The game files are behind the assets Worker and are no use to a
        # crawler; the relay is no page. Everything else stays open: a search
        # engine that draws the front page needs its scripts and the catalogue.
        fh.write(f"User-agent: *\nDisallow: /assets/\nDisallow: /net/\n\nSitemap: {ORIGIN}/sitemap.xml\n")
    return len(entries), dated


def unique(listed):
    """Two pages a search engine lists must not say the same about themselves:
    it would show one of them for both. The same title stops the build; the
    same description (two games nothing has been written about) is named."""
    for what in ("title", "description"):
        seen = {}
        for relative, page in listed:
            other = seen.setdefault(page[what], relative)
            if other == relative:
                continue
            message = f"70-head: {other} and {relative} have the same {what}: \"{page[what]}\""
            if what == "title":
                sys.exit(message)
            print(f"{message} (a search engine may show one of them for both)", file=sys.stderr)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__.split("\n\n")[1])
    dist = os.path.abspath(sys.argv[1])
    missing = [path for path in ICONS if not os.path.isfile(os.path.join(dist, path.lstrip("/")))]
    if missing:
        sys.exit(f"70-head: missing from the site: {', '.join(missing)} (site/; tools/site/brand.mjs draws the pictures)")
    pages, listed = 0, []
    for folder, dirs, names in os.walk(dist):
        dirs.sort()
        for name in sorted(names):
            relative = os.path.relpath(os.path.join(folder, name), dist).replace(os.sep, "/")
            if not name.endswith(".html") or relative.startswith(SKIP):
                continue
            with open(os.path.join(folder, name), encoding="utf-8") as fh:
                page = fh.read()
            page, entry = rewrite(relative, page, dist)
            with open(os.path.join(folder, name), "w", encoding="utf-8") as fh:
                fh.write(page)
            pages += 1
            if entry:
                listed.append((relative, entry))
    unique(listed)
    times = commit_times(os.environ.get("ARCADE_ROOT") or os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))
    count, dated = sitemap(dist, [(relative, entry["url"]) for relative, entry in listed], times)
    print(f"head: icons and share tags on {pages} pages, {count} addresses in sitemap.xml, "
          + (f"{dated} with the date of their last change" if times is not None else "without dates (no history to read them from: a shallow checkout?)"))


if __name__ == "__main__":
    main()
