// Burn marks: scorch decals pinned to the surfaces a shot stops on (the Kill Process rail leaves one).
//
// Two instanced layers share one pool of slots, so a wall covered in holes stays two draw calls:
//   mark: the cooled scar, alpha blended: a soot-black core in a ragged ash-grey ring and ash cracks;
//   glow: the heat, additive, in the shot's colour: a hot core with the cracks lit, fading as it cools.
// The shape comes from two procedural DataTextures (no image files), both read from the same burn field so the
// glow sits exactly on the scar. Per-instance colour is three's InstancedMesh `instanceColor`: for the additive
// glow that is the heat (colour x strength, fading to nothing); for the scar it stays white (the texture holds
// the colour) and the mark shrinks away over its last moment.
//
// The pool is a ring: once SLOTS marks exist the oldest is overwritten. Marks are static and cheap.

import * as THREE from 'three/webgpu';

/** Marks kept at once. */
const SLOTS = 48;
/** Seconds the scar takes to shrink away at the end of its life (a pop would be noticed; a shrink isn't). */
const SHRINK = 0.6;
const TEXTURE_SIZE = 64;
const FORWARD = new THREE.Vector3(0, 0, 1);
const WHITE = new THREE.Color(1, 1, 1);
const BLACK = new THREE.Color(0, 0, 0);

/** The burn's shape at a point on the decal (-1..1 across): radius, the ragged rim at that angle, and the cracks. */
function burnShape(x: number, y: number) {
  const r = Math.hypot(x, y);
  const a = Math.atan2(y, x);
  const rim = 0.6 + 0.11 * Math.sin(a * 3 + 1.1) + 0.06 * Math.sin(a * 7 - 0.4) + 0.035 * Math.sin(a * 13 + 2);
  // Five cracks run out past the rim, each at its own angle and length
  let crack = 0;
  for (let k = 0; k < 5; k++) {
    const spoke = (k / 5) * Math.PI * 2 + 0.6 + 0.5 * Math.sin(k * 2.3);
    const reach = rim + 0.1 + 0.2 * Math.abs(Math.sin(k * 1.7));
    if (r > reach) continue;
    const across = Math.abs(Math.sin(a - spoke)) * r;
    crack = Math.max(crack, 1 - Math.min(1, across / 0.05));
  }
  return { r, rim, crack };
}

type Texel = (r: number, rim: number, crack: number, x: number, y: number) => [number, number, number, number];

/** Build a texture by walking the burn field and letting `texel` return rgba (0..255). */
function burnTexture(texel: Texel) {
  const pixels = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);
  for (let py = 0; py < TEXTURE_SIZE; py++) {
    for (let px = 0; px < TEXTURE_SIZE; px++) {
      const x = ((px + 0.5) / TEXTURE_SIZE) * 2 - 1;
      const y = ((py + 0.5) / TEXTURE_SIZE) * 2 - 1;
      const shape = burnShape(x, y);
      const [r, g, b, a] = texel(shape.r, shape.rim, shape.crack, x, y);
      const i = (py * TEXTURE_SIZE + px) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = a;
    }
  }
  const tex = new THREE.DataTexture(pixels, TEXTURE_SIZE, TEXTURE_SIZE, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace; // written as sRGB values, like a PNG would be
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The scar: a soot-black core inside a burnt ash-grey ring, with ash cracks running out past it. The ash is what
 * reads on the game's dark neon walls (a pure black mark disappears into them); on a bright surface the black core
 * shows too, so it looks burned either way.
 */
const markTexture = burnTexture((r, rim, crack, x, y) => {
  const core = 1 - THREE.MathUtils.smoothstep(r, rim * 0.5, rim * 0.95);
  const ring = THREE.MathUtils.smoothstep(r, rim * 0.42, rim * 0.72) * (1 - THREE.MathUtils.smoothstep(r, rim - 0.04, rim + 0.06));
  // Burnt-ash speckle: the rim is mottled, not a clean circle
  const grain = 0.72 + 0.28 * Math.sin(x * 37.3 + y * 24.1) * Math.sin(x * 11.7 - y * 46.3);
  const ash = Math.max(ring * grain, crack * 0.9);
  const soot = core * (0.8 + 0.2 * grain);
  const a = Math.max(soot, ash);
  // Soot is near black; ash is a warm grey so it still reads against a dark wall
  const k = (0.02 + 0.3 * Math.min(1, ash)) * 255;
  return [k * 1.04, k, k * 0.94, a * 255];
});

/** The heat: a small white-hot core, a dim halo over the scar, and the cracks at full brightness. */
const glowTexture = burnTexture((r, rim, crack) => {
  const core = 1 - THREE.MathUtils.smoothstep(r, 0.05, 0.3);
  const halo = (1 - THREE.MathUtils.smoothstep(r, rim * 0.4, rim)) * 0.5;
  return [255, 255, 255, Math.max(core, halo, crack) * 255];
});

const quad = new THREE.PlaneGeometry(1, 1);

interface Mark {
  slot: number;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  radius: number;
  age: number;
  life: number;
  /** Colour of the shot that made it. */
  color: THREE.Color;
  /** Seconds at full heat before it starts to cool, and how long the cooling takes. */
  hot: number;
  cool: number;
}

export interface ScorchOptions {
  /** Radius in meters (the rail's is about half a meter). */
  radius?: number;
  /** Seconds the mark stays on the wall. */
  life?: number;
  /** Seconds it glows at full strength before cooling. */
  hot?: number;
  /** Seconds the glow takes to cool from full to nothing. */
  cool?: number;
  /** No heat at all: a scar from the start (e.g. a weapon that doesn't burn). */
  cold?: boolean;
}

export class Decals {
  readonly object = new THREE.Group();
  private markMesh: THREE.InstancedMesh;
  private glowMesh: THREE.InstancedMesh;
  private marks: (Mark | null)[] = new Array(SLOTS).fill(null);
  private next = 0;
  private matrix = new THREE.Matrix4();
  private scale = new THREE.Vector3();
  private tint = new THREE.Color();

  constructor() {
    this.object.name = 'burn-marks';
    const markMaterial = new THREE.MeshBasicMaterial({ map: markTexture, transparent: true, depthWrite: false, opacity: 0.92, fog: false });
    const glowMaterial = new THREE.MeshBasicNodeMaterial({
      map: glowTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
    });
    this.markMesh = new THREE.InstancedMesh(quad, markMaterial, SLOTS);
    this.glowMesh = new THREE.InstancedMesh(quad, glowMaterial, SLOTS);
    this.markMesh.name = 'burn-mark';
    this.glowMesh.name = 'burn-glow';
    this.glowMesh.renderOrder = 1; // the heat draws over its own scar
    for (const mesh of [this.markMesh, this.glowMesh]) {
      mesh.count = SLOTS;
      mesh.frustumCulled = false; // instances are scattered over the level: one static bound is better than a wrong one
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.object.add(mesh);
    }
    // Empty slots are instances scaled to nothing
    this.matrix.makeScale(0, 0, 0);
    for (let i = 0; i < SLOTS; i++) {
      this.markMesh.setMatrixAt(i, this.matrix);
      this.glowMesh.setMatrixAt(i, this.matrix);
      this.markMesh.setColorAt(i, WHITE);
      this.glowMesh.setColorAt(i, BLACK);
    }
  }

  /** Burn a mark into a surface at `at` (a point on it), facing along `normal`. Returns its slot's heat handle. */
  scorch(at: THREE.Vector3, normal: THREE.Vector3, color: number, opts: ScorchOptions = {}) {
    const slot = this.next;
    this.next = (this.next + 1) % SLOTS;
    const mark: Mark = {
      slot,
      position: at.clone(),
      // Rolled at random around the surface normal so two marks in the same place don't line up
      quaternion: new THREE.Quaternion().setFromUnitVectors(FORWARD, normal.clone().normalize())
        .multiply(new THREE.Quaternion().setFromAxisAngle(FORWARD, Math.random() * Math.PI * 2)),
      radius: opts.radius ?? 0.5,
      age: 0,
      life: opts.life ?? 26,
      color: opts.cold ? BLACK.clone() : new THREE.Color(color),
      hot: opts.cold ? 0 : opts.hot ?? 1.1,
      cool: opts.cool ?? 2.6,
    };
    this.marks[slot] = mark;
    this.markMesh.setColorAt(slot, WHITE);
    this.place(mark, 0);
    this.markMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceMatrix.needsUpdate = true;
    this.markMesh.instanceColor!.needsUpdate = true;
    this.glowMesh.instanceColor!.needsUpdate = true;
    return mark;
  }

  /** Heat left at a mark's age (1 = white hot, 0 = cold). */
  private heat(mark: Mark) {
    if (mark.age <= mark.hot) return 1;
    return Math.max(0, 1 - (mark.age - mark.hot) / mark.cool);
  }

  /** Write one slot's matrices and glow colour (`heat` scales the glow). */
  private place(mark: Mark, heat: number) {
    const shrink = Math.min(1, (mark.life - mark.age) / SHRINK);
    const r = mark.radius * shrink;
    this.scale.set(r, r, r);
    this.matrix.compose(mark.position, mark.quaternion, this.scale);
    this.markMesh.setMatrixAt(mark.slot, this.matrix);
    this.glowMesh.setMatrixAt(mark.slot, this.matrix);
    // HDR so the hot part blooms; cooling multiplies it down to nothing
    this.tint.copy(mark.color).multiplyScalar(5 * heat * heat * shrink);
    this.glowMesh.setColorAt(mark.slot, this.tint);
  }

  update(dt: number) {
    let touched = false;
    for (const mark of this.marks) {
      if (!mark) continue;
      mark.age += dt;
      touched = true;
      if (mark.age >= mark.life) {
        this.marks[mark.slot] = null;
        this.matrix.makeScale(0, 0, 0);
        this.markMesh.setMatrixAt(mark.slot, this.matrix);
        this.glowMesh.setMatrixAt(mark.slot, this.matrix);
        continue;
      }
      this.place(mark, this.heat(mark));
    }
    if (!touched) return;
    this.markMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceColor!.needsUpdate = true;
  }

  /** Forget every mark (level reloads and the warm-up). */
  clear() {
    this.marks.fill(null);
    this.next = 0;
    this.matrix.makeScale(0, 0, 0);
    for (let i = 0; i < SLOTS; i++) {
      this.markMesh.setMatrixAt(i, this.matrix);
      this.glowMesh.setMatrixAt(i, this.matrix);
    }
    this.markMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceMatrix.needsUpdate = true;
  }
}
