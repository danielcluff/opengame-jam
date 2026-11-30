# Technical Plan

## Hard constraints (from the jam rules)

| Constraint | Source | Impact |
|---|---|---|
| Static build, `index.html` at root, desktop browser, mouse + keyboard | rules | Vite static build. No server needed to play. |
| **Render something within 30 s** (hard fail) | rules | Show a loading screen/title on frame 1 and load the WASM and assets after it. |
| <50 MB before first playable frame, <10 s to playable (warnings) | rules | Hub + first connector in the initial bundle; everything else streams. Emit `og:ready` when playable. |
| <1.2 GB peak memory, ≥45 fps median at 1080p (warnings) | rules | Unload zones that are far away. Cap particle budgets. Perf HUD from day 1. |
| Must fill 1920×1080, 1366×768, 2560×1440, 3440×1440 (ultrawide), 1024×640 | rules | Resize handling, aspect-aware FOV (Hor+), UI anchored to edges. |
| No relative `../` / absolute paths, ≤25k files | rules | Vite `base: './'`. |
| Created during the jam (Nov 17 – Dec 18, 2026). Libraries and tools are fine | rules | Keep commit history clean and frequent. It's our evidence. |
| Agents must ask before deploy/publish | jam agent prompt | MCP deploy tool requires explicit human approval. |

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Language / build | TypeScript + Vite, pnpm workspaces | |
| Renderer | three.js **r184**, `WebGPURenderer` | Pinned by the particle lib. WebGPURenderer falls back to its WebGL2 backend automatically. **All custom shaders in TSL** so they run on both backends. |
| Physics | **Box3D** (erincatto/box3d, MIT, C17) → WASM via Emscripten | Our own binding layer. See below. |
| Visual soft-body / cloth / fluid | `dgreenheck/threejs-particle-fluids` (MIT) | **WebGPU only, no WebGL fallback.** Visual only. Turned off when WebGPU is unavailable. |
| Characters | Skinned glTF + our own TSL toon material | See [Character & animation pipeline](#character--animation-pipeline). |
| Dialogue | `inkjs` (Ink runtime, MIT) | Writing in `.ink`. Flags live in Ink variables. |
| Audio | WebAudio (thin wrapper) or Howler | Positional SFX. Stream music. |
| UI | DOM/CSS overlay (HUD, dialogue wheel, menus) | Easier to iterate than in-canvas UI. |
| Agent tooling | MCP server (Node, `@modelcontextprotocol/sdk`) | See [Editor & MCP](#editor--mcp). |

### Repo layout (proposed)

```
packages/
  box3d-wasm/      # Emscripten build of box3d + TS bindings (git submodule of upstream box3d)
  engine/          # renderer setup, ECS-lite, physics wrapper, streaming, input, audio
  game/            # player controller, weapons, enemies, bosses, story, UI
  editor/          # in-browser editor (loaded only in dev builds)
  mcp-server/      # MCP server: bridges agents ↔ running editor/game + file-level tools
content/
  zones/<zone-id>/zone.json   # entities, spawns, triggers, links to neighbours
  zones/<zone-id>/*.glb
  story/*.ink
  prefabs/*.json
docs/
```

## Physics: Box3D in WASM

- Build with `emcmake cmake -DBOX3D_SAMPLES=OFF`. Box3D compiles SSE2 paths to WASM SIMD. Ship `-msimd128`
  (all current desktop browsers support it).
- **Bindings:** a small C shim with flat functions (`createBody`, `addHull`, `castShape`, `step`, ...) exported via
  `EMSCRIPTEN_KEEPALIVE`, plus a hand-written TS wrapper. Batch transforms out through a shared
  `Float32Array` view of WASM memory (one copy per frame, no per-body calls). Embind isn't needed.
- **Threads:** the build should work single-threaded first. WASM threads need `SharedArrayBuffer`, which needs
  COOP/COEP headers on the host. The rules say threaded builds are allowed, but we don't know yet whether OpenGame
  serves those headers. **Test with an early private deploy** before spending time on it. A small number of bodies
  doesn't need threads anyway.
- **Spike result (Nov 18):** done and working. See `packages/box3d-wasm`. 580 KB wasm (235 KB gzip), 8 ms to init,
  ~0.03 ms per player tick. Static meshes, dynamic boxes, ray/shape casts, explosions and the capsule mover all
  work in the browser on the WebGPU renderer. Surfing works with the mover: velocity clipped to the ramp plane, as in Quake.
  Rapier fallback not needed so far.
- **WebGPU for Box3D: recommend cutting it.** Porting a rigid-body solver to compute shaders is a research project,
  not a jam task. Our scenes are small for the physics engine (one player, ≤200 mobs, debris). GPU budget goes to
  rendering and the visual particle sim instead.

### What Box3D is used for

| Use | How |
|---|---|
| Static world collision | Triangle meshes / hulls built from zone geometry (exported collision meshes, simplified). |
| Player movement | **Not a rigid body.** Kinematic: shape casts + Box3D's character mover / plane solver. |
| Projectiles | Ray / shape casts per tick (hitscan and fast rockets), or CCD sensors for slow ones. |
| Enemy & boss hitboxes | Kinematic capsules/hulls bound to skeleton bones. Each shape has user data → `{entity, part, armorLayer}`. |
| Destruction / debris | Broken armor plates become dynamic bodies with impulses. Sleep and despawn. |
| Triggers | Sensors for pads, zone boundaries, checkpoints, dialogue triggers. |
| Camera | Sphere cast for spring-arm collision. |

## Player controller

Quake-style "pmove" at a **fixed tick (e.g. 125 Hz or 60 Hz)** with render interpolation, so movement is frame-rate
independent (unlike Q3's famous 125 fps quirks).

- `accelerate(wishdir, wishspeed, accel)`: the Q3 formula. Air-strafe gains come from capping only the projection onto wishdir.
- Ground check: shape cast down. **Walkable if `normal.y ≥ 0.7`.** Otherwise the player is "airborne".
  This is what makes surfing work: on a steep ramp you're in air-move and velocity is clipped against the ramp plane.
- `clipVelocity(v, n, overbounce=1.0)` for slides. Collide-and-slide loop (Box3D mover / plane solve, up to 4 planes).
- Surface params per material: friction (skate surfaces ≈ 0), accel multipliers.
- Pads: jump pad = solve the launch velocity to hit a target point. Accel pad = add along a direction, clamped.
- Splash knockback applies to self (rocket jumping).
- Tuning lives in a JSON table that the editor and MCP can live-edit.
- **Movement test map** from day 2. It's the most important feel test in the whole project.

## Combat systems

- **Weapons:** data-driven defs (fire rate, projectile type, damage, splash, knockback, ammo). Hitscan = ray cast.
  Projectiles = pooled entities stepped in the physics tick.
- **Damage model:** `Health` component with optional `parts[]`. Each part has HP, armor layer, and `exposes[]` (parts
  that become hittable once this one breaks), plus weak-point multipliers.
- **Enemy AI:** simple state machines (idle → chase → attack). Walkers use navigation over a coarse grid or
  waypoint graph per arena (no navmesh library unless needed). Flyers use steering behaviours. Swarms run on a
  separate cheap path: instanced meshes and a simple update with no per-mob physics body, only overlap queries in batches.
- **Bosses:** scripted phase machine + animation timeline. Hitbox shapes follow bones. Armor plates are separate
  meshes that detach into debris.

## World streaming

- The world is one **shared coordinate space** cut into **zones**. Each zone has a `zone.json` (entities, collision
  refs, spawns, triggers, `neighbours[]`, optional `bounds`) and its GLBs.
- `World` (`packages/engine/src/world.ts`) keeps the current zone + its neighbours loaded; other zones unload 3 s after
  they stop being needed. The current zone is the one whose bounds contain the player (stay in the current one while
  inside it; otherwise the smallest containing zone). The boundary defaults to the geometry's box plus a 10 m gutter on
  every side (`ZONE_GUTTER`), ignoring jump pad targets and editor-only helpers; the editor draws the same box.
- Loading = fetch + validate, then entities are built over several frames (3 ms budget per frame, nearest zone first).
  If the player gets inside a zone that's still building, the rest is built at once.
- Game systems read every loaded zone through the `ZoneSet` interface and key per-entity state by
  `EntityInstance.key` (`"<zone>/<id>"`), since ids are only unique within a zone. Enemies from a spawner whose zone
  unloads are removed (an unfinished wave restarts when the zone returns; a cleared one stays cleared).
- Respawn checkpoint = the last zone entered that has a `spawn` entity.
- Editor: the whole world is shown. Every zone's boundary is drawn (grid when loaded, outline when not; unloaded
  zones' boundaries are estimated from their data), and zones whose boundary is within the load range (toolbar,
  default 250 m, measured across the ground, drawn as a ring under the camera) stream in. The zone
  list comes from the dev endpoint `__editor/zones`. Selecting a zone (toolbar picker / outliner top row) moves or
  rotates all of it with the gizmo, which is how zones get placed relative to each other.
- Unloaded zones' data stays in memory, so unsaved live edits (editor/MCP) survive streaming out and back in.
  GLB meshes are what unloading frees. Worker-side decode comes with the art pipeline.
- **Connectors are the loading corridors.** Each surf route takes long enough to hide loading the arena at its end.
- Initial download = shell + hub + one connector. Target <50 MB.
- Assets: glTF with meshopt compression, KTX2 textures (Basis), audio as Opus/AAC streams.
- If world extents get large (>~5 km), add floating-origin rebasing at zone boundaries. Probably not needed.

## Character & animation pipeline

Our own character designs, generated into 3D and animated with self-recorded motion capture.

```
Concept art (fal.ai, hand-drawn or both) → front/side/back turnaround sheet
  → Meshy image-to-3D (prompt for flat, unlit, anime-style colors: no baked shading)
  → Blender cleanup: fix topology, separate hair/face/body materials, check scale (1 unit = 1 m)
  → Rig: standard humanoid skeleton (Meshy auto-rig or Mixamo). All humanoids share ONE bone naming scheme
  → Mocap (self-recorded) → retarget onto the rig in Blender → clean up keys, make loops
  → Export GLB (meshopt) with named clips → runtime toon material + outlines
```

- **Mocap:** single-camera, video-based capture (e.g. Rokoko Vision, DeepMotion, Move.ai, or open-source
  MediaPipe-pose → BVH). Record a webcam/phone video of yourself and get BVH/FBX out. Expect foot sliding and
  jitter. Plan on cleanup in Blender, and lock feet on locomotion loops.
- **Shot list for the player** (keep it short; the procedural parts cover the rest):
  idle, run fwd/back/strafe (blend space), jump start, airborne, land, surf lean L/R, skate crouch, fire (upper-body
  layer), weapon swap, hit react, death, a few dialogue gestures.
- **Procedural over captured:** aim (upper-body look-at toward the crosshair), surf/air lean from velocity, and
  head look-at in dialogue are done at runtime. That needs fewer clips and fits fast Quake movement better.
- **Companion:** a floating drone/hologram. Mostly procedural (bob, look-at, emissive pulses) and needs little or no mocap.
- **Enemies/bosses:** non-human designs are cheaper to animate procedurally or with hand keyframes than with mocap.
  Bosses = rigid segments on bones + scripted timelines.
- **Faces:** anime faces read best with texture/UV-swapped expressions (eyes and mouth sprites) instead of facial
  rigs. Cheap and on-style.

## Rendering

- Toon pipeline: TSL toon ramp + rim light + optional shade-color texture, inverted-hull outlines (or a post
  outline pass using depth and normals, whichever performs better). Used for characters, enemies and props.
- World: emissive TSL materials (animated grids, scrolling data lines, fresnel edges), instancing everywhere.
- Post: bloom + tone mapping via three's TSL post-processing. Resolution scale slider + auto-scale on low FPS.
- Particle lib: one `Simulation` per active zone with a small particle budget. Pause it when offscreen or out of zone.
- Quality presets: Low (no particle sim, half-res bloom), Medium, High.

## Editor & MCP

**Goal:** you and agents build levels in the same tool, and the runtime is the editor (WYSIWYG, same renderer).

**In-browser editor** (dev builds only, toggled with a key while the game runs):
- Scene tree, inspector, `TransformControls` gizmos, prefab palette, snapping/grid.
- Primitive kitbashing (ramps, boxes, cylinders, splines for surf ramps), GLB placement, pads, spawns, triggers, lights.
- Play-in-editor: drop the player at the camera, then return to the editor with state restored.
- Saves `zone.json` back to disk through the Vite dev server (a small dev-only middleware).
- Debug views: collision wireframes, nav graph, surf-angle heatmap (red = surfable, green = walkable), perf HUD.

**MCP server** (`packages/mcp-server`). Two modes:
1. **Live:** connects over WebSocket to the running editor/game. Tools such as:
   - `scene.list_entities`, `scene.get_entity`, `scene.spawn_prefab`, `scene.update_entity`, `scene.delete_entity`
   - `scene.screenshot(camera?)`: returns an image so agents can see what they built
   - `physics.raycast`, `physics.check_surfable(entityId)`
   - `play.start`, `play.teleport`, `play.run_input_script` (scripted inputs for movement tests), `play.get_player_state`
   - `perf.stats`, `console.logs`
   - `tuning.get/set` (movement, weapons)
2. **Headless/file:** read, validate and patch `zone.json` / prefabs / `.ink` with schema validation. Works with no
   browser open.
- **Build/deploy tools:** `build`, `validate_build` (size, file count, paths, `index.html`). `deploy` always requires
  human approval. It is never automatic.
- Schemas for zone/prefab JSON live in one place (valibot) and are shared by the editor, the runtime and the MCP server.

## Testing & perf

- Perf HUD (fps, frame ms, draw calls, physics ms, memory) is always available in dev.
- Automated smoke test: headless Chrome loads the build, waits for `og:ready`, and checks time-to-playable and that there are no
  console errors. Also checks resize across the five required resolutions.
- Movement regression: scripted input runs on the movement test map. Assert we reach checkpoint X within Y seconds
  (catches tuning regressions).
- Frame benchmark: `__sandbox.bench({ width, height, frames, warmup, sim, input })` renders at a fixed size (pixel
  ratio 1), runs 2 sim ticks per frame and waits for the GPU after each frame, so it reports a conservative CPU+GPU
  frame time even in a hidden tab. Run it on the production build (`vite preview`, launch config `sandbox-prod`).
  `__sandbox.stats().loadTimes` has renderer init / zone built / first frame (ms since navigation).

### Baseline (Nov 20, M-series Mac, Chrome, WebGPU, production build, 1080p)

| Scene | Frame median | p95 | Draw calls |
|---|---|---|---|
| movement-test spawn view | 8.7 ms | 17 ms | 219 |
| arena-1: boss phase 1 + 69 enemies, Disintegrator | 7.5 ms | 14 ms | 159 |
| same, Memory Leak (worst weapon) | 11.9 ms | 20 ms | 281 |
| same, Live Wire | 11.6 ms | 19 ms | 385 |

- Bloom ~1.7 ms; simulation 0.4–1 ms median (p95 ≤ 3.4 ms with 69 enemies).
- Download: 1.6 MB, 8 files (JS 299 KB + wasm 240 KB gzipped). Ready ~0.8 s after navigation on localhost
  (renderer 0.07 s, zone 0.28 s, first frame ~0.47 s of shader compilation).
- Shader warm-up at load (warmup.ts, Nov 20): no pipelines compile after loading; weapon first use ≤ 7 ms, first
  frame in a newly loaded zone 5–15 ms (was 19–36 ms and up to 112 ms). Ready ~0.4 s after navigation on localhost.
- JS heap ~28 MB after sustained combat.
- Not measured yet: a weaker GPU (integrated laptop graphics), the real network load from OpenGame's host.

### Check (Nov 29, same machine, production build, 1080p)

| Scene | Frame median | p95 | Draw calls |
|---|---|---|---|
| movement-test spawn view (3 creature bosses, GC) | 5.8 ms | 6.6 ms | 586 |
| movement-test, 69 enemies + every weapon firing | 8.4 ms | 16 ms | 590 |
| synth-conduit (terrain, lake, glass) | 3.8 ms | 4.9 ms | 82 |
| portal-test | 4.9 ms | 10.5 ms | 130 |
| wake-chamber | 6.8 ms | 8.9 ms | 978 |

- Build: 70 MB, 24 files (JS 441 KB gzipped, wasm 240 KB; the rest is 8 unoptimized character GLBs, 6–15 MB each).
- Before asset streaming every GLB loaded at startup (69 MB, over the 50 MB limit). Now: wake-chamber start downloads
  7.4 MB (JS + wasm + companion), first frame 0.7 s on localhost. Enemy models load with the first zone that spawns
  them; boss models with their arena (or its neighbour), compiled in the background; nothing compiles on screen.
- One 112 ms frame in the 69-enemy run (not investigated). Wake chamber has a lot of draw calls (978) for a small room.
- `og:ready` = `og.ready()` from `@opengamehq/sdk`, sent after the first frame (461 ms after load on localhost).
  Production builds start in wake-chamber (dev still defaults to movement-test).

## Risks

| Risk | Mitigation |
|---|---|
| Box3D is alpha (v0.1.0) and has no web bindings we control | Spike it on day 1–2. Fallback: Rapier (`@dimforge/rapier3d`, mature WASM) behind the same physics interface. |
| Particle lib is WebGPU-only and pinned to r184 | Visual only, behind a feature flag. Pin three to r184 project-wide. |
| Generated models come out messy (baked lighting, bad topology, fused hair) | Run one character through the whole pipeline in week 1–2, before making the rest. Prompt for flat colors. Budget Blender cleanup time. |
| Mocap is noisy, and cleanup eats days | Keep the clip list short. Use procedural aim and lean. Record all mocap in one session. |
| Third-person Quake movement feels floaty or hard to aim | Tune camera early. Consider aim assist on mobs and a shoulder-cam toggle. |
| Scope (solo, 30 days) | Vertical slice by end of week 2. Strict cut list in [schedule.md](schedule.md). |
| Unknown host headers (COOP/COEP), real load times | Private test deploy in week 1 (with your approval). |
