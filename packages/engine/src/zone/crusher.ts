// Skybox press. Local Y=0 is the anvil's working face. All lengths are in die widths; `width` scales the press
// vertically and `CRUSHER_WIDTH_SCALE` widens its column (perimeter) horizontally without changing the height.
import * as THREE from 'three/webgpu';
import {
  abs, float, fract, fwidth, max, min, mix, mx_noise_float, normalLocal, positionLocal,
  smoothstep, step, transformNormalToView, vec2, vec3,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { safeNormalize } from '../render/safe';

const STROKE = 1.28;
const SHOE = 0.19;
const LIGHT_HALF_WIDTH = 0.085;
const LIGHT_HALF_HEIGHT = 0.011;
const SHELL_HEIGHT = 2.355;
const SHAFT_WIDTH = 0.87;
const BORE_HALF = SHAFT_WIDTH / 2 + 0.016;
const CORNER = 0.017;
export const CRUSHER_PERIOD = 17;
/** Seconds into a period when the ram reaches contact with the anvil. */
export const CRUSHER_STRIKE_T = 10;
/** Horizontal footprint multiplier (column perimeter): widens the press without scaling its height. */
export const CRUSHER_WIDTH_SCALE = 5;
const PERIOD = CRUSHER_PERIOD;
type Point = [number, number];

function octagon(width: number, cut: number): Point[] {
  const r = width / 2;
  return [[-r + cut, -r], [r - cut, -r], [r, -r + cut], [r, r - cut],
    [r - cut, r], [-r + cut, r], [-r, r - cut], [-r, -r + cut]];
}

function casting(outline: Point[], height: number) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  // Extrude away from the working face so it is the first cap on both dies.
  return new THREE.ExtrudeGeometry(shape, { depth: Math.abs(height), bevelEnabled: false })
    .rotateX(-Math.sign(height) * Math.PI / 2);
}

const steelMaterials: (THREE.MeshStandardNodeMaterial | undefined)[] = [];
function steel(powered: boolean) {
  const slot = Number(powered);
  const cached = steelMaterials[slot];
  if (cached) return cached;
  const mat = new THREE.MeshStandardNodeMaterial();
  // The amber windows and horizontal shoe joint wrap around all four flat sides.
  const p = abs(positionLocal);
  const across = min(p.x, p.z);
  const outside = smoothstep(0.47, 0.48, max(p.x, p.z));
  const wall = outside.mul(float(1).sub(abs(normalLocal.y)));
  const dy = max(fwidth(p.y), 0.0001);
  const dx = max(fwidth(across), 0.0001);
  const joint = p.y.sub(SHOE);
  const band = float(1).sub(smoothstep(dy.negate(), dy, joint));
  const seam = float(1).sub(smoothstep(0, dy.add(0.005), abs(joint))).mul(wall);
  const grain = mx_noise_float(positionLocal.mul(24));
  const body = vec3(0.068, 0.058, 0.088);
  const color = mix(body, vec3(0.059, 0.052, 0.071), band);
  mat.colorNode = color.mul(grain.mul(0.012).add(1)).mul(float(1).sub(seam.mul(0.78)));
  mat.roughness = 0.78;
  mat.metalness = 0.37;
  // A slight normal change across the joint catches light without adding a ledge.
  const slope = joint.div(dy.add(0.002)).clamp(-1, 1).mul(seam).mul(0.48).mul(positionLocal.y.sign());
  mat.normalNode = transformNormalToView(safeNormalize(normalLocal.add(vec3(0, slope, 0))));

  if (powered) {
    const x = abs(across.sub(0.315));
    const y = abs(p.y.sub(SHOE / 2));
    const window = float(1).sub(smoothstep(float(LIGHT_HALF_WIDTH).sub(dx), dx.add(LIGHT_HALF_WIDTH), x));
    const lens = float(1).sub(smoothstep(float(LIGHT_HALF_HEIGHT).sub(dy), dy.add(LIGHT_HALF_HEIGHT), y));
    const lights = vec3(3.1, 0.51, 0.012).mul(window.mul(lens));
    // Local Y is positive on the ram and negative on the anvil. Carry the hot rim
    // just over the ram's lip so it still shows when the working face is hidden.
    const spill = float(1).sub(smoothstep(0, dy.add(0.007), p.y)).mul(step(0, positionLocal.y));
    mat.emissiveNode = lights.add(vec3(1.45, 0.17, 0.004).mul(spill)).mul(wall);
  }
  return steelMaterials[slot] = mat;
}

const faceMaterials: (THREE.MeshStandardNodeMaterial | undefined)[] = [];
function workFace(hot: boolean, powered: boolean) {
  const i = (powered ? 2 : 0) + Number(hot);
  const cached = faceMaterials[i];
  if (cached) return cached;
  const mat = new THREE.MeshStandardNodeMaterial();
  const p = positionLocal.xz;
  const mill = mx_noise_float(p.mul(38)).mul(0.2);
  const edge = max(abs(p.x), abs(p.y));
  const edgeWidth = max(fwidth(edge), 0.0002);
  // Fwidth-filtered engraving remains continuous on the far machines.
  const cell = p.mul(hot ? 10 : 4).add(0.5);
  const gridDist = abs(fract(cell).sub(0.5)).div(max(fwidth(cell), vec2(0.0001)));
  const grid = float(1).sub(smoothstep(0.25, 1.25, min(gridDist.x, gridDist.y)));
  const bloomColor = vec3(1, 0.115, 0.003);
  const metal = vec3(0.078, 0.065, 0.08).mul(mill.mul(0.14).add(1));
  if (!powered) {
    // Unpowered: the machined grid stays as plain dark metal, with no glow or filaments.
    mat.colorNode = mix(metal, metal.mul(0.35), grid.mul(0.75));
  } else if (hot) {
    const rim = smoothstep(float(0.48).sub(edgeWidth), float(0.48).add(edgeWidth), edge);
    const filaments = max(rim.mul(3.6), grid.mul(1.1));
    mat.emissiveNode = bloomColor.mul(filaments.add(0.2).add(mill.mul(0.035)));
    mat.color.setHex(0xab5019);
  } else {
    mat.colorNode = mix(metal, metal.mul(0.35), grid.mul(0.75));
    const warmth = float(1).sub(smoothstep(0.04, 0.55, edge));
    mat.emissiveNode = bloomColor.mul(warmth.mul(0.18).mul(mill.mul(0.12).add(1)));
  }
  mat.roughnessNode = mill.mul(0.12).add(hot ? 0.55 : 0.38);
  mat.metalness = 0.43;
  return faceMaterials[i] = mat;
}

const DIE = octagon(1, CORNER);

function assembly(upper: boolean, parts: THREE.BufferGeometry[], powered: boolean) {
  const die = casting(DIE, upper ? SHOE : -13);
  // ExtrudeGeometry groups the two equal caps together, followed by the walls.
  // Shade the first cap as a work face and batch all of the steel into one draw.
  const faceCount = die.groups[0].count / 2;
  const geometry = mergeGeometries([die, ...parts])!;
  geometry.addGroup(0, faceCount, 0);
  geometry.addGroup(faceCount, geometry.getAttribute('position').count - faceCount, 1);
  return new THREE.Mesh(geometry, [workFace(upper, powered), steel(powered)]);
}

function buildHead(powered: boolean) {
  // Two flush C-section halves share the shoe's outer profile and wrap around the guide.
  const half: Point[] = [[0, -0.5], [0.5 - CORNER, -0.5], [0.5, -0.5 + CORNER], [0.5, 0.5 - CORNER],
    [0.5 - CORNER, 0.5], [0, 0.5], [0, BORE_HALF], [BORE_HALF, BORE_HALF],
    [BORE_HALF, -BORE_HALF], [0, -BORE_HALF]];
  const shells = [-1, 1].map(sign =>
    casting(half.map(([x, z]) => [x * sign, z]), SHELL_HEIGHT).translate(0, SHOE, 0),
  );
  const ram = assembly(true, shells, powered);
  ram.name = 'ram';
  return ram;
}

function buildFrame(powered: boolean) {
  // The guide ends inside the sleeve at every point of travel, just clear of the raised shoe.
  const bottom = STROKE + SHOE + 0.01;
  const guide = casting(octagon(SHAFT_WIDTH, 0.027), 14 - bottom).translate(0, bottom, 0);
  const frame = assembly(false, [guide], powered);
  frame.name = 'anvil-and-guide';
  return frame;
}

export class Crusher extends THREE.Group {
  private ram: THREE.Mesh;
  constructor(width: number, private phase: number, private powered = true) {
    super();
    this.scale.set(width * CRUSHER_WIDTH_SCALE, width, width * CRUSHER_WIDTH_SCALE);
    this.ram = buildHead(powered);
    this.add(buildFrame(powered), this.ram);
    this.pose(0);
  }

  pose(seconds: number) {
    if (!this.powered) {
      // Idle: parked open with the ram held at the top of its stroke.
      this.ram.position.y = STROKE;
      return;
    }
    const t = (seconds + this.phase * PERIOD) % PERIOD;
    // Accelerate from rest all the way to contact, then hold for two seconds.
    const press = THREE.MathUtils.clamp((t - 2.5) / 7.5, 0, 1) ** 2;
    const release = THREE.MathUtils.smoothstep(t, 12, PERIOD);
    this.ram.position.y = STROKE * (1 - press + release);
  }
}
