#!/bin/bash
# The recompiler against the interpreter: builds difftest.cpp for WebAssembly and runs it
# under Node. Usage: difftest.sh [seed] [cases] [one case's number, or -1] [trace]
# Exit status 0 when every case agrees. docs/testing.md has what it covers.
# EKA2L1_SRC names another checkout of the fork than this one's eka2l1/ (a worktree has none).
set -e
if [ -n "$EKA2L1_SRC" ]; then
  # Resolved from where the caller stands, before this script changes folder.
  EKA2L1_SRC=$(cd "$EKA2L1_SRC" 2>/dev/null && pwd) || { echo "$(basename "$0"): EKA2L1_SRC names no folder" >&2; exit 2; }
fi
cd "$(dirname "$0")"; E=${EKA2L1_SRC:-../../eka2l1}/src/emu
if [ ! -f $E/cpu/src/dyncom/arm_dyncom.cpp ]; then
  echo "difftest: no fork sources at ${EKA2L1_SRC:-eka2l1/ of this checkout} (docs/building.md says how to check them out)" >&2; exit 2
fi
if [ ! -d $E/cpu/src/dyncom/wasmjit ]; then
  # A fork commit from before the recompiler: nothing to hold against the interpreter.
  echo "difftest: the fork checked out here has no recompiler (cpu/src/dyncom/wasmjit); nothing to test"; exit 0
fi
. ../env.sh
SRCS="$E/common/src/bytes.cpp $E/cpu/src/dyncom/*.cpp $E/cpu/src/dyncom/vfp/*.cpp $E/cpu/src/dyncom/wasmjit/*.cpp"
INC="-Ishim -I$E/cpu/include -I$E/common/include"
mkdir -p out
# Built again when a source it is made of is newer, or the flags changed.
FLAGS="-std=c++20 -O2 -DNDEBUG -DEKA2L1_DYNCOM_DIFFTEST=1 -w $DIFFTEST_FLAGS"
if [ ! -f out/difftest.js ] || [ "$(cat out/difftest.flags 2>/dev/null)" != "$FLAGS" ] ||
   [ -n "$(find difftest.cpp difftest.sh guest_arm.h guest_thumb.h shim $E/cpu/src $E/cpu/include $E/common/include/common $E/common/src/bytes.cpp -newer out/difftest.js -type f | head -1)" ]; then
  em++ $FLAGS $INC difftest.cpp $SRCS -o out/difftest.js \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=160MB -sALLOW_TABLE_GROWTH=1 -sENVIRONMENT=node
  echo "$FLAGS" > out/difftest.flags
fi
# The ARM runtime's division, for the cases that hold the recompiler's written-out code
# against the firmware's routine: its bytes from the N-Gage 2.0 phone's ROM image, when
# the main checkout's testdata has the device archive (nothing of it is kept).
DIVISION=$(python3 -I phonecode.py 0x80191968 0x190 2>/dev/null) || DIVISION=
exec node out/difftest.js "$@" ${DIVISION:+division=$DIVISION}
