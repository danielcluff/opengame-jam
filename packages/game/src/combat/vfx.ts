// Combat effects use shared geometry and unlit materials.
//
// Effects are pooled per kind and reused instead of disposed: disposing the last object that uses a
// render pipeline releases it in three's WebGPU backend, so the next shot would compile it again (a frame
// hitch). Pooled objects keep their pipelines alive (and the loading warm-up primes each pool).

import * as THREE from 'three/webgpu';
import {
  abs,
  atan,
  cameraPosition,
  cameraProjectionMatrix,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  length,
  materialColor,
  materialOpacity,
  max,
  mix,
  modelViewMatrix,
  normalLocal,
  normalViewGeometry,
  normalWorld,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { gridLines } from '@game/engine';

// three's TSL typings can't follow swizzles through vector math well, and some chains hit TS's union-size limit
// (the same loose `N` the engine's materials use).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;
/** Untyped `pow`: three's typings only accept float bases, but vec3.pow(vec3) is what the cube's triplanar weights need. */
const tslPow: N = pow;

type Kind = 'line' | 'burst' | 'projectile' | 'bolt' | 'crystal' | 'leak' | 'shard' | 'packet' | 'cube' | 'blastCore' | 'blastDome' | 'blastWave';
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
  /** Grow eases out over the whole life (shock waves) instead of finishing in the first half. */
  ease?: boolean;
}

const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
const discGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
const unitPlane = new THREE.PlaneGeometry(1, 1);
const shardGeo = new THREE.BufferGeometry().setAttribute('position',
  new THREE.Float32BufferAttribute([-0.8, -0.45, 0, 0.65, -0.7, 0, 0.14, 1, 0], 3));
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);
const tmpDir = new THREE.Vector3();
/** Diamond bolt: an octahedron (long axis +Z after the mesh's scale) with flat facets. */
const boltGeo = new THREE.OctahedronGeometry(1, 0);

// Soft additive plasma orb: a small bright core in its own color.
function energyMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const facing = dot(normalViewGeometry, positionViewDirection).saturate();
  mat.colorNode = (materialColor as N).rgb.mul(1.6).add(vec3(0.85).mul(facing.pow(14)));
  mat.opacityNode = smoothstep(0.05, 0.95, facing);
  return mat;
}

/**
 * Memory Leak stream head: a camera-facing glitch core. The concept's stream has a white-hot pink core torn into
 * horizontal scan slices, so the quad draws a jagged diamond blob whose rows shear sideways and drop out in bands.
 * `userData.coreSize` is the quad's half-size in meters (set by Vfx.setLeakSize).
 */
function leakCoreMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
  });
  const size: N = uniform(1);
  mat.userData.coreSize = size;
  const center: N = modelViewMatrix.mul(vec4(0, 0, 0, 1));
  const corner: N = positionGeometry.xy.mul(size.mul(2));
  mat.vertexNode = cameraProjectionMatrix.mul(vec4(center.xy.add(corner), center.z, center.w));
  const tint: N = (materialColor as N).rgb;
  const p: N = uv().sub(0.5).mul(2);
  // Each horizontal slice is shifted sideways and some slices drop out: a torn scanline core
  const row: N = floor(p.y.mul(5).add(time.mul(3.2)));
  const jitter: N = fract(sin(row.mul(12.9898)).mul(43758.5453)).sub(0.5).mul(1.05);
  const sx: N = p.x.add(jitter);
  const body: N = pow(clamp(float(1).sub(abs(sx).mul(1.1).add(abs(p.y).mul(1.4))), 0, 1), 2.0);
  const hot: N = pow(clamp(float(1).sub(abs(p.x).add(abs(p.y).mul(1.15))), 0, 1), 4.5);
  const gaps: N = step(0.28, fract(p.y.mul(4).add(time.mul(2.1))));
  const core: N = body.mul(gaps.mul(0.5).add(0.42));
  mat.colorNode = mix(tint.mul(1.6), vec3(1.0, 0.84, 1.0).mul(2.4), clamp(hot.mul(0.7).add(hot.mul(hot).mul(0.3)), 0, 1));
  mat.opacityNode = (materialOpacity as N).mul(clamp(core.add(hot.mul(0.42)), 0, 1));
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Packet Burst: the "packet" cube projectile and its blast

/**
 * A beveled cube (half-extent 0.5, so a mesh scaled by `size` has an edge of `size` m): six inset faces, twelve
 * chamfered edges and eight corner triangles, flat-shaded. Non-indexed: every triangle carries its own normal.
 */
function beveledCubeGeometry(bevel: number) {
  const a = 0.5;
  const h = a - bevel;
  const pos: number[] = [];
  const tri = (p: number[], q: number[], r: number[]) => pos.push(p[0], p[1], p[2], q[0], q[1], q[2], r[0], r[1], r[2]);
  const quad = (p: number[], q: number[], r: number[], s: number[]) => {
    tri(p, q, r);
    tri(p, r, s);
  };
  // Faces
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const s of [-1, 1]) {
      const pt = (cu: number, cv: number) => {
        const p = [0, 0, 0];
        p[axis] = s * a;
        p[u] = cu * h;
        p[v] = cv * h;
        return p;
      };
      quad(pt(-1, -1), pt(1, -1), pt(1, 1), pt(-1, 1));
    }
  }
  // Edge chamfers: the edge runs along axis w, between the faces on axes u and v
  for (let w = 0; w < 3; w++) {
    const u = (w + 1) % 3;
    const v = (w + 2) % 3;
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const pt = (cw: number, onU: boolean) => {
          const p = [0, 0, 0];
          p[w] = cw * h;
          if (onU) {
            p[u] = su * a;
            p[v] = sv * h;
          } else {
            p[u] = su * h;
            p[v] = sv * a;
          }
          return p;
        };
        quad(pt(-1, true), pt(1, true), pt(1, false), pt(-1, false));
      }
    }
  }
  // Corner triangles
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        tri([sx * a, sy * h, sz * h], [sx * h, sy * a, sz * h], [sx * h, sy * h, sz * a]);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

const cubeGeo = beveledCubeGeometry(0.085);

/** Energy veins drawn on the cube's faces (in cells, per face plane): anti-aliased glowing lines with hot nodes. */
function cubeVeins(p: N, w: N, sum: N): { veins: N; nodes: N } {
  const spots = (a: N, b: N): N => {
    const d: N = length(fract(vec2(a, b).add(0.5)).sub(0.5));
    const px: N = max(fwidth(a), fwidth(b));
    return float(1).sub(smoothstep(0, 1, d.div(max(px, 0.0001)).div(5.5)));
  };
  const veins: N = gridLines(p.zy, 1.1).mul(w.x).add(gridLines(p.xz, 1.1).mul(w.y)).add(gridLines(p.xy, 1.1).mul(w.z)).div(sum);
  const nodes: N = spots(p.y, p.z).mul(w.x).add(spots(p.x, p.z).mul(w.y)).add(spots(p.x, p.y).mul(w.z)).div(sum);
  return { veins, nodes };
}

/**
 * The packet cube's body: molten orange glass, brightest in the middle of each face, crossed by pulsing energy veins
 * and hot nodes where they meet, with a rim that catches light at grazing angles. Opaque, unlit (HDR colour drives
 * the bloom). Colour = the weapon's `color`.
 */
function cubeBodyMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const p: N = positionLocal.mul(6); // 3 cells across a face
  const w: N = tslPow(abs(normalLocal), vec3(8, 8, 8));
  const sum: N = max(w.x.add(w.y).add(w.z), 0.0001);
  const { veins, nodes } = cubeVeins(p, w, sum);
  const core: N = exp(p.y.mul(p.y).add(p.z.mul(p.z)).negate().mul(0.3)).mul(w.x)
    .add(exp(p.x.mul(p.x).add(p.z.mul(p.z)).negate().mul(0.3)).mul(w.y))
    .add(exp(p.x.mul(p.x).add(p.y.mul(p.y)).negate().mul(0.3)).mul(w.z))
    .div(sum);
  const breathe: N = sin(time.mul(6.5)).mul(0.18).add(0.82);
  const flicker: N = sin(time.mul(23).add(p.x.mul(3)).add(p.y.mul(5))).mul(0.18).add(0.82);
  // Red-hot glass body (deeper and redder than the weapon tint) stays well under 1.0 so the faces read as
  // saturated molten glass, not a bloom blob; only the narrow veins, the nodes and the rim reach bloom brightness.
  const red: N = mix(tint, vec3(1.0, 0.13, 0.02), 0.45);
  const base: N = mix(red.mul(0.05), red.mul(0.3), core.mul(0.85).add(0.1));
  const hot: N = mix(tint.mul(1.35), vec3(1.0, 0.68, 0.36).mul(1.15), 0.32);
  const view: N = cameraPosition.sub(positionWorld).normalize();
  const rim: N = pow(float(1).sub(abs(dot(normalWorld, view))), 2.6);
  mat.colorNode = base.add(hot.mul(veins.mul(1.15).add(nodes.mul(1.45)).mul(breathe).mul(flicker))).add(mix(tint, vec3(1.0, 0.55, 0.25), 0.25).mul(0.5).mul(rim));
  return mat;
}

/** Additive halo just outside the cube: transparent face-on, glowing at the silhouette. */
function cubeHaloMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const facing: N = dot(normalViewGeometry, positionViewDirection).abs().saturate();
  mat.colorNode = tint.mul(1.15).add(vec3(1.0, 0.55, 0.28).mul(0.2));
  mat.opacityNode = pow(float(1).sub(facing), 2.8).mul(0.5);
  return mat;
}

/**
 * Soft additive aura around the cube, as a camera-facing glow quad through the cube's center: the cube's opaque
 * body passes in front of it (depth test), so it never washes out the cube's faces, only glows around the
 * silhouette. Its HDR colour is what the bloom carries across a room, so the packet reads as a comet head at range.
 */
function cubeAuraMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  // view-space billboard: the mesh's view-space origin plus the quad's corners (3 cube edges across, in meters:
  // the cube's world size is a uniform set per cube, since the corners bypass the model matrix)
  const worldSize: N = uniform(1);
  mat.userData.worldSize = worldSize;
  const center: N = modelViewMatrix.mul(vec4(0, 0, 0, 1));
  const corner: N = positionGeometry.xy.mul(2.7).mul(worldSize);
  mat.vertexNode = cameraProjectionMatrix.mul(vec4(center.xy.add(corner), center.z, center.w));
  const d: N = length(uv().sub(0.5)).mul(2);
  mat.colorNode = tint.mul(2.6).add(vec3(1.0, 0.62, 0.3).mul(0.5));
  mat.opacityNode = pow(clamp(float(1).sub(d), 0, 1), 3.0).mul(0.55);
  return mat;
}

/** Orbit ring around the cube: comet-bright on one side of the orbit, a faint thread on the other. */
function orbitRingMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const head: N = pow(sin(atan(positionLocal.y, positionLocal.x)).mul(0.5).add(0.5), 3);
  mat.colorNode = mix(tint.mul(1.3), vec3(1.0, 0.78, 0.48).mul(1.9), head.mul(0.55));
  mat.opacityNode = head.mul(0.82).add(0.25);
  return mat;
}

const ARC_COUNT = 4;
const ARC_SEGMENTS = 6;

function arcGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC_COUNT * ARC_SEGMENTS * 6), 3));
  return g;
}

const blastGeo = new THREE.SphereGeometry(1, 32, 20);

/** White-hot core of the blast: a soft additive ball, brightest face-on (opacity follows `materialOpacity`). */
function blastCoreMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const facing: N = dot(normalViewGeometry, positionViewDirection).saturate();
  mat.colorNode = mix(tint.mul(1.3), vec3(1.0, 0.92, 0.8).mul(3.2), 0.55);
  mat.opacityNode = (materialOpacity as N).mul(pow(facing, 1.7));
  return mat;
}

/** Expanding shock dome: a thin, bright rim where the sphere turns away from the camera and a faint charged shell. */
function blastDomeMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const facing: N = dot(normalViewGeometry, positionViewDirection).abs().saturate();
  const rim: N = pow(float(1).sub(facing), 4.0);
  mat.colorNode = mix(tint.mul(2.0), vec3(1.0, 0.88, 0.7).mul(2.2), rim.mul(0.35));
  mat.opacityNode = (materialOpacity as N).mul(rim.mul(0.95).add(0.018));
  return mat;
}

/** Flat pressure ring running out along the surface: a bright leading band with a soft trail inside it. */
function shockWaveMaterial() {
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
  const tint: N = (materialColor as N).rgb;
  const d: N = length(uv().sub(0.5)).mul(2);
  const band: N = smoothstep(0.62, 0.84, d).mul(float(1).sub(smoothstep(0.9, 1.0, d)));
  const trail: N = smoothstep(0.1, 0.85, d).mul(0.16);
  mat.colorNode = mix(tint.mul(2.0), vec3(1.0, 0.86, 0.66).mul(2.0), band.mul(0.35));
  mat.opacityNode = (materialOpacity as N).mul(band.mul(0.9).add(trail));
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
    line: [], burst: [], projectile: [], bolt: [], crystal: [], leak: [], shard: [], packet: [], cube: [],
    blastCore: [], blastDome: [], blastWave: [],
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

  private fade(obj: THREE.Object3D, mat: FadeMat, life: number, grow?: number, velocity?: THREE.Vector3, ease = false) {
    this.effects.push({ obj, mat, life, max: life, grow, baseScale: obj.scale.x, startOpacity: mat.opacity, velocity, ease });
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
    const m = this.take('packet', () => new THREE.Mesh(sphereGeo, energyMaterial()));
    m.material.color.setHex(color);
    m.scale.setScalar(size);
    return m;
  }

  /**
   * Packet Burst projectile: the energy cube from the launcher's cradle. A beveled molten cube whose shader draws
   * pulsing energy veins and hot crossings, wrapped in an additive halo with two comet orbit rings and crackling
   * arcs. `size` = the cube's edge in meters. The caller tumbles it (Vfx.tumbleCube), moves it and calls remove().
   */
  cube(size: number, color: number) {
    const m = this.take('cube', () => {
      const body = new THREE.Mesh(cubeGeo, cubeBodyMaterial());
      const halo = new THREE.Mesh(cubeGeo, cubeHaloMaterial());
      halo.name = 'halo';
      halo.scale.setScalar(1.24);
      body.add(halo);
      const aura = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cubeAuraMaterial());
      aura.name = 'aura';
      aura.frustumCulled = false;
      body.add(aura);
      const ringGeo = new THREE.TorusGeometry(0.8, 0.03, 5, 40);
      const r1 = new THREE.Mesh(ringGeo, orbitRingMaterial());
      r1.name = 'ring1';
      r1.rotation.set(Math.PI * 0.42, 0.35, 0);
      const r2 = new THREE.Mesh(ringGeo, orbitRingMaterial());
      r2.name = 'ring2';
      r2.rotation.set(Math.PI * 0.08, -0.5, Math.PI * 0.38);
      r2.scale.setScalar(0.84);
      const arcs = new THREE.LineSegments(arcGeometry(),
        new THREE.LineBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending }));
      arcs.name = 'arcs';
      arcs.frustumCulled = false;
      body.add(r1, r2, arcs);
      return body;
    });
    m.scale.setScalar(size);
    m.userData.arcT = 0;
    const auraMat = (m.getObjectByName('aura') as THREE.Mesh | undefined)?.material as (THREE.Material & { userData: { worldSize?: { value: number } } }) | undefined;
    if (auraMat?.userData.worldSize) auraMat.userData.worldSize.value = size;
    m.traverse((o) => {
      const mat = (o as THREE.Mesh).material as (THREE.Material & { color?: THREE.Color }) | undefined;
      if (!mat?.color) return;
      mat.color.setHex(color);
      if ((o as THREE.Line).isLine) mat.color.multiplyScalar(5); // plain line material: HDR by hand
    });
    return m;
  }

  /**
   * Advance a cube projectile's tumble: spin around `axis` (unit, body space), orbit the two rings in opposite
   * senses, and refresh the crackling arcs that jump off the faces into the halo (every 45-95 ms).
   */
  static tumbleCube(m: THREE.Object3D, axis: THREE.Vector3, spin: number, dt: number) {
    m.rotateOnAxis(axis, spin * dt);
    const r1 = m.getObjectByName('ring1');
    if (r1) {
      r1.rotation.z += dt * 4.2;
      r1.rotation.y += dt * 2.6;
    }
    const r2 = m.getObjectByName('ring2');
    if (r2) {
      r2.rotation.z -= dt * 3.1;
      r2.rotation.x += dt * 3.4;
    }
    const arcs = m.getObjectByName('arcs') as THREE.LineSegments | undefined;
    if (!arcs) return;
    m.userData.arcT = ((m.userData.arcT as number | undefined) ?? 0) - dt;
    if (m.userData.arcT > 0) return;
    m.userData.arcT = 0.045 + Math.random() * 0.05;
    const pos = arcs.geometry.getAttribute('position') as THREE.BufferAttribute;
    let k = 0;
    for (let a = 0; a < ARC_COUNT; a++) {
      // A jagged arc jumping from a face out into the halo
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      const side = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).cross(dir).normalize();
      const side2 = new THREE.Vector3().crossVectors(dir, side);
      const reach = 0.78 + Math.random() * 0.42;
      let prev = dir.clone().multiplyScalar(0.48).addScaledVector(side, (Math.random() - 0.5) * 0.25).addScaledVector(side2, (Math.random() - 0.5) * 0.25);
      for (let s = 1; s <= ARC_SEGMENTS; s++) {
        const t = s / ARC_SEGMENTS;
        const jitter = s === ARC_SEGMENTS ? 0.04 : 0.17;
        const next = dir.clone().multiplyScalar(0.48 + (reach - 0.48) * t)
          .addScaledVector(side, (Math.random() - 0.5) * jitter)
          .addScaledVector(side2, (Math.random() - 0.5) * jitter);
        pos.setXYZ(k++, prev.x, prev.y, prev.z);
        pos.setXYZ(k++, next.x, next.y, next.z);
        prev = next;
      }
    }
    pos.needsUpdate = true;
  }

  /**
   * A blast in three layers, all sized from the damage `radius`: a white-hot core flash, an expanding shock dome
   * whose rim catches the light, and a flat pressure ring running out along the surface (`normal` = the surface
   * normal it was struck on). Particle fire, smoke, embers, debris and the ground ring come from the weapon's
   * `impact` effect; `color` is the weapon's colour.
   */
  blast(p: THREE.Vector3, radius: number, color: number, normal: THREE.Vector3 = UP) {
    const layer = <T extends THREE.Object3D>(kind: Kind, make: () => T, life: number, grow: number) => {
      const o = this.take(kind, make);
      const mat = (o as unknown as THREE.Mesh).material as THREE.MeshBasicNodeMaterial;
      mat.color.setHex(color);
      mat.opacity = 1;
      this.fade(o, mat as FadeMat, life, grow, undefined, true);
      return o;
    };
    const core = layer('blastCore', () => new THREE.Mesh(sphereGeo, blastCoreMaterial()), 0.2, radius * 0.55);
    core.position.copy(p);
    core.scale.setScalar(radius * 0.2);
    const dome = layer('blastDome', () => new THREE.Mesh(blastGeo, blastDomeMaterial()), 0.42, radius * 1.0);
    dome.position.copy(p);
    dome.scale.setScalar(radius * 0.1);
    const wave = layer('blastWave', () => new THREE.Mesh(discGeo, shockWaveMaterial()), 0.55, radius * 1.18);
    wave.position.copy(p).addScaledVector(normal, 0.06);
    wave.quaternion.setFromUnitVectors(UP, normal);
    wave.scale.setScalar(radius * 0.12);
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

  /**
   * Memory Leak stream head: the glitchy scanline core that rides the front of each stream packet. `size` is its
   * visual half-width in meters; the caller moves it and calls remove().
   */
  leak(size: number, color: number) {
    const m = this.take('leak', () => new THREE.Mesh(unitPlane, leakCoreMaterial()));
    const mat = m.material as unknown as THREE.MeshBasicMaterial;
    mat.color.setHex(color);
    mat.opacity = 1;
    Vfx.setLeakSize(m, size);
    return m;
  }

  static setLeakSize(m: THREE.Mesh, size: number) {
    const s = (m.material as unknown as { userData: { coreSize?: { value: number } } }).userData.coreSize;
    if (s) s.value = size;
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
      if (e.grow) {
        const k = e.ease ? 1 - (1 - t) ** 3 : Math.min(1, t * 2);
        e.obj.scale.setScalar(e.baseScale! + (e.grow - e.baseScale!) * k);
      }
      if (e.life <= 0) {
        this.remove(e.obj);
        this.effects.splice(i, 1);
      }
    }
  }
}
