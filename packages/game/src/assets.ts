// Asset streaming: big models (glTF) load when a zone that uses them loads, not at startup.
//
//   AssetStreamer  one cached load per URL (concurrent requests share it), owners per URL, unload after
//                  `unloadDelay` seconds with no owner (geometry, textures and materials freed). `keep` = never
//                  unloaded (models used everywhere: companion, enemies).
//   ZoneAssets     owner = zone id: when a zone loads (current or neighbour, so usually well before the player
//                  gets there) its entities' assets start loading; when it unloads they're released.
//   model-cache    downloads go through a one-day device cache (Cache Storage, keyed by the content-hashed
//                  file name), so an unchanged model isn't downloaded again after a reload or a new deploy.
//   makeWarmer     compiles a freshly loaded model's pipelines in the background through the real scene pass
//                  (renderer.compileAsync, the same render target and clipping as the game) and uploads its
//                  textures, so its first frame on screen doesn't stall on shader compilation.
//
// Systems say what an entity needs with an AssetProvider (bosses: their creature model; enemies: their kind's
// model). The loader is made in one place (`gltfLoader`) with the Draco and KTX2 decoders the optimized models
// need (tools/assets/optimize-models.ts; decoder files in content/decoders/, served at ./decoders/).
// `configureModelDecoders(renderer)` must run after renderer.init() and before the first model loads.

import * as THREE from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { isCharacterOutline, type Entity, type World, type ZoneRuntime } from '@game/engine';
import { fetchModelBytes, modelCacheState } from './model-cache';

export type { GLTF };

/** What an entity needs loaded. `prepare` (optional) also sets it up (e.g. builds a template); it may run often. */
export interface AssetProvider {
  urls(def: Entity, zone: string): string[];
  prepare?(def: Entity, zone: string): Promise<void> | void;
}

type Status = 'loading' | 'ready' | 'failed';

interface Entry {
  url: string;
  status: Status;
  promise: Promise<GLTF>;
  gltf?: GLTF;
  owners: Set<string>;
  keep: boolean;
  bytes: number;
  loadMs?: number;
  /** performance.now() when the last owner let go (null = owned or kept). */
  unownedSince: number | null;
  error?: string;
}

let loader: GLTFLoader | null = null;
/** The one glTF loader, with Draco (geometry) and KTX2 (textures) decoders. */
export function gltfLoader() {
  if (loader) return loader;
  loader = new GLTFLoader();
  const draco = new DRACOLoader().setDecoderPath('./decoders/draco/').setDecoderConfig({ type: 'wasm' });
  draco.preload();
  loader.setDRACOLoader(draco);
  return loader;
}

/** KTX2 needs the renderer to pick a GPU texture format: call once after renderer.init(). */
export function configureModelDecoders(renderer: THREE.WebGPURenderer) {
  const ktx2 = new KTX2Loader().setTranscoderPath('./decoders/basis/');
  ktx2.detectSupport(renderer);
  gltfLoader().setKTX2Loader(ktx2);
}

export class AssetStreamer {
  /** Seconds an asset stays in memory after nothing needs it (coming back soon is free). */
  unloadDelay = 20;
  private entries = new Map<string, Entry>();
  private owned = new Map<string, Set<string>>();
  private seq = 0;

  /** Load (or get) a model. Concurrent calls share one request; a failed load is retried on the next call. */
  load(url: string): Promise<GLTF> {
    const cur = this.entries.get(url);
    if (cur && cur.status !== 'failed') return cur.promise;
    const e: Entry = cur ?? { url, status: 'loading', promise: null!, owners: new Set(), keep: false, bytes: 0, unownedSince: performance.now() };
    e.status = 'loading';
    e.error = undefined;
    const t0 = performance.now();
    e.promise = fetchModelBytes(url, (loaded) => (e.bytes = loaded))
      .then((bytes) => gltfLoader().parseAsync(bytes, new URL('.', new URL(url, location.href)).href))
      .then((gltf) => {
        if (this.entries.get(url) !== e) {
          disposeScene(gltf.scene); // unloaded while loading
          return gltf;
        }
        e.gltf = gltf;
        e.status = 'ready';
        e.loadMs = performance.now() - t0;
        return gltf;
      })
      .catch((err: unknown) => {
        e.status = 'failed';
        e.error = err instanceof Error ? err.message : String(err);
        throw err;
      });
    if (e.owners.size === 0 && !e.keep) e.unownedSince = performance.now();
    this.entries.set(url, e);
    return e.promise;
  }

  /** Never unload this model (used everywhere). Starts loading it. */
  keep(url: string) {
    const p = this.load(url);
    this.entries.get(url)!.keep = true;
    return p;
  }

  /** `owner` (a zone id) needs exactly these models now: starts loading new ones, lets go of the rest. */
  need(owner: string, urls: Iterable<string>) {
    const next = new Set(urls);
    const prev = this.owned.get(owner) ?? new Set<string>();
    for (const url of next) {
      if (prev.has(url)) continue;
      void this.load(url).catch((err) => console.error(`[assets] ${short(url)} failed to load`, err));
      const e = this.entries.get(url)!;
      e.owners.add(owner);
      e.unownedSince = null;
    }
    for (const url of prev) if (!next.has(url)) this.letGo(owner, url);
    if (next.size) this.owned.set(owner, next);
    else this.owned.delete(owner);
  }

  release(owner: string) {
    this.need(owner, []);
  }

  /**
   * Hold a model while something uses it (a boss's clone, an editor preview): it can't be freed until the
   * returned function is called. Loads it if needed.
   */
  acquire(url: string): { gltf: Promise<GLTF>; release: () => void } {
    const owner = `@${++this.seq}`;
    const gltf = this.load(url);
    const e = this.entries.get(url)!;
    e.owners.add(owner);
    e.unownedSince = null;
    let done = false;
    return { gltf, release: () => (done ? undefined : ((done = true), this.letGo(owner, url))) };
  }

  /** Resolves when everything `owner` needs has loaded (or failed). */
  async ready(owner: string) {
    await Promise.all([...(this.owned.get(owner) ?? [])].map((url) => this.entries.get(url)?.promise.catch(() => undefined)));
  }

  /** Call now and then: frees models nobody has needed for `unloadDelay` seconds. */
  tick() {
    const now = performance.now();
    for (const e of [...this.entries.values()]) {
      if (e.keep || e.owners.size || e.unownedSince === null || e.status === 'loading') continue;
      if (now - e.unownedSince < this.unloadDelay * 1000) continue;
      this.entries.delete(e.url);
      // Users (clones) are gone by now: they belong to zones that unloaded at least `unloadDelay` s ago
      if (e.gltf) disposeScene(e.gltf.scene);
    }
  }

  state() {
    const list = [...this.entries.values()].map((e) => ({
      url: short(e.url),
      status: e.status,
      mb: Math.round((e.bytes / 1048576) * 10) / 10,
      loadMs: e.loadMs !== undefined ? Math.round(e.loadMs) : undefined,
      owners: e.keep ? ['(kept)', ...e.owners] : [...e.owners],
      unloadIn: e.unownedSince !== null && !e.keep ? Math.max(0, Math.round(this.unloadDelay - (performance.now() - e.unownedSince) / 1000)) : undefined,
      error: e.error,
    }));
    return { loadedMb: Math.round(list.reduce((a, e) => a + (e.status === 'ready' ? e.mb : 0), 0) * 10) / 10, assets: list };
  }

  /** What the one-day device cache holds (`__sandbox.assets.cacheState()`). */
  cacheState() {
    return modelCacheState();
  }

  private letGo(owner: string, url: string) {
    const e = this.entries.get(url);
    if (!e) return;
    e.owners.delete(owner);
    if (!e.owners.size) e.unownedSince = performance.now();
  }
}

/** The game's streamer (one per page). */
export const assets = new AssetStreamer();

let warmer: ((object: THREE.Object3D) => Promise<void>) | null = null;
/** Set by the app once the renderer and post pipeline exist (see makeWarmer). */
export function setModelWarmer(fn: (object: THREE.Object3D) => Promise<void>) {
  warmer = fn;
}
/** Compile a new model's shaders in the background before it's shown (no-op before setModelWarmer). */
export function warmModel(object: THREE.Object3D) {
  return warmer ? warmer(object) : Promise.resolve();
}

/** Keeps each loaded zone's assets requested (owner = zone id) and runs providers' `prepare`. */
export class ZoneAssets {
  private dirty = new Set<string>();
  private prepared = new Map<string, Promise<unknown>>();

  constructor(
    private world: World,
    private assets: AssetStreamer,
    private providers: AssetProvider[],
  ) {
    for (const z of world.zones.values()) this.dirty.add(z.id);
    world.on((e) => {
      if (e.kind === 'loaded' || e.kind === 'change') this.dirty.add(e.zone.id);
      else if (e.kind === 'unloaded') {
        this.dirty.delete(e.id);
        this.prepared.delete(e.id);
        assets.release(e.id);
      }
    });
  }

  /** Per frame (cheap when nothing changed). */
  tick() {
    for (const id of this.dirty) {
      const z = this.world.zones.get(id);
      if (z) this.refresh(z);
    }
    this.dirty.clear();
    this.assets.tick();
  }

  /** Everything a zone needs, loaded and prepared. */
  async ready(id: string) {
    this.tick();
    await Promise.all([this.assets.ready(id), this.prepared.get(id)]);
  }

  private refresh(z: ZoneRuntime) {
    const urls = new Set<string>();
    const jobs: Promise<unknown>[] = [];
    // Every entity in the file, including ones hidden by their `when` (a flag can show them later)
    for (const def of z.toJSON().entities) {
      for (const p of this.providers) {
        for (const u of p.urls(def, z.id)) urls.add(u);
        const job = p.prepare?.(def, z.id);
        if (job) jobs.push(job.catch((err: unknown) => console.error('[assets]', err)));
      }
    }
    this.assets.need(z.id, urls);
    this.prepared.set(z.id, Promise.all(jobs));
  }
}

/**
 * Background shader compile for a new model: `warm(object)` uploads its textures one per frame, then compiles the
 * pipelines `object` will use through the game's scene pass (a chunk of its meshes per frame, which also creates
 * their vertex buffers) and the backdrop/portal target format. Objects
 * that aren't in the scene are added just for the (synchronous) collection step, so nothing shows.
 */
/** A render context the game draws the scene with: target, MRT and renderer call depth (three keys shaders by all three). */
export interface DrawContext {
  /** The first target seen drawing with it (any target with the same attachments shares the context). */
  target: THREE.RenderTarget;
  mrt: unknown;
  depth: number;
  /** Attachment state as three keys it (format, type, samples, buffers). */
  attachments: string;
}

/** three's attachment-state key for a render target (RenderContexts.get). */
export function attachmentsOf(t: THREE.RenderTarget) {
  return `${t.textures.length}:${t.texture.format}:${t.texture.type}:${t.samples}:${t.depthBuffer}:${t.stencilBuffer}`;
}

/**
 * Records the render contexts real frames draw with and compiles into any of them. three caches shaders per render
 * context, keyed by target attachments, MRT and the renderer's call depth (how deeply the render call is nested: the
 * main scene pass runs inside the post pipeline at depth 1–2, portal views at 0–1). `compileAsync` always looks its
 * context up at depth 0, so on its own it only warms what's drawn at depth 0. `compile` forces the recorded context
 * for compileAsync's (synchronous) lookup. Only targets with a depth texture count (scene pass, portal views,
 * backdrop), not post-processing passes. Uses three's private RenderContexts.
 */
class DrawContexts {
  readonly list: DrawContext[] = [];
  private listeners: ((c: DrawContext) => void)[] = [];
  private forcing: DrawContext | null = null;

  constructor(private renderer: THREE.WebGPURenderer) {}

  private seen = new Set<string>();

  /** Hook three's context lookup (once the renderer is initialized). False if it isn't yet. */
  hook() {
    const contexts = (this.renderer as unknown as { _renderContexts?: { get(rt: unknown, mrt?: unknown, depth?: number): unknown } })._renderContexts;
    if (!contexts) return false;
    const get = contexts.get.bind(contexts);
    contexts.get = (rt: unknown, mrt: unknown = null, depth = 0) => {
      const f = this.forcing;
      if (f) return get(f.target, f.mrt, f.depth);
      const t = rt as THREE.RenderTarget | null;
      if (t?.depthTexture) this.add(t, mrt, depth);
      return get(rt, mrt, depth);
    };
    return true;
  }

  /** Record a context before any frame draws with it (portal views are first drawn when a portal comes into view). */
  seed(t: THREE.RenderTarget, depth: number, mrt: unknown = null) {
    this.add(t, mrt, depth);
  }

  private add(t: THREE.RenderTarget, mrt: unknown, depth: number) {
    // three's own context key: attachment state, MRT, depth (targets of the same format share a context)
    const attachments = attachmentsOf(t);
    const key = `${attachments}:${mrt ? (mrt as { id?: number }).id : 'default'}:${depth}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const ctx = { target: t, mrt, depth, attachments };
    this.list.push(ctx);
    for (const l of this.listeners) l(ctx);
  }

  onNew(fn: (c: DrawContext) => void) {
    this.listeners.push(fn);
  }

  /** Compiles still running, and when the last one started (`busy`). */
  private pending = 0;
  private lastStart = -Infinity;

  /**
   * A compile is running and started less than `ms` ago. Each compile yields between node builds, but a yield
   * resumes before the next frame, so several in flight pile their slices into one frame (100–180 ms frames while
   * zones warmed in the background); the zone warmer waits for this. Bounded, since a compile may wait a long time
   * on pipelines (or never finish).
   */
  busy(ms = 750) {
    return this.pending > 0 && performance.now() - this.lastStart < ms;
  }

  /** compileAsync for exactly this context. The scene walk happens now; node builds and pipelines finish async. */
  compile(scene: THREE.Scene, camera: THREE.Camera, ctx: DrawContext) {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(ctx.target);
    this.forcing = ctx;
    let job: Promise<void>;
    try {
      job = r.compileAsync(scene, camera);
    } finally {
      this.forcing = null;
      r.setRenderTarget(prev);
    }
    this.pending++;
    this.lastStart = performance.now();
    const done = () => void this.pending--;
    job.then(done, done);
    return job;
  }
}

const drawContextsOf = new WeakMap<THREE.WebGPURenderer, DrawContexts>();
/** The renderer's shared context recorder (hooked on first use after init). */
export function drawContexts(renderer: THREE.WebGPURenderer) {
  let d = drawContextsOf.get(renderer);
  if (!d) {
    d = new DrawContexts(renderer);
    drawContextsOf.set(renderer, d);
  }
  return d;
}

export function makeWarmer(o: {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  camera: () => THREE.Camera;
  /** Render targets the scene is drawn into (null = the canvas). */
  targets: () => (THREE.RenderTarget | null)[];
}) {
  let queue = Promise.resolve();
  const warm = async (object: THREE.Object3D) => {
    const { renderer, scene } = o;
    const dc = drawContexts(renderer);
    // Every context the game draws the scene with (main pass, portal views, backdrop); before the first frames
    // are recorded, the given targets at depth 0.
    const runs: (() => Promise<void>)[] = dc.list.length
      ? dc.list.map((c) => () => dc.compile(scene, o.camera(), c))
      : o.targets().map((t) => () => {
          const prev = renderer.getRenderTarget();
          renderer.setRenderTarget(t);
          try {
            return renderer.compileAsync(scene, o.camera());
          } finally {
            renderer.setRenderTarget(prev);
          }
        });
    const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
    // Textures first, one upload per frame: a compile uploads every texture its materials use at once
    for (const tex of texturesOf(object)) {
      renderer.initTexture(tex);
      await nextFrame();
    }
    /** Collect (synchronously) and compile the object's meshes, or only those in `chunk`. */
    const compile = (run: () => Promise<void>, chunk: Set<THREE.Object3D> | null) => {
      const culled: THREE.Object3D[] = [];
      const counts: THREE.InstancedMesh[] = [];
      const masked: [THREE.Object3D, number][] = [];
      object.traverse((m) => {
        if (m.frustumCulled) {
          culled.push(m);
          m.frustumCulled = false;
        }
        const im = m as THREE.InstancedMesh;
        if (im.isInstancedMesh && im.count === 0) {
          counts.push(im);
          im.count = 1;
        }
        // Layers, not `visible`: a mesh left out must not take its children (outline hulls) with it
        if (chunk && drawable(m) && !chunk.has(m)) {
          masked.push([m, m.layers.mask]);
          m.layers.mask = 0;
        }
      });
      const added = !object.parent;
      if (added) scene.add(object);
      object.updateMatrixWorld(true);
      try {
        // Collects the pipelines synchronously, then builds them asynchronously
        return run();
      } finally {
        if (added) object.removeFromParent();
        for (const m of culled) m.frustumCulled = true;
        for (const im of counts) im.count = 0;
        for (const [m, mask] of masked) m.layers.mask = mask;
      }
    };
    const jobs: Promise<void>[] = [];
    const [first, ...rest] = runs;
    // The first compile creates the vertex buffers: one chunk per frame. The other contexts reuse them.
    if (first) {
      for (const chunk of modelChunks(object)) {
        jobs.push(compile(first, chunk));
        await nextFrame();
      }
    }
    for (const run of rest) {
      jobs.push(compile(run, null));
      await nextFrame();
    }
    await Promise.all(jobs);
  };
  /** One at a time (each compile walks the whole scene). */
  return (object: THREE.Object3D) => (queue = queue.then(() => warm(object)).catch((err) => console.warn('[assets] warm-up failed', err)));
}

function drawable(o: THREE.Object3D) {
  const d = o as THREE.Mesh & { isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
  return !!(d.isMesh || d.isLine || d.isPoints || d.isSprite);
}

/** A model's drawables in groups of at most ~CHUNK_BYTES of vertex data (a bigger mesh is a group of its own). */
function modelChunks(root: THREE.Object3D) {
  const chunks: Set<THREE.Object3D>[] = [];
  const seen = new Set<unknown>(); // attributes are shared (outline hulls)
  let bytes = Infinity;
  root.traverse((o) => {
    if (!drawable(o)) return;
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    let size = 0;
    for (const a of g ? [...Object.values(g.attributes), g.index] : []) {
      const array = (a as THREE.BufferAttribute | null)?.array;
      if (!array || seen.has(array)) continue;
      seen.add(array);
      size += array.byteLength;
    }
    if (bytes + size > CHUNK_BYTES) {
      chunks.push(new Set());
      bytes = 0;
    }
    chunks[chunks.length - 1].add(o);
    bytes += size;
  });
  return chunks;
}

function texturesOf(root: THREE.Object3D) {
  const out = new Set<THREE.Texture>();
  root.traverse((o) => {
    const mats = (o as THREE.Mesh).material;
    if (!mats) return;
    for (const m of Array.isArray(mats) ? mats : [mats])
      for (const v of Object.values(m as unknown as Record<string, unknown>)) if ((v as THREE.Texture)?.isTexture) out.add(v as THREE.Texture);
  });
  return out;
}

/** Free a loaded model's GPU and CPU memory. Only once nothing renders it or a clone of it. */
export function disposeScene(root: THREE.Object3D) {
  for (const tex of texturesOf(root)) {
    const data = tex.source?.data as unknown;
    if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) data.close();
    tex.dispose();
  }
  root.traverse((o) => {
    if (isCharacterOutline(o)) return; // hulls share geometry attributes and the one global outline material
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mats = m.material;
    if (mats) for (const mat of Array.isArray(mats) ? mats : [mats]) mat.dispose();
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
  });
}

function short(url: string) {
  return url.split('/').pop()!.replace(/-[\w-]{8}(\.\w+)$/, '$1');
}

/**
 * Background shader compile for streamed zones. A zone builds over several frames before the player sees it
 * (neighbours, portal targets); without this its first frame on screen builds every new node material and
 * creates every new render pipeline synchronously — tens to hundreds of ms in one frame, much of it on the GPU
 * process where no script profile shows it. Once a zone has finished building (and again after changes that add
 * objects), `tick()` compiles the whole scene with that zone's root made visible for the synchronous collection
 * step, through the same render target as the game. The scene must be the root of the compile: it is the portal
 * clipping group (portals.ts), and the shaders the game draws include that clipping. three's compileAsync builds
 * node materials with yields and creates pipelines asynchronously, so the main thread pays only for the scene walk.
 * Backdrop zones compile into the backdrop target. One zone per frame.
 *
 * Each zone is compiled once per draw context the game uses (`drawContexts`: main pass, portal views, backdrop;
 * plain compileAsync only covers depth-0 contexts, i.e. portal views), one context per frame.
 */
export class ZoneWarmer {
  /** Zones built (or changed) since their last compile, with the frame they were last touched. */
  private dirty = new Map<string, number>();
  private frame = 0;
  /** Compiles done and main-thread ms spent on them (__sandbox.zoneWarmer.stats). */
  readonly stats = { zones: 0, compiles: 0, ms: 0, maxMs: 0, contexts: 0, chunks: 0 };
  /** Compiles still to run: one context and one chunk of a zone each, one per frame. */
  private queue: WarmJob[] = [];
  private hooked = false;

  constructor(
    private o: {
      world: World;
      renderer: THREE.WebGPURenderer;
      scene: THREE.Scene;
      camera: () => THREE.Camera;
      /** Render target of the main view's scene pass (null = canvas). */
      sceneTarget: () => THREE.RenderTarget | null;
      backdropTarget: () => THREE.RenderTarget | null;
      /** Objects outside zone roots that are shown only in this zone (pooled effects): compiled with it. */
      extraRoots?: (zone: string) => THREE.Object3D[];
    },
  ) {
    for (const z of o.world.zones.values()) this.dirty.set(z.id, 0);
    o.world.on((e) => {
      if (e.kind === 'loaded' || e.kind === 'change') this.dirty.set(e.zone.id, this.frame);
      else if (e.kind === 'unloaded') this.dirty.delete(e.id);
    });
  }

  /** Is `id` some loaded zone's backdrop (drawn only into the backdrop target)? */
  private isBackdrop(id: string) {
    for (const z of this.o.world.zones.values()) if (this.o.world.backdropOf(z.id)?.zone === id) return true;
    return false;
  }

  /** Start recording draw contexts; a context first seen after a zone compiled gets that zone compiled for it too. */
  private hook() {
    const dc = drawContexts(this.o.renderer);
    if (!dc.hook()) return;
    this.hooked = true;
    dc.onNew((ctx) => {
      this.stats.contexts = dc.list.length;
      for (const z of this.o.world.zones.values()) if (z.ready && !this.dirty.has(z.id) && this.wants(z.id, ctx)) this.enqueue(z, [ctx]);
    });
    // Portal views and the backdrop draw into half-float targets (same attachments, so one context per depth): at
    // depth 0, and 1 when nested in another view. They may first be drawn on the frame a zone shows up.
    const b = this.o.backdropTarget();
    if (b) for (const depth of [0, 1]) dc.seed(b, depth);
  }

  tick() {
    this.frame++;
    if (!this.hooked) this.hook();
    if (drawContexts(this.o.renderer).busy()) return;
    for (const [id, touched] of this.dirty) {
      const zone = this.o.world.zones.get(id);
      if (!zone) {
        this.dirty.delete(id);
        continue;
      }
      // Wait until it's built and has been quiet for a few frames (batches and rails are made after the last entity)
      if (!zone.ready || this.frame - touched < 3) continue;
      this.dirty.delete(id);
      // A zone compiled again replaces its queued jobs
      this.queue = this.queue.filter((j) => j.zone !== zone);
      let ctxs = drawContexts(this.o.renderer).list.filter((c) => this.wants(id, c));
      if (!ctxs.length) {
        // Nothing drawn yet: compile for the scene target as before (depth 0)
        const target = this.isBackdrop(id) ? this.o.backdropTarget() : this.o.sceneTarget();
        ctxs = target ? [{ target, mrt: null, depth: 0, attachments: attachmentsOf(target) }] : [];
      }
      this.enqueue(zone, ctxs);
    }
    // One compile per frame
    while (this.queue.length) {
      const job = this.queue.shift()!;
      if (this.o.world.zones.get(job.zone.id) !== job.zone || !this.wants(job.zone.id, job.ctx)) continue;
      this.warm(job);
      return;
    }
  }

  /**
   * Jobs for a zone in these contexts, context by context. A zone is compiled in chunks of its entity objects (about
   * CHUNK_BYTES of new geometry each): compiling creates the GPU buffers and bind groups of everything it reaches in
   * one go, ~1500 buffers / 12 MB for the garbage collection zones, a 20–35 ms main-thread stall.
   */
  private enqueue(zone: ZoneRuntime, ctxs: DrawContext[]) {
    const chunks = zoneChunks(zone.root);
    this.stats.chunks = chunks.length;
    for (const ctx of ctxs) chunks.forEach((chunk, i) => this.queue.push({ zone, ctx, chunk, extras: i === 0 }));
  }

  /** Backdrop zones draw only into the backdrop target's contexts; other zones into every context. */
  private wants(zone: string, ctx: DrawContext) {
    if (!this.isBackdrop(zone)) return true;
    const b = this.o.backdropTarget();
    return !!b && ctx.attachments === attachmentsOf(b);
  }

  private warm(job: WarmJob) {
    const { renderer, scene } = this.o;
    const { zone, ctx, chunk } = job;
    const t = performance.now();
    const culled: THREE.Object3D[] = [];
    const counts: THREE.InstancedMesh[] = [];
    // Only this chunk's entity objects are visible to the compile
    const off: THREE.Object3D[] = [];
    const inChunk = new Set(chunk);
    for (const c of zone.root.children)
      if (c.visible && !inChunk.has(c)) {
        c.visible = false;
        off.push(c);
      }
    for (const root of chunk)
      root.traverse((m) => {
        if (m.frustumCulled) {
          culled.push(m);
          m.frustumCulled = false;
        }
        const im = m as THREE.InstancedMesh;
        if (im.isInstancedMesh && im.count === 0) {
          counts.push(im);
          im.count = 1;
        }
      });
    const wasVisible = zone.root.visible;
    zone.root.visible = true;
    zone.root.updateMatrixWorld(true);
    const hidden: THREE.Object3D[] = [];
    if (job.extras)
      for (const root of this.o.extraRoots?.(zone.id) ?? [])
        root.traverse((m) => {
          if (!m.visible) {
            hidden.push(m);
            m.visible = true;
          }
          if (m.frustumCulled) {
            culled.push(m);
            m.frustumCulled = false;
          }
        });
    const prev = renderer.getRenderTarget();
    let compiled: Promise<void> | null = null;
    try {
      // Collects render objects now (synchronously); node builds and pipelines finish asynchronously
      compiled = drawContexts(renderer).compile(scene, this.o.camera(), ctx);
      this.stats.compiles++;
    } catch (err) {
      console.warn('[assets] zone warm-up failed', err);
    } finally {
      renderer.setRenderTarget(prev);
      zone.root.visible = wasVisible;
      for (const c of off) c.visible = true;
      for (const m of hidden) m.visible = false;
      for (const m of culled) m.frustumCulled = true;
      for (const im of counts) im.count = 0;
    }
    compiled?.catch((err) => console.warn('[assets] zone warm-up failed', err));
    const d = performance.now() - t;
    this.stats.zones++;
    this.stats.ms += d;
    this.stats.maxMs = Math.max(this.stats.maxMs, d);
  }
}

interface WarmJob {
  zone: ZoneRuntime;
  ctx: DrawContext;
  /** Top-level objects of the zone's root compiled by this job. */
  chunk: THREE.Object3D[];
  /** Also compile the zone's extraRoots (with its first chunk). */
  extras: boolean;
}

/** New geometry per zone compile chunk (see ZoneWarmer.enqueue). */
const CHUNK_BYTES = 1.5 * 1024 * 1024;
/** Draw objects per chunk (each gets bind groups and render state). */
const CHUNK_OBJECTS = 150;

/** The zone root's visible top-level objects in groups of about CHUNK_BYTES of geometry / CHUNK_OBJECTS draws. */
function zoneChunks(root: THREE.Object3D) {
  const chunks: THREE.Object3D[][] = [];
  let cur: THREE.Object3D[] = [];
  let bytes = 0;
  let objects = 0;
  const seen = new Set<THREE.BufferGeometry>();
  for (const child of root.children) {
    if (!child.visible) continue;
    let b = 0;
    let n = 0;
    child.traverse((o) => {
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!g?.isBufferGeometry) return;
      n++;
      if (seen.has(g)) return;
      seen.add(g);
      for (const a of Object.values(g.attributes)) b += (a as THREE.BufferAttribute).array?.byteLength ?? 0;
      if (g.index) b += g.index.array.byteLength;
    });
    if (cur.length && (bytes + b > CHUNK_BYTES || objects + n > CHUNK_OBJECTS)) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
      objects = 0;
    }
    cur.push(child);
    bytes += b;
    objects += n;
  }
  if (cur.length || !chunks.length) chunks.push(cur);
  return chunks;
}
