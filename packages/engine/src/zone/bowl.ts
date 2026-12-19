import * as THREE from 'three/webgpu';
import { sharedGlassSurface } from '../render/glass';
import { setTint } from '../render/materials';
import { sharedWaterMaterial } from './water';
import { colorNumber, type Entity } from './schema';

type Bowl = Extract<Entity, { type: 'bowlShell' }>;
const SEGMENTS = 96;
const liquidMaterial = new THREE.MeshStandardMaterial({ color: 0x080410, roughness: 0.25 });
const edgeMaterial = new THREE.LineBasicMaterial({ color: 0xc7b1ff });
liquidMaterial.userData.shared = true;
edgeMaterial.userData.shared = true;

/** The welded, closed glass wall (render mesh, collider and the shatter's fracture source). */
export function bowlShellGeometry(def: Bowl) {
  const { profile } = def;
  const last = profile.length - 1;
  const steps = profile.length * SEGMENTS;
  const vertices: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];

  for (const inside of [false, true]) {
    for (const [row, [radius, height]] of profile.entries()) {
      const r = inside ? Math.max(radius - def.thickness, radius * 0.25) : radius;
      for (let i = 0; i < SEGMENTS; i++) {
        const angle = i * Math.PI * 2 / SEGMENTS;
        // Several irregular peaks around the rim, tapering to the undamaged course beneath.
        const notch = (0.55 + 0.27 * Math.cos(11 * angle) + 0.18 * Math.sin(29 * angle)) * def.jagged;
        const y = row === last ? Math.max(height - notch, profile[last - 1][1] + 0.05) : height;
        vertices.push(r * Math.cos(angle), y, r * Math.sin(angle));
        uv.push(angle * r, y);
      }
    }
  }
  const quad = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, a, c, d);
  for (let i = 0; i < SEGMENTS; i++) {
    const next = (i + 1) % SEGMENTS;
    for (let row = 0; row < last; row++) {
      const a = row * SEGMENTS + i;
      const b = row * SEGMENTS + next;
      quad(a, a + SEGMENTS, b + SEGMENTS, b);
      quad(a + steps, b + steps, b + steps + SEGMENTS, a + steps + SEGMENTS);
    }
    const a = last * SEGMENTS + i;
    const b = last * SEGMENTS + next;
    quad(a, a + steps, b + steps, b);
    quad(i, next, next + steps, i + steps);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return { geometry, vertices, indices };
}

/** Build a welded, closed glass wall. Both the render mesh and the collider use its surface. */
export function buildBowl(def: Bowl) {
  const { profile } = def;
  const last = profile.length - 1;
  const { geometry, vertices, indices } = bowlShellGeometry(def);

  const group = new THREE.Group();
  const glass = setTint(new THREE.Mesh(geometry, sharedGlassSurface({ texture: 'clear' })), colorNumber(def.color));
  group.add(glass);
  const rimStart = last * SEGMENTS * 3;
  // WebGPU has no LineLoop: close the ring by repeating its first point.
  const rimPoints = vertices.slice(rimStart, rimStart + SEGMENTS * 3);
  const rim = new THREE.BufferGeometry().setAttribute('position',
    new THREE.Float32BufferAttribute([...rimPoints, ...rimPoints.slice(0, 3)], 3));
  group.add(new THREE.Line(rim, edgeMaterial));

  const level = def.liquidLevel;
  if (level !== undefined) {
    const above = profile.findIndex(([, y]) => y > level);
    if (above > 0) {
      const [r0, y0] = profile[above - 1];
      const [r1, y1] = profile[above];
      const inset = (r: number) => Math.max(r - def.thickness - 0.07, r * 0.24);
      const surfaceRadius = inset(THREE.MathUtils.lerp(r0, r1, (level - y0) / (y1 - y0)));
      const liquidProfile = profile.slice(0, above).map(([r, y]) => new THREE.Vector2(inset(r), y));
      liquidProfile.push(new THREE.Vector2(surfaceRadius, level), new THREE.Vector2(0, level));
      const liquid = new THREE.Group();
      liquid.name = 'bowl-liquid';
      liquid.add(new THREE.Mesh(new THREE.LatheGeometry(liquidProfile, SEGMENTS), liquidMaterial));
      const surface = setTint(new THREE.Mesh(new THREE.CircleGeometry(surfaceRadius, SEGMENTS).rotateX(-Math.PI / 2),
        sharedWaterMaterial()), 0x59368d);
      surface.position.y = level + 0.025;
      surface.renderOrder = -1;
      liquid.add(surface);
      group.add(liquid);
    }
  }
  return { group, vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}
