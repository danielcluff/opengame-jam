import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bedFinish, brushedSteel, noise } from './finishes';

type Point = [number, number, number];
const Y = new THREE.Vector3(0, 1, 0);
const sides = [-1, 1];
// Cuff centres (mm): where the posed character's wrists lie (art/characters/pose-clinic-lily.py prints them).
export const CUFF_MM = 258;
export const CUFF_Z_MM = -112;
const vector = (p: Point) => new THREE.Vector3(...p);

// Work in millimetres, with the origin on the steel surface and the head at -Z.
// Batch the fixed hardware by finish, retaining the moving light as one material.
class Fixtures {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(m: THREE.Material, g: THREE.BufferGeometry) {
    if (!this.parts.has(m)) this.parts.set(m, []);
    this.parts.get(m)!.push(g.index ? g.toNonIndexed() : g);
  }

  box(m: THREE.Material, p: Point, size: Point, bevel = 0) {
    const g = bevel ? new RoundedBoxGeometry(...size, 2, bevel) : new THREE.BoxGeometry(...size);
    this.add(m, g.translate(...p));
  }

  rod(m: THREE.Material, a: Point, b: Point, r: number, segments = 16) {
    const delta = vector(b).sub(vector(a));
    const g = new THREE.CylinderGeometry(r, r, delta.length(), segments);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, delta.normalize()));
    this.add(m, g.translate(...vector(a).lerp(vector(b), 0.5).toArray()));
  }

  wire(m: THREE.Material, points: Point[], r: number, steps = 60) {
    const line = new THREE.CatmullRomCurve3(points.map(vector));
    this.add(m, new THREE.TubeGeometry(line, steps, r, 10, false));
    return line;
  }

  build() {
    const group = new THREE.Group();
    group.name = 'Clinic';
    group.scale.setScalar(0.001);
    for (const [m, parts] of this.parts) group.add(new THREE.Mesh(mergeGeometries(parts), m));
    return group;
  }
}

export function makeClinic() {
  const f = new Fixtures();
  const grain = brushedSteel();
  const bed = bedFinish(grain, CUFF_MM, CUFF_Z_MM);
  const metal = (color: number, roughness: number, metalness = 0.83) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, roughnessMap: grain });
  const steel = metal(0xb4bdc9, 0.37);
  const frame = metal(0x525967, 0.45);
  const rim = metal(0x7e8aa3, 0.31);
  const black = metal(0x222831, 0.43, 0.58);
  const enamel = metal(0x101722, 0.23, 0.65);
  const rubber = metal(0x090d13, 0.72, 0.08);
  const cord = metal(0x121721, 0.42, 0.32);
  const cyan = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.34, 3.6, 6) });
  const white = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 2.5, 3.5) });
  const led = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.07, 1.3, 2.3) });
  const screw = (x: number, y: number, z: number, r: number) => {
    f.rod(rubber, [x, y - 1, z], [x, y + 0.4, z], r * 1.24);
    f.rod(frame, [x, y, z], [x, y + 1, z], r);
    f.rod(rubber, [x, y + 0.8, z], [x, y + 1.15, z], r * 0.47, 6);
  };

  // The screen, gasket and machined shell share one bent profile. Its local
  // vertical axis maps to -Z, with clearance for the bridge of the nose.
  function shield(m: THREE.Material, width: number, height: number, front: number, depth: number, radius: number) {
    const profile = new THREE.Shape();
    const h = height / 2,
      w = width / 2,
      r = radius;
    profile.moveTo(-w + r, -h);
    profile.lineTo(-32, -h);
    profile.bezierCurveTo(-12, -h, -22, -h + 18, 0, -h + 18);
    profile.bezierCurveTo(22, -h + 18, 12, -h, 32, -h);
    profile.lineTo(w - r, -h);
    profile.quadraticCurveTo(w, -h, w, -h + r);
    profile.lineTo(w, h - r);
    profile.quadraticCurveTo(w, h, w - r, h);
    profile.lineTo(-w + r, h);
    profile.quadraticCurveTo(-w, h, -w, h - r);
    profile.lineTo(-w, -h + r);
    profile.quadraticCurveTo(-w, -h, -w + r, -h);
    // Sweep across the arc in strips so the normals track the reflection,
    // including across the broad flat spans of the face plate.
    const outline = profile.getPoints(16);
    const row = (x: number, top: boolean) => {
      let y = top ? -h : h;
      for (let i = 1; i < outline.length; i++) {
        const a = outline[i - 1],
          b = outline[i];
        if (a.x === b.x || x < Math.min(a.x, b.x) || x > Math.max(a.x, b.x)) continue;
        const v = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
        y = top ? Math.max(y, v) : Math.min(y, v);
      }
      return y;
    };
    const pos: number[] = [],
      uv: number[] = [],
      idx: number[] = [];
    const N = 104;
    for (let i = 0; i <= N; i++) {
      const x = (i / N - 0.5) * width,
        a = x / 175;
      const bottom = row(x, false),
        top = row(x, true);
      const bevel = Math.min(2, depth * 0.22);
      const section = [
        [bottom + bevel, 0],
        [top - bevel, 0],
        [top, -bevel],
        [top, -depth],
        [bottom, -depth],
        [bottom, -bevel],
      ];
      for (let j = 0; j < 6; j++) {
        const [y, z] = section[j];
        const rad = front - 150 + z;
        pos.push(Math.sin(a) * rad, 150 + Math.cos(a) * rad, -793 - y);
        uv.push(i / N, (y + h) / height);
        if (i < N) {
          const k = i * 6 + j,
            next = i * 6 + ((j + 1) % 6);
          idx.push(k, k + 6, next, next, k + 6, next + 6);
        }
      }
    }
    for (let i = 1; i < 5; i++) idx.push(0, i, i + 1, 6 * N, 6 * N + i + 1, 6 * N + i);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    f.add(m, g);
  }

  function headset() {
    shield(rubber, 384, 97, 307, 43, 18);
    shield(black, 375, 91, 317, 21, 15);
    shield(rim, 343, 81, 318.2, 3, 13);
    shield(enamel, 340, 78, 321, 4, 12);
    const arc = (r: number) =>
      Array.from({ length: 32 }, (_, i): Point => {
        const a = (i / 31 - 0.5) * 1.43;
        return [Math.sin(a) * r, 150 + Math.cos(a) * r, -795];
      });
    f.wire(black, arc(171), 2.5);
    f.wire(cyan, arc(173.65), 1.36);
    for (const s of sides) {
      // Hinge, ear cup, strap and three locking plugs.
      f.box(rubber, [s * 137, 157, -783], [25, 145, 48], 10);
      f.box(frame, [s * 145, 207, -793], [30, 90, 87], 12);
      f.box(black, [s * 163, 210, -793], [15, 88, 84], 7);
      f.box(rim, [s * 171, 215, -793], [3, 58, 58], 1);
      f.box(black, [s * 173, 215, -793], [4, 56, 56], 1);
      for (const z of [-817, -767]) {
        f.rod(frame, [s * 121, 244, z], [s * 129, 253, z], 4);
        f.rod(rubber, [s * 129, 253, z], [s * 130, 254, z], 2.3, 6);
      }
      for (let j = 0; j < 3; j++) {
        const z = -814 + j * 21,
          y = 216;
        const plug = (start: number, end: number, r: number, m: THREE.Material) => f.rod(m, [s * start, y, z], [s * end, y, z], r);
        plug(173, 186, 9.2, steel);
        plug(186, 204, 7.6, black);
        for (let k = 0; k < 3; k++) plug(188 + k * 4, 189 + k * 4, 8.1, rim);
        plug(204, 210, 6.3, frame);
        plug(210, 221, 5.6, rubber);
        // Let the leads hang from the plug, come to rest on the bed, then
        // turn over the edge. Keep their order through the bend.
        const z1 = z + [-104, -39, 72][j] + s * 23;
        const drop = 296 + j * 28;
        const cable = f.wire(
          j === 1 ? rubber : cord,
          [
            [s * 218, y, z],
            [s * (246 + j * 15), 210, z + 4],
            [s * (drop + 12), 150, z1],
            [s * drop, 48, z1 + 42],
            [s * (drop + 15), 14, z1 + 64],
            [s * (drop + 43), 5, z1 + 77],
            [s * 430, 5, z1 + 46],
            [s * 453, 1, z1 + 46],
            [s * 475, -17, z1 + 55],
            [s * (496 + j * 14), -132, z1 + 76],
            [s * (540 + j * 64), -413, z1 + 230],
            [s * (733 + j * 38), -625, z1 + 244],
            [s * (884 + j * 52), -302, z1 + 30],
            [s * (935 + j * 65), -66, -1430],
          ],
          4.3,
          225,
        );
        bed.cableShadow(cable, 4.5);
      }
    }
  }

  function cuff(side: number) {
    // Half-cylinder, split along its crown. The retaining pins are sunk
    // through the lower ends into a recessed latch in the table.
    const centre = new THREE.Vector3(side * CUFF_MM, 0, CUFF_Z_MM);
    const { x, z } = centre;
    function place(m: THREE.Material, g: THREE.BufferGeometry) {
      f.add(m, g.translate(...centre.toArray()));
    }
    function arch(m: THREE.Material, r: number, length: number, start: number, stop: number, z = 0) {
      const a = new THREE.CylinderGeometry(r, r, length, 48, 1, true, start, stop - start);
      place(m, a.rotateX(-Math.PI / 2).translate(0, 39, z));
    }
    function edge(m: THREE.Material, inner: number, outer: number, z: number) {
      const g = new THREE.RingGeometry(inner, outer, 64, 1, 0, Math.PI);
      if (z < 0) g.rotateY(Math.PI);
      place(m, g.translate(0, 39, z));
    }
    f.box(black, [x, 3, z], [203, 9, 141], 4);
    f.box(frame, [x, 7, z], [195, 5, 133], 2);
    f.box(rubber, [x, 10, z], [170, 3, 108], 1);
    f.box(rubber, [x, 5, z + 147], [119, 14, 170], 7);
    for (const i of sides) {
      for (const k of sides) screw(x + i * 89, 10, z + k * 58, 3);
      for (const offset of [-5, 5]) f.box(led, [x + i * 70, 12, z + offset], [17, 1.3, 2.3], 0.6);
      const pillar = (m: THREE.Material, x: number, w: number, d: number) =>
        place(m, new RoundedBoxGeometry(w, 33, d, 2, 1).translate(i * x, 24, 0));
      pillar(rubber, 35, 6, 71);
      pillar(steel, 39.5, 9, 65);
      edge(black, i > 0 ? 27 : 33, 41, 35 * i);
      edge(frame, 33, 43.5, 33 * i);
      edge(steel, 42, 44, 32 * i);
      arch(rim, 44.3, 2, -Math.PI / 2, Math.PI / 2, 30 * i);
    }
    // The wrist narrows towards the hand. The lining follows it while
    // the steel band and the central split stay square to the mount.
    const liner = new THREE.CylinderGeometry(33, 27, 70, 48, 1, true, -Math.PI / 2, Math.PI);
    const index = liner.index!;
    for (let j = 0; j < index.count; j += 3) {
      const a = index.getX(j);
      index.setX(j, index.getX(j + 2));
      index.setX(j + 2, a);
    }
    liner.computeVertexNormals();
    place(rubber, liner.rotateX(-Math.PI / 2).translate(0, 39, 0));
    arch(black, 43.45, 66, -Math.PI / 2, Math.PI / 2);
    arch(steel, 44, 64, -Math.PI / 2, -0.028);
    arch(steel, 44, 64, 0.028, Math.PI / 2);
  }

  function table() {
    f.box(bed.material, [0, -24, 0], [910, 48, 2100], 17);
    f.box(rubber, [0, -51, 0], [891, 13, 2080], 5);
    f.box(frame, [0, -91, 0], [903, 72, 2090], 12);
    f.box(black, [0, -374, 0], [743, 506, 1872], 32);
    f.box(frame, [0, -663, 0], [835, 82, 1970], 22);
    f.box(rubber, [0, -734, 0], [880, 65, 2010], 18);
    f.box(rubber, [0, 13, -796], [251, 36, 243], 18);
    for (const s of sides) {
      cuff(s);
      f.box(frame, [s * 437, 0.15, 0], [1.4, 0.65, 2011]);
      // Flush service rail, little milled slots and keyed alignment marks.
      f.box(black, [s * 410, 0.3, -225], [27, 2, 243], 1);
      for (let j = 0; j < 19; j++) {
        f.box(j % 5 === 0 ? steel : rim, [s * 410, 1.5, j * 12 - 333], [j % 5 === 0 ? 20 : 11, 1, 2], 0.4);
      }
      for (const z of [-822, 342]) {
        f.box(rubber, [s * 452, -83, z], [6, 48, 178], 3);
        f.box(rim, [s * 455, -83, z], [3, 33, 161], 1);
        f.box(black, [s * 457, -83, z], [3, 30, 156], 1);
        f.box(led, [s * 459, -80, z], [1, 2, 113]);
      }
      f.box(rim, [s * 445, -52, 0], [4, 3, 2010], 1);
      for (const z of [-1005, -420, 415, 1005]) screw(s * 411, 0, z, 9);
      for (const z of [-580, 0, 580]) {
        f.box(black, [s * 373, -326, z], [14, 356, 570], 7);
        f.box(frame, [s * 383, -301, z], [8, 300, 518], 4);
        for (let j = 0; j < 11; j++) f.box(rubber, [s * 388, -354 - j * 7, z], [3, 4, 375]);
      }
      for (let j = 0; j < 5; j++) {
        const z = -330 + j * 51;
        f.rod(steel, [s * 384, -206, z], [s * 418, -206, z], 17);
        f.rod(black, [s * 418, -206, z], [s * 458, -206, z], 13);
        for (let k = 0; k < 5; k++) f.rod(frame, [s * (424 + k * 6), -206, z], [s * (426 + k * 6), -206, z], 14);
        f.wire(
          cord,
          [
            [s * 450, -206, z],
            [s * 540, -238, z],
            [s * (631 + j * 24), -652, z + 43],
            [s * (690 + j * 23), -754, z + 167],
            [s * (733 + j * 21), -754, 630],
            [s * 1150, -754, 1206],
          ],
          10,
        );
      }
    }
  }

  function room() {
    const rng = noise(131);
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) f.box(black, [x * 586, -782, z * 586], [583, 32, 583], 4);
    for (const s of sides) {
      // The side walls recede behind the cabinet and loose cable coils.
      for (let j = -3; j <= 3; j++) {
        f.box(black, [s * 1370, 80, j * 510], [50, 1890, 505], 8);
        f.box(frame, [s * 1331, 50, j * 510], [29, 1720, 60], 5);
      }
      for (let j = 0; j < 12; j++) {
        const x = s * (740 + rng() * 310),
          z = -740 + rng() * 900;
        const path: Point[] = [[s * (940 + j * 18), -300, -1420]];
        const radius = 135 + rng() * 155;
        for (let n = 0; n <= 12; n++) {
          const a = n * 0.613 + j;
          path.push([x + Math.sin(a) * (radius + n * 4), -754 + 9 * Math.sin(a * 3) + j * 2, z + Math.cos(a) * radius * 1.72]);
        }
        path.push([s * 1290, -733, 310 + j * 55], [s * 1310, 1020, 310 + j * 55]);
        f.wire(j % 3 ? cord : rubber, path, 6 + rng() * 5, 110);
      }
      for (let j = 0; j < 7; j++) {
        const x = s * (736 + j * 48),
          r = j % 3 ? 12 : 18;
        f.wire(
          black,
          [
            [x, 1200, -1406],
            [x, -396, -1406],
            [x, -656, -1386],
            [x, -743, -1240],
            [x, -753, -1004],
            [x - s * 320, -754, -838],
          ],
          r,
          48,
        );
        for (const y of [660, 300, -252, -520]) f.rod(frame, [x, y, -1406], [x, y + 24, -1406], r + 4);
      }
      f.box(black, [s * 865, 75, -1372], [396, 310, 86], 12);
      f.box(frame, [s * 865, 75, -1326], [376, 286, 14], 6);
      f.box(rubber, [s * 865, 163, -1315], [330, 54, 20], 6);
      f.box(white, [s * 865, 163, -1302], [301, 13, 7], 3);
      for (let j = 0; j < 8; j++) f.box(rubber, [s * 865, j * 11, -1316], [295, 5, 7]);
      for (const y of [-91, 111]) f.box(rim, [s * 1294, y, -699], [68, 29, 820], 6);
      f.box(black, [s * 1280, 10, -699], [89, 198, 801], 9);
      for (let j = 0; j < 3; j++) f.box(white, [s * 1233, 79, -960 + j * 261], [12, 14, 237], 5);
    }
    for (let j = -3; j <= 3; j++) f.box(black, [j * 400, 390, -1486], [396, 2390, 64], 7);
  }

  table();
  headset();
  room();
  return { hardware: f.build(), cyan };
}
