/** A fracture request for the worker (worker.ts). Arrays are copies the worker may keep. */
export interface FractureJob {
  id: number;
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  index: Uint32Array | null;
  /** Voronoi cells (ignored when seedPoints is given). */
  count: number;
  seed: number;
  /** Optional Voronoi seeds, xyz, in the geometry's space. */
  seedPoints?: Float32Array;
  /** K-nearest-neighbour Voronoi (much faster for many seeds; cells may overlap a little). */
  approximate: boolean;
}

export interface FragmentData {
  /** Where the fragment's (centered) geometry sits in the source geometry's space. */
  center: [number, number, number];
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  index: Uint32Array | null;
  /** [start, count, materialIndex]: 0 = the original surface, 1 = cut faces. */
  groups: [number, number, number][];
}

export interface FractureResult {
  id: number;
  fragments: FragmentData[];
  error?: string;
}
