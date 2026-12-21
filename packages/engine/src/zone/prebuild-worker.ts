// Geometry worker: builds surf ramp and terrain geometry off the main thread (see prebuild.ts).

import { MeshBaker } from '@game/box3d-wasm';
import { buildSurfRamp } from './curve';
import { buildTerrain } from './terrain';
import { packGeometry, packSamples, type PrebuildJob, type PrebuildResult } from './prebuild-pack';

// The colliders' Box3D collision data is baked here too (its own Box3D module, no world): building a big mesh shape
// costs ~0.3 µs per triangle (10 ms for a 33k-triangle stream) on the frame the zone build reaches it.
let baker: Promise<MeshBaker | null> | null = null;
const bakerReady = () =>
  (baker ??= MeshBaker.create().catch((e) => {
    console.warn('[prebuild] no Box3D in the geometry worker: colliders build on the main thread', e);
    return null;
  }));

// One job at a time, in order (the baker loads once, before the first)
let chain = Promise.resolve();
self.onmessage = (ev: MessageEvent<PrebuildJob>) => {
  chain = chain.then(async () => run(ev.data, await bakerReady()));
};

function bake(b: MeshBaker | null, vertices: Float32Array, indices: Int32Array, transfer: Transferable[]) {
  if (!b || !indices.length) return undefined;
  const mesh = b.bake(vertices, indices) ?? undefined;
  if (mesh) transfer.push(mesh.buffer);
  return mesh;
}

function run(job: PrebuildJob, b: MeshBaker | null) {
  const transfer: Transferable[] = [];
  let msg: PrebuildResult;
  try {
    if (job.kind === 'ramp') {
      const g = buildSurfRamp(job.params, job.opts);
      const mesh = job.opts.collision === false ? undefined : bake(b, g.vertices, g.indices, transfer);
      const samples = packSamples(g.samples);
      transfer.push(samples.buffer, g.vertices.buffer, g.indices.buffer);
      msg = { key: job.key, ok: true, kind: 'ramp', data: { render: packGeometry(g.render, transfer), rails: packGeometry(g.rails, transfer), vertices: g.vertices, indices: g.indices, mesh, samples } };
    } else {
      const g = buildTerrain(job.params);
      // vertices shares its buffer with the render positions: send a copy of the collider's
      const vertices = g.vertices.slice();
      const mesh = bake(b, vertices, g.indices, transfer);
      transfer.push(vertices.buffer, g.indices.buffer);
      msg = { key: job.key, ok: true, kind: 'terrain', data: { render: packGeometry(g.render, transfer), lines: packGeometry(g.lines, transfer), vertices, indices: g.indices, mesh } };
    }
  } catch (e) {
    msg = { key: job.key, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  (self as unknown as Worker).postMessage(msg, transfer);
}
