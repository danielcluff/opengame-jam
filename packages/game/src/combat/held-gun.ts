// The equipped model follows the right palm in the animated player frame.
//
// The pose is one function of (body center, aim direction), used both for drawing (main.ts, in the player mesh's
// frame so it goes through portals with the body) and for firing (Combat.gunMuzzle: bolts leave the barrel tip).
//
// Models (barrel along -X in their files, glTF +Y up):
// - Disintegrator, Brute Force, Memory Leak, Packet Burst, Kill Process, Buffer Overflow: art/weapons/<name>-game.glb,
//   exported by art/weapons/export-generated-guns.py from Tripo H3.5 generations (art/weapons/generated/) of the
//   concept sheets in art/weapons/concepts/.

import * as THREE from 'three/webgpu';
import { PLAYER_OUTLINE_COLOR, addCharacterOutlines, pbrCharacterMaterial } from '@game/engine';
import { assets, warmModel, type AssetProvider } from '../assets';
import type { Entity } from '@game/engine';
import type { WeaponId } from './weapons';
import disintegratorUrl from '../../../../art/optimized/weapons/disintegrator-game.glb?url';
import bruteForceUrl from '../../../../art/optimized/weapons/brute-force-game.glb?url';
import memoryLeakUrl from '../../../../art/optimized/weapons/memory-leak-game.glb?url';
import packetBurstUrl from '../../../../art/optimized/weapons/packet-burst-game.glb?url';
import killProcessUrl from '../../../../art/optimized/weapons/kill-process-game.glb?url';
import bufferOverflowUrl from '../../../../art/optimized/weapons/buffer-overflow-game.glb?url';

export const heldGunTuning = {
  /** Hand position from the body center: right, up, forward (m, in the facing frame). */
  offset: [0.42, 0.3, 0.12] as [number, number, number],
  /** Keep the painted light strips visible without washing out the body in bloom. */
  glow: 1.3,
};

interface GunModel {
  url: string;
  /** Where the hand holds it, in the model file's coordinates. */
  grip: THREE.Vector3;
  /** Vertical offset from the authored left palm pose, in game metres. */
  supportLift: number;
  /** Barrel tip, in the model file's coordinates. */
  tip: THREE.Vector3;
  /** Length of the model in its file (m). */
  fileLength: number;
  /** Length in the game (m). */
  length: number;
}

const GUN_MODELS: Partial<Record<WeaponId, GunModel>> = {
  // Exporters report tip and fileLength. Fit grip and length to the avatar's CarrySocket.
  disintegrator: {
    url: disintegratorUrl, grip: new THREE.Vector3(-0.058, -0.052, 0), supportLift: -0.004,
    tip: new THREE.Vector3(-0.7816, 0.054, 0), fileLength: 0.9809, length: 0.675,
  },
  bruteForce: {
    url: bruteForceUrl, grip: new THREE.Vector3(-0.023, -0.067, 0), supportLift: -0.014,
    tip: new THREE.Vector3(-0.8086, 0.1437, 0), fileLength: 0.9808, length: 0.54,
  },
  memoryLeak: {
    url: memoryLeakUrl, grip: new THREE.Vector3(-0.024, -0.031, 0), supportLift: -0.023,
    tip: new THREE.Vector3(-0.774, 0.1063, 0), fileLength: 0.9808, length: 0.62,
  },
  packetBurst: {
    url: packetBurstUrl, grip: new THREE.Vector3(-0.025, -0.034, 0), supportLift: -0.020,
    tip: new THREE.Vector3(-0.8323, 0.138, 0), fileLength: 0.9805, length: 0.59,
  },
  killProcess: {
    url: killProcessUrl, grip: new THREE.Vector3(-0.018, -0.05, 0), supportLift: -0.002,
    tip: new THREE.Vector3(-0.8607, 0.0726, 0), fileLength: 0.9817, length: 0.75,
  },
  bufferOverflow: {
    url: bufferOverflowUrl, grip: new THREE.Vector3(-0.002, -0.075, 0), supportLift: -0.005,
    tip: new THREE.Vector3(-0.7738, 0.0911, 0), fileLength: 0.9813, length: 0.56,
  },
};

/** The gun a zone entity shows: a weapon pickup or an armory wall display. */
function gunOf(def: Entity): WeaponId | null {
  const d = def as { type: string; item?: string; weapon?: WeaponId };
  if (d.type === 'weaponDisplay') return d.weapon ?? null;
  if (d.type === 'pickup' && d.item === 'weapon') return d.weapon ?? null;
  return null;
}

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const ORIGIN = new THREE.Vector3();

export class HeldGun {
  /** Add to the player mesh (its position = body center, no rotation). */
  readonly object = new THREE.Group();
  private models = new Map<WeaponId, {
    root: THREE.Object3D;
    tip: THREE.Vector3;
    core?: THREE.Object3D;
    supportLift: number;
    length: number;
  }>();
  private readonly animatedHand = new THREE.Vector3();

  constructor() {
    this.object.name = 'held-gun';
    this.object.visible = false;
  }

  private loading = new Map<WeaponId, Promise<void>>();

  /** The model URL for a weapon (null = no model yet). Zone asset provider: pickups and armory displays. */
  static url(id: WeaponId): string | null {
    return GUN_MODELS[id]?.url ?? null;
  }

  /**
   * Stream one gun's model: loaded the first time anything needs it (owned, equipped, a pickup or armory display
   * in a loaded zone, a preview), compiled in the background, then kept (the player carries it everywhere).
   * Until it's ready the hands are free and previews return null (callers retry).
   */
  ensure(id: WeaponId): Promise<void> {
    if (this.models.has(id) || !GUN_MODELS[id]) return Promise.resolve();
    let p = this.loading.get(id);
    if (!p) {
      p = this.loadModel(id).catch((err) => {
        this.loading.delete(id);
        console.error(`[held gun] ${id} model failed to load`, err);
      });
      this.loading.set(id, p);
    }
    return p;
  }

  /** Is this gun's model loaded (no fetch)? */
  loaded(id: WeaponId): boolean {
    return this.models.has(id);
  }

  /** Start loading every gun in `ids` that isn't loaded yet (per frame with the owned weapons: cheap). */
  want(ids: Iterable<WeaponId>) {
    for (const id of ids) if (!this.models.has(id) && !this.loading.has(id)) void this.ensure(id);
  }

  /** Zone streaming (assets.ts): weapon pickups and armory displays load their gun with the zone. */
  readonly assetProvider: AssetProvider = {
    urls: (def) => {
      const id = gunOf(def);
      const url = id && HeldGun.url(id);
      return url ? [url] : [];
    },
    prepare: (def) => {
      const id = gunOf(def);
      if (id) return this.ensure(id);
    },
  };

  /** Every gun model (tools, previews of everything). */
  async load() {
    await Promise.all((Object.keys(GUN_MODELS) as WeaponId[]).map((id) => this.ensure(id)));
  }

  private async loadModel(id: WeaponId) {
    const spec = GUN_MODELS[id]!;
    const gltf = await assets.keep(spec.url); // the player carries it everywhere
    const scale = spec.length / spec.fileLength;
    // Holder frame: hand at the origin, barrel along +Z
    const holder = new THREE.Group();
    holder.rotation.y = Math.PI / 2; // file -X -> +Z
    holder.scale.setScalar(scale);
    gltf.scene.position.copy(spec.grip).negate();
    holder.add(gltf.scene);
    const mats = new Map<THREE.Material, THREE.Material>();
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (!mats.has(src)) mats.set(src, pbrCharacterMaterial(src, heldGunTuning.glow));
      mesh.material = mats.get(src)!;
    });
    addCharacterOutlines(gltf.scene, { color: PLAYER_OUTLINE_COLOR, widthScale: 0.8 });
    holder.updateMatrixWorld(true);
    const tip = spec.tip.clone().applyMatrix4(gltf.scene.matrixWorld);
    // Compile its pipelines (gun + outline) off to the side before it can show
    await warmModel(holder);
    holder.visible = false;
    this.object.add(holder);
    const core = gltf.scene.getObjectByName('FloatingCore');
    this.models.set(id, { root: holder, tip, core, supportLift: spec.supportLift, length: spec.length });
  }

  /** Null means the hands are free, including while the model is loading. */
  supportLift(id: WeaponId | null): number | null {
    return id === null ? null : this.models.get(id)?.supportLift ?? null;
  }

  /**
   * A fresh copy of a weapon's visual for previews (armory): shares geometry, materials and outlines with the held
   * gun, so it costs no new pipelines. Null (and starts loading it) until the model is ready.
   */
  preview(id: WeaponId): { object: THREE.Object3D; length: number } | null {
    const model = this.models.get(id);
    if (!model) {
      void this.ensure(id);
      return null;
    }
    const object = model.root.clone(true);
    object.visible = true;
    return { object, length: model.length };
  }

  /** Use the latest animated offset in the same centered frame as the portal body. */
  private pose(center: THREE.Vector3, dir: THREE.Vector3, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    const f = new THREE.Vector3(dir.x, 0, dir.z);
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    f.normalize();
    const right = new THREE.Vector3(-f.z, 0, f.x);
    const [r, u, fw] = heldGunTuning.offset;
    if (this.animatedHand.lengthSq()) outPos.copy(center).add(this.animatedHand);
    else outPos.copy(center).addScaledVector(right, r).addScaledVector(UP, u).addScaledVector(f, fw);
    // +Z along the aim (Matrix4.lookAt points +Z from target to eye)
    outQuat.setFromRotationMatrix(m4.lookAt(dir, ORIGIN, UP));
  }

  /** Barrel tip in world space for `weapon`, or null if it has no model (or it hasn't loaded). */
  muzzle(weapon: WeaponId, center: THREE.Vector3, dir: THREE.Vector3): THREE.Vector3 | null {
    const m = this.models.get(weapon);
    if (!m) return null;
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    this.pose(center, dir, pos, q);
    return m.tip.clone().applyQuaternion(q).add(pos);
  }

  /** Per frame: show `weapon`'s model (null = none), held by a body at the player mesh's origin aiming along `dir`. */
  update(weapon: WeaponId | null, dir: THREE.Vector3, hand: THREE.Vector3, seconds: number) {
    this.animatedHand.copy(hand);
    if (weapon && !this.models.has(weapon)) void this.ensure(weapon);
    let any = false;
    for (const [id, m] of this.models) {
      m.root.visible = id === weapon;
      any ||= m.root.visible;
      // Local pivots come from Blender. Sample simulation time so paused and portal views agree.
      if (m.root.visible && m.core) {
        const roll = seconds * Math.PI / 4; // one turn in eight seconds
        m.core.rotation.set(roll, id === 'packetBurst' ? roll : 0, 0);
      }
    }
    this.object.visible = any;
    if (any) this.pose(ORIGIN, dir, this.object.position, this.object.quaternion);
  }
}
