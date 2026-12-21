// Dark reflective metal decking for the hub's floor layers and building tops.
// Built as an unlit TSL surface (like the hub's other fake-lit materials) so it stays one shared pipeline:
//   - square deck panels (2.4 m) in a straight grid, separated by plain dark recessed seams (no bright borders)
//   - plain dark blue-gray steel base with a very subtle isotropic metal grain
//   - an overall glossy reflection with gentle wavy distortion (fresnel sheen + fake cool/warm horizon glow),
//     without wet blotches, puddles or brushed streaks
// The bottom face of the hub (downward-facing normals) is pure black, hiding the slab texture from below.

import * as THREE from 'three/webgpu';
import {
  abs, cameraPosition, clamp, dot, exp, float, floor, fract, fwidth, max, min, mix,
  Fn, If, normalWorldGeometry, positionWorld, smoothstep, step, vec2, vec3,
} from 'three/tsl';
import { hashCell2 } from './hash';
import { bakedNoise, smoothBakedNoise } from './noise';
import { safeNormalize } from './safe';

// TSL swizzles on computed nodes exceed TypeScript's union size limit.
type N = any;

/** Reflective metal panel color in world space, projected onto the dominant face axis (floors/roofs xz, walls xy/zy). */
export function hubMetalColor(): N {
  const n: N = abs(normalWorldGeometry);
  const p: N = mix(mix(positionWorld.xy, positionWorld.zy, step(n.z, n.x)), positionWorld.xz, step(max(n.x, n.z), n.y));

  // 2.4 m square deck panels in a straight grid.
  const size: N = vec2(2.4, 2.4);
  const tile: N = p.div(size);
  const cell: N = floor(tile);
  const local: N = fract(tile);
  const edge: N = min(local, float(1).sub(local)).mul(size); // distance to nearest seam, meters
  const aa: N = max(fwidth(p), vec2(0.0015));
  const px: N = max(aa.x, aa.y);
  const detail: N = float(1).sub(smoothstep(0.12, 0.5, px));

  // Subtle per-panel tone variation only — no blotches or streaks.
  const variation: N = hashCell2(cell.x, cell.y);
  const panelTone: N = mix(0.94, 1.06, variation);
  const grain: N = bakedNoise(p.mul(7.5));

  // Plain dark recessed seams, no bright bevel/border.
  const seamX: N = float(1).sub(smoothstep(0.004, aa.x.mul(0.9).add(0.018), edge.x));
  const seamY: N = float(1).sub(smoothstep(0.004, aa.y.mul(0.9).add(0.018), edge.y));
  const seam: N = max(seamX, seamY).mul(detail);

  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const normal: N = normalWorldGeometry;
  const facing: N = clamp(dot(normal, view), 0, 1);
  const fresnel: N = float(1).sub(facing).pow(4);

  const base: N = vec3(0.017, 0.029, 0.04);
  let col: N = base.mul(panelTone).mul(float(1).add(grain.mul(0.025)));

  // Overall reflective look: gently distorted reflection vector, cool horizon glow, soft warm/cool neon accents.
  const waveA: N = smoothBakedNoise(vec2(p.x.mul(0.42), p.y.mul(0.45)).add(vec2(1.3, 4.1)));
  const waveB: N = smoothBakedNoise(vec2(p.x.mul(0.39).add(17.3), p.y.mul(0.47).add(4.1)));
  const warp: N = waveA.mul(0.55).add(waveB.mul(0.45));
  const reflected: N = safeNormalize(normal.mul(dot(normal, view).mul(2)).sub(view)
    .add(vec3(waveA, float(0), waveB).mul(0.13)));
  const horizon: N = exp(abs(reflected.y.add(warp.mul(0.06)).sub(0.11)).mul(-7.5));
  const envTint: N = smoothBakedNoise(reflected.xz.mul(0.35).add(vec2(2.3, 7.1)));
  const envTint2: N = smoothBakedNoise(reflected.xz.mul(0.5).add(vec2(7.7, 1.1)));
  const warm: N = smoothstep(0.18, 0.62, envTint).mul(horizon);
  const cool: N = smoothstep(0.1, 0.55, envTint2).mul(horizon);
  const env: N = vec3(0.036, 0.135, 0.175).mul(horizon)
    .add(vec3(0.028, 0.11, 0.14).mul(cool).mul(0.65))
    .add(vec3(0.22, 0.105, 0.03).mul(warm).mul(0.5))
    .add(vec3(0.005, 0.011, 0.016));
  const reflectStrength: N = fresnel.mul(0.88).add(0.04);
  col = col.add(env.mul(reflectStrength));

  const lightDir: N = vec3(-0.18, 0.92, 0.34).normalize();
  const half: N = safeNormalize(lightDir.add(view));
  const ndh: N = max(dot(normal, half), 0);
  const broad: N = ndh.pow(24).mul(0.2);
  const glint: N = ndh.pow(160).mul(0.45);
  col = col.add(vec3(0.16, 0.31, 0.38).mul(broad).mul(fresnel.mul(0.5).add(0.18)));
  col = col.add(vec3(0.45, 0.68, 0.76).mul(glint).mul(0.8));

  // Dark seams sit on top of the reflections.
  col = col.mul(float(1).sub(seam.mul(0.82)));
  return col;
}

let floorMaterial: THREE.MeshBasicNodeMaterial | undefined;
/** Hub floor material: reflective metal deck panels on top/sides, pure black underside. One shared material. */
export function sharedHubFloorSurface() {
  if (!floorMaterial) {
    const m = new THREE.MeshBasicNodeMaterial();
    const down: N = smoothstep(0.15, 0.55, normalWorldGeometry.y.negate());
    m.colorNode = Fn(() => {
      const col: N = vec3(0, 0, 0).toVar();
      If(down.lessThan(1), () => {
        col.assign(hubMetalColor().mul(float(1).sub(down)));
      });
      return col;
    })();
    m.userData.shared = true;
    floorMaterial = m;
  }
  return floorMaterial;
}
