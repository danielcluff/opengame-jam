# @game/box3d-wasm

[Box3D](https://github.com/erincatto/box3d) (MIT, Erin Catto) compiled to WebAssembly, with a flat C shim and a
TypeScript wrapper.

- `box3d/`: upstream submodule (pinned commit)
- `src/shim.c`: flat C API (`bx_*`). Int handles for bodies and shapes, results in a shared scratch buffer
- `src/index.ts`: `Physics` class (the only thing game code should import)
- `dist/`: **committed** build output (`box3d.mjs` + `box3d.wasm`), so the game builds without emsdk

## Build

Requires the [Emscripten SDK](https://emscripten.org) (looked for at `$EMSDK` or `~/emsdk`), CMake ≥ 3.22 and Ninja.

```bash
pnpm build:wasm      # from the repo root (or ./build.sh [Release|Debug])
pnpm test:wasm       # Node smoke test: falling box, ray cast, capsule sliding on a 60° ramp
```

Build settings: single-threaded (Box3D is added as a subproject, so upstream's pthread flags don't apply),
wasm SIMD (`-msimd128`, using Box3D's SSE2 path), memory growth on, no filesystem. Size: ~580 KB raw, ~235 KB gzip.

## Adding an API

1. Add an `EXPORT` function to `src/shim.c` (flat args, no structs by value; results go to `g_scratch`).
2. Add a method to `Physics` in `src/index.ts` that reads the scratch layout.
3. `pnpm build:wasm` and commit `dist/`.
