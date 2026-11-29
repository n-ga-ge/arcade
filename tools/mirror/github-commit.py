#!/usr/bin/env python3
"""Find the GitHub copy of a forge commit, for links a visitor can follow.

  python3 -I tools/mirror/github-commit.py [REV] [--repo OWNER/NAME] [--branch B] [--wait S]
  python3 -I tools/mirror/github-commit.py --self-test

The mirror (docs/mirror.md) rewrites every commit, so a commit ID from the
forge does not exist on GitHub, and a link such as
https://github.com/n-ga-ge/arcade/commit/<forge ID> leads nowhere. The rewrite
keeps each commit's author and committer times and its subject (a commit ID
quoted in it is replaced by one of the same length), so the copy is the commit
on the GitHub branch with the same two times and the same subject, hexadecimal
runs aside.

Prints the GitHub commit ID of REV (default HEAD) and exits 0, or prints
nothing and exits 1 when the branch's newest 100 commits have no such commit:
the mirror has not run yet, failed, or the commit is not on the branch (a
pull request). --wait asks again every 30 seconds for that long, because the
mirror runs beside CI. Any error in reaching GitHub also exits 1 with a
message: the caller then leaves the link out.

Environment: GITHUBTOKEN (optional, a GitHub token for the higher rate limit).
It reads neither GITHUB_API_URL nor GITHUB_TOKEN: inside a Forgejo Actions job
those name the forge's own API and the forge's token, and the forge's token
must never be sent to GitHub. The first run with them (916) asked the forge
for GitHub's commits and got 404.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

HEX = re.compile(r"\b[0-9a-f]{7,40}\b")


def key(author, committer, subject):
    """What a commit and its copy share: both times in seconds, the subject without IDs."""
    return (int(author), int(committer), HEX.sub("#", subject.strip()))


def forge_key(rev):
    out = subprocess.run(["git", "log", "-1", "--format=%at%n%ct%n%s", rev, "--"],
                         capture_output=True, text=True, check=True).stdout.split("\n", 2)
    return key(out[0], out[1], out[2])


def seconds(iso):
    return int(datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def github_commits(api, repo, branch, token):
    request = urllib.request.Request(f"{api.rstrip('/')}/repos/{repo}/commits?sha={branch}&per_page=100",
                                     headers={"Accept": "application/vnd.github+json", "User-Agent": "arcade-github-commit"})
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def find(commits, wanted):
    for item in commits:
        commit = item.get("commit") or {}
        try:
            got = key(seconds(commit["author"]["date"]), seconds(commit["committer"]["date"]),
                      (commit.get("message") or "").split("\n", 1)[0])
        except (KeyError, TypeError, ValueError):
            continue
        if got == wanted:
            return item.get("sha")
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("rev", nargs="?", default="HEAD")
    parser.add_argument("--repo", default="n-ga-ge/arcade")
    parser.add_argument("--branch", default="main")
    parser.add_argument("--wait", type=float, default=0)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    try:
        wanted = forge_key(args.rev)
    except (subprocess.CalledProcessError, IndexError, ValueError) as error:
        print(f"github-commit: cannot read {args.rev}: {error}", file=sys.stderr)
        return 1
    api = "https://api.github.com"
    token = os.environ.get("GITHUBTOKEN", "")
    deadline = time.monotonic() + args.wait
    while True:
        try:
            sha = find(github_commits(api, args.repo, args.branch, token), wanted)
        except (OSError, urllib.error.URLError, ValueError) as error:
            print(f"github-commit: GitHub did not answer: {error}", file=sys.stderr)
            sha = None
        if sha:
            print(sha)
            return 0
        if time.monotonic() >= deadline:
            print(f"github-commit: {args.rev} is not among the newest commits of {args.repo} {args.branch}", file=sys.stderr)
            return 1
        time.sleep(30)


def self_test():
    at = "2026-11-27T11:52:14Z"
    t = seconds(at)
    commits = [
        {"sha": "a" * 40, "commit": {"author": {"date": at}, "committer": {"date": at}, "message": "Other subject"}},
        {"sha": "b" * 40, "commit": {"author": {"date": "2026-11-27T11:52:15Z"}, "committer": {"date": at}, "message": "Pin eka2l1 at 1234567"}},
        {"sha": "c" * 40, "commit": {"author": {"date": at}, "committer": {"date": at}, "message": "Pin eka2l1 at 89abcde\n\nbody"}},
        {"sha": "d" * 40, "commit": None},
    ]
    assert seconds("2026-11-27T13:52:14+02:00") == t
    # the quoted ID differs in the copy, the times decide
    assert find(commits, key(t, t, "Pin eka2l1 at 2ef6470")) == "c" * 40
    assert find(commits, key(t, t, "Other subject")) == "a" * 40
    assert find(commits, key(t, t, "Not there")) is None
    assert find(commits, key(t + 1, t, "Other subject")) is None
    assert key(1, 2, " Revert 0123456789abcdef0123456789abcdef01234567 ") == (1, 2, "Revert #")
    print("github-commit: self-test passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
