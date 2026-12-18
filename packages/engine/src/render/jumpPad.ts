// Jump pad visuals: a dark placeholder base (round emitter for vertical pads, a wedge ramp for
// directional/target pads) plus stacked holographic chevron arrows above it in the game. The editor
// keeps showing the dotted trajectory instead of the arrows (see ZoneRuntime's jumpPad case).

import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  dot,
  float,
  fract,
  normalWorld,
  perspectiveDepthToViewZ,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  screenUV,
  sin,
  smoothstep,
  step,
  uniform,
  viewportDepthTexture,
} from 'three/tsl';
import { cycleTime, oscTime } from './clock';
import { edgeLines, hologramDepthCopy, objectTint, setGlow, setTint, sharedGlowSurface, sharedNeonSurface } from './materials';
import { safeNormalize } from './safe';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** One arrow per 20 m/s of launch speed, up to three. */
export function jumpPadArrowCount(speed: number) {
  return speed <= 20 ? 1 : speed <= 40 ? 2 : 3;
}

/** Unit chevron arrow (pointing +Y, width 1, thickness along Z); a fresh geometry per pad (entities dispose theirs). */
function jumpPadArrowGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.26);
  shape.lineTo(0.5, -0.04);
  shape.lineTo(0.5, -0.28);
  shape.lineTo(0, 0.02);
  shape.lineTo(-0.5, -0.28);
  shape.lineTo(-0.5, -0.04);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.center();
  return geo;
}

const bandClock = cycleTime(0.65);
const flicker31 = oscTime(31);
const flicker73 = oscTime(7.3);

let arrowSurface: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Holographic neon chevron: translucent flat body, bright fresnel rim and bevels, and a bright band
 * sweeping up the arrow. Static in the pad's frame (no camera-facing twist). Drawn after glass ramps
 * (renderOrder 1) and depth-tested against the opaque scene depth copy instead of the depth buffer,
 * so glass never paints over arrows in front of it (and holograms stay visible through glass).
 * Color per mesh via setTint (userData.tint); per-arrow phase via userData.holoPhase. One material
 * for every pad/color.
 */
export function sharedJumpPadArrowSurface() {
  if (arrowSurface) return arrowSurface;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthTest = false;
  m.depthWrite = false;
  m.toneMapped = false;
  const tint: N = objectTint();
  const phase: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.holoPhase as number | undefined) ?? 0);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(normalWorld, view));
  const rim: N = pow(float(1).sub(facing), 2.2);
  const rimHot: N = pow(float(1).sub(facing), 4.5);
  const band: N = smoothstep(0.8, 1.0, fract(positionLocal.y.mul(2.3).sub(bandClock).add(phase)));
  const flicker: N = float(0.95).add(sin(flicker31.add(phase.mul(5))).mul(0.035)).add(sin(flicker73.add(phase.mul(2))).mul(0.015));
  // Hidden only by opaque geometry: viewport depth copy is taken before transparent geometry (hologramDepthCopy).
  const sceneZ: N = perspectiveDepthToViewZ(viewportDepthTexture(screenUV).x, cameraNear, cameraFar);
  const shown: N = step(sceneZ.sub(0.02), positionView.z);
  const bright: N = float(0.42).add(band.mul(0.42)).add(rim.mul(1.7)).add(rimHot.mul(0.9)).mul(flicker);
  m.colorNode = tint.mul(bright).mul(shown);
  m.opacityNode = float(0.56).add(band.mul(0.18)).add(rim.mul(0.42)).add(rimHot.mul(0.24)).mul(flicker).mul(shown).clamp(0, 1);
  m.userData.shared = true;
  arrowSurface = m;
  return arrowSurface;
}

export interface JumpPadVisualOptions {
  mode: 'target' | 'angled' | 'vertical';
  radius: number;
  color: number;
  /** World-space launch velocity (direction + speed from jumpPadLaunch). */
  launch: THREE.Vector3;
  /** Pad rotation (world); the launch direction is converted into the pad's local frame. */
  rotation: THREE.Quaternion;
  /** Editor view: hide the game's holographic arrows (the editor draws the dotted arc instead). */
  editorView: boolean;
}

/** Build the pad base and, in the game, its stack of holographic direction arrows. */
export function buildJumpPadVisual(opts: JumpPadVisualOptions): THREE.Group {
  const { mode, radius: R, color, launch, rotation, editorView } = opts;
  const group = new THREE.Group();
  group.name = 'jump-pad';
  const localDir = launch.clone().normalize().applyQuaternion(rotation.clone().invert()).normalize();
  const vertical = mode === 'vertical';
  group.add(vertical ? verticalPad(Math.max(R, 0.5), color) : rampPad(Math.max(R, 0.5), color, localDir));

  const arrows = arrowStack(R, color, localDir, jumpPadArrowCount(launch.length()));
  arrows.userData.gameOnly = true;
  arrows.visible = !editorView;
  group.add(arrows);
  return group;
}

function darkPart(geo: THREE.BufferGeometry, color: number, edges = true) {
  const mesh = new THREE.Mesh(geo, sharedNeonSurface({ plain: true }));
  setTint(mesh, color);
  if (edges) mesh.add(edgeLines(geo, color, 40));
  return mesh;
}

/** Merge transformed box parts into one geometry (one draw call for a pad's rails/clamps). */
function mergedBoxes(box: (i: number, matrix: THREE.Matrix4) => THREE.Matrix4, count: number) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const g = new THREE.BoxGeometry(1, 1, 1);
    g.applyMatrix4(box(i, new THREE.Matrix4()));
    parts.push(g);
  }
  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return merged;
}

/** Round emitter: dark base disc, glowing concentric rings, clamped outer segments and top glow slits. */
function verticalPad(R: number, color: number) {
  const g = new THREE.Group();
  g.name = 'vertical-pad';

  g.add(darkPart(new THREE.CylinderGeometry(R, R, 0.2, 40), color));
  const well = darkPart(new THREE.CylinderGeometry(R * 0.68, R * 0.68, 0.05, 40), color);
  well.position.y = 0.085;
  g.add(well);

  const ring = (inner: number, outer: number, y: number, brightness: number) => {
    const m = setGlow(new THREE.Mesh(new THREE.RingGeometry(R * inner, R * outer, 48).rotateX(-Math.PI / 2), sharedGlowSurface()), color, brightness);
    m.position.y = y;
    g.add(m);
    return m;
  };
  ring(0.72, 0.82, 0.115, 2.4);
  ring(0.46, 0.5, 0.115, 1.3);
  ring(0.14, 0.19, 0.115, 1.7);

  const clampPose = (i: number, matrix: THREE.Matrix4) => {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const pos = new THREE.Vector3(Math.cos(a) * R * 0.87, 0.085, Math.sin(a) * R * 0.87);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 - a);
    return matrix.compose(pos, q, new THREE.Vector3(1, 1, 1));
  };
  const clampAt = (i: number, matrix: THREE.Matrix4) => clampPose(i, matrix).scale(new THREE.Vector3(R * 0.26, 0.17, R * 0.22));
  g.add(darkPart(mergedBoxes(clampAt, 8), color));
  const slitAt = (i: number, matrix: THREE.Matrix4) => {
    clampPose(i, matrix);
    const offset = new THREE.Matrix4().makeTranslation(0, 0.09, R * 0.025);
    return matrix.multiply(offset).scale(new THREE.Vector3(R * 0.14, 0.025, R * 0.035));
  };
  g.add(setGlow(new THREE.Mesh(mergedBoxes(slitAt, 8), sharedGlowSurface()), color, 2.6));
  return g;
}

/** Directional ramp: low lip at the back (+Z), rising to a high launch edge at the front (-Z). */
function rampPad(R: number, color: number, localDir: THREE.Vector3) {
  const g = new THREE.Group();
  g.name = 'ramp-pad';
  const f = new THREE.Vector3(localDir.x, 0, localDir.z);
  if (f.lengthSq() < 1e-4) f.set(0, 0, -1);
  f.normalize();
  g.rotation.y = Math.atan2(-f.x, -f.z);

  const w = R * 1.45;
  const len = R * 1.7;
  const y0 = -0.06;
  const h = Math.max(0.3, R * 0.34);
  const rise = h - y0;

  // Wedge: triangular profile in (z, y), extruded across the width (X).
  const shape = new THREE.Shape();
  shape.moveTo(len / 2, y0);
  shape.lineTo(-len / 2, y0);
  shape.lineTo(-len / 2, h);
  shape.closePath();
  const wedge = new THREE.ExtrudeGeometry(shape, {
    depth: w,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.025,
    bevelSegments: 1,
    curveSegments: 1,
  });
  wedge.translate(0, 0, -w / 2);
  wedge.rotateY(-Math.PI / 2);
  wedge.computeVertexNormals();
  g.add(darkPart(wedge, color));

  // Glowing rail loop on the slope (two side rails + two cross bars) and a lip strip at the low end,
  // merged into one mesh.
  const slopeLen = Math.hypot(len, rise);
  const slopeQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.atan2(rise, len));
  const slopeAt = new THREE.Matrix4().compose(new THREE.Vector3(0, (h + y0) / 2, 0), slopeQ, new THREE.Vector3(1, 1, 1));
  const inset = Math.max(0.14, R * 0.09);
  const rail = Math.max(0.05, R * 0.035);
  const railLen = slopeLen - inset * 2;
  const crossLen = w - inset * 2 - rail;
  const bars = [
    { size: [rail, 0.03, railLen], at: [-(w / 2 - inset), 0.012, 0], slope: true },
    { size: [rail, 0.03, railLen], at: [w / 2 - inset, 0.012, 0], slope: true },
    { size: [crossLen, 0.03, rail], at: [0, 0.012, -(slopeLen / 2 - inset)], slope: true },
    { size: [crossLen, 0.03, rail], at: [0, 0.012, slopeLen / 2 - inset], slope: true },
    { size: [w * 0.46, 0.06, 0.03], at: [0, 0.08, len / 2 + 0.02], slope: false },
  ];
  const railsGeo = mergedBoxes((i, m) => {
    const b = bars[i];
    if (b.slope) m.copy(slopeAt);
    m.multiply(new THREE.Matrix4().makeTranslation(b.at[0], b.at[1], b.at[2]));
    return m.scale(new THREE.Vector3(b.size[0], b.size[1], b.size[2]));
  }, bars.length);
  g.add(setGlow(new THREE.Mesh(railsGeo, sharedGlowSurface()), color, 2.0));
  return g;
}

/** Stacked holographic chevrons pointing along `localDir`, centered above the pad. */
function arrowStack(R: number, color: number, localDir: THREE.Vector3, count: number) {
  const dir = localDir.clone().normalize();
  const f = new THREE.Vector3(dir.x, 0, dir.z);
  if (f.lengthSq() < 1e-4) f.set(0, 0, -1);
  f.normalize();
  const side = new THREE.Vector3(-f.z, 0, f.x);
  const depth = new THREE.Vector3().crossVectors(side, dir).normalize();
  const group = new THREE.Group();
  group.name = 'jump-pad-arrows';
  group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, dir, depth));
  // Lift the stack off the pad; the first arrow then starts further along the launch direction too,
  // so it clears the pad body and ramp even on shallow pads.
  group.position.y = R * 0.42;

  const S = R * 1.4;
  const spacing = S * 0.82;
  const geo = jumpPadArrowGeometry();
  const mat = sharedJumpPadArrowSurface();
  for (let i = 0; i < count; i++) {
    const arrow = new THREE.Mesh(geo, mat);
    setTint(arrow, color);
    arrow.scale.setScalar(S);
    arrow.position.y = S * 0.8 + i * spacing;
    arrow.userData.holoPhase = i * 0.27;
    arrow.renderOrder = 1; // after glass ramps; depth is tested against the opaque copy in the shader
    group.add(arrow);
  }
  group.add(hologramDepthCopy()); // copies opaque depth before transparents (renderOrder -10)
  return group;
}
