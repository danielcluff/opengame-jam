// Editor view of the world's zones: each zone's boundary (its geometry plus a 10 m gutter, see
// ZONE_GUTTER) as a light wireframe grid box with the zone's name on top. Loaded zones get the grid;
// zones that aren't loaded show an outline of their (estimated) boundary, so the whole world's layout
// is visible from anywhere.

import * as THREE from 'three/webgpu';

export interface ZoneOutline {
  id: string;
  name: string;
  box: THREE.Box3;
  loaded: boolean;
}

type Style = 'edit' | 'selected' | 'loaded' | 'far';

const STYLE: Record<Style, { color: number; grid: number; edge: number }> = {
  selected: { color: 0x00ffff, grid: 0.22, edge: 1 },
  edit: { color: 0x00ffff, grid: 0.1, edge: 0.55 },
  loaded: { color: 0x8899ff, grid: 0.06, edge: 0.3 },
  far: { color: 0x8899ff, grid: 0, edge: 0.25 },
};

/** Grid spacing: 10 m, doubled until there are at most ~24 cells along the longest side. */
function spacing(size: THREE.Vector3) {
  let s = 10;
  while (Math.max(size.x, size.y, size.z) / s > 24) s *= 2;
  return s;
}

function gridLines(box: THREE.Box3) {
  const { min, max } = box;
  const s = spacing(box.getSize(new THREE.Vector3()));
  const out: number[] = [];
  const ticks = (a: number, b: number) => {
    const t: number[] = [];
    for (let v = Math.ceil(a / s) * s; v < b - 1e-6; v += s) if (v > a + 1e-6) t.push(v);
    return t;
  };
  // Lines on the 6 faces: for each axis pair (u, v) and both ends of the third axis w
  const axes: ['x' | 'y' | 'z', 'x' | 'y' | 'z', 'x' | 'y' | 'z'][] = [
    ['x', 'y', 'z'],
    ['x', 'z', 'y'],
    ['y', 'z', 'x'],
  ];
  const p = new THREE.Vector3();
  const push = (u: string, uv: number, v: string, vv: number, w: string, wv: number) => {
    p.set(0, 0, 0);
    (p as unknown as Record<string, number>)[u] = uv;
    (p as unknown as Record<string, number>)[v] = vv;
    (p as unknown as Record<string, number>)[w] = wv;
    out.push(p.x, p.y, p.z);
  };
  for (const [u, v, w] of axes) {
    for (const wv of [min[w], max[w]]) {
      for (const uv of ticks(min[u], max[u])) {
        push(u, uv, v, min[v], w, wv);
        push(u, uv, v, max[v], w, wv);
      }
      for (const vv of ticks(min[v], max[v])) {
        push(u, min[u], v, vv, w, wv);
        push(u, max[u], v, vv, w, wv);
      }
    }
  }
  return out;
}

function edgeLines(box: THREE.Box3) {
  const { min: a, max: b } = box;
  const c = [
    [a.x, a.y, a.z], [b.x, a.y, a.z], [b.x, a.y, b.z], [a.x, a.y, b.z],
    [a.x, b.y, a.z], [b.x, b.y, a.z], [b.x, b.y, b.z], [a.x, b.y, b.z],
  ];
  const e = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  return e.flatMap((i) => c[i]);
}

function label(text: string, color: number, opacity: number) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = '600 40px ui-monospace, Menlo, monospace';
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 24;
  canvas.height = 56;
  ctx.font = font;
  ctx.fillStyle = 'rgba(5, 8, 16, 0.65)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 12, canvas.height / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity, depthWrite: false, depthTest: false, fog: false, toneMapped: false });
  const sprite = new THREE.Sprite(mat);
  sprite.userData.aspect = canvas.width / canvas.height;
  sprite.renderOrder = 10;
  return sprite;
}

export class ZoneBoundaries {
  readonly root = new THREE.Group();
  private items = new Map<string, { sig: string; obj: THREE.Group }>();

  constructor() {
    this.root.name = 'editor:zone-bounds';
  }

  update(zones: ZoneOutline[], editId: string, zoneSelected: boolean, camera: THREE.Camera) {
    const seen = new Set<string>();
    for (const z of zones) {
      if (z.box.isEmpty()) continue;
      seen.add(z.id);
      const style: Style = z.id === editId ? (zoneSelected ? 'selected' : 'edit') : z.loaded ? 'loaded' : 'far';
      const r = (v: THREE.Vector3) => [v.x, v.y, v.z].map((n) => n.toFixed(2)).join(',');
      const sig = `${style}|${z.name}|${r(z.box.min)}|${r(z.box.max)}`;
      const cur = this.items.get(z.id);
      if (cur?.sig === sig) continue;
      if (cur) this.disposeObj(cur.obj);
      const obj = this.build(z, style);
      this.root.add(obj);
      this.items.set(z.id, { sig, obj });
    }
    // Labels keep a readable size on screen at any distance
    for (const { obj } of this.items.values()) {
      const tag = obj.getObjectByName('label') as THREE.Sprite | undefined;
      if (!tag) continue;
      const h = Math.max(1.5, tag.position.distanceTo(camera.position) * 0.03);
      tag.scale.set(h * tag.userData.aspect, h, 1);
    }
    for (const [id, item] of this.items) {
      if (seen.has(id)) continue;
      this.disposeObj(item.obj);
      this.items.delete(id);
    }
  }

  private build(z: ZoneOutline, style: Style) {
    const st = STYLE[style];
    const g = new THREE.Group();
    g.name = `bounds:${z.id}`;
    // The grid fades with distance (fog); the outline doesn't, so the world's layout reads from anywhere
    const lines = (pts: number[], opacity: number, fog: boolean) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: st.color, transparent: true, opacity, depthWrite: false, toneMapped: false, fog }));
      ls.raycast = () => {}; // never pickable
      return ls;
    };
    if (st.grid > 0) g.add(lines(gridLines(z.box), st.grid, true));
    g.add(lines(edgeLines(z.box), st.edge, false));
    const size = z.box.getSize(new THREE.Vector3());
    const tag = label(z.name && z.name !== z.id ? `${z.id} · ${z.name}` : z.id, st.color, Math.max(0.5, st.edge));
    const h = THREE.MathUtils.clamp(Math.max(size.x, size.z) * 0.04, 2, 8);
    tag.scale.set(h * tag.userData.aspect, h, 1);
    tag.position.set((z.box.min.x + z.box.max.x) / 2, z.box.max.y + h * 0.75, (z.box.min.z + z.box.max.z) / 2);
    tag.raycast = () => {};
    tag.name = 'label';
    g.add(tag);
    return g;
  }

  private disposeObj(obj: THREE.Object3D) {
    obj.removeFromParent();
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      // Never a sprite's geometry: all sprites share one, and freeing it breaks every other sprite (WebGPU
      // "Buffer used in submit while destroyed" whenever one is in view)
      if (m.geometry && !(o as THREE.Sprite).isSprite) m.geometry.dispose();
      const mat = m.material as (THREE.Material & { map?: THREE.Texture }) | undefined;
      mat?.map?.dispose();
      mat?.dispose();
    });
  }
}
