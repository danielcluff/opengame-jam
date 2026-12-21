// Garbage Collection arena grinder bed: the bottom of the arena is filled by several huge toothed rollers laid
// side by side across the pit beneath catwalk 1. Adjacent rollers spin in opposite directions at the same speed
// with their teeth phase-offset by half a tooth pitch, so their teeth mesh and grind against each other at every
// nip. They run continuously from the moment the arena zone is loaded — the intact fishbowl / arena floor simply
// sits over them and blocks the view until the bowl breaks and the catwalk drops into the fight.
//
// The rollers live under the arena ZoneRuntime root (so they follow zone visibility / portal views), are built
// from the zone's catwalk-1 ring (center, inner radius) so they fill the pit under it, and are rebuilt whenever
// the arena zone instance changes. The old static grinder boxes/cylinders were removed from the zone file.

import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import {
  edgeLines,
  sharedFatEdgeMaterial,
  setGlow,
  setTint,
  sharedGlowSurface,
  sharedNeonSurface,
  type World,
  type ZoneRuntime,
} from '@game/engine';

/** The arena zone the grinder bed belongs to. */
export const ARENA_GRINDER_ZONE = 'garbage-collector-arena';

/** Tuning for the under-arena grinder rollers. */
export const arenaGrinderTuning = {
  /** Roller drum radius (m). */
  radius: 12,
  /** Radial height of the teeth beyond the drum surface (m). */
  toothHeight: 4.5,
  /** Tooth base size along the roller axis (m) and around the circumference (m). */
  toothDepth: 6.4,
  toothWidth: 5.4,
  /** Teeth around each row. */
  teethAround: 8,
  /** Target spacing of tooth rows along the roller (m): rows are evenly spread to fit each roller length. */
  rowSpacing: 13.5,
  /** Gap between a tooth tip and the neighbouring drum at the nip (m). */
  nipClearance: 0.6,
  /** Roll ends stay this far inside the circular pit (m). */
  endMargin: 3,
  /** Top of the teeth (world y): matches the boss's dying-fall grinder impact. */
  topY: -26,
  /** Roller angular speed (rad/s): alternate rollers use +speed / -speed. */
  speed: 0.85,
  /** Extra circle left inside catwalk 1's inner radius when laying out the pit (m). */
  pitInset: 2,
  /** Shared colours (arena greybox steel + the Disintegrator deck's amber warning glow). */
  drumColor: 0x5c5f72,
  drumEdgeColor: 0x7c8098,
  flangeColor: 0x9193a6,
  flangeEdgeColor: 0xaeb2c8,
  toothColor: 0xa4a8ba,
  toothEdgeColor: 0x6f738b,
  glowColor: 0xffa23a,
  glow: 1.5,
  floorColor: 0x252733,
  floorEdgeColor: 0x44485c,
};

interface Roller {
  group: THREE.Group;
  /** +1 / -1 rotation around local X. */
  dir: number;
  /** Starting angle (rad): alternate rollers offset half a tooth pitch so the teeth mesh. */
  phase: number;
}

function cylinderX(radius: number, length: number, segments = 16): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius, radius, length, segments, 1, false).rotateZ(Math.PI / 2);
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('arena-grinders: geometry merge failed');
  return merged;
}

/** Tapered wedge tooth: wide along the drum base, narrowing toward the tip. Centered at the origin. */
function toothGeometry(height: number, depth: number, width: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(depth, height, width);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0) {
      pos.setX(i, pos.getX(i) * 0.78);
      pos.setZ(i, pos.getZ(i) * 0.32);
    }
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

const _toothM = new THREE.Matrix4();
const _toothPos = new THREE.Vector3();
const _toothQ = new THREE.Quaternion();
const _X = new THREE.Vector3(1, 0, 0);
const _ONE = new THREE.Vector3(1, 1, 1);

/** Transform a base geometry (centered at origin) to sit at `x`, radial angle `theta`, radius `radial`. */
function placed(base: THREE.BufferGeometry, x: number, theta: number, radial: number): THREE.BufferGeometry {
  const g = base.clone();
  _toothQ.setFromAxisAngle(_X, theta);
  _toothPos.set(x, Math.cos(theta) * radial, Math.sin(theta) * radial);
  _toothM.compose(_toothPos, _toothQ, _ONE);
  g.applyMatrix4(_toothM);
  return g;
}

function placedBox(
  depthX: number, radial: number, tangential: number,
  x: number, theta: number, radius: number,
): THREE.BufferGeometry {
  return placed(new THREE.BoxGeometry(depthX, radial, tangential), x, theta, radius);
}

/** Fat lines straight from xyz segment endpoints (no EdgesGeometry pass over the merged mesh). */
function edgeSet(points: number[], color: number): LineSegments2 {
  const positions = new Float32Array(points);
  const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(positions), sharedFatEdgeMaterial());
  lines.userData.edgeLines = true;
  lines.userData.baseEdges = positions;
  lines.raycast = () => {};
  setTint(lines, color);
  return lines;
}

type P3 = [number, number, number];

function pushSeg(out: number[], a: P3, b: P3) {
  out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
}

/** A point in a placed box frame: rotation about local X by theta, then translated to (cx, cos·rad, sin·rad). */
function placedPoint(out: P3, cx: number, theta: number, radial: number, lx: number, ly: number, lz: number) {
  const c = Math.cos(theta), s = Math.sin(theta);
  out[0] = cx + lx;
  out[1] = c * radial + ly * c - lz * s;
  out[2] = s * radial + ly * s + lz * c;
  return out;
}

/** Edges of a box placed like `placedBox` (its face normals are axis aligned in the rotated frame). */
function addBoxEdges(out: number[], cx: number, theta: number, radial: number, sx: number, sy: number, sz: number) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const a: P3 = [0, 0, 0], b: P3 = [0, 0, 0];
  const corners: P3[] = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz],
    [-hx, -hy, hz], [hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz],
  ];
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    if (i & bit) continue;
    const j = i | bit;
    placedPoint(a, cx, theta, radial, corners[i][0], corners[i][1], corners[i][2]);
    placedPoint(b, cx, theta, radial, corners[j][0], corners[j][1], corners[j][2]);
    pushSeg(out, [a[0], a[1], a[2]], [b[0], b[1], b[2]]);
  }
}

/** Edges of the tapered wedge tooth placed by `placed(toothBase, cx, theta, radial)`. */
function addToothEdges(out: number[], cx: number, theta: number, radial: number, height: number, depth: number, width: number) {
  const hy = height / 2, bx = depth / 2, bz = width / 2;
  const tx = bx * 0.78, tz = bz * 0.32;
  const corners: P3[] = [
    [-bx, -hy, -bz], [bx, -hy, -bz], [bx, -hy, bz], [-bx, -hy, bz],
    [-tx, hy, -tz], [tx, hy, -tz], [tx, hy, tz], [-tx, hy, tz],
  ];
  const world: P3[] = corners.map((c) => placedPoint([0, 0, 0], cx, theta, radial, c[0], c[1], c[2]));
  const edges = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  for (let i = 0; i < edges.length; i += 2) pushSeg(out, world[edges[i]], world[edges[i + 1]]);
}

/** Edges of a cylinder along X (CylinderGeometry(radius, radius, length, segments)) after `edgeLines`' 20° threshold. */
function addCylinderEdges(out: number[], cx: number, radius: number, length: number, segments: number) {
  const h1 = cx - length / 2, h2 = cx + length / 2;
  const ang = (Math.PI * 2) / segments;
  const sideEdges = ang > THREE.MathUtils.degToRad(20);
  for (let i = 0; i < segments; i++) {
    const a0 = i * ang, a1 = (i + 1) * ang;
    const y0 = Math.cos(a0) * radius, z0 = Math.sin(a0) * radius;
    const y1 = Math.cos(a1) * radius, z1 = Math.sin(a1) * radius;
    pushSeg(out, [h1, y0, z0], [h1, y1, z1]);
    pushSeg(out, [h2, y0, z0], [h2, y1, z1]);
    if (sideEdges) pushSeg(out, [h1, y0, z0], [h2, y0, z0]);
  }
}

export class ArenaGrinders {
  private zone: ZoneRuntime | null = null;
  private group = new THREE.Group();
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private rollers: Roller[] = [];
  private buildJob: Generator<void, void, void> | null = null;
  private angle = 0;
  private center = new THREE.Vector3(-4600, 0, 0);

  constructor(private world: World, scene: THREE.Scene) {
    this.group.name = 'arena-grinder-bed';
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Attach the grinder bed to the loaded arena zone, rebuilding when the zone instance changes. */
  sync() {
    const zone = this.world.zones.get(ARENA_GRINDER_ZONE) ?? null;
    if (zone === this.zone) return;
    this.clear();
    this.zone = zone;
    if (zone) {
      this.buildJob = this.buildSteps(zone);
      // The arena is already the current zone (save load, dev route): finish now so there's no pop-in, and so
      // headless script runs (no render frames) still see the built bed.
      if (this.world.current?.id === ARENA_GRINDER_ZONE) {
        while (!this.buildJob.next().done) {}
        this.buildJob = null;
      }
    }
  }

  /** Rendered-frame spin: every roller turns at `speed`, adjacent ones in opposite directions. */
  /** `advanceBuild` false: hold a streamed build this frame (zones are still building; one budget per frame). */
  update(dt: number, advanceBuild = true) {
    // Zone streaming builds the bed over a few frames (it used to cost ~50 ms in one tick when the arena
    // loaded as a neighbour); keep each frame's share under a few milliseconds.
    if (this.buildJob && advanceBuild) {
      const deadline = performance.now() + 3;
      do {
        const r = this.buildJob.next();
        if (r.done) {
          this.buildJob = null;
          break;
        }
      } while (performance.now() < deadline);
    }
    if (!this.rollers.length) return;
    const d = Math.min(Math.max(0, dt), 0.08);
    this.angle = (this.angle + d * arenaGrinderTuning.speed) % (Math.PI * 2);
    for (const r of this.rollers) r.group.rotation.x = r.phase + r.dir * this.angle;
  }

  /** Drop the built grinder geometry (new game / zone unload / resets). Rebuilds on the next sync. */
  reset() {
    this.clear();
  }

  state() {
    return {
      zone: this.zone?.id ?? null,
      rollers: this.rollers.length,
      angle: +this.angle.toFixed(3),
      speed: arenaGrinderTuning.speed,
      center: this.center.toArray().map((v) => +v.toFixed(2)),
      toothRows: this.rollers.map((r) => (r.group.userData.toothRows as number) ?? 0),
    };
  }

  private *buildSteps(zone: ZoneRuntime): Generator<void, void, void> {
    const t = arenaGrinderTuning;
    const outerR = t.radius + t.toothHeight;
    const spacing = 2 * t.radius + t.toothHeight + t.nipClearance;
    this.center.set(-4600, 0, 0);

    // Lay the pit out from catwalk 1 (center + inner radius) so the rollers fill the space beneath the ring.
    let pitRadius = 86;
    const catwalk = zone.entities.get('catwalk-1')?.def;
    if (catwalk?.type === 'cylinder') {
      this.center.set(catwalk.position[0], 0, catwalk.position[2]);
      const r = catwalk.innerRadius && catwalk.innerRadius > 0 ? catwalk.innerRadius : catwalk.radius;
      pitRadius = Math.max(20, r - t.pitInset);
    }

    const centerY = t.topY - outerR;
    const count = Math.max(3, Math.floor((2 * (pitRadius - outerR)) / spacing) + 1);
    const halfSpan = ((count - 1) / 2) * spacing;

    // Shared base geometries (cloned per roller; disposed only with the module).
    const pitch = (Math.PI * 2) / t.teethAround;
    const toothBase = toothGeometry(t.toothHeight + 0.6, t.toothDepth, t.toothWidth);
    const bandSegments = 12;
    const bandRadius = t.radius + 0.18;

    this.group.visible = true;
    this.group.position.set(0, 0, 0);
    zone.root.add(this.group);
    this.ownedGeometries.push(toothBase);
    yield;

    // Dark horizontal pit floor just below the rollers, so the machine reads as a trough under the whole arena.
    const floorGeo = new THREE.CylinderGeometry(pitRadius + 8, pitRadius + 8, 2.4, 48);
    const floor = setTint(new THREE.Mesh(floorGeo, sharedNeonSurface({ plain: true })), t.floorColor) as THREE.Mesh;
    floor.position.set(this.center.x, centerY - outerR - 2.2, this.center.z);
    floor.name = 'grinder-pit-floor';
    this.ownedGeometries.push(floorGeo);
    yield;
    const floorEdges = edgeLines(floorGeo, t.floorEdgeColor);
    floor.add(floorEdges);
    this.group.add(floor);
    this.ownedGeometries.push(floorEdges.geometry);
    yield;

    for (let i = 0; i < count; i++) {
      const z = -halfSpan + i * spacing;
      const outerZ = Math.abs(z) + outerR;
      const halfChord = Math.sqrt(Math.max(0, pitRadius * pitRadius - outerZ * outerZ));
      const length = Math.max(24, 2 * halfChord - 2 * t.endMargin);
      const half = length / 2;
      const dir = i % 2 === 0 ? 1 : -1;
      const phase = i % 2 === 0 ? 0 : pitch / 2;

      const group = new THREE.Group();
      group.name = `grinder-roll-${i}`;
      group.position.set(this.center.x, centerY, this.center.z + z);

      // Drum: long faceted steel cylinder with a local grid so its surface reads as paneled machinery and spins.
      const drumGeo = cylinderX(t.radius, length, 16);
      const drum = setTint(new THREE.Mesh(drumGeo, sharedNeonSurface({ local: true, grid: [8, 32] })), t.drumColor) as THREE.Mesh;
      const drumEdges = edgeLines(drumGeo, t.drumEdgeColor);
      drum.add(drumEdges);
      group.add(drum);
      this.ownedGeometries.push(drumGeo, drumEdges.geometry);
      yield;

      // End flanges, protruding hubs and a ring of lugs on each end face (the lugs make the spin readable).
      // Edge segments are emitted directly (cylinders: cap rings + sides where facets exceed 20°; lugs: box edges):
      // running EdgesGeometry + fat-line conversion over the merged flange/teeth was ~15 ms of the old hitch.
      const flangeParts: THREE.BufferGeometry[] = [];
      const flangeEdgePts: number[] = [];
      for (const s of [-1, 1]) {
        const fx = s * (half - 1.2);
        // Place cylinders along X directly (they are already axis-X geometries, not radial placements).
        const flange = cylinderX(t.radius + 1.5, 2.4, 20);
        flange.translate(fx, 0, 0);
        flangeParts.push(flange);
        addCylinderEdges(flangeEdgePts, fx, t.radius + 1.5, 2.4, 20);
        const hub = cylinderX(4.4, 2.0, 12);
        hub.translate(s * (half + 0.4), 0, 0);
        flangeParts.push(hub);
        addCylinderEdges(flangeEdgePts, s * (half + 0.4), 4.4, 2.0, 12);
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 + (s < 0 ? Math.PI / 8 : 0);
          flangeParts.push(placedBox(0.7, 2.6, 1.7, s * (half + 0.3), a, 8.9));
          addBoxEdges(flangeEdgePts, s * (half + 0.3), a, 8.9, 0.7, 2.6, 1.7);
        }
        yield;
      }
      const flangeGeo = mergeParts(flangeParts);
      yield;
      const flange = setTint(new THREE.Mesh(flangeGeo, sharedNeonSurface({ plain: true })), t.flangeColor) as THREE.Mesh;
      const flangeEdges = edgeSet(flangeEdgePts, t.flangeEdgeColor);
      flange.add(flangeEdges);
      group.add(flange);
      this.ownedGeometries.push(flangeGeo, flangeEdges.geometry);
      yield;

      // Teeth: rows on a shared X grid (rows align with neighbouring rollers so the half-pitch phase offset lets
      // the teeth mesh without clipping), `teethAround` wedges per row. Consecutive rows alternate by half a
      // tooth pitch so each row's teeth sit in the neighbouring row's gaps.
      const usableHalf = Math.max(2, half - 8.5);
      const maxRow = Math.max(0, Math.floor(usableHalf / t.rowSpacing));
      const toothParts: THREE.BufferGeometry[] = [];
      const toothEdgePts: number[] = [];
      const radialMid = t.radius + t.toothHeight / 2 - 0.3;
      let teethMade = 0;
      for (let row = -maxRow; row <= maxRow; row++) {
        const x = row * t.rowSpacing;
        const rowPhase = Math.abs(row) % 2 === 0 ? 0 : pitch / 2;
        for (let j = 0; j < t.teethAround; j++) {
          const theta = rowPhase + j * pitch;
          toothParts.push(placed(toothBase, x, theta, radialMid));
          addToothEdges(toothEdgePts, x, theta, radialMid, t.toothHeight + 0.6, t.toothDepth, t.toothWidth);
          if ((++teethMade & 7) === 0) yield;
        }
      }
      const rows = maxRow * 2 + 1;
      const toothGeo = mergeParts(toothParts);
      yield;
      const teeth = setTint(new THREE.Mesh(toothGeo, sharedNeonSurface({ plain: true })), t.toothColor) as THREE.Mesh;
      const toothEdges = edgeSet(toothEdgePts, t.toothEdgeColor);
      teeth.add(toothEdges);
      group.add(teeth);
      this.ownedGeometries.push(toothGeo, toothEdges.geometry);
      group.userData.toothRows = rows;
      yield;

      // Amber warning bands made of dashes near both ends (they visibly sweep around with the spin).
      const glowParts: THREE.BufferGeometry[] = [];
      for (const s of [-1, 1]) {
        const gx = s * (half - 5.2);
        for (let k = 0; k < bandSegments; k++) {
          const a = (k / bandSegments) * Math.PI * 2;
          // A short tangential dash hugging the drum surface.
          glowParts.push(placedBox(1.1, 0.45, 2.1, gx, a, bandRadius));
        }
      }
      const glowGeo = mergeParts(glowParts);
      const glow = setGlow(new THREE.Mesh(glowGeo, sharedGlowSurface()), t.glowColor, t.glow) as THREE.Mesh;
      group.add(glow);
      this.ownedGeometries.push(glowGeo);

      group.rotation.x = phase;
      this.group.add(group);
      this.rollers.push({ group, dir, phase });
      yield;
    }
  }

  private clear() {
    this.buildJob = null;
    this.group.removeFromParent();
    for (const g of this.ownedGeometries) g.dispose();
    this.ownedGeometries = [];
    for (const child of [...this.group.children]) this.group.remove(child);
    this.rollers = [];
    this.group.visible = false;
    this.angle = 0;
    this.zone = null;
  }
}
