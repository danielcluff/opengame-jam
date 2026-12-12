import * as THREE from 'three/webgpu';
import type { ZoneRuntime } from '@game/engine';

/**
 * Editor-only ghosting: a ghosted entity is drawn as a thin outline only (its meshes and lines move to
 * a layer no camera renders, so they're also skipped by viewport picking) and clicks go through it.
 * Useful where alternatives overlap (geometry swapped by flags, movers). Nothing is saved to the zone;
 * the editor keeps the set per browser session. Not applied while the editor is closed.
 */
const GHOST_LAYER = 30;
/** Above this many vertices (or with no creases, or instanced) a mesh is outlined by its bounding box instead of its edges. */
const MAX_EDGE_VERTICES = 60000;
const EDGE_ANGLE = 25;

const ghostMaterial = new THREE.LineBasicMaterial({ color: 0x7fd8ff, transparent: true, opacity: 0.55, depthWrite: false });

interface Applied {
  object: THREE.Object3D;
  layers: Map<THREE.Object3D, number>;
  overlays: THREE.LineSegments[];
}

export class Ghosts {
  /** "zone/id" keys. */
  readonly keys = new Set<string>();
  private applied = new Map<string, Applied>();

  has(zone: string, id: string) {
    return this.keys.has(`${zone}/${id}`);
  }

  /** Ghost (or show) these ids in `zone`. With `on` unset: ghost all unless all are already ghosted. */
  toggle(zone: string, ids: string[], on?: boolean) {
    const keys = ids.map((id) => `${zone}/${id}`);
    const value = on ?? !keys.every((k) => this.keys.has(k));
    for (const k of keys) {
      if (value) this.keys.add(k);
      else this.keys.delete(k);
    }
    return value;
  }

  clear(zone?: string) {
    for (const k of [...this.keys]) if (!zone || k.startsWith(`${zone}/`)) this.keys.delete(k);
  }

  /**
   * Per frame: apply to the current objects of ghosted entities (a rebuild makes a new object), undo
   * entities no longer ghosted. `active` false undoes everything (editor closed).
   */
  sync(zones: ZoneRuntime[], active: boolean) {
    const want = new Map<string, THREE.Object3D>();
    if (active) {
      for (const z of zones) {
        for (const k of this.keys) {
          if (!k.startsWith(`${z.id}/`)) continue;
          const obj = z.entities.get(k.slice(z.id.length + 1))?.object;
          if (obj) want.set(k, obj);
        }
      }
    }
    for (const [k, a] of this.applied) {
      if (want.get(k) === a.object) continue;
      unapply(a);
      this.applied.delete(k);
    }
    for (const [k, obj] of want) if (!this.applied.has(k)) this.applied.set(k, apply(obj));
  }
}

function apply(object: THREE.Object3D): Applied {
  const a: Applied = { object, layers: new Map(), overlays: [] };
  const meshes: THREE.Mesh[] = [];
  object.traverse((o) => {
    if (o.userData.ghostOverlay || (o as THREE.Light).isLight) return; // lights keep lighting
    a.layers.set(o, o.layers.mask);
    o.layers.set(GHOST_LAYER);
    const m = o as THREE.Mesh & { isLine2?: boolean; isLineSegments2?: boolean };
    if (m.isMesh && !m.isLine2 && !m.isLineSegments2 && m.geometry?.attributes.position) meshes.push(m);
  });
  for (const m of meshes) {
    const geo = m.geometry;
    const instanced = (m as THREE.InstancedMesh).isInstancedMesh;
    let edges: THREE.BufferGeometry | null = null;
    if (!instanced && geo.attributes.position.count <= MAX_EDGE_VERTICES) {
      edges = new THREE.EdgesGeometry(geo, EDGE_ANGLE);
      if (!edges.attributes.position.count) edges = null; // smooth (sphere, bowl): no creases to draw
    }
    if (!edges) {
      // Big, smooth or instanced: the bounding box (instanced = all instances)
      if (instanced) (m as THREE.InstancedMesh).computeBoundingBox();
      else geo.computeBoundingBox();
      const box = instanced ? (m as THREE.InstancedMesh).boundingBox! : geo.boundingBox!;
      if (box.isEmpty()) continue;
      edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(...box.getSize(new THREE.Vector3()).toArray()));
      edges.translate(...box.getCenter(new THREE.Vector3()).toArray());
    }
    const line = new THREE.LineSegments(edges, ghostMaterial);
    line.userData.ghostOverlay = true;
    line.raycast = () => {};
    line.frustumCulled = false;
    m.add(line);
    a.overlays.push(line);
  }
  return a;
}

function unapply(a: Applied) {
  for (const [o, mask] of a.layers) o.layers.mask = mask;
  for (const l of a.overlays) {
    l.removeFromParent();
    l.geometry.dispose();
  }
}
