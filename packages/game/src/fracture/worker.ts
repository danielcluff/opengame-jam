// Fracture worker: runs three-pinata off the main thread (a 5-piece Voronoi fracture of a 6k-triangle enemy takes
// ~40 ms, the glass bowl far longer). Takes plain attribute arrays, returns each fragment centered on its own
// bounding-box center plus that center, so the main thread only builds BufferGeometries.

import * as THREE from 'three';
import { DestructibleMesh, FractureOptions } from '@dgreenheck/three-pinata';
import type { FractureJob, FractureResult, FragmentData } from './types';

self.onmessage = (ev: MessageEvent<FractureJob>) => {
  const job = ev.data;
  try {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(job.position, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(job.normal, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(job.uv, 2));
    if (job.index) geo.setIndex(new THREE.BufferAttribute(job.index, 1));
    const mesh = new DestructibleMesh(geo);
    const seedPoints = job.seedPoints && Array.from({ length: job.seedPoints.length / 3 }, (_, i) =>
      new THREE.Vector3(job.seedPoints![i * 3], job.seedPoints![i * 3 + 1], job.seedPoints![i * 3 + 2]));
    const pieces: THREE.Mesh[] = mesh.fracture(new FractureOptions({
      fractureMethod: 'voronoi',
      fragmentCount: job.count,
      voronoiOptions: { mode: '3D', seedPoints, useApproximation: job.approximate, approximationNeighborCount: 16 },
      seed: job.seed,
    }));
    // Voronoi cells of a model with separate parts (legs, multi-mesh models) come back as several islands each:
    // fold the smallest fragments into their nearest neighbour until there are `count` (when seeds weren't given).
    if (!seedPoints) {
      while (pieces.length > job.count) {
        let small = 0;
        const size = (m: THREE.Mesh) => m.geometry.getAttribute('position').count;
        for (let i = 1; i < pieces.length; i++) if (size(pieces[i]) < size(pieces[small])) small = i;
        const [gone] = pieces.splice(small, 1);
        let near = 0;
        for (let i = 1; i < pieces.length; i++)
          if (pieces[i].position.distanceToSquared(gone.position) < pieces[near].position.distanceToSquared(gone.position)) near = i;
        pieces[near] = merged(pieces[near], gone);
      }
    }
    const fragments: FragmentData[] = [];
    const transfer: ArrayBufferLike[] = [];
    for (const piece of pieces) {
      const g = piece.geometry;
      const pos = g.getAttribute('position');
      if (!pos || pos.count < 4) continue;
      const index = g.getIndex();
      const f: FragmentData = {
        center: [piece.position.x, piece.position.y, piece.position.z],
        position: new Float32Array(pos.array as ArrayLike<number>),
        normal: new Float32Array(g.getAttribute('normal').array as ArrayLike<number>),
        uv: new Float32Array(g.getAttribute('uv').array as ArrayLike<number>),
        index: index ? new Uint32Array(index.array as ArrayLike<number>) : null,
        groups: g.groups.map((gr) => [gr.start, gr.count, gr.materialIndex ?? 0]),
      };
      fragments.push(f);
      transfer.push(f.position.buffer, f.normal.buffer, f.uv.buffer);
      if (f.index) transfer.push(f.index.buffer);
    }
    const result: FractureResult = { id: job.id, fragments };
    (self as unknown as Worker).postMessage(result, transfer as Transferable[]);
  } catch (err) {
    const result: FractureResult = { id: job.id, fragments: [], error: String(err) };
    (self as unknown as Worker).postMessage(result);
  }
};

/** `b` folded into `a` (both centered on their own position, materials grouped 0 / 1), recentered. */
function merged(a: THREE.Mesh, b: THREE.Mesh): THREE.Mesh {
  const parts = [a, b].map((m) => {
    const g = m.geometry.clone();
    g.translate(m.position.x, m.position.y, m.position.z);
    return g.index ? g.toNonIndexed() : g;
  });
  // Outer faces of both first, then cut faces of both
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [];
  const counts = [0, 0];
  for (const material of [0, 1]) {
    for (const g of parts) {
      const groups = g.groups.length ? g.groups : [{ start: 0, count: g.getAttribute('position').count, materialIndex: 0 }];
      const p = g.getAttribute('position'), n = g.getAttribute('normal'), t = g.getAttribute('uv');
      for (const gr of groups) {
        if ((gr.materialIndex ?? 0) !== material) continue;
        for (let i = gr.start; i < gr.start + gr.count; i++) {
          pos.push(p.getX(i), p.getY(i), p.getZ(i));
          nrm.push(n.getX(i), n.getY(i), n.getZ(i));
          uv.push(t.getX(i), t.getY(i));
        }
        counts[material] += gr.count;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.addGroup(0, counts[0], 0);
  g.addGroup(counts[0], counts[1], 1);
  g.computeBoundingBox();
  const center = g.boundingBox!.getCenter(new THREE.Vector3());
  g.translate(-center.x, -center.y, -center.z);
  const out = new THREE.Mesh(g);
  out.position.copy(center);
  return out;
}
