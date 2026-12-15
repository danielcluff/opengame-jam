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

## Own libraries

Written by the game's author before the jam and reused here as general-purpose code (allowed by the jam rules).
Not third-party, listed so the build's contents are complete.

| Component | Version | License | Used for |
|---|---|---|---|
| [elate-particles](https://github.com/danielcluff/elate-particles) | git submodule (`vendor/elate-particles`) | GPL-3.0-or-later (author's own copyright) | Particle effects |
