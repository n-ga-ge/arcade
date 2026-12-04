#!/bin/bash
# Build the interpreter speed spike for native and WASM. Usage: build.sh native|wasm [extra flags]
# The WASM build has the ARM to WebAssembly recompiler in it (bench_wasm.js <seconds> <slice> 1).
# EKA2L1_SRC names another checkout of the fork than this one's eka2l1/ (a worktree has none).
if [ -n "$EKA2L1_SRC" ]; then
  # Resolved from where the caller stands, before this script changes folder.
  EKA2L1_SRC=$(cd "$EKA2L1_SRC" 2>/dev/null && pwd) || { echo "$(basename "$0"): EKA2L1_SRC names no folder" >&2; exit 2; }
fi
cd "$(dirname "$0")"; E=${EKA2L1_SRC:-../../eka2l1}/src/emu
[ -f $E/cpu/src/dyncom/arm_dyncom.cpp ] || { echo "build.sh: no fork sources at ${EKA2L1_SRC:-eka2l1/ of this checkout}" >&2; exit 2; }
SRCS="$E/common/src/bytes.cpp $E/cpu/src/dyncom/*.cpp $E/cpu/src/dyncom/vfp/*.cpp"
INC="-Ishim -I$E/cpu/include -I$E/common/include"
mkdir -p out
case "$1" in
  native) shift; g++ -std=c++20 -O3 -DNDEBUG -w $INC bench.cpp $SRCS -o out/bench_native "$@";;
  wasm) shift; . ../env.sh; JIT=$(ls $E/cpu/src/dyncom/wasmjit/*.cpp 2>/dev/null); em++ -std=c++20 -O3 -DNDEBUG -w $INC bench.cpp $SRCS $JIT -o out/bench_wasm.js -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sALLOW_TABLE_GROWTH=1 -sENVIRONMENT=node "$@";;
esac
