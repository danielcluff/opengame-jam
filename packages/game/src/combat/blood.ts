// Purple ichor for the sea creatures (Bit Crawlers, Seahorses) and the Emberclaw Leviathan.
//
// Two instanced layers (no per-spawn meshes, no allocations after startup):
//   drops:  purple globs flying on ballistic arcs (hit splashes, death sprays, the seahorse overkill rain, the
//           Emberclaw grinder eruption);
//   splats: irregular purple blotches stuck to the floor under a death (procedural DataTexture shape),
//           fading out by shrinking over their last seconds.
// Callers: EnemySystem hit/kill/crawler blast, EmberclawBoss hurt/break/defeat/grinderImpact, and warm-up
// (plays one of each).

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';

export const bloodTuning = {
  /** Droplet palette: bright magenta-purple, purple, hot pink-purple, dark clot. */
  colors: [0xb23cff, 0x8d27e8, 0xd35cff, 0x6f1fc0],
  dropCapacity: 760,
  splatCapacity: 64,
  gravity: 21,
  hitDrops: 7,
  deathDrops: 26,
  rainDrops: 90,
  splatLife: 16,
  splatFade: 2.5,
};

/** Ground rays ignore enemies/debris (same value as enemies.ts NO_ENEMIES, kept local to avoid an import cycle). */
const GROUND_MASK = (0xffffffff ^ 0x4 ^ 0x20) >>> 0;
const UP = new THREE.Vector3(0, 1, 0);
const TEX = 128;

function smooth(lo: number, hi: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

/** Procedural splat: a ragged core blob with satellite droplets and darker clots, purple on transparent. */
function splatTexture() {
  const px = new Uint8Array(TEX * TEX * 4);
  let seed = 1337;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const drops: [number, number, number][] = [];
  for (let i = 0; i < 18; i++) {
    const a = rnd() * Math.PI * 2, d = 0.56 + rnd() * 0.36;
    drops.push([Math.cos(a) * d, Math.sin(a) * d, 0.025 + rnd() * rnd() * 0.07]);
  }
  for (let py = 0; py < TEX; py++) {
    for (let pxi = 0; pxi < TEX; pxi++) {
      const x = ((pxi + 0.5) / TEX) * 2 - 1, y = ((py + 0.5) / TEX) * 2 - 1;
      const r = Math.hypot(x, y), a = Math.atan2(y, x);
      const rim = 0.5 + 0.1 * Math.sin(a * 3 + 1.2) + 0.06 * Math.sin(a * 5 - 0.7) + 0.035 * Math.sin(a * 9 + 2.1);
      let alpha = 1 - smooth(rim - 0.05, rim + 0.015, r);
      let extra = 0;
      for (const [dx, dy, dr] of drops) {
        const dd = Math.hypot(x - dx, y - dy);
        const m = 1 - smooth(dr * 0.7, dr, dd);
        if (m > alpha) {
          alpha = m;
          extra = 1 - Math.min(1, dd / dr);
        }
      }
      const i = (py * TEX + pxi) * 4;
      if (alpha <= 0.004) {
        px[i + 3] = 0;
        continue;
      }
      // Colour: bright purple body with a hot center and sinew mottling.
      const grain = 0.5 + 0.5 * Math.sin(x * 21 + Math.sin(y * 13) * 2) * Math.sin(y * 17 - x * 7);
      const body = 1 - smooth(0, rim, r);
      const k = 0.55 + 0.45 * grain + 0.35 * extra;
      px[i] = Math.min(255, (0.52 + 0.28 * body) * k * 255);
      px[i + 1] = Math.min(255, (0.1 + 0.1 * body) * k * 255);
      px[i + 2] = Math.min(255, (0.78 + 0.22 * body) * k * 255);
      px[i + 3] = alpha * 255;
    }
  }
  const tex = new THREE.DataTexture(px, TEX, TEX, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural wet lump for the crawler blast (effect texture `crawler-ichor`): an irregular fleshy membrane blob with
 * a bright wet rim, a hot nucleus, mottled pores and dark branching sinews. Greyscale-pale so the particle colour
 * over life tints it purple/magenta; alpha cuts the lumpy silhouette out of the quad.
 */
export function crawlerIchorTexture() {
  const n = TEX;
  const px = new Uint8Array(n * n * 4);
  for (let py = 0; py < n; py++) {
    for (let pxi = 0; pxi < n; pxi++) {
      const x = ((pxi + 0.5) / n) * 2 - 1;
      const y = ((py + 0.5) / n) * 2 - 1;
      const r = Math.hypot(x, y);
      const a = Math.atan2(y, x);
      const rim = 0.68 + 0.095 * Math.sin(a * 3 + 0.8) + 0.055 * Math.sin(a * 5 - 1.35) + 0.032 * Math.sin(a * 8 + 2.2) + 0.018 * Math.sin(a * 13 - 0.4);
      const alpha = 1 - smooth(rim - 0.055, rim + 0.02, r);
      const i = (py * n + pxi) * 4;
      if (alpha <= 0.004) {
        px[i + 3] = 0;
        continue;
      }
      // Bright membrane band just inside the rim, hot nucleus off-centre, and dark branching veins inside.
      const membrane = smooth(rim - 0.26, rim - 0.06, r) * (1 - smooth(rim - 0.07, rim + 0.01, r));
      const nx = x + 0.12, ny = y - 0.09;
      const nucleus = Math.exp(-(nx * nx + ny * ny) * 17);
      const veinWave = Math.abs(Math.sin(x * 9.2 + Math.sin(y * 5.4) * 1.7 + 0.5));
      const veins = (1 - smooth(0.05, 0.27, veinWave)) * smooth(0.08, rim - 0.13, r);
      const pores = 0.5 + 0.5 * Math.sin(x * 19 + y * 3.2) * Math.sin(y * 16 - x * 4.6);
      const lit = Math.min(1, Math.max(0.12, 0.46 + 0.34 * membrane + 0.42 * nucleus + 0.06 * pores - 0.25 * veins));
      px[i] = Math.round(lit * 255);
      px[i + 1] = Math.round(lit * 0.92 * 255);
      px[i + 2] = Math.round(Math.min(1, lit * 1.04) * 255);
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  const tex = new THREE.DataTexture(px, n, n, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

interface Drop {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
  life: number;
  max: number;
  spin: number;
  /** Falling this far below the spawn point means it dropped out of the world. */
  minY: number;
}

interface Splat {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  size: number;
  life: number;
  max: number;
}

export class BloodFx {
  readonly object = new THREE.Group();
  private dropMesh: THREE.InstancedMesh;
  private splatMesh: THREE.InstancedMesh;
  private drops: Drop[] = [];
  private splats: Splat[] = [];
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();

  /** `physics` raycasts the floor under a death so the splats land on the real surface. */
  constructor(private physics: Physics, scene: THREE.Scene) {
    this.object.name = 'blood';
    const palette = bloodTuning.colors;
    const dropMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.dropMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), dropMat, bloodTuning.dropCapacity);
    this.dropMesh.count = 0;
    this.dropMesh.frustumCulled = false;
    for (let i = 0; i < bloodTuning.dropCapacity; i++) this.dropMesh.setColorAt(i, this.color.setHex(palette[i % palette.length]));
    const splatMat = new THREE.MeshBasicMaterial({
      map: splatTexture(), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.splatMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), splatMat, bloodTuning.splatCapacity);
    this.splatMesh.count = 0;
    this.splatMesh.frustumCulled = false;
    this.splatMesh.setColorAt(0, this.color.setHex(0xffffff));
    this.object.add(this.splatMesh, this.dropMesh);
    scene.add(this.object);
  }

  /** Small hit splash: a handful of droplets sprayed around `point`. */
  splash(point: THREE.Vector3, scale = 1) {
    const n = Math.round(bloodTuning.hitDrops * scale);
    const s = Math.max(0.7, scale);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.25 + Math.random() * 0.85;
      const h = Math.sqrt(Math.max(0, 1 - up * up));
      const sp = (1.8 + Math.random() * 4.2) * s;
      this.addDrop(
        point.x + (Math.random() - 0.5) * 0.3 * s, point.y + (Math.random() - 0.5) * 0.3 * s, point.z + (Math.random() - 0.5) * 0.3 * s,
        Math.cos(a) * h * sp, up * sp + 1.2, Math.sin(a) * h * sp,
        (0.045 + Math.random() * 0.06) * s, 0.35 + Math.random() * 0.35,
      );
    }
    this.writeDrops();
  }

  /**
   * Death spray: a burst of globs out of the body plus purple splotches on the floor underneath. `rain: true`
   * (an overkill explosion, the boss dying) adds a fountain of blood and guts that rains back down and bigger,
   * more numerous splats.
   */
  death(point: THREE.Vector3, radius = 1, opts: { rain?: boolean } = {}) {
    const t = bloodTuning;
    const r = Math.max(0.8, radius);
    for (let i = 0; i < t.deathDrops; i++) {
      const a = Math.random() * Math.PI * 2;
      const el = 0.15 + Math.random() * 0.85;
      const h = Math.sqrt(Math.max(0, 1 - el * el));
      const sp = (2 + Math.random() * 5.5) * r;
      this.addDrop(
        point.x + (Math.random() - 0.5) * r * 0.8, point.y + (Math.random() - 0.5) * r * 0.8, point.z + (Math.random() - 0.5) * r * 0.8,
        Math.cos(a) * h * sp, el * sp + 2.2, Math.sin(a) * h * sp,
        (0.055 + Math.random() * 0.11) * r, 0.55 + Math.random() * 0.6,
      );
    }
    if (opts.rain) {
      for (let i = 0; i < t.rainDrops; i++) {
        const a = Math.random() * Math.PI * 2;
        const guts = i % 6 === 0;
        const up = guts ? 8 + Math.random() * 6 : 4 + Math.random() * 7.5;
        const sp = 1.5 + Math.random() * 7.5;
        this.addDrop(
          point.x + (Math.random() - 0.5) * r, point.y + (Math.random() - 0.5) * r, point.z + (Math.random() - 0.5) * r,
          Math.cos(a) * sp, up, Math.sin(a) * sp,
          guts ? 0.15 + Math.random() * 0.13 : 0.05 + Math.random() * 0.09, guts ? 1.6 + Math.random() * 0.9 : 1.1 + Math.random() * 1.0,
        );
      }
    }
    const n = opts.rain ? 6 : 3;
    const sizeMin = (opts.rain ? 0.9 : 0.55) * r, sizeMax = (opts.rain ? 2.3 : 1.25) * r;
    this.splatUnder(point, (opts.rain ? 2.4 : 1.1) * r, n, sizeMin, sizeMax);
    this.writeDrops();
    this.writeSplats();
  }

  /**
   * Upward eruption: a huge geyser of ichor drops and crab-gut lumps (the Emberclaw falling through the grinder
   * below the arena). Velocities are strong enough for both blood and guts to climb out of the grinder pit and
   * rain back over the arena floor. `point` is the eruption origin (grinder height), `up` the base upward speed.
   */
  eruption(point: THREE.Vector3, o: { radius?: number; drops?: number; guts?: number; up?: number; spread?: number } = {}) {
    const radius = o.radius ?? 12;
    const drops = o.drops ?? 180;
    const guts = o.guts ?? 48;
    const upBase = o.up ?? 34;
    const spread = o.spread ?? 12;
    for (let i = 0; i < drops; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      const sp = Math.random() * spread;
      this.addDrop(
        point.x + Math.cos(a) * r, point.y + (Math.random() - 0.5) * 5, point.z + Math.sin(a) * r,
        Math.cos(a) * sp, upBase + Math.random() * 22, Math.sin(a) * sp,
        0.09 + Math.random() * 0.26, 2.2 + Math.random() * 2.2,
      );
    }
    for (let i = 0; i < guts; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius * 0.85;
      const sp = Math.random() * spread * 0.8;
      this.addDrop(
        point.x + Math.cos(a) * r, point.y + (Math.random() - 0.5) * 5, point.z + Math.sin(a) * r,
        Math.cos(a) * sp, upBase + Math.random() * 24, Math.sin(a) * sp,
        // Big irregular lumps read as shredded crab guts among the finer blood droplets.
        0.34 + Math.random() * 0.62, 2.8 + Math.random() * 1.8,
      );
    }
    this.writeDrops();
  }

  /** Remove every live droplet and splat (respawn, warm-up cleanup). */
  clear() {
    this.drops.length = 0;
    this.splats.length = 0;
    this.writeDrops();
    this.writeSplats();
  }

  update(dt: number) {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.life -= dt;
      if (d.life <= 0 || d.pos.y < d.minY) {
        this.drops.splice(i, 1);
        continue;
      }
      d.vel.y -= bloodTuning.gravity * dt;
      d.pos.addScaledVector(d.vel, dt);
    }
    for (let i = this.splats.length - 1; i >= 0; i--) {
      this.splats[i].life -= dt;
      if (this.splats[i].life <= 0) this.splats.splice(i, 1);
    }
    this.writeDrops();
    this.writeSplats();
  }

  private addDrop(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number) {
    if (this.drops.length >= bloodTuning.dropCapacity) this.drops.shift();
    this.drops.push({ pos: new THREE.Vector3(x, y, z), vel: new THREE.Vector3(vx, vy, vz), size, life, max: life, spin: Math.random() * 6, minY: y - 100 });
  }

  /** Purple blotches on the floor beneath `point`: a downward ray picks the real surface and its normal. */
  private splatUnder(point: THREE.Vector3, spread: number, count: number, sizeMin: number, sizeMax: number) {
    const hit = this.physics.raycast({ x: point.x, y: point.y + 0.4, z: point.z }, { x: 0, y: -40, z: 0 }, GROUND_MASK);
    if (!hit) return;
    const n = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const base = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    const helper = Math.abs(n.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
    const t1 = new THREE.Vector3().crossVectors(n, helper).normalize();
    const t2 = new THREE.Vector3().crossVectors(n, t1).normalize();
    const align = new THREE.Quaternion().setFromUnitVectors(UP, n);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, d = i === 0 ? 0 : Math.sqrt(Math.random()) * spread;
      const pos = base.clone().addScaledVector(t1, Math.cos(a) * d).addScaledVector(t2, Math.sin(a) * d).addScaledVector(n, 0.02 + i * 0.004);
      const quat = new THREE.Quaternion().setFromAxisAngle(n, Math.random() * Math.PI * 2).multiply(align).normalize();
      const size = sizeMin + Math.random() * (sizeMax - sizeMin);
      if (this.splats.length >= bloodTuning.splatCapacity) this.splats.shift();
      this.splats.push({ pos, quat, size, life: bloodTuning.splatLife, max: bloodTuning.splatLife });
    }
  }

  private writeDrops() {
    const m = this.dropMesh;
    m.count = this.drops.length;
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      const s = d.size * Math.min(1, d.life / (d.max * 0.4));
      this.dummy.position.copy(d.pos);
      this.dummy.rotation.set(d.spin, d.spin * 0.7, 0);
      this.dummy.scale.set(s * 1.15, s * 0.9, s);
      this.dummy.updateMatrix();
      m.setMatrixAt(i, this.dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }

  private writeSplats() {
    const m = this.splatMesh;
    m.count = this.splats.length;
    for (let i = 0; i < this.splats.length; i++) {
      const s = this.splats[i];
      const k = Math.min(1, (s.max - s.life) / 0.12) * Math.min(1, s.life / bloodTuning.splatFade);
      this.dummy.position.copy(s.pos);
      this.dummy.quaternion.copy(s.quat);
      this.dummy.scale.set(s.size * k, 1, s.size * k);
      this.dummy.updateMatrix();
      m.setMatrixAt(i, this.dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }
}
