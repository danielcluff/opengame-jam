// Off-main-thread geometry for streamed zones. Surf ramps (kilometre-long data streams) and terrain are pure
// functions of their entity data and cost 5–60 ms each to build, in one piece, on the frame the zone build reaches
// them. When a zone is constructed deferred (streamed), ZoneRuntime asks for each of them here; a worker builds them
// while the zone builds its other entities, and the build then only wraps the returned arrays (`take*`). Builds
// skip ahead past an entity whose geometry is still in the worker (`pending`); finish() (the player got there first)
// and editor edits build synchronously as before. Results nobody took expire after a while.

import type * as THREE from 'three/webgpu';
import type { CurveSample, SurfRampBuildOptions, SurfRampParams } from './curve';
import type { TerrainParams } from './terrain';
import { unpackGeometry, unpackSamples, type PackedRamp, type PackedTerrain, type PrebuildJob, type PrebuildResult } from './prebuild-pack';

/** Seconds a finished result waits to be taken before it's dropped (its zone unloaded or built it synchronously). */
const EXPIRE_S = 60;

export interface PrebuiltRamp {
  render: THREE.BufferGeometry;
  rails: THREE.BufferGeometry;
  vertices: Float32Array;
  indices: Int32Array;
  /** Baked Box3D collision data for vertices/indices (Physics.addMeshData), when the worker could bake it. */
  mesh?: Uint8Array;
  samples: CurveSample[];
}

export interface PrebuiltTerrain {
  render: THREE.BufferGeometry;
  lines: THREE.BufferGeometry;
  vertices: Float32Array;
  indices: Int32Array;
  /** Baked Box3D collision data for vertices/indices (Physics.addMeshData), when the worker could bake it. */
  mesh?: Uint8Array;
}

class GeometryPrebuild {
  /** Off: everything builds on the main thread (no Worker, or `?prebuild=off`). */
  enabled = typeof Worker !== 'undefined' && !(typeof location !== 'undefined' && /[?&]prebuild=(off|0)\b/.test(location.search));
  private worker: Worker | null = null;
  private pendingKeys = new Set<string>();
  private done = new Map<string, { at: number; result: PrebuildResult }>();
  /** Jobs sent and results used (__sandbox / debugging). */
  readonly stats = { sent: 0, used: 0, expired: 0, failed: 0 };

  private ensureWorker() {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./prebuild-worker.ts', import.meta.url), { type: 'module', name: 'geometry' });
    w.onmessage = (ev: MessageEvent<PrebuildResult>) => {
      const r = ev.data;
      this.pendingKeys.delete(r.key);
      if (!r.ok) {
        this.stats.failed++;
        console.warn('[prebuild] geometry worker failed:', r.error);
        return;
      }
      this.done.set(r.key, { at: performance.now(), result: r });
    };
    w.onerror = (e) => {
      console.warn('[prebuild] geometry worker error, building on the main thread from now on', e.message);
      this.enabled = false;
      this.pendingKeys.clear();
    };
    this.worker = w;
    return w;
  }

  private send(job: PrebuildJob) {
    if (!this.enabled || this.pendingKeys.has(job.key) || this.done.has(job.key)) return;
    this.expire();
    this.pendingKeys.add(job.key);
    this.stats.sent++;
    this.ensureWorker().postMessage(job);
  }

  private expire() {
    const now = performance.now();
    for (const [k, v] of this.done)
      if (now - v.at > EXPIRE_S * 1000) {
        this.done.delete(k);
        this.stats.expired++;
      }
  }

  requestRamp(params: SurfRampParams, opts: SurfRampBuildOptions) {
    this.send({ key: rampKey(params, opts), kind: 'ramp', params, opts });
  }

  requestTerrain(params: TerrainParams) {
    this.send({ key: terrainKey(params), kind: 'terrain', params });
  }

  /** Still being built in the worker. */
  rampPending(params: SurfRampParams, opts: SurfRampBuildOptions) {
    return this.pendingKeys.has(rampKey(params, opts));
  }

  terrainPending(params: TerrainParams) {
    return this.pendingKeys.has(terrainKey(params));
  }

  /** The worker's geometry for these parameters, if it's ready (each result is taken once). */
  takeRamp(params: SurfRampParams, opts: SurfRampBuildOptions): PrebuiltRamp | null {
    const r = this.take(rampKey(params, opts));
    if (!r || r.kind !== 'ramp') return null;
    const d: PackedRamp = r.data;
    return { render: unpackGeometry(d.render), rails: unpackGeometry(d.rails), vertices: d.vertices, indices: d.indices, mesh: d.mesh, samples: unpackSamples(d.samples) };
  }

  takeTerrain(params: TerrainParams): PrebuiltTerrain | null {
    const r = this.take(terrainKey(params));
    if (!r || r.kind !== 'terrain') return null;
    const d: PackedTerrain = r.data;
    return { render: unpackGeometry(d.render), lines: unpackGeometry(d.lines), vertices: d.vertices, indices: d.indices, mesh: d.mesh };
  }

  private take(key: string) {
    const e = this.done.get(key);
    if (!e || !e.result.ok) return null;
    this.done.delete(key);
    this.stats.used++;
    return e.result;
  }

  state() {
    return { enabled: this.enabled, pending: this.pendingKeys.size, ready: this.done.size, ...this.stats };
  }
}

// Keys: the whole parameter object (zone entity data is plain JSON; a few hundred bytes for a ramp's anchors)
const rampKey = (p: SurfRampParams, o: SurfRampBuildOptions) => 'ramp:' + JSON.stringify(p) + JSON.stringify(o);
const terrainKey = (p: TerrainParams) => 'terrain:' + JSON.stringify(p);

/** The page's geometry prebuilder (one worker). */
export const geometryPrebuild = new GeometryPrebuild();
