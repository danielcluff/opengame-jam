// Builds a zone's visuals and colliders from its JSON, and supports live edits (editor / MCP).

import * as THREE from 'three/webgpu';
import { BodyType, type Physics, type ShapeOptions } from '@game/box3d-wasm';
import { buildSurfRamp, profilePoints, type SurfRampBuildOptions } from './curve';
import { geometryPrebuild } from './prebuild';
import { buildRampBoost, sharedBoostSurface, type RampBoostVolume } from './rampBoost';
import { buildTerrain } from './terrain';
import { Crusher } from './crusher';
import { MoverPath } from './mover';
import { buildBowl } from './bowl';
import { FLAG_PATTERN } from './conditions';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { hazeSurface } from '../render/atmosphere';
import { setSun, sunMaterial } from '../render/sun';
import { fenceBox, hubCylinder, hubShell } from '../render/hubShell';
import { facadeMesh } from '../render/facade';
import { RAIL_GLOW, sharedGlassSurface } from '../render/glass';
import { addStreamDepth, sharedStreamSurface } from '../render/stream';
import { buildStreamCubes } from '../render/streamCubes';
import { setFogVolume, sharedFogVolumeMaterial } from '../render/fogVolume';
import { PROP_SURFACE, edgeLines, fatLineMaterial, sharedBeamShellSurface, sharedEdgeMaterial, outlineMesh, setGlow, setTint, sharedGlowSurface, sharedHologramSurface, hologramDepthCopy, sharedHoloCubeSurface, sharedNeonSurface, sharedPanelCubeSurface, sharedOccluderDepthMaterial, toonMaterial } from '../render/materials';
import { buildJumpPadVisual } from '../render/jumpPad';
import { buildTeleporterVisual } from '../render/teleport';
import { buildHealthPickup } from '../render/healthPickup';
import { buildAmmoPickup, buildArmorPickup, type ArmorPickupKind } from '../render/pickupFamily';
import { fillWaterSteps, sharedWaterMaterial, waterGeometry, waterSurfaceAt, waterTopAt, type WaterFill } from './water';
import { EntityMap } from './entity-map';
import { MODEL_PROP_COLLIDERS, MODEL_PROP_SIZE, colorNumber, parseEntity, parseZone, parseZoneBackdrop, parseZoneSky, type Entity, type Zone, type ZoneSky } from './schema';
import { hollowGeometry, hollowInner, hollowSlabs } from './hollow';
import { buildPedestalSwitchVisual, buildServiceBayVisual, buildTerminalVisual, buildWeaponMountVisual } from './bays';
import { trimEdges, unionSolid, type UnionDef } from './union';

export interface EntityInstance {
  /** World-unique key, "<zone id>/<entity id>". Game systems key their per-entity state by it. */
  key: string;
  def: Entity;
  object: THREE.Object3D;
  body?: number;
  shapes: number[];
  /** Water entities: the filled area (computed after the zone's geometry is built, see refreshWater). */
  water?: WaterFill;
  /** Ramp boosts: the trigger volume on their ramp (absent while the ramp is missing or hidden). */
  rampBoost?: RampBoostVolume;
  /** Crates destroyed by damage: body gone, hidden until restored (restoreBroken / resetDynamics). */
  broken?: boolean;
  /** Switched off by the game (open gate, locked teleporter): no body, hidden. Any rebuild switches it back on. */
  disabled?: boolean;
  /**
   * Its `when` condition isn't met (flags, difficulty): no body, not drawn, and World.entities()/get() skip it,
   * so game systems don't see it. Set by the zone's `shown` filter (setShown), kept through rebuilds.
   */
  hidden?: boolean;
}

/** Collision category of dynamic props (crates). Water fills and other static-only queries ignore them. */
export const PROP_CATEGORY = 0x10;

export interface SurfaceInfo {
  entityId: string;
  surface: 'default' | 'skate';
  surfRamp?: boolean;
  /** Surf ramp whose every face counts as surf contact, even when it turns walkable (star streams, flat profiles). */
  alwaysSurf?: boolean;
  /** A surf ramp with the glass shader (drawn after the scene it refracts). */
  glass?: boolean;
}

const deg = THREE.MathUtils.degToRad;

/** Shared unit cube for instanced glow-box batches (deck strips, light strips): scale per instance. */
const GLOW_BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
type BoxDef = Extract<Entity, { type: 'box' }>;
interface GlowBoxBatch {
  key: string;
  color: number;
  glow: number;
  mesh: THREE.InstancedMesh;
  ids: string[];
}
const _glowMat = new THREE.Matrix4();
const _glowPos = new THREE.Vector3();
const _glowQuat = new THREE.Quaternion();
const _glowScale = new THREE.Vector3();

export function eulerQuat(rot: [number, number, number]) {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(rot[0]), deg(rot[1]), deg(rot[2]), 'YXZ'));
}

/** Triangular prism along Z. Sides rise at `angleDeg` from the ground to an apex ridge. */
/**
 * Cylinder / ring / arc (see CylinderEntity), axis Y, centered on the origin (or top at y = 0 when top anchored). Render geometry has hard edges
 * between the caps and walls (smooth around the walls); the collider is the same surface with welded vertices.
 */
/**
 * Prism from a convex outline (local x, z) at the bottom and one at the top (same count), `height` tall, centered.
 * Flat-shaded render geometry and a welded collider mesh.
 */
export function prismGeometry(points: [number, number][], topPoints: [number, number][] | undefined, height: number) {
  const top = topPoints && topPoints.length === points.length ? topPoints : points;
  const y0 = -height / 2, y1 = height / 2;
  const n = points.length;
  const cx = points.reduce((a, p) => a + p[0], 0) / n, cz = points.reduce((a, p) => a + p[1], 0) / n;
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[], out: number[]) => {
    // wind so the face points along `out`
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
    if (nx * out[0] + ny * out[1] + nz * out[2] >= 0) pos.push(...a, ...b, ...c);
    else pos.push(...a, ...c, ...b);
  };
  const B = points.map(([x, z]) => [x, y0, z]), T = top.map(([x, z]) => [x, y1, z]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const out = [(B[i][0] + B[j][0]) / 2 - cx, 0, (B[i][2] + B[j][2]) / 2 - cz];
    tri(B[i], B[j], T[j], out);
    tri(B[i], T[j], T[i], out);
    if (i > 0 && i < n - 1) {
      tri(T[0], T[i], T[i + 1], [0, 1, 0]);
      tri(B[0], B[i], B[i + 1], [0, -1, 0]);
    }
  }
  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  render.computeVertexNormals();
  const verts = [...B, ...T];
  const key = (p: number[]) => verts.findIndex((v) => v[0] === p[0] && v[1] === p[1] && v[2] === p[2]);
  const indices: number[] = [];
  for (let i = 0; i < pos.length; i += 3) indices.push(key([pos[i], pos[i + 1], pos[i + 2]]));
  return { render, vertices: new Float32Array(verts.flat()), indices: new Int32Array(indices) };
}

export function cylinderGeometry(radius: number, innerRadius: number, height: number, arcDeg: number, segments: number, glass = false, topRadius = radius, anchor: 'center' | 'top' = 'center') {
  const ro = radius;
  const ri = Math.min(innerRadius, radius * 0.999);
  // Taper: the top ring is scaled by k (inner radius too)
  const k = topRadius / radius;
  const tilt = (ro * (1 - k)) / height; // outward wall normals lean up by this (per unit out)
  const full = arcDeg >= 360;
  const arc = deg(Math.min(arcDeg, 360));
  const n = Math.max(1, Math.ceil((segments * Math.min(arcDeg, 360)) / 360));
  const y0 = anchor === 'top' ? -height : -height / 2;
  const y1 = anchor === 'top' ? 0 : height / 2;
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    pos.push(x, y, z);
    nrm.push(nx, ny, nz);
    return pos.length / 3 - 1;
  };
  // Triangle facing along `n` (winding picked from the normal, so callers don't have to care)
  const tri = (a: number, b: number, c: number, n: [number, number, number]) => {
    const p = (i: number) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const cx = u[1] * v[2] - u[2] * v[1];
    const cy = u[2] * v[0] - u[0] * v[2];
    const cz = u[0] * v[1] - u[1] * v[0];
    if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };
  const quad = (a: number, b: number, c: number, d: number, n: [number, number, number]) => (tri(a, b, c, n), tri(a, c, d, n));
  // Direction at step j: the arc is centered on local -Z
  const dir = (j: number) => {
    const t = -arc / 2 + (arc * j) / n;
    return [Math.sin(t), -Math.cos(t)] as const;
  };
  const steps = full ? n : n + 1;
  const at = (j: number) => (full ? j % n : j);

  // Walls: outer (and inner for rings), smooth normals around
  for (const [r, sign] of ri > 0 ? ([[ro, 1], [ri, -1]] as const) : ([[ro, 1]] as const)) {
    const lo: number[] = [];
    const hi: number[] = [];
    for (let j = 0; j < steps; j++) {
      const [dx, dz] = dir(j);
      const ny = sign * tilt * (r / ro);
      lo.push(vert(dx * r, y0, dz * r, dx * sign, ny, dz * sign));
      hi.push(vert(dx * r * k, y1, dz * r * k, dx * sign, ny, dz * sign));
    }
    for (let j = 0; j < n; j++) {
      const [dx, dz] = dir(j + 0.5);
      quad(lo[at(j)], lo[at(j + 1)], hi[at(j + 1)], hi[at(j)], [dx * sign, 0, dz * sign]);
    }
  }
  // Caps (annulus, or a fan from the center for discs)
  for (const [y, ny, top] of [[y1, 1, true], [y0, -1, false]] as const) {
    const outer: number[] = [];
    const inner: number[] = [];
    for (let j = 0; j < steps; j++) {
      const [dx, dz] = dir(j);
      const roY = top ? ro * k : ro;
      const riY = top ? ri * k : ri;
      outer.push(vert(dx * roY, y, dz * roY, 0, ny, 0));
      if (ri > 0) inner.push(vert(dx * riY, y, dz * riY, 0, ny, 0));
    }
    const c = ri > 0 ? -1 : vert(0, y, 0, 0, ny, 0);
    for (let j = 0; j < n; j++) {
      if (ri > 0) quad(inner[at(j)], outer[at(j)], outer[at(j + 1)], inner[at(j + 1)], [0, ny, 0]);
      else tri(c, outer[at(j)], outer[at(j + 1)], [0, ny, 0]);
    }
  }
  // End caps of an arc
  if (!full) {
    for (const [j, s] of [[0, -1], [n, 1]] as const) {
      const [dx, dz] = dir(j);
      // Outward = along the arc's tangent, away from the arc
      const nx = -dz * s;
      const nz = dx * s;
      const a = vert(dx * ri, y0, dz * ri, nx, 0, nz);
      const b = vert(dx * ro, y0, dz * ro, nx, 0, nz);
      const c = vert(dx * ro * k, y1, dz * ro * k, nx, 0, nz);
      const d = vert(dx * ri * k, y1, dz * ri * k, nx, 0, nz);
      quad(a, b, c, d, [nx, 0, nz]);
    }
  }

  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  render.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  render.setIndex(idx);
  if (glass) {
    const uv = [];
    for (let i = 0; i < pos.length; i += 3) {
      const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
      uv.push(...(nrm[i + 1] === 0 ? [Math.atan2(x, -z) * ro, y] : [x, z]));
    }
    render.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  }

  // Collider: weld the per-face vertices
  const key = new Map<string, number>();
  const remap: number[] = [];
  const cv: number[] = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const k = `${pos[i * 3].toFixed(4)},${pos[i * 3 + 1].toFixed(4)},${pos[i * 3 + 2].toFixed(4)}`;
    let w = key.get(k);
    if (w === undefined) {
      w = cv.length / 3;
      cv.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      key.set(k, w);
    }
    remap.push(w);
  }
  return { render, vertices: new Float32Array(cv), indices: new Int32Array(idx.map((i) => remap[i])) };
}

/** The top (+Y) face of a box, keeping the box's local coordinates/UVs (hologram surfaces with no underside). */
function boxTopFaceGeometry(size: [number, number, number]) {
  const box = new THREE.BoxGeometry(...size);
  const pos = box.getAttribute('position');
  const norm = box.getAttribute('normal');
  const uv = box.getAttribute('uv');
  const idx = box.index!;
  const p: number[] = [];
  const n: number[] = [];
  const t: number[] = [];
  for (let i = 0; i < idx.count; i += 3) {
    if (norm.getY(idx.getX(i)) < 0.5) continue;
    for (let k = 0; k < 3; k++) {
      const v = idx.getX(i + k);
      p.push(pos.getX(v), pos.getY(v), pos.getZ(v));
      n.push(norm.getX(v), norm.getY(v), norm.getZ(v));
      t.push(uv.getX(v), uv.getY(v));
    }
  }
  box.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(t, 2));
  g.computeBoundingSphere();
  return g;
}

/** Closed door panels overlap by this much in the middle (no light through the seam). */
const DOOR_OVERLAP = 0.02;
/** Editor color of `mover` markers and paths. */
const MOVER_COLOR = 0xffaa22;

type JumpPadDef = Extract<Entity, { type: 'jumpPad' }>;

/** Velocity a jump pad gives the player standing at `from` (see JumpPadEntity for the modes). */
export function jumpPadLaunch(def: JumpPadDef, from: THREE.Vector3, gravity: number) {
  if (def.mode === 'vertical') return new THREE.Vector3(0, def.speed, 0);
  if (def.mode === 'angled') {
    const yaw = deg(def.rotation[1]);
    const pitch = deg(def.pitch);
    const h = Math.cos(pitch) * def.speed;
    return new THREE.Vector3(-Math.sin(yaw) * h, Math.sin(pitch) * def.speed, -Math.cos(yaw) * h);
  }
  return jumpPadVelocity(from, new THREE.Vector3(...def.target), def.apex, gravity);
}

/**
 * Skate pulse coordinate for a box: distance along its longer horizontal side (local +X if it's the longer
 * one, else local -Z, the "forward" of everything else), from one end. Reverse runs the other way.
 */
function boxFlow(geo: THREE.BufferGeometry, size: [number, number, number], reverse: boolean) {
  const pos = geo.getAttribute('position');
  const alongX = size[0] > size[2];
  const len = alongX ? size[0] : size[2];
  const flow = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const d = alongX ? pos.getX(i) + len / 2 : len / 2 - pos.getZ(i);
    flow[i] = reverse ? len - d : d;
  }
  geo.setAttribute('flow', new THREE.BufferAttribute(flow, 1));
}

/** Launch velocity that lands on `target`, peaking `apex` m above the higher endpoint. */
export function jumpPadVelocity(from: THREE.Vector3, target: THREE.Vector3, apex: number, gravity: number) {
  const top = Math.max(from.y, target.y) + apex;
  const vy = Math.sqrt(2 * gravity * (top - from.y));
  const tUp = vy / gravity;
  const tDown = Math.sqrt((2 * (top - target.y)) / gravity);
  const t = tUp + tDown;
  return new THREE.Vector3((target.x - from.x) / t, vy, (target.z - from.z) / t);
}

export type ZoneChange =
  /** `initial`: built from the zone's own data (deferred/streamed construction), not an edit. */
  | { kind: 'spawn'; id: string; initial?: boolean }
  | { kind: 'remove'; id: string }
  | { kind: 'update'; id: string }
  | { kind: 'rename'; id: string; from: string }
  /** Zone name / neighbours changed (id is the zone id). */
  | { kind: 'meta'; id: string };

// Materials for gameplay visuals, shared per color: a new material instance costs shader generation on the frame
// it's first drawn (a hitch when a zone streams in), and these come from a small palette.
/** Editor color of patrol helpers (waypoints, patrol volumes, their links). */
const PATROL_COLOR = 0xffaa33;
/** Editor color of checkpoints and checkpoint spawns. */
const CHECKPOINT_COLOR = 0x40ff90;
/** Editor color of story checkpoints (event-triggered). */
const STORY_CHECKPOINT_COLOR = 0xffb840;
/** Editor color of flag triggers. */
const FLAG_TRIGGER_COLOR = 0x40a0ff;
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const matCache = new Map<string, THREE.Material>();
function cachedMat<T extends THREE.Material>(key: string, make: () => T): T {
  let m = matCache.get(key) as T | undefined;
  if (!m) matCache.set(key, (m = make()));
  return m;
}

/** Pickup look (shared by level pickups and enemy drops). The spinning part is named 'item'. */
export function pickupVisual(itemKind: string) {
  const colors: Record<string, number> = {
    health: 0xffcc33, healthSmall: 0x66ff66, megaHealth: 0x3388ff, armorShard: 0x88ff88,
    armor: 0xffee44, heavyArmor: 0xff4444, weapon: 0xff66ff, ammo: 0x66ffff,
  };
  const group = new THREE.Group();
  const item = new THREE.Group();
  item.name = 'item';
  item.position.y = 0.8;
  if (itemKind.startsWith('health') || itemKind === 'megaHealth') {
    // Selected Heartbeat look (render/healthPickup.ts): one look for all three tiers, scaled per tier.
    // (The look includes its signal trace and guard rails around a ~0.7 m plus, so it runs a little under the old box sizes.)
    item.scale.setScalar(itemKind === 'healthSmall' ? 0.48 : itemKind === 'megaHealth' ? 0.96 : 0.68);
    item.add(buildHealthPickup());
    group.add(item);
    return group;
  }
  if (itemKind === 'armor' || itemKind === 'armorShard' || itemKind === 'heavyArmor') {
    // Shieldline family (render/pickupFamily.ts): shield crest + sine trace, heavy armor adds an echo outline.
    item.scale.setScalar(itemKind === 'armorShard' ? 0.4 : itemKind === 'heavyArmor' ? 0.86 : 0.62);
    item.add(buildArmorPickup(itemKind as ArmorPickupKind));
    group.add(item);
    return group;
  }
  if (itemKind === 'ammo') {
    // Surge Cell family: amber energy cell + square-wave trace + charge bars (replaces the old canister model).
    item.scale.setScalar(0.68);
    item.add(buildAmmoPickup());
    group.add(item);
    return group;
  }
  const color = colors[itemKind] ?? 0xffffff;
  const mat = cachedMat(`pickup:${color}`, () => new THREE.MeshBasicMaterial({ color, toneMapped: false }));
  if (itemKind === 'weapon') {
    item.add(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 1.0, 8).rotateZ(Math.PI / 2), mat));
  } else {
    item.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat));
  }
  group.add(item);
  return group;
}

/**
 * Gutter between a zone's geometry and its boundary (see Zone.bounds), on every side. The boundary is
 * what the editor draws around a zone and what the streamer uses to decide which zone the player is in.
 */
export const ZONE_GUTTER = 10;
/** Extra reach around entities that aren't built yet (estimates are deliberately generous). */
const PENDING_PAD = 20;

/**
 * Rough box around entity definitions without building them: big pieces like a 200 m lane are only
 * known by their position and size, so each gets a generous box. Over-estimating is safe: the streamer
 * only finishes building or loads a zone a little early.
 */
/** Terrain lines: 1 px or less = plain GL lines (cheapest), wider = fat lines `widthPx` wide. */
export function terrainLines(lines: THREE.BufferGeometry, widthPx: number, color: number): THREE.Object3D {
  if (widthPx <= 1) return setTint(new THREE.LineSegments(lines, sharedEdgeMaterial()), color);
  const geo = new LineSegmentsGeometry().setPositions(lines.getAttribute('position').array as Float32Array);
  lines.dispose();
  const fat = new LineSegments2(geo, fatLineMaterial(widthPx));
  fat.raycast = () => {}; // picking goes through physics; fat-line raycasts need a camera
  return setTint(fat, color);
}

const PORTAL_COLOR = 0xff4de0;

export function estimateEntityBounds(defs: Iterable<Entity>, out = new THREE.Box3()) {
  const tmp = new THREE.Box3();
  for (const def of defs) {
    if (def.type === 'killPlane' || def.type === 'waypoint' || def.type === 'patrolVolume' || def.type === 'enemyWave') continue;
    const half =
      def.type === 'terrain'
        ? (Math.max(def.width, def.length) / 2) * def.scale
        : def.type === 'surfRamp'
        ? Math.max(...def.points.flatMap((pt) => pt.p.map(Math.abs)))
        : 'size' in def && Array.isArray(def.size)
          ? Math.max(...def.size) / 2
          : 0;
    const r = PENDING_PAD + half;
    tmp.min.fromArray(def.position).subScalar(r);
    tmp.max.fromArray(def.position).addScalar(r);
    out.union(tmp);
  }
  return out;
}

/** Boundary of a zone that isn't loaded: authored bounds, or an estimate from its entities. */
export function estimateZoneBounds(zone: Zone) {
  const b = new THREE.Box3();
  if (zone.bounds) return b.set(new THREE.Vector3(...zone.bounds.min), new THREE.Vector3(...zone.bounds.max));
  estimateEntityBounds(zone.entities, b);
  return b.isEmpty() ? b : b.expandByScalar(ZONE_GUTTER - PENDING_PAD / 2);
}

export interface ZoneRuntimeOptions {
  /**
   * Don't build entities in the constructor: call buildStep() each frame (a time budget per call)
   * or finish(). Streaming uses this so a zone's bodies and meshes are created over several frames.
   */
  deferred?: boolean;
  /** Which entities exist (their `when` conditions against the game's flags). Unset: all of them. */
  shown?: (def: Entity) => boolean;
}

/** Surf ramp geometry parameters and build options, the same for the worker and the main thread (prebuild.ts). */
function rampBuild(def: Extract<Entity, { type: 'surfRamp' }>): [Parameters<typeof buildSurfRamp>[0], SurfRampBuildOptions] {
  return [{ ...def, reverseFlow: def.flow === 'reverse' }, { collision: def.solid, rails: def.shader === 'glass' }];
}

/** True while the worker is still building this entity's geometry. */
function prebuildPending(def: Entity) {
  if (def.type === 'surfRamp') return geometryPrebuild.rampPending(...rampBuild(def));
  if (def.type === 'terrain') return geometryPrebuild.terrainPending(def);
  return false;
}

export class ZoneRuntime {
  readonly root = new THREE.Group();
  readonly entities = new EntityMap();
  private zoneMeta: Omit<Zone, 'entities'>;
  private surfaces = new Map<number, SurfaceInfo>();
  private shapeOwners = new Map<number, string>();
  private reader?: ReturnType<Physics['createTransformReader']>;
  private dynamicIds: string[] = [];
  private crushers = new Set<Crusher>();
  private listeners = new Set<(c: ZoneChange) => void>();
  private shown?: (def: Entity) => boolean;
  private _editorView = false;
  /** Entities not built yet (deferred construction). */
  private pending: Entity[] = [];
  private _bounds?: THREE.Box3;
  /** Geometry changed since water was last filled. */
  private waterDirty = true;
  /** Frames to wait before refilling water (spreads the flood-fill cost off a flag/shatter frame). */
  private waterDelay = 0;
  /** Stepped water fills in progress, keyed by entity id, and the ids waiting to start. */
  private waterJobs = new Map<string, Generator<void, WaterFill, void>>();
  private waterQueue: string[] = [];
  /** Instanced batches of non-solid glowing box strips (one draw per color/glow instead of one per strip). */
  private glowBatches: GlowBoxBatch[] = [];
  private glowBatchIds = new Set<string>();
  private glowBatchesDirty = true;
  private glowTransformsDirty = false;
  /** Shape unions whose members changed since their edge lines were last trimmed. */
  private unionsDirty = new Set<string>();
  private railsDirty = false;
  /** Every fence rail in the zone as one mesh (game view; the editor shows each entity's own). */
  private rails?: THREE.Mesh;
  /** Editor-only lines: waypoint → next, enemy spawner → its patrol. */
  private patrolLinks?: THREE.LineSegments;
  /** Ids drawn in patrolLinks (a change to one of them redraws it). */
  private patrolIds = new Set<string>();
  /** True while the zone has an occlude-only fog volume (hologram cubes get a depth-only occluder proxy). */
  private occludeFog = false;

  constructor(
    scene: THREE.Scene,
    private physics: Physics,
    zone: Zone,
    private gravity: number,
    opts: ZoneRuntimeOptions = {},
  ) {
    const { entities, ...meta } = zone;
    this.zoneMeta = meta;
    this.shown = opts.shown;
    this.root.name = `zone:${zone.id}`;
    scene.add(this.root);
    this.occludeFog = entities.some((e) => e.type === 'fogVolume' && !!e.occludeOnly);
    if (opts.deferred) {
      this.pending = [...entities];
      // Streamed: the worker builds the heavy geometry while the other entities build (prebuild.ts)
      for (const def of this.pending) {
        if (def.type === 'surfRamp') geometryPrebuild.requestRamp(...rampBuild(def));
        else if (def.type === 'terrain') geometryPrebuild.requestTerrain(def);
      }
    } else for (const e of entities) this.spawn(e);
  }

  /** A static mesh shape: from the geometry worker's baked collision data when it has some (a copy instead of
   * building the BVH here, ~0.3 µs per triangle), else built from the triangles. */
  private addMeshShape(body: number, g: { vertices: Float32Array; indices: Int32Array | Uint32Array; mesh?: Uint8Array }, o: ShapeOptions) {
    if (g.mesh) {
      const shape = this.physics.addMeshData(body, g.mesh, o);
      if (shape >= 0) return shape;
    }
    return this.physics.addMesh(body, g.vertices, g.indices, o);
  }

  static fromJSON(scene: THREE.Scene, physics: Physics, data: unknown, gravity: number) {
    return new ZoneRuntime(scene, physics, parseZone(data), gravity);
  }

  get id() {
    return this.zoneMeta.id;
  }

  get name() {
    return this.zoneMeta.name;
  }

  /** Ambient light for this zone (undefined: the game's default). */
  get ambient() {
    return this.zoneMeta.ambient;
  }

  get sky() {
    return this.zoneMeta.sky;
  }

  get skyFrom() {
    return this.zoneMeta.skyFrom;
  }

  get backdrop() {
    return this.zoneMeta.backdrop;
  }

  /** Other zones this zone's portals lead to (kept loaded while the player is here). */
  linkedZones(): string[] {
    const out = new Set<string>();
    for (const def of [...[...this.entities.values()].map((e) => e.def), ...this.pending]) {
      if (def.type !== 'portal' || !def.target.includes('/')) continue;
      const z = def.target.slice(0, def.target.indexOf('/'));
      if (z !== this.id) out.add(z);
    }
    return [...out];
  }

  get completeFlags(): readonly string[] | undefined {
    return this.zoneMeta.completeFlags;
  }

  get neighbours(): readonly string[] {
    return this.zoneMeta.neighbours;
  }

  /** Change the zone's metadata: name, neighbours, sky, backdrop, complete flags or manual bounds (editor). */
  setMeta(patch: { name?: string; neighbours?: string[]; sky?: ZoneSky; skyFrom?: string | null; backdrop?: unknown; completeFlags?: string[]; bounds?: NonNullable<Zone['bounds']> | null }) {
    if (patch.bounds !== undefined) {
      if (patch.bounds === null) this.zoneMeta.bounds = undefined;
      else {
        const { min, max } = patch.bounds;
        for (let i = 0; i < 3; i++) {
          if (!Number.isFinite(min[i]) || !Number.isFinite(max[i])) throw new Error('zone bounds must be finite');
          if (!(max[i] > min[i])) throw new Error('zone bounds max must be greater than min on every axis');
        }
        this.zoneMeta.bounds = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
      }
    }
    if (patch.completeFlags !== undefined) {
      for (const f of patch.completeFlags) if (!FLAG_PATTERN.test(f)) throw new Error(`invalid flag "${f}"`);
      this.zoneMeta.completeFlags = patch.completeFlags.length ? [...new Set(patch.completeFlags)] : undefined;
    }
    if (patch.backdrop !== undefined) this.zoneMeta.backdrop = patch.backdrop === null ? undefined : parseZoneBackdrop(patch.backdrop);
    if (patch.skyFrom !== undefined) {
      const id = patch.skyFrom?.trim() || undefined;
      if (id && !/^[a-z0-9-]+$/.test(id)) throw new Error(`invalid zone id "${id}"`);
      if (id === this.id) throw new Error('a zone cannot take its sky from itself');
      this.zoneMeta.skyFrom = id;
    }
    if (patch.name !== undefined) this.zoneMeta.name = patch.name;
    if (patch.sky !== undefined) this.zoneMeta.sky = Object.keys(patch.sky).length ? parseZoneSky(patch.sky) : undefined;
    if (patch.neighbours !== undefined) {
      if (patch.neighbours.includes(this.id)) throw new Error('a zone cannot be its own neighbour');
      for (const n of patch.neighbours) if (!/^[a-z0-9-]+$/.test(n)) throw new Error(`invalid zone id "${n}"`);
      this.zoneMeta.neighbours = [...new Set(patch.neighbours)];
    }
    this.emit({ kind: 'meta', id: this.id });
  }

  /** Every entity is built (always true unless constructed with `deferred`). */
  get ready() {
    return this.pending.length === 0;
  }

  get pendingCount() {
    return this.pending.length;
  }

  /** Build pending entities until performance.now() passes `deadline` (at least one per call). Returns ready. */
  buildStep(deadline: number) {
    // Entities whose geometry is still in the worker wait at the back (once around the queue per call)
    let skips = this.pending.length;
    do {
      const def = this.pending[0];
      if (!def) break;
      if (skips > 0 && prebuildPending(def)) {
        this.pending.push(this.pending.shift()!);
        skips--;
        continue;
      }
      if (skips === 0 && prebuildPending(def)) break; // only waiting ones left: try again next frame
      this.pending.shift();
      this.spawn(def, true);
    } while (performance.now() < deadline);
    return this.ready;
  }

  /** Build everything that's still pending, now. */
  finish() {
    while (this.pending.length) this.spawn(this.pending.shift()!, true);
  }

  toJSON(): Zone {
    return { ...this.zoneMeta, entities: [...[...this.entities.values()].map((e) => e.def), ...this.pending] };
  }

  /**
   * Where the player counts as being in this zone: the authored `bounds`, or the geometry's bounds
   * padded (much more above, for jumps and surf arcs). Editor-only helpers (kill planes, markers) don't count.
   * While entities are still pending, their positions are included as points.
   */
  bounds(): THREE.Box3 {
    if (this._bounds) return this._bounds;
    const b = new THREE.Box3();
    const authored = this.zoneMeta.bounds;
    if (authored) {
      b.min.fromArray(authored.min);
      b.max.fromArray(authored.max);
    } else {
      const tmp = new THREE.Box3();
      this.root.updateMatrixWorld(true);
      for (const { def, object } of this.entities.values()) {
        if (object.userData.editorOnly) continue;
        // Pads count by their position only (a jump pad's arc can reach into the next zone)
        if (def.type === 'jumpPad' || def.type === 'accelZone') {
          b.expandByPoint(tmp.min.fromArray(def.position));
          continue;
        }
        b.union(tmp.setFromObject(object));
      }
      if (!b.isEmpty()) b.expandByScalar(ZONE_GUTTER);
      // Not built yet: estimated (generous) boxes
      estimateEntityBounds(this.pending, b);
    }
    this._bounds = b;
    return b;
  }

  spawnPoint(): { position: THREE.Vector3; yaw: number } {
    for (const e of this.entities.values()) {
      if (e.def.type === 'spawn' && !e.hidden) return { position: new THREE.Vector3(...e.def.position), yaw: deg(e.def.rotation[1]) };
    }
    return { position: new THREE.Vector3(0, 1, 0), yaw: 0 };
  }

  /** Show editor-only helpers (spawn marker, kill planes). The editor turns this on while open. */
  get editorView() {
    return this._editorView;
  }
  set editorView(on: boolean) {
    this._editorView = on;
    for (const { object, hidden } of this.entities.values())
      if (!hidden)
        object.traverse((o) => {
          if (o.userData.editorOnly) o.visible = on;
          else if (o.userData.gameOnly) o.visible = !on;
        });
    this.syncGlowBatchVisibility();
    this.glowBatchesDirty = true;
    if (!on && this.ready) this.rebuildGlowBatches();
    this.showRails();
    if (this.patrolLinks) this.patrolLinks.visible = on;
  }

  /** `invisible` shapes: colliders drawn only in the editor. */
  /** How `invisible` shapes look in the editor: their edges only, so a tall invisible wall doesn't hide the view. */
  private invisibleOutline(geo: THREE.BufferGeometry, color: number) {
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), cachedMat(`invisible:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false })));
    geo.dispose();
    return lines as unknown as THREE.Mesh;
  }

  private hideInGame(mesh: THREE.Object3D, invisible: boolean) {
    if (!invisible) return;
    mesh.userData.editorOnly = true;
    mesh.visible = this._editorView;
  }

  /** Subscribe to entity changes (editor outliner, etc.). Returns an unsubscribe function. */
  onChange(fn: (c: ZoneChange) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(c: ZoneChange) {
    this._bounds = undefined;
    this.waterDirty = true;
    this.waterDelay = 1;
    const def = this.entities.get(c.id)?.def;
    if (def && this.glowBoxKey(def)) this.glowBatchesDirty = true;
    const t = this.entities.get(c.id)?.def.type;
    if (t === 'waypoint' || t === 'patrolVolume' || t === 'checkpoint' || t === 'checkpointSpawn' || t === 'spawn' || t === 'enemySpawn' || t === 'enemy' || t === 'boss' || this.patrolIds.has(c.id) || (c.kind === 'rename' && this.patrolIds.has(c.from))) this.updatePatrolLinks();
    for (const fn of this.listeners) fn(c);
  }

  /** An id not used yet: base, base-2, base-3, ... */
  uniqueId(base: string) {
    if (!this.entities.has(base)) return base;
    const stem = base.replace(/-\d+$/, '');
    for (let i = 2; ; i++) if (!this.entities.has(`${stem}-${i}`)) return `${stem}-${i}`;
  }

  /** Entity id that owns a physics shape (hit results -> entity). */
  entityOfShape(shape: number): string | undefined {
    return this.shapeOwners.get(shape);
  }

  surfaceOf(shape: number): SurfaceInfo | undefined {
    return this.surfaces.get(shape);
  }

  /** Add an entity (validates and fills defaults). Throws on invalid data or duplicate id. */
  spawn(input: unknown, initial = false): EntityInstance {
    const def = parseEntity(input);
    if (this.entities.has(def.id)) throw new Error(`Entity "${def.id}" already exists`);
    const inst = this.build(def);
    this.registerShapes(inst);
    if (this.shown && !this.shown(def)) this.strip(inst, 'hidden');
    this.entities.set(def.id, inst);
    this.root.add(inst.object);
    if (this.glowBoxKey(def)) {
      this.glowBatchesDirty = true;
      if (!this._editorView) inst.object.visible = false;
    }
    if (def.type === 'dynamicBox') this.rebuildReader();
    if (def.type === 'surfRamp') this.rebuildBoosts(def.id);
    if (def.type === 'fogVolume') this.syncOccluders();
    this.emit({ kind: 'spawn', id: def.id, initial });
    return inst;
  }

  remove(id: string) {
    const inst = this.entities.get(id);
    if (!inst) throw new Error(`No entity "${id}"`);
    this.destroyInstance(inst);
    this.entities.delete(id);
    if (inst.def.type === 'dynamicBox') this.rebuildReader();
    if (inst.def.type === 'surfRamp') this.rebuildBoosts(id);
    if (inst.def.type === 'fogVolume') this.syncOccluders();
    this.emit({ kind: 'remove', id });
  }

  /** Shallow-merge a patch into an entity and rebuild it. Type cannot change. */
  update(id: string, patch: Record<string, unknown>): Entity {
    const inst = this.entities.get(id);
    if (!inst) throw new Error(`No entity "${id}"`);
    const next = parseEntity({ ...inst.def, ...patch, id, type: inst.def.type });
    this.swap(id, next);
    this.emit({ kind: 'update', id });
    return next;
  }

  /** Set an entity's full definition: creates, replaces or (def = null) removes it. Used by undo/redo. */
  replace(id: string, def: Entity | null) {
    if (def === null) {
      if (this.entities.has(id)) this.remove(id);
      return;
    }
    const parsed = parseEntity(def);
    if (!this.entities.has(id)) {
      this.spawn(parsed);
      return;
    }
    this.swap(id, parsed);
    this.emit({ kind: 'update', id });
  }

  /** Put the entities in this order (the order they're listed and saved in). Ids not named keep theirs, at the end. */
  reorder(ids: string[]) {
    const rest = new Map(this.entities);
    this.entities.clear();
    for (const id of ids) {
      const inst = rest.get(id);
      if (!inst) continue;
      this.entities.set(id, inst);
      rest.delete(id);
    }
    for (const [id, inst] of rest) this.entities.set(id, inst);
  }

  rename(from: string, to: string): Entity {
    const inst = this.entities.get(from);
    if (!inst) throw new Error(`No entity "${from}"`);
    if (from === to) return inst.def;
    if (this.entities.has(to)) throw new Error(`Entity "${to}" already exists`);
    const next = parseEntity({ ...inst.def, id: to });
    // Rebuild the map so the renamed entity keeps its position in the order
    const entries = [...this.entities.entries()];
    this.destroyInstance(inst);
    const built = this.build(next);
    this.registerShapes(built);
    this.root.add(built.object);
    this.entities.clear();
    for (const [k, v] of entries) this.entities.set(k === from ? to : k, k === from ? built : v);
    if (next.type === 'dynamicBox') this.rebuildReader();
    if (next.type === 'surfRamp') {
      this.rebuildBoosts(from);
      this.rebuildBoosts(to);
    }
    this.emit({ kind: 'rename', id: to, from });
    return next;
  }

  /**
   * Re-trim the edge lines of shape unions whose members changed (see union.ts). Call once per frame, like
   * refreshWater: it needs every member built.
   */
  refreshUnions() {
    if (!this.unionsDirty.size || !this.ready) return;
    const names = [...this.unionsDirty];
    this.unionsDirty.clear();
    for (const name of names) {
      const members = [...this.entities.values()].filter(
        (e) => (e.def.type === 'box' || e.def.type === 'cylinder') && e.def.union === name && !e.disabled && !e.hidden,
      );
      const solids = members.map((m) => unionSolid(m.def as UnionDef));
      members.forEach((m, i) => {
        const lines = m.object.children.find((c) => c.userData.edgeLines) as LineSegments2 | undefined;
        if (!lines) return; // glowing members have no edge lines (they still shape the union)
        // The member's own edges (edgeLines keeps them), in world space
        const base = lines.userData.baseEdges as Float32Array;
        const toWorld = new THREE.Matrix4().compose(
          new THREE.Vector3(...m.def.position),
          eulerQuat(m.def.rotation),
          new THREE.Vector3(1, 1, 1),
        );
        const world = new THREE.BufferAttribute(base.slice(), 3).applyMatrix4(toWorld).array as Float32Array;
        const trimmed = members.length > 1 ? trimEdges(world, solids[i], solids.filter((_, j) => j !== i)) : world;
        const local = new THREE.BufferAttribute(trimmed, 3).applyMatrix4(toWorld.clone().invert());
        const geo = new LineSegmentsGeometry().setPositions(local.array as Float32Array);
        // A new line object, not a geometry swap: the WebGPU renderer keeps the fat-line object's first buffers, so
        // swapping its geometry and freeing the old one broke every later frame ("buffer used while destroyed").
        // The old object leaves the scene; its geometry is freed a moment later (a frame in flight may still draw it).
        const fresh = new LineSegments2(geo, lines.material);
        fresh.userData = { ...lines.userData };
        fresh.raycast = lines.raycast;
        fresh.visible = lines.visible;
        lines.parent?.add(fresh);
        lines.removeFromParent();
        setTimeout(() => lines.geometry.dispose(), 250);
      });
    }
  }

  private markUnion(inst: Omit<EntityInstance, 'key'>) {
    if ((inst.def.type === 'box' || inst.def.type === 'cylinder') && inst.def.union) this.unionsDirty.add(inst.def.union);
    if (inst.object.userData.fenceRail) this.railsDirty = true;
  }

  /**
   * Merge every fence rail (hub fences, `fence` boxes) into one mesh: one draw instead of one per fence. Call once per
   * frame, like refreshUnions; it rebuilds after fences are added, edited, removed or hidden. A fence moved by a
   * `mover` (setOffset) isn't followed.
   */
  refreshRails() {
    if (!this.railsDirty || !this.ready) return;
    this.railsDirty = false;
    const old = this.rails;
    if (old) {
      old.removeFromParent();
      setTimeout(() => old.geometry.dispose(), 250); // a frame in flight may still draw it
      this.rails = undefined;
    }
    this.root.updateMatrixWorld(true);
    const toRoot = this.root.matrixWorld.clone().invert();
    const parts: THREE.BufferGeometry[] = [];
    let material: THREE.Material | undefined;
    for (const inst of this.entities.values()) {
      const rail = inst.object.userData.fenceRail as THREE.Mesh | undefined;
      if (!rail || inst.hidden || inst.disabled) continue;
      parts.push(rail.geometry.clone().applyMatrix4(toRoot.clone().multiply(rail.matrixWorld)));
      material = rail.material as THREE.Material;
    }
    if (parts.length && material) {
      this.rails = new THREE.Mesh(mergeGeometries(parts), material);
      this.rails.name = 'fence-rails';
      this.rails.raycast = () => {}; // the editor picks each fence's own rail
      this.root.add(this.rails);
    }
    for (const g of parts) g.dispose();
    this.showRails();
  }

  private showRails() {
    const merged = !!this.rails && !this._editorView;
    if (this.rails) this.rails.visible = merged;
    for (const inst of this.entities.values()) {
      const rail = inst.object.userData.fenceRail as THREE.Mesh | undefined;
      if (rail) rail.visible = !merged;
    }
  }

  /** Batch key for plain non-solid glowing box strips (deck strips, light strips), else null. */
  private glowBoxKey(def: Entity): string | null {
    if (def.type !== 'box') return null;
    if (def.solid !== false || (def.glow ?? 0) <= 0) return null;
    if (this.id === 'hub' || def.invisible || def.facade || def.hologram || def.fence || def.hollow) return null;
    return `${colorNumber(def.color)}:${def.glow}`;
  }

  /**
   * One InstancedMesh per (color, glow) bucket for non-solid glow strips instead of one mesh/draw per strip
   * (arena deck strips: 64 → 1; wake-chamber wall/floor strips: 330 → 9). The editor keeps the individual
   * entities (so they stay selectable/editable); game view hides them and draws the batches. Call once per frame
   * like refreshUnions; also updates instance matrices for movers / the arena deck collapse.
   */
  refreshGlowBatches(forceTransforms = false) {
    if (!this.ready) return;
    if (this.glowBatchesDirty) this.rebuildGlowBatches();
    else if (!this._editorView && (forceTransforms || this.glowTransformsDirty)) this.updateGlowBatchMatrices(forceTransforms);
  }

  private disposeGlowBatches() {
    for (const b of this.glowBatches) {
      b.mesh.removeFromParent();
      b.mesh.dispose(); // instance buffers only (geometry/material are shared)
    }
    this.glowBatches = [];
    this.glowBatchIds.clear();
  }

  private syncGlowBatchVisibility() {
    for (const inst of this.entities.values()) {
      if (!this.glowBoxKey(inst.def)) continue;
      inst.object.visible = this._editorView && !inst.hidden && !inst.disabled;
    }
    for (const b of this.glowBatches) b.mesh.visible = !this._editorView;
  }

  private rebuildGlowBatches() {
    this.glowBatchesDirty = false;
    this.glowTransformsDirty = false;
    this.disposeGlowBatches();
    if (this._editorView) return;
    const groups = new Map<string, { color: number; glow: number; ids: string[] }>();
    for (const inst of this.entities.values()) {
      if (inst.hidden || inst.disabled || inst.broken) continue;
      const key = this.glowBoxKey(inst.def);
      if (!key) continue;
      let g = groups.get(key);
      if (!g) {
        const def = inst.def as BoxDef;
        g = { color: colorNumber(def.color), glow: def.glow ?? 1, ids: [] };
        groups.set(key, g);
      }
      g.ids.push(inst.def.id);
    }
    for (const [key, g] of groups) {
      const mesh = new THREE.InstancedMesh(GLOW_BOX_GEO, sharedGlowSurface(), g.ids.length);
      setGlow(mesh, g.color, g.glow);
      mesh.name = `glow-box-batch:${key}`;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.root.add(mesh);
      this.glowBatches.push({ key, color: g.color, glow: g.glow, mesh, ids: g.ids });
      for (const id of g.ids) this.glowBatchIds.add(id);
    }
    this.syncGlowBatchVisibility();
    this.updateGlowBatchMatrices(true);
  }

  private updateGlowBatchMatrices(force = false) {
    if (this._editorView) return;
    this.glowTransformsDirty = false;
    for (const b of this.glowBatches) {
      const mesh = b.mesh;
      let changed = force;
      for (let i = 0; i < b.ids.length; i++) {
        const inst = this.entities.get(b.ids[i]);
        if (!inst || inst.def.type !== 'box') continue;
        const def = inst.def;
        _glowPos.copy(inst.object.position);
        _glowQuat.copy(inst.object.quaternion);
        _glowScale.set(def.size[0], def.size[1], def.size[2]);
        _glowMat.compose(_glowPos, _glowQuat, _glowScale);
        mesh.setMatrixAt(i, _glowMat);
        changed = true;
      }
      if (changed) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * (Re)fill water entities if the zone changed since the last fill. Call once per frame: fills need
   * the zone's geometry built first, and edits (moving a wall) change where the water goes.
   */
  refreshWater() {
    if (!this.ready) return;
    if (this.waterDirty) {
      if (this.waterDelay > 0) {
        this.waterDelay--;
        return;
      }
      this.waterDirty = false;
      // Start a fresh fill pass; anything still running for old geometry is dropped and rebuilt.
      this.waterJobs.clear();
      this.waterQueue = [];
      for (const inst of this.entities.values()) {
        if (inst.def.type === 'water' && !inst.hidden && !inst.disabled) this.waterQueue.push(inst.def.id);
      }
    }
    if (!this.waterQueue.length && !this.waterJobs.size) return;
    // Stepped flood fill: a few milliseconds per frame keeps the arena basin fill off the shatter frame.
    const deadline = performance.now() + 2.5;
    while (this.waterQueue.length || this.waterJobs.size) {
      if (!this.waterJobs.size) {
        const id = this.waterQueue.shift()!;
        const inst = this.entities.get(id);
        if (!inst || inst.hidden || inst.disabled || inst.def.type !== 'water') continue;
        this.waterJobs.set(id, fillWaterSteps(this.physics, inst.def));
      }
      for (const [id, job] of this.waterJobs) {
        const inst = this.entities.get(id);
        if (!inst || inst.hidden || inst.disabled || inst.def.type !== 'water') {
          this.waterJobs.delete(id);
          continue;
        }
        const r = job.next();
        if (r.done) {
          this.waterJobs.delete(id);
          this.applyWaterFill(inst, r.value);
        }
        if (performance.now() >= deadline) return;
      }
      if (performance.now() >= deadline) return;
    }
  }

  private applyWaterFill(inst: EntityInstance, fill: WaterFill) {
    const def = inst.def;
    if (def.type !== 'water') return;
    inst.water = fill;
    const old = inst.object.getObjectByName('surface') as THREE.Mesh | undefined;
    if (old) {
      // Never dispose the material (shared: that would release the pipeline for every water mesh). The geometry
      // goes a moment later: freeing its GPU buffers while a frame still in flight draws it is a WebGPU error.
      const oldGeo = old.geometry;
      setTimeout(() => oldGeo.dispose(), 250);
      old.removeFromParent();
    }
    const mesh = setTint(new THREE.Mesh(waterGeometry(fill), sharedWaterMaterial()), fill.leaks ? 0xff3050 : colorNumber(def.color)) as THREE.Mesh;
    mesh.name = 'surface';
    // The geometry is in world space; the group sits at the source point
    mesh.position.set(-def.position[0], -def.position[1], -def.position[2]);
    mesh.renderOrder = 2;
    inst.object.add(mesh);
  }

  /** Water surface height at a point inside any of this zone's water, else null. */
  waterAt(x: number, y: number, z: number, above = 0): number | null {
    for (const inst of this.entities.ofType('water')) {
      if (!inst.water || inst.hidden || inst.disabled) continue; // water switched off by a flag is gone
      const s = waterSurfaceAt(inst.water, x, y, z, above);
      if (s !== null) return s;
    }
    return null;
  }

  /** Water surface height over (x, z) in any of this zone's water, regardless of height, else null. */
  waterTopAt(x: number, z: number): number | null {
    for (const inst of this.entities.ofType('water')) {
      if (!inst.water || inst.hidden || inst.disabled) continue;
      const s = waterTopAt(inst.water, x, z);
      if (s !== null) return s;
    }
    return null;
  }

  /** Destroy a crate: its body goes, it's hidden, and it stays in the zone data (restoreBroken brings it back). */
  breakEntity(id: string) {
    const inst = this.entities.get(id);
    if (!inst || inst.broken || inst.def.type !== 'dynamicBox' || inst.def.fixed) return;
    if (inst.body !== undefined) this.physics.destroyBody(inst.body);
    for (const s of inst.shapes) {
      this.surfaces.delete(s);
      this.shapeOwners.delete(s);
    }
    inst.body = undefined;
    inst.shapes = [];
    inst.broken = true;
    inst.object.visible = false;
    this.rebuildReader();
  }

  /** Switch an entity off (body removed, hidden) or back on (rebuilt). Gates and locked teleporters use this. */
  setDisabled(id: string, off: boolean) {
    const inst = this.entities.get(id);
    if (!inst || inst.hidden || !!inst.disabled === off) return;
    if (!off) {
      this.swap(id, inst.def);
      return;
    }
    this.strip(inst, 'disabled');
  }

  /**
   * Which entities exist (`when` conditions): hides the ones the filter rejects and rebuilds the ones it lets
   * back in. Call again (same or new function) when the flags change. Not an edit: no change events.
   */
  setShown(shown: ((def: Entity) => boolean) | undefined) {
    this.shown = shown;
    for (const inst of [...this.entities.values()]) {
      const want = !shown || shown(inst.def);
      if (want && inst.hidden) this.swap(inst.def.id, inst.def);
      else if (!want && !inst.hidden) {
        this.strip(inst, 'hidden');
        if (inst.def.type === 'surfRamp') this.rebuildBoosts(inst.def.id);
      }
    }
  }

  /** Remove an entity's body and hide it (disabled: by the game; hidden: its condition isn't met). */
  private strip(inst: Omit<EntityInstance, 'key'>, why: 'disabled' | 'hidden') {
    if (inst.body !== undefined) this.physics.destroyBody(inst.body);
    for (const s of inst.shapes) {
      this.surfaces.delete(s);
      this.shapeOwners.delete(s);
    }
    inst.body = undefined;
    inst.shapes = [];
    inst.rampBoost = undefined;
    inst.water = undefined;
    this.waterDirty = true;
    this.waterDelay = 1;
    this.waterJobs.delete(inst.def.id);
    if (this.glowBoxKey(inst.def)) this.glowBatchesDirty = true;
    inst[why] = true;
    inst.object.visible = false;
    this.markUnion(inst);
  }

  /**
   * Slide a door's panels: t = 0 closed, 1 open (panels moved out by half the opening each). The colliders move
   * with them. The value is kept on the object (userData.doorT); a rebuild (edit) goes back to the authored state.
   */
  setDoor(id: string, t: number) {
    const inst = this.entities.get(id);
    if (!inst || inst.def.type !== 'door' || inst.disabled) return;
    this.placeDoor(inst, t);
  }

  private placeDoor(inst: Omit<EntityInstance, 'key'>, t: number) {
    if (inst.def.type !== 'door' || inst.body === undefined) return;
    const [w, h, th] = inst.def.size;
    const slide = Math.min(Math.max(t, 0), 1) * (w / 2);
    for (const s of inst.shapes) {
      this.physics.destroyShape(s);
      this.surfaces.delete(s);
      this.shapeOwners.delete(s);
    }
    inst.shapes = [];
    for (const side of [-1, 1]) {
      const x = side * (w / 4 - DOOR_OVERLAP / 2 + slide);
      inst.object.getObjectByName(side < 0 ? 'panel-l' : 'panel-r')!.position.set(x, h / 2, 0);
      const shape = this.physics.addBox(inst.body, { x: w / 4 + DOOR_OVERLAP / 2, y: h / 2, z: th / 2 }, { friction: 0.6 }, { p: { x, y: h / 2, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } });
      this.surfaces.set(shape, { entityId: inst.def.id, surface: 'default' });
      this.shapeOwners.set(shape, inst.def.id);
      inst.shapes.push(shape);
    }
    inst.object.userData.doorT = t;
  }

  /**
   * Move an entity away from where it's placed by an offset (m, world axes), visuals and collider together (`mover`
   * entities). Kept on the object (userData.moverOffset); a rebuild (edit) goes back to the authored position, so
   * callers re-apply it when the object changes.
   */
  setOffset(id: string, x: number, y: number, z: number) {
    const inst = this.entities.get(id);
    if (!inst) return;
    const o = inst.object.userData.moverOffset as [number, number, number] | undefined;
    if (o ? o[0] === x && o[1] === y && o[2] === z : x === 0 && y === 0 && z === 0) return;
    inst.object.userData.moverOffset = [x, y, z];
    const [px, py, pz] = inst.def.position;
    inst.object.position.set(px + x, py + y, pz + z);
    if (this.glowBatchIds.has(id)) this.glowTransformsDirty = true;
    if (inst.body !== undefined) {
      const q = inst.object.quaternion;
      this.physics.setTransform(inst.body, { x: px + x, y: py + y, z: pz + z }, { x: q.x, y: q.y, z: q.z, w: q.w });
    }
  }

  /** Rebuild broken crates at their authored transforms. */
  restoreBroken() {
    for (const inst of [...this.entities.values()]) if (inst.broken) this.swap(inst.def.id, inst.def);
  }

  /** Put dynamic bodies back at their authored transforms (e.g. when returning to the editor). */
  resetDynamics() {
    for (const inst of [...this.entities.values()]) {
      if (inst.def.type === 'dynamicBox') this.swap(inst.def.id, inst.def);
    }
  }

  private registerShapes(inst: EntityInstance) {
    this.markUnion(inst);
    for (const s of inst.shapes) this.shapeOwners.set(s, inst.def.id);
  }

  private destroyInstance(inst: EntityInstance) {
    this.waterJobs.delete(inst.def.id);
    if (this.glowBoxKey(inst.def)) this.glowBatchesDirty = true;
    if (inst.object instanceof Crusher) this.crushers.delete(inst.object);
    this.markUnion(inst);
    if (inst.body !== undefined) this.physics.destroyBody(inst.body);
    for (const s of inst.shapes) {
      this.surfaces.delete(s);
      this.shapeOwners.delete(s);
    }
    inst.object.removeFromParent();
    inst.object.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Line) o.geometry.dispose();
      if (o.name.startsWith('stream-cubes') && o instanceof THREE.InstancedMesh) o.dispose(); // its instance buffers (material is shared)
    });
  }

  /** Rebuild an existing entity from a new definition, keeping its place in the entity order. */
  private swap(id: string, def: Entity) {
    const old = this.entities.get(id)!;
    this.destroyInstance(old);
    const inst = this.build(def);
    this.registerShapes(inst);
    if (this.shown && !this.shown(def)) this.strip(inst, 'hidden');
    this.entities.set(id, inst); // existing key: Map keeps its position
    this.root.add(inst.object);
    if (this.glowBoxKey(def)) {
      this.glowBatchesDirty = true;
      if (!this._editorView) inst.object.visible = false;
    }
    if (def.type === 'dynamicBox' || old.def.type === 'dynamicBox') this.rebuildReader();
    if (def.type === 'surfRamp') this.rebuildBoosts(id);
    if (def.type === 'fogVolume' || old.def.type === 'fogVolume') this.syncOccluders();
    this.waterDirty = true; // a water entity shown again (flags) needs its fill, and new geometry changes where water goes
    this.waterDelay = 1;
  }

  /** True if any built/pending entity is an occlude-only fog volume. */
  private hasOccludeFog() {
    for (const inst of this.entities.values()) {
      const d = inst.def;
      if (d.type === 'fogVolume' && d.occludeOnly) return true;
    }
    for (const d of this.pending) if (d.type === 'fogVolume' && d.occludeOnly) return true;
    return false;
  }

  /** Hologram dynamicBox cubes write no depth; add/remove depth-only proxies when the zone's occlude-only fog changes. */
  private syncOccluders() {
    const want = this.hasOccludeFog();
    if (want === this.occludeFog) return;
    this.occludeFog = want;
    for (const inst of this.entities.values()) {
      if (inst.def.type !== 'dynamicBox' || inst.def.style !== 'hologram') continue;
      const existing = inst.object.getObjectByName('occluder-depth');
      if (want && !existing) this.addOccluderDepth(inst.object as THREE.Mesh);
      else if (!want && existing) inst.object.remove(existing);
    }
  }

  /**
   * Invisible depth-only child for transparent cubes: occlude-only fog volumes read the viewport depth copy at
   * renderOrder 3, and this proxy stamps the cube's depth at renderOrder 2 without changing the cube's color look.
   */
  private addOccluderDepth(mesh: THREE.Mesh) {
    const proxy = new THREE.Mesh(mesh.geometry, sharedOccluderDepthMaterial());
    proxy.name = 'occluder-depth';
    proxy.renderOrder = 2;
    proxy.frustumCulled = mesh.frustumCulled;
    proxy.raycast = () => {};
    proxy.userData.occluderDepth = true;
    mesh.add(proxy);
    return proxy;
  }

  /** Rebuild the ramp boosts attached to ramp `rampId` (it was built, changed, shown, hidden or removed). */
  private rebuildBoosts(rampId: string) {
    for (const inst of [...this.entities.values()]) {
      if (inst.def.type !== 'rampBoost' || inst.def.ramp !== rampId) continue;
      if (inst.hidden || inst.disabled) continue;
      this.swap(inst.def.id, inst.def);
    }
  }

  /** Pose scenery on the simulation clock and copy dynamic bodies to their meshes before drawing. */
  syncDynamics(seconds = 0) {
    for (const crusher of this.crushers) crusher.pose(seconds);
    if (!this.reader) return;
    const xf = this.reader.read();
    this.dynamicIds.forEach((id, i) => {
      const o = this.entities.get(id)!.object;
      o.position.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
      o.quaternion.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
    });
  }

  dispose() {
    // Unloading isn't an edit: listeners (editor dirty tracking) must not see the removals
    this.listeners.clear();
    for (const id of [...this.entities.keys()]) this.remove(id);
    this.rails?.geometry.dispose();
    this.rails = undefined;
    this.reader?.dispose();
    this.waterJobs.clear();
    this.waterQueue = [];
    this.disposeGlowBatches();
    this.root.removeFromParent();
  }

  // ---------------------------------------------------------------------------------------------

  private updatePatrolLinks() {
    if (this.patrolLinks) {
      this.patrolLinks.removeFromParent();
      this.patrolLinks.geometry.dispose();
      this.patrolLinks = undefined;
    }
    this.patrolIds.clear();
    const pts: number[] = [];
    const link = (from: Entity, to: string, types: readonly string[] = ['waypoint', 'patrolVolume']) => {
      const target = to ? this.entities.get(to)?.def : undefined;
      if (!target || !types.includes(target.type)) return;
      pts.push(...from.position, ...target.position);
      this.patrolIds.add(from.id).add(to);
    };
    for (const { def } of this.entities.values()) {
      if (def.type === 'waypoint') link(def, def.next);
      else if (def.type === 'enemySpawn' || def.type === 'enemy' || def.type === 'boss') link(def, def.patrol);
      else if (def.type === 'checkpoint') link(def, def.spawn, ['checkpointSpawn', 'spawn']);
    }
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = cachedMat('patrolLink', () => new THREE.LineDashedMaterial({ color: PATROL_COLOR, dashSize: 0.6, gapSize: 0.4, toneMapped: false }));
    this.patrolLinks = new THREE.LineSegments(geo, mat);
    this.patrolLinks.computeLineDistances();
    this.patrolLinks.userData.editorOnly = true;
    this.patrolLinks.visible = this._editorView;
    this.root.add(this.patrolLinks);
  }

  private rebuildReader() {
    this.reader?.dispose();
    this.dynamicIds = [...this.entities.values()].filter((e) => e.def.type === 'dynamicBox' && !e.def.fixed && e.body !== undefined).map((e) => e.def.id);
    this.reader = this.dynamicIds.length
      ? this.physics.createTransformReader(this.dynamicIds.map((id) => this.entities.get(id)!.body!))
      : undefined;
  }

  private material(color: number, skate = false) {
    return sharedNeonSurface({ skate, plain: this.zoneMeta.grid === false }); // color: setTint in withEdges
  }

  /** Neon mesh color (shared materials read it per object) plus glowing edges in the same color. */
  private withEdges(mesh: THREE.Mesh, color: number) {
    setTint(mesh, color);
    mesh.add(edgeLines(mesh.geometry, color));
    return mesh;
  }

  private build(def: Entity): EntityInstance {
    return { key: `${this.id}/${def.id}`, ...this.buildParts(def) };
  }

  private buildParts(def: Entity): Omit<EntityInstance, 'key'> {
    const p = new THREE.Vector3(...def.position);
    const q = eulerQuat(def.rotation);
    const pq = { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } };
    const place = (o: THREE.Object3D) => {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.name = def.id;
      o.userData.entityId = def.id;
      return o;
    };

    switch (def.type) {
      case 'crusher': {
        const crusher = new Crusher(def.width, def.phase, def.powered);
        this.crushers.add(crusher);
        return { def, object: place(crusher), shapes: [] };
      }
      case 'box': {
        const color = colorNumber(def.color);
        const room = hollowInner(def);
        const geo = room ? hollowGeometry(def.size, room) : def.hologram && def.hologramTopOnly ? boxTopFaceGeometry(def.size) : new THREE.BoxGeometry(...def.size);
        const skate = def.surface === 'skate' && def.glow === 0;
        if (skate && !room) boxFlow(geo as THREE.BoxGeometry, def.size, def.flow === 'reverse');
        const shell = def.invisible ? this.invisibleOutline(geo, color) : def.fence ? fenceBox(def)
          : this.id === 'hub' && !room ? hubShell(def, geo as THREE.BoxGeometry) : undefined;
        const mesh = shell ?? (def.facade
          ? facadeMesh(geo as THREE.BoxGeometry, color, def.id, def.glasslessRows)
          : def.hologram
          ? (setGlow(new THREE.Mesh(geo, sharedHologramSurface()), color, def.glow || 1) as THREE.Mesh)
          : def.glow > 0
          ? (setGlow(new THREE.Mesh(geo, sharedGlowSurface()), color, def.glow) as THREE.Mesh)
          : this.withEdges(new THREE.Mesh(geo, this.material(color, skate)), color));
        this.hideInGame(mesh, def.invisible);
        if (def.hologram && !shell && !def.facade) {
          mesh.renderOrder = 1; // after glass ramps (sharedHologramSurface)
          mesh.add(hologramDepthCopy());
        }
        if (!def.solid) return { def, object: place(mesh), shapes: [] };
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const slabs = room ? hollowSlabs(def.size, room) : [{ center: [0, 0, 0], size: def.size }];
        const shapes = slabs.map(({ center, size }) => {
          const shape = this.physics.addBox(
            body,
            { x: size[0] / 2, y: size[1] / 2, z: size[2] / 2 },
            { friction: def.surface === 'skate' ? 0 : 0.6 },
            { p: { x: center[0], y: center[1], z: center[2] }, q: { x: 0, y: 0, z: 0, w: 1 } },
          );
          this.surfaces.set(shape, { entityId: def.id, surface: def.surface });
          return shape;
        });
        return { def, object: place(mesh), body, shapes };
      }
      case 'bowlShell': {
        const { group, vertices, indices } = buildBowl(def);
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addMesh(body, vertices, indices, { friction: 0.6 });
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(group), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'cylinder': {
        const color = colorNumber(def.color);
        const g = cylinderGeometry(def.radius, def.innerRadius, def.height, def.arc, def.segments, def.glass, def.topRadius, def.anchor);
        const shell = def.invisible ? this.invisibleOutline(g.render, color) : this.id === 'hub' ? hubCylinder(def, g.render) : undefined;
        const mesh = shell ?? (def.beam
          ? (setGlow(new THREE.Mesh(g.render, sharedBeamShellSurface()), color, def.glow || 1) as THREE.Mesh)
          : def.glass
          ? this.withEdges(new THREE.Mesh(g.render, sharedGlassSurface({ texture: 'clear' })), color)
          : def.glow > 0
          ? (setGlow(new THREE.Mesh(g.render, sharedGlowSurface()), color, def.glow) as THREE.Mesh)
          : this.withEdges(new THREE.Mesh(g.render, this.material(color)), color));
        this.hideInGame(mesh, def.invisible);
        if (!def.solid) return { def, object: place(mesh), shapes: [] };
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addMesh(body, g.vertices, g.indices, { friction: 0.6 });
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(mesh), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'prism': {
        const color = colorNumber(def.color);
        const g = prismGeometry(def.points, def.topPoints, def.height);
        const shell = def.invisible ? this.invisibleOutline(g.render, color) : this.id === 'hub' ? hubCylinder(def, g.render) : undefined;
        const mesh = shell ?? (def.glow > 0
          ? (setGlow(new THREE.Mesh(g.render, sharedGlowSurface()), color, def.glow) as THREE.Mesh)
          : this.withEdges(new THREE.Mesh(g.render, this.material(color)), color));
        this.hideInGame(mesh, def.invisible);
        if (!def.solid) return { def, object: place(mesh), shapes: [] };
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addMesh(body, g.vertices, g.indices, { friction: 0.6 });
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(mesh), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'surfRamp': {
        const color = colorNumber(def.color);
        const [params, buildOpts] = rampBuild(def);
        const g = geometryPrebuild.takeRamp(params, buildOpts) ?? buildSurfRamp(params, buildOpts);
        const skate = def.surface === 'skate';
        let mesh: THREE.Mesh;
        if (def.shader === 'glass') {
          // Glass body (see render/glass.ts) with glowing rails along its edges; edge lines outline the end caps
          mesh = this.withEdges(new THREE.Mesh(g.render, sharedGlassSurface({ skate, texture: def.texture })), color);
          mesh.userData.glassDrift = def.drift;
          const rails = setGlow(new THREE.Mesh(g.rails, sharedGlowSurface()), color, RAIL_GLOW);
          rails.raycast = () => {};
          mesh.add(rails);
        } else if (def.shader === 'stream') {
          // Frozen data stream: the ridge lines are drawn by the body's shader (on the surface, so a twisted star
          // shows no cage of wires through its core); data cubes float inside it.
          g.rails.dispose();
          mesh = new THREE.Mesh(g.render, sharedStreamSurface({ skate }));
          mesh.userData.glassDrift = def.drift;
          mesh.userData.glassTip = def.tipFade;
          setTint(mesh, color);
          addStreamDepth(mesh);
          const cubes = buildStreamCubes(g.samples, profilePoints({ ...def, reverseFlow: false }), def.cubes, `${this.id}/${def.id}`, color, def.tipFade);
          if (cubes) mesh.add(cubes);
        } else {
          g.rails.dispose();
          const material = def.neonTexture === 'edge' ? sharedNeonSurface({ skate, edgeGlow: true }) : this.material(color, skate);
          mesh = this.withEdges(new THREE.Mesh(g.render, material), color);
        }
        if (!def.solid) return { def, object: place(mesh), shapes: [] };
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.addMeshShape(body, g, { friction: 0 });
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: def.surface, surfRamp: true, alwaysSurf: def.profile === 'star' || def.profile === 'flat', glass: def.shader === 'glass' });
        return { def, object: place(mesh), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'sun': {
        // No collider: the game burns a player who passes through it (pads.ts)
        const mesh = setSun(new THREE.Mesh(new THREE.CircleGeometry(def.radius, 96), sunMaterial()), {
          top: colorNumber(def.top),
          bottom: colorNumber(def.bottom),
          glow: def.glow,
          stripes: def.stripes,
        });
        return { def, object: place(mesh), shapes: [] };
      }
      case 'terrain': {
        const color = colorNumber(def.color);
        const g = geometryPrebuild.takeTerrain(def) ?? buildTerrain(def);
        const mesh = new THREE.Mesh(g.render, sharedNeonSurface({ plain: true, matte: true }));
        setTint(mesh, color);
        mesh.add(terrainLines(g.lines, def.lineWidth, color));
        if (def.lake) {
          // Under the whole footprint: the terrain hides it except down the chasms
          const sc = def.scale;
          const lake = setGlow(new THREE.Mesh(new THREE.PlaneGeometry(def.width * sc, def.length * sc).rotateX(-Math.PI / 2), sharedGlowSurface()), colorNumber(def.lakeColor), def.lakeGlow) as THREE.Mesh;
          lake.name = 'terrain-lake';
          lake.position.y = def.lakeLevel * sc;
          mesh.add(lake);
          // Below the surface the ravine is closed: the lake's underside (facing down) and, in a bottomless chasm, a
          // floor at the bottom of the walls. Both in the sky's low-haze color, like the hazed walls at any lake level.
          const closed = (y: number, down: boolean) => {
            const m = new THREE.Mesh(new THREE.PlaneGeometry(def.width * sc, def.length * sc).rotateX(down ? Math.PI / 2 : -Math.PI / 2), hazeSurface());
            m.position.y = y;
            mesh.add(m);
          };
          closed(def.lakeLevel * sc - 0.01, true);
          if (!def.chasmFloor && def.chasmDepth > -def.lakeLevel) closed(-def.chasmDepth * sc, false);
          // The chasms run out of the terrain's edges: seal the four sides between the lake and the chasm bottom
          // (facing in; elsewhere the terrain and its skirts hide them)
          const top = def.lakeLevel * sc;
          const bottom = -def.chasmDepth * sc;
          if (top > bottom) {
            const w = def.width * sc;
            const l = def.length * sc;
            for (const [len, x, z, yaw] of [
              [w, 0, -l / 2, 0],
              [w, 0, l / 2, Math.PI],
              [l, -w / 2, 0, Math.PI / 2],
              [l, w / 2, 0, -Math.PI / 2],
            ] as const) {
              const side = new THREE.Mesh(new THREE.PlaneGeometry(len, top - bottom), hazeSurface());
              side.position.set(x, (top + bottom) / 2, z);
              side.rotation.y = yaw;
              mesh.add(side);
            }
          }
        }
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.addMeshShape(body, g, { friction: 0.6 });
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(mesh), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'portal': {
        // The view mesh (a flat panel in the portal's plane; PortalRenderer gives it depth behind the plane while the
        // camera is right at it) is shown and textured by PortalRenderer each frame; the editor sees its outline and an
        // arrow along -Z: going through a portal the way its arrow points, you come out of its partner the way the
        // partner's arrow points (and against one, against the other).
        const [w, h] = def.size;
        const group = new THREE.Group();
        const view = new THREE.Mesh(new THREE.PlaneGeometry(w, h), sharedGlowSurface());
        view.name = 'portal-view';
        view.userData.portalView = true;
        view.visible = false;
        view.frustumCulled = false;
        group.add(view);
        const outline = new THREE.Group();
        outline.userData.editorOnly = true;
        outline.visible = this._editorView;
        // 50% opacity panel fill so the opening reads at a glance, with a thick, bright perimeter around it.
        const panel = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          cachedMat('portalPanel', () => new THREE.MeshBasicMaterial({ color: PORTAL_COLOR, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
        );
        panel.renderOrder = 1;
        const perimeter = new LineSegments2(
          new LineSegmentsGeometry().setPositions([
            -w / 2, -h / 2, 0, w / 2, -h / 2, 0,
            w / 2, -h / 2, 0, w / 2, h / 2, 0,
            w / 2, h / 2, 0, -w / 2, h / 2, 0,
            -w / 2, h / 2, 0, -w / 2, -h / 2, 0,
          ]),
          fatLineMaterial(5),
        );
        setTint(perimeter, PORTAL_COLOR).userData.tint.multiplyScalar(1.4);
        perimeter.renderOrder = 2;
        perimeter.raycast = () => {};
        // Arrow: a shaft through the panel (starting behind it) with a four-line head at the tip
        const len = Math.max(Math.min(w, h) * 0.6, 1.5);
        const head = len * 0.25;
        const tip = -len;
        const arrow = new LineSegments2(
          new LineSegmentsGeometry().setPositions([
            0, 0, len * 0.4, 0, 0, tip,
            0, 0, tip, head, 0, tip + head * 1.5,
            0, 0, tip, -head, 0, tip + head * 1.5,
            0, 0, tip, 0, head, tip + head * 1.5,
            0, 0, tip, 0, -head, tip + head * 1.5,
          ]),
          fatLineMaterial(3),
        );
        setTint(arrow, PORTAL_COLOR).userData.tint.multiplyScalar(1.4);
        arrow.renderOrder = 2;
        arrow.raycast = () => {};
        outline.add(panel, perimeter, arrow);
        group.add(outline);
        return { def, object: place(group), shapes: [] };
      }
      case 'jumpPad': {
        const color = colorNumber(def.color);
        // Launch velocity drives the pad's arrow direction and count; the same arc gives the editor's dotted line.
        const v = jumpPadLaunch(def, p, this.gravity);
        const group = buildJumpPadVisual({ mode: def.mode, radius: def.radius, color, launch: v, rotation: q, editorView: this._editorView });
        // Trajectory preview (editor only; world space → local, since the group is placed at the pad)
        const pts: THREE.Vector3[] = [];
        const tEnd = (2 * v.y) / this.gravity + 2;
        // Target mode ends at the target's height; the others a little below the pad
        const endY = def.mode === 'target' ? def.target[1] - 0.5 : p.y - 3;
        for (let t = 0; t <= tEnd; t += 0.05) {
          const w = new THREE.Vector3(p.x + v.x * t, p.y + v.y * t - 0.5 * this.gravity * t * t, p.z + v.z * t);
          const falling = v.y - this.gravity * t < 0;
          if (falling && w.y < endY) break;
          pts.push(w.sub(p).applyQuaternion(q.clone().invert()));
        }
        const arc = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cachedMat(`padArc:${color}`, () => new THREE.LineDashedMaterial({ color, dashSize: 0.5, gapSize: 0.4 })));
        arc.computeLineDistances();
        arc.userData.editorOnly = true;
        arc.visible = this._editorView;
        group.add(arc);
        return { def, object: place(group), shapes: [] };
      }
      case 'accelZone': {
        const color = colorNumber(def.color);
        const [w, h, l] = def.size;
        const group = new THREE.Group();
        const box = new THREE.BoxGeometry(w, h, l);
        const volume = new THREE.Mesh(
          box,
          cachedMat(`accel:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
        );
        volume.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), cachedMat(`accelLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false }))));
        group.add(volume);
        // Chevrons on the floor and mid-height planes, pointing along local -Z (the boost direction)
        const chevronMat = cachedMat(`accelLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false }));
        const rows = Math.max(2, Math.round(l / 3));
        for (const y of [-h / 2 + 0.05, 0]) {
          for (let i = 0; i < rows; i++) {
            const z = l / 2 - (l / rows) * (i + 0.5);
            const pts = [new THREE.Vector3(-w * 0.3, y, z + 0.5), new THREE.Vector3(0, y, z - 0.5), new THREE.Vector3(w * 0.3, y, z + 0.5)];
            group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), chevronMat));
          }
        }
        return { def, object: place(group), shapes: [] };
      }
      case 'rampBoost': {
        // Built on its ramp, in the ramp's frame (the boost's own position/rotation aren't used). No ramp (yet: it may
        // be built later, which rebuilds this) = nothing.
        const ramp = this.entities.get(def.ramp);
        const group = new THREE.Group();
        group.name = def.id;
        group.userData.entityId = def.id;
        if (!ramp || ramp.def.type !== 'surfRamp' || ramp.hidden) return { def, object: group, shapes: [] };
        const rp = new THREE.Vector3(...ramp.def.position);
        const rq = eulerQuat(ramp.def.rotation);
        group.position.copy(rp);
        group.quaternion.copy(rq);
        const b = buildRampBoost(ramp.def, def, new THREE.Matrix4().compose(rp, rq, new THREE.Vector3(1, 1, 1)));
        const color = colorNumber(def.color);
        const strip = setGlow(new THREE.Mesh(b.strip, sharedBoostSurface()), color, 2) as THREE.Mesh;
        strip.renderOrder = 2; // after the (transparent) glass ramp under it
        const outline = new THREE.LineSegments(b.outline, sharedEdgeMaterial());
        setTint(outline, color);
        outline.userData.editorOnly = true;
        outline.visible = this._editorView;
        outline.raycast = () => {};
        group.add(strip, outline);
        return { def, object: group, shapes: [], rampBoost: b.volume };
      }
      case 'checkpointSpawn': {
        // Editor-only: a green ring with an arrow along the facing (local -Z)
        const color = CHECKPOINT_COLOR;
        const group = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.6, 32).rotateX(-Math.PI / 2), cachedMat('cpRing', () => new THREE.MeshBasicMaterial({ color, toneMapped: false })));
        ring.position.y = 0.02;
        const arrow = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([v3(0, 0.03, 0), v3(0, 0.03, -1.4), v3(-0.3, 0.03, -1.05), v3(0, 0.03, -1.4), v3(0.3, 0.03, -1.05)]),
          cachedMat(`cpLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false })),
        );
        group.add(ring, arrow);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'checkpoint':
      case 'flagTrigger': {
        // Editor-only: the trigger volume (green checkpoint, amber story checkpoint, blue flag trigger).
        // Flag triggers can be boxes or vertical cylinders (diameter = size[0], height = size[1]).
        const color = def.type === 'checkpoint' ? (def.story ? STORY_CHECKPOINT_COLOR : CHECKPOINT_COLOR) : FLAG_TRIGGER_COLOR;
        const [w, h, l] = def.size;
        const cylinder = def.type === 'flagTrigger' && def.shape === 'cylinder';
        const box = cylinder ? new THREE.CylinderGeometry(w / 2, w / 2, h, 64, 1, false) : new THREE.BoxGeometry(w, h, l);
        const group = new THREE.Group();
        const volume = new THREE.Mesh(box, cachedMat(`cpVolume:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })));
        volume.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), cachedMat(`cpLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false }))));
        group.add(volume);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'mover': {
        // Editor-only: a diamond at its position and its path (world axes, so the group isn't rotated)
        const path = new MoverPath(def);
        const group = new THREE.Group();
        const line = cachedMat('moverLine', () => new THREE.LineBasicMaterial({ color: MOVER_COLOR, toneMapped: false }));
        const pts = path.points.map((p) => new THREE.Vector3(...p));
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), line));
        const diamond = new THREE.OctahedronGeometry(0.6);
        const mark = cachedMat('moverMark', () => new THREE.MeshBasicMaterial({ color: MOVER_COLOR, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false }));
        group.add(new THREE.Mesh(diamond, mark));
        for (const p of pts.slice(1)) {
          const stop = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.35)), line);
          stop.position.copy(p);
          group.add(stop);
        }
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        place(group).quaternion.identity();
        return { def, object: group, shapes: [] };
      }
      case 'spawn': {
        const group = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.6, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        ring.position.y = 0.02;
        group.add(ring);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'killPlane': {
        const color = colorNumber(def.color);
        const [w, l] = def.size;
        const group = new THREE.Group();
        const plane = new THREE.Mesh(
          new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
        );
        group.add(plane);
        // Outline + a coarse grid so it reads as a surface from far away
        const lines: number[] = [];
        const step = Math.max(w, l) / 20;
        for (let x = -w / 2; x <= w / 2 + 1e-6; x += step) lines.push(x, 0, -l / 2, x, 0, l / 2);
        for (let z = -l / 2; z <= l / 2 + 1e-6; z += step) lines.push(-w / 2, 0, z, w / 2, 0, z);
        const grid = new THREE.BufferGeometry();
        grid.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
        group.add(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5, toneMapped: false })));
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'dummy': {
        const color = colorNumber(def.color);
        const group = new THREE.Group();
        const geo = new THREE.CapsuleGeometry(0.4, 1.0, 6, 12);
        // Shared per color; the hit flash is per object (userData.flash)
        const body = new THREE.Mesh(geo, cachedMat(`dummy:${color}`, () => toonMaterial({ color, rim: 0xfff0d0, rimStrength: 0.6 })));
        body.position.y = 0.9;
        body.name = 'body';
        body.add(outlineMesh(geo, 0.035));
        group.add(body);
        // Same capsule as the player, so hit/splash numbers match what a player would take
        const phys = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addCapsule(phys, { c1: { x: 0, y: 0.4, z: 0 }, c2: { x: 0, y: 1.4, z: 0 }, radius: 0.4 });
        return { def, object: place(group), body: phys, shapes: [shape] };
      }
      case 'pickup':
        return { def, object: place(pickupVisual(def.item)), shapes: [] };
      case 'boss': {
        const collector = def.boss === 'garbageCollector';
        const radius = collector ? 48 : 4;
        const group = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 0.98, radius, 96).rotateX(-Math.PI / 2),
          cachedMat('bossRing', () => new THREE.MeshBasicMaterial({ color: 0x44ff88, toneMapped: false, transparent: true, opacity: 0.6 })));
        ring.position.y = 0.05;
        const pick = new THREE.Mesh(new THREE.CylinderGeometry(collector ? 0.3 : 3, collector ? 0.3 : 3, 6, 12),
          collector ? cachedMat('bossPylon', () => new THREE.MeshBasicMaterial({ color: 0x44ff88, toneMapped: false }))
            : cachedMat('bossPick', () => new THREE.MeshBasicMaterial({ visible: false })));
        pick.position.y = 3;
        group.add(ring, pick);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'enemyWave': {
        // Editor-only marker: the activation ring, a pylon and one marker per wave around its base
        const color = 0xff9a2a;
        const group = new THREE.Group();
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(Math.max(0.1, def.activation - 0.15), def.activation, 96).rotateX(-Math.PI / 2),
          cachedMat('waveRing', () => new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true, opacity: 0.55, depthWrite: false })),
        );
        ring.position.y = 0.04;
        const pylon = new THREE.Mesh(
          new THREE.CylinderGeometry(0.35, 0.55, 2.6, 6).translate(0, 1.3, 0),
          cachedMat('wavePylon', () => new THREE.MeshBasicMaterial({ color, toneMapped: false })),
        );
        group.add(ring, pylon);
        const bars = Math.min(def.waves, 12);
        for (let i = 0; i < bars; i++) {
          const a = (i / bars) * Math.PI * 2;
          const bar = new THREE.Mesh(
            new THREE.BoxGeometry(0.55, 0.18, 0.18),
            cachedMat('waveBar', () => new THREE.MeshBasicMaterial({ color, toneMapped: false })),
          );
          bar.position.set(Math.cos(a) * 1.05, 2.5 + (i % 2) * 0.28, Math.sin(a) * 1.05);
          bar.rotation.y = -a;
          group.add(bar);
        }
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'enemySpawn': {
        // Editor-only marker: a ring the size of the spawn radius and a cone in the enemy's color
        const color = def.enemy === 'drone' ? 0x33ccff : def.enemy === 'crawler' ? 0xff3355 : 0xff2020;
        const group = new THREE.Group();
        const r = Math.max(def.radius, 0.5);
        const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.08, r, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true, opacity: 0.7 }));
        ring.position.y = 0.05;
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.2, 4).rotateX(Math.PI), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
        cone.position.y = 1.2;
        group.add(ring, cone);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'enemy': {
        // Editor-only marker for a placed enemy (the enemy itself is drawn by the game's EnemySystem): a ground ring,
        // a facing arrow (-Z) and an invisible capsule so it can be clicked
        const group = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 0.95, 32).rotateX(-Math.PI / 2), cachedMat('enemyRing', () => new THREE.MeshBasicMaterial({ color: 0xff3355, toneMapped: false, transparent: true, opacity: 0.8, depthWrite: false })));
        ring.position.y = 0.05;
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.6, 4).rotateX(-Math.PI / 2), cachedMat('enemyArrow', () => new THREE.MeshBasicMaterial({ color: 0xff3355, toneMapped: false })));
        arrow.position.set(0, 0.1, -1.25);
        const pick = new THREE.Mesh(new THREE.CapsuleGeometry(0.8, 1, 4, 8), cachedMat('enemyPick', () => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })));
        pick.position.y = def.enemy === 'drone' || def.enemy === 'crimson' ? 0 : 1.2;
        group.add(ring, arrow, pick);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'waypoint': {
        // Editor-only: patrol points are a small amber diamond (links to `next` are drawn by updatePatrolLinks);
        // navigation hint waypoints (label/objective set) are a larger diamond with a ring in their hint color.
        const group = new THREE.Group();
        if (def.label.trim() || def.objective.trim()) {
          const color = colorNumber(def.color ?? 0x62f7ff);
          const mat = cachedMat(`waypointHint:${color}`, () => new THREE.MeshBasicMaterial({ color, toneMapped: false }));
          group.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), mat));
          group.add(new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.055, 6, 24).rotateX(Math.PI / 2), mat));
        } else {
          group.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), cachedMat('waypoint', () => new THREE.MeshBasicMaterial({ color: PATROL_COLOR, toneMapped: false }))));
        }
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'patrolVolume': {
        const [w, h, l] = def.size;
        const box = new THREE.BoxGeometry(w, h, l);
        const group = new THREE.Group();
        const volume = new THREE.Mesh(box, cachedMat('patrolVol', () => new THREE.MeshBasicMaterial({ color: PATROL_COLOR, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })));
        volume.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), cachedMat('patrolLine', () => new THREE.LineBasicMaterial({ color: PATROL_COLOR, toneMapped: false }))));
        group.add(volume);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'fogVolume': {
        // Raymarched glowing cloud (render/fogVolume.ts) in a box drawn by its back faces; no collider. Not pickable
        // by its volume (it would swallow clicks on what's inside it): the editor-only outline selects it.
        const box = new THREE.BoxGeometry(...def.size);
        const group = new THREE.Group();
        const fog = setFogVolume(new THREE.Mesh(box, sharedFogVolumeMaterial(def.occludeOnly)), def) as THREE.Mesh;
        fog.raycast = () => {};
        fog.frustumCulled = true;
        // Normal fog draws before glass ramps, always: both are transparent, so by distance alone they swapped order
        // as the camera moved. Occlude-only fog (dark clouds inside a skybox) draws after streams (renderOrder 0) so
        // it sees their depth and veils them, while its own depth mask keeps it off the sky/background.
        fog.renderOrder = def.occludeOnly ? 3 : -2;
        group.add(fog);
        const color = colorNumber(def.color);
        const outline = new THREE.LineSegments(new THREE.EdgesGeometry(box), cachedMat(`fogLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false })));
        outline.userData.editorOnly = true;
        outline.visible = this._editorView;
        group.add(outline);
        return { def, object: place(group), shapes: [] };
      }
      case 'dialogueTrigger': {
        // Editor-only: the trigger volume (violet = conversation, gold = bark)
        const color = def.mode === 'bark' ? 0xffc040 : 0xb070ff;
        const [w, h, l] = def.size;
        const box = new THREE.BoxGeometry(w, h, l);
        const group = new THREE.Group();
        const volume = new THREE.Mesh(box, cachedMat(`dlg:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })));
        volume.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), cachedMat(`dlgLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false }))));
        group.add(volume);
        group.userData.editorOnly = true;
        group.visible = this._editorView;
        return { def, object: place(group), shapes: [] };
      }
      case 'door': {
        // Two panels (neon) on one static body; setDoor() slides them and their colliders
        const color = colorNumber(def.color);
        const [w, h, th] = def.size;
        const group = new THREE.Group();
        for (const side of [-1, 1]) {
          const panel = this.withEdges(new THREE.Mesh(new THREE.BoxGeometry(w / 2 + DOOR_OVERLAP, h, th), this.material(color)), color);
          panel.name = side < 0 ? 'panel-l' : 'panel-r';
          group.add(panel);
        }
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const inst = { def, object: place(group), body, shapes: [] as number[] };
        this.placeDoor(inst, def.open ? 1 : 0);
        return inst;
      }
      case 'switch': {
        if (def.style === 'pedestal') {
          // Floor-standing firing pedestal: solid base/column/head block, lit fire button on its front (-Z).
          const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
          const shape = this.physics.addBox(body, { x: 0.95, y: 0.78, z: 0.95 }, { friction: 0.6 }, { p: { x: 0, y: 0.78, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } });
          if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
          return { def, object: place(buildPedestalSwitchVisual(def)), body, shapes: shape >= 0 ? [shape] : [] };
        }
        // Wall plate with a lit button on its front (local -Z); the game tints the button by the door's state
        const color = colorNumber(def.color);
        const group = new THREE.Group();
        const plate = this.withEdges(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 0.08), this.material(color)), color);
        const button = setGlow(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.05), sharedGlowSurface()), colorNumber(def.closedColor ?? 0xff0a06), 3) as THREE.Mesh;
        button.name = 'button';
        button.position.set(0, 0.06, -0.06);
        group.add(plate, button);
        return { def, object: place(group), shapes: [] };
      }
      case 'terminal': {
        // Solid lectern console: one static box covering the plinth, pedestal and sloped head.
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addBox(
          body,
          { x: 1.15, y: 0.87, z: 0.52 },
          { friction: 0.6 },
          { p: { x: 0, y: 0.87, z: 0.02 }, q: { x: 0, y: 0, z: 0, w: 1 } },
        );
        if (shape >= 0) this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(buildTerminalVisual(def)), body, shapes: shape >= 0 ? [shape] : [] };
      }
      case 'serviceBay':
        return { def, object: place(buildServiceBayVisual(def)), shapes: [] };
      case 'weaponDisplay':
        return { def, object: place(buildWeaponMountVisual(def)), shapes: [] };
      case 'model': {
        // Streamed set piece: the game's ModelProps attaches the model to this group once it loads. Until then (and
        // in the editor) its bounds outline stands in, which also gives the zone its size before the model streams.
        const [x, y, z] = MODEL_PROP_SIZE[def.model].map((n) => n * def.scale);
        const group = new THREE.Group();
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z)),
          cachedMat('modelPropLine', () => new THREE.LineBasicMaterial({ color: 0xffb428, toneMapped: false })),
        );
        outline.userData.editorOnly = true;
        outline.visible = this._editorView;
        group.add(outline);
        if (!def.collider) return { def, object: place(group), shapes: [] };
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shapes: number[] = [];
        const k = def.scale;
        for (const [x1, y1, z1, x2, y2, z2, r] of MODEL_PROP_COLLIDERS[def.model]) {
          const shape = this.physics.addCapsule(body, { c1: { x: x1 * k, y: y1 * k, z: z1 * k }, c2: { x: x2 * k, y: y2 * k, z: z2 * k }, radius: r * k }, { friction: 0 });
          if (shape < 0) continue;
          this.surfaces.set(shape, { entityId: def.id, surface: 'default', alwaysSurf: true });
          shapes.push(shape);
        }
        return { def, object: place(group), body, shapes };
      }
      case 'gate': {
        // Energy barrier: translucent slab, glowing edges, horizontal bars
        const color = colorNumber(def.color);
        const [w, h, l] = def.size;
        const box = new THREE.BoxGeometry(w, h, l);
        const group = new THREE.Group();
        const lineMat = cachedMat(`accelLine:${color}`, () => new THREE.LineBasicMaterial({ color, toneMapped: false }));
        const slab = new THREE.Mesh(box, cachedMat(`gate:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })));
        slab.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), lineMat));
        const bars: number[] = [];
        const rows = Math.max(2, Math.round(h / 1));
        for (let i = 1; i < rows; i++) {
          const y = -h / 2 + (h / rows) * i;
          for (const z of [-l / 2, l / 2]) bars.push(-w / 2, y, z, w / 2, y, z);
        }
        const barGeo = new THREE.BufferGeometry();
        barGeo.setAttribute('position', new THREE.Float32BufferAttribute(bars, 3));
        group.add(slab, new THREE.LineSegments(barGeo, lineMat));
        const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
        const shape = this.physics.addBox(body, { x: w / 2, y: h / 2, z: l / 2 }, { friction: 0.6 });
        this.surfaces.set(shape, { entityId: def.id, surface: 'default' });
        return { def, object: place(group), body, shapes: [shape] };
      }
      case 'teleporter': {
        // White floor ring + holographic voxel tower field (one-way exits show only the white ring in game)
        const group = buildTeleporterVisual({ size: def.size, color: colorNumber(def.color), oneWay: !!def.oneWay, editorView: this._editorView });
        return { def, object: place(group), shapes: [] };
      }
      case 'water': {
        // The surface mesh is added by refreshWater(); here just the editor marker at the source
        const color = colorNumber(def.color);
        const group = new THREE.Group();
        const marker = new THREE.Group();
        marker.userData.editorOnly = true;
        marker.visible = this._editorView;
        marker.add(
          new THREE.Mesh(new THREE.OctahedronGeometry(0.5), new THREE.MeshBasicMaterial({ color, toneMapped: false })),
          new THREE.Mesh(new THREE.RingGeometry(0.9, 1.0, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, toneMapped: false, side: THREE.DoubleSide })),
        );
        group.add(marker);
        place(group);
        group.quaternion.identity(); // water ignores rotation (the surface is flat)
        return { def, object: group, shapes: [] };
      }
      case 'dynamicBox': {
        const color = colorNumber(def.color);
        const geo = new THREE.BoxGeometry(...def.size);
        let mesh: THREE.Mesh;
        if (def.style === 'panels') {
          mesh = this.withEdges(new THREE.Mesh(geo, sharedPanelCubeSurface()), color);
          const edges = mesh.children.find((c) => c.userData.edgeLines);
          if (edges && edges.userData.tint instanceof THREE.Color) edges.userData.tint.multiplyScalar(1.8);
        } else if (def.style === 'hologram') {
          mesh = setGlow(new THREE.Mesh(geo, sharedHoloCubeSurface()), color, 1.6) as THREE.Mesh;
          mesh.renderOrder = 1; // after glass/stream surf ramps; hidden only by opaque geometry (opaqueVisibility)
          mesh.add(hologramDepthCopy());
          if (this.occludeFog) this.addOccluderDepth(mesh);
        } else {
          // Object-space grid: the pattern moves with the crate instead of sliding over it
          mesh = this.withEdges(new THREE.Mesh(geo, sharedNeonSurface(PROP_SURFACE)), color);
        }
        const half = { x: def.size[0] / 2, y: def.size[1] / 2, z: def.size[2] / 2 };
        if (def.fixed) {
          // Locked in place: acts like level geometry (static collider, not a physics prop).
          const body = this.physics.createBody(BodyType.Static, pq.p, pq.q);
          const shape = this.physics.addBox(body, half, { friction: 0.6 });
          return { def, object: place(mesh), body, shapes: [shape] };
        }
        const body = this.physics.createBody(BodyType.Dynamic, pq.p, pq.q);
        const shape = this.physics.addBox(body, half, { density: def.density, category: PROP_CATEGORY });
        return { def, object: place(mesh), body, shapes: [shape] };
      }
    }
  }
}
