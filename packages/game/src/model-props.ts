// Streamed glTF set pieces (`model` zone entity): big static models placed in a zone, e.g. the giant Disintegrator
// weapon platform. The model streams with its zone (assetProvider) and is attached to the entity's runtime object
// once it has loaded, scaled by `scale`. The runtime builds only an editor outline for it; rebuilding the entity
// (live edits) gives a new object, which gets a fresh clone on the next sync.
//
// Materials: the shell gets the cel character material (like the held guns, so the platform reads as the same
// weapon family), `ContainmentGlass` the same with its glTF opacity, and `EnergyCore` the animated lightning core
// below (unlit, additive, TSL).

import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cos, cross, dot, exp, float, length, modelViewMatrix, mx_noise_float, normalView, normalize,
  positionGeometry, positionLocal, positionView, pow, sin, smoothstep, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { addCharacterOutlines, oscTime, pbrCharacterMaterial, type World, type Entity } from '@game/engine';
import { assets, warmModel, type AssetProvider, type GLTF } from './assets';
import platformUrl from '../../../art/optimized/weapons/disintegrator-platform-game.glb?url';
import skyClawUrl from '../../../art/optimized/weapons/sky-claw-game.glb?url';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const MODEL_URLS: Record<string, string> = {
  disintegratorPlatform: platformUrl,
  skyClaw: skyClawUrl,
};

/** Live tuning (`__sandbox.modelProps.coreLook`). */
export const platformCoreLook = {
  body: uniform(new THREE.Color(0.9, 0.3, 0.03)),
  bodyHot: uniform(new THREE.Color(1, 0.55, 0.12)),
  bolt: uniform(new THREE.Color(1, 0.82, 0.5)),
  /** Body glow, and how much brighter it is where the core faces the camera. */
  bodyGain: uniform(0.35),
  centerGain: uniform(0.9),
  boltGain: uniform(4),
  /** Noise frequency (model units: the file is ~1 m long) and how stretched the arcs are along the barrel. */
  freq: uniform(34),
  stretch: uniform(0.22),
  width: uniform(0.018),
  /** 1 = powered, 0 = dark (after the platform fires): scales the shell's emissive accents, the glass and the core. */
  power: uniform(1),
  /** 0..1 build-up before a shot: the core flares and its arcs thicken. */
  charge: uniform(0),
};
const SHELL_GLOW = 1.4;
/**
 * Sky claw (gc-backdrop): drawn as a dark silhouette in the clouds. `detail` = how much of its painted texture shows
 * through; `power` scales its (dead) light strips' emission map, 0 = powered down for good.
 */
export const skyClawLook = {
  silhouette: uniform(new THREE.Color(0x0b0712)),
  detail: uniform(0.05),
  power: uniform(0),
  /** 0..1 opacity: ramps up over `fadeIn` s each time the claw is attached, so it never pops in. */
  fade: uniform(1),
  fadeIn: 1,
};
function skyClawMaterial(src: THREE.MeshStandardMaterial) {
  const L = skyClawLook;
  const m = new THREE.MeshBasicNodeMaterial({ name: 'SkyClawSilhouette' });
  const paint: N = src.map ? texture(src.map).rgb : vec3(0.3);
  const glow: N = src.emissiveMap ? texture(src.emissiveMap).rgb.mul(L.power).mul(2) : vec3(0);
  m.colorNode = (L.silhouette as N).add(paint.mul(L.detail)).add(glow);
  // Always transparent (one pipeline: fading never recompiles), but it writes depth and draws before the
  // transparent fog volumes (mesh renderOrder -3 vs the fog's -2), which read the scene depth, so at full opacity
  // it acts opaque and the ceiling fog veils it.
  m.transparent = true;
  m.depthWrite = true;
  m.opacityNode = L.fade as N;
  return m;
}
const OUTLINE_COLOR = 0x1d1408;

let coreMaterial: THREE.MeshBasicNodeMaterial | null = null;
/** The lightning core: two ridged noise layers stretched along the barrel axis (local X), drifting in a loop. */
function energyCoreMaterial() {
  if (coreMaterial) return coreMaterial;
  const L = platformCoreLook;
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const p: N = positionLocal;
  const q: N = vec3(p.x.mul(L.stretch), p.y, p.z).mul(L.freq);
  // Seamless loops: the sample point circles through noise space instead of sliding forever
  const a: N = oscTime(0.37);
  const b: N = oscTime(-0.23);
  const n1: N = mx_noise_float(q.add(vec3(cos(a).mul(2.5), sin(a).mul(2.5), 0)));
  const n2: N = mx_noise_float(q.mul(2.06).add(vec3(0, cos(b).mul(3), sin(b).mul(3))));
  const ridge = (n: N, w: N): N => float(1).sub(smoothstep(0, w, abs(n)));
  const width: N = (L.width as N).mul(float(1).add((L.charge as N).mul(1.6)));
  const bolts: N = ridge(n1, width).add(ridge(n2, width.mul(0.67)).mul(0.45)).clamp(0, 1);
  const facing: N = abs(dot(normalView, normalize(positionView.negate())));
  const center: N = pow(facing, 2.5);
  const body: N = (L.body as N).mix(L.bodyHot, center).mul(float(L.bodyGain).add(center.mul(L.centerGain)));
  const flare: N = float(1).add((L.charge as N).mul(3));
  m.colorNode = body.add((L.bolt as N).mul(bolts).mul(L.boltGain)).mul(flare).mul(L.power);
  m.toneMapped = true;
  coreMaterial = m;
  return m;
}

/** The platform's shot (`ModelProps.fire`): charge-up, beam, then it powers down for good. Seconds. */
export const platformFireTuning = {
  /** Build-up: the muzzle flare grows and arcs crackle off the barrel (matches the 7.2 s charge-up sound). */
  charge: 7.2,
  beam: 5,
  /** Glow fade-out after the beam. */
  powerDown: 2.5,
  /** Beam radius in model units (× the entity's scale). */
  radius: 0.05,
  /** Muzzle flare radius at full charge, model units (0.14 × 80 ≈ 11 m). */
  flare: 0.14,
  /** Arcs at full charge, their length range (model units) and how long one bolt holds (s). */
  arcs: 16,
  arcLength: [0.12, 0.34] as [number, number],
  arcHold: [0.04, 0.12] as [number, number],
  /** Arc ribbon width, model units. */
  arcWidth: 0.006,
};
/** Saved once the deck console fires the platform: it stays dark (and the console's button dim) for good. */
export const DISINTEGRATOR_FIRED_FLAG = 'disintegrator-fired';
/** Muzzle tip in model units (barrel along -X). */
const MUZZLE_X = -0.478;
/** Barrel radius at the muzzle (model units), where the crawling arcs run. */
const BARREL_R = 0.055;

const beamLook = { amount: uniform(0), color: uniform(new THREE.Color(1, 0.55, 0.12)) };
function beamMaterial(core: boolean) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  // Rim-bright tube (a hot white core inside an amber sheath) that crawls along its length
  const facing: N = abs(dot(normalView, normalize(positionView.negate())));
  const crawl: N = mx_noise_float(vec3(positionLocal.y.mul(9).sub(oscTime(9).mul(3)), positionLocal.x.mul(2), positionLocal.z.mul(2))).mul(0.35).add(1);
  const tint: N = core ? vec3(1, 0.93, 0.8).mul(4) : (beamLook.color as N).mul(2.2);
  m.colorNode = tint.mul(core ? facing : pow(float(1).sub(facing), 0.6).mul(0.7).add(0.3)).mul(crawl).mul(beamLook.amount);
  return m;
}

/** Muzzle flare: `size` m radius, `glow` brightness, `flicker` 0..1 crackle. */
const flareLook = { size: uniform(0), glow: uniform(0), flicker: uniform(0) };
/** Camera-facing quad at the muzzle (view-space billboard): soft amber bloom, a white-hot core, a long streak. */
function flareMaterial(core: boolean) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: !core, blending: THREE.AdditiveBlending });
  const center: N = modelViewMatrix.mul(vec4(0, 0, 0, 1));
  const corner: N = positionGeometry.xy.mul(2).mul(flareLook.size).mul(core ? vec2(1.6, 1) : vec2(1, 1));
  m.vertexNode = cameraProjectionMatrix.mul(vec4(center.xy.add(corner), center.z, center.w));
  const q: N = uv().sub(0.5).mul(2);
  const d: N = length(q);
  const shimmer: N = mx_noise_float(vec3(q.mul(5), oscTime(2.3).mul(4))).mul(flareLook.flicker).mul(0.6).add(1);
  if (core) {
    // Anamorphic streak + a tight white core: what reads as "too bright to look at"
    const streak: N = exp(abs(q.y).mul(-26)).mul(float(1).sub(abs(q.x)).clamp(0, 1).pow(2));
    const hot: N = pow(float(1).sub(d.mul(1.6)).clamp(0, 1), 6);
    m.colorNode = vec3(1, 0.9, 0.72).mul(hot.mul(6).add(streak.mul(2))).mul(flareLook.glow).mul(shimmer);
  } else {
    const soft: N = pow(float(1).sub(d).clamp(0, 1), 2.4);
    const halo: N = pow(float(1).sub(d).clamp(0, 1), 9);
    m.colorNode = vec3(1, 0.5, 0.1).mul(soft.mul(0.9)).add(vec3(1, 0.8, 0.5).mul(halo.mul(2.2))).mul(flareLook.glow).mul(shimmer);
  }
  return m;
}

/** Electric arcs: ribbons built on the CPU as centre lines, widened toward the camera in the vertex shader. */
function arcMaterial() {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const side: N = attribute('aSide', 'float');
  const tangent: N = attribute('aTangent', 'vec3');
  const width: N = attribute('aWidth', 'float');
  const glow: N = attribute('aGlow', 'float');
  // The mesh sits at the (identity) zone root, so local = world
  const view: N = normalize(cameraPosition.sub(positionLocal));
  m.positionNode = positionLocal.add(normalize(cross(tangent, view)).mul(width).mul(side));
  const across: N = float(1).sub(abs(side));
  m.colorNode = vec3(1, 0.55, 0.15).mul(across.mul(4)).add(vec3(1, 0.95, 0.85).mul(pow(across, 3).mul(10))).mul(glow);
  return m;
}

const ARC_MAX = 24;
const ARC_POINTS = 12;

class Arcs {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private tan: Float32Array;
  private wid: Float32Array;
  private glow: Float32Array;
  private hold = new Float32Array(ARC_MAX);
  private seed = 0x5eed;
  onArc?: (at: THREE.Vector3) => void;

  constructor() {
    const verts = ARC_MAX * ARC_POINTS * 2;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(verts * 3);
    this.tan = new Float32Array(verts * 3);
    this.wid = new Float32Array(verts);
    this.glow = new Float32Array(verts);
    const side = new Float32Array(verts);
    for (let i = 0; i < verts; i++) side[i] = i & 1 ? 1 : -1;
    const index: number[] = [];
    for (let a = 0; a < ARC_MAX; a++) {
      for (let p = 0; p < ARC_POINTS - 1; p++) {
        const v = (a * ARC_POINTS + p) * 2;
        index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      }
    }
    g.setIndex(index);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aTangent', new THREE.BufferAttribute(this.tan, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aWidth', new THREE.BufferAttribute(this.wid, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aGlow', new THREE.BufferAttribute(this.glow, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    this.mesh = new THREE.Mesh(g, arcMaterial());
    this.mesh.name = 'disintegrator-arcs';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  private rnd() {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** `count` live arcs around the muzzle (barrel axis `axis` pointing out), `scale` m per model unit. */
  update(dt: number, count: number, muzzle: THREE.Vector3, axis: THREE.Vector3, scale: number, power: number) {
    const T = platformFireTuning;
    let dirty = false;
    for (let a = 0; a < ARC_MAX; a++) {
      const live = a < count;
      if (!live) {
        if (this.glow[a * ARC_POINTS * 2] !== 0) {
          this.glow.fill(0, a * ARC_POINTS * 2, (a + 1) * ARC_POINTS * 2);
          dirty = true;
        }
        continue;
      }
      this.hold[a] -= dt;
      if (this.hold[a] > 0) continue;
      this.hold[a] = T.arcHold[0] + this.rnd() * (T.arcHold[1] - T.arcHold[0]);
      this.bolt(a, muzzle, axis, scale, power);
      dirty = true;
    }
    if (!dirty) return;
    const g = this.mesh.geometry;
    for (const name of ['position', 'aTangent', 'aWidth', 'aGlow']) (g.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  }

  private bolt(a: number, muzzle: THREE.Vector3, axis: THREE.Vector3, scale: number, power: number) {
    const T = platformFireTuning;
    const r = () => this.rnd();
    const perp = (out: THREE.Vector3) => {
      tmpB.set(r() - 0.5, r() - 0.5, r() - 0.5);
      return out.copy(tmpB.sub(tmpA.copy(axis).multiplyScalar(tmpB.dot(axis))).normalize());
    };
    const start = new THREE.Vector3();
    const end = new THREE.Vector3();
    const crawl = r() < 0.35;
    if (crawl) {
      // Runs back along the barrel: from the lip to a point behind it on the barrel's skin
      start.copy(muzzle).addScaledVector(perp(tmpC), BARREL_R * scale);
      end.copy(muzzle).addScaledVector(axis, -(0.04 + r() * 0.16) * scale).addScaledVector(perp(tmpC), BARREL_R * 1.15 * scale);
    } else {
      // Leaps off the flare into the air, mostly forward and sideways
      const dir = perp(tmpC).multiplyScalar(0.6 + r() * 0.9).addScaledVector(axis, r() * 1.1 - 0.2).normalize();
      start.copy(muzzle).addScaledVector(dir, T.flare * scale * 0.3 * power);
      const len = (T.arcLength[0] + r() * (T.arcLength[1] - T.arcLength[0])) * scale * (0.45 + 0.55 * power);
      end.copy(start).addScaledVector(dir, len);
    }
    const len = start.distanceTo(end);
    const seg = tmpD.copy(end).sub(start).normalize();
    // Jagged: random sideways kicks under a sine envelope plus one slow bend
    const bend = perp(new THREE.Vector3()).multiplyScalar(len * 0.18 * (r() - 0.5) * 2);
    const pts: THREE.Vector3[] = [];
    for (let p = 0; p < ARC_POINTS; p++) {
      const t = p / (ARC_POINTS - 1);
      const env = Math.sin(Math.PI * t);
      const pt = start.clone().lerp(end, t).addScaledVector(bend, env);
      if (p > 0 && p < ARC_POINTS - 1) {
        tmpB.set(r() - 0.5, r() - 0.5, r() - 0.5);
        tmpB.addScaledVector(seg, -tmpB.dot(seg));
        pt.addScaledVector(tmpB, len * 0.22 * env);
      }
      pts.push(pt);
    }
    const glow = (0.6 + r() * 0.8) * (crawl ? 0.8 : 1);
    const width = T.arcWidth * scale * (0.7 + r() * 0.6);
    for (let p = 0; p < ARC_POINTS; p++) {
      const prev = pts[Math.max(0, p - 1)], next = pts[Math.min(ARC_POINTS - 1, p + 1)];
      tmpB.copy(next).sub(prev).normalize();
      const t = p / (ARC_POINTS - 1);
      for (let s = 0; s < 2; s++) {
        const v = (a * ARC_POINTS + p) * 2 + s;
        pts[p].toArray(this.pos, v * 3);
        tmpB.toArray(this.tan, v * 3);
        this.wid[v] = width * (1 - t * 0.75);
        this.glow[v] = glow * (1 - t * 0.5);
      }
    }
    if (!crawl && r() < 0.5) this.onArc?.(end);
  }
}
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpD = new THREE.Vector3();

/** What a shot does to the world, timed from the moment the beam fires (s). */
export interface FireScript {
  /** Called in order once the beam has run `at` s (cues past the beam run during the power-down). */
  cues?: { at: number; run: () => void }[];
  /** Per frame while the beam is on: where it lands now (`beamT` s in); null keeps the last target. */
  retarget?: (beamT: number) => THREE.Vector3 | null;
  /** Per frame while the beam is on (impact effects). */
  tick?: (beamT: number, dt: number, target: THREE.Vector3) => void;
}

interface Shot {
  key: string;
  t: number;
  target: THREE.Vector3;
  script: FireScript;
  cue: number;
  fired: boolean;
  ended: boolean;
}

interface Template {
  held: { gltf: Promise<GLTF>; release: () => void };
  scene: THREE.Object3D | null;
  materials: THREE.Material[];
}

export class ModelProps {
  private templates = new Map<string, Template>();
  private shot: Shot | null = null;
  /** When the sky claw was last attached (ms), while its fade-in runs. */
  private clawFadeStart: number | null = null;
  private fx: Fx | null = null;
  /** Whether the platform has already fired (saved flag): it stays powered down. */
  poweredDown: () => boolean = () => false;
  /** Sound hooks for the shot (main wires them to sfx and particles). */
  onCharge?: (muzzle: THREE.Vector3) => void;
  onBeam?: (muzzle: THREE.Vector3, target: THREE.Vector3) => void;
  onBeamEnd?: (muzzle: THREE.Vector3) => void;
  /** An arc leapt off the muzzle (crackle), at its far end. */
  onArc?: (at: THREE.Vector3) => void;

  /** Live tuning: `__sandbox.modelProps.skyClawLook.power.value`. */
  readonly skyClawLook = skyClawLook;

  constructor(private world: World) {}

  readonly assetProvider: AssetProvider = {
    urls: (def: Entity) => (def.type === 'model' && MODEL_URLS[def.model] ? [MODEL_URLS[def.model]] : []),
  };

  /** Attach loaded models to their entities; drop templates nothing uses. Call each frame (cheap). */
  sync() {
    const used = new Set<string>();
    for (const { def, object } of this.world.entitiesOf('model')) {
      if (def.type !== 'model') continue;
      const url = MODEL_URLS[def.model];
      if (!url) continue;
      used.add(url);
      const t = this.template(url);
      const attached = object.userData.modelProp as THREE.Object3D | undefined;
      if (!t.scene) continue;
      if (attached && attached.userData.scale === def.scale) continue;
      attached?.removeFromParent();
      const copy = t.scene.clone(true);
      copy.scale.setScalar(def.scale);
      copy.userData.scale = def.scale;
      object.add(copy);
      object.userData.modelProp = copy;
      if (url === skyClawUrl) this.clawFadeStart = performance.now();
    }
    if (this.clawFadeStart !== null) {
      const t = Math.min(1, (performance.now() - this.clawFadeStart) / 1000 / skyClawLook.fadeIn);
      skyClawLook.fade.value = t * t * (3 - 2 * t); // eased
      if (t >= 1) this.clawFadeStart = null;
    }
    for (const [url, t] of this.templates) {
      if (used.has(url)) continue;
      this.templates.delete(url);
      // Clones live under zone objects that are gone by now; the materials are ours, the geometry the streamer's
      for (const m of t.materials) m.dispose();
      t.held.release();
    }
  }

  /** Busy charging/firing/powering down. */
  get firing() {
    return !!this.shot;
  }

  /**
   * Fire the first loaded platform at `target`: the muzzle charges (`charge` s), the beam runs for `beam` s while
   * `script` cues play out, then every glow fades out. False if no platform model is loaded.
   */
  fire(target: THREE.Vector3, script: FireScript = {}) {
    if (this.shot) return true;
    for (const { key, def, object } of this.world.entitiesOf('model')) {
      if (def.type !== 'model' || def.model !== 'disintegratorPlatform' || !object.userData.modelProp) continue;
      const cues = [...(script.cues ?? [])].sort((x, y) => x.at - y.at);
      this.shot = { key, t: 0, target: target.clone(), script: { ...script, cues }, cue: 0, fired: false, ended: false };
      this.onCharge?.(this.muzzle(object, def.scale));
      return true;
    }
    return false;
  }

  /** Seconds since the beam fired (negative while charging), null when idle. */
  get beamTime() {
    return this.shot ? this.shot.t - platformFireTuning.charge : null;
  }

  private runCues(shot: Shot, upTo: number) {
    const cues = shot.script.cues!;
    while (shot.cue < cues.length && cues[shot.cue].at <= upTo) cues[shot.cue++].run();
  }

  /** Per frame (dt 0 while paused). */
  update(dt: number) {
    const L = platformCoreLook, T = platformFireTuning;
    const shot = this.shot;
    if (!shot) {
      L.power.value = this.poweredDown() ? 0 : 1;
      L.charge.value = 0;
      beamLook.amount.value = 0;
      flareLook.glow.value = 0;
      if (this.fx) this.fx.group.visible = false;
      return;
    }
    const inst = this.world.get(shot.key);
    if (!inst || inst.def.type !== 'model') {
      // Zone gone mid-shot: play every remaining cue and finish dark
      if (shot.fired && !shot.ended) {
        shot.ended = true;
        this.onBeamEnd?.(shot.target);
      }
      this.runCues(shot, Infinity);
      this.shot = null;
      if (this.fx) this.fx.group.visible = false;
      return;
    }
    shot.t += dt;
    const t = shot.t;
    const fire = t - T.charge;
    const scale = inst.def.scale;
    const muzzle = this.muzzle(inst.object, scale);
    const axis = tmpAxis.set(-1, 0, 0).applyQuaternion(inst.object.getWorldQuaternion(tmpQ)).normalize();
    const fx = this.fxFor(inst.object);
    fx.group.visible = true;

    // Charge: 0..1 over the build-up, eased so most of the growth lands in the last seconds
    const c = Math.min(1, t / T.charge);
    const flick = 0.85 + 0.15 * Math.sin(t * 47) * Math.sin(t * 13.3);
    let size: number, glow: number;
    if (fire < 0) {
      const gulp = fire > -0.35 ? 1 - 0.3 * Math.sin(((fire + 0.35) / 0.35) * Math.PI * 0.5) : 1; // inhale before the shot
      size = (0.12 + 0.88 * c ** 1.6) * gulp;
      glow = (0.25 + 2.75 * c ** 2) * flick;
    } else if (fire < T.beam) {
      const pop = Math.max(0, 1 - fire / 0.35);
      // The beam is the star now: the flare settles to a hot ring around its root
      size = 0.6 + 0.9 * pop + 0.05 * Math.sin(t * 31);
      glow = (1.4 + 3 * pop) * (0.9 + 0.1 * Math.sin(t * 60));
    } else {
      const k = Math.max(0, 1 - (fire - T.beam) / 0.7);
      size = 0.6 * k;
      glow = 1.4 * k * k;
    }
    flareLook.size.value = T.flare * scale * size;
    flareLook.glow.value = glow;
    flareLook.flicker.value = c;
    fx.flare.position.copy(muzzle).addScaledVector(axis, T.flare * scale * 0.05);
    L.charge.value = fire < T.beam ? c * c : Math.max(0, 1 - (fire - T.beam) / 0.4);

    // Arcs: a few at first, a storm by the end of the charge; they settle to a handful while the beam runs
    const arcs = fire < 0 ? Math.round(1 + c ** 1.3 * (T.arcs - 1)) : fire < T.beam ? Math.round(T.arcs * 0.5) : 0;
    fx.arcs.onArc = this.onArc;
    fx.arcs.update(dt, Math.min(arcs, ARC_MAX), muzzle, axis, scale, fire < 0 ? c : 1);

    if (fire >= 0 && !shot.fired) {
      shot.fired = true;
      this.onBeam?.(muzzle, shot.target);
    }
    // Beam: snaps on, pulses, thins out over its last 0.6 s
    const beamOn = fire >= 0 && fire < T.beam;
    if (beamOn) {
      const aim = shot.script.retarget?.(fire);
      if (aim) shot.target.copy(aim);
      shot.script.tick?.(fire, dt, shot.target);
    }
    const tail = Math.min(1, (T.beam - fire) / 0.6);
    beamLook.amount.value = beamOn ? Math.min(1, fire / 0.08) * tail * (0.85 + 0.15 * Math.sin(t * 60)) : 0;
    fx.beam.visible = beamOn;
    if (beamOn) {
      const dir = shot.target.clone().sub(muzzle);
      const len = dir.length();
      const swell = 1 + 0.35 * Math.max(0, 1 - fire / 0.4) + 0.05 * Math.sin(t * 23);
      const r = T.radius * scale * (0.5 + 0.5 * tail) * swell;
      fx.beam.position.copy(muzzle).addScaledVector(dir, 0.5);
      fx.beam.quaternion.setFromUnitVectors(UP, dir.normalize());
      fx.beam.scale.set(r, len, r);
    }
    if (fire >= 0) this.runCues(shot, fire);
    if (fire >= T.beam && !shot.ended) {
      shot.ended = true;
      this.onBeamEnd?.(muzzle);
    }
    // Power down after the beam: every glow fades out and stays out
    const after = fire - T.beam;
    L.power.value = after <= 0 ? 1 : Math.max(0, 1 - after / T.powerDown);
    if (after >= T.powerDown) {
      this.runCues(shot, Infinity);
      this.shot = null;
      fx.group.visible = false;
    }
  }

  private muzzle(object: THREE.Object3D, scale: number) {
    object.updateMatrixWorld();
    return object.localToWorld(new THREE.Vector3(MUZZLE_X * scale, 0, 0));
  }

  private fxFor(object: THREE.Object3D) {
    const parent = object.parent ?? object;
    if (!this.fx) this.fx = makeFx();
    if (this.fx.group.parent !== parent) parent.add(this.fx.group);
    return this.fx;
  }

  state() {
    return [...this.templates].map(([url, t]) => ({ url: url.split('/').pop(), ready: !!t.scene }));
  }

  private template(url: string) {
    let t = this.templates.get(url);
    if (t) return t;
    const tpl: Template = { held: assets.acquire(url), scene: null, materials: [] };
    t = tpl;
    this.templates.set(url, t);
    tpl.held.gltf.then(async (gltf) => {
      if (this.templates.get(url) !== tpl) return;
      const scene = gltf.scene.clone(true);
      const mats = new Map<THREE.Material, THREE.Material>();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const src = mesh.material as THREE.MeshStandardMaterial;
        if (src.name === 'EnergyCore') {
          mesh.material = energyCoreMaterial();
          mesh.userData.noCharacterOutline = true;
          mesh.renderOrder = 1; // after the glass sleeve around it
          return;
        }
        if (url === skyClawUrl) {
          // Far-off sky silhouette: one unlit dark tone (fog tints it), a trace of the paint so it isn't flat black
          if (!mats.has(src)) {
            const m = skyClawMaterial(src);
            mats.set(src, m);
            tpl.materials.push(m);
          }
          mesh.material = mats.get(src)!;
          mesh.userData.noCharacterOutline = true;
          mesh.renderOrder = -3; // before the transparent fog volumes (-2), so ceiling fog reads its depth and veils it
          return;
        }
        if (!mats.has(src)) {
          const m = pbrCharacterMaterial(src, SHELL_GLOW);
          // Power-down: the platform's amber accents go dark with the core (hit flash / corrosion terms scale too)
          if (url === platformUrl) m.emissiveNode = (m.emissiveNode as N).mul(platformCoreLook.power);
          if (src.transparent) {
            // Containment glass: see-through metal sleeve (no dither fade: it would override the opacity)
            m.opacityNode = float(src.opacity);
            m.alphaTest = 0;
            m.transparent = true;
            m.depthWrite = false;
            m.side = THREE.DoubleSide;
          }
          mats.set(src, m);
          tpl.materials.push(m);
        }
        mesh.material = mats.get(src)!;
        if (src.transparent) mesh.userData.noCharacterOutline = true;
      });
      addCharacterOutlines(scene, { color: OUTLINE_COLOR, widthScale: 1.2 });
      if (!this.fx) this.fx = makeFx();
      // Compile the shot's effects with the model, so the shot never stalls on them. A copy (same materials and
      // geometry): update() hides the real ones every frame until the shot, and a hidden object isn't compiled.
      const fx = this.fx.group.clone(true);
      fx.traverse((o) => (o.visible = true));
      await Promise.all([warmModel(scene), warmModel(fx)]);
      if (this.templates.get(url) === tpl) tpl.scene = scene;
    }).catch((err: unknown) => console.error('[model-props]', err));
    return t;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpAxis = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();

interface Fx {
  group: THREE.Group;
  beam: THREE.Group;
  flare: THREE.Group;
  arcs: Arcs;
}

/** The shot's effects, all in world space under the zone root: beam, muzzle flare, arcs. */
function makeFx(): Fx {
  const group = new THREE.Group();
  group.name = 'disintegrator-fx';
  const beam = makeBeam();
  const flare = new THREE.Group();
  const quad = new THREE.PlaneGeometry(1, 1);
  for (const core of [false, true]) {
    const m = new THREE.Mesh(quad, flareMaterial(core));
    m.frustumCulled = false;
    m.renderOrder = core ? 5 : 4;
    flare.add(m);
  }
  const arcs = new Arcs();
  group.add(beam, flare, arcs.mesh);
  group.visible = false;
  return { group, beam, flare, arcs };
}

/** Unit beam along +Y (scaled to radius × length × radius): amber sheath around a hot core. */
function makeBeam() {
  const g = new THREE.Group();
  g.name = 'disintegrator-beam';
  const tube = new THREE.CylinderGeometry(1, 1, 1, 24, 8, true);
  const sheath = new THREE.Mesh(tube, beamMaterial(false));
  const core = new THREE.Mesh(tube, beamMaterial(true));
  core.scale.set(0.35, 1, 0.35);
  for (const m of [sheath, core]) {
    m.frustumCulled = false;
    m.renderOrder = 2;
  }
  g.add(sheath, core);
  g.visible = false;
  return g;
}
