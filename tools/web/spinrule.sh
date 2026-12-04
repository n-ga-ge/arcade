#!/bin/bash
# The rule that rests a guest thread waiting on the clock in a loop, against
# made-up guests (spinrule.cpp): builds it with the host's compiler, or for
# Node with Emscripten when there is none, and runs it. Exit status 0 when
# the rule holds. docs/testing.md has what it covers.
# EKA2L1_SRC names another checkout of the fork than this one's eka2l1/ (a worktree has none).
set -e
if [ -n "$EKA2L1_SRC" ]; then
  EKA2L1_SRC=$(cd "$EKA2L1_SRC" 2>/dev/null && pwd) || { echo "$(basename "$0"): EKA2L1_SRC names no folder" >&2; exit 2; }
fi
cd "$(dirname "$0")"; E=${EKA2L1_SRC:-../../eka2l1}/src/emu
if [ ! -f $E/common/include/common/webdiag/speed.h ]; then
  echo "spinrule: no fork sources at ${EKA2L1_SRC:-eka2l1/ of this checkout} (docs/building.md says how to check them out)" >&2; exit 2
fi
if [ ! -f $E/common/include/common/webdiag/spin.h ]; then
  # A fork commit from before the rest: nothing to test.
  echo "spinrule: the fork checked out here has no rest for spinning threads (common/webdiag/spin.h); nothing to test"; exit 0
fi
OUT=${SPINRULE_OUT:-results/spinrule}
mkdir -p "$OUT"
FLAGS="-std=c++20 -O1 -Wall -Wextra -I$E/common/include"
if command -v g++ > /dev/null; then
  g++ $FLAGS spinrule.cpp -o "$OUT/spinrule"
  exec "$OUT/spinrule"
fi
. ../env.sh
em++ $FLAGS spinrule.cpp -o "$OUT/spinrule.js" -sENVIRONMENT=node
exec node "$OUT/spinrule.js"
