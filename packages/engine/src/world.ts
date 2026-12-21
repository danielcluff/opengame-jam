// World streaming: one shared coordinate space cut into zones (content/zones/<id>/zone.json).
//
// The zone the player is in is "current". Current + its neighbours stay loaded; other zones unload a
// few seconds after they stop being needed. Loading = fetch + parse (async), then the zone's bodies and
// meshes are built over several frames within a per-frame time budget. If the player gets inside a zone
// that's still building, the rest is built at once (a hitch beats falling through the floor).
//
// Game systems read entities across every loaded zone through this class (the ZoneSet interface), so
// enemies, pickups, pads and bosses work in whichever zones are loaded. Entities are addressed by
// EntityInstance.key ("<zone>/<id>"), since ids are only unique within a zone.

import * as THREE from 'three/webgpu';
import type { MoverPlane, Physics } from '@game/box3d-wasm';
import { isShield, shieldObserver, shieldPulse } from './render/hubShell';
import { ZoneRuntime, estimateZoneBounds, type EntityInstance, type SurfaceInfo, type ZoneChange } from './zone/runtime';
import type { Entity, Zone, ZoneBackdrop } from './zone/schema';

/** Key of an entity that `fromKey` refers to by `target`: "<zone>/<id>" as is, a bare id in fromKey's zone. */
export function keyOfTarget(fromKey: string, target: string) {
  return target.includes('/') ? target : `${fromKey.slice(0, fromKey.indexOf('/'))}/${target}`;
}

/** Read access to entities in every loaded zone. */
export interface ZoneSet {
  /** The zone the player is in (not every loaded neighbour); absent on editor/test sets. */
  readonly current?: { id: string } | null;
  entities(): Iterable<EntityInstance>;
  /** Only those of one type (indexed: use it for anything that runs every tick or frame). */
  entitiesOf(type: Entity['type']): Iterable<EntityInstance>;
  get(key: string): EntityInstance | undefined;
  /** Key of the entity that owns a physics shape. */
  entityOfShape(shape: number): string | undefined;
  surfaceOf(shape: number): SurfaceInfo | undefined;
}

export interface WorldOptions {
  scene: THREE.Scene;
  physics: Physics;
  gravity: number;
  /** Fetch and validate a zone file. */
  fetchZone(id: string): Promise<Zone>;
  /** Seconds a zone stays loaded after it stops being needed. */
  unloadDelay?: number;
}

export type WorldEvent =
  | { kind: 'loaded'; zone: ZoneRuntime }
  | { kind: 'unloaded'; id: string }
  | { kind: 'entered'; zone: ZoneRuntime; from: string | null }
  | { kind: 'change'; zone: ZoneRuntime; change: ZoneChange }
  | { kind: 'error'; id: string; error: string };

interface Slot {
  zone: ZoneRuntime;
  /** performance.now() when it stopped being needed (null = needed). */
  unneededSince: number | null;
  /** When loading started, for the load-time stat. */
  started: number;
  builtMs?: number;
  off: () => void;
}

type Point = { x: number; y: number; z: number };

export class World implements ZoneSet {
  /** Loaded zones (fully built or still building), in load order. */
  readonly zones = new Map<string, ZoneRuntime>();
  current: ZoneRuntime | null = null;
  /** Zone whose spawn point the player respawns at (the last zone entered that has one). */
  checkpoint: ZoneRuntime | null = null;
  /** A loaded zone is still building (streamed builds of other systems wait for it: one budget per frame). */
  get building() {
    for (const s of this.slots.values()) if (!s.zone.ready) return true;
    return false;
  }

  /** Build budget in ms per update() while a zone is building. */
  budgetMs = 3;

  private slots = new Map<string, Slot>();
  private fetching = new Map<string, Promise<Zone | null>>();
  private failed = new Map<string, string>();
  /**
   * Last known data of every zone that has been loaded, so unloading and reloading keeps live edits
   * (editor, MCP) that weren't saved yet. Zone JSON is small; meshes and bodies are what get freed.
   */
  private cache = new Map<string, Zone>();
  /** Real bounds of zones that were built and then unloaded (better than an estimate from their data). */
  private lastBounds = new Map<string, THREE.Box3>();
  private listeners = new Set<(e: WorldEvent) => void>();
  private _editorView = false;
  private shown?: (def: Entity) => boolean;
  private generation = 0;

  constructor(private opts: WorldOptions) {}

  // ---------------------------------------------------------------------------------------------
  // Events

  on(fn: (e: WorldEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: WorldEvent) {
    for (const fn of this.listeners) fn(e);
  }

  // ---------------------------------------------------------------------------------------------
  // Loading

  /**
   * Unload everything and start in zone `id` (built immediately). Its neighbours start loading.
   * `data` skips the fetch (live reloads).
   */
  async start(id: string, data?: Zone) {
    const gen = ++this.generation;
    for (const zid of [...this.slots.keys()]) this.unload(zid);
    const zone = data ?? this.cache.get(id) ?? (await this.opts.fetchZone(id));
    if (gen !== this.generation) return this.current!;
    const z = this.add(zone, false);
    this.enter(z);
    this.requestNeighbours();
    return z;
  }

  /**
   * Replace the whole world with one zone (the shipped editor's own level): unload everything, forget every
   * cached/catalog zone, then build and enter `data`. Nothing else can stream back in around it.
   */
  isolate(data: Zone) {
    ++this.generation;
    for (const zid of [...this.slots.keys()]) this.unload(zid);
    this.cache.clear();
    this.lastBounds.clear();
    this.failed.clear();
    this.fetching.clear();
    this.checkpoint = null;
    const z = this.add(data, false);
    this.enter(z);
    return z;
  }

  /** Load a zone if it isn't loaded or loading. Resolves when it's added (it may still be building). */
  load(id: string): Promise<ZoneRuntime | null> {
    const loaded = this.zones.get(id);
    if (loaded) return Promise.resolve(loaded);
    if (this.failed.has(id)) return Promise.resolve(null);
    const gen = this.generation;
    let p = this.fetching.get(id);
    if (!p) {
      const cached = this.cache.get(id);
      p = cached
        ? Promise.resolve(cached)
        : this.opts.fetchZone(id).catch((e: unknown) => {
            const msg = e instanceof Error ? e.message : String(e);
            this.failed.set(id, msg);
            this.emit({ kind: 'error', id, error: msg });
            console.warn(`[world] zone "${id}" failed to load: ${msg}`);
            return null;
          });
      this.fetching.set(id, p);
    }
    return p.then((zone) => {
      this.fetching.delete(id);
      if (!zone || gen !== this.generation) return null;
      return this.zones.get(id) ?? this.add(zone, true);
    });
  }

  /**
   * Zone files that exist (dev: the editor lists content/zones). Adds data for zones not seen yet;
   * zones already loaded or cached keep their (possibly edited) data.
   */
  setCatalog(zones: Zone[]) {
    for (const z of zones) if (!this.cache.has(z.id) && !this.zones.has(z.id)) this.cache.set(z.id, z);
  }

  /** Every zone id known: loaded, cached or from the catalog. */
  knownZones(): string[] {
    return [...new Set([...this.zones.keys(), ...this.cache.keys()])].sort();
  }

  /** Current data of a zone, loaded or not (live edits included). */
  zoneData(id: string): Zone | undefined {
    return this.zones.get(id)?.toJSON() ?? this.cache.get(id);
  }

  /** Boundary of any known zone: live if loaded, else the last built bounds, else an estimate from its data. */
  zoneBounds(id: string): THREE.Box3 | undefined {
    const z = this.zones.get(id);
    if (z) return z.bounds();
    const data = this.cache.get(id);
    if (!data) return undefined;
    return this.lastBounds.get(id) ?? estimateZoneBounds(data);
  }

  /** Load a zone and build it completely (editor jumping to a zone). */
  async loadNow(id: string) {
    const z = await this.load(id);
    if (z && !z.ready) {
      z.finish();
      const slot = this.slots.get(id);
      if (slot) slot.builtMs = performance.now() - slot.started;
    }
    return z;
  }

  /** Replace a loaded zone's contents in place (zone file written by a tool). False if it isn't loaded. */
  reload(data: Zone) {
    this.cache.set(data.id, data);
    this.failed.delete(data.id);
    const old = this.zones.get(data.id);
    if (!old) return false;
    const wasCurrent = this.current === old;
    const wasCheckpoint = this.checkpoint === old;
    this.unload(data.id);
    const z = this.add(data, false);
    if (wasCurrent) this.current = z;
    if (wasCheckpoint) this.checkpoint = z;
    if (wasCurrent) this.requestNeighbours();
    return true;
  }

  unload(id: string) {
    const slot = this.slots.get(id);
    if (!slot) return;
    this.cache.set(id, slot.zone.toJSON());
    if (slot.zone.ready) this.lastBounds.set(id, slot.zone.bounds().clone());
    slot.off();
    slot.zone.dispose();
    this.slots.delete(id);
    this.zones.delete(id);
    if (this.current === slot.zone) this.current = null;
    if (this.checkpoint === slot.zone) this.checkpoint = null;
    this.emit({ kind: 'unloaded', id });
  }

  private add(data: Zone, deferred: boolean) {
    this.cache.set(data.id, data);
    const started = performance.now();
    const zone = new ZoneRuntime(this.opts.scene, this.opts.physics, data, this.opts.gravity, { deferred, shown: this.shown });
    zone.editorView = this._editorView;
    const off = zone.onChange((change) => this.emit({ kind: 'change', zone, change }));
    const slot: Slot = { zone, unneededSince: null, started, off };
    if (zone.ready) slot.builtMs = performance.now() - started;
    this.slots.set(data.id, slot);
    this.zones.set(data.id, zone);
    this.emit({ kind: 'loaded', zone });
    return zone;
  }

  private requestNeighbours() {
    for (const n of this.current ? this.neighboursOf(this.current) : []) void this.load(n);
  }

  /**
   * Zones kept loaded with this one: its `neighbours`, the zones its portals lead to, and their neighbours (a
   * portal view shows the target zone and the zones joined to it). Two portals deep: a portal view shows the
   * portals in it too (hub → hallway → zone).
   */
  neighboursOf(z: ZoneRuntime) {
    const out = new Set(z.neighbours);
    const bd = this.backdropOf(z.id);
    if (bd) out.add(bd.zone);
    const through = (l: string) => {
      out.add(l);
      const lb = this.backdropOf(l);
      if (lb) out.add(lb.zone);
      for (const n of this.zones.get(l)?.neighbours ?? this.zoneData(l)?.neighbours ?? []) if (n !== z.id) out.add(n);
    };
    for (const l of z.linkedZones()) {
      through(l);
      for (const l2 of this.linkedZonesOf(l)) if (l2 !== z.id) through(l2);
    }
    out.delete(z.id);
    return [...out];
  }

  /** The zones a zone's portals lead to (from its file while it isn't loaded). */
  private linkedZonesOf(id: string): string[] {
    const loaded = this.zones.get(id);
    if (loaded) return loaded.linkedZones();
    const out = new Set<string>();
    for (const def of this.zoneData(id)?.entities ?? []) {
      if (def.type !== 'portal' || !def.target.includes('/')) continue;
      const t = def.target.slice(0, def.target.indexOf('/'));
      if (t !== id) out.add(t);
    }
    return [...out];
  }

  private shieldTime = 0;

  /** A hard airborne strike lights the shield around the player for 300 ms. Sliding along
   * the wall has almost no incoming normal velocity and cannot retrigger it. Returns true on the hard strike. */
  tickShield(dt: number, incoming: Point | null, contacts: MoverPlane[]) {
    let struck = false;
    this.shieldTime = Math.max(0, this.shieldTime - dt);
    if (this.current?.id !== 'hub') this.shieldTime = 0;
    else if (incoming && !this.shieldTime) {
      for (const { shape, normal } of contacts) {
        const impactSpeed = -(incoming.x * normal.x + incoming.z * normal.z);
        if (Math.abs(normal.y) > 0.2 || impactSpeed < 15) continue;
        const id = this.current.entityOfShape(shape);
        const def = id && this.current.entities.get(id)?.def;
        if (!def || !isShield(def)) continue;
        this.shieldTime = 0.3;
        struck = true;
        break;
      }
    }
    shieldPulse.value = THREE.MathUtils.smoothstep(this.shieldTime, 0, 0.22);
    return struck;
  }

  /** A zone's backdrop (3D skybox): its own, or its `skyFrom` zone's. */
  backdropOf(id: string): ZoneBackdrop | undefined {
    const z = this.zones.get(id) ?? this.zoneData(id);
    if (!z) return undefined;
    if (z.backdrop) return z.backdrop;
    if (!z.skyFrom) return undefined;
    return (this.zones.get(z.skyFrom) ?? this.zoneData(z.skyFrom))?.backdrop;
  }

  private enter(zone: ZoneRuntime) {
    const from = this.current?.id ?? null;
    this.current = zone;
    if (!zone.ready) zone.finish();
    if ([...zone.entities.values()].some((e) => e.def.type === 'spawn' && !e.hidden)) this.checkpoint = zone;
    this.emit({ kind: 'entered', zone, from });
  }

  // ---------------------------------------------------------------------------------------------
  // Per frame

  /**
   * Pick the current zone from the player's position, keep current + neighbours loaded, build pending
   * zones within the time budget and unload what's no longer needed. Call once per frame.
   */
  update(player: Point) {
    const p = new THREE.Vector3(player.x, player.y, player.z);

    shieldObserver.value.set(player.x, player.y + 1.1, player.z);

    // Building zones the player is already inside get finished now
    this.finishContaining(p);

    // Current zone: stay while inside it; otherwise the smallest loaded zone containing the player
    if (!this.current || !this.current.bounds().containsPoint(p)) {
      let best: ZoneRuntime | null = null;
      let bestVol = Infinity;
      for (const z of this.zones.values()) {
        if (z === this.current) continue;
        const b = z.bounds();
        if (!b.containsPoint(p)) continue;
        const s = b.getSize(new THREE.Vector3());
        const vol = s.x * s.y * s.z;
        if (vol < bestVol) {
          best = z;
          bestVol = vol;
        }
      }
      if (best) {
        this.enter(best);
        this.requestNeighbours();
      }
    }

    const needed = new Set<string>(this.current ? [this.current.id, ...this.neighboursOf(this.current)] : []);
    for (const [id, slot] of this.slots) if (slot.zone.bounds().containsPoint(p)) needed.add(id);
    // Neighbours that aren't loaded (e.g. unloaded while the editor was open) load again
    for (const id of needed) if (!this.zones.has(id) && !this.fetching.has(id)) void this.load(id);
    this.stream(p, needed);
  }

  /**
   * Editor streaming: zones whose boundary is within `radius` of the editor camera are loaded, plus the
   * player's zone and `keep` (the zone being edited). The player's zone doesn't change; its neighbours
   * load again when play resumes (update()). Loading is by distance only, so the range is easy to read.
   * Distance is measured across the ground (height ignored), so flying up for an overview doesn't unload things.
   */
  updateEditor(camera: Point, radius: number, keep: string[] = []) {
    const p = new THREE.Vector3(camera.x, camera.y, camera.z);
    shieldObserver.value.copy(p);
    const q = new THREE.Vector3();
    const needed = new Set<string>([...keep, ...(this.current ? [this.current.id] : [])]);
    for (const id of this.knownZones()) {
      const b = this.zoneBounds(id);
      // Loaded zones stay until 15 m further out, so hovering at the edge doesn't load/unload over and over
      const reach = this.zones.has(id) ? radius + 15 : radius;
      if (b && !b.isEmpty() && b.distanceToPoint(q.set(p.x, THREE.MathUtils.clamp(p.y, b.min.y, b.max.y), p.z)) <= reach) needed.add(id);
    }
    for (const id of needed) if (!this.zones.has(id) && !this.fetching.has(id)) void this.load(id);
    this.stream(p, needed);
  }

  private finishContaining(p: THREE.Vector3) {
    for (const slot of this.slots.values()) {
      if (!slot.zone.ready && slot.zone.bounds().containsPoint(p)) {
        slot.zone.finish();
        slot.builtMs = performance.now() - slot.started;
      }
    }
  }

  /** Build pending zones within the budget (nearest first) and unload zones not in `needed` after the delay. */
  private stream(p: THREE.Vector3, needed: Set<string>) {
    for (const z of this.zones.values()) {
      z.refreshWater();
      z.refreshUnions();
      z.refreshRails();
      z.refreshGlowBatches();
    }
    const now = performance.now();
    const deadline = now + this.budgetMs;
    const building = [...this.slots.values()].filter((s) => !s.zone.ready);
    building.sort((a, b) => a.zone.bounds().distanceToPoint(p) - b.zone.bounds().distanceToPoint(p));
    for (const slot of building) {
      if (performance.now() >= deadline) break;
      if (slot.zone.buildStep(deadline)) slot.builtMs = performance.now() - slot.started;
    }

    for (const [id, slot] of [...this.slots]) {
      if (needed.has(id)) {
        slot.unneededSince = null;
        continue;
      }
      slot.unneededSince ??= now;
      if (now - slot.unneededSince >= (this.opts.unloadDelay ?? 3) * 1000) this.unload(id);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Queries (ZoneSet)

  /** Entities of the loaded zones that exist (hidden ones, whose `when` isn't met, are skipped). */
  *entities(): Iterable<EntityInstance> {
    for (const z of this.zones.values()) for (const e of z.entities.values()) if (!e.hidden) yield e;
  }

  *entitiesOf(type: Entity['type']): Iterable<EntityInstance> {
    for (const z of this.zones.values()) for (const e of z.entities.ofType(type)) if (!e.hidden) yield e;
  }

  get(key: string) {
    const slash = key.indexOf('/');
    if (slash < 0) return undefined;
    const e = this.zones.get(key.slice(0, slash))?.entities.get(key.slice(slash + 1));
    return e?.hidden ? undefined : e;
  }

  /**
   * Which entities exist, in every zone (loaded now or later): the game's flags against their `when`
   * conditions, or the editor's difficulty preview. Call again whenever the flags change.
   */
  setShown(shown: ((def: Entity) => boolean) | undefined) {
    this.shown = shown;
    for (const z of this.zones.values()) z.setShown(shown);
  }

  entityOfShape(shape: number) {
    for (const z of this.zones.values()) {
      const id = z.entityOfShape(shape);
      if (id !== undefined) return `${z.id}/${id}`;
    }
    return undefined;
  }

  surfaceOf(shape: number) {
    for (const z of this.zones.values()) {
      const s = z.surfaceOf(shape);
      if (s) return s;
    }
    return undefined;
  }

  /** Switch an entity off/on by key (see ZoneRuntime.setDisabled). */
  setDisabled(key: string, off: boolean) {
    const slash = key.indexOf('/');
    this.zones.get(key.slice(0, slash))?.setDisabled(key.slice(slash + 1), off);
  }

  /** Slide a door by entity key (see ZoneRuntime.setDoor). */
  setDoor(key: string, t: number) {
    const slash = key.indexOf('/');
    this.zones.get(key.slice(0, slash))?.setDoor(key.slice(slash + 1), t);
  }

  /** Offset an entity from where it's placed, by entity key (see ZoneRuntime.setOffset). */
  setOffset(key: string, x: number, y: number, z: number) {
    const slash = key.indexOf('/');
    this.zones.get(key.slice(0, slash))?.setOffset(key.slice(slash + 1), x, y, z);
  }

  /** Break a crate by entity key (see ZoneRuntime.breakEntity). */
  breakEntity(key: string) {
    const slash = key.indexOf('/');
    this.zones.get(key.slice(0, slash))?.breakEntity(key.slice(slash + 1));
  }

  /** Bring back every broken crate in the loaded zones. */
  restoreBroken() {
    for (const z of this.zones.values()) z.restoreBroken();
  }

  /** Water surface height if the point is inside water in any loaded zone (up to `above` m over the surface), else null. */
  waterAt(p: Point, above = 0): number | null {
    for (const z of this.zones.values()) {
      const s = z.waterAt(p.x, p.y, p.z, above);
      if (s !== null) return s;
    }
    return null;
  }

  /** Water surface height over (x, z) in any loaded zone (ignores height: for clamping a camera above water), else null. */
  waterTopAt(x: number, z: number): number | null {
    for (const zone of this.zones.values()) {
      const s = zone.waterTopAt(x, z);
      if (s !== null) return s;
    }
    return null;
  }

  /** Respawn point: the checkpoint zone's spawn, else the current zone's (or its origin). */
  spawnPoint() {
    return (this.checkpoint ?? this.current)?.spawnPoint() ?? { position: new THREE.Vector3(0, 1, 0), yaw: 0 };
  }

  syncDynamics(seconds = 0) {
    for (const z of this.zones.values()) z.syncDynamics(seconds);
  }

  /** Update instanced glow-strip transforms now (movers/deck collapse moved entity objects directly). */
  refreshGlowBatches(forceTransforms = false) {
    for (const z of this.zones.values()) z.refreshGlowBatches(forceTransforms);
  }

  get editorView() {
    return this._editorView;
  }
  set editorView(on: boolean) {
    this._editorView = on;
    for (const z of this.zones.values()) z.editorView = on;
  }

  /** Summary for the HUD and MCP. */
  state() {
    const r = (v: THREE.Vector3) => [v.x, v.y, v.z].map((n) => Math.round(n * 10) / 10);
    return {
      current: this.current?.id ?? null,
      checkpoint: this.checkpoint?.id ?? null,
      known: this.knownZones(),
      loaded: [...this.slots.values()].map(({ zone, unneededSince, builtMs }) => {
        const b = zone.bounds();
        return {
          id: zone.id,
          name: zone.name,
          entities: zone.entities.size,
          pending: zone.pendingCount,
          neighbours: [...zone.neighbours],
          bounds: b.isEmpty() ? null : { min: r(b.min), max: r(b.max) },
          builtMs: builtMs === undefined ? null : Math.round(builtMs),
          unloadingIn: unneededSince === null ? null : Math.max(0, (this.opts.unloadDelay ?? 3) - (performance.now() - unneededSince) / 1000),
        };
      }),
      loading: [...this.fetching.keys()],
      failed: Object.fromEntries(this.failed),
    };
  }
}
