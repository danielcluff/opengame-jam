// Garbage Collection arena junk: the fishbowl's mouth is clogged with a heap of the hub's purple data cubes
// (same shared panel/hologram cube materials and JUNK_PURPLES palette), ringed by loose cubes wedged around the
// bowl rim, while smaller cubes float and bob on the bowl's liquid surface around it.
//
// The heap has a broad flat cap level with the Disintegrator deck. An invisible walkable floor sits on top of the
// cap (a landing plateau over the pile plus a bridge to the deck) so the player can land on the cubes, walk across
// them and reach the firing console; the floor collider is removed with the heap — including as soon as the deck
// console starts the weapon cutscene, so the cubes can erupt.
//
// The heap is one merged static geometry group (one mesh per style/colour) with one static compound Box3D
// collider. It is not a combat target and cannot be destroyed by weapons: only the deck console's Disintegrator
// cutscene erupts and clears it (`eruptClog` / fallback `explodeClog`); shattering the bowl sets the
// `collector-bowl-broken` flag that reveals the basin and the boss encounter. Floaters are style-only (no collider)
// and launch away with the heap's flying debris when it breaks.
//
// The pile and floaters live under the arena ZoneRuntime root (so they follow zone visibility / portal views) and
// are rebuilt only when the arena zone instance changes or the bowl is restored for a new game / dev reset.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import {
  hologramDepthCopy, setGlow, setTint, sharedHoloCubeSurface, sharedPanelCubeSurface, type World, type ZoneRuntime,
} from '@game/engine';
import type { Flags } from './flags';
import {
  buildCubesSteps, halfHeightY, mulberry32, randomQuat, type BuiltCubes, type CubeSpec, type JunkStyle, JUNK_PURPLES,
} from './hub-junk';
import type { Combat, TargetProvider } from './combat/combat';
import { DISINTEGRATOR_FIRED_FLAG } from './model-props';

/** The arena zone the junk layer belongs to. */
export const ARENA_JUNK_ZONE = 'garbage-collector-arena';
/** Flag set when the fishbowl shatters (saved); also hides the junk layer and starts the basin encounter. */
export const ARENA_BOWL_BROKEN_FLAG = 'collector-bowl-broken';

/** Tuning for the arena clog heap, floaters and landing floor. */
export const arenaJunkTuning = {
  /** Floating cubes bobbing on the liquid ring around the heap. */
  floaters: 22,
  /** Ring radius (m) from the bowl axis for the floaters (the heap reaches out to ~58 m). */
  ringInner: 60,
  ringOuter: 71,
  sizeMin: 2.2,
  sizeMax: 4.4,
  /** Vertical bob (m) and angular rocking (rad) ranges, plus their speeds (rad/s). */
  bobAmpMin: 0.35,
  bobAmpMax: 1.0,
  bobSpeedMin: 0.55,
  bobSpeedMax: 1.25,
  swayAmpMin: 0.06,
  swayAmpMax: 0.18,
  swaySpeedMin: 0.45,
  swaySpeedMax: 0.95,
  /** Small horizontal drift (m) so the floaters don't bob on perfectly fixed spots. */
  driftMin: 0.15,
  driftMax: 0.5,
  /**
   * Broad top cap covering the whole area inside the outer ring (bowl, the inner gap ring and catwalk 3): its
   * top vertices sit just below the invisible landing floor, forming the walkable top of the pile.
   */
  capRadius: 126,
  capSpacing: 20,
  capSize: [16, 22] as [number, number],
  /** Lower fill around the bowl rim, through the inner ring gap between bowl and outer ring, and on the outer ring. */
  bowlRimCubes: 22,
  innerRingCubes: 42,
  outerRingCubes: 38,
  /** Lower the walkable heap crest (invisible floor and its cube cap) from the old level (m). */
  floorDrop: 1,
  /** Invisible landing floor on top of the cap: cube tops sit this far below the floor top (m). */
  floorGap: 0.18,
  floorRadius: 140,
  /**
   * Cutaway at the recess in the cubes toward the cannon and the deck's first mover pad (open catwalk from about
   * polar 140° to 147°, 0° = +X, 90° = +Z): the floor stops at cutFloorRadius over this sector, so you drop into
   * the recess onto catwalk 3's ring (128–140 m) instead of walking out over it into the void.
   */
  cutFloorRadius: 125.5,
  cutFromDeg: 139,
  cutToDeg: 148,
  floorThickness: 0.6,
  /**
   * Plug at catwalk 3's top in the recess: the cubes leave a hole down to the void between them and the ring's
   * inner edge (128 m). An invisible slab from plugFrom to plugTo m (inside the cubes to over the ring) covers it.
   */
  plugFromRadius: 116,
  plugToRadius: 130,
  plugFromDeg: 136,
  plugToDeg: 151,
  /** Invisible bridge from the heap top to the Disintegrator deck (m wide). */
  walkWidth: 12,
};

/**
 * Deterministic cube heap clogging the top of the arena: a broad tumbled cap across the bowl and outer ring,
 * lower fill in the inner ring / bowl rim / outer ring, and a small ring of loose cubes around the outer ring edge.
 * Every cube top stays at or below `floorY - floorGap`, so the invisible walk-on floor sits above all colliders.
 */
export function clogCubes(
  cx: number,
  cz: number,
  waterY: number,
  floorY = waterY + 30.975,
  rimY = waterY + 14,
  ringTop = waterY + 6.725,
  seed = 0xc10b0e,
): CubeSpec[] {
  const t = arenaJunkTuning;
  const rng = mulberry32(seed);
  const palette = JUNK_PURPLES;
  const cubes: CubeSpec[] = [];
  const addCube = (x: number, y: number, z: number, size: number, quat = randomQuat(rng)) => {
    cubes.push({
      style: rng() < 0.62 ? 'panels' : 'hologram',
      color: palette[Math.floor(rng() * palette.length)],
      size: [size, size, size],
      pos: [cx + x, y, cz + z],
      quat,
    });
  };
  const capTop = floorY - t.floorGap;

  // Broad tumbled cap: one hex-grid layer over the whole top footprint, each cube aligned top-to-cap.
  const rowsZ = Math.ceil(t.capRadius / (t.capSpacing * 0.866));
  const colsX = Math.ceil(t.capRadius / t.capSpacing);
  for (let iz = -rowsZ; iz <= rowsZ; iz++) {
    for (let ix = -colsX; ix <= colsX; ix++) {
      const x = (ix + (iz & 1) * 0.5) * t.capSpacing + (rng() - 0.5) * t.capSpacing * 0.28;
      const z = iz * t.capSpacing * 0.866 + (rng() - 0.5) * t.capSpacing * 0.28;
      if (Math.hypot(x, z) > t.capRadius) continue;
      const size = t.capSize[0] + rng() * (t.capSize[1] - t.capSize[0]);
      const quat = randomQuat(rng);
      const ext = halfHeightY(size, quat);
      addCube(x, capTop - ext, z, size, quat);
    }
  }

  // Inner ring fill: cubes bridging the gap between the bowl and the outer ring, tucked under the cap.
  for (let i = 0; i < t.innerRingCubes; i++) {
    const angle = (i / t.innerRingCubes) * Math.PI * 2 + (rng() - 0.5) * 0.24;
    const radius = 88 + rng() * 38;
    const size = 11 + rng() * 6;
    const quat = randomQuat(rng);
    const ext = halfHeightY(size, quat);
    const top = capTop - 0.6 - rng() * 7;
    addCube(Math.cos(angle) * radius, top - ext, Math.sin(angle) * radius, size, quat);
  }

  // Bowl rim fill: cubes piled around the bowl's lip and upper glass so the ball reads as buried.
  for (let i = 0; i < t.bowlRimCubes; i++) {
    const angle = (i / t.bowlRimCubes) * Math.PI * 2 + (rng() - 0.5) * 0.2;
    const radius = 80 + rng() * 12;
    const size = 8.5 + rng() * 4;
    const quat = randomQuat(rng);
    const ext = halfHeightY(size, quat);
    const top = capTop - 0.5 - rng() * 4;
    addCube(Math.cos(angle) * radius, top - ext, Math.sin(angle) * radius, size, quat);
  }

  // Outer ring fill: cubes resting on catwalk 3's top all the way around its perimeter, spilling off the edge.
  for (let i = 0; i < t.outerRingCubes; i++) {
    const angle = (i / t.outerRingCubes) * Math.PI * 2 + (rng() - 0.5) * 0.16;
    const radius = 129 + rng() * 5;
    const size = 8.5 + rng() * 3.5;
    const quat = randomQuat(rng);
    const ext = halfHeightY(size, quat);
    let cy = ringTop + 0.15 + ext;
    if (cy + ext > capTop - 0.3) cy = capTop - 0.3 - ext;
    addCube(Math.cos(angle) * radius, cy, Math.sin(angle) * radius, size, quat);
  }
  return cubes;
}

interface Floater {
  size: number;
  style: JunkStyle;
  color: number;
  /** Home spot on the liquid surface (world x, z). */
  x: number;
  z: number;
  /** Height of the cube centre above the water surface (half-submerged). */
  offsetY: number;
  bobAmp: number;
  bobSpeed: number;
  phase: number;
  swayAmp: number;
  swaySpeed: number;
  drift: number;
  baseQuat: THREE.Quaternion;
}

interface FlyingCube {
  style: JunkStyle;
  color: number;
  /** Edge length (the cubes are uniform boxes). */
  size: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  maxLife: number;
  /** Seconds until it launches (eruption: it sits in the heap until then). */
  wait?: number;
}

const UNIT_CUBE = new THREE.BoxGeometry(1, 1, 1);

interface CubeBatchBucket {
  mesh: THREE.InstancedMesh;
  used: number;
}

/**
 * Floaters and flying debris share up to six InstancedMeshes (2 styles × 3 colors) with a shared unit cube:
 * one draw call per style/color instead of one mesh + BoxGeometry per cube (~250 meshes used to be created and
 * drawn during the Disintegrator cutscene just to blow the heap apart).
 */
class CubeBatches {
  readonly group = new THREE.Group();
  private buckets = new Map<string, CubeBatchBucket>();
  private mat = new THREE.Matrix4();
  private scl = new THREE.Vector3();

  constructor(private capacity: number) {
    this.group.name = 'arena-junk-cubes';
  }

  begin() {
    for (const b of this.buckets.values()) b.used = 0;
  }

  add(style: JunkStyle, color: number, pos: THREE.Vector3, quat: THREE.Quaternion, scale: number) {
    const key = `${style}:${color}`;
    let b = this.buckets.get(key);
    if (!b) {
      let mesh: THREE.InstancedMesh;
      if (style === 'panels') mesh = setTint(new THREE.InstancedMesh(UNIT_CUBE, sharedPanelCubeSurface(), this.capacity), color) as THREE.InstancedMesh;
      else {
        mesh = setGlow(new THREE.InstancedMesh(UNIT_CUBE, sharedHoloCubeSurface(), this.capacity), color, 1.6) as THREE.InstancedMesh;
        mesh.renderOrder = 1; // after glass/stream surf ramps; hidden only by opaque geometry (opaqueVisibility)
        mesh.add(hologramDepthCopy());
      }
      mesh.name = `arena-junk-cubes:${style}:${color.toString(16)}`;
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false; // cubes fly all over the arena; the batch has no fixed bounds
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
      b = { mesh, used: 0 };
      this.buckets.set(key, b);
    }
    if (b.used >= this.capacity) return;
    this.mat.compose(pos, quat, this.scl.setScalar(scale));
    this.mat.toArray(b.mesh.instanceMatrix.array as Float32Array, b.used * 16);
    b.used++;
  }

  end() {
    for (const b of this.buckets.values()) {
      b.mesh.count = b.used;
      b.mesh.visible = b.used > 0;
      if (b.used) b.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.group.removeFromParent();
    for (const b of this.buckets.values()) b.mesh.dispose(); // instance buffers only (geometry/material shared)
    this.buckets.clear();
  }
}

interface WalkFloor {
  body: number;
  shapes: number[];
  floorY: number;
  radius: number;
  bridge: { start: [number, number]; end: [number, number]; width: number } | null;
}

const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpSway = new THREE.Quaternion();
const tmpEuler = new THREE.Euler();
export class ArenaJunk {
  private zone: ZoneRuntime | null = null;
  private clog: BuiltCubes | null = null;
  /** Stepped heap build (neighbour-zone load): drained in `update()` a few ms per frame. */
  private heapJob: Generator<void, BuiltCubes, void> | null = null;
  private pendingHeapCubes = 0;
  private walkFloor: WalkFloor | null = null;
  private batches: CubeBatches | null = null;
  private floaters: Floater[] = [];
  private flying: FlyingCube[] = [];
  private clock = 0;
  private waterY = 93.025;
  private floorY = 124;
  /** The cutscene already erupted this pile: don't rebuild it while the bowl is waiting to shatter (or after). */
  private cleared = false;
  /** The bowl was seen broken during this pile's lifetime, so a later flag reset (new game/dev) re-enables the pile. */
  private bowlSeenBroken = false;

  constructor(
    private physics: Physics,
    private world: World,
    private flags: Pick<Flags, 'has'>,
    combat: Pick<Combat, 'addTargets'>,
  ) {
    combat.addTargets(this.provider());
  }

  /** No combat targets: weapon damage never breaks the clog. Only the invisible floor is marked non-hit. */
  private provider(): TargetProvider {
    return {
      targets: () => [],
      shapeOwner: (shape) => (this.walkFloor?.shapes.includes(shape) ? 'dead' : null),
      hurt: () => null,
    };
  }

  /** Keep the arena clog and floaters in step with the loaded arena zone and the bowl flag. Call each tick. */
  sync() {
    const zone = this.world.zones.get(ARENA_JUNK_ZONE) ?? null;
    if (zone !== this.zone) {
      this.clear();
      this.zone = zone;
    }
    if (!this.zone) return;
    const broken = this.flags.has(ARENA_BOWL_BROKEN_FLAG);
    if (broken) {
      this.bowlSeenBroken = true;
      if (this.heapJob) this.discardHeapJob();
      if (this.clog) this.removeClog();
      this.removeWalkFloor();
      if (this.floaters.length) this.removeFloaters();
      return;
    }
    if (this.cleared) {
      // The bowl was restored (new game / dev reset) after a shatter: allow the pile to rebuild once.
      if (!this.bowlSeenBroken) return;
      this.cleared = false;
      this.bowlSeenBroken = false;
    }
    // Fired (saved) but the bowl hasn't broken yet (reload mid-shot): the fallback will finish it; don't rebuild.
    if (this.flags.has(DISINTEGRATOR_FIRED_FLAG)) return;
    if (this.heapJob && this.world.current?.id === ARENA_JUNK_ZONE) this.finishHeapJob();
    if (!this.clog && !this.heapJob) {
      // Read the bowl's liquid surface/rim, the catwalk ring and the Disintegrator deck top from the zone so the
      // heap, its landing floor and the bridge follow zone edits.
      const bowl = this.zone.entities.get('collector-glass')?.def;
      let cx = -4600;
      let cz = 0;
      let rimY = 107;
      if (bowl?.type === 'bowlShell') {
        cx = bowl.position[0];
        cz = bowl.position[2];
        this.waterY = bowl.position[1] + (bowl.liquidLevel ?? 92) + 0.025;
        rimY = bowl.position[1] + bowl.profile[bowl.profile.length - 1][1];
      } else {
        this.waterY = 93.025;
        rimY = this.waterY + 14;
      }
      let ringTop = this.waterY + (99.75 - 93.025);
      const catwalk = this.zone.entities.get('catwalk-3')?.def;
      if (catwalk?.type === 'cylinder') ringTop = catwalk.position[1] + catwalk.height / 2;
      const floorY = this.findFloorY(this.waterY + (124 - 93.025)) - arenaJunkTuning.floorDrop;
      this.floorY = floorY;
      const specs = clogCubes(cx, cz, this.waterY, floorY, rimY, ringTop);
      this.pendingHeapCubes = specs.length;
      const job = buildCubesSteps(specs, this.physics, this.zone.root, 'arena-junk-clog');
      // The invisible floor is tiny and needed immediately; the visible heap (physics shapes + merged cube
      // buffers + fat-line edges) builds synchronously only when the arena is already the current zone, and
      // otherwise a few milliseconds per rendered frame while it streams in as a neighbour.
      this.buildWalkFloor(cx, cz, floorY);
      if (this.world.current?.id === ARENA_JUNK_ZONE) {
        this.heapJob = job;
        this.finishHeapJob();
      } else {
        this.heapJob = job;
      }
      if (!this.batches) this.buildFloaters(cx, cz);
    }
  }

  /** Finish a stepped heap build now and publish it. */
  private finishHeapJob() {
    const job = this.heapJob;
    if (!job) return;
    this.heapJob = null;
    for (;;) {
      const r = job.next();
      if (r.done) {
        this.clog = r.value;
        this.pendingHeapCubes = 0;
        return;
      }
    }
  }

  /** Abandon a pending heap build, disposing whatever it produced. */
  private discardHeapJob() {
    if (!this.heapJob) return;
    this.finishHeapJob();
    this.removeClog();
  }

  /** The top of the main Disintegrator deck tiles (the invisible walk-on floor matches it). */
  private findFloorY(fallback: number) {
    let top = -Infinity;
    for (const { def } of this.zone!.entities.values()) {
      if (def.type !== 'prism' || def.group !== 'disintegrator-deck') continue;
      const y = def.position[1] + def.height / 2;
      if (y > top) top = y;
    }
    return Number.isFinite(top) ? top : fallback;
  }

  /** Centre of the main Disintegrator deck tiles (the bridge walks straight on to the platform). */
  private deckBridgeTarget(floorY: number): [number, number] | null {
    let sx = 0;
    let sz = 0;
    let n = 0;
    for (const { def } of this.zone!.entities.values()) {
      if (def.type !== 'prism' || def.group !== 'disintegrator-deck') continue;
      if (Math.abs(def.position[1] + def.height / 2 - floorY) > 0.15) continue;
      let tx = 0;
      let tz = 0;
      for (const [px, pz] of def.points) {
        tx += px;
        tz += pz;
      }
      sx += def.position[0] + tx / def.points.length;
      sz += def.position[2] + tz / def.points.length;
      n++;
    }
    if (!n) return null;
    // Straight line from the pile centre toward the deck; the far end overlaps the solid deck tiles.
    return [sx / n, sz / n];
  }

  /** Invisible walkable floor: a plateau over the whole heap top plus a bridge to the deck. */
  private buildWalkFloor(cx: number, cz: number, floorY: number) {
    const t = arenaJunkTuning;
    const zone = this.zone;
    if (!zone) return;
    const body = this.physics.createBody(BodyType.Static, { x: 0, y: 0, z: 0 });
    const shapes: number[] = [];
    // Core disc covers the plateau up to the cut radius. Every new hull is convex: the remaining outer ring is
    // split into angular trapezoids so the cutaway sector really stays open (a single notched hull would be
    // filled in by Box3D's convex hull).
    const seg = 48;
    const core: [number, number][] = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      core.push([cx + Math.cos(a) * t.cutFloorRadius, cz + Math.sin(a) * t.cutFloorRadius]);
    }
    const coreShape = this.addFloorPrism(body, core, floorY, t.floorThickness);
    if (coreShape >= 0) shapes.push(coreShape);
    const outerFrom = (t.cutToDeg * Math.PI) / 180;
    const outerSpan = (((t.cutFromDeg + 360 - t.cutToDeg) % 360) * Math.PI) / 180;
    const innerR = t.cutFloorRadius - 0.5; // overlap the core slightly so there is no seam between hulls
    if (outerSpan > 1e-3 && t.floorRadius > innerR + 0.01) {
      const chunks = Math.max(1, Math.ceil(outerSpan / (Math.PI / 8)));
      for (let i = 0; i < chunks; i++) {
        const a0 = outerFrom + (outerSpan * i) / chunks;
        const a1 = outerFrom + (outerSpan * (i + 1)) / chunks;
        const c0 = Math.cos(a0);
        const s0 = Math.sin(a0);
        const c1 = Math.cos(a1);
        const s1 = Math.sin(a1);
        const quad: [number, number][] = [
          [cx + c0 * innerR, cz + s0 * innerR],
          [cx + c0 * t.floorRadius, cz + s0 * t.floorRadius],
          [cx + c1 * t.floorRadius, cz + s1 * t.floorRadius],
          [cx + c1 * innerR, cz + s1 * innerR],
        ];
        const ringShape = this.addFloorPrism(body, quad, floorY, t.floorThickness);
        if (ringShape >= 0) shapes.push(ringShape);
      }
    }
    // Plug the hole between the heap and catwalk 3 in the recess (at the ring's top, inside the cubes elsewhere)
    const ring = zone.entities.get('catwalk-3')?.def;
    if (ring?.type === 'cylinder') {
      const top = ring.position[1] + ring.height / 2;
      const steps = 4;
      for (let i = 0; i < steps; i++) {
        const a0 = ((t.plugFromDeg + ((t.plugToDeg - t.plugFromDeg) * i) / steps) * Math.PI) / 180;
        const a1 = ((t.plugFromDeg + ((t.plugToDeg - t.plugFromDeg) * (i + 1)) / steps) * Math.PI) / 180;
        const quad: [number, number][] = [
          [cx + Math.cos(a0) * t.plugFromRadius, cz + Math.sin(a0) * t.plugFromRadius],
          [cx + Math.cos(a0) * t.plugToRadius, cz + Math.sin(a0) * t.plugToRadius],
          [cx + Math.cos(a1) * t.plugToRadius, cz + Math.sin(a1) * t.plugToRadius],
          [cx + Math.cos(a1) * t.plugFromRadius, cz + Math.sin(a1) * t.plugFromRadius],
        ];
        const plug = this.addFloorPrism(body, quad, top, t.floorThickness);
        if (plug >= 0) shapes.push(plug);
      }
    }
    let bridge: WalkFloor['bridge'] = null;
    const target = this.deckBridgeTarget(floorY);
    if (target) {
      const dx = target[0] - cx;
      const dz = target[1] - cz;
      const len = Math.hypot(dx, dz);
      if (len > 1) {
        const ux = dx / len;
        const uz = dz / len;
        // Start inside the plateau so there's no seam; end at the deck centre so it overlaps the solid tiles.
        const startD = Math.max(0, t.floorRadius - 8);
        const start: [number, number] = [cx + ux * startD, cz + uz * startD];
        const end: [number, number] = [target[0], target[1]];
        const hw = t.walkWidth / 2;
        const px = -uz * hw;
        const pz = ux * hw;
        const quad: [number, number][] = [
          [start[0] + px, start[1] + pz],
          [start[0] - px, start[1] - pz],
          [end[0] - px, end[1] - pz],
          [end[0] + px, end[1] + pz],
        ];
        const bridgeShape = this.addFloorPrism(body, quad, floorY, t.floorThickness);
        if (bridgeShape >= 0) shapes.push(bridgeShape);
        bridge = { start, end, width: t.walkWidth };
      }
    }
    this.walkFloor = { body, shapes, floorY, radius: t.floorRadius, bridge };
  }

  private addFloorPrism(body: number, poly: [number, number][], topY: number, thickness: number) {
    const pts: number[] = [];
    for (const [x, z] of poly) {
      pts.push(x, topY, z, x, topY - thickness, z);
    }
    return this.physics.addHull(body, new Float32Array(pts), { friction: 0.8 });
  }

  /** Remove the invisible walkable floor right now (the weapon cutscene triggers the pile's eruption). */
  dropWalkFloor() {
    this.removeWalkFloor();
  }

  private removeWalkFloor() {
    if (!this.walkFloor) return;
    this.physics.destroyBody(this.walkFloor.body);
    this.walkFloor = null;
  }

  private buildFloaters(cx: number, cz: number) {
    const t = arenaJunkTuning;
    const rng = mulberry32(0xf10a75);
    const palette = JUNK_PURPLES;
    for (let i = 0; i < t.floaters; i++) {
      const size = t.sizeMin + rng() * (t.sizeMax - t.sizeMin);
      const style: JunkStyle = rng() < 0.62 ? 'panels' : 'hologram';
      const color = palette[Math.floor(rng() * palette.length)];
      const angle = (i / t.floaters) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const radius = t.ringInner + rng() * (t.ringOuter - t.ringInner);
      const baseQuat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler((rng() - 0.5) * 0.4, rng() * Math.PI * 2, (rng() - 0.5) * 0.4, 'YXZ'),
      );
      this.floaters.push({
        size, style, color,
        x: cx + Math.cos(angle) * radius,
        z: cz + Math.sin(angle) * radius,
        offsetY: size * (0.05 + rng() * 0.1),
        bobAmp: t.bobAmpMin + rng() * (t.bobAmpMax - t.bobAmpMin),
        bobSpeed: t.bobSpeedMin + rng() * (t.bobSpeedMax - t.bobSpeedMin),
        phase: rng() * Math.PI * 2,
        swayAmp: t.swayAmpMin + rng() * (t.swayAmpMax - t.swayAmpMin),
        swaySpeed: t.swaySpeedMin + rng() * (t.swaySpeedMax - t.swaySpeedMin),
        drift: t.driftMin + rng() * (t.driftMax - t.driftMin),
        baseQuat,
      });
    }
    this.ensureBatches();
    this.update(0, false);
  }

  private ensureBatches() {
    if (this.batches) return this.batches;
    const zone = this.zone;
    if (!zone) return null;
    const cap = Math.max(8, (this.clog?.cubes.length ?? this.pendingHeapCubes) + arenaJunkTuning.floaters);
    this.batches = new CubeBatches(cap);
    zone.root.add(this.batches.group);
    return this.batches;
  }

  /** Pose a floater on the liquid surface at the current clock. */
  private poseFloater(f: Floater, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    const t = this.clock;
    const bob = Math.sin(t * f.bobSpeed + f.phase);
    const cross = Math.cos(t * f.bobSpeed * 0.72 + f.phase * 1.3);
    outPos.set(
      f.x + cross * f.drift,
      this.waterY + f.offsetY + bob * f.bobAmp,
      f.z + bob * f.drift * 0.55,
    );
    tmpEuler.set(
      Math.sin(t * f.swaySpeed + f.phase) * f.swayAmp,
      Math.sin(t * f.swaySpeed * 0.45 + f.phase * 2) * 0.18,
      Math.cos(t * f.swaySpeed * 0.8 + f.phase) * f.swayAmp,
      'YXZ',
    );
    tmpSway.setFromEuler(tmpEuler);
    outQuat.multiplyQuaternions(f.baseQuat, tmpSway);
  }

  /** Turn the standing heap into flying cube entries (no meshes/geometries are created here). */
  private heapEntries(): { style: JunkStyle; color: number; size: number; pos: THREE.Vector3; quat: THREE.Quaternion }[] {
    const list: { style: JunkStyle; color: number; size: number; pos: THREE.Vector3; quat: THREE.Quaternion }[] = [];
    for (const c of this.clog!.cubes) {
      list.push({
        style: c.style, color: c.color, size: c.size[0],
        pos: new THREE.Vector3(c.pos[0], c.pos[1], c.pos[2]),
        quat: new THREE.Quaternion(c.quat[0], c.quat[1], c.quat[2], c.quat[3]),
      });
    }
    if (this.floaters.length) {
      for (const f of this.floaters) {
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        this.poseFloater(f, pos, quat);
        list.push({ style: f.style, color: f.color, size: f.size, pos, quat });
      }
      this.floaters = [];
    }
    return list;
  }

  private launchEntries(
    from: THREE.Vector3,
    entries: { style: JunkStyle; color: number; size: number; pos: THREE.Vector3; quat: THREE.Quaternion }[],
    mode: { kind: 'explode' } | { kind: 'erupt'; duration: number },
  ) {
    const rng = mulberry32(mode.kind === 'explode' ? 0xa2e4a1 : 0xe2a7f1);
    if (mode.kind === 'erupt') {
      // Nearest the impact goes first; a little jitter so it reads as a rolling blast, not a sweep
      let reach = 1;
      for (const e of entries) reach = Math.max(reach, e.pos.distanceTo(from));
      for (const e of entries) {
        const out = new THREE.Vector3(e.pos.x - from.x, 0, e.pos.z - from.z);
        if (out.lengthSq() < 1e-4) out.set(rng() - 0.5, 0, rng() - 0.5);
        out.normalize();
        const k = e.pos.distanceTo(from) / reach;
        const light = 1 - Math.min(1, (e.size - 2.5) / 12) * 0.45; // small cubes fly faster
        this.flying.push({
          style: e.style, color: e.color, size: e.size, pos: e.pos, quat: e.quat,
          vel: new THREE.Vector3(
            out.x * (14 + rng() * 16) * light,
            (24 + rng() * 18) * light,
            out.z * (14 + rng() * 16) * light,
          ),
          spin: new THREE.Vector3((rng() - 0.5) * 7, (rng() - 0.5) * 7, (rng() - 0.5) * 7),
          life: 3.2 + rng() * 1.2,
          maxLife: 4.4,
          wait: Math.min(mode.duration, Math.max(0, k * mode.duration * 0.92 + (rng() - 0.5) * 0.35)),
        });
      }
      return;
    }
    for (const e of entries) {
      const rel = tmpPos.set(e.pos.x, e.pos.y, e.pos.z).sub(from);
      const flat = new THREE.Vector3(rel.x, 0, rel.z);
      if (flat.lengthSq() < 1e-4) {
        const a = rng() * Math.PI * 2;
        flat.set(Math.cos(a), 0, Math.sin(a));
      }
      flat.normalize();
      this.flying.push({
        style: e.style, color: e.color, size: e.size, pos: e.pos, quat: e.quat,
        vel: new THREE.Vector3(
          flat.x * (5 + rng() * 9) + (rng() - 0.5) * 5,
          4 + rng() * 8 + Math.max(0, rel.y) * 0.9,
          flat.z * (5 + rng() * 9) + (rng() - 0.5) * 5,
        ),
        spin: new THREE.Vector3((rng() - 0.5) * 6, (rng() - 0.5) * 6, (rng() - 0.5) * 6),
        life: 2.4 + rng() * 0.9,
        maxLife: 3.3,
      });
    }
  }

  /** Blow the clog apart: remove its static group/body, launch the cubes and floating objects as flying debris. */
  explodeClog(): THREE.Vector3 | null {
    this.finishHeapJob();
    const clog = this.clog;
    const zone = this.zone;
    if (!clog || !zone) return null;
    const center = new THREE.Vector3();
    const bounds = new THREE.Box3();
    for (const c of clog.cubes) bounds.expandByPoint(tmpPos.set(c.pos[0], c.pos[1], c.pos[2]));
    bounds.getCenter(center);
    this.cleared = true;
    this.ensureBatches(); // size batches from the standing heap before it's removed
    const entries = this.heapEntries();
    this.removeClog();
    this.launchEntries(center, entries, { kind: 'explode' });
    this.ensureBatches();
    this.update(0);
    return center;
  }

  /**
   * The Disintegrator beam erupts the heap: the static pile and its collider go at once, then its cubes (and the
   * floaters) launch one by one over `duration` s, nearest to `from` (the beam's impact) first, flying up and out
   * of the bowl. `onLaunch` fires per cube (effects). Returns the heap centre, null if there's no heap.
   */
  eruptClog(from: THREE.Vector3, duration: number, onLaunch?: (at: THREE.Vector3, size: number) => void): THREE.Vector3 | null {
    this.finishHeapJob();
    const clog = this.clog;
    const zone = this.zone;
    if (!clog || !zone) return null;
    const center = new THREE.Vector3();
    const bounds = new THREE.Box3();
    for (const c of clog.cubes) bounds.expandByPoint(tmpPos.set(c.pos[0], c.pos[1], c.pos[2]));
    bounds.getCenter(center);
    this.cleared = true;
    this.ensureBatches(); // size batches from the standing heap before it's removed
    const entries = this.heapEntries();
    this.removeClog();
    this.onLaunch = onLaunch;
    this.launchEntries(from, entries, { kind: 'erupt', duration });
    this.ensureBatches();
    this.update(0);
    return center;
  }

  private onLaunch?: (at: THREE.Vector3, size: number) => void;

  /** Rendered-frame debris/bobbing animation. `dt` = frame seconds (0 while paused). */
  update(dt: number, advanceBuild = true) {
    if (advanceBuild && this.heapJob) {
      const job = this.heapJob;
      const deadline = performance.now() + 2.5;
      for (;;) {
        const r = job.next();
        if (r.done) {
          this.clog = r.value;
          this.heapJob = null;
          this.pendingHeapCubes = 0;
          break;
        }
        if (performance.now() >= deadline) break;
      }
    }
    const d = Math.min(Math.max(0, dt), 0.08);
    this.clock += d;
    if (!this.floaters.length && !this.flying.length) {
      if (this.batches) {
        this.batches.begin();
        this.batches.end();
        this.removeBatches();
      }
      return;
    }
    const batches = this.ensureBatches();
    if (!batches) return;
    batches.begin();
    for (const f of this.floaters) {
      this.poseFloater(f, tmpPos, tmpQuat);
      batches.add(f.style, f.color, tmpPos, tmpQuat, f.size);
    }
    const zone = this.zone;
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const f = this.flying[i];
      if (f.wait !== undefined) {
        if (!zone) f.life = 0;
        else if ((f.wait -= d) > 0) {
          batches.add(f.style, f.color, f.pos, f.quat, f.size);
          continue;
        } else {
          f.wait = undefined;
          this.onLaunch?.(f.pos, f.size);
        }
      }
      f.life -= d;
      if (f.life <= 0 || !zone) {
        this.flying[i] = this.flying[this.flying.length - 1];
        this.flying.pop();
        continue;
      }
      f.vel.y -= 22 * d;
      f.pos.addScaledVector(f.vel, d);
      const a = f.spin.length() * d;
      if (a > 1e-6) f.quat.premultiply(tmpQuat.setFromAxisAngle(tmpPos.copy(f.spin).normalize(), a));
      const fadeStart = 1.1;
      const k = f.life < fadeStart ? Math.max(0.05, f.life / fadeStart) : 1;
      batches.add(f.style, f.color, f.pos, f.quat, f.size * k);
    }
    batches.end();
    if (!this.floaters.length && !this.flying.length) this.removeBatches();
  }

  /** Remove everything (new game / zone unload / resets). Rebuilds on the next active tick. */
  reset() {
    this.clear();
  }

  private clear() {
    this.flying = [];
    this.floaters = [];
    if (this.heapJob) this.finishHeapJob();
    if (this.clog) this.removeClog();
    this.removeWalkFloor();
    this.removeBatches();
    this.clock = 0;
    this.cleared = false;
    this.bowlSeenBroken = false;
    this.zone = null;
  }

  private removeClog() {
    if (!this.clog) return;
    const built = this.clog;
    this.clog = null;
    this.physics.destroyBody(built.body);
    built.group.removeFromParent();
    for (const g of built.geometries) g.dispose();
    for (const e of built.edgeLines) e.geometry.dispose();
    this.removeWalkFloor();
  }

  private removeBatches() {
    if (!this.batches) return;
    this.batches.dispose();
    this.batches = null;
  }

  private removeFloaters() {
    this.floaters = [];
    if (!this.flying.length) this.removeBatches();
  }

  state() {
    return {
      zone: this.zone?.id ?? null,
      clog: !!this.clog,
      cubes: this.clog?.cubes.length ?? 0,
      floaters: this.floaters.length,
      flying: this.flying.length,
      erupting: this.flying.filter((f) => f.wait !== undefined).length,
      floor: !!this.walkFloor,
      floorY: this.walkFloor?.floorY ?? this.floorY,
      floorShapes: this.walkFloor?.shapes.length ?? 0,
      bridge: this.walkFloor?.bridge ? this.walkFloor.bridge.end.map((v) => +v.toFixed(1)) : null,
      bowlBroken: this.flags.has(ARENA_BOWL_BROKEN_FLAG),
    };
  }
}
