// Letting go of objects that left the scene. three keeps a RenderObject for everything it ever drew, held by "dispose"
// listeners on the object's material and geometry. Ours are shared and never disposed (that would throw away compiled
// shaders), so every unloaded zone stayed in memory with all its geometry: ~200 MB per lap of the game's zones, and ever
// longer garbage collection pauses.
//
// This drops the per-object part only. Compiled pipelines and node materials stay cached until their material is
// disposed, so an object that comes back is drawn again without compiling anything.

import type * as THREE from 'three/webgpu';

export const releaseTuning = {
  /** Seconds an object must be out of the scene and undrawn (short absences, like pooled effects, cost nothing). */
  after: 15,
  /** Objects looked at per call: the whole list is gone through every few seconds, without a spike. */
  perTick: 150,
  /** At most this many let go per call. */
  releases: 40,
};

interface NodeState {
  usedTimes: number;
}

interface BindGroup {
  bindings: { isSampledTexture?: boolean; texture?: object; groupNode?: { shared: boolean } }[];
}

interface RenderObject {
  _bindings: BindGroup[] | null;
  initialCacheKey: number;
  object: THREE.Object3D;
  material: THREE.Material;
  geometry: THREE.BufferGeometry;
  onMaterialDispose: () => void;
  onGeometryDispose: () => void;
  onDispose: () => void;
  getAttributes(): THREE.BufferAttribute[];
  getChainArray(): object[];
}

interface Tracked {
  ro: RenderObject;
  passId: string | undefined;
  /** When it was first seen out of the scene (s), else null. */
  gone: number | null;
}

interface Internals {
  _objects: {
    createRenderObject(...args: unknown[]): RenderObject;
    getChainMap(passId?: string): { delete(keys: object[]): void };
  };
  _geometries: {
    initGeometry(ro: RenderObject): void;
    wireframes: WeakMap<THREE.BufferGeometry, THREE.BufferAttribute>;
    attributes: { delete(attribute: unknown): void };
    info: { memory: { geometries: number } };
    _geometryDisposeListeners: Map<THREE.BufferGeometry, () => void> | WeakTable;
  };
  _textures: { has(texture: object): boolean; get(texture: object): { bindGroups?: Set<BindGroup> } };
  _nodes: {
    delete(ro: RenderObject): void;
    get(ro: RenderObject): { nodeBuilderState?: NodeState };
    nodeBuilderCache: Map<number, NodeState>;
  };
}

/** Is it part of something that's drawn? Full-screen quads have no parent and stay. */
function inScene(object: THREE.Object3D) {
  if (!object.parent) return !(object as THREE.Mesh).isMesh || !!(object as { isQuadMesh?: boolean }).isQuadMesh;
  let top = object;
  while (top.parent) top = top.parent;
  return (top as THREE.Scene).isScene === true;
}

/** Stands in for a Map of three's without keeping its keys alive. */
class WeakTable {
  private map = new WeakMap<object, unknown>();
  constructor(from: Iterable<[object, unknown]>) {
    for (const [key, value] of from) this.map.set(key, value);
  }
  get(key: object) {
    return this.map.get(key);
  }
  has(key: object) {
    return this.map.has(key);
  }
  set(key: object, value: unknown) {
    this.map.set(key, value);
    return this;
  }
  delete(key: object) {
    return this.map.delete(key);
  }
  clear() {
    this.map = new WeakMap();
  }
  /** Only walked when the whole renderer is disposed, which the game never does. */
  entries(): [object, unknown][] {
    return [];
  }
}

/** Tracks everything `renderer` draws (call after `renderer.init()`); call `tick(seconds)` once a frame. */
export function releaseUnused(renderer: THREE.WebGPURenderer) {
  const { _objects: objects, _geometries: geometries, _nodes: nodes, _textures: textures } = renderer as unknown as Internals;
  // three's memory statistics listed every vertex buffer in a plain Map, which alone kept them all alive
  const info = renderer.info as unknown as { memoryMap: Map<object, unknown> | WeakTable };
  info.memoryMap = new WeakTable(info.memoryMap as Map<object, unknown>);
  // Likewise every geometry nobody disposed (character outlines share their model's buffers, so they aren't)
  geometries._geometryDisposeListeners = new WeakTable(geometries._geometryDisposeListeners as Map<object, unknown>);
  const list: Tracked[] = [];
  /** The render object a geometry's own dispose listener keeps (three's Geometries.initGeometry). */
  const keeper = new WeakMap<THREE.BufferGeometry, RenderObject>();
  let cursor = 0;
  let released = 0;

  const create = objects.createRenderObject;
  objects.createRenderObject = function (...args) {
    const ro = create.apply(this, args);
    const entry: Tracked = { ro, passId: args[10] as string | undefined, gone: null };
    list.push(entry);
    if (!watched.has(ro.material)) {
      watched.add(ro.material);
      ro.material.addEventListener('dispose', ({ target }) => dead.add(target as THREE.Material));
    }
    // Disposed by three itself (its material or shader changed): nothing left to let go
    const onDispose = ro.onDispose;
    ro.onDispose = () => {
      forgetBindings(ro);
      onDispose();
      disposed.add(ro);
    };
    return ro;
  };
  const disposed = new WeakSet<RenderObject>();
  const watched = new WeakSet<THREE.Material>();
  /** Disposed at least once: what's drawn or compiled with one afterwards (a background compile still running) isn't worth keeping. */
  const dead = new WeakSet<THREE.Material>();

  const init = geometries.initGeometry;
  geometries.initGeometry = function (ro) {
    init.call(this, ro);
    keeper.set(ro.geometry, ro);
  };

  /** Same clean-up as three's listener, without the render object: a shared geometry outlives the first thing drawn with it. */
  const handOver = (ro: RenderObject) => {
    const geometry = ro.geometry;
    const old = geometries._geometryDisposeListeners.get(geometry) as (() => void) | undefined;
    keeper.delete(geometry);
    if (!old) return;
    const attributes = [...ro.getAttributes()];
    const onDispose = () => {
      geometries.info.memory.geometries--;
      if (geometry.index) geometries.attributes.delete(geometry.index);
      for (const a of attributes) geometries.attributes.delete(a);
      const wire = geometries.wireframes.get(geometry);
      if (wire) geometries.attributes.delete(wire);
      geometry.removeEventListener('dispose', onDispose);
      geometries._geometryDisposeListeners.delete(geometry);
    };
    geometry.removeEventListener('dispose', old);
    geometry.addEventListener('dispose', onDispose);
    geometries._geometryDisposeListeners.set(geometry, onDispose);
  };

  /**
   * Every texture lists the bind groups it was ever used in (to rebuild them when it's disposed) and three takes none
   * off again, so a shared texture kept those of every zone. Groups shared between objects stay.
   */
  const forgetBindings = (ro: RenderObject) => {
    for (const group of ro._bindings ?? []) {
      if (group.bindings[0]?.groupNode?.shared) continue;
      for (const { isSampledTexture, texture } of group.bindings) {
        if (isSampledTexture && texture && textures.has(texture)) textures.get(texture).bindGroups?.delete(group);
      }
    }
  };

  /** Node materials kept compiled for a material whose objects were let go. */
  const kept = new WeakMap<THREE.Material, Map<number, NodeState>>();
  const giveBack = (key: number, state: NodeState) => {
    if (--state.usedTimes === 0 && nodes.nodeBuilderCache.get(key) === state) nodes.nodeBuilderCache.delete(key);
  };
  /** One use of the object's node material passes to its material, which gives it back when disposed. */
  const keepCompiled = (ro: RenderObject) => {
    const state = nodes.get(ro).nodeBuilderState;
    if (!state) return;
    const { material, initialCacheKey: key } = ro;
    let states = kept.get(material);
    if (!states) {
      const own = (states = new Map<number, NodeState>());
      kept.set(material, own);
      const onDispose = () => {
        material.removeEventListener('dispose', onDispose);
        kept.delete(material);
        for (const [k, st] of own) giveBack(k, st);
      };
      material.addEventListener('dispose', onDispose);
    }
    if (states.get(key) === state) giveBack(key, state);
    else states.set(key, state);
  };

  const release = ({ ro, passId }: Tracked) => {
    if (keeper.get(ro.geometry) === ro) handOver(ro);
    ro.material.removeEventListener('dispose', ro.onMaterialDispose);
    ro.geometry.removeEventListener('dispose', ro.onGeometryDispose);
    objects.getChainMap(passId).delete(ro.getChainArray());
    forgetBindings(ro);
    // An instanced mesh's node material is built for that mesh alone: nothing can use it again
    if ((ro.object as THREE.InstancedMesh).isInstancedMesh || dead.has(ro.material)) nodes.delete(ro);
    else keepCompiled(ro);
    released++;
  };

  const drop = (i: number) => {
    list[i] = list[list.length - 1];
    list.pop();
  };

  return {
    tick(now: number) {
      let releases = 0;
      for (let n = Math.min(releaseTuning.perTick, list.length); n > 0 && list.length && releases < releaseTuning.releases; n--) {
        if (cursor >= list.length) cursor = 0;
        const entry = list[cursor];
        if (disposed.has(entry.ro)) {
          drop(cursor);
          continue;
        }
        if (inScene(entry.ro.object)) entry.gone = null;
        else if (entry.gone === null) entry.gone = now;
        else if (now - entry.gone > releaseTuning.after) {
          release(entry);
          drop(cursor);
          releases++;
          continue;
        }
        cursor++;
      }
    },
    state: () => ({ tracked: list.length, waiting: list.filter((e) => e.gone !== null).length, released }),
  };
}
