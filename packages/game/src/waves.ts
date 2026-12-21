// Wave encounters (enemyWave entity + wave-controlled enemySpawn entities).
//
// An `enemyWave` entity defines one encounter in its zone:
//   - `waves` waves run in order (1..waves).
//   - `enemySpawn` entities in the same zone with `encounter` = its id and `wave` = n belong to wave n. Each has its
//     own position / count / radius / enemy kind (and optional `spawnDelay`); their `activation` / `respawn` are unused.
//   - The encounter starts when the player (in that zone) comes within `activation` meters, after `startDelay` s.
//   - With `releaseFlag`, a wave starting while that flag is unset spawns its enemies held in place (frozen,
//     unaware and invulnerable) until the flag is set; `onWaveRelease` fires and they walk out/fight.
//   - A wave is cleared when every enemy spawned for it is dead; the next starts `waveDelay` s later.
//   - Clearing the last wave sets the encounter's `flag` (saved with Flags) and calls `onCleared` (reward).
//   - Entities are already filtered by `when` (World.entities()), so cleared or not-yet-unlocked encounters never run.
//   - Runtime wave progress is not saved: death / leaving clears an unfinished encounter. A cleared encounter is gone
//     forever through its flag.
// An encounter with no spawners in wave 1 is dormant (content not authored yet), so future stages can sit in the
// zone data, gated by `when`, before their spawners are placed.

import type { Entity, World } from '@game/engine';
import type { EnemySystem } from './enemies/enemies';
import type { Flags } from './flags';
import type { Player } from './pmove';

export type WaveEncounterDef = Extract<Entity, { type: 'enemyWave' }>;
export type WaveSpawnerDef = Extract<Entity, { type: 'enemySpawn' }>;

export interface WaveEvent {
  /** Encounter key, "<zone>/<entity id>". */
  key: string;
  def: WaveEncounterDef;
  /** Current wave (1-based). */
  wave: number;
  waves: number;
  /** Wave started while its `releaseFlag` was unset: enemies are held in place until `onWaveRelease`. */
  held: boolean;
}

export interface WaveCallbacks {
  onStart?: (e: { key: string; def: WaveEncounterDef }) => void;
  onWaveStart?: (e: WaveEvent) => void;
  /** A held wave's `releaseFlag` became set: its frozen enemies now patrol and fight. */
  onWaveRelease?: (e: WaveEvent) => void;
  onWaveCleared?: (e: WaveEvent) => void;
  onCleared?: (e: { key: string; def: WaveEncounterDef }) => void;
}

interface WaveSpawner {
  key: string;
  def: WaveSpawnerDef;
}

interface PendingSpawn {
  key: string;
  def: WaveSpawnerDef;
  delay: number;
}

interface Run {
  def: WaveEncounterDef;
  /** Changes when the encounter or its spawners are edited live: the run starts over. */
  sig: string;
  /** Spawner groups for each wave; index 0 is unused. */
  spawners: WaveSpawner[][];
  phase: 'idle' | 'starting' | 'wave' | 'between' | 'done';
  /** 0 before the first wave starts. */
  wave: number;
  timer: number;
  /** EnemySystem managed group key for the current wave ("" when no wave is running). */
  group: string;
  /** Current wave is spawned frozen and waiting for `def.releaseFlag`. */
  held: boolean;
  pending: PendingSpawn[];
}

export class WaveSystem {
  private runs = new Map<string, Run>();

  constructor(
    private world: World,
    private enemies: EnemySystem,
    private player: Pick<Player, 'position'>,
    private flags: Pick<Flags, 'set' | 'has'>,
    private callbacks: WaveCallbacks = {},
  ) {}

  /** Fixed tick. Call after EnemySystem.tick so deaths this tick count immediately. */
  tick(dt: number) {
    // Visible encounters (when conditions already applied) and which spawners belong to each.
    const visible = new Map<string, { def: WaveEncounterDef; spawners: WaveSpawner[] }>();
    for (const { key, def } of this.world.entitiesOf('enemyWave')) {
      if (def.type === 'enemyWave') visible.set(key, { def, spawners: [] });
    }
    for (const { key, def } of this.world.entitiesOf('enemySpawn')) {
      if (def.type !== 'enemySpawn' || !def.encounter) continue;
      const zone = key.slice(0, key.indexOf('/'));
      const owner = visible.get(`${zone}/${def.encounter}`);
      if (owner) owner.spawners.push({ key, def });
    }
    // Encounter no longer exists (its flag hid it, zone unloaded, deleted): drop its enemies and state.
    for (const [key, run] of this.runs) {
      if (visible.has(key)) continue;
      this.clearRun(run);
      this.runs.delete(key);
    }
    const current = this.world.current?.id ?? '';
    for (const [key, { def, spawners }] of visible) {
      const zone = key.slice(0, key.indexOf('/'));
      if (zone !== current) continue; // only the player's zone runs; other loaded zones wait
      const sig = JSON.stringify([def, spawners.map((s) => [s.key, s.def])]);
      let run = this.runs.get(key);
      if (run && run.sig !== sig) {
        // Live edit (editor / MCP): start the encounter over.
        this.clearRun(run);
        run = undefined;
      }
      if (!run) {
        const byWave: WaveSpawner[][] = Array.from({ length: def.waves + 1 }, () => []);
        for (const s of spawners) if (s.def.wave >= 1 && s.def.wave <= def.waves) byWave[s.def.wave].push(s);
        run = { def, sig, spawners: byWave, phase: 'idle', wave: 0, timer: 0, group: '', held: false, pending: [] };
        this.runs.set(key, run);
      }
      this.step(key, run, dt);
    }
  }

  /** Forget runtime progress and remove every enemy the wave system spawned (death, zone reload, editor, tools). */
  reset() {
    for (const run of this.runs.values()) this.clearRun(run);
    this.runs.clear();
  }

  state() {
    return {
      encounters: [...this.runs].map(([key, r]) => ({
        key,
        id: r.def.id,
        name: r.def.name ?? '',
        phase: r.phase,
        wave: r.wave,
        waves: r.def.waves,
        alive: r.group ? this.enemies.waveGroupAlive(r.group) : 0,
        pending: r.pending.length,
        held: r.held,
        releaseFlag: r.def.releaseFlag ?? '',
        spawners: r.spawners.slice(1).map((list) => list.length),
        flag: r.def.flag ?? '',
        reward: r.def.reward,
        /** False when wave 1 has no spawners authored yet (dormant future stage). */
        ready: r.spawners[1].length > 0,
      })),
    };
  }

  private step(key: string, run: Run, dt: number) {
    const def = run.def;
    if (run.phase === 'done') return;
    if (run.phase === 'idle') {
      if (!run.spawners[1].length) return; // dormant: no wave content authored yet
      const p = this.player.position;
      const dx = p.x - def.position[0];
      const dy = p.y - def.position[1];
      const dz = p.z - def.position[2];
      if (dx * dx + dy * dy + dz * dz > def.activation * def.activation) return;
      run.phase = 'starting';
      run.timer = def.startDelay;
      run.wave = 0;
      this.callbacks.onStart?.({ key, def });
      if (run.timer > 0) return;
    }
    if (run.phase === 'starting' || run.phase === 'between') {
      run.timer -= dt;
      if (run.timer > 0) return;
      this.beginWave(key, run, run.wave + 1);
      return;
    }
    // phase === 'wave'
    if (run.held) {
      if (!def.releaseFlag || !this.flags.has(def.releaseFlag)) return;
      run.held = false;
      this.enemies.releaseWaveGroup(run.group);
      this.callbacks.onWaveRelease?.({ key, def, wave: run.wave, waves: def.waves, held: false });
    }
    if (!this.enemies.hasWaveGroup(run.group)) {
      // EnemySystem was reset without us (tool / reload): start the encounter over.
      run.phase = 'idle';
      run.wave = 0;
      run.pending = [];
      run.held = false;
      run.group = '';
      return;
    }
    for (let i = run.pending.length - 1; i >= 0; i--) {
      const p = run.pending[i];
      p.delay -= dt;
      if (p.delay > 0) continue;
      run.pending.splice(i, 1);
      this.enemies.addWaveSpawner(run.group, p.key, p.def, run.held);
    }
    if (run.pending.length) return;
    if (this.enemies.waveGroupAlive(run.group) > 0) return;
    // Wave wiped out.
    const event: WaveEvent = { key, def, wave: run.wave, waves: def.waves, held: false };
    this.enemies.clearWaveGroup(run.group);
    run.group = '';
    this.callbacks.onWaveCleared?.(event);
    if (run.wave < def.waves) {
      run.phase = 'between';
      run.timer = def.waveDelay;
      return;
    }
    run.phase = 'done';
    if (def.flag) this.flags.set(def.flag, true);
    this.callbacks.onCleared?.({ key, def });
  }

  private beginWave(key: string, run: Run, wave: number) {
    const def = run.def;
    const group = `${key}#wave-${wave}`;
    run.phase = 'wave';
    run.wave = wave;
    run.group = group;
    run.held = !!def.releaseFlag && !this.flags.has(def.releaseFlag);
    run.pending = [];
    this.enemies.beginWaveGroup(group);
    const spawners = [...run.spawners[wave]].sort((a, b) => a.def.spawnDelay - b.def.spawnDelay);
    for (const s of spawners) {
      if (s.def.spawnDelay > 0) run.pending.push({ key: s.key, def: s.def, delay: s.def.spawnDelay });
      else this.enemies.addWaveSpawner(group, s.key, s.def, run.held);
    }
    this.callbacks.onWaveStart?.({ key, def, wave, waves: def.waves, held: run.held });
  }

  private clearRun(run: Run) {
    if (run.group) this.enemies.clearWaveGroup(run.group);
    run.group = '';
    run.held = false;
    run.pending = [];
  }
}
