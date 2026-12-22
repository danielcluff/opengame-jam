import * as THREE from 'three/webgpu';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { absorbedDamage } from '../combat/health';
import { BodyType } from '@game/box3d-wasm';
import { addCharacterOutlines, cullBySphere, eulerQuat, isCharacterOutline, bossNames, type Entity, type BossKind, type BossProfile, type WeaponId } from '@game/engine';
import type { BossSystem } from './bosses';
import { assets, warmModel, type GLTF } from '../assets';
import clawUrl from '../../../../art/optimized/characters/emberclaw-leviathan-boss-game.glb?url';

export type CreatureKind = Exclude<BossKind, 'garbageCollector'>;
type BossDef = Extract<Entity, { type: 'boss' }>;
/**
 * Dev-only URL of a model that isn't shipped. Not an import (and not a literal `new URL(…)`), so builds don't
 * copy the file into the deploy; the dev server serves it from the repo.
 */
const devModel = (file: string) => (import.meta.env.DEV ? new URL('../../../../art/characters/' + file, import.meta.url).href : '');

/**
 * Bosses in the game. Others aren't built or loaded in play (dev: still shown in the editor). Their models are
 * dev-only (`devModel`) so builds don't ship the files; to bring one back, add it here and import its model
 * with `?url` like Emberclaw's.
 */
export const SHIPPED_BOSSES: ReadonlySet<BossKind> = new Set<BossKind>(['emberclawLeviathan']);
export const bossShipped = (kind: BossKind) => SHIPPED_BOSSES.has(kind);

/** Deep ember ink for the creature bosses' outlines, bolder than a humanoid's. */
export const BOSS_OUTLINE_COLOR = 0x3d1d10;
export const BOSS_OUTLINE_WIDTH = 1.55;

export const creatureProfiles = {
  neonThornburst: { url: devModel('neon-thornburst-game.glb'), scale: 5, lift: 3.9, radius: 1.9, hp: 900, color: 0xff48da, speed: 0 },
  celestialManta: { url: devModel('celestial-manta-game.glb'), scale: 7, lift: 4.5, radius: 2.4, hp: 1100, color: 0x80ffdf, speed: 4 },
  emberclawLeviathan: { url: clawUrl, scale: 6, lift: 2.55, radius: 3, hp: 1500, color: 0xff9450, speed: 2 },
};
/** Model URL of a boss kind (null: built from primitives). Bosses stream in with their zone (assets.ts). */
export function creatureUrl(kind: BossKind) {
  return kind === 'garbageCollector' ? null : creatureProfiles[kind].url || null;
}

interface PreparedCreature {
  kind: CreatureKind;
  model: THREE.Group;
  clips: THREE.AnimationClip[];
  release: () => void;
}

/** Prebuilt (cloned + outlined + warmed) boss models waiting for the boss entity to spawn, per kind. */
const preparedCreatures = new Map<CreatureKind, Promise<PreparedCreature>>();
const meshBox = new THREE.Box3();
const yieldFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });

/**
 * Build a boss model clone ahead of its spawn (called when its arena zone streams in as a neighbour): clones the
 * glTF, builds ink outlines and runs the shader warm-up / texture uploads in the background. A boss created later
 * claims the prepared model instead of doing that work on the checkpoint/cutscene turn.
 */
export function prewarmCreatureTemplate(kind: CreatureKind): Promise<void> {
  const base = creatureProfiles[kind];
  if (!base.url) return Promise.resolve();
  let p = preparedCreatures.get(kind);
  if (!p) {
    const held = assets.acquire(base.url);
    let promise!: Promise<PreparedCreature>;
    promise = held.gltf
      .then(async (gltf) => {
        await yieldFrame(); // don't clone an already-cached model inside the zone-asset tick itself
        const model = clone(gltf.scene) as THREE.Group;
        addCharacterOutlines(model, { color: BOSS_OUTLINE_COLOR, widthScale: BOSS_OUTLINE_WIDTH });
        await warmModel(model);
        return { kind, model, clips: gltf.animations, release: held.release };
      })
      .catch((err: unknown) => {
        held.release();
        if (preparedCreatures.get(kind) === promise) preparedCreatures.delete(kind);
        throw err;
      });
    p = promise;
    preparedCreatures.set(kind, p);
  }
  return p.then(() => {}, () => {});
}

function claimPreparedCreature(kind: CreatureKind): Promise<PreparedCreature> | null {
  const p = preparedCreatures.get(kind);
  if (!p) return null;
  preparedCreatures.delete(kind);
  return p;
}

/** Drop templates nobody claimed (e.g. the arena unloaded before the boss spawned) so their model can unload. */
export function releasePreparedCreatureTemplates() {
  for (const [kind, p] of preparedCreatures) {
    preparedCreatures.delete(kind);
    void p.then((tpl) => tpl.release(), () => {});
  }
}

export async function creaturePreview(kind: CreatureKind) {
  const held = assets.acquire(creatureProfiles[kind].url);
  const gltf = await held.gltf.catch((error) => (held.release(), Promise.reject(error)));
  const root = new THREE.Group();
  const model = clone(gltf.scene);
  addCharacterOutlines(model, { color: BOSS_OUTLINE_COLOR, widthScale: BOSS_OUTLINE_WIDTH });
  root.add(model);
  return { root, clips: gltf.animations, dispose: () => {
    root.traverse(o => { if (o instanceof THREE.SkinnedMesh && !isCharacterOutline(o)) o.skeleton.dispose(); });
    setTimeout(held.release, 500); // after any frame still drawing it
  } };
}

/** A hittable piece of a boss: a physics shape on the boss body plus its HP. */
export interface BossPart {
  id: string;
  kind: 'core' | 'plate' | 'eye' | 'flesh' | 'claw';
  hp: number;
  max: number;
  /** Physics shape id, or -1 for a part that is only an HP pool / not yet exposed. */
  shape: number;
  /** Extra physics shapes that belong to this part (e.g. the walkable deck cells of a shell plate). */
  shapes?: number[];
  /** Local offset from the boss origin (rotates with the boss). */
  local: THREE.Vector3;
  radius: number;
  alive: boolean;
  flash?: number;
  corrupt?: number;
}

export class CreatureBoss {
  phase: 'dormant' | 'phase1' | 'phase2' | 'phase3' | 'defeated' = 'dormant';
  get coreExposed(): boolean { return true; }
  readonly pos: THREE.Vector3;
  readonly root = new THREE.Group();
  parts: BossPart[] = [];
  readonly maxHp: number;
  armor: number;
  readonly profile;
  readonly ready: Promise<void>;
  protected body: number;
  protected stats: BossProfile;
  protected model?: THREE.Group;
  protected mixer?: THREE.AnimationMixer;
  protected actions = new Map<string, THREE.AnimationAction>();
  protected clip: 'Idle' | 'Attack' = 'Idle';
  protected cooldown = 1;
  protected attacking = 0;
  protected time = 0;
  protected disposed = false;
  protected releaseModel: () => void;

  constructor(readonly id: string, public def: BossDef, kind: CreatureKind, protected sys: BossSystem) {
    const base = creatureProfiles[kind];
    const stats = this.stats = sys.profile(kind);
    const scale = stats.scale ?? 1;
    const p = this.profile = { ...base, scale: base.scale * scale, lift: base.lift * scale, radius: stats.radius ?? base.radius };
    this.pos = new THREE.Vector3(...def.position);
    this.root.name = 'boss:' + id;
    this.root.quaternion.copy(eulerQuat(def.rotation));
    this.body = sys.physics.createBody(BodyType.Kinematic, this.pos);
    this.maxHp = stats.hp;
    this.armor = stats.armor;
    this.buildParts();
    sys.scene.add(this.root);
    this.sync();
    this.releaseModel = () => {};
    const claimed = claimPreparedCreature(kind);
    if (claimed) {
      this.ready = claimed
        .then(async (tpl) => {
          if (this.disposed) {
            tpl.release();
            return;
          }
          this.releaseModel = tpl.release;
          await this.attachModel(tpl.model, { animations: tpl.clips } as unknown as GLTF, p, false, true);
        })
        .catch((error) => {
          console.error('Could not load ' + bossNames[kind], error);
          return this.loadModelFromAssets(base.url, p, kind);
        });
    } else {
      this.ready = this.loadModelFromAssets(base.url, p, kind);
    }
  }

  private async loadModelFromAssets(url: string, p: CreatureBoss['profile'], kind: CreatureKind): Promise<void> {
    if (this.disposed) return;
    const held = assets.acquire(url); // the model can't be freed while this boss exists
    const prevRelease = this.releaseModel;
    this.releaseModel = () => {
      prevRelease();
      held.release();
    };
    try {
      const gltf = await held.gltf;
      if (this.disposed) return;
      const model = clone(gltf.scene) as THREE.Group;
      await this.attachModel(model, gltf, p, true, true);
    } catch (error) {
      console.error('Could not load ' + bossNames[kind], error);
    }
  }

  /** Pose the (freshly cloned or prewarmed) model, build its parts and start its animation. */
  private async attachModel(model: THREE.Group, gltf: GLTF, p: CreatureBoss['profile'], addOutlines: boolean, warm: boolean) {
    if (this.disposed) return;
    model.scale.multiplyScalar(p.scale);
    model.position.y += p.lift;
    model.rotation.y += Math.PI;
    if (addOutlines) addCharacterOutlines(model, { color: BOSS_OUTLINE_COLOR, widthScale: BOSS_OUTLINE_WIDTH });
    this.model = model;
    this.prepareModel(model, gltf); // clone materials etc. before shaders compile
    if (warm) {
      await warmModel(model); // compile its shaders in the background before it shows
      if (this.disposed) return;
    }
    this.root.add(model);
    this.root.updateMatrixWorld(true);
    // One culling sphere from the rest pose's boxes, with room for its attacks. Left to three, the first frame it's
    // drawn skins every vertex on the CPU to find each mesh's bounds (~80 ms in one frame).
    const box = new THREE.Box3();
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || isCharacterOutline(o)) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      box.union(meshBox.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld));
    });
    const bounds = box.getBoundingSphere(new THREE.Sphere());
    cullBySphere(this.root, this.root.worldToLocal(bounds.center), bounds.radius * 1.6);
    await this.setupModel(model, gltf);
    if (this.disposed) return;
    this.mixer = new THREE.AnimationMixer(model);
    for (const clip of gltf.animations) this.actions.set(clip.name, this.mixer.clipAction(clip));
    this.actions.get(this.clip)?.play();
  }

  /** Default single-sphere body (generic creature bosses). Emberclaw replaces this with its own part table. */
  protected buildParts() {
    const p = this.profile;
    const local = new THREE.Vector3(0, p.lift, 0);
    const shape = this.sys.physics.addSphere(this.body, p.radius, { category: 0x8, density: 0 }, local);
    this.parts = [{ id: this.id + ':core', kind: 'core', hp: this.stats.hp, max: this.stats.hp, shape, local, radius: p.radius, alive: true, flash: 0, corrupt: 0 }];
  }

  /** Called once the model is cloned and scaled, before its shaders are warmed. */
  protected prepareModel(_model: THREE.Group, _gltf: GLTF) {}
  /** Called after the model is added to the root and its world matrices are current. Shapes built from vertices go here. May yield frames. */
  protected setupModel(_model: THREE.Group, _gltf: GLTF): void | Promise<void> {}

  get hp() { return this.parts[0].hp; }

  /** Whether shots can hurt this part right now (false: it blocks like a wall, or is hidden). */
  targetable(p: BossPart) { return p.alive && this.phase !== 'defeated'; }

  /** The living part that owns a physics shape (primary or extra deck shapes), if any. */
  partOfShape(shape: number): BossPart | undefined {
    return this.parts.find((p) => p.alive && (p.shape === shape || p.shapes?.includes(shape)));
  }

  /** Extra text after the boss's name on its HUD bar (" · CORE EXPOSED" for a phase-2 creature by default). */
  hudSuffix(): string { return this.phase === 'phase2' ? ' · CORE EXPOSED' : ''; }

  /** Extra fields merged into BossSystem.state() / MCP boss_state for this boss. */
  extraState(): Record<string, unknown> { return {}; }

  partWorld(p: { local: THREE.Vector3 }) {
    return p.local.clone().applyQuaternion(this.root.quaternion).add(this.pos);
  }

  sync() {
    this.root.position.copy(this.pos);
    this.sys.physics.setTransform(this.body, this.pos, this.root.quaternion);
  }

  place(def: BossDef) {
    this.def = def;
    this.pos.fromArray(def.position);
    this.root.quaternion.copy(eulerQuat(def.rotation));
    this.sync();
  }

  face(direction: THREE.Vector3) {
    this.root.rotation.y = Math.atan2(-direction.x, -direction.z);
  }

  play(clip: 'Idle' | 'Attack') {
    if (clip === this.clip) return;
    this.actions.get(this.clip)?.fadeOut(0.15);
    this.clip = clip;
    this.actions.get(clip)?.reset().fadeIn(0.15).play();
  }

  protected awake() {
    this.phase = 'phase1';
    this.sys.combat.hud.message(bossNames[this.def.boss]);
  }

  /**
   * Simple creature behaviour: turn to the player, creep close, fire a bolt on a cooldown. Emberclaw overrides
   * this with its own attack set (claw slams, laser, shell slams, adds); it reuses the same awake/chase skeleton.
   */
  protected chaseAndShoot(dt: number, holdDistance: number, shootFrom = this.parts[0]) {
    const player = this.sys.player.position;
    const delta = new THREE.Vector3(player.x - this.pos.x, 0, player.z - this.pos.z);
    const distance = delta.length();
    if (distance > 0.01) this.face(delta);
    if (distance > holdDistance) {
      this.pos.addScaledVector(delta.normalize(), Math.min(this.sys.profile(this.def.boss).speed * dt, distance - holdDistance));
      const limit = this.def.arenaRadius;
      if (limit !== undefined) {
        const [x, , z] = this.def.position;
        delta.set(this.pos.x - x, 0, this.pos.z - z).clampLength(0, limit);
        this.pos.x = x + delta.x;
        this.pos.z = z + delta.z;
      }
    }
    this.sync();
    this.cooldown -= dt;
    this.attacking -= dt;
    if (this.cooldown <= 0) {
      const origin = this.partWorld(shootFrom);
      const aim = new THREE.Vector3(player.x, player.y + 0.9, player.z).sub(origin).normalize();
      this.sys.enemies.fireBolt(origin.addScaledVector(aim, shootFrom.radius + 0.4), aim.multiplyScalar(18), this.profile.color);
      const [min, max] = this.sys.profile(this.def.boss).cooldown ?? [3, 3];
      this.cooldown = min + Math.random() * (max - min);
      this.attacking = 1.25;
    }
    this.play(this.attacking > 0 ? 'Attack' : 'Idle');
  }

  tick(dt: number) {
    if (this.phase === 'defeated' || !this.mixer) return;
    this.time += dt;
    if (this.phase === 'dormant') this.awake();
    this.chaseAndShoot(dt, 0.3 * this.profile.scale);
  }

  hurt(id: string, amount: number, dot = false, _feedback = !dot, _weapon?: WeaponId) {
    const p = this.parts[0];
    if (id !== p.id || this.phase !== 'phase1') return null;
    const saved = absorbedDamage(amount, this.armor);
    this.armor -= saved;
    const damage = Math.min(amount - saved, p.hp);
    p.hp -= damage;
    const dealt = damage + saved;
    if (p.hp === 0) {
      p.alive = false;
      this.phase = 'defeated';
      this.sys.combat.vfx.burst(this.partWorld(p), this.profile.radius * 2, this.profile.color, 0.6);
      this.dispose();
      this.sys.onDefeated?.(this.id);
    }
    return { dealt, killed: !p.alive };
  }

  render(dt: number) { this.mixer?.update(dt); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mixer?.stopAllAction();
    if (this.mixer) this.mixer.uncacheRoot(this.mixer.getRoot());
    this.root.traverse(o => { if (o instanceof THREE.SkinnedMesh && !isCharacterOutline(o)) o.skeleton.dispose(); });
    this.root.removeFromParent();
    this.sys.physics.destroyBody(this.body);
    this.releaseModel();
  }
}
