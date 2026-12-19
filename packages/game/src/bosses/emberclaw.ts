// Emberclaw Leviathan: a giant crab with five breakable shell plates over a glowing meat layer, a weak-point
// glowing eye in its head (the model's own eye) and two invulnerable claws that shield it from the front.
//
// Parts (all shapes ride the boss's one kinematic body; coordinates below are boss-root local, already scaled):
//   core        HP pool of the creature (only the eye and flesh damage feed it). Not a shape.
//   shell1..5   walkable shell decks: each plate is a grid of sloped slab hulls following the top of its ShellN
//               mesh (so the player can stand and walk on the carapace), all mapped to that plate part. Each
//               plate has its own HP pool; breaking it hides its mesh, destroys every slab and exposes the
//               flesh sphere underneath. There is no separate convex shell collider: the slabs are the shell's
//               hitboxes too, so looking and standing on the shell always agree. Only heavy single hits
//               (> armorMinHit) hurt plates: light weapons bounce off the shell.
//   flesh1..5   soft tissue under each plate. Only targetable while that plate is broken; regular damage, or
//               double once every plate is gone (fleshBrokenMult). The player can stand on it, but it burns
//               them while they do (fleshBurn).
//   eye         critical spot on the crab's own glowing eye in the head: 2x damage from all weapons. Total
//               damage dealt through the eye is capped at eyeCapFraction of the core's max HP; once reached
//               the crab covers its eye with a claw (eyeCovered: no longer targetable, shots stop on it).
//               Doubles as the laser-beam origin (Part.local).
//   claw1..2    boxes over the pincers. Invulnerable blockers: shots stop on them with no damage.
//   body        torso sphere (not a part): blocks shots. A rider on any shape of this boss is carried with it
//               as it creeps and turns.
//
// Attacks: the boss never fires projectiles. It creeps toward the player and picks between:
//   beam   charge 0.9 s with light-gathering motes at the eye (no ground warning line), then the beam fires. If
//          the player is on the ground it starts right in front of the crab's feet and sweeps outward across the
//          floor to the arena edge; if the player is airborne it locks onto their position at fire time (no
//          tracking, so moving dodges it). The beam ends at geometry contact when it hits, otherwise runs far past
//          the visible arena; standing in the beam ticks damage.
//   swipe  when the player is within reach: telegraphed wind-up (alternating pincers), then a swipe across the
//          front on that claw's side — damage + knockback if the player is still in it.
// While the player stands on the crab it does neither: instead it spawns crawlers on the shell near them and an
// extra seahorse, and regular 10 s waves (crawlers + seahorses) scale with the HP phase (100-66, 66-33, 33-0).

import * as THREE from 'three/webgpu';
import { BOSS_CATEGORY, type BossSystem } from './bosses';
import { CreatureBoss, type BossPart } from './creature';
import { isCharacterOutline, type Entity } from '@game/engine';
import { NO_ENEMIES, closestSegmentSegment } from '../enemies/enemies';
import type { GLTF } from '../assets';
import type { ParticleEffect } from 'elate-particles/three';

type BossDef = Extract<Entity, { type: 'boss' }>;

export const emberclawTuning = {
  plates: 5,
  /** Center of the crab's own glowing eye in raw model units (X right, Y back, Z up, front = -Y) and the hit
   *  sphere radius around it; scaled by the model scale. The laser beam also starts from this point. */
  eyeRaw: [0, -0.315, 0.042] as [number, number, number],
  eyeRadiusRaw: 0.085,
  /** Damage multipliers on the core pool. The eye is the critical spot (2x) and at most eyeCapFraction of
   *  the core's max HP can be dealt through it before the crab covers its eye with a claw. Soft tissue under a
   *  broken plate takes regular damage, doubled once every plate is gone (fleshBrokenMult). */
  eyeMult: 2.0,
  fleshMult: 1.0,
  fleshBrokenMult: 2.0,
  eyeCapFraction: 1 / 3,
  /** Single hits at or below this (machine gun 10, shotgun pellets 15, plasma 20, flame ticks) bounce off the
   *  shell plates: only heavy hits (railgun, rockets, melee) break armor. Weak spots take any weapon. */
  armorMinHit: 20,
  attacks: {
    firstDelay: 2.4,
    delay: [3.5, 5.5] as [number, number],
    /** Chance to swipe (rather than fire the beam) when the player is inside swipe reach. */
    swipeChance: 0.55,
  },
  beam: {
    charge: 0.9, // eye-gather particle charge (no aiming warning line)
    sweep: 1.0, // grounded: ground contact travels from startDistance out to the arena edge
    hold: 0.9, // then lingers at the edge (airborne: beam stays on its fire-time locked point)
    /** Grounded sweep starts this far in front of the crab's feet (m). */
    startDistance: 14,
    /** If the beam doesn't hit geometry, draw it this far (m): past the arena and visible space. */
    maxLength: 5000,
    radius: 0.75, // damage radius around the beam line (m)
    tick: 0.25, // seconds between damage ticks while the player is in the beam
    damage: 10, // per tick
  },
  swipe: {
    telegraph: 1.1,
    active: 0.25,
    recover: 0.35,
    damage: 32,
    knockback: 14,
    up: 7,
    /** Swipe volume in boss-local horizontal space, × model scale: forward from 0.15 to `reach`; on the
     *  swiping claw's side from sideMin (past the centerline) to sideMax; only below maxHeight. */
    reach: 1.12,
    sideMin: -0.12,
    sideMax: 0.72,
    maxHeight: 0.55,
  },
  adds: {
    waveEvery: 10,
    /** Regular waves by fight phase (HP above 66% / 33% / 0%): crawlers + seahorses. */
    waves: [
      { crawlers: 2, seahorses: 1 },
      { crawlers: 4, seahorses: 2 },
      { crawlers: 8, seahorses: 3 },
    ],
    /** While the player stands on the shell: crawlers on the deck near them, plus an extra seahorse. */
    topCrawlersEvery: 2,
    topCrawlers: 2,
    topSeahorsesEvery: 5,
    topSeahorses: 1,
    /** Spawn ring radius around the boss (× model scale) for regular-wave crawlers and seahorses. */
    spawnRing: { crawlers: 0.6, seahorses: 0.9 },
  },
  /** Claw hit boxes in raw model units: X ranges of the two pincers, shared Y (front) and Z (height) ranges. */
  clawX: [[0.15, 0.61], [-0.61, -0.15]] as [number, number][],
  clawY: [-0.94, -0.42] as [number, number],
  clawZ: [-0.34, 0.07] as [number, number],
  /** Torso blocker sphere (raw model units). */
  torsoRaw: [0, 0.28, -0.02] as [number, number, number],
  torsoRadiusRaw: 0.3,
  /** Leg colliders: capsule segments [head x,y,z, tail x,y,z] in raw model units (from the rig's leg bones, rest
   *  pose) and the capsule radius. Colliders block the player; they are not standable (landing on one bounces). */
  legSegmentsRaw: [
    [0.422, 0.021, -0.053, 0.62, -0.199, -0.192], // Leg.1 upper L
    [0.62, -0.199, -0.192, 0.743, -0.345, -0.457], // Leg.1 lower L
    [0.404, 0.303, -0.054, 0.684, 0.147, -0.15], // Leg.2 upper L
    [0.684, 0.147, -0.15, 0.871, 0.193, -0.423], // Leg.2 lower L
    [0.405, 0.239, -0.107, 0.627, 0.355, -0.173], // Leg.3 upper L
    [0.627, 0.355, -0.173, 0.781, 0.454, -0.355], // Leg.3 lower L
    [0.435, 0.467, -0.085, 0.534, 0.627, -0.221], // Leg.4 upper L
    [0.534, 0.627, -0.221, 0.609, 0.76, -0.395], // Leg.4 lower L
    [-0.418, 0.024, -0.06, -0.624, -0.198, -0.19], // Leg.1 upper R
    [-0.624, -0.198, -0.19, -0.741, -0.344, -0.461], // Leg.1 lower R
    [-0.395, 0.312, -0.054, -0.687, 0.153, -0.148], // Leg.2 upper R
    [-0.687, 0.153, -0.148, -0.877, 0.193, -0.433], // Leg.2 lower R
    [-0.411, 0.4, -0.074, -0.628, 0.356, -0.173], // Leg.3 upper R
    [-0.628, 0.356, -0.173, -0.773, 0.449, -0.345], // Leg.3 lower R
    [-0.436, 0.479, -0.081, -0.536, 0.624, -0.218], // Leg.4 upper R
    [-0.536, 0.624, -0.218, -0.605, 0.755, -0.386], // Leg.4 lower R
  ] as [number, number, number, number, number, number][],
  legRadiusRaw: 0.055,
  /** Landing on a leg or pincer: bounce up and outward (m/s) away from the boss instead of standing on it. */
  limbBounce: { up: 8.5, out: 7.0 },
  fleshPulse: { base: 1.25, amp: 0.25, speed: 4.2 },
  /** Walkable shell deck: grid cell size, slab thickness and upward bias in raw model units (× model scale). */
  deckCellRaw: 0.06,
  deckThicknessRaw: 0.02,
  deckBiasRaw: 0.004,
  /** Standing on exposed flesh: damage per second applied in ticks of `tick` s. */
  fleshBurn: { dps: 30, tick: 0.4 },
  /** How fast the crab turns toward the player (rad/s) and how far from the player it holds (× model scale). */
  turnRate: 0.9,
  holdScale: 1.0,
};

/** Raw model space (X right, Y back, Z up) to boss-root local space (after glTF Y-up, scale, lift and the
 *  model's π yaw: local = (-x·s, z·s + lift, y·s)). */
export function emberRawToLocal(x: number, y: number, z: number, scale: number, lift: number) {
  return new THREE.Vector3(-x * scale, z * scale + lift, y * scale);
}

interface EmberPart extends BossPart {
  /** Plate index 0..4 on plate and flesh parts. */
  plate?: number;
  /** Shell meshes of this plate (a glTF multi-primitive mesh loads as a group with one skinned mesh per material). */
  meshes?: THREE.Mesh[];
  /** First shell material (the textured one, not ShellSeam) for the hit flash. */
  material?: THREE.MeshStandardMaterial;
  material0?: { emissive: THREE.Color; intensity: number };
  /** Every cloned material on the mesh (main + dark ShellSeam), for disposal. */
  materials?: THREE.Material[];
  size?: THREE.Vector3;
}

const FLASH = new THREE.Color(0xffe2b0);
const UP_Y = new THREE.Vector3(0, 1, 0);
/** Everything except the crab's own colliders (beam clipping rays). Computed lazily: BOSS_CATEGORY lives in
 *  bosses.ts, which imports this module (reading it at module top level would hit the import cycle's TDZ). */
const notBossMask = () => (0xffffffff ^ BOSS_CATEGORY) >>> 0;

export class EmberclawBoss extends CreatureBoss {
  declare parts: EmberPart[];
  private fleshMaterial?: THREE.MeshStandardMaterial;
  private fleshBase = emberclawTuning.fleshPulse.base;
  // Assigned by buildParts (called from the base constructor, before subclass field initializers would run).
  declare private torsoShape: number;
  declare private legShapes: number[];
  private burnT = 0;
  // ---- fight mechanics ----
  /** Core HP already taken through the eye (capped at maxHp * eyeCapFraction). */
  private eyeDamage = 0;
  private eyeCovered = false;
  private attackMode: 'idle' | 'beam' | 'swipe' = 'idle';
  private attackStage: 'charge' | 'fire' | 'windup' | 'swing' | 'recover' = 'charge';
  /** Seconds until the next attack starts. */
  private attackT = 2.4;
  private attackClock = 0;
  private swipeSide: 1 | -1 = 1;
  private swipeHit = false;
  private beamMode: 'ground' | 'air' = 'ground';
  private beamDir = new THREE.Vector3(1, 0, 0);
  private beamStartDist = 0;
  private beamEdgeDist = 0;
  private beamFloorY = 0;
  /** Airborne beam: player position locked at fire time (never tracks after the shot starts). */
  private beamAim = new THREE.Vector3();
  /** Light-gathering particle effect at the eye during the charge (follows the eye, released at fire). */
  private eyeChargeFx?: ParticleEffect;
  /** World-space end of the beam this tick (contact point, or far past the arena when it hits nothing). */
  private beamTip = new THREE.Vector3();
  private beamTickT = 0;
  private stopBeamSound?: () => void;
  private stopMeltSound?: () => void;
  private beamGroup = new THREE.Group();
  private beamOuter!: THREE.Mesh;
  private beamCore!: THREE.Mesh;
  private beamGeom!: THREE.CylinderGeometry;
  private waveT = 10;
  private topCrawlerT = 1.2;
  private topSeahorseT = 2.5;
  /** Counters for tests and tuning (BossSystem.state() → stats). */
  fightStats = { beams: 0, beamHits: 0, swipes: 0, swipeHits: 0, crawlers: 0, seahorses: 0, topCrawlers: 0, topSeahorses: 0 };

  constructor(id: string, def: BossDef, sys: BossSystem) {
    super(id, def, 'emberclawLeviathan', sys);
    // Beam visuals (world space, shown only while the beam attack runs): an additive glowing cylinder + core.
    this.beamGeom = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    const beamMat = (color: number, opacity: number) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.beamOuter = new THREE.Mesh(this.beamGeom, beamMat(0xffb347, 0.85));
    this.beamCore = new THREE.Mesh(this.beamGeom, beamMat(0xfff3d0, 1));
    for (const m of [this.beamOuter, this.beamCore]) {
      m.frustumCulled = false;
      m.visible = false;
      m.renderOrder = 5;
    }
    this.beamGroup.add(this.beamOuter, this.beamCore);
    this.beamGroup.visible = false;
    this.sys.scene.add(this.beamGroup);
  }

  protected override awake() {
    super.awake();
    this.sys.combat.sfx.playEmberWake(this.pos);
    const t = emberclawTuning;
    this.attackT = t.attacks.firstDelay;
    this.waveT = t.adds.waveEvery;
    this.topCrawlerT = 1.2;
    this.topSeahorseT = 2.5;
  }

  protected override buildParts() {
    const p = this.profile, stats = this.stats, t = emberclawTuning;
    const plateHp = Math.max(1, Math.round(stats.armor / t.plates));
    const parts: EmberPart[] = [];
    // parts[0] is the core HP pool (CreatureBoss.hp reads parts[0].hp)
    parts.push({ id: this.id + ':core', kind: 'core', hp: stats.hp, max: stats.hp, shape: -1, local: new THREE.Vector3(0, p.lift, 0), radius: p.radius, alive: true, flash: 0, corrupt: 0 });
    for (let i = 0; i < t.plates; i++) {
      parts.push({ id: `${this.id}:shell${i + 1}`, kind: 'plate', plate: i, hp: plateHp, max: plateHp, shape: -1, local: new THREE.Vector3(), radius: 0, alive: true, flash: 0, corrupt: 0 });
      parts.push({ id: `${this.id}:flesh${i + 1}`, kind: 'flesh', plate: i, hp: stats.hp, max: stats.hp, shape: -1, local: new THREE.Vector3(), radius: 0, alive: true, flash: 0, corrupt: 0 });
    }
    // Eye weak point (always hittable from the front)
    const eyeLocal = emberRawToLocal(t.eyeRaw[0], t.eyeRaw[1], t.eyeRaw[2], p.scale, p.lift);
    const eyeR = t.eyeRadiusRaw * p.scale;
    const eyeShape = this.sys.physics.addSphere(this.body, eyeR, { category: BOSS_CATEGORY, density: 0 }, eyeLocal);
    parts.push({ id: this.id + ':eye', kind: 'eye', hp: stats.hp, max: stats.hp, shape: eyeShape, local: eyeLocal, radius: eyeR, alive: true, flash: 0, corrupt: 0 });
    // Claws: invulnerable blockers in front of the body
    const [y0, y1] = t.clawY, [z0, z1] = t.clawZ;
    t.clawX.forEach(([x0, x1], i) => {
      const center = emberRawToLocal((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, p.scale, p.lift);
      const half = { x: Math.abs(x1 - x0) * 0.5 * p.scale, y: Math.abs(z1 - z0) * 0.5 * p.scale, z: Math.abs(y1 - y0) * 0.5 * p.scale };
      const shape = this.sys.physics.addBox(this.body, half, { category: BOSS_CATEGORY, density: 0 }, { p: center, q: { x: 0, y: 0, z: 0, w: 1 } });
      parts.push({ id: `${this.id}:claw${i + 1}`, kind: 'claw', hp: stats.hp, max: stats.hp, shape, local: center, radius: Math.max(half.x, half.z), alive: true, flash: 0, corrupt: 0 });
    });
    this.parts = parts;
    this.armor = plateHp * t.plates;
    // Torso blocker (invisible shape): stops shots
    const torso = emberRawToLocal(t.torsoRaw[0], t.torsoRaw[1], t.torsoRaw[2], p.scale, p.lift);
    this.torsoShape = this.sys.physics.addSphere(this.body, t.torsoRadiusRaw * p.scale, { category: BOSS_CATEGORY, density: 0 }, torso);
    // Legs: capsule per bone segment. Solid colliders for the player (no damage, not standable: see limbBounce).
    this.legShapes = [];
    const legRadius = t.legRadiusRaw * p.scale;
    for (const [ax, ay, az, bx, by, bz] of t.legSegmentsRaw) {
      const c1 = emberRawToLocal(ax, ay, az, p.scale, p.lift);
      const c2 = emberRawToLocal(bx, by, bz, p.scale, p.lift);
      const shape = this.sys.physics.addCapsule(this.body, { c1, c2, radius: legRadius }, { category: BOSS_CATEGORY, density: 0 });
      if (shape >= 0) this.legShapes.push(shape);
    }
  }

  /** A leg capsule or a pincer box: the player collides with it but can't stand on it (landing bounces off). */
  private isLimbShape(shape: number) {
    if (shape < 0) return false;
    if (this.legShapes.includes(shape)) return true;
    return this.parts.some((p) => p.kind === 'claw' && p.alive && p.shape === shape);
  }

  private limbBounce() {
    const player = this.sys.player;
    const feet = player.position, v = player.velocity;
    const t = emberclawTuning.limbBounce;
    let ox = feet.x - this.pos.x, oz = feet.z - this.pos.z;
    const len = Math.hypot(ox, oz);
    if (len < 1e-3) {
      ox = 0;
      oz = 1;
    } else {
      ox /= len;
      oz /= len;
    }
    // Kick up and away from the boss (so you slide off the nearest outer edge); keep a little of the motion
    // you came in with.
    v.x = v.x * 0.35 + ox * t.out;
    v.z = v.z * 0.35 + oz * t.out;
    v.y = Math.max(v.y, 0) + t.up;
    player.state = 'air';
    player.groundShape = -1;
  }

  /** Every mesh of plate `i` (excluding its outline hulls). */
  private shellMeshes(model: THREE.Group, i: number): THREE.Mesh[] {
    const node = model.getObjectByName('Shell' + (i + 1));
    const out: THREE.Mesh[] = [];
    node?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !isCharacterOutline(m)) out.push(m);
    });
    return out;
  }

  /** Per-plate material clones (so one plate can flash alone) and the pulsing flesh material. Before warm-up. */
  protected override prepareModel(model: THREE.Group, _gltf: GLTF) {
    for (let i = 0; i < emberclawTuning.plates; i++) {
      const plate = this.plate(i);
      if (!plate) continue;
      // ShellN carries two materials: the shell texture and the dark ShellSeam band (a glTF mesh with two
      // primitives loads as a group holding one skinned mesh per material). Clone everything so one plate can
      // flash on its own; only the textured shell material flashes.
      for (const mesh of this.shellMeshes(model, i)) {
        const src = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean) as THREE.MeshStandardMaterial[];
        const cloned = src.map((m) => m.clone() as THREE.MeshStandardMaterial);
        mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
        for (let k = 0; k < cloned.length; k++) {
          if (!plate.material && src[k].name !== 'ShellSeam') {
            plate.material = cloned[k];
            plate.material0 = { emissive: cloned[k].emissive.clone(), intensity: cloned[k].emissiveIntensity };
          }
        }
        (plate.meshes ??= []).push(mesh);
        (plate.materials ??= []).push(...cloned);
      }
    }
    const flesh = model.getObjectByName('Flesh') as THREE.Mesh | undefined;
    if (flesh) {
      const src = (Array.isArray(flesh.material) ? flesh.material[0] : flesh.material) as THREE.MeshStandardMaterial;
      const mat = src.clone() as THREE.MeshStandardMaterial;
      flesh.material = mat;
      mat.emissive.setHex(0xffffff);
      mat.emissiveIntensity = this.fleshBase;
      this.fleshMaterial = mat;
    }
  }

  /** Build the walkable shell deck (and hitboxes) of every plate and the flesh sphere under it. */
  protected override setupModel(model: THREE.Group, _gltf: GLTF) {
    const rootInv = this.root.matrixWorld.clone().invert();
    const rel = new THREE.Matrix4();
    const v = new THREE.Vector3();
    for (let i = 0; i < emberclawTuning.plates; i++) {
      const meshes = this.shellMeshes(model, i);
      const plate = this.plate(i), flesh = this.fleshOf(i);
      if (!meshes.length || !plate || !flesh) continue;
      const pts: number[] = [];
      const box = new THREE.Box3();
      for (const mesh of meshes) {
        rel.multiplyMatrices(rootInv, mesh.matrixWorld);
        const pos = mesh.geometry.getAttribute('position');
        for (let k = 0; k < pos.count; k++) {
          v.fromBufferAttribute(pos, k).applyMatrix4(rel);
          pts.push(v.x, v.y, v.z);
          box.expandByPoint(v);
        }
      }
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      plate.local.copy(center);
      plate.radius = Math.max(size.x, size.z) * 0.5;
      plate.size = size;
      plate.meshes ??= meshes;
      const deck = this.buildDeck(pts);
      if (deck.length) {
        plate.shape = deck[0];
        plate.shapes = deck.slice(1);
      } else {
        // Fallback for a degenerate plate: one flat box at the top of its bounds
        const shape = this.sys.physics.addBox(this.body, { x: size.x / 2, y: Math.max(0.2, size.y * 0.06), z: size.z / 2 }, { category: BOSS_CATEGORY, density: 0 }, { p: { x: center.x, y: box.max.y - size.y * 0.06, z: center.z }, q: { x: 0, y: 0, z: 0, w: 1 } });
        plate.shape = shape;
      }
      // Flesh weak point: a sphere tucked under the middle of this plate, revealed when the plate breaks
      flesh.local.set(center.x, center.y - size.y * 0.12, center.z);
      flesh.radius = Math.max(this.profile.scale * 0.12, Math.min(size.x, size.z) * 0.4);
    }
  }

  /**
   * Walkable deck for one shell plate, from its vertices (root-local xyz). A grid over the plate's XZ bounds
   * (cell = deckCellRaw × scale) gives each grid node a height: the mean of the plate vertices within 0.8 cells
   * of it (smooth, follows the roof without copying ridges). Every cell whose four corners all have vertices
   * becomes a slab hull with its top at the four corner heights and its bottom deckThickness below the lowest
   * corner. Neighbouring cells share corner heights, so the top is continuous and slopes with the shell; the
   * player walks on it directly. Returns the slab shape handles (empty if the plate is too small).
   */
  private buildDeck(pts: number[]): number[] {
    const t = emberclawTuning, s = this.profile.scale;
    const cell = t.deckCellRaw * s;
    const thickness = t.deckThicknessRaw * s;
    const bias = t.deckBiasRaw * s;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < pts.length; k += 3) {
      if (pts[k] < minX) minX = pts[k];
      if (pts[k] > maxX) maxX = pts[k];
      if (pts[k + 2] < minZ) minZ = pts[k + 2];
      if (pts[k + 2] > maxZ) maxZ = pts[k + 2];
    }
    const nx = Math.max(1, Math.ceil((maxX - minX) / cell));
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    const cx = (maxX - minX) / nx, cz = (maxZ - minZ) / nz;
    const r = Math.max(cx, cz) * 0.8, r2 = r * r;
    const nodes: (number | null)[] = new Array((nx + 1) * (nz + 1)).fill(null);
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x0 = minX + i * cx, z0 = minZ + j * cz;
        let sum = 0, cnt = 0;
        for (let k = 0; k < pts.length; k += 3) {
          const dx = pts[k] - x0, dz = pts[k + 2] - z0;
          if (dx * dx + dz * dz <= r2) {
            sum += pts[k + 1];
            cnt++;
          }
        }
        nodes[j * (nx + 1) + i] = cnt >= 6 ? sum / cnt : null;
      }
    }
    const shapes: number[] = [];
    const hull = new Float32Array(24);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = nodes[j * (nx + 1) + i], b = nodes[j * (nx + 1) + i + 1], c = nodes[(j + 1) * (nx + 1) + i + 1], d = nodes[(j + 1) * (nx + 1) + i];
        if (a === null || b === null || c === null || d === null) continue;
        const x0 = minX + i * cx, x1 = x0 + cx, z0 = minZ + j * cz, z1 = z0 + cz;
        const bottom = Math.min(a, b, c, d) - thickness;
        hull.set([x0, a + bias, z0, x1, b + bias, z0, x1, c + bias, z1, x0, d + bias, z1, x0, bottom, z0, x1, bottom, z0, x1, bottom, z1, x0, bottom, z1]);
        const shape = this.sys.physics.addHull(this.body, hull, { category: BOSS_CATEGORY, density: 0 });
        if (shape >= 0) shapes.push(shape);
      }
    }
    return shapes;
  }

  override targetable(p: BossPart) {
    if (!p.alive || this.phase === 'defeated') return false;
    if (p.kind === 'flesh') {
      const plate = this.plate((p as EmberPart).plate ?? 0);
      return !!plate && !plate.alive;
    }
    if (p.kind === 'eye') return !this.eyeCovered;
    return p.kind === 'plate';
  }

  /** Every shell plate is gone (the soft tissue under them then takes double damage). */
  get shellBroken() {
    return this.parts.every((p) => p.kind !== 'plate' || !p.alive);
  }

  /** 1: HP above 66%, 2: above 33%, 3: at or below 33%. */
  get fightPhase() {
    return this.phase === 'phase3' ? 3 : this.phase === 'phase2' ? 2 : 1;
  }

  override hudSuffix() {
    return this.eyeCovered ? ' · EYE COVERED' : this.shellBroken ? ' · SHELL BROKEN' : '';
  }

  override extraState() {
    return {
      eyeCovered: this.eyeCovered,
      eyeDamage: Math.round(this.eyeDamage),
      shellBroken: this.shellBroken,
      attack: this.attackMode === 'idle' ? 'idle' : `${this.attackMode}:${this.attackStage}`,
      fight: { ...this.fightStats },
    };
  }

  private updatePhase() {
    if (this.phase === 'dormant' || this.phase === 'defeated') return;
    const f = this.parts[0].hp / Math.max(1, this.parts[0].max);
    const next: 'phase1' | 'phase2' | 'phase3' = f > 2 / 3 ? 'phase1' : f > 1 / 3 ? 'phase2' : 'phase3';
    if (this.phase !== next) {
      this.phase = next;
      if (next !== 'phase1') this.sys.combat.hud.message(next === 'phase2' ? 'EMBERCLAW ENRAGED' : 'EMBERCLAW CRITICAL');
    }
  }

  private isShellShape(shape: number) {
    if (shape < 0) return false;
    for (const p of this.parts) if (p.kind === 'plate' && p.alive && (p.shape === shape || p.shapes?.includes(shape))) return true;
    return false;
  }

  /** The eye has taken its full third of the core pool: a claw comes up over it (no longer targetable). */
  private coverEye() {
    if (this.eyeCovered) return;
    this.eyeCovered = true;
    const at = this.partWorld(this.eye);
    this.sys.combat.hud.message('EYE COVERED — BREAK THE SHELL');
    this.sys.combat.sfx.play('heavy', at);
  }

  private plate(i: number) {
    return this.parts.find((p) => p.kind === 'plate' && p.plate === i);
  }

  private fleshOf(i: number) {
    return this.parts.find((p) => p.kind === 'flesh' && p.plate === i);
  }

  private get eye() {
    return this.parts.find((p) => p.kind === 'eye')!;
  }

  /** True if `shape` is any live collider of this boss (shell deck, flesh, eye, claw, torso). */
  private ownsShape(shape: number) {
    if (shape < 0) return false;
    if (shape === this.torsoShape) return true;
    for (const p of this.parts) {
      if (!p.alive) continue;
      if (p.shape === shape || p.shapes?.includes(shape)) return true;
    }
    return false;
  }

  override tick(dt: number) {
    if (this.phase === 'defeated' || !this.mixer) return;
    this.time += dt;
    if (this.phase === 'dormant') this.awake();
    const t = emberclawTuning;
    const player = this.sys.player;
    const feet = player.position;
    const x0 = this.pos.x, z0 = this.pos.z, yaw0 = this.root.rotation.y;
    // The ground the player is standing on this tick (set by Player.tick just before BossSystem.tick).
    // A rider on any of the boss's shapes is carried along with its move and turn below.
    const riding = this.ownsShape(player.groundShape);
    const onShell = this.isShellShape(player.groundShape);
    const dx = feet.x - this.pos.x, dz = feet.z - this.pos.z;
    const dist = Math.hypot(dx, dz);

    // A player standing on the crab is safe from its attacks: any wind-up is cancelled and it holds still.
    if (riding && this.attackMode !== 'idle') this.endAttack();

    if (this.attackMode === 'idle') {
      // Turn toward the player (smoothly) and creep closer while farther than the hold distance.
      if (!riding && dist > 0.01) {
        const want = Math.atan2(-dx, -dz);
        const diff = Math.atan2(Math.sin(want - this.root.rotation.y), Math.cos(want - this.root.rotation.y));
        this.root.rotation.y += THREE.MathUtils.clamp(diff, -t.turnRate * dt, t.turnRate * dt);
      }
      const hold = t.holdScale * this.profile.scale;
      if (!riding && dist > hold) {
        const step = Math.min(this.sys.profile(this.def.boss).speed * dt, dist - hold);
        this.pos.x += (dx / dist) * step;
        this.pos.z += (dz / dist) * step;
        const limit = this.def.arenaRadius;
        if (limit !== undefined) {
          const [ax, , az] = this.def.position;
          const ox = this.pos.x - ax, oz = this.pos.z - az;
          const len = Math.hypot(ox, oz);
          if (len > limit) {
            this.pos.x = ax + (ox / len) * limit;
            this.pos.z = az + (oz / len) * limit;
          }
        }
      }
      if (!riding) {
        this.attackT -= dt;
        if (this.attackT <= 0) this.chooseAttack(dist);
      }
    } else {
      this.stepAttack(dt);
    }
    this.sync();

    // Carry a rider: rotate its offset around the boss center by the yaw change, then translate.
    const dyaw = this.root.rotation.y - yaw0;
    const mx = this.pos.x - x0, mz = this.pos.z - z0;
    if (riding && (mx !== 0 || mz !== 0 || dyaw !== 0)) {
      const rx = feet.x - x0, rz = feet.z - z0;
      const c = Math.cos(dyaw), s = Math.sin(dyaw);
      feet.x = this.pos.x + rx * c + rz * s;
      feet.z = this.pos.z - rx * s + rz * c;
    }
    // Landing on a leg or a pincer doesn't let you stand there: bounce up and outward off it instead.
    if (this.isLimbShape(player.groundShape)) this.limbBounce();

    this.updatePhase();
    this.updateAdds(dt, onShell);
    this.play(this.attackMode !== 'idle' ? 'Attack' : 'Idle');
    this.burnTick(dt);
    this.updateBeam();
  }

  // ---------------------------------------------------------------------------------------------
  // Attacks: beam (eye laser) and claw swipe

  private chooseAttack(dist: number) {
    const t = emberclawTuning;
    const reach = t.swipe.reach * this.profile.scale;
    if (dist <= reach + 4 && Math.random() < t.attacks.swipeChance) this.startSwipe();
    else this.startBeam();
  }

  /** Where the charge motes gather: just in front of the boss's eye. */
  private eyeChargePoint() {
    const eye = this.partWorld(this.eye);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.root.quaternion);
    return eye.addScaledVector(fwd, 1.5);
  }

  /** Stop spawning charge motes; the live ones fade out on their own. */
  private stopEyeCharge() {
    if (!this.eyeChargeFx) return;
    this.eyeChargeFx.stop();
    this.eyeChargeFx.autoRelease = true;
    this.eyeChargeFx = undefined;
  }

  /** Stop the beam loops and hide the beam meshes. */
  private clearBeam() {
    this.stopEyeCharge();
    this.stopBeamSound?.();
    this.stopBeamSound = undefined;
    this.stopMeltSound?.();
    this.stopMeltSound = undefined;
    this.beamGroup.visible = false;
  }

  private endAttack() {
    this.clearBeam();
    this.attackMode = 'idle';
    this.attackStage = 'charge';
    this.attackClock = 0;
    const [min, max] = emberclawTuning.attacks.delay;
    this.attackT = min + Math.random() * (max - min);
  }

  private startBeam() {
    this.attackMode = 'beam';
    this.attackStage = 'charge';
    this.attackClock = 0;
    this.beamTickT = 0;
    this.beamGroup.visible = false; // no aiming warning line: the eye-gather particles telegraph the shot
    const at = this.eyeChargePoint();
    const fx = this.sys.combat.particles?.spawn('ember-eye-charge', { position: at, autoRelease: false });
    if (fx && !fx.rejected) {
      fx.setTransform(at);
      this.eyeChargeFx = fx;
    }
    const eye = this.partWorld(this.eye);
    this.sys.combat.sfx.play('zap', eye);
    this.fightStats.beams++;
  }

  /** Distance from the boss along (dx,dz) to the end of the floor at floorY (the arena edge). */
  private findArenaEdgeDist(dx: number, dz: number, floorY: number, startDist: number) {
    const mask = (notBossMask() & NO_ENEMIES) >>> 0;
    let last = startDist;
    for (let d = startDist; d <= 240; d += 2) {
      const x = this.pos.x + dx * d, z = this.pos.z + dz * d;
      const hit = this.sys.physics.raycast({ x, y: floorY + 5, z }, { x: 0, y: -12, z: 0 }, mask);
      if (!hit || Math.abs(hit.point.y - floorY) > 2.4) break;
      last = d;
    }
    return Math.max(startDist + 10, last);
  }

  /** Start the fired beam: ground sweep out to the arena edge for a grounded player, locked aim if airborne. */
  private beginBeamFire() {
    const b = emberclawTuning.beam;
    this.attackStage = 'fire';
    this.attackClock = 0;
    this.beamTickT = 0;
    this.stopEyeCharge();
    const player = this.sys.player;
    const p = player.position;
    const mask = (notBossMask() & NO_ENEMIES) >>> 0;
    const groundHit = this.sys.physics.raycast({ x: this.pos.x, y: this.pos.y + 12, z: this.pos.z }, { x: 0, y: -40, z: 0 }, mask);
    const floorY = groundHit ? groundHit.point.y : p.y;
    const grounded = player.state !== 'air' && Math.abs(p.y - floorY) <= 3.5;
    this.beamMode = grounded ? 'ground' : 'air';
    this.beamFloorY = floorY;
    if (grounded) {
      let dx = p.x - this.pos.x, dz = p.z - this.pos.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.5) {
        dx /= len;
        dz /= len;
      } else {
        dx = -Math.sin(this.root.rotation.y);
        dz = -Math.cos(this.root.rotation.y);
      }
      this.beamDir.set(dx, 0, dz);
      this.beamStartDist = b.startDistance;
      this.beamEdgeDist = this.findArenaEdgeDist(dx, dz, floorY, b.startDistance);
    } else {
      // Lock the airborne target at fire time; it does not track, so moving dodges the beam.
      this.beamAim.set(p.x, p.y + 0.9, p.z);
    }
    this.updateBeamFireAim();
    const eye = this.partWorld(this.eye);
    this.stopBeamSound = this.sys.combat.sfx.playEmberBeam(eye);
    this.stopMeltSound = this.sys.combat.sfx.playEmberMelt(this.beamTip.clone());
  }

  /**
   * Aim this tick's fired beam: ground mode sweeps the floor contact from in front of the crab's feet out to the
   * arena edge; air mode stays on the player's fire-time locked point (no tracking). The beam always runs to its
   * geometry contact when it hits, otherwise out to maxLength so it never ends visibly in mid-air.
   */
  private updateBeamFireAim() {
    const b = emberclawTuning.beam;
    const eye = this.partWorld(this.eye);
    let ax: number, ay: number, az: number;
    if (this.beamMode === 'air') {
      ax = this.beamAim.x;
      ay = this.beamAim.y;
      az = this.beamAim.z;
    } else {
      const k = Math.min(1, this.attackClock / b.sweep);
      const e = k * k * (3 - 2 * k);
      const dist = THREE.MathUtils.lerp(this.beamStartDist, this.beamEdgeDist, e);
      ax = this.pos.x + this.beamDir.x * dist;
      ay = this.beamFloorY;
      az = this.pos.z + this.beamDir.z * dist;
    }
    const dir = new THREE.Vector3(ax - eye.x, ay - eye.y, az - eye.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, -1, 0);
    else dir.normalize();
    const maxLen = b.maxLength;
    const hit = this.sys.physics.raycast(eye, dir.clone().multiplyScalar(maxLen), notBossMask());
    if (hit) this.beamTip.copy(eye).addScaledVector(dir, hit.fraction * maxLen);
    else this.beamTip.copy(eye).addScaledVector(dir, maxLen);
  }

  private startSwipe() {
    this.attackMode = 'swipe';
    this.attackStage = 'windup';
    this.attackClock = 0;
    this.swipeSide = -this.swipeSide as 1 | -1; // alternate pincers
    this.swipeHit = false;
    this.fightStats.swipes++;
    this.beamGroup.visible = false;
  }

  private stepAttack(dt: number) {
    const t = emberclawTuning;
    this.attackClock += dt;
    if (this.attackMode === 'beam') {
      const b = t.beam;
      const eye = this.partWorld(this.eye);
      if (this.attackStage === 'charge') {
        this.eyeChargeFx?.setTransform(this.eyeChargePoint());
        if (this.attackClock >= b.charge) this.beginBeamFire();
        return;
      }
      this.updateBeamFireAim();
      // Damage ticks: the player's capsule against the beam segment from the eye to its tip.
      this.beamTickT -= dt;
      const p = this.sys.player.position;
      const onBeam = new THREE.Vector3(), onPlayer = new THREE.Vector3();
      closestSegmentSegment(eye, this.beamTip, new THREE.Vector3(p.x, p.y + 0.35, p.z), new THREE.Vector3(p.x, p.y + 1.5, p.z), onBeam, onPlayer);
      if (onBeam.distanceTo(onPlayer) <= b.radius + 0.35 && this.beamTickT <= 0) {
        this.beamTickT = b.tick;
        this.fightStats.beamHits++;
        this.sys.combat.damagePlayer(b.damage, false, 'cut down by the Emberclaw beam', onPlayer.clone());
      }
      if (this.attackClock >= b.sweep + b.hold) this.endAttack();
    } else if (this.attackMode === 'swipe') {
      const s = t.swipe;
      if (this.attackStage === 'windup') {
        // The crab holds still and does NOT track during the wind-up: the swipe lands on the front volume
        // where it was facing, so stepping past the centerline to the other side (or backing out of reach)
        // during the telegraph dodges it.
        if (this.attackClock >= s.telegraph) {
          this.attackStage = 'swing';
          this.attackClock = 0;
          this.swipeHit = false;
          this.sys.combat.sfx.play('heavy', this.pos);
        }
      } else if (this.attackStage === 'swing') {
        if (!this.swipeHit && this.swipeTouchesPlayer()) {
          this.swipeHit = true;
          this.fightStats.swipeHits++;
          this.swipeHitPlayer();
        }
        if (this.attackClock >= s.active) {
          this.attackStage = 'recover';
          this.attackClock = 0;
        }
      } else if (this.attackStage === 'recover') {
        if (this.attackClock >= s.recover) this.endAttack();
      }
    }
  }

  /** Is the player in the swiping claw's hit volume (boss-local forward/side box on that claw's side)? */
  private swipeTouchesPlayer() {
    const t = emberclawTuning.swipe, s = this.profile.scale;
    const p = this.sys.player.position;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    const yaw = this.root.rotation.y;
    const fwd = -dx * Math.sin(yaw) - dz * Math.cos(yaw); // forward distance (local -Z)
    const lat = dx * Math.cos(yaw) - dz * Math.sin(yaw); // lateral distance (local +X)
    if (fwd < 0.15 * s || fwd > t.reach * s) return false;
    if (p.y - this.pos.y > t.maxHeight * s) return false; // up on the shell/surfing above the swipe
    const side = lat * this.swipeSide;
    return side >= t.sideMin * s && side <= t.sideMax * s;
  }

  private swipeHitPlayer() {
    const t = emberclawTuning.swipe;
    const player = this.sys.player;
    const p = player.position, v = player.velocity;
    let ox = p.x - this.pos.x, oz = p.z - this.pos.z;
    const len = Math.hypot(ox, oz) || 1;
    ox /= len;
    oz /= len;
    v.x += ox * t.knockback;
    v.z += oz * t.knockback;
    v.y = Math.max(v.y, t.up);
    const at = new THREE.Vector3(p.x, p.y + 0.8, p.z);
    this.sys.combat.damagePlayer(t.damage, false, "crushed by the Emberclaw's claw", at);
    this.sys.combat.vfx.burst(at, 1.5, 0xffb060, 0.3);
  }

  /** Point the beam meshes from the eye to this tick's beam tip (only while firing; the charge uses eye particles). */
  private updateBeam() {
    if (this.attackMode !== 'beam' || this.attackStage !== 'fire') {
      this.beamGroup.visible = false;
      return;
    }
    const eye = this.partWorld(this.eye);
    const tip = this.beamTip;
    const len = Math.max(0.05, eye.distanceTo(tip));
    const dir = tip.clone().sub(eye).divideScalar(len);
    const mid = eye.clone().addScaledVector(dir, len * 0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(UP_Y, dir);
    const r = emberclawTuning.beam.radius * 0.8;
    const outer = this.beamOuter, core = this.beamCore;
    outer.visible = true;
    outer.position.copy(mid);
    outer.quaternion.copy(q);
    outer.scale.set(r, len, r);
    (outer.material as THREE.MeshBasicMaterial).opacity = 0.85;
    core.visible = true;
    core.position.copy(mid);
    core.quaternion.copy(q);
    core.scale.set(r * 0.45, len, r * 0.45);
    this.beamGroup.visible = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Adds: regular waves scale with the HP phase; standing on the shell brings crawlers + a seahorse

  private updateAdds(dt: number, onShell: boolean) {
    const t = emberclawTuning.adds;
    if (onShell) {
      this.topCrawlerT -= dt;
      if (this.topCrawlerT <= 0) {
        this.topCrawlerT = t.topCrawlersEvery;
        this.spawnTopCrawlers(t.topCrawlers);
      }
      this.topSeahorseT -= dt;
      if (this.topSeahorseT <= 0) {
        this.topSeahorseT = t.topSeahorsesEvery;
        this.spawnSeahorses(t.topSeahorses);
        this.fightStats.topSeahorses += t.topSeahorses;
      }
      return;
    }
    this.waveT -= dt;
    if (this.waveT <= 0) {
      this.waveT = t.waveEvery;
      const w = t.waves[Math.min(t.waves.length - 1, this.fightPhase - 1)];
      this.spawnCrawlers(w.crawlers);
      this.spawnSeahorses(w.seahorses);
    }
  }

  private spawnCrawlers(count: number) {
    if (count <= 0) return;
    const at = new THREE.Vector3(this.pos.x, this.pos.y, this.pos.z);
    this.sys.enemies.spawn('crawler', at, count, emberclawTuning.adds.spawnRing.crawlers * this.profile.scale);
    this.fightStats.crawlers += count;
  }

  private spawnSeahorses(count: number) {
    if (count <= 0) return;
    const at = new THREE.Vector3(this.pos.x, this.pos.y, this.pos.z);
    this.sys.enemies.spawn('seahorse', at, count, emberclawTuning.adds.spawnRing.seahorses * this.profile.scale);
    this.fightStats.seahorses += count;
  }

  /** Crawlers on the shell deck around the player, a few metres away on walkable slabs. */
  private spawnTopCrawlers(count: number) {
    const feet = this.sys.player.position;
    for (let n = 0; n < count; n++) {
      for (let tries = 0; tries < 10; tries++) {
        const a = Math.random() * Math.PI * 2;
        const r = 6 + Math.random() * 6;
        const x = feet.x + Math.cos(a) * r, z = feet.z + Math.sin(a) * r;
        const hit = this.sys.physics.raycast({ x, y: feet.y + 20, z }, { x: 0, y: -28, z: 0 }, NO_ENEMIES);
        if (!hit || !this.isShellShape(hit.shape)) continue;
        if (Math.abs(hit.point.y - feet.y) > 5) continue; // stay on the player's plate, not another one far below
        this.sys.enemies.spawn('crawler', new THREE.Vector3(x, hit.point.y, z), 1, 0, null, { exact: true });
        this.fightStats.topCrawlers++;
        break;
      }
    }
  }

  /** Standing on exposed flesh hurts: damage in ticks while the player's ground shape is an exposed flesh sphere. */
  private burnTick(dt: number) {
    this.burnT = Math.max(0, this.burnT - dt);
    const player = this.sys.player;
    const g = player.groundShape;
    if (g < 0) return;
    const flesh = this.parts.find((p) => p.kind === 'flesh' && p.shape === g);
    if (!flesh || !this.targetable(flesh) || this.burnT > 0) return;
    const t = emberclawTuning.fleshBurn;
    this.burnT = t.tick;
    const at = new THREE.Vector3(player.position.x, player.position.y + 0.2, player.position.z);
    this.sys.combat.damagePlayer(t.dps * t.tick, false, "boiled in the Emberclaw's exposed flesh", at);
    this.sys.combat.vfx.burst(at, 1.0, 0xff7a3a, 0.25);
  }

  override hurt(id: string, amount: number, dot = false, feedback = !dot) {
    if (this.phase === 'dormant' || this.phase === 'defeated') return null;
    const part = this.parts.find((p) => p.id === id);
    if (!part || !part.alive || !this.targetable(part)) return null;
    const t = emberclawTuning;
    const core = this.parts[0];
    if (part.kind === 'plate') {
      // Light single hits (<= armorMinHit) bounce off the shell: only heavy weapons break armor.
      if (amount <= t.armorMinHit) return null;
      const dealt = Math.min(amount, part.hp);
      part.hp -= amount;
      if (feedback) {
        part.flash = 0.08;
        if (dealt > 0) this.bloodHit(part, 0.9);
      }
      this.armor = this.parts.reduce((sum, p) => sum + (p.kind === 'plate' ? Math.max(0, p.hp) : 0), 0);
      if (part.hp > 0) return { dealt, killed: false };
      part.hp = 0;
      part.alive = false;
      this.breakPlate(part);
      return { dealt, killed: true };
    }
    if (part.kind === 'eye') {
      // Critical spot: double damage from every weapon, capped at eyeCapFraction of the core pool. Once the
      // cap is reached the crab covers its eye with a claw.
      const cap = core.max * t.eyeCapFraction;
      const room = cap - this.eyeDamage;
      if (room <= 1e-6) {
        this.coverEye();
        return null;
      }
      const dealt = Math.min(amount * t.eyeMult, room, core.hp);
      core.hp -= dealt;
      this.eyeDamage += dealt;
      if (feedback) {
        part.flash = 0.08;
        core.flash = 0.12;
        if (dealt > 0) this.bloodHit(part, 1.4);
      }
      if (dot) part.corrupt = Math.max(part.corrupt ?? 0, 3);
      if (this.eyeDamage >= cap - 1e-6) this.coverEye();
      if (core.hp <= 0) {
        core.hp = 0;
        this.defeat();
        return { dealt, killed: true };
      }
      this.updatePhase();
      return { dealt, killed: false };
    }
    if (part.kind === 'flesh') {
      // Soft tissue: regular weapon damage; double once every shell plate is gone.
      const mult = this.shellBroken ? t.fleshBrokenMult : t.fleshMult;
      const dmg = amount * mult;
      const dealt = Math.min(dmg, core.hp);
      core.hp -= dmg;
      if (feedback) {
        part.flash = 0.08;
        core.flash = 0.12;
        if (dealt > 0) this.bloodHit(part, 1.5);
      }
      if (dot) part.corrupt = Math.max(part.corrupt ?? 0, 3);
      if (core.hp <= 0) {
        core.hp = 0;
        this.defeat();
        return { dealt, killed: true };
      }
      this.updatePhase();
      return { dealt, killed: false };
    }
    return null;
  }

  /** Purple ichor splash from a part's near surface toward the player (Emberclaw blood). */
  private bloodHit(part: BossPart, scale: number) {
    const p = this.partWorld(part);
    const feet = this.sys.player.position;
    const dir = new THREE.Vector3(feet.x - p.x, feet.y + 0.9 - p.y, feet.z - p.z);
    const len = dir.length();
    if (len > 0.01) p.addScaledVector(dir.divideScalar(len), Math.min(part.radius * 0.8, len * 0.8));
    this.sys.combat.blood.splash(p, scale);
  }

  private breakPlate(plate: EmberPart) {
    const physics = this.sys.physics;
    if (plate.shape >= 0) {
      physics.destroyShape(plate.shape);
      plate.shape = -1;
    }
    for (const s of plate.shapes ?? []) physics.destroyShape(s);
    plate.shapes = [];
    for (const m of plate.meshes ?? []) m.visible = false;
    const flesh = this.fleshOf(plate.plate ?? 0);
    if (flesh && flesh.shape < 0) {
      flesh.shape = physics.addSphere(this.body, flesh.radius, { category: BOSS_CATEGORY, density: 0 }, flesh.local);
    }
    const world = this.partWorld(plate);
    const size = plate.size ?? new THREE.Vector3(2, 1, 2);
    const q = this.root.quaternion.clone();
    const outward = world.clone().sub(this.pos).setY(0);
    if (outward.lengthSq() < 1e-6) outward.set(0, 0, 1);
    outward.normalize();
    for (let k = 0; k < 2; k++) {
      const at = world.clone().addScaledVector(outward, (k - 0.5) * size.z * 0.25).add(new THREE.Vector3(0, (k - 0.5) * size.y * 0.3, 0));
      const chunk = new THREE.Vector3(size.x * 0.32, size.y * 0.16, size.z * 0.32);
      this.sys.spawnDebris(at, q, chunk, outward.clone().multiplyScalar(7 + k * 3).setY(8 + k * 4), 0xff8a4a);
    }
    this.sys.combat.vfx.burst(world, Math.max(2.5, plate.radius * 0.5), 0xff8a4a, 0.45);
    // No separate armor-crack effect: the weapon impact does the talking, and the boss cries out in pain
    // with the approved shell-break take (slate-batch ember.armor idea 1 take A).
    this.sys.combat.sfx.playEmberArmor(world);
    this.sys.combat.blood.death(world, 1.1);
    if (this.shellBroken) {
      this.sys.combat.hud.message('SHELL DESTROYED — SOFT TISSUE ×2');
    } else {
      this.sys.combat.hud.message('SHELL PLATE BROKEN');
    }
  }

  private defeat() {
    this.phase = 'defeated';
    this.endAttack();
    const at = this.partWorld(this.parts[0]);
    this.sys.combat.vfx.burst(at, this.profile.radius * 4, 0xff7a3a, 0.8);
    this.sys.combat.sfx.playEmberDefeat(at);
    this.sys.combat.blood.death(at, 3, { rain: true });
    this.sys.combat.hud.message('EMBERCLAW LEVIATHAN DOWN');
    this.dispose();
    this.sys.onDefeated?.(this.id);
  }

  override dispose() {
    if (this.disposed) return;
    this.clearBeam();
    this.beamGroup.removeFromParent();
    this.beamGeom?.dispose();
    (this.beamOuter?.material as THREE.Material | undefined)?.dispose();
    (this.beamCore?.material as THREE.Material | undefined)?.dispose();
    for (const p of this.parts) for (const m of p.materials ?? [p.material]) m?.dispose();
    this.fleshMaterial?.dispose();
    super.dispose();
  }

  override render(dt: number) {
    super.render(dt);
    if (this.fleshMaterial) {
      const f = emberclawTuning.fleshPulse;
      this.fleshMaterial.emissiveIntensity = this.fleshBase + f.amp * Math.sin(this.time * f.speed);
    }
    for (const p of this.parts) {
      p.flash = Math.max(0, (p.flash ?? 0) - dt);
      p.corrupt = Math.max(0, (p.corrupt ?? 0) - dt);
      if (p.kind === 'plate' && p.material && p.material0) {
        const hit = (p.flash ?? 0) > 0;
        p.material.emissive.copy(hit ? FLASH : p.material0.emissive);
        p.material.emissiveIntensity = hit ? p.material0.intensity + 2.5 : p.material0.intensity;
      }
    }
  }
}
