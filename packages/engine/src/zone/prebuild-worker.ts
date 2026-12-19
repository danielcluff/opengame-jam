// Geometry worker: builds surf ramp and terrain geometry off the main thread (see prebuild.ts).

import { buildSurfRamp } from './curve';
import { buildTerrain } from './terrain';
import { packGeometry, packSamples, type PrebuildJob, type PrebuildResult } from './prebuild-pack';

self.onmessage = (ev: MessageEvent<PrebuildJob>) => {
  const job = ev.data;
  const transfer: Transferable[] = [];
  let msg: PrebuildResult;
  try {
    if (job.kind === 'ramp') {
      const g = buildSurfRamp(job.params, job.opts);
      const samples = packSamples(g.samples);
      transfer.push(samples.buffer, g.vertices.buffer, g.indices.buffer);
      msg = { key: job.key, ok: true, kind: 'ramp', data: { render: packGeometry(g.render, transfer), rails: packGeometry(g.rails, transfer), vertices: g.vertices, indices: g.indices, samples } };
    } else {
      const g = buildTerrain(job.params);
      // vertices shares its buffer with the render positions: send a copy of the collider's
      const vertices = g.vertices.slice();
      transfer.push(vertices.buffer, g.indices.buffer);
      msg = { key: job.key, ok: true, kind: 'terrain', data: { render: packGeometry(g.render, transfer), lines: packGeometry(g.lines, transfer), vertices, indices: g.indices } };
    }
  } catch (e) {
    msg = { key: job.key, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  (self as unknown as Worker).postMessage(msg, transfer);
};
