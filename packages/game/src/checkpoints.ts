// Checkpoints (zone entities): walking into a `checkpoint` box makes it the active one, saves the game
// (`onReached`), and dying or reloading respawns the player at its linked `checkpointSpawn` (or `spawn`). The
// last checkpoint walked through wins. Story checkpoints (`story` set on the entity) are never triggered by
// walking: activateStory(event) turns one on when its story event fires (dialogue end, weapon pickup, flag or
// arena change), and it saves there too. Zones with their own `spawn` are checkpoints too (World.checkpoint, set
// when entering one): a checkpoint entity only counts while the zone checkpoint is still the one it was reached
// under, so walking on into the next zone with a spawn goes back to that zone's spawn, and coming back restores it.

import * as THREE from 'three/webgpu';
import { eulerQuat, type Entity, type World } from '@game/engine';
import type { Player } from './pmove';

type CheckpointDef = Extract<Entity, { type: 'checkpoint' }>;

const tmp = new THREE.Vector3();

export class Checkpoints {
  /** Key of the active checkpoint ("<zone>/<id>") and the zone checkpoint it was reached under. */
  active: { key: string; zoneCheckpoint: string | null } | null = null;
  private inside = new Set<string>();
  private warned = new Set<string>();
  /** A new checkpoint became active (save point: main saves progress there). */
  onReached?: (key: string) => void;

  constructor(
    private world: World,
    private player: Player,
  ) {}

  tick() {
    const p = this.player.position;
    const c = this.player.capsule;
    const now = new Set<string>();
    for (const { key, def } of this.world.entitiesOf('checkpoint')) {
      if (def.type !== 'checkpoint' || def.story) continue;
      // Capsule center in checkpoint space, against the box grown by the capsule (as dialogue triggers)
      tmp.set(p.x - def.position[0], p.y + (c.c1.y + c.c2.y) / 2 - def.position[1], p.z - def.position[2]).applyQuaternion(eulerQuat(def.rotation).invert());
      const [w, h, l] = def.size;
      const r = c.radius;
      if (Math.abs(tmp.x) > w / 2 + r || Math.abs(tmp.y) > h / 2 + 0.9 || Math.abs(tmp.z) > l / 2 + r) continue;
      now.add(key);
      if (this.inside.has(key)) continue;
      if (!this.spawnOf(key, def)) continue; // not linked to a spawn: nothing to respawn at
      const fresh = this.active?.key !== key || this.active.zoneCheckpoint !== this.zoneCheckpoint();
      this.active = { key, zoneCheckpoint: this.zoneCheckpoint() };
      if (fresh) this.onReached?.(key);
    }
    this.inside = now;
  }

  /** Where to respawn: the active checkpoint's spawn, or null (use the zone's spawn). */
  spawnPoint(): { position: THREE.Vector3; yaw: number } | null {
    const a = this.active;
    if (!a || a.zoneCheckpoint !== this.zoneCheckpoint()) return null;
    const def = this.defOf(a.key);
    const spawn = def?.type === 'checkpoint' ? this.spawnOf(a.key, def) : undefined;
    if (!spawn) return null;
    return { position: new THREE.Vector3(...spawn.position), yaw: THREE.MathUtils.degToRad(spawn.rotation[1]) };
  }

  /** Forget the active checkpoint (travel, new game). */
  reset() {
    this.active = null;
    this.inside.clear();
  }

  /** Restore a saved checkpoint key ("<zone>/<id>") after its zone loaded. False if it doesn't apply. */
  restore(key?: string | null) {
    this.reset();
    if (!key) return false;
    const slash = key.indexOf('/');
    if (slash <= 0 || key.slice(0, slash) !== this.world.current?.id) return false;
    const def = this.defOf(key);
    if (def?.type !== 'checkpoint' || !this.spawnOf(key, def)) return false;
    this.active = { key, zoneCheckpoint: this.zoneCheckpoint() };
    return true;
  }

  /** Key of the active checkpoint when it is a valid respawn point (what gets saved with progress). */
  savedKey(): string | undefined {
    return this.spawnPoint() ? this.active!.key : undefined;
  }

  /**
   * Activate the story checkpoint in the player's current zone whose `story` lists `event` (space-separated keys).
   * Never triggered by walking; returns the new active key, or null if this zone has no matching story checkpoint.
   */
  activateStory(event?: string): string | null {
    if (!event) return null;
    const zone = this.world.current?.id;
    if (!zone) return null;
    for (const { key, def } of this.world.entitiesOf('checkpoint')) {
      if (def.type !== 'checkpoint' || !def.story) continue;
      if (!key.startsWith(`${zone}/`)) continue;
      if (!def.story.split(/\s+/).includes(event)) continue;
      if (!this.spawnOf(key, def)) continue;
      this.active = { key, zoneCheckpoint: this.zoneCheckpoint() };
      return key;
    }
    return null;
  }

  state() {
    return { active: this.active?.key ?? null, inUse: this.spawnPoint() !== null, zoneCheckpoint: this.zoneCheckpoint() };
  }

  private zoneCheckpoint() {
    return this.world.checkpoint?.id ?? null;
  }

  /** Current definition of an entity by key, loaded or not (streamed-out zones keep their data). A loaded zone's
   *  hidden entity (its `when` is false) doesn't exist, so a stale checkpoint can't respawn the player. */
  private defOf(key: string): Entity | undefined {
    const slash = key.indexOf('/');
    if (slash <= 0) return undefined;
    const zoneId = key.slice(0, slash);
    if (this.world.zones.has(zoneId)) return this.world.get(key)?.def;
    return this.world.zoneData(zoneId)?.entities.find((e) => e.id === key.slice(slash + 1));
  }

  private spawnOf(key: string, def: CheckpointDef) {
    if (!def.spawn) return this.warn(key, `checkpoint ${key} has no spawn`);
    const target = this.defOf(`${key.slice(0, key.indexOf('/'))}/${def.spawn}`);
    if (!target || (target.type !== 'checkpointSpawn' && target.type !== 'spawn')) return this.warn(key, `checkpoint ${key}: no checkpointSpawn "${def.spawn}" in its zone`);
    return target;
  }

  private warn(key: string, msg: string): undefined {
    if (!this.warned.has(key)) console.warn(`[checkpoints] ${msg}`);
    this.warned.add(key);
    return undefined;
  }
}
