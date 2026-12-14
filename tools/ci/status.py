#!/usr/bin/env python3
"""Turn the per-game test results into the status the front page shows.

  python3 -I tools/ci/status.py <results dir> --out <dir> [--browsers LIST] [--commit SHA] [--summary FILE] [--allow-empty]
  python3 -I tools/ci/status.py --self-test

Reads every <slug>.json that tools/web/gametest.mjs wrote, in <results dir> or
in a folder below it (CI downloads each job's runs as artifacts of their own,
result-<slug> from Chromium and result-firefox-<slug> from Firefox; which
browser a result is of, it says itself), and writes

  <dir>/status.json        { "generated": <ISO time>, "commit": <sha or null>,
                             "games": { "<slug>": { "pass", "expect", "reached",
                             "seconds", "shot", "error"?, "better"?,
                             "attempts"?, "earlierAttempts"?, "perf"?,
                             "browsers"?, "passAll" } } }
  <dir>/shots/<slug>.png   the emulator's last screenshot of each game
  <dir>/shots/<browser>/<slug>.png   the same from another browser, for a
                           run that failed there

which is what tools/site/build.py --status <dir> publishes under /catalog/.

A game is tested in more than one browser, and each result says which
("browser"). The fields of a game are those of its run in Chromium
("chrome-software", which is what CI uses, or "chrome"; a result that names no
browser counts as one), so that whoever reads the status as it was before
still reads the same. The run in any other browser is kept whole beside them:

  "browsers" { "firefox": { "pass", "expect", "reached", "seconds", "shot",
               "error"?, "better"?, "attempts"?, "earlierAttempts"?, "perf"? } }

with "shot" as "shots/firefox/<slug>.png" when that run failed and null when
it passed (the picture of a passing game is the Chromium one). A result whose
"browser" is not a name (capitals, spaces, not a text) is left out and said
so.

  "passAll"  the verdict on the game: true when it passed in every browser,
             which is what the table counts and what the front page shows.
             "pass" alone is the Chromium run's.

--browsers names the other browsers every game must have a run from (CI gives
"firefox"). A game without a result from one of them gets an entry there that
says the test did not run, and does not pass: a job that died before its
Firefox run must not look like a game that passed. Without the option a game
is judged by the results it has. A game with a result from another browser
only has "pass": false and "reached": null of its own, and an "error" that
says no Chromium run was found.

  "reached"  how far the game got: broken, boots, menu, ingame; null when the
             test could not be carried out (then "pass" is false and "error"
             says why)
  "expect"   the level it had to reach; null when it was only looked at
  "shot"     "shots/<slug>.png", or null when no screenshot was taken
  "better"   true when the game got further than the catalogue says
  "attempts" how many times the game was started, when more than once (an
             entry with "test.attempts" whose game quit by itself); then
  "earlierAttempts"  why each attempt before the last failed, as short texts
  "perf"     what the player's diagnostics measured during the run, as the
             result has it ("measuredS", "fps", "fpsWorst", ..., "findings":
             the codes; docs/diagnostics.md), with the "browser" and the
             WebGL "renderer" it was measured in beside the numbers. Left out
             when the result has none (a player without diagnostics). It is
             a record: it has no part in "pass".

Games in the catalogue with no result are left out, and so are results for
games the catalogue does not have. It prints one line per game and then a
markdown table; --summary FILE also appends the table to FILE (the CI job
summary). --self-test needs no results: it checks how a "perf" block and the
attempts of a result are taken over, and how the results of several browsers
become one game. The exit code is 0 whether games passed or not (each game's
own job reports that), and 1 when there is no result at all, unless
--allow-empty.

  --commit   the commit the results are for (default: $GITHUB_SHA, else the
             commit the results themselves name when they agree)
"""
import argparse
import contextlib
import datetime
import io
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LEVELS = ("broken", "boots", "menu", "ingame")


def catalogue():
    """slug -> title for every game in the catalogue."""
    games = {}
    folder = os.path.join(ROOT, "catalog", "games")
    for name in sorted(os.listdir(folder)):
        if name.endswith(".json"):
            with open(os.path.join(folder, name)) as fh:
                entry = json.load(fh)
            games[entry["slug"]] = entry.get("title", entry["slug"])
    return games


def read_results(folder, skip):
    """Every result file under `folder`, newest last, as (path, result)."""
    found = []
    for parent, dirs, names in os.walk(folder):
        # The output may be inside the results folder; its files are not results.
        dirs[:] = sorted(d for d in dirs if os.path.abspath(os.path.join(parent, d)) != skip)
        for name in sorted(names):
            if not name.endswith(".json"):
                continue
            path = os.path.join(parent, name)
            try:
                with open(path) as fh:
                    result = json.load(fh)
            except (OSError, ValueError) as error:
                print(f"skipped {path}: {error}", file=sys.stderr)
                continue
            # A result names its game after its file and says whether it passed.
            if not isinstance(result, dict) or result.get("slug") != name[:-len(".json")] or not isinstance(result.get("pass"), bool):
                continue
            found.append((path, result))
    found.sort(key=lambda item: os.path.getmtime(item[0]))
    return found


# What a "perf" block may hold, so that a result file cannot put more into
# the published status than a few numbers and codes. A code and the number of
# codes are as in tools/web/gamecheck.mjs, which makes the block (PERF_CODE
# and PERF_FINDINGS there): change them together.
PERF_FIELDS = 24
PERF_FINDINGS = 32
PERF_CODE = re.compile(r"[a-z0-9-]{1,40}")
PERF_NAME = re.compile(r"[A-Za-z][A-Za-z0-9]{0,39}")
PERF_TEXT = 200
# Not numbers of the block: the codes, and what this script adds.
PERF_OWN = ("findings", "browser", "renderer")
# More attempts than this are not believed: a sanity limit well above what the
# catalogue allows (test.attempts in catalog/schema.json, MAX_ATTEMPTS in
# tools/web/gametest.mjs), so that raising that needs no change here. A reason
# is cut at ATTEMPT_TEXT characters.
ATTEMPTS = 10
ATTEMPT_TEXT = 300


# The browsers whose result is the game's own, the one CI uses first; and what
# the name of any other browser looks like (it becomes a key of "browsers" and
# a folder of shots/). tools/web/gamecheck.mjs lists the names the test knows
# (BROWSER_NAMES). More browsers than BROWSERS for one game are not believed.
PRIMARY = ("chrome-software", "chrome")
BROWSER_NAME = re.compile(r"[a-z][a-z0-9-]{0,30}")
BROWSERS = 4


def browser_of(result):
    """The key a result is kept under: None for the game's own, else the browser's name.

    False for a result that names its browser in a way nobody can use: it is
    not passed off as the game's own run.
    """
    name = result.get("browser")
    if name is None or name in PRIMARY:
        return None
    if not isinstance(name, str) or not BROWSER_NAME.fullmatch(name):
        return False
    return name


def game_of(result, shot):
    """What the status keeps of one result. `shot` is its picture's place in the status, or None."""
    reached = result.get("reached") if result.get("reached") in LEVELS else None
    expect = result.get("expect") if result.get("expect") in LEVELS else None
    game = {
        # A result without a level is a test that did not run; it cannot pass.
        "pass": result["pass"] and reached is not None,
        "expect": expect,
        "reached": reached,
        "seconds": result.get("seconds"),
        "shot": shot,
    }
    if result.get("error"):
        game["error"] = str(result["error"])
    elif not game["pass"]:
        game["error"] = "the test did not run" if reached is None else f"expected {expect}, reached {reached}"
    if result.get("better"):
        game["better"] = True
    tries = attempts_of(result)
    if tries:
        game["attempts"], game["earlierAttempts"] = tries
    perf = perf_block(result)
    if perf is not None:
        game["perf"] = perf
    return game


def collect(found, titles, has_file=os.path.isfile, expected=()):
    """The games of the status from the results read.

    `found` is [(path, result)], oldest first: of two results for one game in
    one browser the later one counts. `expected` names the other browsers
    every game must have a run from. Returns (games, shots, commits): shots
    maps a picture's place in the status to the file it is copied from.
    """
    games = {}
    others = {}
    shots = {}
    commits = set()
    for path, result in found:
        slug = result["slug"]
        if slug not in titles:
            print(f"skipped {path}: {slug} is not in the catalogue", file=sys.stderr)
            continue
        browser = browser_of(result)
        if browser is False:
            print(f"skipped {path}: {str(result.get('browser'))[:40]!r} is not a browser's name", file=sys.stderr)
            continue
        seen = games if browser is None else others.setdefault(slug, {})
        key = slug if browser is None else browser
        if key in seen:
            print(f"{slug} has more than one result{'' if browser is None else f' in {browser}'}; using the newest, {path}", file=sys.stderr)
        elif browser is not None and len(seen) >= BROWSERS:
            print(f"skipped {path}: {slug} has results from more than {BROWSERS} other browsers", file=sys.stderr)
            continue
        place = f"shots/{slug}.png" if browser is None else f"shots/{browser}/{slug}.png"
        source = os.path.join(os.path.dirname(path), slug + ".png")
        game = game_of(result, None)
        # The game's own picture is the one the front page shows. Another
        # browser's is kept only for a run that failed, where somebody has to
        # look at it: a second picture of every game would be read by nobody.
        if has_file(source) and (browser is None or not game["pass"]):
            shots[place] = source
            game["shot"] = place
        else:
            shots.pop(place, None)
        seen[key] = game
        if result.get("commit"):
            commits.add(result["commit"])
    for slug, browsers in others.items():
        if slug not in games:
            # Tested, but not in the browser whose result is the game's own.
            first = next(iter(browsers.values()))
            games[slug] = {"pass": False, "expect": first["expect"], "reached": None, "seconds": None, "shot": None,
                           "error": f"no result from {PRIMARY[0]}: the test did not run there"}
        games[slug]["browsers"] = {name: browsers[name] for name in sorted(browsers)}
    for game in games.values():
        for name in expected:
            if name not in game.get("browsers", {}):
                # The job got as far as Chromium and no further.
                game.setdefault("browsers", {})[name] = {"pass": False, "expect": game["expect"], "reached": None, "seconds": None, "shot": None,
                                                         "error": "no result: the test did not run there"}
        if "browsers" in game:
            game["browsers"] = {name: game["browsers"][name] for name in sorted(game["browsers"])}
        # The one place that says what "passed" means for a game.
        game["passAll"] = game["pass"] and all(other["pass"] for other in game.get("browsers", {}).values())
    return games, shots, commits


def passes(game):
    """The verdict on a game: it passed in every browser."""
    return game["passAll"]


def attempts_of(result):
    """(attempts, earlier reasons) of a result when it took more than one, else None."""
    count = result.get("attempts")
    if isinstance(count, bool) or not isinstance(count, int) or not 1 < count <= ATTEMPTS:
        return None
    earlier = result.get("earlierAttempts")
    reasons = []
    for item in (earlier if isinstance(earlier, list) else [])[:count - 1]:
        error = item.get("error") if isinstance(item, dict) else None
        reasons.append(" ".join(error.split())[:ATTEMPT_TEXT] if isinstance(error, str) and error.strip() else "unknown")
    return count, reasons


def perf_block(result):
    """The "perf" block of a result as the status keeps it, or None.

    Every number of the block is passed on, whatever its name: which numbers
    there are is decided where they are read (perfFrom in
    tools/web/gamecheck.mjs). "findings" is kept as a list of codes, and the
    browser and renderer of the result are added, because the numbers say
    nothing without the machine they are from.
    """
    perf = result.get("perf")
    if not isinstance(perf, dict):
        return None
    block = {}
    for name, value in perf.items():
        if len(block) >= PERF_FIELDS:
            break
        # A bool is an int in Python; it is not a measurement. Neither is NaN,
        # an infinity or a number no JSON reader can hold.
        if name in PERF_OWN or not PERF_NAME.fullmatch(name) or isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        if value == value and abs(value) <= 2 ** 53:
            block[name] = value
    findings = perf.get("findings")
    block["findings"] = [code for code in (findings if isinstance(findings, list) else []) if isinstance(code, str) and PERF_CODE.fullmatch(code)][:PERF_FINDINGS]
    for name in ("browser", "renderer"):
        if isinstance(result.get(name), str) and result[name]:
            block[name] = result[name][:PERF_TEXT]
    return block


def perf_words(perf):
    """A "perf" block in a few words, for the table."""
    if not perf:
        return ""
    words = []
    if "fps" in perf:
        words.append(f"{perf['fps']:g} fps" + (f" (worst {perf['fpsWorst']:g})" if "fpsWorst" in perf else ""))
    if perf["findings"]:
        words.append(", ".join(perf["findings"]))
    return "; ".join(words)


def self_test():
    perf = {"measuredS": 30, "fps": 18.4, "fpsWorst": 12, "heapMB": 201, "findings": ["software-rendering"]}
    result = {"slug": "x", "pass": True, "browser": "chrome-software", "renderer": "ANGLE (SwiftShader)", "perf": perf}
    kept = perf_block(result)
    assert kept == {**perf, "browser": "chrome-software", "renderer": "ANGLE (SwiftShader)"}, kept
    assert perf_words(kept) == "18.4 fps (worst 12); software-rendering", perf_words(kept)
    # A result without the block, or with something else in its place, has none.
    for other in ({}, {"perf": None}, {"perf": []}, {"perf": "fast"}, {"perf": 7}):
        assert perf_block(other) is None, other
    assert perf_words(None) == ""
    # Only numbers and codes pass; a renderer that is unknown is left out.
    odd = {"renderer": None, "browser": "", "perf": {"measuredS": 0, "fps": None, "ok": True, "note": "text", "nested": {"a": 1},
                                                    "huge": float("inf"), "nan": float("nan"), "long": 10 ** 400, "n" * 41: 1,
                                                    "not a name": 1, "browser": 7, "renderer": 7,
                                                    "findings": ["cpu-bound", 7, None, "x" * 41, {"code": "y"}, "<b>", "Not A Code", ""]}}
    assert perf_block(odd) == {"measuredS": 0, "findings": ["cpu-bound"]}, perf_block(odd)
    assert perf_words(perf_block(odd)) == "cpu-bound"
    assert perf_block({"perf": {"findings": "none"}}) == {"findings": []}
    assert perf_words({"findings": []}) == ""
    assert perf_words({"fps": 20.0, "findings": []}) == "20 fps"
    # Never more than a status file should carry.
    many = perf_block({"renderer": "r" * 1000, "perf": {**{f"n{i}": i for i in range(100)}, "findings": [f"code-{i}" for i in range(100)]}})
    assert len(many) == PERF_FIELDS + 2 and len(many["findings"]) == PERF_FINDINGS and len(many["renderer"]) == PERF_TEXT, many
    # What is kept survives strict JSON.
    json.dumps(kept, allow_nan=False)
    json.dumps(many, allow_nan=False)
    # Attempts: only a result that took more than one has them, and only texts pass.
    for one in ({}, {"attempts": 1}, {"attempts": True}, {"attempts": 0}, {"attempts": 11}, {"attempts": "2"}, {"attempts": 2.0}):
        assert attempts_of(one) is None, one
    two = {"attempts": 2, "earlierAttempts": [{"reached": "broken", "error": "the game ended (exited)\nwhile x", "seconds": 24}]}
    assert attempts_of(two) == (2, ["the game ended (exited) while x"]), attempts_of(two)
    odd_attempts = {"attempts": 3, "earlierAttempts": [{"error": 7}, "text", {"error": "e" * 1000}, {"error": "one too many"}]}
    assert attempts_of(odd_attempts) == (3, ["unknown", "unknown"]), attempts_of(odd_attempts)
    assert attempts_of({"attempts": 3, "earlierAttempts": [{"error": "e" * 1000}]}) == (3, ["e" * ATTEMPT_TEXT])
    assert attempts_of({"attempts": 2}) == (2, [])
    # Browsers: a Chromium result, or one that names no browser, is the game's
    # own; any other browser's is kept beside it under its name.
    for own in ({}, {"browser": "chrome-software"}, {"browser": "chrome"}, {"browser": None}):
        assert browser_of(own) is None, own
    assert browser_of({"browser": "firefox"}) == "firefox"
    # A browser nobody can name is not taken for Chromium.
    for odd in ({"browser": 7}, {"browser": "Fire Fox"}, {"browser": "Firefox"}, {"browser": "firefox_esr"}, {"browser": "../x"}, {"browser": "f" * 40}, {"browser": ""}, {"browser": ["firefox"]}):
        assert browser_of(odd) is False, odd
    titles = {"a": "A", "b": "B", "c": "C"}
    ran = lambda slug, browser, reached, expect="ingame", **more: (  # noqa: E731
        f"/r/{'' if browser in PRIMARY else browser + '/'}{slug}.json",
        {"slug": slug, "browser": browser, "pass": LEVELS.index(reached) >= LEVELS.index(expect), "expect": expect, "reached": reached, "seconds": 60, "commit": "c1", **more})
    found = [
        ran("a", "chrome-software", "ingame", perf={"fps": 20, "findings": []}, renderer="SwiftShader"),
        ran("a", "firefox", "menu", perf={"fps": 18, "findings": ["cpu-bound"]}, renderer="llvmpipe"),
        ran("b", "firefox", "ingame"),
        ran("b", "chrome-software", "ingame"),
        ran("c", "firefox", "ingame"),
        ran("zz", "firefox", "ingame"),  # not in the catalogue
        ("/r/odd/b.json", {"slug": "b", "browser": "Firefox", "pass": False, "reached": "broken"}),  # not a name: never b's own
        ("/r/none/c.json", {"slug": "c", "browser": "firefox", "pass": True, "reached": None}),  # newer: the test did not run
    ]
    pictures = {"/r/a.png", "/r/firefox/a.png", "/r/b.png", "/r/firefox/b.png", "/r/odd/b.png"}
    said = io.StringIO()
    with contextlib.redirect_stderr(said):  # what collect() leaves out, it says
        games, shots, commits = collect(found, titles, has_file=lambda path: path in pictures)
    assert "zz is not in the catalogue" in said.getvalue() and "c has more than one result in firefox" in said.getvalue(), said.getvalue()
    assert "'Firefox' is not a browser's name" in said.getvalue(), said.getvalue()
    assert sorted(games) == ["a", "b", "c"] and commits == {"c1"}, games
    # The game's own fields are Chromium's, whatever Firefox did.
    assert {k: v for k, v in games["a"].items() if k not in ("browsers", "passAll")} == {
        "pass": True, "expect": "ingame", "reached": "ingame", "seconds": 60, "shot": "shots/a.png",
        "perf": {"fps": 20, "findings": [], "browser": "chrome-software", "renderer": "SwiftShader"}}, games["a"]
    assert games["a"]["browsers"] == {"firefox": {
        "pass": False, "expect": "ingame", "reached": "menu", "seconds": 60, "shot": "shots/firefox/a.png", "error": "expected ingame, reached menu",
        "perf": {"fps": 18, "findings": ["cpu-bound"], "browser": "firefox", "renderer": "llvmpipe"}}}, games["a"]["browsers"]
    assert not passes(games["a"]) and passes(games["b"])
    assert games["a"]["passAll"] is False and games["a"]["pass"] is True and games["b"]["passAll"] is True
    # A passing run in another browser keeps no picture, though it had one.
    assert games["b"]["pass"] and games["b"]["shot"] == "shots/b.png" and games["b"]["browsers"]["firefox"]["shot"] is None
    assert shots == {"shots/a.png": "/r/a.png", "shots/firefox/a.png": "/r/firefox/a.png", "shots/b.png": "/r/b.png"}, shots
    # Firefox alone: the game has no result of its own and cannot pass; the
    # later of two Firefox results counts, and one without a level did not run.
    assert games["c"]["pass"] is False and games["c"]["reached"] is None and PRIMARY[0] in games["c"]["error"], games["c"]
    assert games["c"]["browsers"]["firefox"] == {"pass": False, "expect": None, "reached": None, "seconds": None, "shot": None, "error": "the test did not run"}
    assert not passes(games["c"])
    # A status of Chromium results only is what it was before there were browsers.
    plain, _, _ = collect([ran("a", "chrome-software", "ingame")], titles, has_file=lambda path: False)
    assert plain == {"a": {"pass": True, "expect": "ingame", "reached": "ingame", "seconds": 60, "shot": None, "passAll": True}}, plain
    assert passes(plain["a"])
    # With Firefox expected, a game that has only its Chromium run did not
    # pass: the job died before Firefox, and the status says so.
    alone, _, _ = collect([ran("a", "chrome-software", "ingame"), ran("b", "chrome-software", "ingame"), ran("b", "firefox", "ingame")],
                          titles, has_file=lambda path: False, expected=["firefox"])
    assert alone["a"]["pass"] is True and alone["a"]["passAll"] is False, alone["a"]
    assert alone["a"]["browsers"] == {"firefox": {"pass": False, "expect": "ingame", "reached": None, "seconds": None, "shot": None,
                                                  "error": "no result: the test did not run there"}}, alone["a"]
    assert alone["b"]["passAll"] is True and alone["b"]["browsers"]["firefox"]["pass"] is True
    assert browser_words(alone["a"]["browsers"]["firefox"]) == "**FAIL** not run"
    # More browsers than believable for one game are left out.
    with contextlib.redirect_stderr(said):
        crowd, _, _ = collect([ran("a", f"browser-{i}", "ingame") for i in range(BROWSERS + 3)], titles, has_file=lambda path: False)
    assert len(crowd["a"]["browsers"]) == BROWSERS, crowd
    assert browser_words(None) == "not run"
    assert browser_words(games["a"]["browsers"]["firefox"]) == "**FAIL** menu; 60 s; 18 fps; cpu-bound"
    assert browser_words(games["b"]["browsers"]["firefox"]) == "ingame; 60 s"
    assert note_of(games["a"]["browsers"]["firefox"]) == "expected ingame, reached menu" and note_of(games["b"]) == ""
    json.dumps(games, allow_nan=False)
    print("status.py self-test: ok")


def note_of(game):
    """What the table's last column says of one result: its error, and what stands out."""
    note = game.get("error", "")
    if game.get("better"):
        note = f"better than listed ({game['expect']}); update the catalogue entry" + (f". {note}" if note else "")
    if game.get("attempts"):
        note = f"{game['attempts']} attempts" + (f" (before: {'; '.join(game['earlierAttempts'])})" if game["earlierAttempts"] else "") + (f". {note}" if note else "")
    return note


def browser_words(other):
    """The run in another browser in a few words, for its column of the table."""
    if not other:
        return "not run"
    words = [("" if other["pass"] else "**FAIL** ") + (other["reached"] or "not run")]
    if other["seconds"] is not None:
        words.append(f"{other['seconds']} s")
    if perf_words(other.get("perf")):
        words.append(perf_words(other["perf"]))
    return "; ".join(words)


def cell(text):
    """Text that cannot break a markdown table row."""
    return " ".join(str(text).split()).replace("|", "\\|")


def main():
    if "--self-test" in sys.argv[1:]:
        self_test()
        return
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0], epilog="--self-test checks how results are taken over and needs none")
    parser.add_argument("results", help="folder with <slug>.json and <slug>.png, directly or in folders below it (one per game, one per browser)")
    parser.add_argument("--out", required=True, help="folder to write status.json and shots/ to")
    parser.add_argument("--browsers", default="", help="other browsers every game must have a run from, comma-separated (CI: firefox)")
    parser.add_argument("--commit", help="the commit the results are for")
    parser.add_argument("--summary", help="file to append the markdown table to")
    parser.add_argument("--allow-empty", action="store_true", help="write an empty status instead of failing when there are no results")
    args = parser.parse_args()
    if not os.path.isdir(args.results):
        sys.exit(f"no results folder at {args.results}")
    out = os.path.abspath(args.out)

    expected = [name.strip() for name in args.browsers.split(",") if name.strip()]
    for name in expected:
        if name in PRIMARY or not BROWSER_NAME.fullmatch(name):
            sys.exit(f"--browsers: {name!r} is not the name of another browser")

    titles = catalogue()
    games, shots, commits = collect(read_results(args.results, out), titles, expected=expected)

    if not games and not args.allow_empty:
        sys.exit(f"no test results under {args.results}")

    commit = args.commit or os.environ.get("GITHUB_SHA") or (commits.pop() if len(commits) == 1 else None)
    status = {
        "generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "commit": commit,
        "games": {slug: games[slug] for slug in sorted(games)},
    }

    # Start the shots folder afresh: a game that has no picture this time must
    # not keep one from an earlier run.
    shots_out = os.path.join(out, "shots")
    if os.path.isdir(shots_out):
        shutil.rmtree(shots_out)
    os.makedirs(shots_out)
    for place, source in shots.items():
        target = os.path.join(out, *place.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copyfile(source, target)
    with open(os.path.join(out, "status.json"), "w") as fh:
        json.dump(status, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    # The other browsers any game has a result from, each with a column.
    extra = sorted({name for game in games.values() for name in game.get("browsers", {})})
    passed = sum(1 for game in games.values() if passes(game))
    counts = ""
    if extra:
        each = [(PRIMARY[0], sum(1 for game in games.values() if game["pass"]))]
        each += [(name, sum(1 for game in games.values() if game.get("browsers", {}).get(name, {}).get("pass"))) for name in extra]
        counts = " in every browser (" + ", ".join(f"{name}: {count}" for name, count in each) + ")"
    table = [
        f"### Games: {passed} of {len(games)} passed" + counts + (f" ({len(titles) - len(games)} not tested)" if len(games) < len(titles) else ""),
        "",
        "| Game | Result | Expected | Reached | Seconds | Diagnostics | " + "".join(f"{name} | " for name in extra) + "Note |",
        "|---|---|---|---|---|---|" + "---|" * len(extra) + "---|",
    ]
    for slug in sorted(games, key=lambda s: titles[s].lower()):
        game = games[slug]
        word = "PASS" if passes(game) else "FAIL"
        reached = game["reached"] or "not run"
        note = note_of(game)
        cells = []
        said = ""
        for name in extra:
            other = game.get("browsers", {}).get(name)
            cells.append(browser_words(other))
            if other:
                said += f"  {name}: {other['reached'] or 'not run'}"
                if note_of(other):
                    note = (f"{note}. " if note else "") + f"{name}: {note_of(other)}"
        seconds = "" if game["seconds"] is None else game["seconds"]
        print(f"{word}  {slug}  {reached}" + (f" (expected {game['expect']})" if game["expect"] else "") + said + (f"  {note}" if note else ""))
        table.append(f"| {cell(titles[slug])} | {word.lower() if word == 'PASS' else '**FAIL**'} | {game['expect'] or '–'} | {reached} | {seconds} | {cell(perf_words(game.get('perf')))[:300]} | "
                     + "".join(f"{cell(text)[:300]} | " for text in cells) + f"{cell(note)[:300]} |")
    text = "\n".join(table) + "\n"
    print()
    print(text, end="")
    if args.summary:
        with open(args.summary, "a") as fh:
            fh.write(text)
    print(f"\nwrote {os.path.join(out, 'status.json')}: {len(games)} games, commit {commit or 'unknown'}", file=sys.stderr)


if __name__ == "__main__":
    main()
