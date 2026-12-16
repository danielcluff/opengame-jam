import * as THREE from 'three/webgpu';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { absorbedDamage } from '../combat/health';
import { BodyType } from '@game/box3d-wasm';
import { eulerQuat, bossNames, type Entity, type BossKind } from '@game/engine';
import type { BossSystem } from './bosses';
import { assets, warmModel } from '../assets';
import clawUrl from '../../../../art/characters/emberclaw-leviathan-game.glb?url';

type CreatureKind = Exclude<BossKind, 'garbageCollector'>;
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

export const creatureProfiles = {
  neonThornburst: { url: devModel('neon-thornburst-game.glb'), scale: 5, lift: 3.9, radius: 1.9, hp: 900, color: 0xff48da, speed: 0 },
  celestialManta: { url: devModel('celestial-manta-game.glb'), scale: 7, lift: 4.5, radius: 2.4, hp: 1100, color: 0x80ffdf, speed: 4 },
  emberclawLeviathan: { url: clawUrl, scale: 6, lift: 2.55, radius: 3, hp: 1500, color: 0xff9450, speed: 2 },
};
/** Model URL of a boss kind (null: built from primitives). Bosses stream in with their zone (assets.ts). */
export function creatureUrl(kind: BossKind) {
  return kind === 'garbageCollector' ? null : creatureProfiles[kind].url || null;
}

export async function creaturePreview(kind: CreatureKind) {
  const held = assets.acquire(creatureProfiles[kind].url);
  const gltf = await held.gltf.catch((error) => (held.release(), Promise.reject(error)));
  const root = new THREE.Group();
  root.add(clone(gltf.scene));
  return { root, clips: gltf.animations, dispose: () => {
    root.traverse(o => { if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose(); });
    setTimeout(held.release, 500); // after any frame still drawing it
  } };
}

export class CreatureBoss {
  phase: 'dormant' | 'phase1' | 'defeated' = 'dormant';
  readonly coreExposed = true;
  readonly pos: THREE.Vector3;
  readonly root = new THREE.Group();
  readonly parts;
  readonly maxHp: number;
  armor: number;
  readonly profile;
  readonly ready: Promise<void>;
  private body: number;
  private mixer?: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private clip: 'Idle' | 'Attack' = 'Idle';
  private cooldown = 1;
  private attacking = 0;
  private disposed = false;
  private releaseModel: () => void;

  constructor(readonly id: string, public def: BossDef, kind: CreatureKind, private sys: BossSystem) {
    const base = creatureProfiles[kind];
    const stats = sys.profile(kind);
    const scale = stats.scale ?? 1;
    const p = this.profile = { ...base, scale: base.scale * scale, lift: base.lift * scale, radius: stats.radius ?? base.radius };
    this.pos = new THREE.Vector3(...def.position);
    this.root.name = 'boss:' + id;
    this.root.quaternion.copy(eulerQuat(def.rotation));
    this.body = sys.physics.createBody(BodyType.Kinematic, this.pos);
    const local = new THREE.Vector3(0, p.lift, 0);
    const shape = sys.physics.addSphere(this.body, p.radius, { category: 0x8, density: 0 }, local);
    this.maxHp = stats.hp;
    this.armor = stats.armor;
    this.parts = [{ id: id + ':core', kind: 'core' as const, local, hp: stats.hp, shape, radius: p.radius, alive: true }];
    sys.scene.add(this.root);
    this.sync();
    const held = assets.acquire(base.url); // the model can't be freed while this boss exists
    this.releaseModel = held.release;
    this.ready = held.gltf.then(async gltf => {
      if (this.disposed) return;
      const model = clone(gltf.scene);
      model.scale.multiplyScalar(p.scale);
      model.position.y += p.lift;
      model.rotation.y += Math.PI;
      await warmModel(model); // compile its shaders in the background before it shows
      if (this.disposed) return;
      this.root.add(model);
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) this.actions.set(clip.name, this.mixer.clipAction(clip));
      this.actions.get(this.clip)?.play();
    }).catch(error => console.error('Could not load ' + bossNames[kind], error));
  }

  get hp() { return this.parts[0].hp; }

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

  tick(dt: number) {
    if (this.phase === 'defeated' || !this.mixer) return;
    if (this.phase === 'dormant') {
      this.phase = 'phase1';
      this.sys.combat.hud.message(bossNames[this.def.boss]);
    }
    const player = this.sys.player.position;
    const delta = new THREE.Vector3(player.x - this.pos.x, 0, player.z - this.pos.z);
    const distance = delta.length();
    if (distance > 0.01) this.face(delta);
    if (distance > 9) {
      this.pos.addScaledVector(delta.normalize(), Math.min(this.sys.profile(this.def.boss).speed * dt, distance - 9));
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
      const origin = this.partWorld(this.parts[0]);
      const aim = new THREE.Vector3(player.x, player.y + 0.9, player.z).sub(origin).normalize();
      this.sys.enemies.fireBolt(origin.addScaledVector(aim, this.profile.radius + 0.4), aim.multiplyScalar(18), this.profile.color);
      const [min, max] = this.sys.profile(this.def.boss).cooldown ?? [3, 3];
      this.cooldown = min + Math.random() * (max - min);
      this.attacking = 1.25;
    }
    this.play(this.attacking > 0 ? 'Attack' : 'Idle');
  }

  hurt(id: string, amount: number, dot = false) {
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
      this.sys.combat.vfx.burst(this.partWorld(p), p.radius * 2, this.profile.color, 0.6);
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
    this.root.traverse(o => { if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose(); });
    this.root.removeFromParent();
    this.sys.physics.destroyBody(this.body);
    this.releaseModel();
  }
}
