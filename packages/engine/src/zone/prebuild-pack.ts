// Plain-array form of built surf ramp / terrain geometry, for the geometry worker (prebuild.ts) to send back.
// Imports only three's math/geometry classes and the pure builders.

import * as THREE from 'three/webgpu';
import type { CurveSample, SurfRampBuildOptions, SurfRampParams } from './curve';
import type { TerrainParams } from './terrain';

export type PrebuildJob =
  | { key: string; kind: 'ramp'; params: SurfRampParams; opts: SurfRampBuildOptions }
  | { key: string; kind: 'terrain'; params: TerrainParams };

type ArrayLike32 = Float32Array | Uint16Array | Uint32Array | Int32Array;

export interface PackedGeometry {
  attributes: { name: string; array: Float32Array; itemSize: number }[];
  index: Uint16Array | Uint32Array | null;
}

export interface PackedRamp {
  render: PackedGeometry;
  rails: PackedGeometry;
  vertices: Float32Array;
  indices: Int32Array;
  /** The collider's Box3D collision data, baked in the worker (Physics.addMeshData); absent if baking failed. */
  mesh?: Uint8Array;
  /** Per sample: pos, tangent, right, up (3 each), scale. */
  samples: Float32Array;
}

export interface PackedTerrain {
  render: PackedGeometry;
  lines: PackedGeometry;
  vertices: Float32Array;
  indices: Int32Array;
  /** The collider's Box3D collision data, baked in the worker (Physics.addMeshData); absent if baking failed. */
  mesh?: Uint8Array;
}

export type PrebuildResult = { key: string; ok: true; kind: 'ramp'; data: PackedRamp } | { key: string; ok: true; kind: 'terrain'; data: PackedTerrain } | { key: string; ok: false; error: string };

export function packGeometry(g: THREE.BufferGeometry, transfer: Transferable[]): PackedGeometry {
  const attributes: PackedGeometry['attributes'] = [];
  for (const [name, attr] of Object.entries(g.attributes)) {
    const a = attr as THREE.BufferAttribute;
    const array = a.array instanceof Float32Array ? a.array : new Float32Array(a.array as ArrayLike<number>);
    attributes.push({ name, array, itemSize: a.itemSize });
    transfer.push(array.buffer);
  }
  let index: PackedGeometry['index'] = null;
  if (g.index) {
    const arr = g.index.array as ArrayLike32;
    index = arr instanceof Uint16Array || arr instanceof Uint32Array ? arr : new Uint32Array(arr);
    transfer.push(index.buffer);
  }
  return { attributes, index };
}

export function unpackGeometry(p: PackedGeometry) {
  const g = new THREE.BufferGeometry();
  for (const a of p.attributes) g.setAttribute(a.name, new THREE.BufferAttribute(a.array, a.itemSize));
  if (p.index) g.setIndex(new THREE.BufferAttribute(p.index, 1));
  return g;
}

export function packSamples(samples: CurveSample[]) {
  const out = new Float32Array(samples.length * 13);
  samples.forEach((s, i) => {
    const o = i * 13;
    s.pos.toArray(out, o);
    s.tangent.toArray(out, o + 3);
    s.right.toArray(out, o + 6);
    s.up.toArray(out, o + 9);
    out[o + 12] = s.scale ?? 1;
  });
  return out;
}

export function unpackSamples(a: Float32Array): CurveSample[] {
  const out: CurveSample[] = [];
  for (let o = 0; o < a.length; o += 13) {
    out.push({
      pos: new THREE.Vector3().fromArray(a, o),
      tangent: new THREE.Vector3().fromArray(a, o + 3),
      right: new THREE.Vector3().fromArray(a, o + 6),
      up: new THREE.Vector3().fromArray(a, o + 9),
      scale: a[o + 12],
    });
  }
  return out;
}
