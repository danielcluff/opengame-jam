#!/usr/bin/env bash
# Builds Box3D + our shim to WebAssembly. Output: dist/box3d.mjs + dist/box3d.wasm
# Requires the Emscripten SDK (https://emscripten.org). Set EMSDK or install at ~/emsdk.
set -euo pipefail
cd "$(dirname "$0")"
CONFIG="${1:-Release}"
if ! command -v emcc >/dev/null 2>&1; then
  # shellcheck disable=SC1091
  source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
fi
emcmake cmake -S . -B "build/$CONFIG" -G Ninja -DCMAKE_BUILD_TYPE="$CONFIG" >/dev/null
cmake --build "build/$CONFIG"
mkdir -p dist
cp "build/$CONFIG/box3d.mjs" "build/$CONFIG/box3d.wasm" dist/
ls -la dist
