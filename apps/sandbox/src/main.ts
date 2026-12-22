// Movement sandbox: three.js WebGPURenderer + Box3D WASM + zones streamed from content/zones
// (?zone=<id> picks the start zone; its neighbours stream in as you travel).
// In dev builds it connects to the MCP server (packages/mcp-server) so agents can inspect and edit it live.

import { bootLog } from './boot-log'; // first: it catches errors from everything after it
import * as THREE from 'three/webgpu';
import { BodyType, Physics, type Vec3 } from '@game/box3d-wasm';
import { aimFarSuns, releaseUnused, skipEmptyDraws, geometryPrebuild, BossKind, EnemyKind, parseEnemyDefaults, BackdropRenderer, backdropTuning, newView, DevBridge, portalTuning, backdropTarget, setBackdropOn, PortalIndex, PortalRenderer, PostFx, World, colorNumber, currentSky, installAtmosphere, resolveSky, viewFar, setSky, updateSky, neonLook, toonLook, rampRevealLook, parseZone, postTuning, toonLight, TELEPORT_VISUAL_SCALE, CRUSHER_PERIOD, CRUSHER_STRIKE_T, setHealthPickupVariant, HEALTH_PICKUP_VARIANT_IDS, type Difficulty, type Zone, type ZoneRuntime } from '@game/engine';
import storyJson from '../../../content/story/main.ink';
import { assets, configureModelDecoders, makeWarmer, setModelWarmer, ZoneAssets, ZoneWarmer, GameMusic, MainMenu, MenuMusic, MenuScene, applySettings, loadSettings, pixelRatioFor, saveSettings, BLOOM_DETAIL_SCALE, Checkpoints, Flags, shatterBowls, bowlFractureProvider, FractureSystem, fractureTuning, Doorways, objectBody, type PortalBody, BarkEvents, BossSystem, Companion, Progress, FINAL_ARENA, showEnding, ProgressGates, teleport, ConversationStage, WEAPON_START, WEAPON_ORDER, companionTuning, convCameraTuning, sfxTuning, CROUCH_DROP, Dialogue, DialogueTriggers, DialogueUI, PropSystem, Tutorial, buildWarmup, createParticles, hideIdleParticleGroups, installCompilePacer, compilePacerTuning, warmupParticles, Combat, HeldGun, EnemySystem, playerCylinderDistance, enemySkinColors, NO_ENEMIES, PadSystem, DoorSystem, MoverSystem, Player, ThirdPersonCamera, clampCameraAboveWater, WEAPONS, cameraTuning, PlayerAvatar, skirtTuning, tuning, DeathFx, EnemyDeathFx, PlayerDeath, DEATH_POSE_IDS, DEATH_STYLE_IDS, DEFAULT_DEATH_STYLE, getDeathPose, getDeathStyle, deathStyleForCause, deathStyleForReason, StationSystem, WaveSystem, ArmoryEvent, HUB_CLEAR_CURRENCY, HUB_CLEAR_FLAG, HUB_ARRIVED_FLAG, HUB_ARMED_FLAG, HUB_CENTRAL_FLAG, HUB_BREACH_FLAG, HUB_GUIDE_FLAG, GC_LASER_OBJECTIVE_FLAG, HUB_GATES, HUB_ROOFTOPS, ObjectiveTracker, TeleportFx, WakeCutscene, readWakeLayout, wakeCutsceneTuning, WaypointSystem, waypointTuning, objectiveLabel, HubJunk, DISINTEGRATOR_FIRED_FLAG, platformFireTuning, ArenaJunk, ARENA_JUNK_ZONE, ARENA_BOWL_BROKEN_FLAG, ARENA_FLOOR_BROKEN_FLAG, BOWL_SHARD_TAG, ArenaGrinders, arenaGrinderTuning, ModelProps, DeckCollapse, DECK_COLLAPSED_FLAG, HUB_GC_BREACHED_FLAG, FallingCubes, fallingCubesTuning, HEALTH_RULES, SurfVocals, RampReveal, activeKeybinds, keyTokenFromCode, isTokenBound, bindingHeldBy, defaultKeybinds, KEYBIND_ACTIONS, type KeybindAction, type DeathCause, type DeathPoseId, type DeathStyleId, type Input, type WeaponId } from '@game/game';
import { SPEED_FX, SpeedFx, speedFxTuning, type SpeedFxKind } from '@game/game';
import { hair, idleTuning, IDLE_ROUTINE_DURATION, loadHair, setHairHealth } from '@game/game';
import type { Editor, EditorHost } from '@game/editor';
import { og } from '@opengamehq/sdk';

const TICK = 1 / 120;
/** Spawns the arena boss (dormant) early and loads/warms its model: set at the first-ramp checkpoint, with
 *  later fallbacks on the Disintegrator shot / bowl break. The actual fight starts when the player reaches it. */
const BOSS_SPAWN_FLAG = 'boss-spawned';
/** Garbage Collection checkpoint reached after the first surf ramp (platform 4). */
const BOSS_PRELOAD_CHECKPOINT = 'garbage-collection/checkpoint-2';
const hud = document.getElementById('hud')!;
const loadingStep = (text: string) => {
  document.getElementById('loading-step')!.textContent = text;
  bootLog.stage(text);
};
const params = new URLSearchParams(location.search);
// ?healthPickup=<id> picks the procedural health pickup look for this session (gallery: /pickup-lab.html).
const healthPickupParam = params.get('healthPickup');
if (healthPickupParam && !setHealthPickupVariant(healthPickupParam)) {
  console.warn(`[pickups] unknown healthPickup "${healthPickupParam}"; known: ${HEALTH_PICKUP_VARIANT_IDS.join(', ')}`);
}
/** Where a new game starts (the wake-up room). */
const START_ZONE = 'wake-chamber';
/** Bundled starter level of the shipped Level Editor (Synth Canyon terrain, platform, ramp). */
const PLAYGROUND_ZONE = 'playground';
// Routes: / is the game (main menu, then the wake chamber). /editor (dev only) is the world editor: no menu, the
// editor open, starting on wake-chamber. ?zone= jumps straight into a zone (no menu) on either.
// Temporary playtest routes (also builds): /gc starts in the Garbage Collection hall with the hub objectives done;
// /gc-arena (GC Arena) starts at the center of the arena landing plateau with the arena untouched, as if just arrived.
const editorRoute = import.meta.env.DEV && /\/editor$/.test(location.pathname);
const gcRoute = /\/gc\/?$/i.test(location.pathname);
const gcArenaRoute = /\/gc-arena\/?$/i.test(location.pathname);
const gcPlaytest = gcRoute || gcArenaRoute;
const zoneId = gcArenaRoute ? 'garbage-collector-arena' : gcRoute ? 'garbage-collection-hall' : params.get('zone') ?? START_ZONE;
// Main menu at startup on / (unless ?zone=). ?menu forces it, ?menu=off skips it.
const menuParam = params.get('menu');
const menuOn = menuParam !== null ? menuParam !== 'off' : !editorRoute && !gcPlaytest && !params.has('zone');
/** Hub objectives already completed when a temporary GC playtest route (/gc or /gc-arena) starts. */
const GC_ROUTE_FLAGS = [
  HUB_ARRIVED_FLAG,
  HUB_GUIDE_FLAG,
  HUB_CLEAR_FLAG,
  HUB_ARMED_FLAG,
  HUB_CENTRAL_FLAG,
  HUB_GC_BREACHED_FLAG,
  HUB_BREACH_FLAG,
  ...HUB_GATES.flatMap((g) => g.flags),
  ...HUB_ROOFTOPS.flags,
];
// The dev overlay (stats readout, controls line) shows only on /editor (index.html CSS)
if (editorRoute) document.body.classList.add('dev-overlay');

async function fetchZone(id: string) {
  const res = await fetch(`zones/${id}/zone.json`, { cache: 'no-store' });
  // A missing file can come back as the SPA's index.html with a 200, so check the type too
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(`zone "${id}" not found (${res.status})`);
  return parseZone(await res.json());
}

async function main() {
  // Dev tooling, created at the end of main(); declared first because the render loop reads them.
  let editor: Editor | undefined;
  let bridge: DevBridge | undefined;
  /** Shipped Level Editor session (unlocked by beating Garbage Collection). */
  let playground = false;
  /** Playground level is being played after "Play here" (Esc / ` returns to the editor). */
  let playgroundTesting = false;
  let editorOpening = false;
  /** "Thanks for playing" popup is up (simulation frozen). */
  let endingShown = false;
  /** The Emberclaw's final collapse is running: wait for the player to land or die before rolling the ending. */
  let finalSlamActive = false;
  /** The final arena completes when the boss finishes in the grinder; the ending waits for the player's outcome. */
  let finalEndingPending = false;
  /** Final arena boss died this session: the boss-fight music stays off (until a new session / reset). */
  let bossMusicEnded = false;
  /**
   * Player has reached the arena's central Disintegrator deck (the octagonal pad with the fire console) this session.
   * The arena's Afterimage loop fades out there and stays silent through the charge until the beam fires (Broken
   * Circuit starts); it stays latched if they step off the deck before firing, so the music doesn't restart mid
   * approach. Session-only (not saved); leaving the arena zone still plays that zone's own track.
   */
  let disintegratorDeckReached = false;

  /** Show the ending once: freezes play and returns the splash with its menu / editor choices. */
  function presentFinalEnding() {
    if (playground || editor?.active || endingShown || menu?.open) return;
    finalEndingPending = false;
    finalSlamActive = false;
    endingShown = true;
    keys.clear();
    setScreenshotMode(0);
    combat.sfx.stopVoiceLine();
    if (document.pointerLockElement) document.exitPointerLock();
    showEnding({
      onMenu: () => {
        endingShown = false;
        quitToMenu();
      },
      onEditor: () => {
        endingShown = false;
        void enterPlayground();
      },
    });
  }

  /**
   * After the final arena completes: once the launched player rests on a non-ramp surface (water counts), end the
   * game. Airborne or touching/riding a surf ramp (the slam throws them onto one to jump from) keeps waiting;
   * ramp contacts are checked through the surface shape too, since walkable parts can classify as 'ground'.
   * Shape handles are trusted only in a fresh contact state: teleport/reset clears them (see Player.teleport).
   */
  function restingOffRamp() {
    if (player.state === 'swim') return true;
    if (player.state !== 'ground') return false;
    const shape = player.groundShape;
    if (shape < 0) return false; // no live ground contact (e.g. stale handle after teleport/reset)
    return world.surfaceOf(shape)?.surfRamp !== true;
  }
  function maybeFinishFinalOutcome() {
    if (!finalEndingPending || endingShown || dying) return;
    if (restingOffRamp()) presentFinalEnding();
  }
  /** Opening cutscene (wake chamber): set up after the dialogue system exists; read by the tick/render loop. */
  let cutscene: WakeCutscene | null = null;
  /** Objective waypoint hints (Q): set up after the objective tracker exists; read by input/render. */
  let waypoints: WaypointSystem | null = null;
  // ?cutscene=1 forces the opening cutscene on any start (dev preview, e.g. ?zone=wake-chamber&cutscene=1);
  // ?cutscene=0 / ?cutscene=off skips it for a new game.
  const cutsceneParam = params.get('cutscene');
  const cutsceneForced = !editorRoute && (cutsceneParam === '1' || cutsceneParam === 'on');
  const cutsceneOff = cutsceneParam === '0' || cutsceneParam === 'off';

  // OpenGame SDK: on opengame.gg it talks to the page around the game (pause, mute, players); elsewhere it resolves
  // with no services. og.ready() after the first frame the player can control: OpenGame times "playable" from it.
  const ogStarted = og.init().catch((err) => console.warn('[opengame] SDK did not start', err));
  let hostPaused = false;

  // ---------- renderer / scene ----------
  loadingStep('starting the renderer');
  // Antialiasing is a post-processing pass (PostFx: FXAA by default, ?aa=smaa / ?aa=off), not MSAA
  // Reversed depth (near = 1, far = 0) with float depth buffers: precise all the way out (distant ridges and their
  // lines no longer fight, also in portal views with the camera's 5 cm near plane)
  // ?timestamps enables WebGPU pass timestamps for __sandbox.bench() (gpuMs).
  const renderer = new THREE.WebGPURenderer({ antialias: false, reversedDepthBuffer: true, trackTimestamp: params.has('timestamps') });
  // Options menu settings (localStorage, apart from the saves); the resolution is the renderer's pixel ratio
  const settings = loadSettings();
  renderer.setPixelRatio(pixelRatioFor(settings));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.prepend(renderer.domElement);
  await renderer.init();
  configureModelDecoders(renderer); // Draco + KTX2 for the optimized models (tools/assets/optimize-models.ts)
  const loadTimes = bootLog.track({ rendererInit: performance.now() });
  bootLog.renderer(renderer);
  // Background shader compiles share a few ms per frame once the game runs; loading screens compile flat out
  installCompilePacer(() => !!loadTimes.gameWarmed && !traveling);
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  skipEmptyDraws(renderer);
  const unusedDraws = releaseUnused(renderer);
  const scene = new THREE.Scene();
  installAtmosphere(scene); // sky + fog nodes (per-zone values: zone.json `sky`)
  const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 500);
  const DEFAULT_AMBIENT = { sky: 0x6688ff, ground: 0x110022 };
  const ambient = new THREE.HemisphereLight(DEFAULT_AMBIENT.sky, DEFAULT_AMBIENT.ground, 1.2);
  scene.add(ambient);
  /** Where a zone's look (sky, fog, ambient light) comes from: itself, or the zone named by its `skyFrom` (a group). */
  const lookOf = (z: ZoneRuntime | null | undefined) => {
    if (!z?.skyFrom) return { id: z?.id ?? null, sky: z?.sky, ambient: z?.ambient };
    const src = world.zones.get(z.skyFrom) ?? world.zoneData(z.skyFrom);
    return { id: z.skyFrom, sky: src?.sky, ambient: src?.ambient };
  };
  /**
   * Zones can set their own ambient light (zone.json `ambient`, or their sky group's). Set per view: portal views
   * are lit like the zone they show.
   */
  const applyAmbient = (z: ZoneRuntime | null | undefined) => {
    const a = lookOf(z).ambient;
    ambient.color.setHex(a ? colorNumber(a.sky) : DEFAULT_AMBIENT.sky);
    ambient.groundColor.setHex(a ? colorNumber(a.ground) : DEFAULT_AMBIENT.ground);
  };
  let skyZone: ZoneRuntime | null | undefined;
  let skyKey = '';
  /** Zones set their own sky and fog (zone.json `sky`); blends when the zone changes, at once on the first frame. */
  let skySource: string | null = null;
  const applySky = (z: ZoneRuntime | null | undefined) => {
    const look = lookOf(z);
    const key = JSON.stringify(look.sky ?? null);
    const prev = skyZone;
    skyZone = z;
    if (prev !== undefined && look.id === skySource && key === skyKey) return;
    const first = prev === undefined;
    const edit = look.id === skySource; // same sky edited (or a zone of the same group): at once
    // Through a portal the view is continuous, so its sky switches at once too
    const viaPortal = !!z && !!prev && portals.links.some((l) => (l.zone === prev.id && l.exitZone === z.id) || (l.zone === z.id && l.exitZone === prev.id));
    skySource = look.id;
    skyKey = key;
    setSky(resolveSky(look.sky), first || edit || viaPortal ? 0 : 1.5);
  };
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(30, 60, 20);
  scene.add(sun);
  toonLight.value.copy(sun.position).normalize(); // characters are lit by the same key light
  const grid = new THREE.GridHelper(400, 200, 0x00ffff, 0x103040);
  grid.position.y = 0.01;
  scene.add(grid);

  // Bloom + tone mapping (?post=0 renders without post-processing, for comparisons)
  // FXAA is the default: its single pass is far cheaper than SMAA's three full-resolution passes (with search loops),
  // which dominated frame time on high-DPI screens. ?aa=smaa opts back in for the sharpest lines, ?aa=off for none.
  const aaParam = params.get('aa');
  const post = new PostFx(
    renderer,
    scene,
    camera,
    aaParam === 'smaa' || aaParam === 'fxaa' || aaParam === 'off' ? aaParam : 'fxaa',
    true,
    BLOOM_DETAIL_SCALE[settings.bloomDetail],
  );
  post.enabled = params.get('post') !== '0';

  // Particle effects (packages/game/src/particles.ts): one world, effects from content/effects/*.fx.json
  const particles = createParticles(renderer);
  scene.add(particles.object);
  // Teleporter arrival swirl bursts (pooled pixel cubes around the exit pad)
  const teleportFx = new TeleportFx(scene);

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pixelRatioFor(settings)); // native follows the screen (window moved to another display)
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---------- physics + zone ----------
  loadingStep('loading physics');
  const t0 = performance.now();
  const physics = await Physics.create({ x: 0, y: -tuning.gravity, z: 0 });
  const wasmMs = performance.now() - t0;

  const world = new World({ scene, physics, gravity: tuning.gravity, fetchZone });
  loadingStep('building the level');
  await world.start(zoneId);
  loadTimes.zoneBuilt = performance.now();
  /** Zone the editor and the live MCP entity tools work on: follows the player's zone unless the editor picked another. */
  let editZoneId = zoneId;
  const zone = (): ZoneRuntime => world.zones.get(editZoneId) ?? world.current!;
  const zoneById = (id?: string) => {
    if (!id) return zone();
    const z = world.zones.get(id);
    if (!z) throw new Error(`Zone "${id}" isn't loaded. Loaded: ${[...world.zones.keys()].join(', ')}`);
    return z;
  };

  // ---------- player ----------
  // The player's mover and the camera ignore enemies (they're for weapons to hit, not to stand on)
  const player = new Player(physics, (shape) => (world.surfaceOf(shape)?.surface === 'skate' ? 0 : 1),
    NO_ENEMIES, (shape) => world.surfaceOf(shape)?.surfRamp === true,
    (shape) => world.surfaceOf(shape)?.alwaysSurf === true);
  const pads = new PadSystem(world, () => tuning.gravity);
  const doors = new DoorSystem(world); // sliding doors + wall switches (E)
  // Teleporters turn the view with the player (exit facing = entry facing relative to the teleporter)
  pads.onTeleport = (yawDelta, from, to) => {
    rig.yaw += yawDelta;
    gameMusic?.noteTeleport(from, to);
    // Through a see-through portal the companion comes along (keeps its place beside you); teleporters snap it
    const link = portals.links.find((l) => l.key === from && l.exitKey === to);
    if (link) companion.carry(link);
    else companion.snap(player.position, rig.yaw);
  };
  const rig = new ThirdPersonCamera(camera, physics);
  rig.mask = NO_ENEMIES;
  // The gameplay camera (and conversation/cutscene cameras, see render) stays above water: the basin is shallow.
  rig.waterTop = (x, z) => world.waterTopAt(x, z);
  // See-through portals: one index (refreshed per tick and frame) shared by everything that can cross them
  const portals = new PortalIndex(world);
  const portalViews = new PortalRenderer(renderer, scene);
  const backdrop = new BackdropRenderer(renderer, scene, () => [particles.object, combat.leak.object, combat.blood.object, fracture.object]); // 3D skyboxes (zone.json `backdrop`)
  Object.assign(window, { __portalViews: portalViews, __portalTuning: portalTuning }); // (debugging)
  pads.portals = portals;
  rig.portals = portals;
  let deaths = 0;
  /** Death sequence playing: the simulation is frozen while the avatar plays its pain pose and dissolves. */
  let dying = false;
  /** Kill-plane falls: the body keeps falling (momentum + gravity) during the death beat and the camera follows it. */
  let deathFalling = false;
  /** Set once the avatar exists (below); respawn/die read it through this closure. */
  let deathDirector: PlayerDeath | null = null;
  /** Quiet preview deaths (__sandbox.death.play) skip the companion respawn bark. */
  let deathQuiet = false;
  // ?deathPose=<id|random> / ?deathStyle=<id|random> seed death PREVIEWS (__sandbox.death.play with no style).
  // Real deaths follow the killing weapon / hazard (deathStyleForReason).
  const deathPoseParam = params.get('deathPose');
  const deathPoseOverride: DeathPoseId | 'random' | undefined =
    deathPoseParam === 'random' ? 'random' : getDeathPose(deathPoseParam)?.id;
  const deathStyleParam = params.get('deathStyle');
  const deathStyleOverride: DeathStyleId | 'random' | undefined =
    deathStyleParam === 'random' ? 'random' : getDeathStyle(deathStyleParam)?.id as DeathStyleId | undefined;
  if (import.meta.env.DEV && deathPoseParam && !deathPoseOverride) console.warn(`[death] unknown deathPose "${deathPoseParam}"; known: ${DEATH_POSE_IDS.join(', ')}`);
  if (import.meta.env.DEV && deathStyleParam && !deathStyleOverride) console.warn(`[death] unknown deathStyle "${deathStyleParam}"; known: ${DEATH_STYLE_IDS.join(', ')}`);
  const randomPose = () => DEATH_POSE_IDS[Math.floor(Math.random() * DEATH_POSE_IDS.length)];
  /** Pose/style for a death preview: URL overrides, else defaults/random. */
  const previewChoice = () => {
    const pose = !deathPoseOverride || deathPoseOverride === 'random' ? randomPose() : deathPoseOverride;
    const style = !deathStyleOverride ? DEFAULT_DEATH_STYLE
      : deathStyleOverride === 'random' ? DEATH_STYLE_IDS[Math.floor(Math.random() * DEATH_STYLE_IDS.length)] : deathStyleOverride;
    return { pose, style };
  };
  /**
   * Start the death beat. `pose`/`style` are explicit (preview or weapon-mapped); `quiet` skips the respawn bark.
   * `fall` (kill-plane deaths) keeps the body's momentum and keeps it falling during the beat; every other death stops
   * the player in place while the simulation freezes.
   */
  const startDeath = (_reason: string, pose?: DeathPoseId, style?: DeathStyleId, quiet = false, fall = false) => {
    if (dying) return;
    deaths++;
    dying = true;
    deathQuiet = quiet;
    deathFalling = fall;
    player.endSurf(); // die out of surf mode: no surf air control or boot glow during the death beat
    player.prevPosition = { ...player.position };
    if (!fall) {
      // Stop dead where they are: no interpolation slide, no velocity-driven effects while the sequence plays.
      player.velocity = { x: 0, y: 0, z: 0 };
      player.sliding = false;
    }
    combat.sfx.stopVoiceLine();
    combat.sfx.playDeathScream(fall);
    deathDirector?.start(pose && getDeathPose(pose) ? pose : randomPose(), style && getDeathStyle(style) ? style : DEFAULT_DEATH_STYLE);
  };
  /**
   * Player died (kill plane, own rockets, enemy weapons, ...): play a random pain pose + the derez style for the
   * killing weapon/hazard (Cube Collapse by default), then respawn (finishDeath).
   */
  const die = (reason = 'you fell', cause?: DeathCause, fall = false) =>
    startDeath(reason, randomPose(), deathStyleForReason(reason, cause), false, fall);
  /** The death sequence finished: respawn with a fresh loadout. */
  const finishDeath = () => {
    if (!dying) return;
    // Once the final slam has broken the arena floor (also if that state was reloaded, clearing the in-memory flag),
    // any death in the arena is the end of the game.
    const finalCollapse = finalSlamActive || (world.current?.id === FINAL_ARENA && flags.has(ARENA_FLOOR_BROKEN_FLAG));
    dying = false;
    deathFalling = false;
    deathDirector?.finish(); // restore the avatar; leftover debris keeps falling and fades out after respawn
    if (finalCollapse) {
      // Died after the Emberclaw's last slam (e.g. fell through the broken floor into the grinder): the game is over.
      // If the player died while the boss was still falling, finish the arena bookkeeping and clear its adds now.
      if (!progress.isComplete(FINAL_ARENA)) {
        bosses.killEmberclawAdds();
        progress.complete(FINAL_ARENA);
      }
      presentFinalEnding();
      return;
    }
    respawn();
    combat.sfx.playRespawn();
    combat.respawn();
    enemies.reset(); // fresh enemies after a death
    waves.reset(); // wave encounters start over from wave 1
    fracture.reset();
    bosses.reset(); // and a fresh boss fight
    barks.reset(); // fresh boss wake/callout state
    props.reset(); // broken crates come back, spawned boxes go
    if (!deathQuiet) {
      // In a room with a companion hint: repeat it (and its control prompt) on some deaths (about 1 in 3); otherwise the respawn bark.
      if (!triggers.replayHint()) barks.respawned();
    }
  };
  // Companion: lazily keeps company in a ring around the player; conversations stage it (dialogue/stage.ts)
  const companion = new Companion(physics, NO_ENEMIES);
  companion.portals = portals;
  scene.add(companion.object);
  /** The game camera carried back through `link` (camera arm reaching through it) to the player's side. */
  const backCam = new THREE.PerspectiveCamera();
  backCam.matrixAutoUpdate = false;
  const throughCamera = (cam: THREE.PerspectiveCamera, link: { xf: THREE.Matrix4 }) => {
    cam.updateMatrixWorld();
    backCam.copy(cam);
    backCam.matrixWorld.copy(link.xf).invert().multiply(cam.matrixWorld);
    backCam.matrixWorld.decompose(backCam.position, backCam.quaternion, backCam.scale);
    backCam.matrixWorldInverse.copy(backCam.matrixWorld).invert();
    return backCam;
  };
  // Checkpoints: the last `checkpoint` box walked through sets where dying respawns you (packages/game/src/checkpoints.ts).
  // Silent: nothing on screen when one is reached.
  const checkpoints = new Checkpoints(world, player);
  // Temporary /gc playtest route: start at the Garbage Collection Hall checkpoint, facing the portal to GC.
  // /gc-arena starts at the center of the arena landing plateau, as if just arrived from the stream.
  if (gcRoute) checkpoints.restore('garbage-collection-hall/checkpoint');
  else if (gcArenaRoute) checkpoints.restore('garbage-collector-arena/landing-checkpoint');
  /** Clears the special idle at once; replaced with the avatar's resetIdle() once the avatar exists. */
  let resetIdle = () => {};
  /** Migrates a stale arena checkpoint once the arena fight is active (assigned after the flags exist). */
  let ensureArenaCheckpoint = (): boolean => false;
  const respawn = () => {
    waypoints?.hide();
    if (dying) {
      dying = false;
      deathDirector?.cancel();
    }
    doors.reset(); // back to authored states; flag-gated doors reopen on the next tick if their flag is set
    resetIdle();
    deathFalling = false;
    rig.dolly = 0;
    ensureArenaCheckpoint();
    const s = checkpoints.spawnPoint() ?? world.spawnPoint();
    player.teleport(s.position);
    rig.yaw = s.yaw;
    rig.bodyOffset = 0; // facing the spawn's way
    companion.snap(player.position, rig.yaw);
  };
  respawn();

  // ---------- combat ----------
  const combat = new Combat(
    physics,
    world,
    player,
    {
      ray: () => {
        rig.update(player.position, player.horizontalSpeed);
        camera.updateMatrixWorld();
        const origin = camera.position.clone();
        const dir = camera.getWorldDirection(new THREE.Vector3());
        if (rig.through) {
          // The camera looks back at the player through a portal: aim from the player's side of it
          origin.applyMatrix4(rig.through.xf.clone().invert());
          dir.applyQuaternion(rig.through.turn.clone().invert());
        }
        return { origin, dir };
      },
      pitch: () => rig.pitch,
    },
    scene,
  );
  // Every weapon with full ammo: dev, on /editor or with ?zone= (?loadout=start for the real one, unarmed).
  // The game route (/) and builds start unarmed; ?loadout=all forces every weapon there.
  const loadoutParam = params.get('loadout');
  combat.devAllWeapons = import.meta.env.DEV && (loadoutParam === 'all' || (loadoutParam !== 'start' && (editorRoute || params.has('zone'))));
  combat.respawn();
  combat.onPlayerDeath = (reason, cause) => die(reason, cause);
  const enemies = new EnemySystem(physics, world, player, combat, scene);
  // Death pieces (three-pinata, fracture/fracture.ts): enemies blow apart, the GC bowl shatters
  const fracture = new FractureSystem(physics, scene, particles, () => tuning.gravity);
  enemies.fracture = fracture;
  combat.portals = portals;
  enemies.portals = portals;
  const defaultsResponse = await fetch('enemies.json', { cache: 'no-store' });
  if (!defaultsResponse.ok) throw new Error(`Enemy defaults failed to load (${defaultsResponse.status})`);
  const { profiles, sentinelSkinColor, bosses: bossProfiles } = parseEnemyDefaults(await defaultsResponse.json());
  enemies.sentinelSkinColor = sentinelSkinColor;
  companionTuning.skinColor = sentinelSkinColor; // the companion is a Sentinel too: same family housing color
  for (const kind of EnemyKind.options) {
    const profile = profiles[kind];
    if (profile) enemies.setProfile(kind, profile);
  }
  if (import.meta.env.DEV && params.get('hitboxes') === '1') enemies.hitboxes = true;
  combat.groundMask = NO_ENEMIES;
  const bosses = new BossSystem(physics, world, player, combat, enemies, scene);
  bosses.fracture = fracture; // shell plates shatter into fracture pieces like the enemies
  // Emberclaw's arena slam launches the player onto the nearest lower arena ramp; turn the view to face the center.
  bosses.onRampLaunch = ({ aimYaw }) => {
    rig.yaw = aimYaw;
    rig.bodyOffset = 0;
    rig.pitch = 0;
    rig.bodyPitch = 0;
  };
  for (const kind of BossKind.options) {
    const profile = bossProfiles?.[kind];
    if (profile) bosses.setProfile(kind, profile);
  }
  /** Loaded and warmed up: the pause menu can open. */
  let gameReady = false;
  /** The game's shader warm-up (runs behind the main menu; play() waits for it). */
  let gameWarm: Promise<void> = Promise.resolve();
  /** Pipelines the warm-up has asked for and got so far (the wait's progress readout). */
  const warmProgress = { asked: 0, ready: 0 };
  /** Wait for the warm-up behind the black session cover, saying so: on a first visit it can take a long time. */
  const waitForWarm = async () => {
    if (loadTimes.gameWarmed) return gameWarm;
    const wait = document.getElementById('session-wait')!;
    const line = wait.querySelector('small')!;
    const show = () => {
      const { asked, ready } = warmProgress;
      line.textContent = `${asked ? `${ready} of ${asked} shaders · ` : ''}only slow the first time you play`;
    };
    show();
    wait.classList.add('show');
    bootLog.stage('session: waiting for shaders');
    const timer = setInterval(show, 250);
    await gameWarm.finally(() => {
      clearInterval(timer);
      wait.classList.remove('show');
    });
  };
  /** In a game started from the menu: the mouse must be captured, else the game pauses (pause menu). */
  let playing = false;
  /** Loading a game session from the menu (play()): don't draw or update the world until the player is placed. */
  let sessionLoading = false;
  /** Opaque cover shown while a session loads; lifted after the first frame at the placed location renders. */
  const sessionFade = document.getElementById('session-fade')!;
  /** Opens the pause menu (set once the menu exists; events before that do nothing). */
  let pause = (): boolean => false;

  const avatar = new PlayerAvatar(renderer, particles);
  resetIdle = () => avatar.resetIdle();
  avatar.glassUnder = (shape) => world.surfaceOf(shape)?.glass === true; // surf glow over glass ramps (surf-pose.ts)
  const playerMesh = avatar.root;
  scene.add(playerMesh);
  // Player death: 4 pain poses + 7 derez styles (death/), frozen-pose simulation outside tick, driven per rendered frame.
  const deathFx = new DeathFx(scene);
  deathDirector = new PlayerDeath(avatar, deathFx, () => combat.sfx.playPlayerDerez(), () => combat.sfx.playDeathOnset());
  // Enemy death bursts (same styles, lighter pooled FX): EnemySystem picks the style from the killing weapon.
  const enemyDeathFx = new EnemyDeathFx(scene);
  enemies.deathFx = enemyDeathFx;
  // Teleporter arrival: Ember Burn player shell + a swirl of pixel cubes around the exit pad.
  const teleporterArrived = (exit: { position: [number, number, number]; rotation: [number, number, number]; size: number; color?: number | string }) => {
    combat.sfx.playTeleport();
    const color = colorNumber(exit.color ?? 0xff6e12);
    teleportFx.burst({ position: exit.position, rotation: exit.rotation, size: exit.size * TELEPORT_VISUAL_SCALE, color });
    avatar.teleportEffect(color);
  };
  pads.onTeleporter = (_exitKey, exitDef) => teleporterArrived(exitDef);
  let padLaunched = false;
  pads.onJumpPad = (_key, def) => {
    combat.sfx.playPadLaunch();
    padLaunched = def.muteBark !== true; // quiet pad: no launch bark, so the landing hint/prompt fires at once
  };
  pads.onBoost = () => combat.sfx.playBoostEnter();
  // Sense-of-speed overlays (speedfx.ts): saved choices (can be changed via __sandbox.speedFx / MCP tuning_set)
  const speedFx = new SpeedFx(avatar.trail);
  scene.add(speedFx.group);
  speedFx.load();
  // Experimental holographic hair (hair.ts): saved look choices, colours follow health; ?hair=off restores auburn
  loadHair();
  if (params.get('hair') === 'off' || params.get('hair') === '0') hair.look.enabled = false;
  // Screenshot mode (Options → Keybinds, default F12): 0 normal → 1 HUD hidden → 2 HUD + character hidden → 0.
  // Presentation only: physics, camera, controls and gameplay keep running; settings and saves are untouched.
  // State 1 hides the gameplay HUD via `body.screenshot-hud` (CSS in index.html); state 2 also hides the player's
  // visuals (avatar, outlines, held gun, hair, teleport shell), their speed afterimages and the companion's visuals.
  let screenshotMode: 0 | 1 | 2 = 0;
  const applyScreenshotMode = () => {
    const hideCharacter = screenshotMode >= 2;
    document.body.classList.toggle('screenshot-hud', screenshotMode >= 1);
    document.body.classList.toggle('screenshot-character', hideCharacter);
    playerMesh.visible = !hideCharacter;
    companion.hidden = hideCharacter;
    speedFx.hidePlayer = hideCharacter;
  };
  const setScreenshotMode = (mode: number) => {
    screenshotMode = mode === 1 ? 1 : mode === 2 ? 2 : 0;
    applyScreenshotMode();
  };
  const cycleScreenshotMode = () => {
    setScreenshotMode((screenshotMode + 1) % 3);
    return screenshotMode;
  };
  if (editorRoute) {
    const help = document.getElementById('help');
    if (help) help.textContent = help.textContent!.replace('1-6 / wheel weapons', '1-6 weapons · wheel zoom');
  }
  // The gun in hand (models load with the companion, before the warm-up); bolts leave its barrel tip
  const heldGun = new HeldGun();
  playerMesh.add(heldGun.object);
  combat.gunMuzzle = (weapon, center, dir) => heldGun.muzzle(weapon, center, dir);
  combat.particles = particles;
  const aimEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const aimDir = new THREE.Vector3();
  // Whatever stands in a portal (player, enemies, projectiles) is drawn on each side of it: views of the far side
  // see it moved through the portal (Doorways)
  const doorways = new Doorways();

  // Crates and RMB boxes: mass, health, pushing, buoyancy
  const props = new PropSystem(physics, world, player, combat, scene, () => tuning.gravity);
  const throwBox = (p: Vec3, v: Vec3) => props.spawnBox(p, v);
  player.waterLevel = (p) => world.waterAt(p);

  // ---------- input ----------
  // Bindings are customisable (Options → Keybinds, keybinds.ts): `keys` holds raw held inputs (keyboard
  // `e.code` and `MouseN` while pointer-locked) and every check goes through the live mapping.
  const keys = new Set<string>();
  /** Is the action's current binding among the held raw inputs? (Shift / Alt / Ctrl / Meta match either side.) */
  const held = (binding: string) => {
    for (const raw of keys) if (bindingHeldBy(binding, raw)) return true;
    return false;
  };
  /** Keys that make the character face the camera's way (free look while none is held): move, jump, crouch, walk. */
  const bodyHeld = () => {
    const b = activeKeybinds();
    return held(b.forward) || held(b.back) || held(b.left) || held(b.right) || held(b.jump) || held(b.crouch) || held(b.walk);
  };
  let scripted: Partial<Input> | null = null;
  // Alt/Option = walk by default. While it's bound, the browser must not act on it or on the keys pressed with it
  // (Alt focuses the menu bar, Alt+D the address bar, Alt+F opens the menu, Alt+arrows go back), or the game loses
  // focus. Capture phase, so it holds whatever handles the key later; Cmd combos stay the browser's (dev tools).
  const blockAlt = (e: KeyboardEvent) => {
    if (editor?.active || e.metaKey) return;
    if ((e.target as Element | null)?.closest?.('input, textarea, [contenteditable]')) return;
    if (!Object.values(activeKeybinds()).includes('Alt')) return; // nothing uses Alt: leave it to the browser
    if (e.altKey || e.code === 'AltLeft' || e.code === 'AltRight') e.preventDefault();
  };
  addEventListener('keydown', blockAlt, true);
  addEventListener('keyup', blockAlt, true);
  /** Edge-triggered actions for a pressed binding token (keyboard key, mouse button or wheel direction). */
  const pressToken = (token: string) => {
    const b = activeKeybinds();
    if (token === b.interact) {
      combat.sfx.unlock();
      if (!stations.interact() && doors.interact()) combat.sfx.playSwitch();
    } else if (token === b.holster) {
      combat.setStowed(!combat.stowed);
    } else if (token === b.waypoints) {
      if (!document.body.classList.contains('in-menu')) {
        waypoints?.toggleHint();
        tutorial.did('nav');
      }
    } else if (token === b.weaponNext) {
      combat.cycle(1);
    } else if (token === b.weaponPrev) {
      combat.cycle(-1);
    } else if (token === b.screenshot) {
      cycleScreenshotMode();
    } else if (token === b.fire) {
      // A press while stowed draws the weapon; holding the input fires once the draw finishes (Combat.tick gates on
      // !stowed && switchT <= 0), and release stops it.
      if (combat.stowed) combat.setStowed(false);
    } else {
      for (let slot = 1; slot <= 6; slot++) {
        if (token === b[`slot${slot}` as keyof typeof b]) {
          combat.selectSlot(slot);
          break;
        }
      }
    }
  };
  addEventListener('keydown', (e) => {
    if (endingShown) return; // the "thanks for playing" popup owns the keyboard
    if (editor?.active || dialogue.active || stations.uiOpen || cutscene?.blocking) return; // conversations / terminals / cutscene own the keyboard
    if (playground && !editor?.active) {
      // Playing the edited level (Play here): Esc or ` returns to the editor.
      if ((e.code === 'Escape' || e.code === 'Backquote') && !e.repeat) {
        e.preventDefault();
        editor?.open();
      }
      return;
    }
    if (document.body.classList.contains('in-menu')) return; // menu (and keybind capture) own the keyboard
    avatar.noteActivity(); // any key press restarts the special-idle countdown
    // The mouse wasn't captured: Esc itself opens the pause menu (and stops there: the menu's Esc would resume)
    if (e.code === 'Escape' && !e.repeat && pause()) return void e.stopImmediatePropagation();
    const b = activeKeybinds();
    const token = keyTokenFromCode(e.code);
    if (isTokenBound(b, token)) e.preventDefault(); // bound keys (Space, F12, Tab, arrows...) keep their browser default out of play
    keys.add(e.code);
    if (e.repeat) return; // edge actions ignore held-key repeats
    pressToken(token);
    if (import.meta.env.DEV && e.code === 'KeyH') enemies.hitboxes = !enemies.hitboxes; // debug: outline enemy hitboxes
  });
  addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });
  addEventListener('blur', () => keys.clear());
  const canvas = renderer.domElement;
  // No browser right-click menu anywhere in the game (text fields keep theirs: copy and paste in the editor)
  addEventListener('contextmenu', (e) => {
    if (!(e.target as Element | null)?.closest?.('input, textarea, [contenteditable]')) e.preventDefault();
  });
  canvas.addEventListener('mousedown', (e) => {
    if (endingShown) return;
    if (editor?.active || dialogue.active || stations.uiOpen || cutscene?.blocking) return; // conversations / terminals / cutscene take clicks on their own UI
    if (document.body.classList.contains('in-menu')) return;
    avatar.noteActivity();
    combat.sfx.unlock();
    if (document.pointerLockElement !== canvas) return void canvas.requestPointerLock();
    const token = `Mouse${e.button}`;
    keys.add(token);
    pressToken(token);
  });
  addEventListener('mouseup', (e) => {
    keys.delete(`Mouse${e.button}`);
  });
  // Weapon scroll: the first wheel event after a pause steps immediately (mice with smooth/small deltas
  // send only ~10-15 px per notch). Within a continuous stream (trackpad swipe, momentum) accumulate to a
  // notch-sized delta, step once, then ignore the wheel for a moment.
  const WHEEL_STEP = 40; // pixels of delta per weapon step within a stream
  const WHEEL_COOLDOWN = 50; // ms between steps
  const WHEEL_IDLE = 100; // ms without wheel events = a new gesture
  const ZOOM_WHEEL_STEP = 0.0015; // editor route: zoom amount per pixel of wheel delta
  let wheelAcc = 0;
  let wheelLast = 0; // time of the last step
  let wheelSeen = 0; // time of the last wheel event
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (endingShown || editor?.active || cutscene?.blocking || document.pointerLockElement !== canvas) return;
      avatar.noteActivity();
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      // /editor only: the wheel zooms the gameplay camera in (up) and out (down) instead of cycling weapons;
      // 0 = the normal, farthest distance, 1 = closest. Weapons stay on the number hotkeys.
      if (editorRoute) {
        rig.zoom = THREE.MathUtils.clamp(rig.zoom - THREE.MathUtils.clamp(dy, -150, 150) * ZOOM_WHEEL_STEP, 0, 1);
        return;
      }
      const now = performance.now();
      const idle = now - wheelSeen > WHEEL_IDLE;
      wheelSeen = now;
      if (idle) {
        wheelAcc = 0;
        if (dy === 0) return;
        pressToken(dy > 0 ? 'WheelDown' : 'WheelUp'); // default: next / previous weapon
        wheelLast = now;
        return;
      }
      if (now - wheelLast < WHEEL_COOLDOWN) {
        wheelAcc = 0; // swallow momentum during the cooldown
        return;
      }
      wheelAcc += dy;
      if (Math.abs(wheelAcc) < WHEEL_STEP) return;
      pressToken(wheelAcc > 0 ? 'WheelDown' : 'WheelUp');
      wheelAcc = 0;
      wheelLast = now;
    },
    { passive: true },
  );
  document.addEventListener('pointerlockchange', () => {
    // Releasing the mouse lets go of any held mouse buttons (keyboard keys keep their own keyup / blur)
    if (document.pointerLockElement !== canvas) for (const raw of [...keys]) if (raw.startsWith('Mouse')) keys.delete(raw);
    // Esc while the mouse is captured only lets it go (the page never sees the key): that opens the pause menu.
    // Checked a moment later, so conversations and menus that free the mouse themselves are open by then.
    if (!document.pointerLockElement) {
      if (playground && !editor?.active) {
        // Playing the edited level: releasing the mouse returns to the editor.
        if (!editorOpening) editor?.open();
      } else setTimeout(() => !document.pointerLockElement && pause(), 0);
    }
    // Resume closes the pause menu (or "Click to resume") only once the mouse is captured
    if (document.pointerLockElement === canvas && (menu?.pausedOpen || menu?.waiting)) menu.hide();
  });
  addEventListener('mousemove', (e) => {
    if (endingShown || !document.pointerLockElement || editor?.active || dying || cutscene?.blocking) return;
    if (!e.movementX && !e.movementY) return;
    avatar.noteActivity(); // mouse-look is input too
    rig.look(e.movementX, e.movementY);
  });

  function readInput(): Input {
    if (scripted) return { forward: 0, right: 0, jump: false, yaw: rig.yaw, pitch: rig.pitch, ...scripted };
    const b = activeKeybinds();
    return {
      forward: (held(b.forward) ? 1 : 0) - (held(b.back) ? 1 : 0),
      right: (held(b.right) ? 1 : 0) - (held(b.left) ? 1 : 0),
      jump: held(b.jump),
      walk: held(b.walk),
      crouch: held(b.crouch),
      yaw: rig.yaw,
      pitch: rig.pitch,
      fire: held(b.fire),
    };
  }

  // ---------- simulation ----------
  let peakSpeed = 0;
  let simulationSeconds = 0;
  let moverMoving = false;
  let catwalkMoving = false;
  let lastJumpOrLanding = -Infinity;
  /** Distant press stroke when a powered crusher in the visible backdrop reaches the anvil. */
  function tickPressSounds(prev: number, cur: number) {
    if (!world.current) return;
    const bd = world.backdropOf(world.current.id);
    if (!bd || bd.zone !== 'gc-backdrop') return;
    const bz = world.zones.get(bd.zone);
    if (!bz) return;
    for (const inst of bz.entities.values()) {
      const def = inst.def;
      if (def.type !== 'crusher' || inst.hidden || def.powered === false) continue;
      const phase = def.phase ?? 0;
      const a = (prev + phase * CRUSHER_PERIOD) % CRUSHER_PERIOD;
      const b = (cur + phase * CRUSHER_PERIOD) % CRUSHER_PERIOD;
      if (a < CRUSHER_STRIKE_T && b >= CRUSHER_STRIKE_T) {
        combat.sfx.playPressDistant();
        break;
      }
    }
  }
  let lastHintZone: string | null = null;
  /** `live`: real play (scripted runs and benchmarks don't advance the tutorial or touch its save). */
  function tick(input: Input, live = false) {
    junk.sync();
    arenaJunk.sync();
    arenaGrinders.sync();
    const curZone = world.current?.id ?? null;
    if (live && !playground && curZone !== lastHintZone) {
      lastHintZone = curZone;
      if (curZone === ARENA_JUNK_ZONE && !flags.has(ARENA_BOWL_BROKEN_FLAG)) {
        combat.hud.message('REACH THE DISINTEGRATOR DECK · FIRE THE CONSOLE TO CLEAR THE CLOG');
      }
    }
    if (cutscene?.blocking) return; // cutscenes freeze the simulation
    const prevSeconds = simulationSeconds;
    simulationSeconds += TICK;
    if (dying) {
      if (deathFalling) {
        // Kill-plane fall: keep momentum + gravity while the death beat plays. The camera rig follows the falling body
        // (render), so the pain pose and derez play out on the way down instead of stopping at the plane.
        player.tick({ forward: 0, right: 0, jump: false, yaw: rig.yaw, pitch: 0, crouch: player.crouched }, TICK);
      } else {
        // Other deaths: simulation frozen; keep render interpolation pinned to where the player died.
        player.prevPosition = { ...player.position };
      }
      return;
    }
    portals.refresh();
    movers.tick(player, TICK); // before the player moves: they ride and get pushed
    moverMoving = movers.anyMoving;
    catwalkMoving = world.current?.id === 'garbage-collector-arena' &&
      [...movers.movingKeys].some((k) => k.startsWith('garbage-collector-arena/catwalk-') && k.endsWith('-drop'));
    const incoming = player.velocity;
    const lastLanding = player.landEvents;
    const wasSwim = player.state === 'swim';
    const entryFall = Math.abs(player.velocity.y);
    const jumped = player.tick(input, TICK);
    if (live && !difficultyPrompt.classList.contains('show')) {
      if (!playground) surfVocals.tick(TICK, player, combat.sfx);
      if (!wasSwim && player.state === 'swim') combat.sfx.playWaterEnter(entryFall / 12);
      if (jumped) {
        combat.sfx.playJump();
        lastJumpOrLanding = simulationSeconds;
        if (!playground) barks.jumped(player.horizontalSpeed);
      } else if (player.landEvents !== lastLanding) {
        if (player.state === 'ground' && player.landDescent >= 1.5) {
          combat.sfx.playLanding(player.landDescent);
          lastJumpOrLanding = simulationSeconds;
        } else if (player.state === 'surf' && player.landSpeed >= 22) {
          // Hard ramp hit at speed; gentle ramp entry stays quiet under the ride loop.
          combat.sfx.playSurfImpact();
        }
      }
    }
    const shieldStruck = world.tickShield(TICK, player.state === 'air' ? incoming : null, player.touches);
    if (shieldStruck && live && !difficultyPrompt.classList.contains('show')) combat.sfx.playHubShieldHit();
    if (live && !difficultyPrompt.classList.contains('show')) tickPressSounds(prevSeconds, simulationSeconds);
    props.tick(TICK);
    fallingCubes.tick(TICK);
    const hpBefore = combat.health.hp, armorBefore = combat.health.armor;
    combat.tick(TICK, !!input.fire);
    // Taking damage (health or armor) interrupts the special idle even without a key press.
    if (combat.health.hp < hpBefore || combat.health.armor < armorBefore) avatar.noteActivity();
    setHairHealth(combat.health.hp, TICK); // hair colour steps with the player's health (2 s blend between steps)
    if (input.fire) companion.noteAttack(); // it keeps out of the view while you fight
    if (live && !playground) tutorial.tick(TICK, input, player, combat, document.pointerLockElement === canvas);
    fracture.tick(TICK);
    if (!playground) {
      enemies.tick(TICK);
      waves.tick(TICK);
      bosses.tick(TICK);
      dialogue.tick(TICK);
      if (storyOn) triggers.tick();
      checkpoints.tick();
      flags.tick(player);
      gates.tick();
      armoryEvent.tick(TICK);
      barks.tick();
      // Once the arena fight actually begins (the boss wakes and its health bar shows), the fishbowl's huge glass
      // shards would only block the view for the rest of their 60 s life: end them at once. Other fracture pieces
      // (enemy deaths, shell plates, the final glass floor) carry different tags or none and are untouched.
      if (world.current?.id === FINAL_ARENA && bosses.activeBoss) fracture.endTag(BOWL_SHARD_TAG);
    }
    rampReveal.tick(TICK);
    rig.centered = combat.stowed;
    rig.setCrouch(player.crouched ? CROUCH_DROP : 0, player.crouchSnap);
    if (player.crouchSnap) avatar.shiftFeet(player.crouched ? CROUCH_DROP : -CROUCH_DROP);
    player.crouchSnap = false;
    doors.tick(player, TICK, input.yaw ?? rig.yaw);
    if (!playground) {
      stations.tick(player, TICK, input.yaw ?? rig.yaw);
      objectives.tick(TICK);
    }
    const padsKill = pads.tick(player, TICK);
    if (padLaunched) {
      if (live && !playground && !difficultyPrompt.classList.contains('show')) barks.jumpPad();
      padLaunched = false;
    }
    if (padsKill === 'sun') die('burned by the sun', 'sun');
    else if (padsKill) die('you fell', 'killPlane', padsKill === 'killPlane');
    physics.step(TICK, 4);
    peakSpeed = Math.max(peakSpeed, player.horizontalSpeed);
    // Stepping onto the central Disintegrator deck (while its fire console hasn't been used) fades the arena music out.
    if (!disintegratorDeckReached && onDisintegratorDeck()) disintegratorDeckReached = true;
    maybeFinishFinalOutcome();
    syncGameMusic();
  }

  // ---------- render loop ----------
  let lastFrameDt = 0;
  const sfxForward = new THREE.Vector3();
  let acc = 0,
    last = performance.now(),
    fps = 0,
    frames = 0,
    fpsT = 0,
    physMs = 0;

  const viewFrustum = new THREE.Frustum();
  const viewMatrix = new THREE.Matrix4();
  const viewSphere = new THREE.Sphere();
  const inView = (cam: THREE.PerspectiveCamera, at: THREE.Vector3, radius: number) => {
    viewFrustum.setFromProjectionMatrix(viewMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
    return viewFrustum.intersectsSphere(viewSphere.set(at, radius));
  };

  function render(audioActive = false) {
    doors.updatePrompt(!!editor?.active || !!dialogue.active || stations.uiOpen || !!stations.focus);
    stations.updatePrompt(!!editor?.active || !!dialogue.active || stations.uiOpen);
    if (editor?.active) {
      // Placed `enemy` entities are shown (and follow the gizmo) while editing
      bosses.preview(lastFrameDt);
      enemies.syncPlaced(true);
      enemies.render(lastFrameDt);
      portals.refresh();
      for (const l of portals.links) l.mesh.visible = false;
      for (const z of world.zones.values()) z.root.visible = true;
      setBackdropOn(false); // the editor sees backdrop zones where they are
      aimFarSuns(null, world.zones.values()); // and suns at their real size
      speedFx.idle(); // no speed effects in the editor view
      combat.syncPickupModels(); // show real gun models on weapon pickups while editing too
      modelProps.sync();
      modelProps.update(0);
      waypoints?.update(0, editor.camera, false);
      post.render(editor.camera);
      return;
    }
    cutscene?.update(lastFrameDt); // opening cutscene timeline / fade (before the avatar is posed)
    junk.update(lastFrameDt); // flying pile cubes
    // Their streamed builds wait while zones build, so a frame never runs all three budgets (not in the arena itself)
    const streamFree = !world.building || world.current?.id === ARENA_JUNK_ZONE;
    arenaJunk.update(lastFrameDt, streamFree); // flying clog debris + bobbing arena floaters
    arenaGrinders.update(lastFrameDt, streamFree); // counter-rotating grinder bed under the arena
    world.syncDynamics(simulationSeconds);
    props.render();
    fallingCubes.render();
    modelProps.sync();
    modelProps.update(lastFrameDt);
    const collapseWasActive = deckCollapse.active;
    deckCollapse.update(lastFrameDt);
    if (collapseWasActive || deckCollapse.active) world.refreshGlowBatches(true);
    // Reloaded after the shot but before the deck fell: it's gone
    if (!modelProps.firing && !deckCollapse.active && flags.has(ARENA_BOWL_BROKEN_FLAG) && flags.has(DISINTEGRATOR_FIRED_FLAG) && !flags.has(DECK_COLLAPSED_FLAG)) flags.set(DECK_COLLAPSED_FLAG, true);
    // Fired (saved) but the bowl never broke (reloaded mid-shot): land the shot now
    if (!modelProps.firing && flags.has(DISINTEGRATOR_FIRED_FLAG) && !flags.has(ARENA_BOWL_BROKEN_FLAG) && world.zones.has('garbage-collector-arena')) disintegratorImpact();
    fracture.render();
    const a = acc / TICK;
    const ip = {
      x: player.prevPosition.x + (player.position.x - player.prevPosition.x) * a,
      y: player.prevPosition.y + (player.position.y - player.prevPosition.y) * a,
      z: player.prevPosition.z + (player.position.z - player.prevPosition.z) * a,
    };
    const cap = player.capsule;
    playerMesh.position.set(ip.x, ip.y + (cap.c2.y + cap.radius) / 2, ip.z);
    // Player death beat: frozen simulation, avatar pain pose + derez, world debris; see death/.
    const dyingNow = dying;
    let deathFinished = false;
    if (dyingNow) {
      deathDirector!.update(lastFrameDt, player);
      deathFinished = deathDirector!.done;
    }
    // Free look (camera.ts turnBody): the body follows the camera only while a move key is held, aiming or attacking
    const engaged = !!scripted || held(activeKeybinds().fire) || held(activeKeybinds().aim) || bodyHeld();
    if (engaged) avatar.noteActivity(); // held inputs keep resetting the special-idle countdown
    rig.turnBody(lastFrameDt, dyingNow || !!cutscene?.blocking ? false : engaged);
    // The gun aims where the body faces: the camera's aim once turned, where she last faced during free look
    aimDir.set(0, 0, -1).applyEuler(aimEuler.set(rig.bodyPitch, rig.bodyYaw, 0));
    // The special idle hides a drawn weapon so both hands are free for the stretch and swings.
    const equipped = combat.stowed || avatar.idleActive ? null : combat.current;
    const wakePose = cutscene?.pose ?? null;
    if (dyingNow) {
      heldGun.update(null, aimDir, avatar.hand, simulationSeconds); // stow the gun while she comes apart
    } else if (wakePose) {
      avatar.updateCutscene(lastFrameDt, wakePose); // opening cutscene: lying / sitting up / standing
      heldGun.update(null, aimDir, avatar.hand, simulationSeconds);
    } else {
      const footPlant = avatar.update(lastFrameDt, player, rig.bodyYaw, rig.bodyPitch, heldGun.supportLift(equipped), !!dialogue.active || !!traveling);
      if (audioActive && footPlant && simulationSeconds - lastJumpOrLanding > .10) {
        const water = world.waterAt(player.position);
        combat.sfx.playFootstep(player.horizontalSpeed, player.crouched, water !== null && water > player.position.y);
      }
      heldGun.want(combat.owned); // guns stream: owned ones load in the background (cheap once loaded)
      heldGun.update(equipped, aimDir, avatar.hand, simulationSeconds);
    }

    portals.refresh();
    rig.update(ip, dyingNow ? 0 : player.horizontalSpeed);
    speedFx.update(lastFrameDt, camera, rig, player.velocity, dyingNow ? 0 : player.horizontalSpeed, avatar.figure);
    // Death camera: ease in a little on the dissolve (speedFx owns rig.dolly each frame above, so this lands next frame).
    if (dyingNow) rig.dolly = -0.42 * deathDirector!.zoom;
    deathFx.update(lastFrameDt, camera); // debris/layers; also finishes any leftovers after respawn
    enemyDeathFx.update(lastFrameDt, camera); // pooled weapon-driven enemy derez bursts
    teleportFx.update(dialogue.active || traveling ? 0 : lastFrameDt); // exit swirl bursts
    // The zone the camera is looking from: across a portal while the arm reaches through one
    const viewZone = (rig.through ? world.zones.get(rig.through.exitZone) : null) ?? world.current;
    applyAmbient(viewZone);
    applySky(viewZone);
    // See as far as the fog does. Here, after this frame's sky is chosen: set before it, the frame the camera crossed
    // a portal would still have the old zone's view distance (far mountains clipped for a frame: a flash)
    const far = viewFar(currentSky());
    if (Math.abs(camera.far - far) > 1) {
      camera.far = far;
      camera.updateProjectionMatrix();
    }
    stage.render(lastFrameDt, ip, dialogue.current?.line ?? null, dialogue.playerName); // conversation camera
    cutscene?.renderCamera(camera); // opening cutscene shots (top-down / diagonal; no-op during the conversation)
    // Final camera position: keep it above any water surface at its x/z after speed shake / conversation / cutscene
    // overrides too (so the near plane stays above the water and the underwater overlay stays off).
    if (rig.waterTop) clampCameraAboveWater(camera, rig.waterTop);
    // While the camera arm reaches through a portal, the companion (in the player's frame) judges the view from the
    // camera carried back to the player's side
    companion.update(lastFrameDt, ip, rig.yaw, rig.through ? throughCamera(camera, rig.through) : camera, player.velocity);
    // Dither the player when the camera is backed into a wall. The editor route's close-up zoom is meant to sit
    // inside the collision cylinder to inspect the hair, so keep the character solid while zoomed in there.
    const camInside = !rig.through && playerCylinderDistance(camera.position, ip, cap) < 0.12;
    const playerFade = camInside && !(editorRoute && rig.zoom > 0) ? 0.75 : 0;
    if (playerMesh.userData.fade !== playerFade) {
      playerMesh.traverse((o) => (o.userData.fade = playerFade));
    }
    combat.sfx.setListener({ x: ip.x, y: ip.y + cap.c2.y, z: ip.z }, camera.getWorldDirection(sfxForward)); // positional sound: heard at the player's head
    combat.render(lastFrameDt, camera);
    enemies.render(lastFrameDt);
    bosses.render(lastFrameDt);
    armoryEvent.render(); // eye sparks follow the broken drone
    particles.update(dialogue.active || traveling ? 0 : lastFrameDt, camera); // after everything moved
    hideIdleParticleGroups(particles);
    document.body.classList.toggle('stowed', combat.stowed);
    document.body.classList.toggle('unarmed', !combat.armed); // no vitals / weapon HUD until the first weapon
    document.body.classList.toggle('underwater', world.waterAt(camera.position) !== null);
    // Zones only reachable through a portal from here aren't drawn directly (they're seen through it)
    // (and the zones joined to those: a portal leads into a whole group)
    // Zones drawn as one view: the zone itself plus neighbours whose bounds actually reach into it. Neighbours kept
    // loaded only for a fast transition (hub / wake-chamber are stacked ~30 m apart) are not drawn from the other zone.
    const joined = (id: string) => {
      const z = world.zones.get(id);
      const out = new Set([id]);
      for (const n of z?.neighbours ?? []) {
        const nz = world.zones.get(n);
        if (!nz || !z) {
          out.add(n);
          continue;
        }
        const a = z.bounds(),
          b = nz.bounds();
        if (a.min.x <= b.max.x && a.max.x >= b.min.x && a.min.y <= b.max.y && a.max.y >= b.min.y && a.min.z <= b.max.z && a.max.z >= b.min.z) out.add(n);
      }
      return out;
    };
    const hidden = new Set<string>();
    if (viewZone) {
      // Two portals deep: the zones seen through a portal in a portal view too
      const near = joined(viewZone.id);
      const seen = new Set<string>();
      for (const l of portals.links) if (near.has(l.zone)) for (const id of joined(l.exitZone)) seen.add(id);
      for (const l of portals.links) if (seen.has(l.zone)) for (const id of joined(l.exitZone)) hidden.add(id);
      for (const id of seen) hidden.add(id);
      for (const id of near) hidden.delete(id);
    }
    // Only the view's zone and the zones joined to it (`neighbours`) are drawn directly. Anything else loaded (a zone
    // waiting out its unload delay, one loaded because its bounds reach the player) would show from across the world.
    if (viewZone) {
      const near = joined(viewZone.id);
      for (const z of world.zones.values()) if (!near.has(z.id)) hidden.add(z.id);
    }
    // Backdrop zones (3D skybox miniatures) are only drawn through their backdrop pass
    for (const z of world.zones.values()) {
      const bd = world.backdropOf(z.id);
      if (bd) hidden.add(bd.zone);
    }
    const mainVisible = (z: ZoneRuntime) => !hidden.has(z.id);
    const zoneList = [...world.zones.values()];
    const skyOfZone = (id: string) => resolveSky(lookOf(world.zones.get(id)).sky);
    // Things standing in a portal: each view sees them on its side of it
    const sameSide = (a: string, b: string) => a === b || joined(a).has(b);
    const bodies: PortalBody[] = [objectBody(playerMesh, heldGun.object.visible ? 1.25 : 1.0), companion.portalBody()];
    combat.portalBodies(bodies);
    enemies.portalBodies(bodies);
    doorways.collect(portals, bodies);
    const playerShown = playerMesh.visible;
    portalViews.through = rig.through?.exitKey ?? null; // a one-way portal shows only to the camera reaching out of it
    portalViews.update(camera, portals.links, zoneList, mainVisible, skyOfZone, joined, (vcam, link) => {
      doorways.show(link.exitZone, sameSide);
      // Her meshes aren't frustum culled (pose-dependent bounds): leave her out of views she isn't in
      playerMesh.visible = playerShown && inView(vcam, playerMesh.position, 2);
      applyAmbient(world.zones.get(link.exitZone));
      aimFarSuns(vcam, zoneList);
      backdrop.render(vcam, world.backdropOf(link.exitZone), skyOfZone(link.exitZone), zoneList, mainVisible);
    });
    playerMesh.visible = playerShown;
    doorways.show(viewZone?.id, sameSide);
    applyAmbient(viewZone);
    backdrop.render(camera, viewZone ? world.backdropOf(viewZone.id) : undefined, currentSky(), zoneList, mainVisible);
    aimFarSuns(camera, zoneList);
    newView(renderer); // this view's ambient and posed bodies, not the last portal view's
    const waypointsAllowed = !dialogue.active && !stations.uiOpen && !cutscene?.blocking && !menu?.open && !menu?.waiting &&
      !traveling && !dying && !hostPaused && !difficultyPrompt.classList.contains('show');
    waypoints?.update(lastFrameDt, camera, waypointsAllowed);
    post.render(camera);
    doorways.restore();
    if (deathFinished) finishDeath(); // respawn after this frame is drawn, so the death beat is never cut short
  }

  /** A bench() is timing frames: the live loop stands still. */
  let benching = false;
  /** ms from navigation start to the first rendered frame. */
  let firstFrameMs = 0;

  /**
   * Frame-cost benchmark (perf checks): renders `frames` frames at width×height, pixel ratio 1, running the
   * simulation like a 60 fps frame (2 ticks), and waits for the GPU after each frame. So `frame` is the full
   * CPU + GPU cost without overlap: a conservative (upper-bound) frame time even in a hidden/throttled tab.
   */
  async function bench(o: {
    width?: number; height?: number; frames?: number; warmup?: number; sim?: boolean; input?: Partial<Input>;
    /** Hold the player here every frame (fixed camera bookmarks). */
    pin?: { position: Vec3; yaw?: number; pitch?: number };
  } = {}) {
    benching = true; // the live loop would render between the timed frames
    try {
      return await runBench(o);
    } finally {
      benching = false;
      last = performance.now();
    }
  }
  /** GPU ms per render pass (target name, size and order in the frame), recorded while a bench runs. */
  function passTimer() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const backend = renderer.backend as any;
    if (!backend.trackTimestamp) return null;
    const original = backend.updateTimeStampUID;
    const labels = new Map<string, string>();
    const samples = new Map<string, number[]>();
    let n = 0, index = 0;
    // three's id is per context and animation frame: views sharing a context overwrote each other's time
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    backend.updateTimeStampUID = (ctx: any) => {
      backend.get(ctx).timestampUID = `r:${n++}:f1`;
    };
    const beginRender = backend.beginRender;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    backend.beginRender = (ctx: any) => {
      const tex = ctx.textures?.[0]; // (set by now; still the previous pass's when the id is made)
      labels.set(backend.get(ctx).timestampUID, `${String(index++).padStart(2, '0')} ${tex ? tex.name || 'target' : 'canvas'} ${ctx.width}x${ctx.height}`);
      return beginRender.call(backend, ctx);
    };
    return {
      samples,
      begin() {
        labels.clear();
        index = 0;
      },
      /** GPU ms the frame's passes span together (tile GPUs overlap neighbouring passes: their sum counts time twice). */
      async end() {
        const pool = backend.timestampQueryPool.render;
        const count = pool?.currentQueryIndex ?? 0;
        if (!count) return 0;
        const offsets = new Map<string, number>(pool.queryOffsets);
        pool.currentQueryIndex = 0;
        pool.queryOffsets.clear();
        const device = backend.device as GPUDevice;
        const { GPUBufferUsage, GPUMapMode } = globalThis as unknown as Record<string, Record<string, number>>;
        const resolved = device.createBuffer({ size: count * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size: count * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const enc = device.createCommandEncoder();
        enc.resolveQuerySet(pool.querySet, 0, count, resolved, 0);
        enc.copyBufferToBuffer(resolved, 0, read, 0, count * 8);
        device.queue.submit([enc.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const times = new BigUint64Array(read.getMappedRange().slice(0));
        read.destroy();
        resolved.destroy();
        const spans: [number, number, string][] = [];
        for (const [uid, label] of labels) {
          const at = offsets.get(uid);
          if (at === undefined || times[at + 1] <= times[at]) continue;
          spans.push([Number(times[at] - times[0]) / 1e6, Number(times[at + 1] - times[0]) / 1e6, label]);
        }
        spans.sort((x, y) => x[1] - y[1]);
        // Each pass owns the time from the previous pass's end to its own
        let until = -Infinity, sum = 0;
        for (const [from, to, label] of spans) {
          const own = to - Math.max(from, until);
          until = Math.max(until, to);
          sum += own;
          samples.set(label, [...(samples.get(label) ?? []), own]);
        }
        return sum;
      },
      stop() {
        backend.updateTimeStampUID = original;
        backend.beginRender = beginRender;
      },
    };
  }
  async function runBench(o: NonNullable<Parameters<typeof bench>[0]>) {
    const w = o.width ?? 1920,
      h = o.height ?? 1080,
      frames = o.frames ?? 120,
      warmup = o.warmup ?? 20;
    const prevPR = renderer.getPixelRatio();
    const prevSize = renderer.getSize(new THREE.Vector2());
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const device = (renderer.backend as { device?: GPUDevice }).device;
    const sim: number[] = [],
      cpu: number[] = [],
      frame: number[] = [],
      gpu: number[] = [];
    const tracking = !!(renderer.backend as { trackTimestamp?: boolean }).trackTimestamp;
    await renderer.resolveTimestampsAsync('render').catch(() => undefined); // clear what warm-up queued
    const passes = passTimer();
    for (let i = 0; i < warmup + frames; i++) {
      lastFrameDt = 1 / 60;
      acc = 0;
      if (o.pin) {
        player.teleport(o.pin.position);
        if (o.pin.yaw !== undefined) rig.yaw = o.pin.yaw;
        if (o.pin.pitch !== undefined) rig.pitch = o.pin.pitch;
      }
      passes?.begin();
      const t0 = performance.now();
      if (o.sim !== false) for (let k = 0; k < 2; k++) tick({ forward: 0, right: 0, jump: false, yaw: rig.yaw, pitch: rig.pitch, ...o.input });
      const t1 = performance.now();
      render();
      const t2 = performance.now();
      if (device) await device.queue.onSubmittedWorkDone();
      const t3 = performance.now();
      let g = 0;
      if (tracking) {
        g = (await passes?.end()) ?? 0;
        if (i < warmup) passes?.samples.clear();
        await new Promise((r) => setTimeout(r, 0)); // yield so the timestamp mapAsync can settle
      }
      if (i < warmup) continue;
      sim.push(t1 - t0);
      cpu.push(t2 - t1);
      frame.push(t3 - t0);
      if (g) gpu.push(g);
    }
    passes?.stop();
    // One more frame with fresh counters: draw calls / triangles per frame
    (renderer.info as unknown as { reset(): void }).reset();
    render();
    const info = { ...(renderer.info.render as { drawCalls?: number; calls?: number; triangles?: number }) };
    renderer.setPixelRatio(prevPR);
    renderer.setSize(prevSize.x, prevSize.y, false);
    camera.aspect = prevSize.x / Math.max(prevSize.y, 1);
    camera.updateProjectionMatrix();
    const stat = (a: number[]) => {
      const s = [...a].sort((x, y) => x - y);
      const q = (p: number) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
      return { min: q(0), p10: q(0.1), median: q(0.5), p95: q(0.95), max: q(1) };
    };
    return {
      backend, size: `${w}x${h}`, post: post.enabled, gpuSynced: !!device,
      frameMs: stat(frame), simMs: stat(sim), renderSubmitMs: stat(cpu),
      ...(gpu.length ? { gpuMs: stat(gpu) } : {}),
      ...(passes ? { gpuPasses: Object.fromEntries([...passes.samples].map(([k, v]) => [k, stat(v).median])) } : {}),
      fpsAtMedian: +(1000 / stat(frame).median).toFixed(0),
      drawCalls: info.drawCalls ?? info.calls, triangles: info.triangles,
    };
  }

  // ---------- dialogue (Ink story, content/story) ----------
  const dialogueUI = new DialogueUI();
  const dialogue = new Dialogue(storyJson, dialogueUI);
  dialogueUI.onAdvance = () => dialogue.advance();
  dialogueUI.onChoose = (i) => dialogue.choose(i);
  /** Reveal camera target (`#shot:reveal`): the hub's Central Processing portal. */
  const revealTargetFor = (knot: string | null) => {
    if (knot === 'hub_bottom_arrival') {
      const portal = world.get('hub/wake-portal-low');
      return portal ? new THREE.Vector3(portal.def.position[0], portal.def.position[1] - 0.07, portal.def.position[2]) : null;
    }
    return null;
  };
  /** Armory conversation: turn the player toward the Garbage Collection gateway for the gateway framing shot. */
  const gatewayTargetFor = (knot: string | null) => {
    if (knot !== 'hub_armory_dialog') return null;
    const wp = world.get('hub/wp-gc');
    if (wp?.def.type === 'waypoint') return new THREE.Vector3(wp.def.position[0], wp.def.position[1], wp.def.position[2]);
    return new THREE.Vector3(500, 8, 17);
  };
  /** Staging mark inside the armory alcove mouth: clear camera view over her shoulder toward the gateway. */
  const armoryStagingSpot = new THREE.Vector3(537.4, 30, 111.9);
  dialogue.onActiveChange = (on, knot) => {
    document.body.classList.toggle('talking', on);
    if (on) {
      const gatewayTarget = gatewayTargetFor(knot);
      const entryYaw = cutscene?.active ? cutscene.dialogueViewYaw : rig.yaw;
      const gcArrival = knot === 'gc_arrival';
      let viewYaw = entryYaw;
      if (gatewayTarget) {
        // Step out of the terminal cluster to the clear mark and turn the player to face the Garbage Collection
        // gateway, so the over-the-shoulder camera sees her and the companion out over the void, not the terminal.
        const nearArmory = Math.hypot(player.position.x - 537.4, player.position.z - 114.5) < 16 && Math.abs(player.position.y - 30) < 8;
        if (nearArmory) player.teleport(armoryStagingSpot);
        const p = player.position;
        viewYaw = Math.atan2(-(gatewayTarget.x - p.x), -(gatewayTarget.z - p.z));
        rig.yaw = viewYaw;
        rig.bodyOffset = 0;
        rig.pitch = 0;
        rig.bodyPitch = 0;
      } else if (gcArrival) {
        // GC entry: companion parks front-left of the entry facing; the player turns left to them as the camera
        // pans left into a wide shot with the streams/arena in the distance behind. Place the gameplay camera in
        // the new zone first: the portal crossed this tick, so its last rendered pose is still in the hall.
        rig.yaw = entryYaw;
        rig.pitch = 0;
        rig.bodyOffset = 0;
        rig.bodyPitch = 0;
        rig.update(player.position, 0);
        viewYaw = entryYaw + THREE.MathUtils.degToRad(convCameraTuning.gcArriveTurn);
        rig.yaw = viewYaw;
      }
      stage.begin(player.position, gcArrival ? entryYaw : viewYaw, {
        doorPoint: cutscene?.active ? cutscene.doorPoint : null,
        revealTarget: revealTargetFor(knot),
        gatewayTarget,
        gcArrival,
      });
    } else {
      combat.sfx.stopVoiceLine();
      stage.end();
      cutscene?.onDialogueEnd(knot); // opening conversation over: stand up and hand control back
      if (playing) void canvas.requestPointerLock()?.catch?.(() => undefined); // back to looking (refused: pause menu)
      saveStory(knot ? `dialogue:${knot}` : undefined); // conversation ended: autosave at its story checkpoint
      // After the armory cutscene the companion points the player toward Garbage Collection.
      if (knot === 'hub_armory_dialog') dialogue.barkKnot('head_to_gc', 'head_to_gc', true);
    }
    if (on) {
      combat.sfx.stopVoiceLine();
      keys.clear();
      setScreenshotMode(0); // conversations restore the normal HUD / character presentation
      if (document.pointerLockElement) document.exitPointerLock(); // free the mouse for the wheel
    }
  };
  const stage = new ConversationStage(physics, companion, camera);
  stage.mask = NO_ENEMIES;
  dialogue.onBark = (line, knot) => {
    if (line.speaker?.toLowerCase() === companion.name.toLowerCase()) companion.speak(0.6 + line.text.length / 25);
    combat.sfx.playVoiceLine(knot, line.text);
    // Landing on the arena plateau above the fishbowl: briefly ping the giant weapon platform waypoint.
    if (knot === 'gc_weapon_platform') waypoints?.show(8, ['garbage-collector-arena/wp-weapons']);
  };
  dialogue.onLine = (line, knot) => {
    if (knot) combat.sfx.playVoiceLine(knot, line.text);
  };
  /** ?story=off: dialogue triggers don't fire (the hub intro gets in the way of testing). */
  const storyOn = params.get('story') !== 'off';
  const triggers = new DialogueTriggers(world, player, dialogue);
  const barks = new BarkEvents(dialogue, player, combat, bosses);
  bosses.onCallout = (event) => barks.callout(`bark_${event}`);
  const surfVocals = new SurfVocals();
  enemies.onAggro = () => barks.aggroed();
  world.on((e) => {
    if (e.kind === 'unloaded' && e.id === 'garbage-collector-arena') bosses.releasePreloads();
    if (e.kind !== 'entered') return;
    triggers.clearRoomHint(); // a room hint belongs to the zone it fired in
    if (e.from) barks.enteredZone(e.zone.id);
    // Entering the arena with the fight already active (reload/travel): move off the stale deck checkpoint.
    if (!sessionLoading && ensureArenaCheckpoint()) saveStory();
  });

  // ---------- settings (Options menu) ----------
  applySettings(settings, combat.sfx);

  // ---------- progress + save (localStorage; ?save=off to not load/save, ?save=new to start over) ----------
  const saveParam = params.get('save');
  // The temporary playtest routes never read or overwrite a normal save slot.
  const progress = new Progress(!gcPlaytest && saveParam !== 'off', saveParam === 'new');
  // Tutorial control prompts (keycap + label; packages/game/src/tutorial). ?tutorial=off hides them.
  const tutorial = new Tutorial();
  tutorial.enabled = !gcPlaytest && params.get('tutorial') !== 'off';
  tutorial.onFinish = (id) => saveStory(`tutorial:${id}`);
  // Ink: ~ prompt("id") (at a place: shows at once; `force` re-shows a finished prompt on death replays)
  dialogue.onPrompt = (id, force) => tutorial.show(id, force ?? false, true);
  // Flags decide which entities exist (`when`): difficulty, completed arenas, custom flags (packages/game/src/flags.ts)
  const flags = new Flags(world, progress);
  doors.flags = flags;
  doors.onOpening = (at) => combat.sfx.playDoorOpen(at);
  doors.onClosed = (at) => combat.sfx.playDoorClose(at);
  const movers = new MoverSystem(world, physics, (f) => flags.has(f), NO_ENEMIES); // moving platforms / triggered geometry
  doors.movers = movers;
  const rampReveal = new RampReveal(world, flags);
  flags.onSet = (flag, value) => {
    if (value) {
      shatterBowls(world, combat, flag, fracture);
      rampReveal.flagSet(flag);
      if (flag === DISINTEGRATOR_FIRED_FLAG) fireDisintegrator();
    }
  };
  // Emberclaw's final dying slam shatters the arena's glass floor (`bowl-base`) like the fishbowl.
  bosses.onFinalSlamGlass = () => {
    flags.set(ARENA_FLOOR_BROKEN_FLAG, true);
    if (world.current?.id === FINAL_ARENA) finalSlamActive = true;
  };
  flags.onFlagSet = (flag) => {
    if (flag === GC_LASER_OBJECTIVE_FLAG) {
      // The center-core plateau hitboxes hide once the laser objective is active. If the player was on the
      // plateau, its walk-in checkpoint is now hidden: move to the persistent plateau story checkpoint so the
      // respawn stays on the landing. If another checkpoint is already valid (e.g. skipped straight to the
      // lower deck checkpoint), keep it.
      if (!checkpoints.savedKey()) checkpoints.activateStory(`flag:${flag}`);
      progress.save();
      return;
    }
    saveStory(`flag:${flag}`);
  };
  /** Flags set once the Disintegrator cutscene has broken the arena bowl / started the fight (or dropped the deck). */
  const arenaFightFlags = [ARENA_BOWL_BROKEN_FLAG, 'collector-fight', DECK_COLLAPSED_FLAG];
  /**
   * Once the arena fight is active, the deck/catwalk checkpoints are gone (their spawns are on the dropped
   * catwalk) and the arena's story checkpoint at `disintegrator-landing` is the respawn point. Live flag changes
   * activate it through saveStory; this covers saves written before that checkpoint existed, mid-fight reloads
   * and entering the arena with the fight flags already set. Returns true when it changed the active checkpoint.
   */
  ensureArenaCheckpoint = () => {
    if (world.current?.id !== FINAL_ARENA || !arenaFightFlags.some((f) => flags.has(f))) return false;
    const before = checkpoints.active?.key;
    let key: string | null = null;
    for (const flag of arenaFightFlags) {
      key = checkpoints.activateStory(`flag:${flag}`);
      if (key) break;
    }
    return !!key && key !== before;
  };
  flags.load(progress.loaded);
  if (gcPlaytest) {
    // Temporary GC playtest routes: the hub and its objectives are already complete; the tracker moves on to GC.
    // /gc-arena starts with the arena untouched (bowl intact, heap in place, cannon unfired), like a fresh arrival.
    for (const flag of GC_ROUTE_FLAGS) flags.custom.add(flag);
    dialogue.set('met_companion', true);
  }
  const difficultyParam = params.get('difficulty');
  if (difficultyParam === 'normal' || difficultyParam === 'hard') flags.setDifficulty(difficultyParam);
  flags.apply();
  respawn(); // the start zone's spawn may depend on the difficulty
  // Scripted armory beat: picking up the Disintegrator opens the door and the malfunctioning drone flies in.
  const armoryEvent = new ArmoryEvent({ world, enemies, doors, dialogue, flags, particles });
  // Hub service terminals: hidden requisition currency, armory and med station UIs. Always present; `unlockFlag`
  // (hub-cleared) locks them until the first hub clear, then they stay usable through later hub fights.
  // Station and currency changes autosave at the zone's story checkpoint (if any).
  const stations = new StationSystem(world, combat, heldGun, () => saveStory('station'), (flag) => flags.has(flag));
  stations.onUIOpen = () => {
    combat.sfx.stopVoiceLine();
    keys.clear();
    setScreenshotMode(0); // terminal UI takes over the screen: restore normal presentation
    document.body.classList.add('station-open');
    doors.updatePrompt(true);
    stations.updatePrompt(true);
    if (document.pointerLockElement) document.exitPointerLock();
  };
  stations.onUIClose = () => {
    document.body.classList.remove('station-open');
    saveStory('station');
    if (playing) void canvas.requestPointerLock()?.catch?.(() => undefined);
  };
  // Placed enemies carry per-enemy `clearFlag`s (gate drones/walkers, rooftop walkers, ambient wall spiders): when
  // one dies its flag is set (saved; `when: "!<flag>"` hides it forever). The objective tracker reads those flags.
  enemies.onClearFlag = (flag) => {
    if (!flags.has(flag)) flags.set(flag, true);
  };
  // Wave encounters: an `enemyWave` entity runs its wave-tagged `enemySpawn` groups one wave at a time. Clearing
  // the last wave sets the encounter's flag (saved) and grants its `reward` requisition tokens.
  const waves = new WaveSystem(world, enemies, player, flags, {
    onWaveStart: ({ def, wave, waves: total, held }) => {
      if (held) return; // waiting behind the debris; the release announces it
      combat.hud.message(`${(def.name ?? 'HUB ENCOUNTER').toUpperCase()} · WAVE ${wave} / ${total}`);
    },
    onWaveRelease: ({ def, wave, waves: total }) => {
      combat.hud.message(`${(def.name ?? 'HUB ENCOUNTER').toUpperCase()} · WAVE ${wave} / ${total}`);
    },
    onWaveCleared: ({ def, wave, waves: total }) => {
      if (wave < total) combat.hud.message(`${(def.name ?? 'HUB ENCOUNTER').toUpperCase()} · WAVE ${wave} CLEAR`);
    },
    onCleared: ({ def }) => {
      const reward = def.reward;
      if (reward > 0) stations.grantCurrency(reward);
      combat.hud.message(reward > 0 ? `CENTRAL PROCESSING SECURED · REQUISITION +${reward}` : `${(def.name ?? 'ENCOUNTER').toUpperCase()} · CLEARED`);
      combat.sfx.play('pickup');
    },
  });
  // Objective chain + on-screen tracker (from the first moment of play): talk to companion -> make your way to
  // Central Processing -> clear the three gate areas (optional rooftops) -> go to the armory (optional repair
  // station while injured) -> head to the Garbage Collection gateway -> defend against the breach waves
  // marching out of that gate. Every time the active objective set changes, re-ping the active waypoints for 5 s.
  const objectives = new ObjectiveTracker(world, player, flags, {
    // `?story=off` skips dialogue triggers, so treat the intro as already seen rather than stranding the chain.
    metCompanion: () => !storyOn || Boolean(dialogue.get('met_companion')),
    armoryArmed: () => stations.activated.has('hub/armory-terminal'),
    injured: () => combat.health.hp < HEALTH_RULES.standardMax,
    breach: () => {
      const enc = waves.state().encounters.find((e) => e.id === 'hub-wave-central');
      return enc ? { wave: enc.wave, waves: enc.waves, phase: enc.phase } : null;
    },
    onEvent: (e) => {
      if (e.type === 'hub-gate-guided') {
        // 10 s after arriving in the upper hub: point at Garbage Collection first and ping its gate (no Q prompt yet).
        if (world.current?.id === 'hub') waypoints?.show(8, ['hub/wp-gc']);
        if (storyOn) dialogue.barkKnot('hub_gate_hint', 'hub_gate_hint', true);
      } else if (e.type === 'gc-gate-entered') {
        if (storyOn) dialogue.barkKnot('gc_rocket_prompt', 'gc_rocket_prompt', true);
      } else if (e.type === 'gates-cleared') {
        stations.grantCurrency(HUB_CLEAR_CURRENCY);
        combat.hud.message(`GATES SECURED · ARMORY AND REPAIR STATION ONLINE · REQUISITION +${HUB_CLEAR_CURRENCY}`);
        combat.sfx.play('pickup');
        if (storyOn) {
          // Injured players get directed to the repair station first (and then the armory) before hearing
          // about Garbage Collection.
          const knot = combat.health.hp < HEALTH_RULES.standardMax ? 'bark_gates_cleared_injured' : 'bark_gates_cleared';
          dialogue.barkKnot(knot, knot, true); // forced: the final kill's bark_kill must not swallow it
        }
      } else if (e.type === 'gate-cleared') {
        // Clearing the first gate area — whichever of the three the player chose — is a calmer beat to teach the
        // Q waypoint ping, with a prominent callout that won't be missed mid-fight.
        if (e.count === 1) tutorial.show('nav', true, true);
        if (storyOn && e.count < e.total) {
          const knot = e.count === 1 ? 'bark_gate_one' : 'bark_gate_two';
          dialogue.barkKnot(knot, knot, true); // forced: the final kill's bark_kill must not swallow it
        }
      } else if (e.type === 'optional-cleared') {
        combat.hud.message('OPTIONAL · ROOFTOPS CLEARED');
      } else if (e.type === 'repair-complete') {
        combat.hud.message('OPTIONAL · REPAIR STATION VISITED');
        if (storyOn) dialogue.barkKnot('head_to_armory', 'head_to_armory', true);
      } else if (e.type === 'objectives-changed') {
        // Refresh the active navigation waypoints for 5 s whenever the objective set changes (stage advance,
        // optional repair station appearing or resolved). If a conversation starts meanwhile the timer waits
        // (WaypointSystem.update doesn't tick while hidden).
        if (world.current?.id === 'hub' && e.active.length) waypoints?.show(5);
      } else if (e.type === 'stage') {
        if (e.stage === 'travel') combat.hud.message('OBJECTIVE · MAKE YOUR WAY TO CENTRAL PROCESSING');
        else if (e.stage === 'clear') combat.hud.message('OBJECTIVE · CLEAR OUT CENTRAL PROCESSING');
        else if (e.stage === 'armory') combat.hud.message('OBJECTIVE · VISIT THE ARMORY');
        else if (e.stage === 'head') combat.hud.message('OBJECTIVE · HEAD TO GARBAGE COLLECTION');
        else if (e.stage === 'siege') combat.hud.message('INCOMING · DEFEND CENTRAL PROCESSING');
        else if (e.stage === 'garbage-collection') combat.hud.message('OBJECTIVE · CLEAR OUT GARBAGE COLLECTION');
        else if (e.stage === 'garbage-collection-laser') {
          combat.hud.message('OBJECTIVE · ACTIVATE THE DISINTEGRATOR');
          if (world.current?.id === FINAL_ARENA) waypoints?.show(8, ['garbage-collector-arena/wp-weapons']);
        } else if (e.stage === 'secured') {
          combat.hud.message('CENTRAL PROCESSING SECURED');
          combat.sfx.play('pickup');
        }
      }
    },
  });
  /** Rocket hit the GC gateway debris pile: blow it apart, open the gateway and release the waiting wave. */
  function breachGcPile() {
    if (flags.has(HUB_GC_BREACHED_FLAG)) return;
    const at = junk.explodeGcPile();
    if (!at) return;
    particles.spawn('explosion', { position: at, scale: 4.5 });
    for (const [dx, dy, dz, s] of [[-3.2, 2.2, 0.4, 2.8], [3.4, 3.1, -0.6, 3.1], [0.2, 5.2, 0.8, 3.5]] as const) {
      particles.spawn('explosion', { position: at.clone().add(new THREE.Vector3(dx, dy, dz)), scale: s });
    }
    combat.sfx.play('explode', at);
    flags.set(HUB_GC_BREACHED_FLAG, true);
    combat.hud.message('GARBAGE COLLECTION GATE BREACHED · WAVES INBOUND');
  }
  /** Cutscene fallback (reload mid-shot / missing platform): blow the heap apart, shatter the bowl and reveal the boss. */
  function clearArenaClog() {
    if (flags.has(ARENA_BOWL_BROKEN_FLAG)) return;
    const at = arenaJunk.explodeClog();
    if (!at) return;
    particles.spawn('explosion', { position: at, scale: 6.5 });
    for (const [dx, dy, dz, s] of [[-28, 5, 2, 4.8], [27, 7, -5, 5.2], [2, 12, 21, 5.6], [-1, 2, -24, 5]] as const) {
      particles.spawn('explosion', { position: at.clone().add(new THREE.Vector3(dx, dy, dz)), scale: s });
    }
    combat.sfx.play('explode', at);
    flags.set(ARENA_BOWL_BROKEN_FLAG, true); // onSet: glass fracture + drain; flag reveal swaps in basin/boss/pads
    combat.hud.message('FISHBOWL UNCLOGGED · TAKE A BLUE PAD INTO THE BASIN');
  }
  // Static purple cube piles blocking the gateways + the 66 baked loose cubes scattered around the hub. The GC
  // pile is a rocket target: one Packet Burst hit blows it apart.
  const junk = new HubJunk(physics, world, flags, combat, { onGcPileShot: () => breachGcPile() });
  // Garbage Collection arena: a bowl-clogging heap of the same purple cubes across the bowl and outer ring, with
  // smaller cubes bobbing on the liquid and an invisible walk-on floor to the deck. Only the deck's Disintegrator
  // cutscene clears it (weapons hit it as scenery and do nothing).
  const arenaJunk = new ArenaJunk(physics, world, flags, combat);
  // Garbage Collection arena grinder bed: giant counter-rotating toothed rollers filling the pit under catwalk 1
  // (always spinning beneath the fishbowl, hidden by the arena until the bowl breaks / the catwalk drops).
  const arenaGrinders = new ArenaGrinders(world, scene);
  // Ambient data-overflow rain in the open Garbage Collection zones: loose purple junk cubes fall around the
  // character as physics debris (never colliding with characters; spawn columns keep a clear cone ahead/above).
  const fallingCubes = new FallingCubes(physics, world, player, scene, flags, () => rig.yaw, combat.sfx);
  // Streamed glTF set pieces (`model` entities, e.g. the giant Disintegrator platform)
  const modelProps = new ModelProps(world);
  modelProps.poweredDown = () => flags.has(DISINTEGRATOR_FIRED_FLAG);
  // The charge-up, beam loop, impact prelude and explosion hits are wired; arc crackle is still a placeholder.
  let arcSoundT = 0;
  let stopDisintegratorBeam: (() => void) | undefined;
  modelProps.onCharge = () => {
    combat.sfx.playDisintegratorCharge();
    syncGameMusic(); // hold the arena music silent through the charge (override sees beamTime < 0)
  };
  modelProps.onArc = (at) => {
    if (simulationSeconds - arcSoundT < 0.12) return;
    arcSoundT = simulationSeconds;
    combat.sfx.play('zap', at);
  };
  modelProps.onBeam = (muzzle) => {
    stopDisintegratorBeam?.();
    stopDisintegratorBeam = combat.sfx.playDisintegratorBeam();
    combat.sfx.playExplosionPrelude();
    particles.spawn('explosion', { position: muzzle, scale: 4 });
    syncGameMusic(); // the beam has fired (beamTime >= 0): Broken Circuit starts this frame
  };
  // After the shot: the deck pads and the cannon tumble into the void while the player is kicked into the arena
  // (landing marker `disintegrator-landing`). Placeholder sounds; `disintegrator-collapsed` hides the deck for good.
  const deckCollapse = new DeckCollapse(world, physics, player, () => tuning.gravity);
  deckCollapse.onRumble = (at) => combat.sfx.play('heavy', at);
  deckCollapse.onLaunch = (from) => {
    combat.sfx.play('zap', from);
    particles.spawn('explosion', { position: from, scale: 1.5 });
  };
  deckCollapse.onDrop = (at, cannon) => {
    if (cannon) combat.sfx.play('explode', at);
  };
  deckCollapse.onGone = () => flags.set(DECK_COLLAPSED_FLAG, true);
  /** Cue after the beam: the deck falls away and the player flies into the arena (or just flies, if it's gone). */
  function collapseDeck() {
    if (flags.has(DECK_COLLAPSED_FLAG) || !deckCollapse.start()) {
      if (world.zones.has('garbage-collector-arena')) deckCollapse.launch();
      flags.set(DECK_COLLAPSED_FLAG, true);
    }
  }
  modelProps.onBeamEnd = () => {
    stopDisintegratorBeam?.();
    stopDisintegratorBeam = undefined;
  };
  /** The bowl shatters and drains (flag onSet), revealing the basin and the boss. */
  function breakBowl(at: THREE.Vector3) {
    if (flags.has(ARENA_BOWL_BROKEN_FLAG)) return;
    for (const [dx, dy, dz, s] of [[0, 0, 0, 6], [-30, -6, 4, 5], [28, -4, -8, 5], [4, -8, 30, 5], [-6, -5, -30, 5]] as const) {
      particles.spawn('explosion', { position: at.clone().add(new THREE.Vector3(dx, dy, dz)), scale: s });
    }
    flags.set(ARENA_BOWL_BROKEN_FLAG, true); // onSet: glass fracture + drain; flag reveal swaps in basin/boss/pads
    flags.set(BOSS_SPAWN_FLAG, true); // fallback paths (reload mid-shot / dev breaks) still spawn the boss
    combat.hud.message('FISHBOWL UNCLOGGED · TAKE A BLUE PAD INTO THE BASIN');
  }
  /** Fallback (reload mid-shot, zone gone): the whole break at once, then the fight starts (catwalk walls lower). */
  const disintegratorImpact = () => {
    clearArenaClog();
    const bowl = world.get('garbage-collector-arena/collector-glass')?.def;
    if (!flags.has(ARENA_BOWL_BROKEN_FLAG)) breakBowl(new THREE.Vector3(...(bowl?.position ?? [-4600, 1, 0])).add(new THREE.Vector3(0, 92, 0)));
    flags.set(BOSS_SPAWN_FLAG, true);
    flags.set('collector-fight', true);
  };
  /**
   * Deck console (switch flag): the giant Disintegrator charges for 7.2 s and beams the heap in the fishbowl for 5 s.
   * The heap's cubes erupt out of the bowl over the first 3 s, then the bowl shatters and drains, and the catwalk
   * walls lower as the beam ends. Then the platform powers down for good.
   */
  function fireDisintegrator() {
    arenaJunk.dropWalkFloor(); // the invisible walk-on floor over the heap goes as the weapon cutscene starts
    const bowl = world.get('garbage-collector-arena/collector-glass')?.def;
    if (!bowl || bowl.type !== 'bowlShell') return disintegratorImpact();
    const water = new THREE.Vector3(bowl.position[0], bowl.position[1] + (bowl.liquidLevel ?? 92), bowl.position[2]);
    const peak = water.clone().add(new THREE.Vector3(0, 20, 0)); // top of the heap
    const deep = water.clone().add(new THREE.Vector3(0, -40, 0)); // into the draining bowl
    const ERUPT = 3, SHATTER = 5;
    // Impact/explosion bursts are throttled: every burst spawns a full multi-emitter particle effect (CPU melt +
    // additive overdraw), and the original ~30 bursts/s saturated the particle world right at the shatter frame.
    let launchFx = 0, impactFx = 0;
    const ok = modelProps.fire(peak, {
      retarget: (t) => t < ERUPT ? peak.clone().lerp(water, (t / ERUPT) ** 2) : water.clone().lerp(deep, Math.min(1, (t - ERUPT) / 2)),
      tick: (t, dt, at) => {
        impactFx -= dt;
        if (impactFx > 0) return;
        impactFx = 0.22;
        particles.spawn('amber-bolt-impact', { position: at, scale: 8 });
        if (t < SHATTER) particles.spawn('explosion', { position: at, scale: 2.5 });
      },
      cues: [
        {
          at: 0,
          run: () => {
            particles.spawn('explosion', { position: peak, scale: 6 });
            combat.sfx.playExplosionBig(.98);
            arenaJunk.eruptClog(peak, ERUPT, (at, size) => {
              if (simulationSeconds - launchFx < 0.16) return;
              launchFx = simulationSeconds;
              particles.spawn('explosion', { position: at, scale: Math.max(1.5, size * 0.3) });
            });
          },
        },
        { at: 1, run: () => combat.sfx.playExplosionBig(.78, .96) },
        { at: 2, run: () => combat.sfx.playExplosionBig(.82, 1.04) },
        { at: 3, run: () => flags.set(BOSS_SPAWN_FLAG, true) }, // fallback if the first-ramp preload wasn't reached (e.g. /gc-arena)
        { at: 3, run: () => combat.sfx.playExplosionBig(.8, 1.0) },
        { at: SHATTER, run: () => breakBowl(water) },
        { at: 4, run: () => combat.sfx.playExplosionBig(.84, 1.06) },
        { at: platformFireTuning.beam, run: () => flags.set('collector-fight', true) },
        { at: platformFireTuning.beam + 1.5, run: collapseDeck },
      ],
    });
    if (!ok) disintegratorImpact();
  }
  // Objective waypoint hints (Q): active waypoints in the current zone, shown by WaypointSystem (3D overlay
  // markers + off-screen edge arrows). Created after the tracker: waypoint `objective` ids match active objectives.
  const waypointsSystem = new WaypointSystem(world, physics, post, {
    objectiveActive: (id) => objectives.isObjectiveActive(id),
    objectiveLabel,
    onNoHint: () => combat.hud.message('NO ACTIVE WAYPOINT HINT'),
  });
  waypoints = waypointsSystem;
  progress.collect = () => {
    const checkpoint = checkpoints.savedKey();
    return {
      fired: [...triggers.fired],
      story: dialogue.saveState(),
      tutorial: [...tutorial.finished],
      flags: [...flags.custom],
      difficulty: flags.chosen ? flags.difficulty : undefined,
      zone: checkpoint ? checkpoint.slice(0, checkpoint.indexOf('/')) : (world.checkpoint?.id ?? world.current?.id),
      checkpoint,
      weapons: combat.devAllWeapons ? progress.loaded?.weapons : [...combat.owned], // a dev loadout isn't saved
      stowed: combat.devAllWeapons ? progress.loaded?.stowed : combat.stowed,
      health: Math.round(combat.health.hp * 100) / 100,
      armor: Math.round(combat.health.armor * 100) / 100,
      current: combat.devAllWeapons ? progress.loaded?.current : combat.current,
      ammo: combat.devAllWeapons ? progress.loaded?.ammo : { ...combat.ammo },
      currency: stations.currency,
      stations: [...stations.activated],
    };
  };
  /**
   * Autosave now. With an `event` key (dialogue end, weapon pickup, flag/arena change, station use), activate the
   * current zone's story checkpoint that lists it first — so the save respawns there — then write the snapshot.
   * Reaching a walk-in checkpoint also saves through here.
   */
  function saveStory(event?: string) {
    if (event) checkpoints.activateStory(event);
    progress.save();
  }
  checkpoints.onReached = (key) => {
    // Start loading/warming the arena boss as soon as the player clears the first ramp checkpoint.
    if (key === BOSS_PRELOAD_CHECKPOINT) flags.set(BOSS_SPAWN_FLAG, true);
    saveStory();
  };
  if (progress.loaded) {
    if (progress.loaded.story) dialogue.loadState(progress.loaded.story);
    for (const k of progress.loaded.fired) triggers.fired.add(k);
    for (const id of progress.loaded.tutorial) tutorial.finished.add(id);
  }
  stations.load(progress.loaded);
  combat.resetLoadout((progress.loaded?.weapons ?? []) as WeaponId[], progress.loaded?.stowed === true, progress.loaded ?? undefined);
  // Temporary GC playtest routes: give every available weapon (the shippable client has no dev loadout).
  if (gcPlaytest) combat.resetLoadout(WEAPON_ORDER, false);
  /** Tutorial prompts for a game (re)starting: the basics, plus the weapon ones once armed. */
  const beginTutorial = () => {
    tutorial.begin();
    if (combat.armed) tutorial.begin(WEAPON_START);
  };
  // Opening cutscene (wake chamber): fade in on the bed, sit up, first conversation (hub_intro), stand up.
  // It owns the tutorial start while it runs (onFinished), and marks the wake-chamber intro trigger as fired
  // so walking out of the conversation doesn't replay it.
  cutscene = new WakeCutscene({
    player,
    avatar,
    companion,
    camera,
    rig,
    stage,
    dialogue,
    overlay: document.getElementById('cutscene-fade')!,
    knot: 'hub_intro',
    startDialogue: (knot) => {
      if (!storyOn || dialogue.active || !dialogue.has(knot)) return false;
      for (const { key, def } of world.entities()) {
        if (def.type === 'dialogueTrigger' && def.knot === knot && key.startsWith(`${world.current?.id}/`)) triggers.fired.add(key);
      }
      return dialogue.start(knot);
    },
    onFinished: () => {
      keys.clear();
      beginTutorial();
    },
  });
  // The first weapon picked up teaches firing and switching; holstering is taught at the portal after the drone room. Picking one up autosaves at its story checkpoint.
  combat.onWeaponGained = (id, first) => {
    if (first) tutorial.begin(WEAPON_START);
    saveStory(`weapon:${id}`);
  };
  // Pickups with a `flag`: set it (saved) so `when` entities switch (e.g. the armory door unlocking)
  combat.onPickupFlag = (flag) => flags.set(flag, true);
  // Weapon pickups show the real gun model (HeldGun preview); health, armor and ammo are procedural pickup looks
  // (engine render/healthPickup.ts + render/pickupFamily.ts) built directly by pickupVisual.
  combat.weaponModel = (weapon) => heldGun.preview(weapon);
  dialogue.set('completedArenas', progress.count);
  progress.onComplete = (zone) => {
    dialogue.set('completedArenas', progress.count);
    flags.arenaCompleted(zone); // <zone>:done and the zone's completeFlags
    saveStory(`arena:${zone}`); // autosave at the arena's story checkpoint
    if (zone === FINAL_ARENA) {
      // End of the game for now: the boss is gone and its adds are cleared; wait until the player launched by
      // its final slam either lands safely or dies in the grinder, then thank them.
      finalEndingPending = true;
      maybeFinishFinalOutcome();
    }
  };
  /** New game without a chosen difficulty: ask (Normal / Hard). With ?save=off it stays normal, no prompt. */
  const difficultyPrompt = document.getElementById('difficulty')!;
  const askDifficulty = () => {
    if (flags.chosen || !progress.persist) return;
    difficultyPrompt.classList.add('show');
    if (document.pointerLockElement) document.exitPointerLock();
  };
  for (const b of difficultyPrompt.querySelectorAll<HTMLButtonElement>('button[data-difficulty]')) {
    b.onclick = () => {
      combat.sfx.unlock();
      flags.setDifficulty(b.dataset.difficulty as 'normal' | 'hard');
      difficultyPrompt.classList.remove('show');
      respawn();
    };
  }
  const gates = new ProgressGates(world, progress);
  // An arena is completed when its boss goes down; completed arenas don't rebuild their boss
  const zoneOf = (key: string) => key.slice(0, key.indexOf('/'));
  bosses.onDefeated = (key) => {
    const zone = zoneOf(key);
    if (zone === FINAL_ARENA) bossMusicEnded = true; // the boss fight is over: silence its music at once
    progress.complete(zone);
    if (zone === FINAL_ARENA) syncGameMusic();
  };
  bosses.skip = (key) => progress.isComplete(zoneOf(key));
  pads.canUse = (_key, def) => progress.met(def as { requires?: string[] });
  triggers.canFire = (def) => progress.met(def);
  /** Start over in another zone: unloads everything else. The caller places the player. */
  async function travelTo(id: string) {
    waypoints?.hide();
    resetIdle(); // leaving/reloading a zone resets the special idle (and a new game starts it fresh)
    combat.sfx.stopVoiceLine();
    combat.clearProjectiles();
    await world.start(id);
    checkpoints.reset();
    doors.reset(); // fresh door states on zone load / new game (flag/script doors reopen from their owners)
    editZoneId = id;
    editor?.attachZone(zone(), true);
    editor?.zonesChanged();
    enemies.reset();
    waves.reset();
    fracture.reset();
    bosses.reset();
    barks.reset();
    combat.clearDrops();
  }
  /** Cross-zone teleporters: the simulation waits while the target zone loads, then you come out of its teleporter. */
  let traveling = false;
  pads.onTravel = (from, targetKey) => {
    if (traveling) return;
    traveling = true;
    travelTo(zoneOf(targetKey))
      .then(() => {
        const exit = world.get(targetKey);
        if (exit?.def.type === 'teleporter') {
          rig.yaw += teleport(player, from, exit.def);
          pads.arrive(targetKey);
          teleporterArrived(exit.def);
        } else {
          console.warn(`[teleporter] target "${targetKey}" isn't a teleporter`);
          respawn();
        }
        companion.snap(player.position, rig.yaw);
      })
      .catch((err) => {
        console.error(err);
        respawn();
      })
      .finally(() => {
        traveling = false;
        syncGameMusic();
      });
  };

  // ---------- main menu and game sessions ----------
  // The menu (packages/game/src/menu) shows over its own 3D scene; the game waits behind it, paused and not drawn.
  let menuScene = menuOn ? new MenuScene() : null;
  /** Play a save slot: everything resets to that save (or to a new game in it), then you continue at its saved checkpoint. */
  async function play(slot: number, newDifficulty?: Difficulty) {
    waypoints?.hide();
    finalSlamActive = false;
    finalEndingPending = false;
    const newGame = newDifficulty !== undefined;
    // Cover the menu/old view and hold drawing (and world streaming around the stale player position) until the
    // saved zone and checkpoint respawn have placed the character. The render loop lifts the cover after the first
    // frame drawn at the placed location.
    sessionLoading = true;
    sessionFade.classList.add('show');
    // Opening cutscene on a new game: cover everything in black before the menu closes / the zone loads.
    const wantCutscene = newGame && !cutsceneOff;
    if (wantCutscene) cutscene?.prepare();
    combat.sfx.unlock();
    menuMusic?.setActive(false);
    gameMusic?.reset();
    bossMusicEnded = false;
    disintegratorDeckReached = false;
    menu?.hide();
    setScreenshotMode(0); // every session starts with the normal HUD and character visible
    playing = true;
    void canvas.requestPointerLock()?.catch?.(() => undefined); // the menu click: capture the mouse now (refused: pause menu)
    // Started before the game's shader warm-up behind the menu finished: finish it behind the session cover
    await waitForWarm();
    bootLog.stage('session: loading the zone');
    // The menu scene stays loaded (not drawn in game), its pipelines compiled, so quitting shows it at once
    progress.use(slot, newGame);
    const saved = progress.loaded;
    flags.reset();
    rampReveal.reset();
    dialogue.resetState();
    triggers.reset();
    tutorial.enabled = params.get('tutorial') !== 'off';
    tutorial.reset();
    stations.reset();
    flags.load(saved);
    // Older saves with the bowl already broken (or resumed from the first-ramp checkpoint) predate the early
    // boss-spawn flag: keep the boss preloaded/present.
    if (flags.has(ARENA_BOWL_BROKEN_FLAG) || saved?.checkpoint === BOSS_PRELOAD_CHECKPOINT) flags.custom.add(BOSS_SPAWN_FLAG);
    if (saved) {
      if (saved.story) dialogue.loadState(saved.story);
      for (const k of saved.fired) triggers.fired.add(k);
      for (const id of saved.tutorial) tutorial.finished.add(id);
    }
    stations.load(saved);
    dialogue.set('completedArenas', progress.count);
    if (newDifficulty) flags.setDifficulty(newDifficulty);
    // A saved checkpoint's zone is authoritative; a save without one continues at its zone spawn.
    const checkpointZone = saved?.checkpoint?.includes('/') ? saved.checkpoint.slice(0, saved.checkpoint.indexOf('/')) : undefined;
    const savedZone = checkpointZone ?? saved?.zone ?? START_ZONE;
    traveling = true;
    try {
      let loaded = false;
      try {
        await travelTo(savedZone);
        loaded = true;
        // Zone models (enemies, guns on display, bosses) don't stream while the menu is up: fetch this zone's now,
        // behind the travel cover; its neighbours follow in the background.
        if (world.current) await zoneAssets.ready(world.current.id);
      } catch (err) {
        console.error('[menu] could not load the saved zone, starting over at the start zone', err);
        await travelTo(START_ZONE);
      }
      flags.apply();
      combat.resetLoadout((saved?.weapons ?? []) as WeaponId[], saved?.stowed === true, saved ?? undefined); // a new game: unarmed
      objectives.reset();
      junk.reset();
      arenaJunk.reset();
      arenaGrinders.reset();
      deckCollapse.reset();
      fallingCubes.reset();
      // Reloaded mid-shot (fired saved, bowl not yet broken): resolve the fallback now, before the respawn places
      // the player, so the basin floor exists and the fight checkpoint replaces any stale deck/catwalk checkpoint.
      if (flags.has(DISINTEGRATOR_FIRED_FLAG) && !flags.has(ARENA_BOWL_BROKEN_FLAG) && !modelProps.firing && world.zones.has(FINAL_ARENA)) disintegratorImpact();
      // Continue at the checkpoint the save was written at (the zone's spawn for older saves / a new game).
      checkpoints.restore(loaded ? saved?.checkpoint : undefined);
      const migratedCheckpoint = ensureArenaCheckpoint();
      respawn();
      // A new game writes its initial save at the starting spawn (the first save point); a migrated old arena
      // save is rewritten at the arena's fight checkpoint so it stays safe.
      if (newGame || migratedCheckpoint) progress.save();
      if (wantCutscene && cutscene?.start(readWakeLayout(world))) {
        keys.clear(); // (screenshot mode was reset to normal when the session started)
      } else {
        if (wantCutscene) cutscene?.abort();
        beginTutorial();
      }
      syncGameMusic();
      gameMusic?.setActive(true);
      bootLog.stage('session: playing');
    } finally {
      traveling = false;
      sessionLoading = false;
    }
  }
  /** Quit (pause menu): back to the main menu over its own scene, as at startup. Nothing is saved. */
  function quitToMenu() {
    finalSlamActive = false;
    finalEndingPending = false;
    gameMusic?.setActive(false);
    gameMusic?.reset();
    bossMusicEnded = false;
    disintegratorDeckReached = false;
    playing = false;
    waypoints?.hide();
    keys.clear();
    setScreenshotMode(0);
    menu!.show();
    menuMusic?.setActive(true);
    if (menuScene) return;
    // No menu at startup (?zone=): its scene draws black until the character has loaded
    const scene = (menuScene = new MenuScene());
    void scene.load().catch((err) => console.error('[menu] character failed to load', err));
  }
  /**
   * Resume (pause menu / "Click to resume"): capture the mouse; the menu closes once it's captured (pointerlockchange).
   * Browsers refuse on Esc (not a user action) and, in Chrome, for about a second after Esc let the mouse go: a
   * click still counts as a user action for a few seconds, so that refusal is retried once a moment later. Otherwise
   * (or if the retry fails too) the separate "Click to resume" overlay waits for a click.
   */
  async function resumeGame(retry = true) {
    if (document.pointerLockElement === canvas) return menu!.hide();
    const refused = await Promise.resolve(canvas.requestPointerLock()).then(() => false, () => true);
    if (!refused || document.pointerLockElement === canvas) return;
    if (retry && navigator.userActivation?.isActive) {
      await new Promise((r) => setTimeout(r, 1100));
      if (menu!.pausedOpen || menu!.waiting) return resumeGame(false);
      return;
    }
    menu!.waitForClick();
  }
  /** Esc in game (or the mouse let go): the pause menu over the paused game. Not on /editor (the editor's Esc). */
  pause = () => {
    if (!menu || menu.open || menu.waiting || !gameReady || editor?.active || dialogue.active || stations.uiOpen || traveling || cutscene?.blocking || playground || endingShown) return false;
    menuMusic?.setActive(false);
    gameMusic?.setActive(false);
    avatar.noteActivity(); // pausing (Esc / mouse released) is an input: it restarts the idle wait and ends the routine
    combat.sfx.stopVoiceLine();
    keys.clear();
    menu.showPause();
    return true;
  };
  // The page's own menu exists on / (and in builds): main menu at startup, pause menu in game
  const menuMusic = menuOn || !editorRoute ? new MenuMusic() : null;
  menuMusic?.setVolume(settings.volume);
  const gameMusic = editorRoute ? null : new GameMusic();
  gameMusic?.setVolume(settings.volume);
  /**
   * Standing on the arena's central Disintegrator deck: any solid member of its editor group `deck-pad-1` (the
   * octagonal `deck-tile-1` prism and the fire console pedestal). Landing there sets `player.groundShape`, so this
   * catches jumping onto it, walking on it and spawning/respawning on it alike.
   */
  function onDisintegratorDeck() {
    if (world.current?.id !== FINAL_ARENA || player.groundShape < 0) return false;
    const key = world.entityOfShape(player.groundShape);
    return key !== undefined && world.get(key)?.def.group === 'deck-pad-1';
  }
  /**
   * Music override for the final arena (overrides the area's Afterimage loop):
   *  - stepping onto the central Disintegrator deck fades Afterimage out ('silent') and holds silence through the
   *    shot's charge until the beam actually fires (modelProps.beamTime: negative = charging, >= 0 = beam started);
   *  - the beam firing switches to Broken Circuit; a reloaded shot fallback (shot absent but `disintegrator-fired`
   *    saved) also counts as fired, matching the old behavior for reloads mid-sequence;
   *  - after the boss dies the music stays off; a completed-save load leaves the arena's normal track alone.
   */
  function bossMusicOverride(): 'broken-circuit' | 'silent' | null {
    if (world.current?.id !== FINAL_ARENA) return null;
    if (flags.has(DISINTEGRATOR_FIRED_FLAG)) {
      if (bossMusicEnded) return 'silent';
      if (progress.isComplete(FINAL_ARENA)) return null; // loaded completed save: leave the arena's normal track alone
      const beamTime = modelProps.beamTime;
      if (beamTime !== null && beamTime < 0) return 'silent'; // charging: stay faded out until the beam fires
      return 'broken-circuit';
    }
    if (disintegratorDeckReached && !bossMusicEnded && !progress.isComplete(FINAL_ARENA)) return 'silent';
    return null;
  }
  /** Game music follows the current zone and hub sub-area (see GameMusic / musicTrackForArea). */
  function syncGameMusic() {
    if (!gameMusic || !playing || traveling) return;
    gameMusic.update(world.current?.id ?? null, player.position.x, player.position.y, player.position.z, bossMusicOverride());
  }
  const menu = menuOn || !editorRoute
    ? new MainMenu(
        {
          continueGame: (slot) => void play(slot),
          newGame: (slot, difficulty) => void play(slot, difficulty),
          settingsChanged: (next) => {
            applySettings(next, combat.sfx, renderer);
            keys.clear(); // a changed binding must not leave a previously held action stuck
            tutorial.refreshKeys(); // prompts on screen show the new keys immediately
            menuMusic?.setVolume(next.volume);
            gameMusic?.setVolume(next.volume);
            post.bloomResolution = BLOOM_DETAIL_SCALE[next.bloomDetail];
            saveSettings(next);
          },
          zoneName: (id) => world.zoneData(id)?.name,
          openEditor: () => void enterPlayground(),
          // Esc on the pause menu: the menu goes away at once; browsers never capture the mouse on Esc, so
          // "Click to resume" waits for the click (no capture attempt: a late one made the menu linger or bounce)
          resume: (byKey) => (byKey && document.pointerLockElement !== canvas ? menu!.waitForClick() : void resumeGame()),
          save: () => {
            if (!progress.persist) return 'Saving is off (?save=off)';
            saveStory();
            return `Saved to slot ${progress.slot}`;
          },
          quit: quitToMenu,
        },
        settings,
      )
    : null;

  // ---------- shader warm-up (loading screen) ----------
  // Compile every pipeline the game can need now, so the first shot / enemy / zone doesn't hitch (see warmup.ts).
  // Models stream with their zones (assets.ts): the start zone's load now, its neighbours' in the background, the
  // rest when their zones load. New ones compile their shaders in the background before they show.
  setModelWarmer(makeWarmer({ renderer, scene, camera: () => camera, targets: () => [post.sceneTarget, backdropTarget] }));
  const zoneAssets = new ZoneAssets(world, assets, [enemies.assetProvider, bosses.assetProvider, heldGun.assetProvider, bowlFractureProvider, modelProps.assetProvider]);
  // Streamed zones compile their shaders in the background while they build, before they're seen (assets.ts)
  const zoneWarmer = new ZoneWarmer({ world, renderer, scene, camera: () => camera, sceneTarget: () => post.sceneTarget, backdropTarget: () => backdropTarget, extraRoots: (zone) => fallingCubes.warmRoots(zone) });
  loadingStep('loading models');
  await Promise.all([
    avatar.load(),
    menuScene?.load().catch((err) => console.error('[menu] character failed to load', err)),
    companion.load().catch((err) => console.error('[companion] model failed to load', err)),
    world.current && !menu ? zoneAssets.ready(world.current.id) : undefined, // menu: zone models wait for play()
    bosses.prepare(),
  ]); // before the warm-up, so their materials compile behind the loading screen
  stations.prepareArmory(); // the armory preview scene (its gun models stream in as they load)
  loadingStep('compiling shaders');
  loadTimes.modelsLoaded = performance.now();
  await new Promise((r) => setTimeout(r, 0)); // let the loading text paint
  /**
   * Draws with three's async pipeline creation and deferred node builds (patched three: `pipelinePromises`) and waits
   * for them: the GPU process compiles pipelines in parallel instead of one by one inside the frame (slow with D3D's
   * shader compiler on a cold shader cache), node materials build in slices. Objects not ready are skipped in that
   * draw; returns how many things it waited for (0: everything drawn was ready).
   */
  const warmDraw = async (draw: () => void) => {
    const r = renderer as unknown as { pipelinePromises: Promise<unknown>[] | null };
    const pending: Promise<unknown>[] = [];
    r.pipelinePromises = pending;
    try {
      draw();
    } finally {
      r.pipelinePromises = null;
    }
    warmProgress.asked += pending.length;
    for (const p of pending) void p.then(() => warmProgress.ready++, () => warmProgress.ready++);
    await Promise.all(pending);
    return pending.length;
  };
  /**
   * warmDraw until a draw leaves nothing pending. Each pass only uncovers the next step of a post pipeline (output →
   * blur → scene → shadows, material build then pipeline): stopping early leaves the rest to block the first real frame.
   */
  const warmUntilReady = async (what: string, draw: () => void) => {
    for (let pass = 0; pass < 24; pass++) if ((await warmDraw(draw)) === 0) return;
    console.warn(`[warmup] ${what}: still compiling after 24 draws`);
  };
  /**
   * The game's shader warm-up: one of everything the game can draw (warmup.ts, particles, death effects, portal views)
   * plus the whole loaded level, compiled behind the main menu (or the loading screen without it). `compileAsync`
   * first builds the node materials in slices (the menu keeps running), then real draws with async pipelines make
   * every render pipeline in parallel and wait for them. Nothing here creates a pipeline synchronously: the old
   * warm-up's ~800 one-by-one pipeline compiles took minutes on Windows (D3D's shader compiler, cold shader cache).
   */
  const warmGame = async (background: boolean) => {
    rig.update(player.position, 0);
    camera.updateMatrixWorld();
    const cleanup = buildWarmup({ scene, camera, combat, enemies, bosses, props });
    const waypointsWarm = waypoints?.warmUp(camera);
    const warmAt = camera.position.clone().add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(12));
    const particlesCleanup = warmupParticles(particles, warmAt, camera);
    const portalWarm = portalViews.warmupMeshes();
    for (const m of portalWarm) {
      m.position.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(3));
      scene.add(m);
    }
    deathFx.warmUp(warmAt, camera); // derez cubes/shards/fizzle squares + rings, flash, scan bars
    enemyDeathFx.warmUp(warmAt, camera); // pooled enemy bursts (same primitives + fizzle texture)
    world.syncDynamics();
    // Draw everything loaded, not just what's in view (helpers, the rest of the level, neighbour zones)
    const culled: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
    });
    scene.updateMatrixWorld();
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(post.sceneTarget);
    // Node materials only: the real draws below make the pipelines (patched three: `compilePipelines`)
    (renderer as unknown as { compilePipelines: boolean }).compilePipelines = false;
    const job = renderer.compileAsync(scene, camera);
    (renderer as unknown as { compilePipelines: boolean }).compilePipelines = true;
    renderer.setRenderTarget(prevTarget);
    await job.catch((err) => console.warn('[warmup] background compile failed', err));
    loadTimes.warmCompiled = performance.now();
    // Behind the menu, the real draws run on a frame of their own (the menu keeps drawing between them)
    if (background) await new Promise((r) => requestAnimationFrame(r));
    const zeroSize = renderer.domElement.width === 0; // hidden tab: nothing renders at 0×0
    if (zeroSize) renderer.setSize(640, 360, false);
    // The real draws, with async pipelines and deferred node builds: whatever compileAsync didn't cover (post passes,
    // the backdrop target, state only a real render sets up) builds in the background too.
    await warmUntilReady('game', () => {
      post.render(camera);
      // Portal views and backdrops render into half-float targets of their own: compile those pipelines too
      renderer.setRenderTarget(backdropTarget);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
    });
    cleanup();
    waypointsWarm?.();
    particlesCleanup();
    deathFx.warmUpEnd();
    enemyDeathFx.warmUpEnd();
    for (const m of portalWarm) m.removeFromParent();
    for (const o of culled) o.frustumCulled = true;
    await warmUntilReady('level', () => {
      post.render(camera); // the level as the player first sees it
      stations.warmArmory(renderer); // and the armory preview scene
    });
    if (!background) post.render(camera);
    if (zeroSize) renderer.setSize(innerWidth, innerHeight, false);
    loadTimes.gameWarmed = performance.now();
  };
  // With the main menu: show it as soon as its own scene is compiled, and warm the game behind it (a new game or
  // Continue waits for whatever is left, play()). Without it: warm the game behind the loading screen.
  if (menuOn && menu && menuScene) {
    const ms = menuScene;
    ms.update(0, innerWidth / Math.max(1, innerHeight));
    // The menu draws with shadows on, the game with them off (MenuScene.render switches per draw). Its materials build
    // between the draws, so shadows stay on until they're done, or they'd be built without and again in the first frame.
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = true;
    try {
      await warmUntilReady('menu', () => ms.render(renderer));
    } finally {
      renderer.shadowMap.enabled = shadows;
    }
    // Starts once the menu is on screen (its first frame isn't held up behind the game's shaders)
    const menuUp = new Promise<void>((done) => {
      const check = () => (loadTimes.firstFrame ? requestAnimationFrame(() => done()) : requestAnimationFrame(check));
      check();
    });
    gameWarm = menuUp
      .then(() => warmGame(true))
      .catch((err) => console.error('[warmup] failed', err));
  } else {
    gameWarm = warmGame(false);
    await gameWarm;
  }
  {
    const device = (renderer.backend as { device?: GPUDevice }).device;
    if (device) await device.queue.onSubmittedWorkDone();
  }
  loadTimes.warmedUp = performance.now();
  document.getElementById('loading')!.classList.add('done');
  gameReady = true;
  bootLog.stage('running');
  bootLog.status = () => ({ zone: world.current?.id, menu: !!menu?.open, playing, traveling, sessionLoading, hostPaused, building: world.building });
  if (menuOn && menu) {
    menu.show();
    menuMusic?.setActive(true);
  }
  else if (cutsceneForced && cutscene?.start(readWakeLayout(world))) {
    keys.clear(); // dev preview: ?zone=wake-chamber&cutscene=1
  } else {
    askDifficulty();
    beginTutorial(); // the start sequence (skips prompts finished in the save)
  }
  void ogStarted.then(() => {
    og.onPause((paused) => {
      hostPaused = paused;
      menuMusic?.setHostPaused(paused);
      gameMusic?.setHostPaused(paused);
      if (paused) {
        combat.sfx.stopMovement();
        combat.sfx.stopVoiceLine();
      }
    });
    og.audio.onHostMute((muted) => {
      combat.sfx.muted = muted;
      menuMusic?.setHostMuted(muted);
      gameMusic?.setHostMuted(muted);
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      combat.sfx.stopMovement();
      combat.sfx.stopVoiceLine();
      gameMusic?.setActive(false);
    }
  });

  renderer.setAnimationLoop(() => {
    if (benching) return;
    const now = performance.now();
    const frameDt = Math.min((now - last) / 1000, 0.1);
    lastFrameDt = frameDt;
    last = now;
    acc += frameDt;
    const ps = performance.now();
    dialogueUI.update(frameDt); // typewriter and bark timing (real time, also while paused)
    // Playing without the mouse captured (Esc, switching windows, a refused capture): paused, with the pause menu
    if (playing && !document.pointerLockElement && !difficultyPrompt.classList.contains('show') && !stations.uiOpen && !endingShown) pause();
    // Paused by a menu, a service terminal or the host page: the simulation stops, and so does everything animated
    // per frame (companion, enemies, effects): they get no time. Music still plays through station interfaces and
    // cutscenes, so it follows only a menu pause, the host pause and tab visibility.
    const musicPaused = hostPaused || !!menu?.open || !!menu?.waiting;
    const frozen = musicPaused || stations.uiOpen || endingShown;
    if (frozen) lastFrameDt = 0;
    if (dialogue.active || traveling || sessionLoading || frozen || cutscene?.blocking) acc = 0; // conversations / cutscene / session loading pause the game; so do loading a zone and the host page
    if (editor?.active) {
      acc = 0; // simulation paused while editing
      editor.update(frameDt);
    }
    while (acc >= TICK) {
      tick(readInput(), true);
      acc -= TICK;
    }
    const audioActive = !document.hidden && !frozen && !dialogue.active && !traveling && !sessionLoading && !cutscene?.blocking &&
      !editor?.active && !dying && !difficultyPrompt.classList.contains('show') && !stations.uiOpen && !endingShown;
    const hover = audioActive && player.surfEffect ? (player.state === 'surf' ? 1 : 0.25) : 0;
    // Wind: squared ramp so low speeds stay quiet, capped at 50% of the old top volume.
    const speedAmount = THREE.MathUtils.smoothstep(player.horizontalSpeed, 12, 28);
    combat.sfx.setMovement(hover, audioActive ? speedAmount * speedAmount * 0.5 : 0);
    combat.sfx.setMoverMoving(audioActive && moverMoving && !catwalkMoving);
    combat.sfx.setCatwalkDrop(audioActive && catwalkMoving);
    combat.sfx.setLeakStream(audioActive && combat.leakStreamActive);
    combat.sfx.setLeakPatch(audioActive ? combat.leakPatchSound : null);
    // Streaming follows the player, or the editor camera while editing. Never stream around a stale player
    // position while a zone/session loads: entering a neighbour would steal `world.checkpoint` before restore.
    if (editor?.active) world.updateEditor(editor.camera.position, editor.loadRange, [editZoneId]);
    else if (!traveling && !sessionLoading) world.update(player.position);
    syncGameMusic();
    gameMusic?.setActive(playing && !musicPaused && !document.hidden);
    // Zone models stream only in play (or when there is no menu at startup: /gc-arena, /gc, ?zone=, the editor).
    // Before the first play() the startup download is just the menu, the player and the companion.
    if (playing || playground || !menuOn || editor?.active) {
      zoneAssets.tick();
      if (!editor?.active) zoneWarmer.tick();
    }
    if (editor?.active) {
      applyAmbient(zone());
      applySky(zone());
    }
    updateSky(frameDt);
    physMs = physMs * 0.9 + (performance.now() - ps) * 0.1;

    if (!firstFrameMs) loadTimes.firstRenderStart = performance.now();
    if (!sessionLoading) {
      if (menu?.open && !menu.pausedOpen && menuScene) {
        menuScene.update(hostPaused ? 0 : frameDt, innerWidth / Math.max(1, innerHeight));
        menuScene.render(renderer);
      } else if (stations.armoryOpen) {
        // The armory store draws its own 3D weapon preview behind the DOM panel
        stations.renderArmory(frameDt, renderer, innerWidth / Math.max(1, innerHeight));
      } else render(audioActive);
      // The first frame at the placed location is on the canvas: lift the loading cover now.
      if (sessionFade.classList.contains('show')) sessionFade.classList.remove('show');
    }
    unusedDraws.tick(performance.now() / 1000);
    bootLog.frame(renderer.domElement);
    combat.sfx.updateFlights(audioActive);
    combat.sfx.updateHoverLoops(audioActive);
    if (!firstFrameMs) {
      firstFrameMs = loadTimes.firstFrame = performance.now();
      void ogStarted.then(() => og.ready()); // playable from here (the difficulty choice is the first input)
    }

    frames++;
    fpsT += frameDt;
    if (fpsT >= 0.5) {
      fps = frames / fpsT;
      frames = fpsT = 0;
    }
    hud.textContent =
      `${backend} · ${fps.toFixed(0)} fps · physics+move ${physMs.toFixed(2)} ms/frame · wasm init ${wasmMs.toFixed(0)} ms\n` +
      `air accel ${player.airAccelNow.toFixed(0)}${player.surfMode ? ' (surf)' : ''} · ` +
      `zone ${world.current?.id ?? '-'} [${[...world.zones.values()].map((z) => z.id + (z.ready ? '' : '…')).join(' ')}] · state ${(player.state + (player.sliding ? '+slide' : player.crouched ? '+crouch' : '')).padEnd(12)} speed ${player.horizontalSpeed.toFixed(1)} m/s (${(player.horizontalSpeed * 32).toFixed(0)} u/s) · peak ${peakSpeed.toFixed(1)}\n` +
      `entities ${[...world.zones.values()].reduce((n, z) => n + z.entities.size, 0)} · awake bodies ${physics.awakeBodyCount} · deaths ${deaths}` +
      (bridge ? ` · mcp ${bridge.connected ? 'connected' : 'offline'}` : '') +
      (editor ? ' · ` editor' : '');
  });

  // ---------- dev tooling ----------
  const playerState = () => ({
    position: { ...player.position },
    velocity: { ...player.velocity },
    state: player.state,
    crouched: player.crouched,
    sliding: player.sliding,
    horizontalSpeed: player.horizontalSpeed,
    surfBlend: player.surfBlend,
    airAccel: player.airAccelNow,
    yaw: rig.yaw,
    pitch: rig.pitch,
    checkpoint: checkpoints.state(),
  });

  const combatState = () => ({
    health: Math.round(combat.health.hp * 10) / 10,
    armor: Math.round(combat.health.armor * 10) / 10,
    weapon: combat.current,
    stowed: combat.stowed,
    weaponName: WEAPONS[combat.current].name,
    owned: [...combat.owned],
    ammo: { ...combat.ammo },
    stats: { ...combat.stats },
    deaths,
  });

  /** Deterministic scripted run: ticks synchronously, independent of frame rate. */
  function runScript(p: {
    from?: { position?: Vec3; velocity?: Vec3; yaw?: number };
    steps: { input?: Partial<Input>; seconds: number; weapon?: WeaponId }[];
    sampleEvery?: number;
  }) {
    if (p.from?.position) player.teleport(p.from.position, p.from.velocity);
    else if (p.from?.velocity) player.velocity = { ...p.from.velocity };
    if (p.from?.yaw !== undefined) rig.yaw = p.from.yaw;
    peakSpeed = 0;
    const every = Math.max(1, Math.round((p.sampleEvery ?? 0.25) / TICK));
    const samples: unknown[] = [];
    let n = 0;
    for (const step of p.steps) {
      if (step.weapon) combat.select(step.weapon);
      const ticks = Math.round(step.seconds / TICK);
      for (let i = 0; i < ticks; i++) {
        tick({ forward: 0, right: 0, jump: false, yaw: rig.yaw, pitch: rig.pitch, ...step.input });
        world.update(player.position); // zone tracking (loads that need a fetch finish after the script)
        syncGameMusic();
        if (++n % every === 0) {
          const s = playerState();
          samples.push({
            t: +(n * TICK).toFixed(3),
            zone: world.current?.id,
            air: +s.airAccel.toFixed(0),
            state: s.state + (s.sliding ? '+slide' : s.crouched ? '+crouch' : ''),
            pos: [s.position.x, s.position.y, s.position.z].map((v) => +v.toFixed(2)),
            speed: +s.horizontalSpeed.toFixed(2),
            vy: +s.velocity.y.toFixed(2),
          });
        }
      }
    }
    return { samples, final: playerState(), peakSpeed };
  }

  function screenshot(maxWidth = 1280, quality = 0.8) {
    render(); // render and read back in the same task so the WebGPU canvas texture is still valid
    const scale = Math.min(1, maxWidth / canvas.width);
    const out = document.createElement('canvas');
    out.width = Math.round(canvas.width * scale);
    out.height = Math.round(canvas.height * scale);
    out.getContext('2d')!.drawImage(canvas, 0, 0, out.width, out.height);
    return { dataUrl: out.toDataURL('image/jpeg', quality), width: out.width, height: out.height };
  }

  /** Replace a zone's data live (zone file rewritten, editor draft restored or reverted). False if it isn't loaded. */
  function reloadZone(next: Zone) {
    if (!world.reload(next)) return false;
    combat.clearProjectiles();
    if (next.id === zone().id) editor?.attachZone(zone(), true);
    editor?.zonesChanged();
    enemies.reset();
    waves.reset();
    fracture.reset();
    bosses.reset();
    if (next.id === world.current?.id) respawn();
    return true;
  }

  // ---------- shipped Level Editor (playground) ----------
  /**
   * Replace the whole world with a single local level (starter, restored draft, opened file, New level).
   * Keeps the editor attached and looks at the level's spawn.
   */
  function loadPlaygroundData(data: Zone) {
    const clean = parseZone({ ...data, neighbours: [], skyFrom: undefined, backdrop: undefined, completeFlags: undefined });
    world.isolate(clean);
    world.setShown(undefined); // the editor shows every entity; nothing is flag-gated
    editZoneId = zone().id;
    waypoints?.hide();
    resetIdle();
    combat.sfx.stopVoiceLine();
    combat.clearProjectiles();
    checkpoints.reset();
    doors.reset();
    enemies.reset();
    waves.reset();
    fracture.reset();
    bosses.reset();
    combat.clearDrops();
    props.reset();
    respawn();
    if (editor) {
      editor.attachZone(zone(), true);
      editor.zonesChanged();
      editor.frameZone();
    }
  }

  function makeEditorHost(restrictedDefault: boolean): EditorHost {
    return {
      toggleKey: editorRoute,
      ...(import.meta.env.DEV ? { bosses, previewBoss: (key: string, clip: 'Idle' | 'Attack') => bosses.previewClip(key, clip), enemies } : {}),
      renderer,
      scene,
      physics,
      zone,
      zones: () => [...world.zones.values()],
      world,
      reloadZone,
      setDifficulty: (d) => flags.setDifficulty(d),
      setEditZone: (id) => {
        editZoneId = zoneById(id).id;
        editor!.attachZone(zone());
      },
      gameCamera: camera,
      play: (position, yaw) => {
        player.teleport(position);
        rig.yaw = yaw;
        rig.pitch = 0;
        rig.bodyOffset = 0;
        keys.clear();
        setScreenshotMode(0);
        if (playground) {
          playgroundTesting = true;
          document.body.classList.add('playground-test');
          void (canvas.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => undefined);
        }
      },
      onOpenChange: (open) => {
        if (open) waypoints?.hide();
        document.body.classList.toggle('editing', open);
        world.editorView = open;
        gates.enabled = !open;
        flags.suspended = open; // the editor shows its own difficulty preview
        if (!open) flags.apply();
        if (open) gates.restoreAll(); // gates and locked teleporters show as authored while editing
        bosses.reset(); // discard editor previews or the previous encounter
        movers.reset(); // geometry back where it's placed while editing; movers start over after
        movers.enabled = !open;
        if (open) {
          enemies.reset(); // editing a paused world full of mobs isn't useful
          waves.reset();
          combat.clearDrops();
        }
        if (playground) {
          playgroundTesting = !open;
          document.body.classList.toggle('playground-test', !open);
        }
      },
      restricted: restrictedDefault,
      loadLevel: (data) => loadPlaygroundData(data),
      starterLevel: () => fetchZone(PLAYGROUND_ZONE),
      exit: () => exitPlayground(),
    };
  }

  async function ensureEditor(): Promise<Editor> {
    if (editor) return editor;
    const { Editor } = await import('@game/editor');
    editor = new Editor(makeEditorHost(import.meta.env.PROD));
    return editor;
  }

  /** Enter the shipped Level Editor from the main menu / ending popup: load the level and open the editor. */
  async function enterPlayground() {
    if (editorOpening) return;
    editorOpening = true;
    sessionLoading = true;
    sessionFade.classList.add('show');
    combat.sfx.unlock();
    menuMusic?.setActive(false);
    gameMusic?.reset();
    gameMusic?.setActive(false);
    menu?.hide();
    playing = false;
    keys.clear();
    setScreenshotMode(0);
    playground = true;
    playgroundTesting = false;
    waypoints?.hide();
    document.body.classList.remove('in-menu', 'paused', 'editing', 'playground-test');
    document.body.classList.add('playground');
    try {
      tutorial.enabled = false;
      tutorial.reset();
      flags.reset();
      rampReveal.reset();
      dialogue.resetState();
      triggers.reset();
      stations.reset();
      doors.reset();
      cutscene?.abort();
      const starter = await fetchZone(PLAYGROUND_ZONE);
      const ed = await ensureEditor();
      ed.setRestricted(true);
      loadPlaygroundData(starter);
      ed.open();
      // The sandbox is armed so rocket jumps and weapons work while testing a level.
      combat.resetLoadout(WEAPON_ORDER, false);
      combat.setStowed(false);
    } catch (err) {
      console.error('[playground] could not open the Level Editor', err);
      playground = false;
      playgroundTesting = false;
      document.body.classList.remove('playground', 'playground-test', 'editing');
      tutorial.enabled = params.get('tutorial') !== 'off';
      menu?.show();
      menuMusic?.setActive(true);
    } finally {
      sessionLoading = false;
      editorOpening = false;
    }
  }

  /** Leave the shipped Level Editor / playground back to the main menu. */
  function exitPlayground() {
    if (editorOpening) return;
    playground = false;
    playgroundTesting = false;
    document.body.classList.remove('playground', 'playground-test');
    waypoints?.hide();
    keys.clear();
    setScreenshotMode(0);
    combat.sfx.stopVoiceLine();
    combat.clearProjectiles();
    tutorial.enabled = params.get('tutorial') !== 'off';
    tutorial.reset();
    const ed = editor;
    ed?.close();
    ed?.setRestricted(false);
    sessionLoading = false;
    menu?.show();
    menuMusic?.setActive(true);
  }

  if (import.meta.env.DEV) {
    const { Editor } = await import('@game/editor');
    editor = new Editor(makeEditorHost(false));
    // /editor opens it (` toggles it there); on / and with ?zone= it stays closed and ` does nothing
    if (editorRoute) editor.open();
  }

  // The edit target follows the player's zone (unless the editor is open), and falls back to it when
  // the edited zone streams out.
  world.on((e) => {
    // world.start() unloads everything before the new zone is entered: nothing to edit in between
    if (!editor || !world.current) return;
    if (e.kind === 'entered' && (!editor.active || !world.zones.has(editZoneId))) editZoneId = e.zone.id;
    if (e.kind === 'unloaded' && e.id === editZoneId) editZoneId = world.current.id;
    // Edit zone changed, or its runtime was rebuilt (world.start / reload)
    if (editor.attached !== zone()) editor.attachZone(zone());
    if (e.kind === 'loaded' || e.kind === 'unloaded' || e.kind === 'entered') editor.zonesChanged();
  });

  const lookState = () => ({
    post: { enabled: post.enabled, ...postTuning },
    look: Object.fromEntries(Object.entries(neonLook).map(([k, u]) => [k, u.value])),
  });

  // ?bridge=off: a second dev tab that must not take the MCP connection from the first.
  if (import.meta.env.DEV && params.get('bridge') !== 'off') {
    bridge = new DevBridge({ app: 'sandbox', zone: zoneId, backend })
      .on('status', () => ({
        zone: zone().id,
        currentZone: world.current?.id,
        loadedZones: [...world.zones.keys()],
        entities: zone().entities.size,
        backend,
        fps,
        physMs,
        player: playerState(),
        editor: editor?.state(),
      }))
      .on('zone.get', ({ zone: id }) => zoneById(id).toJSON())
      .on('zone.list_entities', ({ zone: id }) =>
        [...zoneById(id).entities.values()].map(({ def }) => ({ id: def.id, type: def.type, name: def.name, position: def.position })),
      )
      .on('zone.get_entity', ({ id, zone: zid }) => {
        const e = zoneById(zid).entities.get(id);
        if (!e) throw new Error(`No entity "${id}"`);
        return e.def;
      })
      .on('zone.spawn', ({ entity, zone: zid }) => zoneById(zid).spawn(entity).def)
      .on('zone.update', ({ id, patch, zone: zid }) => zoneById(zid).update(id, patch))
      .on('zone.delete', ({ id, zone: zid }) => (zoneById(zid).remove(id), { deleted: id }))
      .on('zone.load', ({ zone: data }) => {
        // A zone file was rewritten: replace it live if it's loaded (otherwise the next load reads it)
        const next = parseZone(data);
        if (!reloadZone(next)) return { zone: next.id, loaded: false };
        return { zone: next.id, loaded: true, entities: world.zones.get(next.id)!.entities.size };
      })
      .on('world.state', () => world.state())
      .on('dialogue.state', () => ({ ...dialogue.state(), firedTriggers: [...triggers.fired], camera: stage.state() }))
      .on('dialogue.start', ({ knot }) => {
        if (!dialogue.has(knot)) throw new Error(`No knot "${knot}" in the story`);
        if (!dialogue.start(knot)) throw new Error(`A conversation is already running (${dialogue.active})`);
        return dialogue.state();
      })
      .on('dialogue.advance', () => (dialogue.advance(), dialogue.state()))
      .on('dialogue.choose', ({ index }) => {
        if (!dialogue.choose(index)) throw new Error(`No choice ${index}. Current: ${JSON.stringify(dialogue.current?.choices ?? null)}`);
        return dialogue.state();
      })
      .on('dialogue.end', () => (dialogue.end(), dialogue.state()))
      .on('dialogue.bark', ({ event, knot, force }) => ({ line: knot ? dialogue.barkKnot(knot, knot, force ?? true) : dialogue.bark(event, force ?? true) }))
      .on('dialogue.set', ({ name, value }) => (dialogue.set(name, value), dialogue.state()))
      .on('dialogue.reset_triggers', () => (triggers.reset(), { ok: true }))
      .on('progress.state', () => ({ ...progress.state(), firedTriggers: [...triggers.fired], completedArenas: dialogue.get('completedArenas'), flags: flags.state(), stations: stations.state(), objectives: objectives.state(), waypoints: waypoints?.state() ?? null }))
      .on('objectives.state', () => objectives.state())
      .on('waypoints.state', () => waypoints?.state() ?? null)
      .on('waypoints.toggle', () => {
        waypoints?.toggleHint();
        return waypoints?.state() ?? null;
      })
      .on('progress.set', ({ zone: id, completed, flag, value, difficulty }) => {
        if (difficulty) flags.setDifficulty(difficulty);
        if (flag) flags.set(flag, value ?? true);
        if (id) {
          if (completed === false) progress.uncomplete(id), flags.apply();
          else progress.complete(id);
          dialogue.set('completedArenas', progress.count);
          bosses.reset(); // a completed arena's boss goes away, an uncompleted one comes back
        }
        progress.save(); // explicit dev tool change (gameplay saves at checkpoints)
        return { ...progress.state(), flags: flags.state() };
      })
      .on('assets.state', () => assets.state())
      .on('progress.reset', () => {
        progress.reset();
        flags.reset();
        rampReveal.reset();
        askDifficulty();
        dialogue.resetState();
        triggers.reset();
        dialogue.set('completedArenas', 0);
        bosses.reset();
        enemies.reset();
        waves.reset();
        tutorial.reset();
        stations.reset();
        doors.reset();
        combat.resetLoadout();
        beginTutorial();
        objectives.reset();
        return progress.state();
      })
      .on('stations.state', () => stations.state())
      .on('stations.open', ({ service }) => {
        stations.open(service);
        return stations.state();
      })
      .on('stations.close', () => {
        stations.closeUI();
        return stations.state();
      })
      .on('stations.activate', ({ key }) => {
        const inst = key ? world.get(key) : [...world.entities()].find((e) => e.def.type === 'terminal') ?? null;
        if (!inst || inst.def.type !== 'terminal') throw new Error(`No terminal "${key ?? ''}"`);
        stations.use(inst.key);
        progress.save(); // explicit dev tool change (gameplay saves at checkpoints)
        return stations.state();
      })
      .on('tutorial.state', () => tutorial.state())
      .on('tutorial.show', ({ id, force }) => {
        if (!tutorial.show(id, force ?? true)) throw new Error(`Prompt "${id}" not shown (unknown, finished, or already showing). ${JSON.stringify(tutorial.state())}`);
        return tutorial.state();
      })
      .on('tutorial.reset', ({ start }) => {
        tutorial.reset();
        if (start !== false) tutorial.begin();
        progress.save();
        return tutorial.state();
      })
      .on('world.travel', async ({ zone: id, position }) => {
        // Start over in another zone (unloads everything else), at its spawn or `position`
        await travelTo(id);
        respawn();
        if (position) player.teleport(position);
        objectives.reset();
        return world.state();
      })
      .on('player.state', playerState)
      .on('player.teleport', ({ position, velocity, yaw, pitch }) => {
        if (position) player.teleport(position, velocity);
        else if (velocity) player.velocity = { ...velocity };
        if (yaw !== undefined) rig.yaw = yaw;
        if (pitch !== undefined) rig.pitch = pitch;
        return playerState();
      })
      .on('player.respawn', () => (respawn(), playerState()))
      .on('player.deaths', () => ({ deaths }))
      .on('combat.state', () => combatState())
      .on('enemies.state', () => enemies.state())
      .on('enemies.spawn', ({ enemy, count, position, radius }) => {
        const at = position ? new THREE.Vector3(position.x, position.y, position.z) : new THREE.Vector3(player.position.x, player.position.y, player.position.z - 15);
        void enemies.ensure(enemy ?? 'crawler'); // not from a zone's spawner: its model may not be loaded yet
        enemies.spawn(enemy ?? 'crawler', at, count ?? 1, radius ?? 3);
        return enemies.state();
      })
      .on('enemies.clear', () => (enemies.reset(), waves.reset(), enemies.state()))
      .on('waves.state', () => waves.state())
      .on('waves.reset', () => (waves.reset(), waves.state()))
      .on('boss.state', () => bosses.state())
      .on('boss.reset', () => (bosses.reset(), bosses.state()))
      .on('combat.give', ({ all, weapon, health, armor }) => {
        if (all) combat.giveAll();
        if (weapon) combat.giveWeapon(weapon);
        if (health !== undefined) combat.health.hp = Number(health);
        if (armor !== undefined) combat.health.armor = Number(armor);
        return combatState();
      })
      .on('combat.stow', ({ stowed }) => {
        combat.setStowed(stowed ?? !combat.stowed);
        return combatState();
      })
      .on('combat.select', ({ weapon }) => {
        if (!combat.owned.has(weapon)) throw new Error(`Weapon "${weapon}" not owned. Owned: ${[...combat.owned].join(', ')}`);
        combat.select(weapon);
        return combatState();
      })
      .on('play.run_script', runScript)
      .on('tuning.get', () => ({ speedFx: speedFx.state(), hair: hair.state(), movement: { ...tuning }, camera: { ...cameraTuning }, companion: { ...companionTuning }, enemySkinColors: { ...enemySkinColors }, conversation: { ...convCameraTuning }, sfx: { ...sfxTuning }, skirt: { ...skirtTuning }, ...lookState() }))
      .on('tuning.set', ({ movement, camera: cam, post: postSet, look, companion: comp, enemySkinColors: skins, conversation, sfx, skirt, speedFx: speedSet, hair: hairSet }) => {
        if (hairSet) hair.set(hairSet);
        for (const [kind, color] of Object.entries(skins ?? {})) {
          if (!Object.hasOwn(enemySkinColors, kind) || typeof color !== 'number' || !Number.isInteger(color) || color < 0 || color > 0xffffff)
            throw new Error(`Invalid sentinel skin color for "${kind}"`);
          enemySkinColors.sentinel = color;
          companionTuning.skinColor = color; // family swatch also drives the companion (unless overridden below)
        }
        for (const [group, values] of [[companionTuning, comp], [convCameraTuning, conversation], [sfxTuning, sfx], [skirtTuning, skirt]] as const)
          for (const [k, v] of Object.entries(values ?? {})) {
            if (!(k in group)) throw new Error(`Unknown tuning "${k}"`);
            (group as Record<string, number>)[k] = Number(v);
          }
        for (const [k, v] of Object.entries(speedSet ?? {})) {
          if ((SPEED_FX as readonly string[]).includes(k)) speedFx.set(k as SpeedFxKind, Boolean(v));
          else if (k === 'force') speedFx.force = v === null || v === false ? null : Number(v);
          else if (k in speedFxTuning) (speedFxTuning as Record<string, number>)[k] = Number(v);
          else throw new Error(`Unknown speedFx tuning "${k}"`);
        }
        for (const [k, v] of Object.entries(postSet ?? {})) {
          if (k === 'enabled') post.enabled = Boolean(v);
          else if (k in postTuning) (postTuning as Record<string, number>)[k] = Number(v);
          else throw new Error(`Unknown post tuning "${k}"`);
        }
        for (const [k, v] of Object.entries(look ?? {})) {
          if (!(k in neonLook)) throw new Error(`Unknown look tuning "${k}"`);
          neonLook[k as keyof typeof neonLook].value = Number(v);
        }
        for (const [k, v] of Object.entries(movement ?? {})) {
          if (!(k in tuning)) throw new Error(`Unknown movement tuning "${k}"`);
          (tuning as Record<string, number | boolean>)[k] = typeof tuning[k as keyof typeof tuning] === 'boolean' ? Boolean(v) : Number(v);
        }
        for (const [k, v] of Object.entries(cam ?? {})) {
          if (!(k in cameraTuning)) throw new Error(`Unknown camera tuning "${k}"`);
          (cameraTuning as Record<string, number | boolean>)[k] = typeof cameraTuning[k as keyof typeof cameraTuning] === 'boolean' ? Boolean(v) : Number(v);
        }
        if (movement?.gravity !== undefined) physics.setGravity({ x: 0, y: -tuning.gravity, z: 0 });
        return { speedFx: speedFx.state(), hair: hair.state(), movement: { ...tuning }, camera: { ...cameraTuning }, companion: { ...companionTuning }, enemySkinColors: { ...enemySkinColors }, conversation: { ...convCameraTuning }, sfx: { ...sfxTuning }, skirt: { ...skirtTuning }, ...lookState() };
      })
      .on('screenshot', ({ maxWidth, quality }) => screenshot(maxWidth, quality))
      .on('editor.state', () => editor!.state())
      .on('editor.view', async ({ open, position, lookAt, select, zone: zid }) => {
        if (open === true) editor!.open();
        if (zid) await editor!.goToZone(zid);
        if (open === false) editor!.close();
        if (position || lookAt) editor!.setView(position, lookAt);
        if (select !== undefined) editor!.select(select);
        return editor!.state();
      })
      .start();
  }

  Object.assign(window, {
    __sandbox: {
      physics,
      particles,
      player,
      avatar,
      camera,
      rig,
      tuning,
      world,
      checkpoints,
      flags,
      rampReveal,
      rampRevealLook,
      get zone() {
        return zone();
      },
      get editor() {
        return editor;
      },
      combat,
      enemies,
      armoryEvent,
      waves,
      objectives,
      junk,
      arenaJunk,
      arenaGrinders,
      arenaGrinderTuning,
      fallingCubes,
      fallingCubesTuning,
      modelProps,
      waypoints: {
        get state() {
          return waypoints?.state() ?? null;
        },
        show: (seconds?: number, keys?: string[]) => waypoints?.show(seconds, keys) ?? false,
        hide: () => waypoints?.hide(),
        toggle: () => waypoints?.toggleHint(),
        views: () => waypoints?.views() ?? [],
        tuning: waypointTuning,
      },
      bosses,
      props,
      fracture,
      fractureTuning,
      dialogue,
      companion,
      companionTuning,
      skirtTuning,
      skirt: () => avatar.skirt.state(),
      enemySkinColors,
      progress,
      stations,
      tutorial,
      keybinds: {
        actions: KEYBIND_ACTIONS,
        active: () => ({ ...activeKeybinds() }),
        defaults: () => defaultKeybinds(),
      },
      screenshotMode: {
        state: () => screenshotMode,
        cycle: () => cycleScreenshotMode(),
        set: (mode: number) => {
          setScreenshotMode(mode);
          return screenshotMode;
        },
      },
      gates,
      stage,
      music: {
        get state() {
          return { game: gameMusic?.state() ?? null, menu: menuMusic?.state() ?? null };
        },
        game: gameMusic,
        menu: menuMusic,
        sync: syncGameMusic,
      },
      triggers,
      post,
      postTuning,
      backdropTuning,
      speedFx,
      hair,
      neonLook,
      toonLook,
      // Player death preview: __sandbox.death.play(pose, style) starts a death beat; .state() reports it.
      get cutscene() {
        return cutscene;
      },
      wakeCutsceneTuning,
      convCameraTuning,
      wakeLayout: () => readWakeLayout(world),
      // Special idle (idle-pose.ts): state readout, start now, or freeze at a routine time for screenshots.
      idle: {
        tuning: idleTuning,
        duration: IDLE_ROUTINE_DURATION,
        state: () => avatar.idleState(),
        start: () => (avatar.startIdle(), avatar.idleState()),
        preview: (t: number | null) => (avatar.previewIdle(t), avatar.idleState()),
        reset: () => (avatar.noteActivity(), avatar.idleState()),
      },
      teleportFx,
      death: {
        poses: DEATH_POSE_IDS,
        styles: DEATH_STYLE_IDS,
        play: (pose?: DeathPoseId, style?: DeathStyleId, reason = 'preview', quiet = false) => {
          const pick = previewChoice();
          startDeath(reason, pose ?? pick.pose, style ?? pick.style, quiet);
          return deathDirector!.state();
        },
        cancel: () => (respawn(), deathDirector!.state()),
        state: () => deathDirector!.state(),
        fx: () => deathFx.state(),
        enemyFx: () => enemyDeathFx.state(),
        styleFor: (cause?: DeathCause) => deathStyleForCause(cause),
      },
      setScripted: (i: Partial<Input> | null) => (scripted = i),
      throwBox,
      unusedDraws,
      runScript,
      screenshot,
      stats: () => ({ fps, physMs, backend, wasmMs, firstFrameMs, loadTimes: { ...loadTimes }, peakSpeed, ...playerState() }),
      bench,
      doors,
      movers,
      assets,
      zoneWarmer,
      compilePacer: compilePacerTuning,
      geometryPrebuild,
      playground: {
        open: () => enterPlayground(),
        exit: () => exitPlayground(),
        get active() {
          return playground;
        },
        get testing() {
          return playgroundTesting;
        },
        get ending() {
          return endingShown;
        },
      },
      get menu() {
        return menuScene;
      },
    },
  });
}

main().catch((e) => {
  hud.classList.add('error'); // shown even where the dev overlay is hidden
  hud.textContent = 'error: ' + (e?.stack ?? e);
  loadingStep('error: ' + (e?.message ?? e)); // the loading screen is still up
  console.error(e);
});
