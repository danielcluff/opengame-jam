// Combat effects use shared geometry and unlit materials.
//
// Effects are pooled per kind and reused instead of disposed: disposing the last object that uses a
// render pipeline releases it in three's WebGPU backend, so the next shot would compile it again (a frame
// hitch). Pooled objects keep their pipelines alive (and the loading warm-up primes each pool).

import * as THREE from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  materialColor,
  materialOpacity,
  max,
  mix,
  normalLocal,
  normalViewGeometry,
  normalWorld,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  time,
  uniform,
  vec3,
} from 'three/tsl';
import { gridLines } from '@game/engine';

// three's TSL typings can't follow swizzles through vector math well, and some chains hit TS's union-size limit
// (the same loose `N` the engine's materials use).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

type Kind = 'line' | 'burst' | 'projectile' | 'bolt' | 'crystal' | 'flame' | 'patch' | 'shard' | 'packet' | 'blast';
type FadeMat = THREE.Material & { opacity: number; color: THREE.Color };

interface Effect {
  obj: THREE.Object3D;
  mat: FadeMat;
  life: number;
  max: number;
  grow?: number;
  baseScale?: number;
  startOpacity: number;
  velocity?: THREE.Vector3;
}

const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
const discGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
const shardGeo = new THREE.BufferGeometry().setAttribute('position',
  new THREE.Float32BufferAttribute([-0.8, -0.45, 0, 0.65, -0.7, 0, 0.14, 1, 0], 3));
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);
const tmpDir = new THREE.Vector3();
/** Diamond bolt: an octahedron (long axis +Z after the mesh's scale) with flat facets. */
const boltGeo = new THREE.OctahedronGeometry(1, 0);

// Fade the silhouette of each energy volume. Overlapping flames share a soft edge,
// while a single plasma orb keeps a small bright core in its own color.
function energyMaterial(kind: 'flame' | 'packet') {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const facing = dot(normalViewGeometry, positionViewDirection).saturate();
  if (kind === 'flame') {
    const ripple = sin(positionWorld.y.mul(15).add(positionWorld.x.mul(9)).sub(time.mul(10)));
    mat.opacityNode = (materialOpacity as N).mul(facing.pow(2.4)).mul(ripple.mul(0.15).add(0.7));
  } else {
    mat.colorNode = (materialColor as N).rgb.mul(1.6).add(vec3(0.85).mul(facing.pow(14)));
    mat.opacityNode = smoothstep(0.05, 0.95, facing);
  }
  return mat;
}

/**
 * A crystal shard: an irregular five-sided prism twisted along its length, a long needle in front (+Z) and a short
 * point behind, so it reads as broken crystal rather than as a primitive. 20 flat facets; the materials that draw it
 * are unlit, so the facet look comes from the texture.
 */
function crystalGeometry() {
  const ring: [number, number][] = [
    [0.02, 0.25],
    [-0.22, 0.16],
    [-0.2, -0.14],
    [0.06, -0.25],
    [0.24, -0.04],
  ];
  const twist = 0.34; // the lower ring is turned and pulled in: faceted, not a straight prism
  const c = Math.cos(twist);
  const s = Math.sin(twist);
  const waist = ring.map(([x, y]) => [x, y, 0.2]); // the widest section sits back from the tip
  const root = ring.map(([x, y]) => [(x * c - y * s) * 0.58, (x * s + y * c) * 0.58, -0.18]);
  const tip = [0.03, 0, 1];
  const tail = [0, 0, -0.42];
  const positions: number[] = [];
  const uvs: number[] = [];
  const push = (p: number[], u: number, v: number) => {
    positions.push(p[0], p[1], p[2]);
    uvs.push(u, v);
  };
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ua = i / n;
    const ub = (i + 1) / n;
    const um = (ua + ub) / 2;
    // Front bevel (tip down to the waist), the sides, then the back bevel (root to the tail point)
    push(tip, um, 1);
    push(waist[i], ua, 0.6);
    push(waist[j], ub, 0.6);
    push(waist[i], ua, 0.6);
    push(root[j], ub, 0.22);
    push(waist[j], ub, 0.6);
    push(waist[i], ua, 0.6);
    push(root[i], ua, 0.22);
    push(root[j], ub, 0.22);
    push(tail, um, 0);
    push(root[j], ub, 0.22);
    push(root[i], ua, 0.22);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * The shard's emissive texture (uv: u around it, v 0 at the tail to 1 at the tip): amber facets with growth bands,
 * going white-hot toward the tip. Drawn unlit by an over-bright, untonemapped material, so the texture is the shard's
 * glow and its brightest texels drive the bloom.
 */
function crystalTexture() {
  const w = 32;
  const h = 64;
  const amber = [255, 138, 30];
  const hot = [255, 240, 205];
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const bands = 0.76 + 0.24 * Math.sin(v * 46 + Math.sin(v * 11) * 2);
    const white = Math.min(1, v ** 3 * 1.3);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const facet = 0.7 + 0.3 * Math.abs(Math.cos(u * Math.PI * 4 + 0.4)); // four faces around it
      const k = Math.min(1, (0.32 + 0.68 * v) * bands * facet);
      const i = (y * w + x) * 4;
      data[i] = Math.round((amber[0] + (hot[0] - amber[0]) * white) * k);
      data[i + 1] = Math.round((amber[1] + (hot[1] - amber[1]) * white) * k);
      data[i + 2] = Math.round((amber[2] + (hot[2] - amber[2]) * white) * k);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace; // written as sRGB values, like a PNG would be
  tex.wrapS = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const crystalGeo = crystalGeometry();
const crystalTex = crystalTexture();
/** Objects kept per kind; beyond this, finished effects are disposed (others of the kind keep the pipeline). */
const POOL_MAX = 200;

export class Vfx {
  private effects: Effect[] = [];
  private drains: { liquid: THREE.Object3D; start: THREE.Vector3; end: THREE.Vector3; age: number }[] = [];
  private pools: Record<Kind, THREE.Object3D[]> = {
    line: [], burst: [], projectile: [], bolt: [], crystal: [], flame: [], patch: [], shard: [], packet: [], blast: [],
  };

  constructor(readonly scene: THREE.Scene) {}

  private take<T extends THREE.Object3D>(kind: Kind, make: () => T): T {
    const o = (this.pools[kind].pop() as T | undefined) ?? make();
    o.userData.vfxKind = kind;
    o.position.set(0, 0, 0);
    o.quaternion.identity();
    o.scale.setScalar(1);
    o.visible = true;
    this.scene.add(o);
    return o;
  }

  private fade(obj: THREE.Object3D, mat: FadeMat, life: number, grow?: number, velocity?: THREE.Vector3) {
    this.effects.push({ obj, mat, life, max: life, grow, baseScale: obj.scale.x, startOpacity: mat.opacity, velocity });
  }

  line(a: THREE.Vector3, b: THREE.Vector3, color: number, life = 0.08, opacity = 1) {
    const line = this.take(
      'line',
      () =>
        new THREE.Line(
          new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3)),
          new THREE.LineBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false }),
        ),
    );
    const pos = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, a.x, a.y, a.z);
    pos.setXYZ(1, b.x, b.y, b.z);
    pos.needsUpdate = true;
    line.geometry.computeBoundingSphere();
    const mat = line.material as THREE.LineBasicMaterial;
    mat.color.set(color);
    mat.opacity = opacity;
    this.fade(line, mat, life);
  }

  burst(p: THREE.Vector3, radius: number, color: number, life = 0.3) {
    const m = this.take('burst', () => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false })));
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.color.set(color);
    mat.opacity = 0.9;
    m.position.copy(p);
    m.scale.setScalar(radius * 0.3);
    this.fade(m, mat, life, radius);
  }

  shard(position: THREE.Vector3, velocity: THREE.Vector3, size: number, color: number) {
    const mesh = this.take('shard', () => new THREE.Mesh(shardGeo,
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })));
    mesh.position.copy(position);
    mesh.rotation.set(velocity.y, velocity.x, velocity.z);
    mesh.scale.setScalar(size);
    mesh.material.color.setHex(color);
    mesh.material.opacity = 1;
    this.fade(mesh, mesh.material, 1.35, undefined, velocity.clone());
  }

  drain(source: THREE.Object3D, end: THREE.Vector3) {
    source.updateWorldMatrix(true, false);
    const liquid = source.clone();
    liquid.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry = obj.geometry.clone();
      if (typeof obj.userData.tint === 'number') obj.userData.tint = new THREE.Color(obj.userData.tint);
    });
    source.matrixWorld.decompose(liquid.position, liquid.quaternion, liquid.scale);
    this.scene.add(liquid);
    this.drains.push({ liquid, start: liquid.position.clone(), end, age: 0 });
  }

  /** A mesh that follows a projectile; caller moves it and calls remove(). */
  projectile(size: number, color: number) {
    const m = this.take('projectile', () => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ toneMapped: false })));
    (m.material as THREE.MeshBasicMaterial).color.set(color);
    m.scale.setScalar(size);
    return m;
  }

  /** Player plasma only. Enemy telegraphs keep their solid silhouette. */
  packet(size: number, color: number) {
    const m = this.take('packet', () => new THREE.Mesh(sphereGeo, energyMaterial('packet')));
    m.material.color.setHex(color);
    m.scale.setScalar(size);
    return m;
  }

  /**
   * An energy bolt that follows a projectile: an elongated diamond (white-hot core inside a colored glow shell),
   * pointing along `dir`. `size` = half its width; it's 7x as long. Caller moves it (aimBolt to turn it) and
   * calls remove().
   */
  bolt(size: number, color: number, dir: THREE.Vector3) {
    const m = this.take('bolt', () => {
      const core = new THREE.Mesh(boltGeo, new THREE.MeshBasicMaterial({ toneMapped: false }));
      const shell = new THREE.Mesh(boltGeo, new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending }));
      shell.name = 'shell';
      shell.scale.set(2.2, 2.2, 1.35);
      core.add(shell);
      return core;
    });
    // HDR colors (above 1) so the bloom pass makes it glow
    (m.material as THREE.MeshBasicMaterial).color.set(0xfff1c8).multiplyScalar(6);
    const shell = m.getObjectByName('shell') as THREE.Mesh;
    const shellMat = shell.material as THREE.MeshBasicMaterial;
    shellMat.color.set(color).multiplyScalar(3);
    shellMat.opacity = 0.55;
    m.scale.set(size * 0.55, size * 0.55, size * 3.5);
    Vfx.aimBolt(m, dir);
    return m;
  }

  static aimBolt(m: THREE.Object3D, dir: THREE.Vector3) {
    m.quaternion.setFromUnitVectors(FORWARD, tmpDir.copy(dir).normalize());
  }

  /**
   * A crystal shard projectile: the emissive splinter plus an additive glow shell around it. `size` is its width; it's
   * about 1.9x as long and points along `dir` (long axis +Z). Caller moves it (aim it with `aimBolt`) and calls remove().
   */
  crystal(size: number, color: number, dir: THREE.Vector3) {
    const m = this.take('crystal', () => {
      const shard = new THREE.Mesh(crystalGeo, new THREE.MeshBasicMaterial({ map: crystalTex, toneMapped: false }));
      const shell = new THREE.Mesh(crystalGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending }));
      shell.name = 'shell';
      shell.scale.set(1.7, 1.7, 1.25);
      shard.add(shell);
      return shard;
    });
    // Slightly over 1 so the hot tip blooms, but not so bright that the facets wash out into a blob
    (m.material as THREE.MeshBasicMaterial).color.set(color).multiplyScalar(1.25);
    const shell = m.getObjectByName('shell') as THREE.Mesh;
    const shellMat = shell.material as THREE.MeshBasicMaterial;
    shellMat.color.set(color).multiplyScalar(0.9);
    shellMat.opacity = 0.26;
    m.scale.set(size, size, size * 1.9);
    Vfx.aimBolt(m, dir);
    return m;
  }

  flame(size: number, color: number) {
    const m = this.take('flame', () => new THREE.Mesh(sphereGeo, energyMaterial('flame')));
    m.material.color.setHex(color);
    m.material.opacity = 0.55;
    m.scale.setScalar(size);
    return m;
  }

  patch(p: THREE.Vector3, normal: THREE.Vector3, radius: number, color: number) {
    const m = this.take(
      'patch',
      () =>
        new THREE.Mesh(
          discGeo,
          new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        ),
    );
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.color.set(color);
    mat.opacity = 0.5;
    m.position.copy(p).addScaledVector(normal, 0.05);
    m.quaternion.setFromUnitVectors(UP, normal);
    m.scale.setScalar(radius);
    return m;
  }

  /** Done with an effect object: back to its pool. */
  remove(obj: THREE.Object3D) {
    obj.removeFromParent();
    const kind = obj.userData.vfxKind as Kind | undefined;
    if (kind && this.pools[kind].length < POOL_MAX) {
      this.pools[kind].push(obj);
      return;
    }
    ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
    if ((obj as THREE.Line).isLine) (obj as THREE.Line).geometry.dispose();
  }

  update(dt: number) {
    for (let i = this.drains.length - 1; i >= 0; i--) {
      const drain = this.drains[i];
      drain.age += dt;
      const t = Math.min(drain.age / 1.1, 1);
      drain.liquid.position.lerpVectors(drain.start, drain.end, t * t);
      drain.liquid.scale.set(1 - t * t, (1 - t) ** 2, 1 - t * t);
      if (t < 1) continue;
      drain.liquid.removeFromParent();
      drain.liquid.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      this.drains.splice(i, 1);
    }
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.life -= dt;
      const t = 1 - Math.max(e.life, 0) / e.max;
      if (e.velocity) {
        e.velocity.y -= 18 * dt;
        e.obj.position.addScaledVector(e.velocity, dt);
        e.obj.rotateX(2.5 * dt);
        e.obj.rotateY(1.5 * dt);
      }
      e.mat.opacity = e.startOpacity * (1 - t);
      if (e.grow) e.obj.scale.setScalar(e.baseScale! + (e.grow - e.baseScale!) * Math.min(1, t * 2));
      if (e.life <= 0) {
        this.remove(e.obj);
        this.effects.splice(i, 1);
      }
    }
  }
}
