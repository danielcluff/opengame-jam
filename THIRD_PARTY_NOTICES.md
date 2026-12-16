# Third-party notices

Code and assets shipped in the game build. Every entry must be licensed for browser distribution.
Dev-only tools (Vite, TypeScript, the MCP SDK, the Ink compiler used at build time) don't ship and aren't listed.

| Component | Version | License | Copyright | Used for |
|---|---|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | 0.184.0 | MIT | © 2010-2026 three.js authors | Rendering (WebGPU), TSL shaders, post-processing |
| [Box3D](https://github.com/erincatto/box3d) | git submodule | MIT | © 2026 Erin Catto | Physics (compiled to WebAssembly) |
| [inkjs](https://github.com/y-lohse/inkjs) | 2.4.0 | MIT | © 2017 inkle Ltd. | Dialogue runtime (Ink stories) |
| [Valibot](https://github.com/fabian-hiller/valibot) | 1.5.0 | MIT | © Fabian Hiller | Zone file validation |
| [three-pinata](https://github.com/dgreenheck/three-pinata) (`@dgreenheck/three-pinata`) | 2.0.1 | MIT | © 2023 Daniel Greenheck | Voronoi fracturing: enemy death pieces, the shattering glass bowl |
| [@opengamehq/sdk](https://www.npmjs.com/package/@opengamehq/sdk) | 0.5.1 | Apache-2.0 | © OpenGame | OpenGame platform: ready signal, host pause and mute |

The full license texts are in each package (`node_modules/<package>/LICENSE`, `packages/box3d-wasm/box3d/LICENSE`).

## Generated assets

Made for this game with generative tools. The author owns the outputs under the providers' terms; no third-party
work is included.

| Asset | Tool | Source | Used for |
|---|---|---|---|
| `art/weapons/{brute-force,memory-leak,packet-burst,kill-process,buffer-overflow}-game.glb` | Tripo H3.5 image-to-3D (via fal.ai), cleaned up by `art/weapons/export-generated-guns.py` | Our concept sheets in `art/weapons/concepts/` (Nano Banana 3 via fal.ai) | Brute Force, Memory Leak, Packet Burst, Kill Process and Buffer Overflow held weapons |
| `art/characters/clinic-lily-source.glb`, `art/characters/clinic-lily.glb` | Hyper3D Rodin v2.5 image-to-3D (via fal.ai); nose and lips regrafted from our earlier Midnight Lily model, posed by `art/characters/pose-clinic-lily.py` | Our main menu concept art | The girl on the table in the main menu |

## Own libraries

Written by the game's author before the jam and reused here as general-purpose code (allowed by the jam rules).
Not third-party, listed so the build's contents are complete.

| Component | Version | License | Used for |
|---|---|---|---|
| [elate-particles](https://github.com/danielcluff/elate-particles) | git submodule (`vendor/elate-particles`) | GPL-3.0-or-later (author's own copyright) | Particle effects |
