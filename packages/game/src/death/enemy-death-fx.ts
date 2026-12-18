// Lightweight world-space derez bursts for enemies (the player's richer, single-death DeathFx lives in death-fx.ts).
// A kill calls EnemyDeathFx.spawn with the killing weapon's style: pooled instanced cubes (Cube Collapse / Signal
// Lost / Bit Burn), octahedral shards (Memory Shard) or camera-facing Kill Process fizzle squares (Stack Overflow)
// peel off around the enemy's centre. Many enemies can burst in the same tick (rocket splash), so this is one pool
// of motes with a single draw call per primitive and no per-burst objects or materials.

import * as THREE from 'three/webgpu';
import { cpuHashSeed } from '@game/engine';
import { railFizzleTexture } from '../combat/rail';
import { getDeathStyle, type DeathStyleId } from './styles';

const MAX_MOTES = 900;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const { clamp } = THREE.MathUtils;
const rr = (a: number, b: number) => a + Math.random() * (b - a);
const frac = (v: number) => v - Math.floor(v);
const hash1 = (v: number) => cpuHashSeed(v);

type GeomKind = 'cube' | 'shard' | 'fizzle';
interface Mote {
  style: DeathStyleId;
  geom: GeomKind;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  angle: number;
  spin: number;
  base: THREE.Vector3;
  color: [number, number, number];
  age: number;
  delay: number;
  life: number;
  seed: number;
  fade: number;
  /** Upward (positive, embers) or downward (negative, gravity) acceleration, m/s². */
  gravity: number;
  drag: number;
  /** Sideways curl acceleration for embers, m/s². */
  turb: number;
}

export interface EnemyDeathSpawn {
  /** World-space enemy centre (body/hull middle). */
  position: THREE.Vector3;
  /** Visual half-size of the enemy, metres (drives burst spread, cube size and count). */
  radius: number;
  /** Enemy theme colour (sRGB hex) mixed into Cube Collapse and accent pixels. */
  color: number;
  style: DeathStyleId;
  /** Enemy velocity at death, partly inherited by the debris. */
  velocity?: THREE.Vector3;
}

function randomDir(): THREE.Vector3 {
  const u = Math.random() * 2 - 1;
  const a = Math.random() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return new THREE.Vector3(s * Math.cos(a), u, s * Math.sin(a));
}

export class EnemyDeathFx {
  readonly group = new THREE.Group();
  private motes: Mote[] = [];
  private readonly mat = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, toneMapped: false });
  // Alpha blending like the rail's own fizzle sprites keeps the texture's stepped lime→white pixels crisp.
  private readonly fizzleMat = new THREE.MeshBasicMaterial({
    map: railFizzleTexture(), color: 0xffffff, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  private readonly meshes: Record<GeomKind, THREE.InstancedMesh>;
  private readonly geoms: GeomKind[] = ['cube', 'shard', 'fizzle'];

  private readonly q = new THREE.Quaternion();
  private readonly q2 = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();
  private readonly col = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.group.name = 'enemy-death-fx';
    scene.add(this.group);
    const geo: Record<GeomKind, THREE.BufferGeometry> = {
      cube: new THREE.BoxGeometry(1, 1, 1),
      shard: new THREE.OctahedronGeometry(0.5, 0),
      fizzle: new THREE.PlaneGeometry(1, 1),
    };
    const make = (kind: GeomKind) => {
      const mesh = new THREE.InstancedMesh(geo[kind], kind === 'fizzle' ? this.fizzleMat : this.mat, MAX_MOTES);
      mesh.name = `enemy-death-${kind}`;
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
  }

  get count() {
    return this.motes.length;
  }

  clear() {
    this.motes.length = 0;
    for (const mesh of Object.values(this.meshes)) {
      mesh.count = 0;
      mesh.visible = false;
    }
  }

  /** Spawn the derez burst for one enemy death (pooled; oldest motes are dropped if the pool is full). */
  spawn(o: EnemyDeathSpawn) {
    const styleId = o.style;
    const style = getDeathStyle(styleId) ?? getDeathStyle('cube-collapse')!;
    const s = clamp(o.radius / 0.55, 0.65, 2.1);
    const baseCounts: Partial<Record<DeathStyleId, number>> = {
      'cube-collapse': 44, 'signal-static': 62, 'bit-burn': 46, 'stack-overflow': 44, 'memory-shard': 24, 'glitch-tear': 44,
    };
    const count = Math.round((baseCounts[styleId] ?? 44) * clamp(s, 0.7, 1.9));
    const overflow = this.motes.length + count - MAX_MOTES;
    if (overflow > 0) this.motes.splice(0, overflow);

    const pal = style.palette.map((h) => new THREE.Color(h));
    const accent = (i: number): [number, number, number] => {
      const c = pal[((i % pal.length) + pal.length) % pal.length];
      return [c.r, c.g, c.b];
    };
    const theme = new THREE.Color(o.color);
    const themeRGB: [number, number, number] = [theme.r, theme.g, theme.b];
    const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
      a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
    ];
    const bright = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];
    const inherit = o.velocity ? 1 : 0;

    for (let i = 0; i < count; i++) {
      const dir = randomDir();
      const center = o.position;
      const at = center.clone().addScaledVector(dir, o.radius * Math.cbrt(Math.random()) * 0.82);
      const m: Mote = {
        style: styleId, geom: 'cube', pos: at, vel: new THREE.Vector3(), axis: randomDir(),
        angle: rr(0, Math.PI * 2), spin: 0, base: new THREE.Vector3(), color: [1, 1, 1], age: 0,
        delay: rr(0, 0.07), life: 0.7, seed: Math.random() * 100, fade: 0.35, gravity: 0, drag: 0.8, turb: 0,
      };
      switch (styleId) {
        case 'signal-static': {
          // Memory Leak corruption: tiny hot-magenta / pink / violet pixels with cyan glitch accents and rare white sparks.
          const size = rr(0.03, 0.075) * s;
          m.base.setScalar(size);
          m.pos.copy(center).addScaledVector(dir, o.radius * Math.cbrt(Math.random()) * 0.9);
          m.vel.copy(randomDir()).multiplyScalar(rr(1.8, 4.8)).addScaledVector(dir, 0.6);
          if (o.velocity && inherit) m.vel.addScaledVector(o.velocity, 0.15);
          m.life = rr(0.22, 0.48);
          m.delay = rr(0, 0.05);
          m.fade = 0.35;
          m.gravity = -1.2;
          m.drag = 2.8;
          m.spin = rr(-18, 18);
          const r = Math.random();
          const idx = r < 0.4 ? 0 : r < 0.64 ? 1 : r < 0.82 ? 2 : r < 0.94 ? 3 : 4;
          m.color = bright(accent(idx), rr(1.8, 3.1));
          break;
        }
        case 'bit-burn': {
          // Rocket kills: embers and charred cubes peel off and rise, curling as they burn out.
          const size = rr(0.03, 0.07) * s;
          m.base.setScalar(size);
          m.vel.copy(dir).multiplyScalar(rr(0.3, 1.1));
          m.vel.y = Math.abs(m.vel.y) + rr(0.4, 1.25);
          if (o.velocity && inherit) m.vel.addScaledVector(o.velocity, 0.2);
          m.life = rr(0.6, 1.08);
          m.fade = 0.45;
          m.gravity = 1.25;
          m.drag = 1.05;
          m.turb = 1.3;
          m.spin = rr(-8, 8);
          const r = Math.random();
          if (r < 0.26) m.color = bright(mix(accent(1), [1, 0.95, 0.75], rr(0.25, 0.6)), rr(1.9, 3.2)); // hot yellow-white ember
          else if (r < 0.44) m.color = [rr(0.09, 0.2), rr(0.05, 0.1), rr(0.035, 0.06)]; // charred ash
          else m.color = bright(mix(accent(0), themeRGB, rr(0.35, 0.6)), rr(0.85, 1.15)); // enemy colour catching fire
          break;
        }
        case 'stack-overflow': {
          // Kill Process fizzle: stepped lime-white squares drift slowly outward from the enemy and shrink away.
          m.geom = 'fizzle';
          const size = rr(0.065, 0.135) * s;
          m.base.set(size, size, size);
          m.pos.copy(center).addScaledVector(dir, o.radius * Math.cbrt(Math.random()) * 0.78);
          m.vel.copy(dir).multiplyScalar(rr(0.16, 0.56));
          m.vel.y += rr(0.03, 0.18);
          if (o.velocity && inherit) m.vel.addScaledVector(o.velocity, 0.15);
          m.life = rr(0.45, 0.88);
          m.delay = rr(0, 0.12);
          m.fade = 0.62;
          m.gravity = 0;
          m.drag = 0.85;
          m.spin = rr(-1.6, 1.6);
          m.color = Math.random() < 0.22 ? [rr(0.68, 0.82), rr(0.86, 0.98), rr(0.68, 0.82)] : [rr(0.86, 1.0), rr(0.9, 1.0), rr(0.86, 0.98)];
          break;
        }
        case 'memory-shard': {
          // Buffer Overflow: angular icy shards burst outward and tumble under gravity.
          m.geom = 'shard';
          const size = rr(0.11, 0.22) * s;
          m.base.set(size * rr(0.55, 0.9), size * rr(0.95, 1.55), size * rr(0.38, 0.62));
          m.vel.copy(dir).multiplyScalar(rr(1.7, 4.2));
          m.vel.y += rr(0.8, 2.1);
          if (o.velocity && inherit) m.vel.addScaledVector(o.velocity, 0.2);
          m.life = rr(0.65, 1.0);
          m.fade = 0.5;
          m.gravity = -9.5;
          m.drag = 0.35;
          m.spin = rr(-11, 11);
          m.color = bright(mix(accent(Math.floor(rr(0, 3))), [1, 1, 1], rr(0.25, 0.55)), rr(1.1, 1.8));
          break;
        }
        default: {
          // Cube Collapse: the standard go-to. Cubes in the enemy's theme colour with cyan/white accent pixels.
          const size = rr(0.04, 0.085) * s;
          m.base.setScalar(size);
          m.vel.copy(dir).multiplyScalar(rr(0.5, 1.8));
          m.vel.y = Math.abs(m.vel.y) + rr(0.25, 0.8);
          if (o.velocity && inherit) m.vel.addScaledVector(o.velocity, 0.22);
          m.life = rr(0.55, 0.95);
          m.fade = 0.35;
          m.gravity = -6.0;
          m.drag = 0.7;
          m.spin = rr(-9, 9);
          const r = Math.random();
          if (r < 0.1) m.color = bright(accent(Math.random() < 0.6 ? 0 : 1), rr(1.3, 2.2)); // cyan/white accent
          else if (r < 0.22) m.color = [rr(0.85, 1.05), rr(0.88, 1.08), rr(0.92, 1.15)]; // pale hot pixel
          else m.color = bright(mix(themeRGB, [0.85, 0.9, 1], rr(0.0, 0.22)), rr(0.85, 1.2)); // enemy colour cubes
          break;
        }
      }
      this.motes.push(m);
    }
  }

  /** Per rendered frame. `camera` faces the fizzle squares and scan-like billboards. */
  update(dt: number, camera: THREE.Camera) {
    if (!this.motes.length) return;
    const motes = this.motes;
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i];
      if (m.delay > 0) {
        m.delay -= dt;
        continue;
      }
      m.age += dt;
      if (m.age >= m.life) {
        motes.splice(i, 1);
        continue;
      }
      m.vel.y += m.gravity * dt;
      if (m.turb) {
        m.vel.x += Math.sin(m.age * 15 + m.seed * 7) * m.turb * dt;
        m.vel.z += Math.cos(m.age * 13 + m.seed * 5) * m.turb * dt;
      }
      m.vel.multiplyScalar(Math.exp(-m.drag * dt));
      m.pos.addScaledVector(m.vel, dt);
    }
    this.pack(camera);
  }

  private pack(camera: THREE.Camera) {
    for (const geom of this.geoms) {
      const mesh = this.meshes[geom];
      const colors = mesh.instanceColor;
      if (!colors) continue;
      let n = 0;
      for (let i = 0; i < this.motes.length && n < MAX_MOTES; i++) {
        const m = this.motes[i];
        if (m.geom !== geom || m.delay > 0) continue;
        const k = Math.min(1, m.age / 0.03) * clamp((m.life - m.age) / (m.life * m.fade), 0, 1);
        if (k <= 0.001) continue;
        let shade = 1;
        if (m.style === 'signal-static') {
          shade = hash1(Math.floor(m.age * 42 + m.seed * 5) * 1.37 + m.seed) > 0.3 ? 1 : 0.08;
        } else if (m.style === 'bit-burn') {
          shade = 0.8 + 0.2 * Math.sin(m.age * 44 + m.seed * 17);
        }
        if (geom === 'fizzle') {
          this.q2.setFromAxisAngle(Z_AXIS, m.angle + m.spin * m.age);
          this.q.copy(camera.quaternion).multiply(this.q2);
          this.s.copy(m.base).multiplyScalar(k);
          this.s.z = 1;
        } else {
          this.q.setFromAxisAngle(m.axis, m.angle + m.spin * m.age);
          this.s.copy(m.base).multiplyScalar(k * shade);
        }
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
  }

  /** Loading warm-up: draw each primitive once (main.ts calls these around the warm-up render). */
  warmUp(at: THREE.Vector3, _camera: THREE.Camera) {
    this.clear();
    for (const mesh of Object.values(this.meshes)) {
      mesh.visible = true;
      mesh.count = 1;
      this.m.compose(at, this.q.identity(), this.s.set(0.3, 0.3, 0.3));
      mesh.setMatrixAt(0, this.m);
      mesh.setColorAt(0, this.col.setRGB(1.5, 1.5, 1.5));
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  warmUpEnd() {
    this.clear();
  }

  state() {
    const byStyle: Record<string, number> = {};
    for (const m of this.motes) byStyle[m.style] = (byStyle[m.style] ?? 0) + 1;
    return { motes: this.motes.length, byStyle };
  }
}
