// Physics props: zone crates (dynamicBox entities) and boxes spawned at runtime.
//
// - Mass = volume × density (Box3D computes the same from the shape). Water is density 1, so props
//   lighter than that float.
// - Health from mass: 400 HP for a 1 m crate at density 1, scaling with mass^(2/3) (bigger and denser
//   = tankier). Weapons damage them quietly (no numbers, bars or hit markers); at 0 HP they break apart
//   into short-lived debris.
// - The player pushes props by walking into them: a capped force toward the player's wish speed, so one
//   or two crates slide, and a stack (friction from the weight on top) doesn't move.
// - Buoyancy: each box is split into 8 octants; each submerged octant gets an upward force for the water
//   it displaces, at its own center (so boxes right themselves), and drag while in water.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import { PROP_CATEGORY, PROP_SURFACE, hologramDepthCopy, setGlow, setTint, sharedEdgeMaterial, sharedHoloCubeSurface, sharedNeonSurface, sharedPanelCubeSurface, type World } from '@game/engine';
import type { CombatTarget, Combat, TargetProvider } from './combat/combat';
import type { Player } from './pmove';
import { DEBRIS_CATEGORY } from './enemies/enemies';

export const propTuning = {
  /** HP of a 1 m³ prop at density 1; scales with mass^(2/3). */
  baseHp: 400,
  /** Most force the player can push with (N). A 1 kg crate needs ~15 N to slide (gravity 25, friction 0.6). */
  pushForce: 40,
  /** Water density (props lighter than this float). */
  waterDensity: 1,
  /** Damping while in water (linear, angular). */
  waterDrag: [1.5, 2] as [number, number],
  /** Density of boxes spawned with the right mouse button (floats). */
  spawnDensity: 0.5,
  /** Seconds broken-prop debris lasts. */
  debrisLife: 4,
};


export function propMaxHp(mass: number) {
  return Math.round(propTuning.baseHp * Math.pow(Math.max(mass, 1e-3), 2 / 3));
}

interface Prop {
  id: string;
  body: number;
  shape: number;
  /** Full size (m). */
  size: THREE.Vector3;
  mass: number;
  hp: number;
  maxHp: number;
  color: number;
  style: 'grid' | 'panels' | 'hologram';
  /** Zone entity key, or null for runtime boxes. */
  entityKey: string | null;
  mesh: THREE.Mesh | null;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  wet: boolean;
}

interface Debris {
  body: number;
  mesh: THREE.Mesh;
  life: number;
}

// Box and edge geometry shared per size and never disposed: disposing the last user of a render pipeline
// releases it, and the next box would compile it again (hitch).
const boxCache = new Map<string, THREE.BoxGeometry>();
const edgeCache = new Map<string, THREE.EdgesGeometry>();
function boxFor(x: number, y: number, z: number) {
  const key = `${x},${y},${z}`;
  let g = boxCache.get(key);
  if (!g) boxCache.set(key, (g = new THREE.BoxGeometry(x, y, z)));
  return g;
}
function edgesFor(geo: THREE.BoxGeometry, key: string) {
  let e = edgeCache.get(key);
  if (!e) edgeCache.set(key, (e = new THREE.EdgesGeometry(geo)));
  return e;
}

export class PropSystem {
  private props = new Map<string, Prop>();
  private byShape = new Map<number, Prop>();
  private debris: Debris[] = [];
  private reader?: ReturnType<Physics['createTransformReader']>;
  private readerIds: string[] = [];
  private debrisReader?: ReturnType<Physics['createTransformReader']>;
  private nextId = 1;
  stats = { broken: 0, pushes: 0 };

  constructor(
    private physics: Physics,
    private world: World,
    private player: Player,
    private combat: Combat,
    private scene: THREE.Scene,
    private gravity: () => number,
  ) {
    combat.addTargets(this.provider());
  }

  // ---------------------------------------------------------------------------------------------
  // Spawning

  /** A box at runtime (right mouse button). Defaults: 1 m, floating density, orange. */
  spawnBox(p: THREE.Vector3Like, v: THREE.Vector3Like, o: { size?: number; density?: number; color?: number } = {}) {
    const size = o.size ?? 1;
    const density = o.density ?? propTuning.spawnDensity;
    const color = o.color ?? 0xff8800;
    const body = this.physics.createBody(BodyType.Dynamic, { x: p.x, y: p.y, z: p.z });
    const shape = this.physics.addBox(body, { x: size / 2, y: size / 2, z: size / 2 }, { density, category: PROP_CATEGORY });
    this.physics.setLinearVelocity(body, { x: v.x, y: v.y, z: v.z });
    const geo = boxFor(size, size, size);
    const mesh = setTint(new THREE.Mesh(geo, sharedNeonSurface(PROP_SURFACE)), color) as THREE.Mesh;
    mesh.add(setTint(new THREE.LineSegments(edgesFor(geo, `${size}`), sharedEdgeMaterial()), color));
    mesh.position.set(p.x, p.y, p.z);
    this.scene.add(mesh);
    const mass = this.physics.getMass(body);
    const id = `box-${this.nextId++}`;
    const prop: Prop = {
      id, body, shape, size: new THREE.Vector3(size, size, size), mass, hp: propMaxHp(mass), maxHp: propMaxHp(mass), color, style: 'grid',
      entityKey: null, mesh, pos: new THREE.Vector3(p.x, p.y, p.z), quat: new THREE.Quaternion(), wet: false,
    };
    this.add(prop);
    return id;
  }

  /** Remove runtime boxes and debris; bring broken crates back (player death). */
  reset() {
    for (const p of [...this.props.values()]) if (!p.entityKey) this.removeProp(p, true);
    for (const d of this.debris) this.disposeDebris(d);
    this.debris = [];
    this.rebuildDebrisReader();
    this.world.restoreBroken();
  }

  private add(p: Prop) {
    this.props.set(p.id, p);
    this.byShape.set(p.shape, p);
    this.readerIds = [];
  }

  private removeProp(p: Prop, destroyBody: boolean) {
    this.props.delete(p.id);
    this.byShape.delete(p.shape);
    if (destroyBody) this.physics.destroyBody(p.body);
    p.mesh?.removeFromParent(); // geometry is shared per size (boxFor)
    this.readerIds = [];
  }

  /** Track zone crates: new ones, rebuilt ones (editor, restore) and ones that went away. */
  private syncZoneCrates() {
    const seen = new Set<string>();
    for (const inst of this.world.entitiesOf('dynamicBox')) {
      if (inst.def.type !== 'dynamicBox' || inst.def.fixed || inst.broken || inst.body === undefined) continue;
      seen.add(inst.key);
      const cur = this.props.get(inst.key);
      if (cur && cur.body === inst.body) continue;
      if (cur) this.removeProp(cur, false);
      const mass = this.physics.getMass(inst.body);
      const [sx, sy, sz] = inst.def.size;
      const color = typeof inst.def.color === 'number' ? inst.def.color : parseInt(inst.def.color.slice(1), 16);
      this.add({
        id: inst.key, body: inst.body, shape: inst.shapes[0], size: new THREE.Vector3(sx, sy, sz), mass,
        hp: propMaxHp(mass), maxHp: propMaxHp(mass), color, style: inst.def.style ?? 'grid', entityKey: inst.key, mesh: null,
        pos: new THREE.Vector3(...inst.def.position), quat: inst.object.quaternion.clone(), wet: false,
      });
    }
    for (const p of [...this.props.values()]) if (p.entityKey && !seen.has(p.id)) this.removeProp(p, false);
  }

  // ---------------------------------------------------------------------------------------------
  // Tick

  /** After the player moves, before physics steps. */
  tick(dt: number) {
    this.syncZoneCrates();
    this.readTransforms();
    this.push(dt);
    this.buoyancy();
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.disposeDebris(d);
        this.debris.splice(i, 1);
        this.rebuildDebrisReader();
      }
    }
  }

  private readTransforms() {
    const ids = [...this.props.keys()];
    if (ids.join('|') !== this.readerIds.join('|')) {
      this.reader?.dispose();
      this.readerIds = ids;
      this.reader = ids.length ? this.physics.createTransformReader(ids.map((id) => this.props.get(id)!.body)) : undefined;
    }
    if (!this.reader) return;
    const xf = this.reader.read();
    this.readerIds.forEach((id, i) => {
      const p = this.props.get(id)!;
      p.pos.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
      p.quat.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
    });
  }

  /** Walking into a prop pushes it toward the player's wish velocity, with a capped force. */
  private push(dt: number) {
    const wish = this.player.wishVelocity;
    const done = new Set<Prop>();
    for (const pl of this.player.touches) {
      const prop = this.byShape.get(pl.shape);
      if (!prop || done.has(prop)) continue;
      if (pl.normal.y > 0.7) continue; // standing on it
      const hl = Math.hypot(pl.normal.x, pl.normal.z);
      if (hl < 0.3) continue;
      const dir = { x: -pl.normal.x / hl, y: 0, z: -pl.normal.z / hl };
      const desired = wish.x * dir.x + wish.z * dir.z;
      if (desired <= 0.1) continue;
      const bv = this.physics.getLinearVelocity(prop.body);
      const dv = desired - (bv.x * dir.x + bv.z * dir.z);
      if (dv <= 0) continue;
      const impulse = Math.min(prop.mass * dv, propTuning.pushForce * dt);
      this.physics.applyImpulse(prop.body, { x: dir.x * impulse, y: 0, z: dir.z * impulse });
      done.add(prop);
      this.stats.pushes++;
    }
  }

  private buoyancy() {
    const g = this.gravity();
    const local = new THREE.Vector3();
    for (const p of this.props.values()) {
      const half = p.size.clone().multiplyScalar(0.5);
      // Quick reject: nothing near water
      if (this.world.waterAt(p.pos, Math.max(half.x, half.y, half.z)) === null && !p.wet) continue;
      const octVol = (p.size.x * p.size.y * p.size.z) / 8;
      const hv = half.y; // octant height (rotation ignored: close enough for a float)
      let submerged = 0;
      for (const sx of [-1, 1])
        for (const sy of [-1, 1])
          for (const sz of [-1, 1]) {
            local.set((sx * half.x) / 2, (sy * half.y) / 2, (sz * half.z) / 2).applyQuaternion(p.quat).add(p.pos);
            const surface = this.world.waterAt(local, hv);
            if (surface === null) continue;
            const f = THREE.MathUtils.clamp((surface - (local.y - hv / 2)) / hv, 0, 1);
            if (f <= 0) continue;
            submerged += f / 8;
            this.physics.applyForceAt(p.body, { x: 0, y: propTuning.waterDensity * octVol * f * g, z: 0 }, local);
          }
      const wet = submerged > 0.02;
      if (wet !== p.wet) {
        p.wet = wet;
        const [lin, ang] = wet ? propTuning.waterDrag : [0, 0];
        this.physics.setDamping(p.body, lin, ang);
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Damage

  private provider(): TargetProvider {
    const obbDistance = (p: Prop, q: THREE.Vector3) => {
      const l = q.clone().sub(p.pos).applyQuaternion(p.quat.clone().invert());
      const dx = Math.max(Math.abs(l.x) - p.size.x / 2, 0);
      const dy = Math.max(Math.abs(l.y) - p.size.y / 2, 0);
      const dz = Math.max(Math.abs(l.z) - p.size.z / 2, 0);
      return Math.hypot(dx, dy, dz);
    };
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const p of this.props.values()) {
          out.push({ id: p.id, quiet: true, center: () => p.pos.clone(), distance: (q) => obbDistance(p, q), labelPos: () => p.pos.clone() });
        }
        return out;
      },
      shapeOwner: (shape) => this.byShape.get(shape)?.id ?? null,
      hurt: (id, amount) => {
        const p = this.props.get(id);
        if (!p) return null;
        const dealt = Math.min(amount, p.hp);
        p.hp -= amount;
        if (p.hp > 0) return { dealt, killed: false };
        this.breakProp(p);
        return { dealt, killed: true };
      },
    };
  }

  private breakProp(p: Prop) {
    this.stats.broken++;
    const vel = this.physics.getLinearVelocity(p.body);
    this.combat.vfx.burst(p.pos, Math.max(p.size.x, p.size.y, p.size.z) * 0.9, p.color, 0.3);
    this.combat.sfx.play('explode', p.pos);
    // Debris: 8 pieces (one per octant), flung outward
    const piece = p.size.clone().multiplyScalar(0.45);
    const geo = boxFor(piece.x, piece.y, piece.z);
    const mat = p.style === 'panels' ? sharedPanelCubeSurface() : p.style === 'hologram' ? sharedHoloCubeSurface() : sharedNeonSurface(PROP_SURFACE);
    const edges = edgesFor(geo, `${piece.x},${piece.y},${piece.z}`);
    const edgeMat = sharedEdgeMaterial();
    const local = new THREE.Vector3();
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) {
          local.set((sx * p.size.x) / 4, (sy * p.size.y) / 4, (sz * p.size.z) / 4).applyQuaternion(p.quat);
          const at = local.clone().add(p.pos);
          const body = this.physics.createBody(BodyType.Dynamic, at, { x: p.quat.x, y: p.quat.y, z: p.quat.z, w: p.quat.w });
          this.physics.addBox(body, { x: piece.x / 2, y: piece.y / 2, z: piece.z / 2 }, { density: 0.5, category: DEBRIS_CATEGORY });
          const out = local.clone().normalize().multiplyScalar(4 + Math.random() * 3);
          this.physics.setLinearVelocity(body, { x: vel.x + out.x, y: vel.y + out.y + 3, z: vel.z + out.z });
          this.physics.setAngularVelocity(body, { x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10, z: (Math.random() - 0.5) * 10 });
          const mesh = (p.style === 'hologram'
            ? setGlow(new THREE.Mesh(geo, mat), p.color, 1.6)
            : setTint(new THREE.Mesh(geo, mat), p.color)) as THREE.Mesh;
          if (p.style === 'hologram') {
            mesh.renderOrder = 1; // after glass/stream surf ramps; hidden only by opaque geometry (opaqueVisibility)
            mesh.add(hologramDepthCopy(mesh));
          }
          mesh.add(setTint(new THREE.LineSegments(edges, edgeMat), p.color));
          mesh.position.copy(at);
          this.scene.add(mesh);
          this.debris.push({ body, mesh, life: propTuning.debrisLife * (0.8 + Math.random() * 0.4) });
        }
    this.rebuildDebrisReader();
    if (p.entityKey) {
      this.removeProp(p, false);
      this.world.breakEntity(p.entityKey); // destroys the body; the crate comes back on reset
    } else this.removeProp(p, true);
  }

  private disposeDebris(d: Debris) {
    this.physics.destroyBody(d.body);
    d.mesh.removeFromParent();
  }

  private rebuildDebrisReader() {
    this.debrisReader?.dispose();
    this.debrisReader = this.debris.length ? this.physics.createTransformReader(this.debris.map((d) => d.body)) : undefined;
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  render() {
    for (const p of this.props.values()) {
      if (!p.mesh) continue;
      p.mesh.position.copy(p.pos);
      p.mesh.quaternion.copy(p.quat);
    }
    if (this.debrisReader) {
      const xf = this.debrisReader.read();
      this.debris.forEach((d, i) => {
        d.mesh.position.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
        d.mesh.quaternion.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
        d.mesh.scale.setScalar(Math.min(1, d.life / 0.5)); // shrink away at the end
      });
    }
  }

  state() {
    return {
      props: [...this.props.values()].map((p) => ({
        id: p.id, hp: Math.round(p.hp), maxHp: p.maxHp, mass: +p.mass.toFixed(2), wet: p.wet, style: p.style,
        position: [p.pos.x, p.pos.y, p.pos.z].map((n) => +n.toFixed(2)),
      })),
      debris: this.debris.length,
      stats: { ...this.stats },
    };
  }
}
