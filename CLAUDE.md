# OpenGame Jam #1 entry

Third-person arcade shooter (Quake-style movement + CS-style surfing) in a neon digital mind-world. Solo jam
entry. Deadline: **Dec 18, 2026, 11:59 pm PT**.

- Design: [docs/design.md](docs/design.md)
- Tech plan: [docs/tech.md](docs/tech.md)
- Schedule & cut list: [docs/schedule.md](docs/schedule.md)

## Layout & commands
- `packages/box3d-wasm`: Box3D physics (WASM + TS `Physics` wrapper). `dist/` is committed. Rebuild with `pnpm build:wasm` (needs emsdk).
- `packages/engine`: zone schema (`zone/schema.ts`, valibot, shared with the MCP server, which keeps zod for its own tool inputs; the editor inspector reads it via `schema-info.ts`), `ZoneRuntime` (builds visuals and
  colliders from zone JSON, live edits), `World` (`world.ts`: streams zones, current + `neighbours` loaded; the main view draws only the current zone and
  neighbours whose bounds actually overlap it, so neighbours kept loaded just for a fast transition (hub and wake-chamber are stacked ~30 m apart) are
  not drawn from the other zone; other loaded zones stay hidden), budgeted
  builds), `DevBridge` (dev-only WebSocket client to the MCP server).
- Game systems take the `World` as a `ZoneSet` and key per-entity state by `EntityInstance.key` (`"<zone>/<id>"`),
  never by bare entity id (ids are only unique within a zone).
  Anything that looks for one kind of entity every tick or frame uses `world.entitiesOf(type)` (indexed per zone by
  `EntityMap`, `zone/entity-map.ts`; `entities.version` changes when anything in the zone is added, removed or rebuilt),
  not a scan of `world.entities()`: the scans were most of the simulation cost (2.5 → 0.8 ms per frame in synth-sun).
- Rendering (`packages/engine/src/render/`): `PostFx` (RenderPipeline: scene pass + bloom + antialiasing, then tone mapping;
  AA is a post pass, not MSAA: FXAA by default (one pass; SMAA's three full-resolution passes cost several times more on
  high-DPI screens), `?aa=smaa` / `?aa=off`; the scene pass and bloom run once per `PostFx.render()`: the pipeline's own
  steps are renderer.render() calls and used to re-render the scene each; `post.antialias` / `post.bloom` can be toggled
  live; bloom is `render/bloom.ts`, a 5-mip blur chain starting at `post.bloomResolution` of the drawing buffer (0.5
  high, 0.25 medium default, 0.125 low; settings "Bloom detail"; kernels scale with it so glow radii match)) renders
  both the game and editor cameras; `?post=0` turns it off. `?timestamps` enables WebGPU pass timestamps
  for `__sandbox.bench()` (`gpuMs`). TSL materials: `neonSurface` (level geometry: dark base,
  world-space glowing grid, skate pulse; edge lines are fat lines `look.edgeWidth` px wide, default 2), `toonMaterial` + `outlineMesh` (characters; `userData.flash` for hits).
  Live tuning: MCP `tuning_set { post: {...}, look: {...} }`.
- Character outlines (`render/outline.ts`): ZZZ-style inverted-hull ink lines on the player, her companion and held
  guns, every enemy (rigged, static and instanced) and creature bosses. `addCharacterOutlines(root, { color, widthScale })` after the
  model's materials are assigned (or `instancedCharacterOutline` for InstancedMesh, with its count synced each
  render). Constant 1080p-pixel width (`outlineLook.widthPx`); smoothed outline normals close seam gaps; hull meshes
  share geometry/skeleton/morph/instance buffers so animation, morphs, hit flash, corrosion and the player dissolve
  (`userData.fade`) follow. Player ink is charcoal gray (`PLAYER_OUTLINE_COLOR`); eye/eyelid meshes are skipped
  (`userData.noCharacterOutline`). The skirt outline is built after SkirtSim (hem joints) and mirrors the GPU hem
  spring via `displaceCharacterOutlineMaterial`. Outline meshes carry `userData.characterOutline`
  (`isCharacterOutline`): skip them when collecting character meshes (fracture, skin swaps, previews) and don't
  dispose their shared skeleton/material.
- Character cel shading (`render/materials.ts`): `pbrCharacterMaterial` returns `CelCharacterMaterial` — a
  MeshStandardNodeMaterial whose `setupLighting` is replaced by stepped `toonLook` shading (three diffuse bands:
  unlit / partial / fully lit, one hard specular step scaled by roughness/metalness, and a crisp rim step). Keeps
  all standard maps, normal maps, emissive, `userData.flash`, `userData.corrupt` and `userData.fade`. Used by the
  player, held guns, enemies, creature bosses and companion; holographic hair and world `neonSurface` have their own
  materials. `toonLook` is exposed on `__sandbox.toonLook` for live tuning. The player's face/eyelids use a procedural
  `face-light` DataTexture sampled by bind-space `faceUV` (R/G softly rounded face normal for an almost fully lit
  face, B painted nose-bridge/tip/forehead/cheek highlights, A painted dark nose-tip accent; `face*Tint` bands match
  the body skin tone, tunable with `faceSoft`/`faceHighlight`/`faceAccent`/`faceGain`) so face illumination is
  texture-controlled instead of driven by the Meshy mesh normals; eye irises get an iris-masked blue emissive glow
  (`Eyes` material in `player-avatar.ts`).
- Backdrops / 3D skyboxes (`render/backdrop.ts`, zone.json `backdrop {zone, origin, anchor, scale=16, fogScale=1}`):
  miniature scenery in its own zone, rendered from the camera mapped into it (origin + (cam - anchor)/scale) into
  `backdropTarget` before each view (main and portal views), shown as the sky background. Backdrop zones are never
  drawn directly and stay loaded with the zones using them (`World.backdropOf`, shared by `skyFrom`). Fog distances
  are in full-size meters. It renders at full resolution (`backdropTuning.resolutionScale` 1; keep it: at 0.5 the skybox streams looked
  jagged beside the in-level one; most of its cost is fog, not the streams). The backdrop camera's far plane is 2× fogFar so huge fog layers stay in the frustum.
  `?zone=garbage-collection` starts on the inspection deck overlooking the animated
  presses in `gc-backdrop` (x -10000). A `crusher` entity's origin is the anvil face. Its `width` uniformly scales
  the whole press — height, column width and the stroke gap between ram and anvil (the backdrop presses use 270,
  10× the old 27) — and its `phase` offsets the stroke in fractions of a cycle. Two huge `fogVolume` slabs in
  `gc-backdrop` (`backdrop-fog-floor` / `backdrop-fog-ceiling`, group `backdrop-fog`) make a purple volumetric
  floor and ceiling that cut off the presses' below/above extensions and read as infinite past fogFar; the backdrop
  camera far plane (2× fogFar) covers their box back faces.
- Sky groups: a zone's `skyFrom: "<zone id>"` uses that zone's sky and ambient light (joined zones sharing one look).
- Sky and fog (`packages/engine/src/render/atmosphere.ts`): one TSL sky (`scene.backgroundNode`: gradient, horizon glow,
  sun disc with optional stripes) and one fog node (distance fog fading to the sky color in that direction, plus a low
  haze below `lowTop`). Per zone via zone.json `sky` (all fields optional; editor: select the zone row → "sky & fog");
  the game blends to the current zone's sky. All uniforms: never add per-zone shader variants. Camera far: `viewFar(sky)` (just past `fogFar` when fog is opaque,
  6 km when `fogStrength` < 1 so nothing visible is clipped; portal views use the same).
- Portals (`portal` entity; `zone/portal.ts` = links + crossing, `render/portals.ts` = views): an invisible w×h
  rectangle linked by `target` (id or `zone/id`, link both ways; the editor's target dropdown lists every portal in
  the game and sets both ends, unlinking old partners; renaming/deleting one updates its partner) to another portal; maps A's local frame onto B's.
  Each visible portal (nearest 2) renders the exit zone only, from the camera carried through the link, cut at
  the exit plane by a clip plane (the scene is a one-plane clipping group, a no-op outside portal views; hardware clip
  distances where available; not an oblique near plane: it ruins reversed-depth precision) and the exit zone's sky; its view box samples that at screen UV. Player (pads.ts),
  projectiles, drone bolts and enemies cross; the camera arm can reach through (`rig.through`: render from the
  exit side, view zone = exit zone; right at a portal its panel gets a box behind it so the near plane can't cut it;
  the renderer uses a reversed float depth buffer; portal/backdrop targets have float depth too; portal views are
  lit with the exit zone's ambient; three refreshes light colors and instance matrices once per animation frame, so call
  `newView(renderer)` before each extra render of the scene that changed them). Anything standing in a portal (player, enemies incl. rigs and
  instances, projectiles, orbs, flames, bolts) is moved through it for views of the far side only (`doorways.ts`:
  systems list their `portalBodies`; new projectile models are covered if they use `objectBody`). Build the frames on both sides the same shape and depth (each view shows half of each). Portal targets stay loaded (no `neighbours` needed), two portals deep; zones only reachable by a
  portal from the view zone are hidden in the main view. Two levels deep: a portal seen inside a portal view (hub →
  hallway → zone) renders its own view first (`portalTuning.maxNestedViews`, 1 per frame; others a flat fill). Keep the space just past each portal plane walkable.
  Hitscan and beams follow rays through portals (`Combat.castPath`; the aim maps the crosshair point back).
  `viewDistance` (default 100 m): beyond it the opening is a flat fill in the target's horizon color (fades over
  the last 20%). A portal view draws the exit zone and its `neighbours` (a joined group); those stay loaded too.
  `oneWay: true` = exit only: nothing crosses it, its view shows only while the camera arm reaches through its
  partner (synth-sun's portal back to the hall). `viewAngle` is measured to the nearest point of the opening.
  Different from teleporters (pads).
- Terrain (`terrain` entity, `zone/terrain.ts`, matte Lambert surface: no specular): synthwave valley + mountains + main/cross chasms, `scale`, `lineWidth`
  (px, fat lines via `fatLineMaterial`), optional `lake` (glowing false floor at `lakeLevel` under the
  footprint, seen down the chasms; no collider; pair with the sky's low haze `lowTop`/`lowBottom`; below it the ravine is
  closed by its underside and a floor in `hazeSurface()`, the unlit low-haze color).
- Shader warm-up (`packages/game/src/warmup.ts`, `warmGame` in main.ts): one of every visual plus the loaded level
  (culling off) is compiled so nothing compiles mid-game. With the main menu it runs behind the menu (the menu
  compiles first and shows at once; `og.ready` fires on its first frame), and `play()` awaits whatever is left
  (`gameWarm`); without it (`?zone=`, /editor) it runs behind the loading screen. It never creates a render pipeline
  synchronously (the old warm-up's ~800 serial compiles took minutes on Windows/D3D with a cold shader cache):
  `compileAsync` with `renderer.compilePipelines = false` builds the node materials in slices, then `warmDraw`
  (real `post.render` + backdrop-target draws with `renderer.pipelinePromises` set) creates every pipeline async,
  in parallel, and builds any node material compileAsync missed in three's background build queue, repeating until
  a draw leaves nothing pending (longest menu stall ~0.2 s on the Mac). `warmUntilReady` in main.ts does that loop (menu: with
  `shadowMap.enabled` on, as it draws; off, deferred builds crash in ShadowNode); the game's warm-up starts after the menu's first frame. `loadTimes` (`__sandbox.stats()`) has modelsLoaded / warmCompiled / gameWarmed.
  Rules that keep it working:
  material colors are uniforms (never `color()` constants); level/prop meshes share one material per variant and
  take their color from `setTint(mesh, hex)`; per-character hit flash is `mesh.userData.flash`; don't create a new
  material per entity (cache per color); never dispose materials/geometry of pooled or shared things (disposing the
  last user releases the pipeline). New kinds of visuals (material, blend mode, vertex layout) go into warmup.ts.
- Model compression (`tools/assets/`, ported from Redshift's content optimizer): the game imports models from
  `art/optimized/…` (Draco geometry + KTX2 textures), built from the uncompressed masters in `art/characters/` and
  `art/weapons/` by `node tools/assets/optimize-models.ts` (needs `pnpm install --ignore-workspace` in
  `tools/assets` once and KTX-Software's `ktx` on PATH; skips unchanged models, `--force` redoes all, a name argument
  filters). Every shipped model is listed in `tools/assets/models.json`. New model: add an entry (`src` master, `out`
  under `art/optimized/`), run the script, import the `out` path with `?url`. Settings: characters, enemies and the
  boss use UASTC (image quality; enemies and companion capped at 1024 px, the boss full size), guns use ETC1S; the player and menu Lily keep their source
  textures (`textures: "none"`: `player-avatar.ts` and `menu/lily.ts` read them on the CPU, which KTX2 can't do).
  No flatten/join/instance/quantize: code finds meshes by name and reads raw positions; Draco is `sequential` (keeps
  vertex order) and decodes to float32. Decoders: `gltfLoader()` (Draco) + `configureModelDecoders(renderer)` (KTX2,
  after `renderer.init()`), files in `content/decoders/` (served at `./decoders/`). Dev: the two loaders are in
  `optimizeDeps.exclude` (pre-bundled they pulled a second copy of three's core and broke TSL).
- Asset streaming (`packages/game/src/assets.ts`): glTF models load with the zones that use them, not at startup.
  Before the menu only menu Lily, the player and the companion download (~13 MB cold); zone models (`ZoneAssets`)
  don't stream while the menu is up: `play()` awaits the start zone's, its neighbours follow in the background.
  Guns stream too (`HeldGun.ensure`/`want`/`assetProvider`: owned guns, pickups and armory displays in loaded
  zones; `preview()` starts the load and returns null until ready). The shader warm-up never fetches a model
  (`spawn(..., { loadModel: false })`, `heldGun.loaded()`).
  `assets` (one `AssetStreamer`): cached load per URL, owners per URL (zone ids, `acquire()` holds while in use),
  freed `unloadDelay` (20) s after nothing needs it; `keep()` = never freed (companion, enemy models). `ZoneAssets`
  asks providers (`enemies.assetProvider`, `bosses.assetProvider`: `urls(def, zone)` + `prepare`) for each loaded
  zone (current + neighbours, so usually ahead of the player). New models go through `warmModel(obj)` (background
  textures first, one upload per frame, then `compileAsync` in chunks of ~1.5 MB of vertex data, one per frame, for the
  scene pass, then the other draw contexts: one compile uploads everything it reaches at once) before they're shown. Startup awaits
  only the start zone's models. New model users: import with `?url`, load through `assets`, warm before adding to the
  scene, release on dispose; add an `AssetProvider` if a zone entity needs it. Decoders (Draco/meshopt/KTX2) go in
  `gltfLoader()`. MCP: assets_state. Downloads go through a one-day device cache (`model-cache.ts`, Cache Storage,
  production builds only, keyed by the content-hashed file name so an unchanged model survives reloads and new
  deploys; `__sandbox.assets.cacheState()`).
- Zone streaming hitches (profiled Dec 19): `ZoneWarmer` (assets.ts, ticked with `zoneAssets`) compiles each
  zone once it has built, by `compileAsync(scene)` with that zone's root made visible (the scene must be the compile
  root: it is the portal clipping group, so per-object compiles build the wrong variant). three caches shaders per
  render context = target attachments + MRT + renderer call depth (main scene pass runs at depth 1–2 inside the post
  pipeline, portal views/backdrop at 0–1), and plain compileAsync only covers depth 0: `drawContexts(renderer)`
  records every context real frames draw with (half-float portal/backdrop contexts are seeded at depths 0 and 1) and
  `compile()` forces one, so the zone warmer and the model warmer (`makeWarmer`) compile for each. The zone warmer
  starts a compile only when none started in the last 0.75 s (overlapping compiles pile their slices into one
  frame), one draw context and one chunk of the zone per compile (`zoneChunks`: ~1.5 MB of geometry / 150 draws of
  its top-level objects; a compile creates the GPU buffers and bind groups of everything it reaches at once, ~1500
  buffers for the garbage collection zones). Other systems' streamed builds (arena junk heap, grinder bed) wait while
  `World.building`, so a frame runs one build budget. Full-screen RTT passes (FXAA/SMAA input, menu passes) have no depth buffer: three keys render contexts by attachment layout only, and a 24-bit-depth target sharing one with the float-depth portal/backdrop targets made the background compiles build pipelines for the wrong depth format. Objects outside zone roots that belong to a zone (falling cubes) are passed as `extraRoots`. Fat-line
  materials (`fatLineMaterial`, `sharedFatEdgeMaterial`) get a fixed `customProgramCacheKey`: three's
  Line2NodeMaterial reassigns its nodes in setup, which otherwise re-keyed the shared material after every build.
  Surf ramp and terrain geometry of streamed zones is built off the main thread (`zone/prebuild.ts`,
  `geometryPrebuild`, one worker; the zone build skips ahead past entities still in the worker; `finish()` and edits
  build synchronously; `?prebuild=off`), colliders included: the worker runs its own Box3D module (`MeshBaker`) and
  bakes each collider's collision data (BVH, welded vertices, edge flags: one relocatable block), which the zone
  build adds with `Physics.addMeshData` (a copy; `addMesh` builds it at ~0.3 µs per triangle, 10 ms for the 33k
  triangles of `sky-stream-feed`); keep `curve.ts`/`terrain.ts` free of shader imports (`render/skatePulse.ts`
  holds the pulse constants). `buildSurfRamp` skips collision for `solid: false` and rails unless glass; star streams
  space rings by width (`rampResolution`); collision rings skip samples on straight stretches (`collisionRings`:
  ≤ 1° frame turn, ≤ 8 m apart; within a few cm of the full mesh) since Box3D mesh builds cost ~0.8 µs per
  triangle. InstancedMeshes build one shader each (three keys them by uuid): keep pooled instanced effects alive
  instead of recreating them (FallingCubes pools its meshes).
- Compile pacer (`packages/game/src/compile-pacer.ts`): replaces `scheduler.yield`, which three's compileAsync calls
  between slices, so all background compiles share `compilePacerTuning.budgetMs` (4) ms per frame during play (native
  yields resume before the browser renders, so a zone chunk ran as one 30–50 ms block). Off during the startup warm-up
  and while traveling (loading screens). `__sandbox.compilePacer`.
- Draw and view culling (`render/culling.ts`): the main thread's cost per draw limits busy frames. `skipEmptyDraws(renderer)`
  drops draws with no instances (not during the shader warm-up); `cullBySphere(root, center, radius)` lets enemy rigs and
  bosses be frustum culled by one sphere around every pose (three's own bounds skin every vertex on the CPU the first time: ~80 ms for the Emberclaw); the player is left out of portal views she isn't in;
  `hologramDepthCopy(owner)` is culled with its mesh. Portal views draw only the pixels their opening covers
  (`portalTuning.crop`: a camera view offset + the same viewport in the full-size target, so the panel's screen UV sampling
  is unchanged; their backdrop does the same). Anything placed by screen pixels in a view must use the viewport size, not
  the screen size (see `render/outline.ts`).
- Memory across zones (`render/releaseUnused.ts`, `unusedDraws` in main.ts): three keeps every object it ever drew alive
  through dispose listeners on its material and geometry, and ours are shared and never disposed. 15 s
  (`releaseTuning.after`) after an object leaves the scene this lets go of its per-object part only; pipelines and node
  materials stay cached until their material is disposed, so coming back compiles nothing. Its bind groups come off the
  textures' lists too (three never removes them). Laps of the zones level off at ~465 MB of heap back in wake-chamber. It reaches into three's
  internals: recheck it when three changes. `__sandbox.unusedDraws.state()`.
- Baked noise (`render/noise.ts`): `bakedNoise` / `smoothBakedNoise` = one tiling 1024² gradient-noise texture instead of
  `mx_noise_float` (hub floor and concrete used up to 8 per pixel). The hub concrete computes only the look a face shows (`If`).
- `__sandbox.bench({ pin, width, height, sim })` pins the player and reports GPU time per pass with `?timestamps`; it holds the
  live loop while it runs. Compare builds only with the same content: wait for the enemies' models and the held gun, and pick
  spots where the camera arm isn't blocked (`rig.armLength`; at 0 the faded player covers the screen).
- Framebuffer copies: every `viewportTexture()` / `viewportDepthTexture()` node keeps its own full-screen copy, taken in
  each render that draws a material using it (it also splits the render pass), even for a mesh with 0 instances. Opaque
  depth is shared: `opaqueDepthAt(uv)` / `opaqueVisible()` (materials.ts; the latter as `maskNode`, so hidden hologram
  fragments are discarded before shading). Fog volumes, leak decals and particles keep their own later copies on
  purpose (the sky claw, streams and glass ramps write depth in between). Hide meshes with nothing alive
  (`hideIdleParticleGroups`, `LeakFx.object`); effects around the player are hidden in backdrop renders
  (`BackdropRenderer`'s `foreground`).
- Particles (`packages/game/src/particles.ts`): elate-particles (own library, listed under "Own libraries" in THIRD_PARTY_NOTICES.md; git submodule `vendor/elate-particles`,
  a workspace package; its docs: `vendor/elate-particles/README.md`, `docs/DESIGN.md`). One `ParticleWorld`
  (`createParticles`, added to the scene, `update(dt, camera)` in `render()` after everything moved, dt 0 while paused).
  Effects are `content/effects/<slug>.fx.json` (file name = slug; bundled via `import.meta.glob`, all registered at
  startup): `particles.spawn('explosion', { position, scale })`, or `autoRelease: false` + `setTransform` + `release()`.
  `warmupParticles` plays every effect once in the shader warm-up, moving it so distance-spawned trails emit. No per-particle light pool (`light` renderers do
  nothing). The shared viewport depth texture is set to float (reversed depth; soft particles copy it). Library changes:
  commit and push in the submodule, then commit the new pointer here. `__sandbox.particles`.
- Fracture (`packages/game/src/fracture/`, three-pinata): Voronoi fracturing runs in a worker (`worker.ts`) ahead of
  time, never on the frame something breaks. `prefracture(key, geometry, opts)` caches a `FractureSet` (centered
  fragments, cut faces = material group 1 in `sharedFractureCore()`, color in `userData.core`); `FractureSystem`
  (`fracture` in main.ts, `tick` / `render` / `reset`) places pieces as dynamic Box3D hulls on `DEBRIS_CATEGORY`
  (hull ≤ 48 points; slivers get a box: near-zero mass blows up the solver), fizzles them out (dither fade, shrink,
  `fragment-fizzle` sparks) and drops them below `killY`. Enemies: each kind pre-fractures when its model loads
  (2 variants × 5 and 7 pieces; extra islands are merged so a set has exactly that many). A killing hit far enough
  past 0 blows it apart at once (`overkillFor(maxHp)`, tiers in `fractureTuning.overkill`: ≤ 25 hp always, ≤ 100 → 25,
  ≤ 200 → 50, ≤ 500 → 80, tougher never); otherwise a corpse body drops (tall walkers topple) and bursts after
  `corpseDelay` (1) s, and flyers crash instead (`fractureTuning.crash`: fly on, sink under eased fading lift, burst on
  impact). Corpses take an `onRender(holder)` hook for attached death FX: mechanical enemies (`drone`, `crimson`,
  `spider`, `walker`) spawn `content/effects/mechanical-death-sparks.fx.json` (a few warm sparks + occasional cyan
  electrical arc from the `buffer-overflow-arcs` atlas, depth-test off) while the body is still intact, following
  the corpse holder and released in `dispose` before the break-up explosion. GC bowl: `bowlFractureProvider` (ZoneAssets) fractures a `bowlShell` with
  `shatterOn` into 240 shards when its zone loads; the flag blasts them out from the liquid surface (the
  Disintegrator's impact point, no abyss pull); about a quarter land in the arena and lie there up to 60 s (`bowlShatterTuning`). Big sets are made ready during play
  (`readyPieces`: piece meshes built and uploaded 40 at a time, parked in their own scene until the shatter takes them),
  and shards use small box colliders (`boxShape`, a fraction of their bounds). Pieces and corpses live in
  `fracture.object`, which backdrop renders leave out. `__sandbox.fracture.state()`.
- Speed effects (`packages/game/src/speedfx.ts` + engine `render/speedFx.ts`): ten sense-of-speed effects, each on its
  own switch, all scaled by one eased amount, linear over `speedFxTuning.minSpeed`..`maxSpeed` (0..100 horizontal m/s). Screen (one post
  node, weight uniforms, no variants): lines, blur (zoom toward the heading), chroma, vignette, glow, scan. World/camera:
  motes (air streaks), ghosts (afterimages), shake, dolly (`rig.dolly`). On by default: vignette, blur (`blurMax` 0.2),
  dolly (`dollyMax` 0.7 m), motes (a few, only from `moteMinSpeed` 75 m/s); change them through `__sandbox.speedFx`
  or MCP `tuning_set { speedFx: { lines: true, strength: 1, force: 1 } }` (`force`/`.force` pins the amount 0..1),
  saved in localStorage `ogj-speedfx-v3`.
- Special idle (`packages/game/src/idle-pose.ts`, `IdlePose` on `PlayerAvatar`): after 20 s (`idleTuning.after`) with no
  input while standing still on the ground, she plays a procedural routine on top of the Idle clip — sky stretch
  (arms sweep out and overhead, tiptoe via leg IK, back arch, chin up, a little extra push and side reach) then a
  playful childlike rock where both arms swing back and forth together (never alternating) while her hips, torso
  and knees rock with them and she looks left/right — before returning to normal Idle for another 20 s. Any input
  (key, mouse look/click, wheel, held keys, pause/resume, taking damage) ends it with a short blend and restarts
  the countdown; respawn, death, cutscene and zone travel reset it. While it owns
  the pose (`avatar.idleActive`) the held weapon model is hidden and the carry blend drops to 0, so both hands are
  free even with a weapon drawn. `__sandbox.idle` (`state()`, `start()`, `preview(t)`, `reset()`, `tuning`) for testing.
- Experimental holographic player hair (`packages/game/src/hair.ts`): the player model's "Auburn" materials get a second,
  node-material version whose albedo texture (`Copper • glazed`) is used as both an ink-line mask and emissive map.
  Colours step with health (`HAIR_HEALTH_STEPS` / `setHairHealth`, called each tick from `combat.health.hp`): 100+ light
  cyan blue, 70–99 lime/yellow, 30–69 orange, below 30 red (per-step `gain` scales emissiveIntensity so cyan/red don't
  blow out under ACES; step changes blend colours + gain over 2 s, `HAIR_FADE_SECONDS`); no scanlines. Intensity, rim,
  view-dependent sheen and a crown-to-tips sweep (mesh-local height, so every lock matches) are shared uniforms
  (`hairLook`). The original auburn material stays on the meshes and is swapped back when `hairLook.enabled` is false.
  Live: `__sandbox.hair` (`set`/`state`/`reset`/`health`; choices persisted in localStorage `ogj-hair-v1`), MCP
  `tuning_set { hair: {...} }`; `?hair=off` restores the original auburn hair for the session. Hair material also
  follows `userData.flash`, `userData.fade` and the player derez hook.
- Player & enemy death VFX (`packages/game/src/death/`, full design in `docs/death-sequence.md`): style follows the
  killing weapon/hazard via `kill-map.ts` — default **cube-collapse**; **memoryLeak → signal-static** (Memory Leak
  magenta/pink/violet/cyan palette), **killProcess → stack-overflow** (Kill Process fizzle squares via
  `railFizzleTexture`, drifting slowly outward, no rings/fountain), **packetBurst → bit-burn**, **bufferOverflow →
  memory-shard**, kill plane (`PadSystem` 'killed') → **void-uplift** (bottom-up streak cubes, no beam); **glitch-tear**
  remains unassigned for previews. Player: dying freezes sim ~1.1–1.6 s; `PlayerAvatar` blends into one of 4 procedural
  poses (`backlash`, `gutfold`, `shortcircuit`, `voidpull`), a 7-mask TSL dissolve (baked `deathPos` bind-space
  attribute) eats the skinned model with a glowing rim, and `DeathFx` spawns instanced cubes/shards/fizzle squares
  sampled from the pose (texture colours, delays matched to the mask) plus soft rings/flash/scan bars; leftovers finish
  after respawn. Enemies: `TargetProvider.hurt(id, amount, dot?, weapon?)` → `EnemySystem.kill` spawns pooled
  `EnemyDeathFx` bursts and styles the fracture pieces' cut-face colour/life/fizzle/shrink (bit-burn pieces burn up).
  `?deathPose=<id|random>&deathStyle=<id|random>` seed previews only; `__sandbox.death.play(pose, style, reason?, quiet?)` /
  `.cancel()` / `.state()` / `.fx()` / `.enemyFx()` / `.styleFor(cause)` / `.poses` / `.styles`. No deploy without approval.
- `packages/game`: player movement (`pmove.ts`; the mover is Box3D's capsule, but footing works like a flat-bottomed
  cylinder: `footRing` rays hold you on a ledge's edge; `coyoteTime` 0.15 s to jump after walking off one; holding walk
  never steps off an edge, `walkEdgeGuard`; attacks hit an upright cylinder, `playerCylinderDistance`; the
  body is a cylinder that dithers to 25% while the camera is inside it), pads, third-person camera (free look: with no
  move/jump/crouch/walk key held, not aiming (right mouse held) and not attacking, the mouse orbits the camera around the character; pressing one turns
  the body to the camera's facing and it follows while held, `rig.bodyYaw` / `turnBody`, `cameraTuning.bodyTurnRate`;
  the held gun aims along `bodyYaw`/`bodyPitch`, so in free look it keeps pointing where she last faced), combat (`combat/`: Q3-style health/armor,
  weapons in `weapons.ts` (Live Wire and Zero Day are off for now: `DISABLED_WEAPONS`), projectiles/splash/knockback, pickups, training dummies, placeholder VFX/HUD/SFX).
  Combat runs in the fixed tick; MCP `play_run_script` accepts `fire` and per-step `weapon`.
  The game starts unarmed (`START_LOADOUT` empty): stowed camera, no melee, and no vitals/weapon HUD (`body.unarmed`)
  until the first weapon pickup (`combat.onWeaponGained`, `armed`). Weapons stay through deaths and are saved
  (`weapons` in the save). Dev gives every weapon on `/editor` or with `?zone=` (`devAllWeapons`, not saved;
  `?loadout=start` / `?loadout=all` override).
  `HeldGun` in `combat/held-gun.ts` follows the animated right palm (`CarrySocket`). Each entry in `GUN_MODELS`
  sets the grip point and game length. The exporters print the tip and file length in glTF coordinates (forward -X).
  The same transform positions the model and its effects. For the Disintegrator (R2-X sheet), Brute Force, Memory Leak,
  Packet Burst, Kill Process and Buffer Overflow, run `art/weapons/export-generated-guns.py [-- name]` in Blender
  with the Tripo originals in `art/weapons/generated/`.
  It bakes the matte finish, lifts shadow detail and filters the neon accents using the per-model settings in `GUNS`.
  Memory Leak and Packet Burst export a separate `FloatingCore` with a centered pivot. `HeldGun` rotates it on the
  simulation clock. The left hand reaches half a hand-width forward on every model using the same two-bone IK as
  the surf pose. Each model's `supportLift` seats the palm against its underside. Both scripts write
  `art/weapons/<name>-game.glb`. Live Wire and Zero Day have no model yet. Set pieces: the `model` zone entity (`model-props.ts`, `ModelProps`, streamed with its zone, cloned onto the
  entity's object at `scale`; the editor shows a bounds outline) places the giant Disintegrator platform, exported by
  `art/weapons/export-disintegrator-platform.py` (shell = cel material, `ContainmentGlass` = see-through sleeve,
  `EnergyCore` = additive TSL lightning tuned by `platformCoreLook`). It hangs over a concept-C tile deck east of Catwalk 3 in
  `garbage-collector-arena` (group `disintegrator-deck`). The deck console's switch sets `disintegrator-fired`
  (saved): `ModelProps.fire(target, FireScript)` (`platformFireTuning`) charges 5 s (muzzle flare quads +
  CPU-built lightning ribbons widened in the vertex shader, `Arcs`), beams 5 s, then fades every glow out
  (`platformCoreLook.power`); it stays dark while the flag is set. `fireDisintegrator` in main.ts scripts the beam:
  `ArenaJunk.eruptClog` launches the heap's cubes over its first 3 s, at 3.2 s `breakBowl` sets
  `collector-bowl-broken` (shatter + drain), at 5 s `collector-fight` (catwalk walls lower). Sound hooks:
  `onCharge`/`onArc`/`onBeam`/`onBeamEnd` (placeholder sfx). A reload mid-shot finishes it at once. 1.5 s after the beam `DeckCollapse` (`deck-collapse.ts`, `deckCollapseTuning`) shakes every arena group named `deck-*` / `disintegrator-*` (the `deck-pad-N` pads, `disintegrator-cannon`), drops them into the void outer pads first, cannon last (colliders cleared as each drops), and kicks the player on a guided arc to the `disintegrator-landing` checkpointSpawn; when they're gone `disintegrator-collapsed` (saved) hides those groups for good (`Flags.shown`).
  Its capsule hull (`MODEL_PROP_COLLIDERS`, `alwaysSurf`) blocks the player and camera but can't be stood on. `model: skyClaw` is the giant
  sky claw (`art/props/sky-claw/export-sky-claw.py`, same finish as the platform; a 40-unit `Cable` runs up into the fog;
  optimized copy lives in `art/optimized/weapons/`); it hangs in `gc-backdrop` over the bowl (scale 400:
  its fingers span more than the bowl) with its palm hidden in the `backdrop-fog-ceiling` underside (y ≈ 495), drawn as
  an unlit dark silhouette (`skyClawLook`: `silhouette`, `detail`, `power` 0 = its painted-dead strips stay off). It fades in over
  `fadeIn` (1) s each time it's attached (always-transparent material, depth-writing, renderOrder -1 before the fog). Concept sheets live on the
  `art/weapon-concepts` branch in `art/weapons/concepts/`. The Disintegrator fires amber bolts (`look: 'bolt'`)
  with particle `trail`/`impact` effects (`amber-bolt-trail`, `amber-bolt-impact`; projectile defs name them).
  Brute Force throws 15 crystal shards (`look: 'shard'`: a procedural faceted splinter + `DataTexture`, `Vfx.crystal`,
  tumbling along their path; `brute-shard-trail` / `brute-shard-shatter`). Packet Burst throws the "packet" cube from
  its cradle (`look: 'cube'`: `Vfx.cube` = a beveled, opaque molten cube whose TSL shader draws pulsing energy veins,
  hot nodes and a rim, inside an additive halo box, a camera-facing glow aura quad (billboarded in the vertex shader,
  depth-tested so the cube's body occludes its centre) and two comet orbit rings, with crackling arcs refreshed every
  45–95 ms; `Vfx.tumbleCube` spins it slowly around a random body axis and turns the rings/arcs; `packet-burst-trail` is
  a light trail — thin short core + faint narrow wake ribbons, a few small plasma puffs thrown sideways, embers and bit
  rings — emitted behind the cube's rear face (`CUBE_TRAIL_BACK` in combat.ts, `Combat.trailAnchor`) so the glow
  never covers the cube itself). Rocket-sized splashes (`radius >= 2`) draw `Vfx.blast(point,
  radius, color, normal)`: a white-hot core flash, an inverse-fresnel shock dome and a flat pressure ring along the
  hit surface, growing with an ease-out curve, and spawn the projectile's `impact` particle effect scaled to
  `radius / 3.75` (`hitScale` on direct hits): `packet-burst-blast` = flash, white-hot core, impact rays, fireball,
  fire tongues, afterburn, embers, ground sparks, glowing box chunks, two shock rings and smoke (sprite emitters
  sharing sort group `packet-blast`). A `bounce` projectile that meets level geometry
  under `BOUNCE_MAX_ANGLE` (45°) skips off it once (`bounceImpact` sparks + the `ricochet` sfx, throttle 0.05 s) and
  shatters on the next surface; bodies never ricochet (`Combat.ricochet`).
  Memory Leak is a caustic corruption stream (`combat/weapons.ts` `FlameDef`: `speed` 27 (75% of the 36 m/s version),
  `life` 0.8, `gravity` 8.5 m/s²; fired level from standing it falls to the ground ~15 m away, max speed × life ~21.6 m). Each stream packet (`Flame`) carries
  `Vfx.leak` (a camera-facing hot liquid bead billboard, `leakCoreMaterial`) and an attached `memory-leak-stream` particle
  effect aimed along its velocity: a dense liquid flamethrower jet (`core` + `liquid` ribbons, `jet` glow packing,
  long-lived `flame` billow and forward-carrying `spray` droplets, born at the muzzle so the jet starts at the nozzle);
  on hitting any surface (floor, ramp, wall, ceiling) it leaves a corrupted decal patch. The patch decal (`combat/leak.ts`
  `LeakFx`, attached to `Combat.leak`) is depth-projected so it wraps around corners and never floats: instanced proxy
  spheres cover each decal's volume, the shader reconstructs the opaque scene point and normal behind each pixel from
  `viewportDepthTexture(screenUV)`, projects it into the decal frame (unfolding across a corner by the dominant local
  normal axis so the art continues in arc length onto adjacent faces), and only shades points inside the volume.
  It has two layers from 512² procedural `DataTexture`s with 16× anisotropy:
  the concept sheet's black jagged tear with dark tendrils, glitch pixels and pink crack edges/veins (mark, alpha: carries
  the full artwork so it stays saturated on bright floors and through mip reduction at range) plus a subtle additive
  neon accent on the hot cores/pixels (glow). The black tear and dark cracks are a window into another dimension:
  a separate mask texture (R tear, G cracks, B dark pixels) composites a procedural 512×256 equirectangular digital
  void (`void` texture: dark indigo haze, sparse pixel specks, sparse neon cyan grid 12×6 cells with magenta-white
  intersection nodes) into those areas, sampled along the camera's reflected view direction and zoomed ×5
  (slow drift + ripple), so the lattice shifts as the camera moves and turns (Twilight-like portal). The patch spreads in
  on spawn (0.28 s), pulses, lingers at full size and fades out over its last 2.6 s via a per-instance `aFade`
  attribute (never shrinks), refreshes on overlapping hits (patch cap 28, damage 10 s, radius 1.8 m, 25 dps; decal life
  = damage + `FlameDef.decalFade` = 12.6 s; visual decal radius = 1.2× the damage radius) and spawns
  `memory-leak-splat` when new. Standing in a patch also corrodes the player (own damage, Q3 self-damage scale 25%,
  pooled into fixed 0.25 s time ticks regardless of how many patches stack; hurt sound is rate-limited to one per
  1 s in `damagePlayer`). Stream hits and standing in a patch apply corruption (`FlameDef.corrupt`: 24 dps for 3 s, refreshed;
  `Combat.applyCorruption` / `stepCorruptions`, damage pooled into 0.25 s ticks, `memory-leak-corrupt` rising pixels).
  `TargetProvider.corrupt?(id, seconds)` feeds visual state: enemies flicker magenta (`Enemy.corrupt`, instanced tint or
  `rig.meshes[i].userData.corrupt`), Garbage Collector parts lerp toward magenta, dummies set `body.userData.corrupt`;
  `toonMaterial` and `pbrCharacterMaterial` read `userData.corrupt` as an additive magenta glow uniform. Warm-up draws
  `Vfx.leak` and a `LeakFx` decal, and clears `Combat.leak`.
  Enemies (`enemies/`): Bit Crawlers, Glitch Drones and Sentinels (they use the player's weapons: crimson = Buffer Overflow,
  spider = a red Kill Process rail, Walker = Packet Burst; ground gunners in `GUNS` (spider attackRange 90 / preferRange 24 m, walker 80 / 28: answer
  being shot from anywhere in attackRange, close to preferRange between shots); a spider takes turns with the others: its eye laser tracks the player for 1 s,
  then charge orbs gather over a 0.5 s charge-up while tracking continues until aim locks halfway through (0.25 s before the shot), then the red rail beam replaces
  the laser, `enemies/rail-telegraph.ts`; the rail's fizzle and impact particles are tinted to the shot color), kinematic spheres on collision category `ENEMY_CATEGORY`
  (player mover/camera use `NO_ENEMIES`). Combat hits anything registered via `combat.addTargets(provider)`.
  Spawner waves start unaware: they patrol (`enemySpawn.patrol` = a `waypoint` id, chained by `next`, or a `patrolVolume`)
  or idle, until one notices the player (`aggro` m + line of sight, or hurt) and alerts its wave. Unset `aggro` defaults to
  `enemyDetectRange` (`enemies.ts`: drones/crimson 50 m, spiders 45 m, walkers 40 m, others 25 m). Aware drones hold a point
  and drift slowly sideways under fire, fire 3-round Buffer Overflow plasma bursts (holding still, then sliding a few m), ease apart from each other and slide out of each other's line of fire (`enemyTuning.drone`). Tool/boss spawns start aware.
  Bosses (`bosses/`): parts model on one kinematic body (plates shield a core; broken plates become debris).
  Garbage Collector tuning in `gcTuning`. MCP: boss_state, boss_reset. Only `SHIPPED_BOSSES` (`bosses/creature.ts`:
  Emberclaw Leviathan) are built and loaded in play; the others (Garbage Collector, Neon Thornburst, Celestial Manta)
  show only in the dev editor and their models stay out of builds (`devModel`).
  Emberclaw (`bosses/emberclaw.ts`, `emberclawTuning`; model `art/characters/emberclaw-leviathan-boss-game.glb` from
  the source GLB by `art/characters/split-emberclaw-shell.py`): five `Shell1..5` carapace plates with their own HP
  pools (no HP-pool contribution), a critical-spot sphere on the crab's own glowing eye in the head (raw (0, -0.315,
  0.042); also the beam origin), invulnerable `claw` boxes, a torso sphere and eight leg capsules from the rig's leg
  bones (`legSegmentsRaw`). Legs and claws are solid for the player but not standable: landing on a limb
  (`isLimbShape`) bounces the player up and outward away from the boss (`limbBounce`), and steep leg capsules slide
  them off. Each plate's collider is a grid of sloped slab hulls following the top of its ShellN mesh (`buildDeck`,
  ~80 per plate, `plate.shape` + `plate.shapes`): the player can stand and walk on the carapace, and slab hits count
  as plate hits via `partOfShape`. Breaking a plate destroys its slabs, hides the mesh, shatters the plate mesh
  into `plateShatter.pieces` 12 prefractured Voronoi pieces (same `FractureSystem` as enemy deaths; prefractured
  from the raw `ShellN` rest mesh at model load, placed with `Body_1` world × inverse bind × bindMatrix, outer shell
  material + ember cut faces, blasted out then shrunk/fizzled away in `life` 2.3 s; `bosses.fracture` set by main)
  and exposes a `Flesh1..5` sphere; standing on exposed flesh burns the player (`fleshBurn`). A rider on any boss shape is carried with the
  crab's move and turn, and the crab makes no attacks while someone stands on it. The `Flesh` mesh is a thin layer
  hugging the shell underside, inset from the rim and following the roof's lower envelope, so the intact crab hides
  it completely; seams between plates stay solid with a dark `ShellSeam` material.
  Damage rules: single hits `<= armorMinHit` (20: machine gun, shotgun pellets, plasma, flame ticks) bounce off the
  shell plates — only heavy hits (railgun, rockets, melee) break them and weak spots (eye, exposed flesh) take any
  weapon. Eye = 2x (`eyeMult`), uncapped; once a third of the core pool has been dealt through it (`eyeCapFraction`,
  `eyeDamage`) the crab shields it with a claw (`eyeCovered`; the blocking claw alternates left/right every
  `eyeBlock.swapEvery` 7 s and a pincer uses the free claw). The eye stays targetable but the closed claw blocks
  damage; during the beam attack the blocking claw opens into per-side `eyeBlock.open.{L,R}` look-through pincer
  poses (`eyeOpenForBeam`, `blockOpenBlend`; `eyeBlock.closed.{L,R}` are the closed shield poses, the R side
  angled/twisted so its jaws face the player) so the eye is exposed as a weak point again. Flesh = 1x (`fleshMult`) while any plate stands, 2x
  (`fleshBrokenMult`) once all five are gone. Positioning: the boss backs away around a ring of `ring.fraction`
  0.65 × `arenaRadius` (≈ 38 m in the 59 m arena) from the arena center, staying on the opposite side of the center
  from the player and strafing sideways around the ring while facing the player (`steerRing`, `ring` speed 8.5
  m/s, turn 1.15 rad/s); it only starts its attacks once near the ring (or if the player is already close).
  Attacks (no projectiles): `beam` from range (charge 0.9 s thin line to the ground at the player's feet, then the
  aim sweeps up to the locked chest point over 0.8 s and lingers 0.9 s; additive cylinder meshes; damage ticks while
  the player capsule is in the beam, clipped at level geometry except boss shapes); `pincer` when the player comes
  inside `pincer.trigger` 0.6 × model scale (~25 m): alternating `swipeSide` (the free claw when the eye is
  shielded), 0.95 s wind-up turning toward the locked direction while scuttling `pincer.lunge` 0.22 × scale (~9 m)
  forward with the claw opened wide, then a 0.34 s wide swing and 0.28 s jaw-closing squeeze hitting the boss-local
  forward/side box on that claw's side below `maxHeight` (damage + knockback), then recovery; an idle `rushDelay`
  0.5 s when the player is close. `smash` at the 66% / 33% thresholds (queued by `updatePhase`): scuttles to the
  arena center (`smash.moveSpeed`), tips back looking up with both claws raised (`smash.rear`), slams them down
  (`smash.slam`, ground shockwave `radius` 22 m, 35 damage + knockback for low players) and recovers. Core HP is
  frozen at each phase point — `phaseStage` 1 = 66% floor, 2 = 33% floor, 3 = 0% — by clamping `hurt` to `hpFloor()`
  until the matching slam impacts: `smashImpact` advances `phaseStage` (66 → 33 → 0) when the claws land, so damage
  cannot skip a phase or kill the boss before its slam, and hits while frozen deal 0. On death the boss runs the final
  smash: slams through the glass floor (glass shards, crack/hole overlay, blast), drops `smash.fallDepth` 29 m onto
  the grinder wheels below (`fallGravity`), keeps falling through them while `grinderImpact` fires an explosion plus
  a huge `blood.eruption` geyser (main center burst + two bursts off the wheel centers, 430+ blood/gut drops rising
  through the broken floor and raining back) and is disposed after `grindTime` 0.7 s, then `onDefeated` completes the
  arena (it stays non-targetable/dying until then). Adds
  (`adds`): regular 10 s waves scale with the HP phase (100-66%: 2 crawlers + 1 seahorse; 66-33%: 4 + 2; 33-0%:
  8 + 3); while the player stands on a shell deck (`isShellShape`) the boss sends 2 crawlers onto the shell near
  them every 2 s (`spawnTopCrawlers`, exact spawn on a slab within 5 m of their height) and an extra seahorse every
  5 s; its `tick` never runs normal attacks then. Phases: `phase1` > 66% HP, `phase2` > 33%, `phase3` <= 33%
  (`updatePhase`), `hudSuffix()` and `extraState()` (`eyeCovered`, `eyeExposed`, `eyeDamage`, `shellBroken`, `attack`, `dying`,
  `blockClaw`, `blockOpen`, `fight` counters). Procedural skeleton animation (`bosses/ember-rig.ts`, `EmberRig`; the glTF
  Idle/Attack clips are not used): slow idle breathing/claw sway, an 8-leg crab scuttle gait driven by actual
  movement/turn speed (`gaitAmt`/`gaitPhase`, body bob), per-claw raise/swing-inward/roll/jaw-open channels for the
  pincer, eye-cover and smash, and root tip-back/brace channels for the smash; the dying fall drops/tips the model
  through the floor. `bosses/creature.ts` exposes `buildParts` / `prepareModel` / `setupModel` / `targetable` hooks
  for it.
  Enemy `seahorse` (`enemies.ts` `enemyTuning.seahorse`, flier, placeholder mesh until a model is added to
  `MODELS.seahorse`): drone AI with its own tuning (`droneTune`), settles at ~20 m from the player (`range [20,20]`),
  hovers 2.5-4.5 m up, keeps drifting while firing (unlike drones which freeze). Its attack is a brood blast
  (`seahorseBlast`) instead of a bolt: a shotgun cone of `pellets` (8) squirted from the stomach pouch
  (`stomachDrop` below the body center), `pelletSpread` 0.075 rad half-angle, 34 m/s, 6 damage each (5-10 per
  pellet: a lucky handful hits, most miss at range) every 1.8-2.6 s. Pellets are the player's Brute Force shard
  projectile (`Vfx.crystal` in `WEAPONS.bruteForce.color`, tumbling around their flight axis via `Bolt.shard`,
  `brute-shard-trail` while flying, `brute-shard-shatter` on impact, shard fire/impact sounds throttled by
  `shardImpactT`). Enemy bolts never damage the boss or any non-player target (world hits only end the bolt /
  splash the player). Positioning around the huge arena boss: a seahorse only starts, continues and fires its
  blast when `seahorseShotClear` (its belly-pouch origin is out of colliders and the cone's centre + side rays at
  `coneClear` 1.4 m reach the player with nothing in `NO_ENEMIES`); a charge that loses the line is cancelled.
  Its hold point must pass `spotClear` (clearance probe `clearRadius` 1.4 m, clear cone); checked every
  `spotCheck` 0.25 s, and when invalid `findSeahorseSpot` samples `spotSamples` 28 points around the player at
  range (clear cone, prefers near the current anchor/pos with a clear path so it slides around the boss). With no
  clear shot it rushes at `pursueBoost` 1.8× speed / `pursueAccel` 1.5× accel and `avoidAhead` fans around
  obstacles ahead. It hovers at the player's height + `hover` (so it only goes above the boss when the player is
  on top). `EmberclawBoss.spawnSeahorses` spawns new seahorses around the boss itself (`adds.seahorseSpawn`:
  horizontal distance 0.55-0.95 × model scale (≈23–40 m) from the boss center, 5-14 m above the basin floor,
  clear of boss hitboxes/level, skipping the 1.05 rad sector on the boss's player-facing side and preferring its
  flanks, never placing them around the player), gives each a valid firing spot around the player (20–26 m, clear
  cone/clearance) as its initial hold point (`SpawnOptions.anchor`) and the AI boosts (`pursueBoost`/`pursueAccel`)
  while more than ~2.5 m from that hold point, only opening fire within ~6 m of it (`atSpot`); ring fallback is
  still around the boss.
  A shot-down suicide crawler (`crawler` kind)
  detonates where it is (`crawlerBlast`: player damage/knockback + explosion sfx/VFX), never just vanishing.
  Enemy drops: `enemy` / `enemySpawn` entities take `drop` (pickup item) and `dropWeapon` (weapon id for `weapon` /
  `ammo`); a set `drop` is guaranteed on a player kill in addition to the shared roll (`enemyDropTuning`): every kill
  drops one role — health 30% (`healthSmall` +5 / 20% `health` +25), armor 10% (`armorShard` +5 / 20% `armor` +25),
  ammo 60% — with an 80/20 common/rare quality roll (specific-drop enemies therefore drop two items) and a 0.1% per-kill chance of mega health / heavy armor
  instead. Dropped health/armor pickups are scaled up over the old 0.8× drop scale (`DROP_SCALE` in combat.ts: small 1.0, medium 1.12, mega 1.28) and rest clear of the floor. There is one generic `ammo` pickup: on collect it picks an owned
  non-full finite-ammo weapon weighted toward the lowest ammo percentage below half max (even above half) and adds
  5% (common) or 20% (rare) of that weapon's max; it stays in the world if every weapon is full. Pickup looks are
  procedural, built by `pickupVisual` (engine `render/healthPickup.ts` + `render/pickupFamily.ts`): health uses the
  selected **Heartbeat** look (dark-glass plus, pink neon outline, cyan ECG trace; `healthPickupTuning.variant = 'pulse'`,
  the seven alternate health studies stay selectable in dev with `?healthPickup=<id>`, gallery `/pickup-lab.html`);
  armor uses **Shieldline** (cyan shield crest with a stepped tapered bottom + violet sine trace; heavy armor adds
  echo outline); generic ammo uses **Surge Cell** (amber energy cell + lime square-wave trace), replacing the earlier
  canister model on pickups/drops (`combat/ammo-model.ts` / `AmmoModel` are no longer loaded
  by the game; the art/optimized files remain on disk). Drops are temporary thrown pickups (`Combat.spawnDrop`: fall,
  bounce, settle; despawn after 20 s).
  Purple blood (`combat/blood.ts`, `combat.blood`, `bloodTuning`): two instanced layers — flying purple globs
  (hit splashes `splash`, death sprays `death`, overkill `rain: true` fountain of blood and guts) and procedural
  purple floor splats (raycast under the death, `splatLife` 16 s, shrink out). Hit splashes on crawler/seahorse
  (`provider.hurt`), death/rain on seahorse kills (rain when overkill >= `overkillFor(hp)`), every crawler blast,
  and the Emberclaw's hits/plate breaks/defeat (`bloodHit`, purple ichor). `BloodFx.eruption(point, opts)` is the
  huge upward grinder spray: fast drops and large gut lumps (`upBase` 34 m/s + spread, long lifetimes) that climb
  out of the pit and rain back; `dropCapacity` is 760 to hold it. Warmed in `buildWarmup`, cleared on
  respawn (`Combat.respawn`) and after warm-up.
- Dialogue (`packages/game/src/dialogue/`): Ink stories in `content/story/` (conventions: its README.md), compiled at
  build time by `packages/editor/src/ink-plugin.ts` (`import story from '….ink'`). `Dialogue` runs conversations
  (pause the game, wheel UI) and barks (`bark_<event>`, own Ink flow, no pause); `dialogueTrigger` entities start
  knots; `BarkEvents` turns game events into barks. MCP: story_check, dialogue_state/start/step/bark/set. `?story=off`
  disables triggers.
  Opening cutscene (`packages/game/src/cutscene/`: `wake.ts` director, `poses.ts` procedural rig poses): a new game
  (menu → New game, or dev `?cutscene=1`, e.g. `?zone=wake-chamber&cutscene=1&menu=off&save=off&story=off`; `?cutscene=0`
  skips it) fades in from black (`#cutscene-fade`) on a straight top-down shot of the wake-chamber bed with her
  lying horizontally (head +Z, `wakeLie`), companion tilted to face the camera (`companion.setTilt`), cuts to a
  diagonal shot from halfway up the room (north-west of the bed) as she sits up (`wakeLift` torso lift via Hips +
  `wakeSwivel` about world up to the west edge), then starts `hub_intro` ("Oh, you're finally here…") with the
  companion parked in front of her seated self (`ConversationStage.eyeOverride` = seated eye, view yaw west), and
  finally blends her standing at the floor spot beside the bed facing the door (south) as the conversation camera
  blends back. Simulation/input/pause are held while `WakeCutscene.blocking`; avatar pose is
  `PlayerAvatar.updateCutscene` (Idle base + `applyWakePose`; `resetPoseState()` on exit); companion is released and
  snapped beside her on finish. `wakeCutsceneTuning` holds timings/camera; `__sandbox.cutscene` +
  `__sandbox.wakeLayout()` + `.preview(layout, {shot, sit, look, stand, fade})` hold a frame for tuning. New-game
  spawn (`wake-chamber` zone.json `spawn`) is the floor beside the bed (498.77, -563.5, 121.9); the `intro-talk`
  trigger is marked fired when the cutscene starts `hub_intro`.
  Companion (`companion.ts`): the Sentinel model (`art/characters/companion-sentinel-game.glb`, imported with `?url`, `load()`ed before the warm-up, material from `pbrCharacterMaterial`) that lazily keeps company in a ring around the player (waits
  before following, keeps pace on the move and up/down with lifts and falls, sidesteps out of the view center only
  while the player is busy: moving or attacked in the last `busyMemory` s (`noteAttack()`), dithers out when it
  fills the screen; collides with the level as a sphere (`radius`), bonks and re-routes on head-on hits, reappears
  if stuck out of sight; drawn/collides through portals in the player's frame; `companionTuning`); size/facing are `MODEL_WIDTH` / `MODEL_YAW`; keep `HEAD_Y`. Toon materials fade per mesh via `userData.fade`. Speaking (`companion.speak(seconds)`, called for every companion conversation line and bark): its eye light (`userData.flash` on the emissive Sentinel Eye Mask) pulses smoothly (~1.75 Hz; `companionTuning.talkPulseRate/talkPulseMin/talkPulseMax`) with a quick fade in/out. Conversations: `ConversationStage` (`dialogue/stage.ts`) parks the companion in
  front of the player and runs the camera: eye-level over-the-shoulder on whoever speaks (near shoulder at the
  screen edge, speaker centered/tighter with slow push-in and gentle drift; every companion line is the companion's
  shot, every player line the reverse shot over the companion's shoulder; two-shot for narration; 180° rule; blends
  in/out of the gameplay rig). `hub_armory_dialog` uses the `gateway` shot instead: main moves the player to the
  armory alcove-mouth mark and turns them toward `hub/wp-gc`; the companion floats out over the void on the
  camera→gateway sight line, and the camera sits behind the player's shoulder aiming between companion and gateway
  (objective below him; reduced DOF; 1.6 s gateway blend-in pan). Depth of field (`conversationPost`, engine `render/conversationFx.ts`, gathered in
  the post pass `speedFx.ts` using the scene pass view depth + bloom texture): focus follows the photographed
  speaker's eyes along the view axis; anything much nearer (the foreground shoulder/head) or farther softens into
  a 24-tap bokeh disk (near/far radii, start/end distances, `dofTwoAmount` for the two-shot); amount ramps with the
  conversation blend and is 0 outside conversations. Live tuning: `tuning_set { companion, conversation }`
  (`__sandbox.convCameraTuning`; `stage.state()` reports shot/dof/focus).
- Progression (`packages/game/src/progress.ts`): an arena is completed when its boss is defeated (completed arenas
  don't rebuild their boss). `gate`, `teleporter` and `dialogueTrigger` take `requires` (zone ids) / `requiresCount`:
  gates open, teleporters appear, triggers fire once met. A teleporter `target` of `zone/id` in an unloaded zone
  travels there. Saved in localStorage (`ogj-save-v1`): completed arenas,
  fired once-only triggers, the Ink story state. `?save=off` / `?save=new`. MCP: progress_state/set/reset.
- Objective tracker (`packages/game/src/objectives.ts`, `ObjectiveTracker` + `#objective-tracker` DOM, hidden
  with the HUD/menu/pause/dialogue/station/editor states): present from the first moment of play and driven by
  saved custom flags. Stages: briefing → talk to the companion (Ink `hub_intro` trigger `intro-talk` sits at the
  wake-chamber spawn and sets `met_companion`; `?story=off` treats the intro as seen) → travel → "Make your way to
  Central Processing" (arriving on the hub's main platform sets `hub-arrived`; 10 s later, while the player is
  still up on the platform and no gate area is cleared yet, the tracker sets `hub-gate-guided`, emits
  `hub-gate-guided`, auto-pings only `hub/wp-gc` for 8 s and plays `hub_gate_hint` directing them to Garbage
  Collection first; clearing the first gate area — whichever one — shows the prominent `nav` Q prompt) →
  clear → "Clear out Central
  Processing" with one required sub-objective per gate area (Garbage Collection gate / Firewall gate / Access
  Control gate, 3 gate drones + 1 ground-floor walker each; each enemy carries its own `clearFlag` and
  `when: "!<flag>"`) plus the optional "Clear the rooftops" objective (3 rooftop walkers: front block, medbay
  and armory roofs) → once all three gate areas are cleared `hub-cleared` is set, terminals unlock and
  requisition +`HUB_CLEAR_CURRENCY` is granted → armory → "Arm yourself at the armory" with primary checkbox
  "Visit the armory" (activating `hub/armory-terminal` sets `hub-armed`); while the player is injured (health
  below `HEALTH_RULES.standardMax`) the hint under that checkbox says to heal up and an optional "Repair station"
  objective points at `hub/wp-repair` / `medbay-terminal`; companion says
  `bark_gates_cleared` when healthy or `bark_gates_cleared_injured` when hurt, and once the repair objective
  resolves (healed) plays `head_to_armory` → head → "Head to Garbage Collection" (the companion says `head_to_gc`
  when `hub_armory_dialog` ends; stepping into the 12 m gate box around `wp-gc` sets `hub-central-arrived`,
  changes the tracker to "Open the Garbage Collection gate" and plays `gc_rocket_prompt`) → siege → "Defend
  Central Processing" (set by `hub-gc-breached` after a Packet Burst rocket blows the debris pile; waves march
  out of the Garbage Collection gate) → secured. Every change of the active objective set emits
  `objectives-changed` and auto-shows the active hub waypoints for 5 s (waiting while a conversation or terminal
  hides them; `hub-gate-guided` still auto-pings only `wp-gc` for 8 s). The optional rooftop objective belongs
  to the clear stage and is dropped when the gateways are cleared; the optional repair objective belongs to the
  armory stage only. Progress, UI and stage events are in `__sandbox.objectives`; MCP `objectives_state` (also
  included in `progress_state`). `reset()` is called on play/reset/travel/respawn as needed.
- Hub junk (`packages/game/src/hub-junk.ts`, `HubJunk` + baked `hub-scatter-data.ts`): static purple cube piles
  (wake-chamber `panels`/`hologram` styles, colours `#8c00ff`/`#9b2cff`/`#7a3cff`) block all three gateway entries —
  one merged-geometry group per pile (merged per style/colour) with one static compound collider. The Firewall and
  Access Control piles are indestructible; the Garbage Collection pile is a quiet combat target (`@hub-junk-gc`) that
  only a Packet Burst rocket hit (direct or splash) blows apart: `HubJunk` calls `onGcPileShot`, main calls
  `HubJunk.explodeGcPile()` (flying cubes + explosions + sfx) and sets `hub-gc-breached` (saved), which removes the
  pile permanently and releases the waiting wave. 66 loose cubes with baked settled transforms (varying sizes,
  orientations including stair/lip/roof tilts) are merged into one group + one static collider; they disappear when
  `garbage-collector-arena:done` (`HUB_SCATTER_CLEAR_FLAG`). Both live under the hub `ZoneRuntime.root` and sync with
  the loaded hub zone and flags (`__sandbox.junk.state()`).
- Hub placed enemies (`enemy` entities with `ai: "patrol"`, `activation: 300` so they all exist on entering the
  hub; `syncPlaced` only spawns placed enemies in `world.current` zone): each gate area has 3 drones floating in
  its `patrolVolume` (`hub-patrol-gc` south, `hub-patrol-fw` NE, `hub-patrol-ac` NW) plus a ground-floor walker
  (`hub-gc-walker`, `hub-fw-walker`, `hub-ac-walker`, each with `drop: "health"` so it drops a 25-health pickup); 3 rooftop walkers (`hub-roof-walker-{front,medbay,armory}`
  — front block y24, medbay/armory roofs y72); and 6 ambient wall spiders (`hub-spider-{s-w,s-e,ne-e,ne-s,nw-w,nw-s}`,
  group `hub-spiders`) mounted ON the building walls they sit beside. Wall spiders are not counted by objectives but
  each has its own `clearFlag`, so a killed spider stays dead. The hub platform is 20% smaller horizontally (XZ
  scaled 0.8 around (500, 99.1), heights unchanged; `hubShell.ts` `HUB_SIDE = 64.8`, `HUB_CUT = 88.8`), with the
  main hub zone geometry/positions scaled to match except the lower entry group beneath the hub (`group: "group"`:
  `surf-ramp`/`ramp-boost`, platform `box`, `armory-to-ramp-2` portal, checkpoint/spawn, `hub-bottom-speech`),
  which keeps its original pre-shrink coordinates/sizes to stay aligned with the wake-chamber portal. Spiders can
  crawl on walls: `EnemyEntity.wallNormal` mounts a placed
  spider on a surface (body center = contact + normal × radius, `Enemy.up`/`face`/`orient()` align the rig and
  muzzle, `wallCrawl()` steps in the tangent plane and ray-seats against the wall; it crawls over corners/edges
  onto adjacent faces/floors via `transitionWallSurface()` / `findEdgeSurface()` and aware spiders walk off and
  drop into ground movement (`leaveWall()`), `wallPatrolGoal()` mills on the wall plane, `gunner()` crawls along
  the wall toward the player and faces along it). `EnemySystem.onClearFlag` fires when every entity sharing a
  `clearFlag` group is dead for good (`placedFlagCleared`, respawn 0); main sets the flag (saved). MCP
  `enemies_state`/`enemies_clear`; editor shows placed enemies/patrol volumes normally.
- Service terminals and hidden requisition (`packages/game/src/stations/`, `terminal` entity, hub):
  the player starts unarmed; a Disintegrator pickup in `wake-chamber` gives the infinite-ammo machine gun.
  Hub has three `terminal` entities (`armory-terminal` = weapons shop, `ammo-vendor` = free ammo restock beside it
  in the armory, `medbay-terminal` = repair station; E in reach/facing activates a station the first time). They are
  always present and drawn, but each has `unlockFlag: "hub-cleared"`: while the flag is unset `StationSystem` refuses
  the interaction (HUD "TERMINAL LOCKED", red prompt without the E keycap, `isLocked()`). Once the first hub clear sets
  `hub-cleared` they stay unlocked forever (so later hub wave fights can be broken up by retreating to restock/heal).
  Bay interiors are `serviceBay` entities
  (`zone/bays.ts`, part colors baked per vertex so each visual is two draws, shaded and glowing: dark steel frame, paneled wall, overhead light, medical cross + green vials, weapons rack and
  3x3 ammo cabinet; consoles are sloped lecterns with a canvas-texture atlas label ARMORY/RESTOCK/HEAL and cyan
  strips). Armory wall mounts are `weaponDisplay` entities: `StationSystem.syncWeaponDisplays()` attaches the real
  gun model from `HeldGun.preview()` (scaled to `length`) and hides it once owned. Activating the armory weapons terminal
  grants Packet Burst (rocket) and Kill Process (rail) free; its UI lists only the unowned stock weapons
  (`ARMORY_STOCK`: Memory Leak, Brute Force, Buffer Overflow — never the free pair) with a 3D preview scene
  (`stations/armory-scene.ts`) and buys one for `ARMORY_COST` hidden requisition. The ammo vendor and repair
  station have no UI: their E prompts restock all ammo / heal health to full for free every time. Currency
  (`currency`) and activated stations (`stations`) are saved in `ogj-save-v1`. No HUD currency counter.
  `__sandbox.stations` + MCP `stations.state/open/close/activate`; `progress_state.stations`.
  `?zone=hub&loadout=start&save=off` for testing.
- Hub wave encounters (`packages/game/src/waves.ts`, `enemyWave` + wave-tagged `enemySpawn` entities): an
  `enemyWave` entity runs `waves` waves in order in its zone. `enemySpawn` entities with `encounter: <enemyWave id>`
  and `wave: n` spawn when wave n starts (position/count/radius/enemy kind per spawner; optional `spawnDelay`; their
  own `activation`/`respawn` unused; rotation yaw = initial facing). The encounter starts when the player in that
  zone is within `activation` m, after `startDelay` s; a wave clears when all its enemies are dead, the next starts
  `waveDelay` s later. Clearing the last wave sets the encounter's `flag` (saved) and grants `reward` requisition
  tokens (default 1); put `!flag` in `when` so a cleared encounter stays gone, and use `when` to gate later stages.
  An encounter with no spawners in wave 1 is dormant (future content). `releaseFlag` holds every wave that starts
  while that flag is unset: its enemies spawn frozen, unaware and invulnerable (at their authored points, not
  ground-snapped) until the flag is set, then `EnemySystem.releaseWaveGroup` unfreezes them to patrol/fight and
  `onWaveRelease` fires. Unfinished encounters reset on death/travel (`waves.reset()` alongside `enemies.reset()`);
  cleared flags persist forever. Hub Garbage Collection gateway breach: `hub-wave-central` (`when: "hub-cleared
  hub-armed !hub-central-wave-cleared"`, flag `hub-central-wave-cleared`, releaseFlag `hub-gc-breached`, 1 wave,
  activation 500 at `[500, 2, 14]`, startDelay 0.6, reward 0): once the armory arms the player, the wave
  spawns held in the portal hallway behind the debris pile (`hub-wc1-*` 3 drones + walker) and waits; the rocket
  blast releases it along the open `hub-march-{left,center,right}-*` waypoint chains out onto the arena floor.
  Clearing that wave completes the tracker's final "secured" state. Editor palette: Wave encounter (activation ring,
  per-wave bars). `__sandbox.waves`, MCP `waves_state`/`waves_reset`.
- Flags and difficulty (`packages/game/src/flags.ts`, engine `zone/conditions.ts`): any entity's `when` ("hard",
  "!hard", "<zone>:done", "returnPath !hard": all terms must hold) decides whether it exists; unset = always. Flags:
  `normal`/`hard` (difficulty; for launch always Normal: `DIFFICULTY_CHOICE` off in flags.ts, no menu choice or prompt, Hard saves load as Normal; `?difficulty=` still switches it), `<zone>:done` (arena completed), custom ones set by
  `flagTrigger` volumes or zone.json `completeFlags` (`flagTrigger.shape`: `box` default, `size` = extents; or
  `cylinder`, vertical, diameter `size[0]`, height `size[1]`; the arena's `collector-fight-start` is a 100 m cylinder).
  Saved in `ogj-save-v1` (`flags`, `difficulty`). Unmet entities are
  `hidden` (no body, not drawn) via `World.setShown`, and `World.entities()`/`get()` skip them, so systems needn't check.
  Editor: toolbar "show: all/normal/hard" previews a difficulty (hidden rows dimmed; Play here switches the game to it).
  MCP: progress_set { flag, value } / { difficulty }. A `surfRamp` with `revealFlag` is cloaked while the flag is unset
  (`Flags.shown` hides it and removes its collider); setting the flag live sweeps a shimmering Fresnel reveal front
  along the curve over `revealTime` s (default 6) via `RampReveal` (`game/ramp-reveal.ts`) and per-object reveal
  uniforms in `render/reveal.ts` (`userData.revealOn`/`reveal`/`revealLength`; stream cubes and ramp boosts reveal
  with it). A flag already set when the zone loads shows the ramp fully; the editor ignores the flag. GC's cyan
  `surf-ramp` uses `gc-path-revealed`, set with the companion bark `gc_path_reveal` ("I'll create a path for us.") on
  the jump-pad platform (`gc-path-reveal-trigger` / `gc-path-reveal-talk`).
- Checkpoints (`packages/game/src/checkpoints.ts`): `checkpoint` = invisible box (editor-only, green) whose `spawn` is a
  `checkpointSpawn` id in its zone; walking in makes it active and deaths respawn there (its yaw). Last one walked
  through wins; entering a zone with its own `spawn` (`World.checkpoint`) falls back to that spawn until a checkpoint
  there is reached (coming back restores it). Not saved across reloads. Palette "Checkpoint" adds a linked pair.
  `__sandbox.checkpoints`, MCP `player_state.checkpoint`.
- Tutorial prompts (`packages/game/src/tutorial/`): keycap + label overlay (`keycaps("WASD")`, `"1-8 / Wheel"`, `LMB`/`RMB`/
  `Wheel`/`Mouse` icons). The `START` sequence (look, move) plays at game start and `WEAPON_START` (fire, switch, melee,
  swap melee) at the first weapon pickup, 2 at a time; holstering (`stow`) is taught on arriving at the hub bottom platform
  through the portal after the drone room (hub `tut-stow` trigger → Ink `tut_stow`). Each prompt goes away when done (or times out).
  `PROMPTS` holds the definitions; keep their keys in step with the input handlers in `apps/sandbox/src/main.ts`. Teach
  a mechanic later with `tutorial.show(id)`, Ink `~ prompt("id")` (e.g. a `dialogueTrigger` with mode bark on a
  knot like `tut_walk`; Ink prompts are urgent: they show at once, bumping the oldest prompt back to the queue;
  the wake chamber hallway teaches crouch and jump this way: `tut_crouch` / `tut_jump`; clearing the first gate area
  (any of the three) shows the prominent `nav` prompt — Q pings the active navigation waypoints, and Q switches a
  focused auto-ping to the full list), or MCP `tutorial_show`. Finished prompts are saved (`tutorial` in `ogj-save-v1`).
  `?tutorial=off`. MCP: tutorial_state/show/reset.
- OpenGame (`@opengamehq/sdk`, docs https://docs.opengame.io, index at /llms.txt): `og.init()` at startup, `og.ready()`
  after the first rendered frame (OpenGame times "playable" from it), `og.onPause` stops the simulation, `og.audio.onHostMute`
  mutes `combat.sfx`. `opengame.json` (repo root) sets the title **Forced Uplink**, build command/output and `requires.renderer: "webgpu"`.
  Deploy is `opengame deploy .` with the OpenGame CLI: every deploy starts a review (5 deploys a day), so
  only with the user's approval. Production builds start in `wake-chamber`.
- Main menu (`packages/game/src/menu/`): `MainMenu` = panel on the left (Continue/Start, New game → (Normal / Hard while `DIFFICULTY_CHOICE` is on) →
  first empty save slot or pick one to replace, Load game, Options). In game, Esc (or the mouse being let go) opens
  its pause screen over the paused game (`showPause`: Resume, Save, Load, Settings, Quit to main menu; not on /editor). In a game started from the menu
  (`playing`) the mouse must be captured: without it the game pauses. Resume (or Esc) closes the menu
  once the mouse is captured (`resumeGame`: a click refused right after Esc is retried a second later); Esc on the
  menu never tries (browsers refuse it): the menu gives way at once to a separate "Click to resume" overlay (`waitForClick`; Esc = back to the
  menu). Only the panel's controls take clicks. Menu, overlay and host pause freeze per-frame animation too (dt 0). `MenuScene` renders a separate real-world clinic with
  five camera moves and its own lighting, depth of field, bloom and FXAA. Edit the shot list in `scene.ts`, the hardware
  in `clinic.ts` (millimetres), and the steel and reflection probe in `finishes.ts`. Re-export the posed mesh with
  `art/characters/export-clinic.py` from the original Midnight Lily remesh. It runs Blender Cloth on the panels in
  `clinic_cloth.py` and bakes their resting shape into the GLB. Keep `CUFF_MM` in sync between the exporter and `clinic.ts`.
  Lily's menu materials (`menu/lily.ts`) ignore the blurry glTF atlas and generate their textures at startup:
  a 1024² bare-skin face decal projected in object space (shared by `Skin` and `Portrait`, soft natural pink-flush
  lips, no makeup), flat dark-charcoal anime-style hair, smooth cotton with soft tone variation and fabric sheen,
  plus skin mottling/pores. Black inverted-hull ink outlines (`addCharacterOutlines`) cover the whole character and
  the clinic hardware.
  Shown at startup on `/` in builds and dev (not with `?zone=`; `?menu=off` skips it, `?menu` forces it). While it's open the game is paused and not drawn. The menu scene stays loaded (and compiled) through play, so Quit to main menu shows it at once. `play(slot, difficulty?)`
  in main.ts resets everything to that save and travels to its `zone` (new game: `START_ZONE`, wake-chamber).
  Saves: `SLOTS` (3) slots in `ogj-save-v1:<n>`, last played in `ogj-save-last` (the old single save became slot 1).
  Options (`settings.ts`, `ogj-settings-v1`): mouse sensitivity, invert Y, FOV, forward surfing (`tuning.forwardSurf`, on by
  default: W alone on a ramp pushes into it, in the air steers toward the camera; `forwardSurfWish` in pmove.ts), resolution (render scale = renderer pixel
  ratio: Native = full screen density up to 2× (default, e.g. 4K on a 4K TV), Native (1440p max) = that capped by the 2560×1440 pixel budget, or 100/85/75/67/50% of the window; the HTML interface stays sharp), bloom detail (High ½ res / Medium ¼ res default / Low ⅛ res; sets `post.bloomResolution`), volume, Hide HUD
  (`hideHud`: `body.hud-off` hides the combat HUD, crosshair, boss bar and tutorial prompts).
  Difficulty is `normal`/`hard`. The jam requires no graphics options, only that the game fills 1920×1080, 1366×768,
  2560×1440, 3440×1440 and 1024×640 and follows window resizes (checked).
- Startup diagnostics (`docs/windows-debugging.md`; made for the Windows black screen): `pnpm lan` = the shipped build
  in vite mode `lan` (`dist-lan`, unminified) on port 4180 for other machines. `src/boot-log.ts` (on there and with
  `?log`; must stay main.ts's first import) logs stages, errors, adapter, pipelines, main-thread stalls and whether the
  canvas is black, sent by a worker so a hang still reports; canvas pictures are read in that worker too
  (on the main thread the readback itself froze the page); `apps/sandbox/diag-plugin.ts` stores it in `logs/diag/` and
  serves `/__diag` (sessions, summaries, notes, guide, the Windows launcher `tools/windows/run.ps1`). WebGPU needs https
  or localhost: over a plain LAN address only the launcher's browser profile has it. Shipped builds never send anything;
  they only show a message when the graphics device is lost.
- `packages/mcp-server`: MCP server `game` (registered in `.mcp.json`). File tools work without the game running.
  Live tools need `pnpm dev` with the page open (HUD shows "mcp connected"). Live edits persist only after `zone_save`.
- `packages/editor`: in-game level editor (dev builds only, toggle with the backquote key on `/editor`; the key does nothing on `/` or with `?zone=`). In dev, `/editor` omits Vite's HMR client so file saves / dev-server restarts from other processes don't auto-reload it mid-edit; use the toolbar **Reload ↻** button (flushes drafts, then reloads) or browser reload to pick up updates (`?live=1` or `?hmr=1` opts back into live reload; `/` keeps it). Fly camera, gizmos,
  outliner, schema-driven inspector, palette, undo/redo, save (⌘S) via a Vite dev endpoint, "Play here" (P).
  Multi-select: ⌘/Ctrl-click (outliner or viewport; Shift-click in the viewport too) toggles, Shift-click in the outliner
  selects a range; a viewport click on a grouped entity selects its group first, a second click (into the selected
  group) the entity, Alt-click the entity directly; the group inspector's position (X/Y/Z of its bounds center) moves every member; the gizmo moves them together (Alt/Option-drag drops a copy instead: `gizmo.cloneDrag`; Duplicate /
  ⌘D copies next to the selection), Group (⌘G) puts them in a `group` (⇧⌘G ungroups a selected group).
  Outliner rows drag (`outliner-drag.ts`): reorder (= the zone file's entity order), into a group by dropping on its header
  or between its members, out of it by dropping between top-level rows, whole groups by their header; one undo step.
  Color fields have a hex box (paste or copy a hex); Copy style / Paste style (inspector) carry every color field plus
  shader, texture, drift and glow from one entity to another (the fields the target has; one undo step).
  Unsaved zone edits are backed up to localStorage (`drafts.ts`, `ogj-editor-draft-v1:<zone>`) with a hash of the zone
  file they started from; on load a draft comes back only if the file is unchanged, else it's dropped. Save deletes
  it; toolbar Revert reloads dirty zones from their files.
  MCP `editor_view` opens it and aims its camera, so `screenshot` can show a build from any angle.
  Surf ramps (`surfRamp`, the only ramp type): `shader` glass (default) or neon (opaque; `neonTexture` grid | edge = glow fading in from the face edges, `edge` vertex attribute); glass `texture` hex | hexLens | lines | crisscross | waves | triangles | dots | clear, `drift` (warp animation speed, per-object uniform; 0 = fixed to the glass). Glass (`render/glass.ts`): transparent, samples one copy of the frame drawn so far via `viewportTexture` (every variant `.sample()`s the same base node: still one copy), one smoothly warped sheet with the pattern painted on (warp from a baked tiling 2D noise texture, one fetch per pixel; hexLens: a lens per tile), fogs itself; `glassLook` uniforms + glowing edge rails (`rails` from `buildSurfRamp`, `sharedGlowSurface`).
  Frozen data streams (garbage collection): `profile: ribbon` (thin strip centered on the curve, both faces surfable),
  `twist` (deg of roll per m, static: a corkscrew; closed loops round to whole turns), `twistOffset`, `orbit` (m off the
  curve along the twisted up axis: a strand spiraling around it; braids = copies 180° apart). Ribbon boosts: `faces`
  left = top, right = underside. Star streams taper with `halfWidthEnd` (linear from `halfWidth` at the first anchor;
  0 = none; `widthScale`, `CurveSample.scale`: collider, ridge lines, cubes and ramp boosts follow it). `shader: stream` (`render/stream.ts`): dark translucent body, a crisp line on every
  ridge (profile corners, from the `edge` attribute) with a fresnel halo around it (`streamLook`), no depth writes so streams
  show through each other; `addStreamDepth` draws its depth afterwards for the fog that stops at it; `cubes` = data cubes
  per 10 m frozen inside the body (`render/streamCubes.ts`: one seeded InstancedMesh per stream, additive glowing
  edges, drawn before the body so it tints them; `streamCubeLook` sizes). Animated streams would be a separate entity. Select one, click anchors/handles to edit, N = draw mode (click to add, drag for handles),
  Alt-drag breaks a handle's mirror. "Close loop" joins the ends (`closed`).
  Ramp boosts (`rampBoost`, `zone/rampBoost.ts`): an accel zone attached to a surf ramp (`ramp` id): `from`/`to` = m along
  the ramp's curve (boosts from → to, follows bends), `height` above its ride surface (`rideSurface` in curve.ts: every
  profile), `faces` for two-sided ramps. Built in the ramp's frame and rebuilt whenever the ramp changes; position/rotation
  unused (editor keeps position at its middle). Editor: no gizmo, drag the sphere/cone/cube handles along the ramp
  (`ramp-boost-tool.ts`); palette adds one on the ramp under the crosshair; an accel zone's "Attach to ramp" converts it.
  Doesn't cross a closed loop's seam. Game: `pads.ts` (same boost rules as accelZone). Resize handles (`resize.ts`, white cubes on the faces) on box, crate, accel zone,
  dialogue trigger, kill plane and teleporter (always a cube): drag a face, the opposite face stays; Alt = both sides. End (or Snap ↓) drops the selection onto
  the surface below. Water (`water` entity, `zone/water.ts`): flood fill from its position at the surface height. Teleporters (`teleporter`,
  logic in `packages/game/src/pads.ts`): a cube (`size` = one edge, so it stays a cube) linked by `target` id; the
  palette adds a linked pair; `oneWay` on the exit = exit only, and in game only its white floor ring is drawn (the editor still shows the whole pad). Speed and facing carry over relative to the two teleporters' rotations. Geometry/colliders come from `packages/engine/src/zone/curve.ts`. Visuals (`render/teleport.ts`): white glowing square ring (no floor pattern) and a holographic stepped voxel tower (`InstancedMesh` cubes, per-pixel mosaic brightness, scan band, fresnel rims) with slowly rising/fading pixel motes; animates entirely in TSL (`time`) with no per-frame CPU work. `color` (default burning orange `0xff6e12`) tints the voxels, not the white ring; visuals are built `TELEPORT_VISUAL_SCALE` (1.1×) larger than `size` so ring, tower and motes stay in proportion; the voxel tower is 3 cube-rows per tier (21 rows, ~1.1×`size` tall). The trigger is only the central `TELEPORT_TRIGGER_SCALE` (0.5×`size`) column in `pads.ts`, so the player walks inside the hologram before it fires. `size` is internal (hidden in the editor inspector; teleporters have no resize handles in `resize.ts`). Arrival FX: `teleport-skin.ts` has 5 player shell styles (`TELEPORT_STYLES`: glitch-scan, scan-sweep, ember-burn, static-flux, phase-ripple; one TSL shader selected by uniform mode; `PlayerAvatar.teleportEffect(color, styleId)` hides ink outlines while active and runs ~0.6–0.7 s); the game uses `DEFAULT_TELEPORT_STYLE` (`ember-burn`). `TeleportFx` (`teleport-fx.ts`, pooled InstancedMesh slots, shader-animated, `warmupTeleportSwirl`) spawns a 1.2 s 3-arm spiral of orange cubes (2 turns, floor to above the head, widening out past the ring) that rotates around the pad/tower, expands, and shrinks to zero as it fades, even on ring-only one-way exits; triggered by `pads.onTeleporter` and the cross-zone travel path. One-way exits still add their instances but the field group is `editorOnly`.
- `apps/sandbox`: dev entry point. `pnpm dev` → http://localhost:5173: `/` = the game as players get it (main menu, then
  the wake chamber; no dev overlay), `/editor` = the world editor (with the stats/controls overlay; opens on load, no menu, starts on wake-chamber; `/editor/` redirects
  there so relative URLs work; dev only, the editor isn't in builds). `?zone=<id>` = start in that zone, no menu. `window.__sandbox` exposes internals (`world`, `zone` = edited zone).
- Editor + streaming: the editor shows the whole world (every zone's boundary = geometry + 10 m gutter; zones within the
  toolbar's load range of the editor camera stream in, shown as a ring) and edits one zone at a time (toolbar picker, or click an entity in another zone). The
  outliner's top row selects the whole zone so the gizmo moves/rotates it; the white face cubes on its boundary box
  resize the zone's `bounds` in world space like an entity resize (drag one face, Alt = both sides, Ctrl = no snap,
  one undo step; works from automatic geometry bounds and writes explicit `bounds` to zone.json, undo clears back to
  automatic). Save writes every zone with unsaved edits. MCP live entity tools take an optional `zone`; `world_state` /
  `world_travel` for streaming; `editor_view {zone}`.
- Hub gate buildings (`hub`, south gate = template for the others): a platform (top y 2, `prism`) pushed back past
  the hub's door face, building at its back, five steps (prisms) on its three front faces: the hub's long diagonal walls
  continue straight past their corners (the side flights end on that line) up to the platform's side corners, then the
  fence angles in to the building just behind its frame. Collision and look are separate: `door-s-*` are
  `invisible` shell walls up to the ceiling (they still light the shield pulse), `door-s-*-fence` are `fence` boxes
  (`solid: false`, drawn as rail + 4 m curtain at the box's bottom, free to angle or offset; fixed profile: only the box's
  length (local X) changes it, so one box can run a whole side; the editor resizes only that axis); hub walls are 0.2 m thin
  boxes (the fence is laid out from the +Z, arena-side face); each zone's fence rails draw as one merged mesh in the game
  (`ZoneRuntime.refreshRails`; the editor shows each fence's own); the portal is 10.8 m
  (three concrete tiles) wide, the hallway's entry matches; the frame holds the
  portal (`hub-canyon`) to a short hallway zone (`synth-sun-hall`, x 1500) whose far portal leads on to `synth-sun/hub`.
  The player has no step-up, so steps are `solid: false` and one `invisible` prism with its own `topPoints`, through the
  middle of every riser (`gate-s-walk`), is what you walk on. Fence spans (shell boxes, `hubShell.ts`) start at their
  box's bottom when it's above the floor, so they step up the stairs; door groups in `gateDoors` get no doorway posts.
  `gate-*` groups (boxes, cylinders, prisms) get the hub concrete, not their glow strips.
- `prism`: convex outline `points` ([x, z], local) extruded `height`; `topPoints` (edges parallel to the bottom's) for
  sloped sides. `invisible` (box, cylinder, prism) = collider drawn only in the editor, as an outline. Box `fence` = drawn as the hub
  fence (rail along local X at its bottom, curtain facing +Z). Cylinder `topRadius` = taper.
- Hollow boxes: a `box` with `hollow: true` is a room, `wall` m thick (default 0.5) inside its `size`; six slab colliders
  (`zone/hollow.ts`).
- Round shapes and lights: `cylinder` (disc, ring wall with `innerRadius`, `arc` < 360 = a section centered on its
  facing, e.g. a wall with a door gap). `box` and `cylinder` take `glow` (> 0 = solid light, `sharedGlowSurface`,
  color × glow via `setGlow`) and `solid: false` (no collider: floor strips, slits). `wake-chamber` (x 500, z 100) is the
  wake-up room; its layout was generated by a script (radial strips, pillars, ceiling slots), edit it in the editor now.
- Fog volumes (`fogVolume` entity, `render/fogVolume.ts`): glowing raymarched fog filling an SDF `shape` (box /
  ellipsoid / cylinder, `rounding`, `softness`) inside `size`; `color` × `glow` (surface) blending to `deepColor` over `gradient` m inward, `density` per m, `noise` (m of billow),
  `noiseScale`, `drift`. One shared material (back faces, no depth test, stops at the scene depth); a baked tiling 64³
  noise texture (period 2 × `noiseScale`) sampled twice per step through a sinusoidal domain warp and a rotated,
  incommensurately scaled second tap (no visible repeating pattern), with distance fog applied at the
  opacity-weighted effective depth so giant layers fade to the horizon correctly. Live: `fogVolumeLook.steps` /
  `contrast`. No collider; the editor selects it by its outline. Wake chamber: `hall-pit-fog` under the hall platforms.
- Shape unions (`packages/engine/src/zone/union.ts`): boxes/cylinders with the same `union` name draw their edge lines as
  one solid (lines inside other members or across their faces are trimmed; `refreshUnions()` per frame when a member
  changes). Editor: multi-select → Union / Separate. Keep unions small (a ring around a room costs ~15 ms per rebuild).
- Doors and switches (`packages/game/src/doors.ts`): `door` = two panels that slide apart (engine `setDoor(key, t)` moves
  panels + colliders; a closing door reopens if the player is in the doorway; shuts itself after `stayOpen` s; opening
  eases out, closing eases in to a slam, `doorEasing.power`; `lights` = glow entities that blend from their own color
  to `openLightColor` as it opens), `switch` toggles its `target` door.
  E = interact (nearest switch in reach the player faces; prompt via the tutorial keycaps). `__sandbox.doors`.
- Moving geometry (`mover` entity; engine `zone/mover.ts` = path math, game `movers.ts` = `MoverSystem`): moves its
  `targets` (ids of anything with a body) and every member of its `groups` (editor groups; `moverTargetIds`) along `path` (offsets from where they're placed, world axes; [0,0,0] implied)
  via `World.setOffset` (visuals + collider; a rebuild resets it, the system re-applies). `mode` pingpong / loop
  (platforms; stop in place while off) / once (triggered: at the end while on, back while off; already on when first
  seen = starts at the end) / occupied (elevator: up to the end while the player stands on it, holds there while
  they stay, back to the start once they leave or respawn/teleport away; deck-pad-9's `mover`). On = `active` flags hold (like `when`) and its switch state (`on`; a `switch` targeting it
  toggles it). Ticks before the player: they ride what they stand on (`groundShape`), get pushed by what moves into them,
  keep the platform's velocity jumping off (vertical: upward part only). Pads, triggers and pickups don't follow.
  Editor: path stops + preview slider in the inspector; the palette's Mover takes the selection as targets; geometry
  sits where it's placed while editing. Garbage Collector arena: landing in the basin (`collector-fight-start`) sets
  `collector-fight`, the three catwalk rings drop to the basin floor (`catwalk-N-drop`), back up after the win.
  `__sandbox.movers.snapshot()`.
- Zones share one coordinate space: keep their boundaries from overlapping (the hub is at x ≈ 500).
- `content/zones/<id>/zone.json`: level data, served at runtime (Vite `publicDir`) and shipped in the build.
  Always write zone files through `serializeZone` (editor save, MCP zone tools do): defaults dropped, stable key order, inline vectors.
- After changing `packages/editor/src/vite-plugin.ts`, restart the dev server (Node caches config-time imports).
- `pnpm typecheck`, `pnpm test:wasm`

## Testing movement
Use `play_run_script` (MCP) or `__sandbox.runScript`: fixed 120 Hz ticks run synchronously, so results don't depend
on frame rate or a hidden tab. Prefer it to wall-clock checks.

## Rules for agents
- **Never deploy or publish to OpenGame without explicit approval from the user** (jam rule).
- Pin three.js to **r184** (required by the particle-fluids library). Write custom shaders in **TSL**, not GLSL.
  three is patched (`patches/three@0.184.0.patch`, pnpm `patchedDependencies`): fat lines trim at the real near plane
  (the stock estimate breaks with reversed depth); clipping groups share their plane vectors across passes and follow
  the current camera (stock three left portal views with the main view's plane, so the portal clip did nothing);
  render contexts that differ only by call depth share shaders (`shaderCacheId`: the scene pass draws at depth 2,
  portal views at 0, and stock three compiled every material twice); `compileAsync` builds transparent double-sided
  materials' back/front passes with the right side and doesn't await pipelines one by one; `renderer.pipelinePromises`
  (array: render() makes missing pipelines async and queues missing node materials in the background build queue,
  `NodeManager.whenBuildsDone()`, skipping objects until ready); WGSL uniform buffers without a name are named by their order in the shader
  (`NodeBuffer_1`…), not by node id: stock three named the portal clip-plane array, bone matrices and instance
  matrices after their node, so every material instance compiled its own vertex shader and pipeline; InstancedMesh matrices use per-instance vertex attributes whenever the geometry leaves room (16 attributes, 8 vertex buffers; else the old uniform array, which bakes the instance count into the shader: one shader per count); and `renderer.compilePipelines`
  (false: compileAsync builds node materials only). After changing it, restart `pnpm dev`.
- Player movement is a kinematic custom controller (Quake pmove), never a Box3D rigid body.
- All third-party code and assets must be licensed for browser distribution. Record them in `THIRD_PARTY_NOTICES.md`.
- Performance is a judging criterion: ≥45 fps median at 1080p, <50 MB before first playable frame, first frame <30 s.
- Commit often with clear messages. Git history is our evidence that the game was made during the jam.
