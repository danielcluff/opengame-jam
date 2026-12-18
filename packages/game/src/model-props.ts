// Streamed glTF set pieces (`model` zone entity): big static models placed in a zone, e.g. the giant Disintegrator
// weapon platform. The model streams with its zone (assetProvider) and is attached to the entity's runtime object
// once it has loaded, scaled by `scale`. The runtime builds only an editor outline for it; rebuilding the entity
// (live edits) gives a new object, which gets a fresh clone on the next sync.
//
// Materials: the shell gets the cel character material (like the held guns, so the platform reads as the same
// weapon family), `ContainmentGlass` the same with its glTF opacity, and `EnergyCore` the animated lightning core
// below (unlit, additive, TSL).

import * as THREE from 'three/webgpu';
import { abs, dot, float, mx_noise_float, normalView, normalize, positionLocal, positionView, pow, smoothstep, uniform, vec3, cos, sin } from 'three/tsl';
import { addCharacterOutlines, oscTime, pbrCharacterMaterial, type World, type Entity } from '@game/engine';
import { assets, warmModel, type AssetProvider, type GLTF } from './assets';
import platformUrl from '../../../art/optimized/weapons/disintegrator-platform-game.glb?url';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const MODEL_URLS: Record<string, string> = {
  disintegratorPlatform: platformUrl,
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
};
const SHELL_GLOW = 1.4;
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
  const bolts: N = ridge(n1, L.width).add(ridge(n2, L.width.mul(0.67)).mul(0.45)).clamp(0, 1);
  const facing: N = abs(dot(normalView, normalize(positionView.negate())));
  const center: N = pow(facing, 2.5);
  const body: N = (L.body as N).mix(L.bodyHot, center).mul(float(L.bodyGain).add(center.mul(L.centerGain)));
  m.colorNode = body.add((L.bolt as N).mul(bolts).mul(L.boltGain));
  m.toneMapped = true;
  coreMaterial = m;
  return m;
}

interface Template {
  held: { gltf: Promise<GLTF>; release: () => void };
  scene: THREE.Object3D | null;
  materials: THREE.Material[];
}

export class ModelProps {
  private templates = new Map<string, Template>();

  constructor(private world: World) {}

  readonly assetProvider: AssetProvider = {
    urls: (def: Entity) => (def.type === 'model' && MODEL_URLS[def.model] ? [MODEL_URLS[def.model]] : []),
  };

  /** Attach loaded models to their entities; drop templates nothing uses. Call each frame (cheap). */
  sync() {
    const used = new Set<string>();
    for (const { def, object } of this.world.entities()) {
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
    }
    for (const [url, t] of this.templates) {
      if (used.has(url)) continue;
      this.templates.delete(url);
      // Clones live under zone objects that are gone by now; the materials are ours, the geometry the streamer's
      for (const m of t.materials) m.dispose();
      t.held.release();
    }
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
        if (!mats.has(src)) {
          const m = pbrCharacterMaterial(src, SHELL_GLOW);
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
      await warmModel(scene);
      if (this.templates.get(url) === tpl) tpl.scene = scene;
    }).catch((err: unknown) => console.error('[model-props]', err));
    return t;
  }
}
