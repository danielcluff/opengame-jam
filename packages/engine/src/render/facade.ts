import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  abs, attribute, cameraPosition, dot, float, floor, fract, fwidth, min, mix, normalLocal, normalWorldGeometry,
  normalWorld, positionWorld, sin, smoothstep, uv, vec2, vec3, vertexColor,
} from 'three/tsl';

import { oscTime } from './clock';
import { hashCell2 } from './hash';
import { gridLines, objectTint, setTint } from './materials';
import { hubMetalColor } from './hubMetal';
import { safeNormalize } from './safe';

const rowHeight = 6;
const storyHeight = rowHeight / 2;
const unit = new THREE.BoxGeometry();
let office: THREE.MeshBasicNodeMaterial | undefined;
/** Office building slabs (vertex-coloured model) with wet metal decking on their roof tops. */
function officeMaterial() {
  if (!office) {
    office = new THREE.MeshBasicNodeMaterial();
    const up = smoothstep(0.45, 0.8, normalWorldGeometry.y);
    office.colorNode = mix(vertexColor().rgb, hubMetalColor(), up);
    office.userData.shared = true;
  }
  return office;
}
let glass: THREE.MeshBasicNodeMaterial | undefined;

// Batch the slabs, window bays and piers into one opaque draw per box.
// Bake directional shading into the vertex colors, like a small architectural model.
function officeGeometry({ width, height, depth }: THREE.BoxGeometry['parameters'], id: string, rows: number[]) {
  // Local seed keeps the layout stable across reloads, independent of build order.
  let seed = 0;
  for (const c of id) seed = Math.imul(seed, 31) + c.charCodeAt(0);
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const vertices = unit.getAttribute('position');
  const normals = unit.getAttribute('normal');
  const color = new THREE.Color();
  function block(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const start = positions.length / 3;
    color.setHex(hex);
    for (let i = 0; i < vertices.count; i++) {
      positions.push(x + vertices.getX(i) * w, y + vertices.getY(i) * h, z + vertices.getZ(i) * d);
      const shade = 0.82 + normals.getY(i) * 0.44 + normals.getX(i) * 0.15
        + (h < rowHeight ? vertices.getY(i) * 0.45 : 0);
      colors.push(color.r * shade, color.g * shade, color.b * shade);
    }
    for (const index of unit.index!.array) indices.push(start + index);
  }

  const setback = 0.75 * Math.min(2.65, width * 0.15, depth * 0.15);
  const w = width - 2 * setback;
  const d = depth - 2 * setback;
  const base = -height / 2;
  const interiorHeight = Math.max(0.01, height - 0.4);
  const stories = Math.floor(height / storyHeight);
  const room = Math.min(1.35, w * 0.16, d * 0.16);
  block(w - 2 * room, interiorHeight, d - 2 * room, 0, 0, 0, 0x262629);

  // Continuous columns at the corners. Thin decks divide each pane into two stories.
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    block(0.34, interiorHeight, 0.34, x * (w / 2 - 0.42), 0, z * (d / 2 - 0.42), 0x3b3b3e);
  }
  for (let floor = 1; floor < stories; floor++) {
    const y = base + floor * storyHeight;
    // Only pane seams reach the skin. At openings the glass returns span the setback.
    const seam = floor % 2 === 0;
    const margin = seam && !rows.includes(floor / 2) && !rows.includes(floor / 2 + 1) ? 0.02 : setback;
    block(width - 2 * margin, 0.13, depth - 2 * margin, 0, y, 0, 0x39393c);
  }

  // Fixed, outward-facing quads suggest partitions at the perimeter. They share
  // the opaque batch and stay aligned with the building as the camera moves.
  for (const side of [-1, 1]) for (const alongX of [true, false]) {
    const span = (alongX ? w : d) - 2 * room;
    const distance = (alongX ? d : w) / 2 - room;
    function detail(u: number, y: number, offset: number, length: number, h: number, thickness: number, hex: number) {
      const v = side * (distance + offset);
      if (alongX) block(length, h, thickness, u, y, v, hex);
      else block(thickness, h, length, v, y, u, hex);
    }
    function panel(u: number, y: number, offset: number, length: number, h: number, hex: number) {
      const start = positions.length / 3;
      const v = side * (distance + offset);
      const half = length * 0.5 * (alongX ? side : -side);
      color.setHex(hex);
      for (const dy of [0, h]) for (const x of [u - half, u + half]) {
        positions.push(alongX ? x : v, y + dy, alongX ? v : x);
        const shade = dy ? 0.88 : 0.67;
        colors.push(color.r * shade, color.g * shade, color.b * shade);
      }
      indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
    }
    const bays = Math.max(1, Math.round(span / 3.7));
    const pitch = span / bays;
    for (let i = 0; i <= bays; i += 2) {
      detail(i * pitch - span / 2, 0, room * 0.89, 0.19, interiorHeight, 0.22, 0x39393c);
    }
    for (let floor = 0; floor < stories; floor++) {
      const y = base + floor * storyHeight;
      for (let i = 0; i < bays; i++) {
        const u = (i + 0.5) * pitch - span / 2;
        const kind = random();
        if (kind < 0.2) continue;
        const offset = room * (0.52 + random() * 0.25);
        const h = kind > 0.56 ? 2.87 : 0.78 + random() * 0.85;
        const length = pitch * (0.5 + random() * 0.44);
        panel(u, y + 0.065, offset, length, h, random() < 0.5 ? 0x343438 : 0x2e2e32);
        if (h < 2) {
          panel(u, y + h, offset + 0.025, length, 0.065, 0x414145);
        } else if (random() < 0.6) {
          panel(u - length * 0.29, y + 0.065, offset + 0.025, length * 0.29, 2.18, 0x242427);
        }
      }
    }
    // Short steel outriggers tie the translucent decks to the recessed slabs.
    for (const row of rows) for (const end of [row - 1, row]) {
      const y = base + end * rowHeight;
      if (y <= base || y >= -base) continue;
      for (const sign of [-1, 1]) {
        detail(sign * ((alongX ? w : d) / 2 - 0.42), y, room + setback * 0.39,
          0.6, 0.18, setback * 0.82, 0x565659);
      }
    }
  }
  // A small corner plate sits just behind each glass return, bridging the
  // two outriggers without hiding the transparent perimeter.
  for (const row of rows) for (const end of [row - 1, row]) {
    const y = base + end * rowHeight;
    if (y <= base || y >= -base) continue;
    const plate = setback * 0.91;
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      block(plate, 0.13, plate, x * (w / 2 + setback * 0.25),
        y + (end === row ? 0.08 : -0.08), z * (d / 2 + setback * 0.25), 0x42484b);
    }
  }
  // Full-width end caps preserve the roof and the floors of the pickup alcoves.
  block(width - 0.04, 0.24, depth - 0.04, 0, base + 0.12, 0, 0x39393a);
  block(width - 0.04, 0.24, depth - 0.04, 0, -base - 0.12, 0, 0x49494b);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals(); // roof tops use the normal in the shared node material
  return geo;
}

// Leave out whole rows of the outer skin. The office continues behind them.
function glassGeometry({ width, height, depth }: THREE.BoxGeometry['parameters'], rows: number[]) {
  const parts: THREE.BoxGeometry[] = [];
  let bottom = 0;
  function glassTo(top: number) {
    if (top <= bottom) return;
    const geo = new THREE.BoxGeometry(width, top - bottom, depth);
    const normals = geo.getAttribute('normal');
    const sizes = new THREE.BufferAttribute(new Float32Array(normals.count * 2), 2);
    for (let i = 0; i < normals.count; i++) {
      sizes.setXY(i, normals.getX(i) ? depth : width, normals.getY(i) ? depth : top - bottom);
    }
    geo.setAttribute('faceSize', sizes);
    // Keep the horizontal faces bordering an opening, excluding solid end caps.
    geo.setIndex(Array.from(geo.index!.array).filter(i => {
      const ny = normals.getY(i);
      return ny === 0 || (ny > 0 ? top < height : bottom > 0);
    }));
    parts.push(geo.translate(0, (top + bottom - height) / 2, 0));
  }
  for (const row of [...new Set(rows)].sort((a, b) => a - b)) {
    if (row * rowHeight > height) break;
    glassTo((row - 1) * rowHeight);
    bottom = row * rowHeight;
  }
  glassTo(height);
  return parts.length ? mergeGeometries(parts) : null;
}

export function facadeMesh(geo: THREE.BoxGeometry, color: number, id: string, rows: number[] = []) {
  const mesh = new THREE.Mesh(officeGeometry(geo.parameters, id, rows), officeMaterial());
  const skin = glassGeometry(geo.parameters, rows);
  if (skin) {
    glass ??= createGlass();
    mesh.add(setTint(new THREE.Mesh(skin, glass), color));
  }
  return mesh;
}

// TSL swizzles on computed nodes exceed TypeScript's union size limit.
type N = any;

const pulseClock = oscTime(1.2);

function createGlass() {
  const size: N = attribute('faceSize', 'vec2');
  const p: N = uv().mul(size);
  const edge: N = min(p, size.sub(p));
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(normalWorld, view));
  const tint: N = objectTint();
  const panel: N = p.div(vec2(7.5, rowHeight));
  const tile: N = floor(panel);
  const frost: N = hashCell2(tile.x, tile.y);
  const y: N = fract(panel.y).mul(rowHeight);
  const joint: N = min(y, float(rowHeight).sub(y));
  const lip: N = float(1).sub(smoothstep(0.015, fwidth(p.y).mul(0.65).add(0.06), joint));
  const spill: N = float(1).div(y.mul(2.4).add(1));
  const seam: N = gridLines(panel, 1.4);
  const corner: N = float(1).div(edge.x.mul(2.3).add(1));
  const sheen: N = float(1).sub(facing).pow(3);
  const pulse: N = sin(positionWorld.y.mul(0.42).sub(pulseClock)).mul(0.5).add(0.5).pow(8);
  const pane: N = tint.mul(spill.mul(0.63).mul(frost.add(0.45))
    .add(frost.mul(0.12)).add(pulse.mul(0.075))
    .add(seam.mul(0.32)).add(corner.mul(0.54)).add(sheen.mul(0.4)).add(0.082));
  // The glass returns across the full floor and ceiling, with a lit perimeter.
  const horizontal: N = abs(normalLocal.y);
  const rim: N = min(edge.x, edge.y);
  const trim: N = float(1).sub(smoothstep(0.05, 0.19, rim));
  const deck: N = tint.mul(gridLines(p.div(3.75), 1.5).mul(0.24)
    .add(float(0.32).div(rim.mul(2).add(1))).add(0.13))
    .add(tint.add(vec3(0.16, 0.21, 0.24)).mul(trim).mul(1.35));
  const material = new THREE.MeshBasicNodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  const opacity: N = float(0.39).add(sheen.mul(0.32)).add(frost.mul(0.16)).add(lip.mul(0.18));
  material.opacityNode = mix(opacity, trim.mul(0.25).add(0.64), horizontal);
  material.colorNode = mix(pane.add(tint.add(vec3(0.09, 0.16, 0.27)).mul(lip).mul(1.22)), deck, horizontal);
  material.userData.shared = true;
  return material;
}
