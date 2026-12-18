// World-space half of the player death sequence: instanced debris (cubes, shards or Kill Process fizzle squares)
// sampled from the posed character, plus a small fixed pool of additive light layers (soft rings, flash sprites,
// scan bars). Enemies have their own lightweight version in enemy-death-fx.ts.
//
// One style plays at a time. Debris is scheduled with the same masks the mesh shader uses (styles.ts), so cubes
// peel off the area that is just dissolving. Everything lives in this.group (added to the scene once) and is
// reused; no allocations in update, no material creation at death time (the loading warm-up draws it once).

import * as THREE from 'three/webgpu';
import { cpuHashSeed } from '@game/engine';
import { railFizzleTexture } from '../combat/rail';
import { getDeathStyle, deathMaskAt, dissolveTimeFor, type DeathGeometry, type DeathStyle, type DeathStyleId } from './styles';

export interface DeathSample {
  /** Posed surface point at the moment the dissolve starts, in world space. */
  pos: THREE.Vector3;
  /** Bind-space point in figure coordinates (same space as the shader's deathPos attribute). */
  bind: THREE.Vector3;
  /** Linear RGB sampled from the character's texture. */
  color: [number, number, number];
}

export interface DeathFrame {
  /** Root/body centre at death (world). */
  center: THREE.Vector3;
  /** Chest effect origin (world). */
  origin: THREE.Vector3;
  /** Ground contact under the character (world). */
  feet: THREE.Vector3;
  /** Y of the floor debris can bounce on (null when dying in mid-air: no invisible ledges). */
  floorY: number | null;
  /** Horizontal facing (+Z of the figure), unit length. */
  forward: THREE.Vector3;
  yaw: number;
}

const MAX_MOTES = 380;
const DEBRIS_COUNT: Record<DeathStyleId, number> = {
  'cube-collapse': 190, 'void-uplift': 190, 'glitch-tear': 150, 'bit-burn': 160,
  'signal-static': 245, 'stack-overflow': 190, 'memory-shard': 95,
};
const X = new THREE.Vector3(1, 0, 0);
const BAR_RIGHT = new THREE.Vector3();
const BAR_UP = new THREE.Vector3();
const BAR_BACK = new THREE.Vector3();
const BAR_RING_UP = new THREE.Vector3();
const RING_UP = new THREE.Vector3(0, 1, 0);
const WHITE_Q = new THREE.Quaternion();
const { clamp, lerp, smoothstep } = THREE.MathUtils;
const rr = (a: number, b: number) => a + Math.random() * (b - a);
const frac = (v: number) => v - Math.floor(v);
const hash1 = (v: number) => cpuHashSeed(v);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

interface Mote {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  angle: number;
  spin: number;
  /** Base (age 0) dimensions in metres. */
  base: THREE.Vector3;
  color: [number, number, number];
  age: number;
  delay: number;
  life: number;
  seed: number;
  /** 0..1 fraction of life spent shrinking out. */
  fade: number;
}

interface RingLayer {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  active: boolean;
  age: number;
  delay: number;
  life: number;
  from: number;
  to: number;
  opacity: number;
  faceCamera: boolean;
  at: THREE.Vector3;
}

interface FlashLayer {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  active: boolean;
  age: number;
  delay: number;
  life: number;
  from: number;
  to: number;
  opacity: number;
  at: THREE.Vector3;
}

/** Soft radial ring on a transparent canvas: 0 in the middle, a bright band near the rim, 0 outside. */
function ringTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.56, 'rgba(255,255,255,0)');
  g.addColorStop(0.74, 'rgba(255,255,255,0.28)');
  g.addColorStop(0.87, 'rgba(255,255,255,1)');
  g.addColorStop(0.95, 'rgba(255,255,255,0.32)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft radial glow for flash sprites. */
function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,255,255,0.72)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class DeathFx {
  /** Add to the scene once. */
  readonly group = new THREE.Group();
  /** World Y of the ground at the death spot (for bouncing debris). */
  private floorY = 0;
  private hasFloor = true;
  private style: DeathStyle | null = null;
  private age = 0;
  private motes: Mote[] = [];
  private center = new THREE.Vector3();
  private origin = new THREE.Vector3();

  // Instanced debris: one mesh per primitive. Cubes and shards share the white unlit material (instanceColor carries
  // HDR colour); fizzle squares use the Kill Process fizzle texture on a camera-facing additive quad.
  private readonly debrisMat = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, toneMapped: false });
  // Normal (alpha) blending like the rail's own fizzle sprites: the texture's stepped lime→white pixels stay crisp
  // instead of washing out to white under additive bloom.
  private readonly fizzleMat = new THREE.MeshBasicMaterial({
    map: railFizzleTexture(), color: 0xffffff, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  private readonly meshes: Record<DeathGeometry, THREE.InstancedMesh>;

  // Light layers.
  private readonly rings: RingLayer[] = [];
  private readonly flashes: FlashLayer[] = [];
  private readonly bars: {
    meshes: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
    mode: 'glitch' | 'static' | null;
    age: number;
    delay: number;
    life: number;
  };

  private readonly q = new THREE.Quaternion();
  private readonly q2 = new THREE.Quaternion();
  private readonly qHoriz = new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2);
  private readonly v = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();
  private readonly col = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.group.name = 'death-fx';
    scene.add(this.group);

    const geo: Record<DeathGeometry, THREE.BufferGeometry> = {
      cube: new THREE.BoxGeometry(1, 1, 1),
      shard: new THREE.OctahedronGeometry(0.5, 0),
      fizzle: new THREE.PlaneGeometry(1, 1),
    };
    const make = (kind: DeathGeometry) => {
      const mesh = new THREE.InstancedMesh(geo[kind], kind === 'fizzle' ? this.fizzleMat : this.debrisMat, MAX_MOTES);
      mesh.name = `death-${kind}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, this.col.setRGB(0, 0, 0));
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      if (kind === 'fizzle') mesh.renderOrder = 2;
      this.group.add(mesh);
      return mesh;
    };
    this.meshes = { cube: make('cube'), shard: make('shard'), fizzle: make('fizzle') };

    // Soft ring sprites (plane + canvas band): expanding shockwaves without hard polygon edges.
    const ringGeo = new THREE.PlaneGeometry(2, 2);
    const ringTex = ringTexture();
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, map: ringTex, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, toneMapped: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.name = `death-ring-${i}`;
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.rings.push({ mesh, active: false, age: 0, delay: 0, life: 1, from: 0.2, to: 1, opacity: 1, faceCamera: false, at: new THREE.Vector3() });
    }

    const flashGeo = new THREE.PlaneGeometry(2, 2);
    const glowTex = glowTexture();
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, map: glowTex, transparent: true, opacity: 1, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false,
      });
      const mesh = new THREE.Mesh(flashGeo, mat);
      mesh.name = `death-flash-${i}`;
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.flashes.push({ mesh, active: false, age: 0, delay: 0, life: 0.25, from: 0.2, to: 1, opacity: 1, at: new THREE.Vector3() });
    }

    const barGeo = new THREE.PlaneGeometry(1, 1);
    const barMeshes: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
      });
      const mesh = new THREE.Mesh(barGeo, mat);
      mesh.name = `death-scanbar-${i}`;
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      barMeshes.push(mesh);
    }
    this.bars = { meshes: barMeshes, mode: null, age: 0, delay: 0, life: 1 };
  }

  get count() {
    return this.motes.length;
  }

  /** Stop everything immediately (respawn, zone change, editor). */
  clear() {
    this.motes.length = 0;
    this.style = null;
    this.age = 0;
    for (const mesh of Object.values(this.meshes)) {
      mesh.count = 0;
      mesh.visible = false;
    }
    for (const r of this.rings) r.active = false, r.mesh.visible = false;
    for (const f of this.flashes) f.active = false, f.mesh.visible = false;
    this.bars.mode = null;
    for (const b of this.bars.meshes) b.visible = false;
  }

  /** Start the world-space effect for `styleId` at the dissolve front. Clears the previous one. */
  spawn(styleId: DeathStyleId, samples: DeathSample[], frame: DeathFrame) {
    this.clear();
    const style = getDeathStyle(styleId);
    if (!style) return;
    this.style = style;
    this.age = 0;
    this.hasFloor = frame.floorY !== null;
    this.floorY = frame.floorY ?? frame.feet.y - 200;
    this.center.copy(frame.center);
    this.origin.copy(frame.origin);
    for (const mesh of Object.values(this.meshes)) mesh.visible = false;

    const count = DEBRIS_COUNT[style.id as DeathStyleId] ?? 190;
    const n = Math.min(count, MAX_MOTES);
    const total = samples.length;
    if (!total) return;
    // Evenly spread across the sample list (which is ordered by body part), with a random phase.
    const phase = Math.random() * total;
    for (let i = 0; i < n; i++) {
      const s = samples[Math.floor(phase + (i * total) / n) % total];
      const mask = deathMaskAt(style.mask, s.bind.x, s.bind.y, s.bind.z);
      const at = dissolveTimeFor(mask, style.bias) * style.dissolve + rr(-0.025, 0.025);
      this.motes.push(this.makeMote(style, s, frame, clamp(at, 0, style.dissolve * 0.96)));
    }
    this.spawnLayers(style, frame);
  }

  /** One fixed/render step. `camera` is used by billboards and scan bars. */
  update(dt: number, camera: THREE.Camera) {
    const style = this.style;
    if (!style) return;
    this.age += dt;
    const motes = this.motes;
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i];
      if (m.delay > 0) {
        m.delay -= dt;
        continue;
      }
      m.age += dt;
      if (m.age >= m.life || !this.stepMote(style, m, dt)) motes.splice(i, 1);
    }
    this.updateLayers(style, dt, camera);
    this.packInstances(style, camera);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Debris creation

  private makeMote(style: DeathStyle, sp: DeathSample, frame: DeathFrame, delay: number): Mote {
    const { center, origin, forward } = frame;
    const right = this.v.set(-forward.z, 0, forward.x).clone();
    const out = new THREE.Vector3(sp.pos.x - center.x, 0, sp.pos.z - center.z);
    if (out.lengthSq() < 1e-6) out.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    out.normalize();
    const away = new THREE.Vector3(sp.pos.x - origin.x, sp.pos.y - origin.y, sp.pos.z - origin.z);
    if (away.lengthSq() < 1e-6) away.copy(out);
    away.normalize();
    const axis = new THREE.Vector3(rr(-1, 1), rr(-1, 1), rr(-1, 1));
    if (axis.lengthSq() < 0.01) axis.set(0, 1, 0);
    axis.normalize();
    const pal = style.palette.map((h) => new THREE.Color(h));
    const mix = (to: [number, number, number], t: number): [number, number, number] => [
      sp.color[0] + (to[0] - sp.color[0]) * t,
      sp.color[1] + (to[1] - sp.color[1]) * t,
      sp.color[2] + (to[2] - sp.color[2]) * t,
    ];
    const accent = (i = 0): [number, number, number] => [pal[i % pal.length].r, pal[i % pal.length].g, pal[i % pal.length].b];
    const bright = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];

    const pos = sp.pos.clone().addScaledVector(out, rr(-0.012, 0.012));
    pos.x += rr(-0.008, 0.008);
    pos.y += rr(-0.015, 0.015);
    pos.z += rr(-0.008, 0.008);

    const m: Mote = {
      pos, vel: new THREE.Vector3(), axis, angle: rr(0, Math.PI * 2), spin: 0,
      base: new THREE.Vector3(0.035, 0.035, 0.035), color: [1, 1, 1],
      age: 0, delay, life: 1, seed: Math.random() * 100, fade: 0.3,
    };

    switch (style.id) {
      case 'cube-collapse': {
        const size = rr(0.022, 0.052) * (Math.random() < 0.12 ? 1.35 : 1);
        m.base.setScalar(size);
        m.vel.copy(out).multiplyScalar(rr(0.35, 1.25)).addScaledVector(forward, rr(-0.25, 0.3));
        m.vel.y += rr(0.35, 1.35);
        m.spin = rr(-9, 9);
        m.life = rr(0.62, 1.05);
        m.fade = 0.3;
        // Mostly her own colours (dark dress pixels are meant to disappear against the dark), with a few cyan accent pixels.
        m.color = Math.random() < 0.08 ? bright(accent(Math.random() < 0.7 ? 0 : 1), rr(1.3, 2.3)) : bright(mix(accent(0), rr(0.02, 0.07)), rr(0.85, 1.08));
        break;
      }
      case 'void-uplift': {
        const size = rr(0.02, 0.042);
        m.base.setScalar(size);
        m.vel.copy(out).multiplyScalar(rr(0.1, 0.45));
        m.vel.y += rr(0.5, 1.5);
        m.axis.set(0, 1, 0);
        m.spin = rr(-1.8, 1.8);
        m.life = rr(0.55, 1.0);
        m.fade = 0.35;
        m.color = Math.random() < 0.18 ? bright(accent(Math.random() < 0.5 ? 0 : 2), rr(1.8, 3.0)) : bright(mix(accent(0), rr(0.2, 0.38)), rr(0.95, 1.3));
        break;
      }
      case 'glitch-tear': {
        const side = Math.random() < 0.5 ? -1 : 1;
        const speed = rr(2.2, 5.8);
        m.base.set(rr(0.05, 0.095), rr(0.008, 0.018), rr(0.022, 0.05));
        m.vel.copy(right).multiplyScalar(side * speed).addScaledVector(forward, rr(-1.3, 1.3));
        m.vel.y += rr(-0.3, 0.9);
        m.axis.set(0, 1, 0);
        m.angle = rr(0, Math.PI);
        m.spin = rr(-2.5, 2.5);
        m.life = rr(0.3, 0.56);
        m.fade = 0.55;
        m.color = Math.random() < 0.26 ? bright([0.82, 0.82, 0.86], rr(0.9, 1.3)) : bright(accent(Math.floor(rr(0, 3))), rr(1.4, 2.6));
        break;
      }
      case 'bit-burn': {
        const size = rr(0.014, 0.036) * (Math.random() < 0.1 ? 1.3 : 1);
        m.base.setScalar(size);
        m.vel.copy(out).multiplyScalar(rr(0.2, 0.7)).addScaledVector(forward, rr(-0.2, 0.2));
        m.vel.y += rr(0.4, 1.2);
        m.spin = rr(-7, 7);
        m.life = rr(0.7, 1.25);
        m.fade = 0.45;
        const r = Math.random();
        if (r < 0.24) m.color = bright(mix(accent(1), rr(0.55, 0.9)), rr(1.9, 3.2)); // hot yellow-white ember
        else if (r < 0.42) m.color = [rr(0.09, 0.2), rr(0.05, 0.1), rr(0.035, 0.06)]; // charred ash
        else m.color = bright(mix(accent(0), rr(0.48, 0.7)), rr(0.8, 1.1)); // her colour catching
        break;
      }
      case 'signal-static': {
        // Memory Leak corruption palette: hot magenta dominates, with pink, violet, cyan glitch pixels and rare white sparks.
        const size = rr(0.012, 0.032) * (Math.random() < 0.1 ? 1.35 : 1);
        m.base.setScalar(size);
        const a = rr(0, Math.PI * 2), sp = rr(2.2, 7);
        m.vel.set(Math.cos(a) * sp, rr(-0.6, 2.6), Math.sin(a) * sp);
        m.spin = rr(-20, 20);
        m.life = rr(0.22, 0.5);
        m.fade = 0.35;
        const r = Math.random();
        const idx = r < 0.4 ? 0 : r < 0.64 ? 1 : r < 0.82 ? 2 : r < 0.94 ? 3 : 4;
        m.color = bright(accent(idx), rr(1.7, 3.0));
        break;
      }
      case 'stack-overflow': {
        // Kill Process derez: fizzle squares (railFizzleTexture) peel off and drift slowly outward from the centre,
        // then shrink to nothing. No fountain, no gravity, no bounce.
        const size = rr(0.045, 0.105) * (Math.random() < 0.14 ? 1.25 : 1);
        m.base.set(size, size, size);
        m.vel.copy(away).multiplyScalar(rr(0.18, 0.62));
        m.vel.y += rr(0.02, 0.16);
        m.vel.x += rr(-0.08, 0.08);
        m.vel.z += rr(-0.08, 0.08);
        m.angle = rr(0, Math.PI * 2);
        m.spin = rr(-1.6, 1.6);
        m.life = rr(0.5, 0.98);
        m.fade = 0.6;
        // The fizzle texture supplies the stepped lime→white colours; keep the instance tint below 1 so the steps read.
        m.color = Math.random() < 0.22 ? [rr(0.68, 0.82), rr(0.86, 0.98), rr(0.68, 0.82)] : [rr(0.86, 1.0), rr(0.9, 1.0), rr(0.86, 0.98)];
        break;
      }
      case 'memory-shard': {
        const size = rr(0.06, 0.135);
        m.base.set(size * rr(0.55, 0.9), size * rr(0.95, 1.55), size * rr(0.38, 0.62));
        m.vel.copy(out).multiplyScalar(rr(2.0, 5.0)).addScaledVector(forward, rr(-0.5, 0.5));
        m.vel.y += rr(1.2, 3.4);
        m.spin = rr(-11, 11);
        m.life = rr(0.85, 1.3);
        m.fade = 0.45;
        m.color = bright(mix(accent(Math.floor(rr(0, 3))), rr(0.52, 0.8)), rr(1.1, 1.8));
        break;
      }
    }
    return m;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Debris motion

  /** Advance one live mote; false when it has been swallowed or left the world. */
  private stepMote(style: DeathStyle, m: Mote, dt: number): boolean {
    const p = m.pos, v = m.vel, o = this.origin;
    switch (style.id) {
      case 'cube-collapse': {
        v.y -= 5.5 * dt;
        v.multiplyScalar(Math.exp(-0.7 * dt));
        p.addScaledVector(v, dt);
        this.bounce(m, 0.36, 0.72);
        break;
      }
      case 'void-uplift': {
        const dx = o.x - p.x, dz = o.z - p.z;
        v.x += (-dx * 11 - dz * 3.0) * dt;
        v.z += (-dz * 11 + dx * 3.0) * dt;
        v.y += 28 * dt;
        v.multiplyScalar(Math.exp(-1.2 * dt));
        p.addScaledVector(v, dt);
        break;
      }
      case 'glitch-tear': {
        v.y -= 2.5 * dt;
        v.multiplyScalar(Math.exp(-1.0 * dt));
        p.addScaledVector(v, dt);
        // A brief horizontal stutter per slab.
        p.x += Math.sin(m.age * 62 + m.seed * 9) * 0.012 * (1 - m.age / m.life);
        break;
      }
      case 'bit-burn': {
        v.y += 1.45 * dt;
        v.x += Math.sin(m.age * 15 + m.seed * 7) * 1.4 * dt;
        v.z += Math.cos(m.age * 13 + m.seed * 5) * 1.4 * dt;
        v.multiplyScalar(Math.exp(-1.05 * dt));
        p.addScaledVector(v, dt);
        break;
      }
      case 'signal-static': {
        v.y -= 2.0 * dt;
        v.multiplyScalar(Math.exp(-2.5 * dt));
        p.addScaledVector(v, dt);
        break;
      }
      case 'stack-overflow': {
        // Slow outward drift that eases to a stop while the square shrinks away (no gravity, no floor bounce).
        v.multiplyScalar(Math.exp(-0.9 * dt));
        p.addScaledVector(v, dt);
        break;
      }
      case 'memory-shard': {
        v.y -= 9.5 * dt;
        v.multiplyScalar(Math.exp(-0.35 * dt));
        p.addScaledVector(v, dt);
        this.bounce(m, 0.3, 0.62);
        break;
      }
    }
    if (m.age > m.life) return false;
    // Outside the world or blown far away: stop simulating.
    if (p.y < this.floorY - 3 || p.distanceToSquared(this.center) > 30 * 30) return false;
    return true;
  }

  /** One soft floor bounce (then the next hit just slides). No floor when dying in mid-air. */
  private bounce(m: Mote, restitution: number, friction: number) {
    if (!this.hasFloor) return;
    const radius = Math.min(m.base.x, m.base.y, m.base.z) * 0.5;
    const floor = this.floorY + Math.max(radius, 0.012);
    if (m.pos.y >= floor || m.vel.y >= 0) return;
    m.pos.y = floor;
    m.vel.y *= -restitution;
    m.vel.x *= friction;
    m.vel.z *= friction;
    m.spin *= 0.6;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Instantiate debris for this frame

  private packInstances(style: DeathStyle, camera: THREE.Camera) {
    const mesh = this.meshes[style.geometry];
    for (const other of Object.values(this.meshes)) if (other !== mesh) other.count = 0;
    const colors = mesh.instanceColor;
    if (!colors) return;
    let n = 0;
    const isVoid = style.id === 'void-uplift';
    const isFizzle = style.geometry === 'fizzle';
    for (let i = 0; i < this.motes.length && n < MAX_MOTES; i++) {
      const m = this.motes[i];
      if (m.delay > 0) continue;
      const k = Math.min(1, m.age / 0.03) * clamp((m.life - m.age) / (m.life * m.fade), 0, 1);
      if (k <= 0.001) continue;
      let shade = 1;
      if (isFizzle) {
        // Camera-facing square (like the Kill Process fizzle sprites), rotating in screen space as it drifts.
        this.q2.setFromAxisAngle(RING_UP, m.angle + m.spin * m.age);
        this.q.copy(camera.quaternion).multiply(this.q2);
        this.s.copy(m.base).multiplyScalar(k);
        this.s.z = 1;
      } else if (isVoid) {
        const speed = m.vel.length();
        const sy = m.base.y * (1 + Math.min(3.4, speed * 0.16)) * k;
        const sx = k * m.base.x;
        this.q.setFromAxisAngle(RING_UP, m.angle + m.spin * m.age);
        this.s.copy(this.v).set(sx, sy, sx);
      } else {
        this.q.setFromAxisAngle(m.axis, m.angle + m.spin * m.age);
        this.s.copy(m.base).multiplyScalar(k);
      }
      if (style.id === 'signal-static') {
        // TV-static flicker: most frames on, a few dark gaps, crisp Memory Leak colours in between.
        const tick = Math.floor(m.age * 42 + m.seed * 5);
        shade = hash1(tick * 1.37 + m.seed) > 0.3 ? 1 : 0.08;
      } else if (style.id === 'bit-burn') {
        shade = 0.8 + 0.2 * Math.sin(m.age * 44 + m.seed * 17);
      }
      if (style.id === 'signal-static' || style.id === 'bit-burn') this.s.multiplyScalar(shade);
      this.m.compose(m.pos, this.q, this.s);
      mesh.setMatrixAt(n, this.m);
      const c = m.color;
      colors.setXYZ(n, c[0] * shade, c[1] * shade, c[2] * shade);
      n++;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      colors.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Light layers

  private addFlash(at: THREE.Vector3, style: DeathStyle, color: number, from: number, to: number, life: number, opacity: number, delay = 0) {
    const f = this.flashes.find((x) => !x.active);
    if (!f) return;
    f.active = true;
    f.age = 0;
    f.delay = delay;
    f.life = life;
    f.from = from;
    f.to = to;
    f.opacity = opacity;
    f.at.copy(at);
    f.mesh.position.copy(at);
    f.mesh.scale.setScalar(from);
    f.mesh.material.color.setHex(color).multiplyScalar(1.05 + style.power * 0.07);
    f.mesh.material.opacity = opacity;
    f.mesh.visible = delay <= 0;
  }

  private addRing(at: THREE.Vector3, style: DeathStyle, color: number, from: number, to: number, life: number, opacity: number, faceCamera: boolean, delay = 0) {
    const r = this.rings.find((x) => !x.active);
    if (!r) return;
    r.active = true;
    r.age = 0;
    r.delay = delay;
    r.life = life;
    r.from = from;
    r.to = to;
    r.opacity = opacity;
    r.faceCamera = faceCamera;
    r.at.copy(at);
    r.mesh.position.copy(at);
    r.mesh.quaternion.copy(faceCamera ? WHITE_Q : this.qHoriz);
    r.mesh.scale.setScalar(from);
    r.mesh.material.color.setHex(color).multiplyScalar(1.05 + style.power * 0.1);
    r.mesh.material.opacity = opacity;
    r.mesh.visible = delay <= 0;
  }

  private spawnBars(mode: 'glitch' | 'static', style: DeathStyle, life: number) {
    const b = this.bars;
    b.mode = mode;
    b.age = 0;
    b.delay = 0;
    b.life = life;
    // Glitch Tear: RGB split (magenta/cyan/white). Signal Lost: Memory Leak's magenta, pink, violet and cyan glitch.
    const cols = mode === 'glitch' ? [0xff2f9e, 0x23f0ff, 0xffffff, 0xff8ad8] : [0xff3ec8, 0xff8be8, 0x4df2ff, 0xa44dff];
    for (let i = 0; i < b.meshes.length; i++) {
      const mesh = b.meshes[i];
      mesh.material.color.setHex(cols[i]).multiplyScalar(1.05 + style.power * 0.1);
      mesh.material.opacity = 0;
      mesh.visible = true;
    }
  }

  private spawnLayers(style: DeathStyle, frame: DeathFrame) {
    const feet = this.v.copy(frame.feet).clone();
    feet.y += 0.03;
    const center = frame.origin;
    switch (style.id) {
      case 'cube-collapse':
        this.addRing(feet, style, 0x49dcff, 0.25, 1.15, 0.48, 0.55, false, 0.02);
        this.addFlash(center, style, 0x8fefff, 0.22, 0.85, 0.16, 0.35);
        break;
      case 'void-uplift':
        // Pulled into the void: soft violet/cyan ground rings and a billboard ring; no beam.
        this.addRing(feet, style, 0xb07aff, 0.25, 1.3, 0.55, 0.5, false);
        this.addRing(feet, style, 0x9fe8ff, 0.12, 0.8, 0.35, 0.4, false, 0.12);
        this.addRing(center, style, 0xe8d8ff, 0.25, 1.2, 0.42, 0.4, true, 0.04);
        break;
      case 'glitch-tear':
        this.addFlash(center, style, 0xff2f9e, 0.22, 0.95, 0.16, 0.5);
        this.addRing(center, style, 0x23f0ff, 0.25, 1.35, 0.3, 0.55, true, 0.03);
        this.spawnBars('glitch', style, style.dissolve + 0.08);
        break;
      case 'bit-burn':
        this.addFlash(center, style, 0xff7a1f, 0.25, 1.05, 0.32, 0.5);
        this.addRing(feet, style, 0xff6a1a, 0.22, 1.25, 0.55, 0.55, false, 0.04);
        this.addRing(feet, style, 0xffd36b, 0.12, 0.75, 0.36, 0.45, false, 0.22);
        break;
      case 'signal-static':
        // Memory Leak corruption: hot-magenta flash, violet ring, magenta/pink/cyan/violet scan bars.
        this.addFlash(center, style, 0xff3ec8, 0.25, 1.0, 0.15, 0.42);
        this.addRing(center, style, 0xa44dff, 0.2, 1.15, 0.26, 0.36, true, 0.02);
        this.spawnBars('static', style, style.dissolve + 0.08);
        break;
      case 'stack-overflow':
        // Railgun fizzle: no foot rings, no fountain. Just a small soft lime flash at the centre while the squares drift off.
        this.addFlash(center, style, 0x9dffd0, 0.12, 0.55, 0.15, 0.22);
        break;
      case 'memory-shard':
        this.addFlash(center, style, 0x9fefff, 0.28, 1.25, 0.24, 0.55);
        this.addRing(center, style, 0x8fe8ff, 0.25, 1.55, 0.36, 0.6, true, 0.02);
        this.addRing(feet, style, 0x5bb8ff, 0.2, 1.2, 0.42, 0.45, false, 0.05);
        break;
    }
  }

  private updateLayers(style: DeathStyle, dt: number, camera: THREE.Camera) {
    for (const r of this.rings) {
      if (!r.active) continue;
      r.age += dt;
      if (r.age < r.delay) continue;
      const t = (r.age - r.delay) / r.life;
      if (t >= 1) {
        r.mesh.visible = false;
        r.active = false;
        continue;
      }
      r.mesh.visible = true;
      r.mesh.position.copy(r.at);
      if (r.faceCamera) r.mesh.quaternion.copy(camera.quaternion);
      else r.mesh.quaternion.copy(this.qHoriz);
      r.mesh.scale.setScalar(lerp(r.from, r.to, easeOutCubic(sat(t))));
      r.mesh.material.opacity = r.opacity * Math.pow(1 - t, 1.6);
    }

    for (const f of this.flashes) {
      if (!f.active) continue;
      f.age += dt;
      if (f.age < f.delay) continue;
      const t = (f.age - f.delay) / f.life;
      if (t >= 1) {
        f.mesh.visible = false;
        f.active = false;
        continue;
      }
      f.mesh.visible = true;
      f.mesh.position.copy(f.at);
      f.mesh.quaternion.copy(camera.quaternion);
      f.mesh.scale.setScalar(lerp(f.from, f.to, easeOutCubic(sat(t))));
      f.mesh.material.opacity = f.opacity * Math.pow(1 - t, 2.2);
    }

    const bars = this.bars;
    if (bars.mode) {
      bars.age += dt;
      if (bars.age >= bars.life) {
        bars.mode = null;
        for (const m of bars.meshes) m.visible = false;
        return;
      }
      const p = bars.age / bars.life;
      const fade = Math.min(1, p / 0.08) * (1 - smoothstep(p, 0.72, 1));
      const right = BAR_RIGHT.set(1, 0, 0).applyQuaternion(camera.quaternion);
      const up = BAR_UP.set(0, 1, 0).applyQuaternion(camera.quaternion);
      const back = BAR_BACK.set(0, 0, 1).applyQuaternion(camera.quaternion);
      const tick = Math.floor(bars.age / 0.048);
      for (let i = 0; i < bars.meshes.length; i++) {
        const mesh = bars.meshes[i];
        mesh.visible = true;
        mesh.quaternion.copy(camera.quaternion);
        let yOff = 0, xOff = 0, w = 3.2, ht = 0.04, op = 0.5;
        if (bars.mode === 'glitch') {
          const sweep = frac(p * 2.4 + i * 0.29 + 0.12);
          yOff = lerp(0.85, -0.9, sweep);
          xOff = i === 2 ? 0 : (i % 2 === 0 ? -0.045 : 0.045);
          ht = i === 2 ? 0.016 : [0.042, 0.042, 0.062, 0.026][i];
          w = i === 3 ? 1.5 + 0.6 * hash1(tick * 0.7 + i) : 2.35;
          op = (0.2 + 0.34 * hash1(tick * 1.9 + i * 2.3)) * fade;
        } else {
          const seed = tick * 1.37 + i * 7.13;
          yOff = hash1(seed) * 1.85 - 0.92;
          xOff = (hash1(seed + 0.4) - 0.5) * 0.45;
          w = 1.55 + 0.85 * hash1(seed + 0.8);
          ht = 0.012 + 0.032 * hash1(seed + 1.3);
          op = (hash1(seed + 2.1) > 0.26 ? (0.2 + 0.36 * hash1(seed + 3.2)) : 0.03) * fade;
        }
        mesh.position.copy(this.origin).addScaledVector(up, yOff).addScaledVector(right, xOff).addScaledVector(back, 0.55);
        mesh.scale.set(w, ht, 1);
        mesh.material.opacity = op;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading warm-up: draw every pipeline once behind the loading screen (main.ts calls these around the warm-up render).

  warmUp(at: THREE.Vector3, camera: THREE.Camera) {
    this.clear();
    for (const mesh of Object.values(this.meshes)) {
      mesh.visible = true;
      mesh.count = 1;
      this.m.compose(at, this.q.identity(), this.s.set(0.25, 0.25, 0.25));
      mesh.setMatrixAt(0, this.m);
      mesh.setColorAt(0, this.col.setRGB(1.5, 1.5, 1.5));
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.rings[0].active = true;
    this.rings[0].mesh.visible = true;
    this.rings[0].at.copy(at);
    this.rings[0].mesh.position.copy(at);
    this.rings[0].mesh.quaternion.copy(this.qHoriz);
    this.rings[0].mesh.scale.setScalar(0.6);
    this.rings[0].mesh.material.color.setRGB(2, 2, 2);
    this.rings[0].mesh.material.opacity = 0.5;
    this.flashes[0].active = true;
    this.flashes[0].mesh.visible = true;
    this.flashes[0].at.copy(at);
    this.flashes[0].mesh.position.copy(at);
    this.flashes[0].mesh.quaternion.copy(camera.quaternion);
    this.flashes[0].mesh.scale.setScalar(0.4);
    this.flashes[0].mesh.material.color.setRGB(2, 2, 2);
    this.flashes[0].mesh.material.opacity = 0.5;
    this.bars.mode = 'glitch';
    this.bars.age = 0.1;
    this.bars.life = 10;
    for (const m of this.bars.meshes) {
      m.visible = true;
      m.position.copy(at);
      m.quaternion.copy(camera.quaternion);
      m.scale.set(1, 0.04, 1);
      m.material.color.setRGB(3, 3, 3);
      m.material.opacity = 0.5;
    }
  }

  warmUpEnd() {
    this.clear();
  }

  state() {
    return {
      style: this.style?.id ?? null,
      motes: this.motes.length,
      age: +this.age.toFixed(3),
      rings: this.rings.filter((r) => r.active).length,
      flashes: this.flashes.filter((f) => f.active).length,
      bars: this.bars.mode,
      floorY: +this.floorY.toFixed(3),
    };
  }
}
