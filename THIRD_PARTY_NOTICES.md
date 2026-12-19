# Third-party notices

Code and assets shipped in the game build. Every entry must be licensed for browser distribution.
Dev-only tools (Vite, TypeScript, the MCP SDK, the Ink compiler used at build time) don't ship and aren't listed.

| Component | Version | License | Copyright | Used for |
|---|---|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | 0.184.0 | MIT | © 2010-2026 three.js authors | Rendering (WebGPU), TSL shaders, post-processing |
| [Draco](https://github.com/google/draco) decoder (`content/decoders/draco/`, from three.js `examples/jsm/libs/draco/gltf`) | 1.5.x | Apache-2.0 | © Google LLC | Decoding Draco-compressed model geometry |
| [Basis Universal](https://github.com/BinomialLLC/basis_universal) transcoder (`content/decoders/basis/`, from three.js `examples/jsm/libs/basis`) | as shipped with three.js 0.184.0 | Apache-2.0 | © Binomial LLC | Transcoding KTX2 (UASTC / ETC1S) model textures to GPU formats |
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
| `art/weapons/{disintegrator,brute-force,memory-leak,packet-burst,kill-process,buffer-overflow}-game.glb` | Tripo H3.5 image-to-3D (via fal.ai), cleaned up by `art/weapons/export-generated-guns.py` | Our concept sheets in `art/weapons/concepts/` (Nano Banana 3 via fal.ai) | Disintegrator, Brute Force, Memory Leak, Packet Burst, Kill Process and Buffer Overflow held weapons |
| `art/weapons/disintegrator-platform-game.glb` | Tripo H3.5 image-to-3D (via fal.ai), cleaned up by `art/weapons/export-disintegrator-platform.py` (energy core and containment glass split in Blender) | Our concept sheet `art/weapons/generated/disintegrator-platform-concept-c.png` (Nano Banana 3 via fal.ai) | Giant Disintegrator weapon platform set piece |
| `art/props/sky-claw/sky-claw-game.glb` | Tripo H3.5 image-to-3D (via fal.ai), cleaned up by `art/props/sky-claw/export-sky-claw.py` (amber emission map, cable added in Blender) | Our concepts in `art/props/sky-claw/concepts/` (Nano Banana 3 via fal.ai; `c4-amber-a.png` restyles concept 4 in the Disintegrator's colours) | Giant sky claw set piece |
| `art/props/ammo-drop/ammo-canister-game.glb` | Seed3D 3.0 image-to-3D (via fal.ai), cleaned up by `art/props/ammo-drop/export-ammo-canister.py` (matte finish, pale-cyan core/seam emission map) | Our concept `art/props/ammo-drop/concepts/4-canister.png` (Nano Banana 3 via fal.ai) | Generic ammo pickup (charge canister) |
| `art/characters/character-assembly-39-game.glb` | Meshy, assembled, retopologized and rigged in Blender | Generated in Meshy for this game | Player character |
| `art/characters/clinic-lily.glb` | Meshy, posed and cloth-baked by `art/characters/export-clinic.py` | Its own Meshy generation from separate concept art of the same character (dark hair, her own clothes), made for this game | Main menu clinic scene |
| `art/characters/{companion-sentinel,enemy-sentinel,crimson-sentinel,crimson-sentinel-spider,crimson-tripod-sentinel}-game.glb` | Meshy, cleaned up in Blender | Generated in Meshy for this game | Companion and enemies |
| `art/characters/emberclaw-leviathan-game.glb` | Meshy, rigged in Blender | Generated in Meshy for this game | Emberclaw Leviathan boss |
| `art/characters/{celestial-shellcrab,emberwing-spire}-game.glb` | Meshy, cleaned up in Blender | Generated in Meshy for this game | Crawler and seahorse adds in the boss fight |
| Player hair (in `character-assembly-39-game.glb`) | Grown with [HairHarpy 2](https://github.com/Rackta/HairHarpy) 2.0.2 (`art/characters/hair/character-20-hair.py`); the tool is not shipped, its license allows using it and the meshes made with it are ours | Made for this game | Player hair |
| Character animations (baked into the models above) | Keyframed animation written by ChatGPT, plus motion capture | Mocap recorded by the author on video with our own recorder (`tools/mocap/`, Apple Vision 3D body pose), keyframes generated for this game | Player, companion, enemy and boss animation |
| Sound effects in `art/audio/*-batch/` (except `coupling-batch`), `art/audio/first-pass/`, `art/audio/second-pass/` | ElevenLabs Sound Effects v3 (`eleven_text_to_sound_v3`, via ElevenLabs MCP), trimmed and leveled | Generated for this game from our own prompts; prompts and edits in each folder's `manifest.json` | Weapons, enemies, boss, movement, pickups, UI and world sounds |
| `art/audio/coupling-batch/` and `art/audio/slam-batch/` | fal.ai MCP — ElevenLabs Sound Effects V3 (`elevenlabs/sound-effects/v3`), trimmed and leveled | Generated for this game from our own prompts via fal.ai; prompts, fal request IDs, source URLs and edits in each folder's `manifest.json` | Twelve weapon-switch audition takes (warm synth tuck, deep magnetic latch, pneumatic air-seal; warm synth tuck refined A in game) and Emberclaw arena-slam sounds (huge splash A/B, huge glass clunk A/C, big glass crack C/B/A; nine audition takes, selected takes in game) |
| Music in `art/audio/music/loops/` | ElevenLabs Music (`eleven_music_v2_5`), silence-trimmed into loops | Generated for this game from our own prompts; prompts in `art/audio/music/*/manifest.json`, trims in `art/audio/music/loops/manifest.json` | Menu, zone and surf music |
| Voice lines in `art/audio/voice/` | ElevenLabs text to speech (`eleven_v4`): "Chloe" (player) and "Grant" (companion) from the ElevenLabs voice library | Lines written for this game (`content/story/`); takes and directions in each folder's `manifest.json` | Player and companion dialogue, barks and reactions |

Not shipped (dev builds only): the Neon Thornburst and Celestial Manta boss models (also Meshy; the Garbage Collector is built in code).
The mocap tool's own models (Apple Vision, whisper.cpp `base.en`, Silero VAD) run only on the author's machine to
process recordings and are not part of the game.

## Own libraries

Written by the game's author before the jam and reused here as general-purpose code (allowed by the jam rules).
Not third-party, listed so the build's contents are complete.

| Component | Version | License | Used for |
|---|---|---|---|
| [elate-particles](https://github.com/danielcluff/elate-particles) | git submodule (`vendor/elate-particles`) | GPL-3.0-or-later (author's own copyright) | Particle effects |
