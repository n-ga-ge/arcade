#!/bin/bash
# Fetch the saves some multiplayer sessions start from into private/tests/net/,
# where their session files read them (tools/web/net-sessions/README.md, "A
# game that needs progress").
#   tools/ci/fetch-net-saves.sh
#
# A save is a game's data, so the saves are kept in n-ga.ge/private
# (tests/net/) and never in this repository. FORGE_TOKEN in the environment is
# a token of the forge that can read that repository, and FORGE_URL is the
# forge's address (CI passes its own). The token goes in a header read from a
# file, never on a command line. Without them, or when a fetch fails, the
# sessions that need a save fail with a message that says so, and the others
# run.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
OUT="$ROOT/private/tests/net"

if [ -z "${FORGE_TOKEN:-}" ] || [ -z "${FORGE_URL:-}" ]; then
  echo "fetch-net-saves.sh: FORGE_TOKEN or FORGE_URL is not set: sessions that need a save will fail"
  exit 0
fi
mkdir -p "$OUT"
header=$(mktemp)
listing=$(mktemp)
trap 'rm -f "$header" "$listing"' EXIT
printf 'Authorization: token %s\n' "$FORGE_TOKEN" > "$header"
API="$FORGE_URL/api/v1/repos/n-ga.ge/private"
if ! curl -fsS --retry 3 -H @"$header" -o "$listing" "$API/contents/tests/net?ref=main"; then
  echo "::warning::fetch-net-saves.sh: could not list tests/net in n-ga.ge/private: sessions that need a save will fail"
  exit 0
fi
python3 -I -c 'import json, sys
for entry in json.load(open(sys.argv[1])):
    if entry.get("type") == "file": print(entry["name"])' "$listing" | while read -r name; do
  case "$name" in *[!A-Za-z0-9._-]*) echo "fetch-net-saves.sh: skipping a name it does not expect: $name"; continue ;; esac
  if curl -fsS --retry 3 -H @"$header" -o "$OUT/$name.part" "$API/media/tests/net/$name?ref=main"; then
    mv "$OUT/$name.part" "$OUT/$name"
    echo "fetch-net-saves.sh: $name, $(stat -c %s "$OUT/$name") bytes"
  else
    rm -f "$OUT/$name.part"
    echo "::warning::fetch-net-saves.sh: could not fetch tests/net/$name from n-ga.ge/private"
  fi
done
