// Emberclaw Leviathan: a giant crab with five breakable shell plates over a glowing meat layer, a weak-point
// glowing eye in its head (the model's own eye) and two invulnerable claws that shield it from the front.
//
// Parts (all shapes ride the boss's one kinematic body; coordinates below are boss-root local, already scaled):
//   core        HP pool of the creature (the flesh / eye damage feeds it). Not a shape.
//   shell1..5   walkable shell decks: each plate is a grid of sloped slab hulls following the top of its ShellN
//               mesh (so the player can stand and walk on the carapace), all mapped to that plate part. Each
//               plate has its own HP pool; breaking it hides its mesh, destroys every slab and exposes the
//               flesh sphere underneath. There is no separate convex shell collider: the slabs are the shell's
//               hitboxes too, so looking and standing on the shell always agree.
//   flesh1..5   weak sphere under each plate. Only targetable while that plate is broken; 1.5x damage. The
//               player can stand on it, but it burns them while they do (fleshBurn).
//   eye         weak sphere on the crab's own glowing eye in the head; always targetable; 1.25x damage.
//               Doubles as the laser-beam origin (Part.local).
//   claw1..2    boxes over the pincers. Invulnerable blockers: shots stop on them with no damage.
//   body        torso sphere (not a part): blocks shots. A rider on any shape of this boss is carried with it
//               as it creeps and turns.
//
// The attack set for the full fight (claw slams, sweeping laser, shell slams at 66/33/0%, escalating adds) is
// built on top of these parts; this file currently creeps toward the player and spits bolts from the eye.

import * as THREE from 'three/webgpu';
import { BOSS_CATEGORY, type BossSystem } from './bosses';
import { CreatureBoss, type BossPart } from './creature';
import { isCharacterOutline, type Entity } from '@game/engine';
import type { GLTF } from '../assets';

type BossDef = Extract<Entity, { type: 'boss' }>;

export const emberclawTuning = {
  plates: 5,
  /** Center of the crab's own glowing eye in raw model units (X right, Y back, Z up, front = -Y) and the hit
   *  sphere radius around it; scaled by the model scale. The laser beam also starts from this point. */
  eyeRaw: [0, -0.315, 0.042] as [number, number, number],
  eyeRadiusRaw: 0.085,
  /** Damage multipliers on the core pool. */
  eyeMult: 1.25,
  fleshMult: 1.5,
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

export class EmberclawBoss extends CreatureBoss {
  declare parts: EmberPart[];
  private fleshMaterial?: THREE.MeshStandardMaterial;
  private fleshBase = emberclawTuning.fleshPulse.base;
  // Assigned by buildParts (called from the base constructor, before subclass field initializers would run).
  declare private torsoShape: number;
  declare private legShapes: number[];
  private burnT = 0;

  constructor(id: string, def: BossDef, sys: BossSystem) {
    super(id, def, 'emberclawLeviathan', sys);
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
    return p.kind === 'plate' || p.kind === 'eye';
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

    // Turn toward the player (smoothly), creep closer while farther than the hold distance, spit bolts.
    // Attack set still the shared skeleton for now.
    const dx = feet.x - this.pos.x, dz = feet.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    // A player standing on the crab doesn't make it spin to face them (it turns only when they're off it).
    if (!riding && dist > 0.01) {
      const want = Math.atan2(-dx, -dz);
      const diff = Math.atan2(Math.sin(want - this.root.rotation.y), Math.cos(want - this.root.rotation.y));
      this.root.rotation.y += THREE.MathUtils.clamp(diff, -t.turnRate * dt, t.turnRate * dt);
    }
    const hold = t.holdScale * this.profile.scale;
    if (dist > hold) {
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

    this.cooldown -= dt;
    this.attacking -= dt;
    if (this.cooldown <= 0 && !riding) {
      const eye = this.eye;
      const origin = this.partWorld(eye);
      const aim = new THREE.Vector3(feet.x, feet.y + 0.9, feet.z).sub(origin).normalize();
      this.sys.enemies.fireBolt(origin.addScaledVector(aim, eye.radius + 0.4), aim.multiplyScalar(18), this.profile.color);
      const [min, max] = this.sys.profile(this.def.boss).cooldown ?? [3, 3];
      this.cooldown = min + Math.random() * (max - min);
      this.attacking = 1.25;
    }
    this.play(this.attacking > 0 ? 'Attack' : 'Idle');

    this.burnTick(dt);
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

  override hurt(id: string, amount: number, dot = false) {
    if (this.phase !== 'phase1' && this.phase !== 'phase2') return null;
    const part = this.parts.find((p) => p.id === id);
    if (!part || !part.alive || !this.targetable(part)) return null;
    if (part.kind === 'plate') {
      const dealt = Math.min(amount, part.hp);
      part.hp -= amount;
      if (!dot) part.flash = 0.08;
      this.armor = this.parts.reduce((sum, p) => sum + (p.kind === 'plate' ? Math.max(0, p.hp) : 0), 0);
      if (part.hp > 0) return { dealt, killed: false };
      part.hp = 0;
      part.alive = false;
      this.breakPlate(part);
      return { dealt, killed: true };
    }
    if (part.kind === 'eye' || part.kind === 'flesh') {
      const mult = part.kind === 'eye' ? emberclawTuning.eyeMult : emberclawTuning.fleshMult;
      const core = this.parts[0];
      const dmg = amount * mult;
      const dealt = Math.min(dmg, core.hp);
      core.hp -= dmg;
      if (!dot) {
        part.flash = 0.08;
        core.flash = 0.12;
      } else {
        part.corrupt = Math.max(part.corrupt ?? 0, 3);
      }
      if (core.hp <= 0) {
        core.hp = 0;
        this.defeat();
        return { dealt, killed: true };
      }
      return { dealt, killed: false };
    }
    return null;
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
    this.sys.combat.sfx.play('explode', world);
    const allGone = this.parts.every((p) => p.kind !== 'plate' || !p.alive);
    if (allGone) {
      this.phase = 'phase2';
      this.sys.combat.hud.message('SHELL BROKEN — HIT THE FLESH');
    } else {
      this.sys.combat.hud.message('SHELL PLATE BROKEN');
    }
  }

  private defeat() {
    this.phase = 'defeated';
    const at = this.partWorld(this.parts[0]);
    this.sys.combat.vfx.burst(at, this.profile.radius * 4, 0xff7a3a, 0.8);
    this.sys.combat.sfx.play('explode', at);
    this.sys.combat.hud.message('EMBERCLAW LEVIATHAN DOWN');
    this.dispose();
    this.sys.onDefeated?.(this.id);
  }

  override dispose() {
    if (this.disposed) return;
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
