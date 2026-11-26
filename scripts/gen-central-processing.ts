// One-off blockout generator for the hub ("Central Processing"), from the triangle-hall concept art.
// It replaces the hub's level geometry but keeps its gameplay hooks (spawn, return pad, dialogue triggers).
// After the first run, edit the zone in the editor instead of re-running this (it would overwrite those edits).
//
//   node scripts/gen-central-processing.ts               everything
//   node scripts/gen-central-processing.ts --shell-only  only the hall shell (walls, doors, floor, ceiling, entrance,
//                                                        ceiling shaft, kill plane); every other entity is kept as is

import { readFileSync, writeFileSync } from 'node:fs';
import { parseZone, serializeZone } from '../packages/engine/src/zone/schema.ts';

const FILE = new URL('../content/zones/hub/zone.json', import.meta.url);
const old = JSON.parse(readFileSync(FILE, 'utf8'));
const keep = new Map<string, any>(old.entities.map((e: any) => [e.id, e]));

type V2 = [number, number];
const r2 = (n: number) => Math.round(n * 100) / 100;
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
const deg = (rad: number) => r2((rad * 180) / Math.PI);
/** Yaw that turns local +X toward `d` (x, z). */
const yawX = (d: V2) => deg(Math.atan2(-d[1], d[0]));
/** Yaw that turns local -Z (facing) toward `d`. */
const yawFace = (d: V2) => deg(Math.atan2(-d[0], -d[1]));

// ---- layout ----
// Corner doors stay player-sized. Connector-1's lane (top at y 4) starts at the south door's outer face.
const C: V2 = [500, 99.1]; // centroid
const SIDE = 320;
const R = SIDE / Math.sqrt(3); // centroid → (virtual) corner; inradius R / 2
const INR = R / 2;
const H = 150; // ceiling height
const WALL = 2;
const CLIP = 24.2 * (SIDE / 300); // corners cut back this far along the bisector (~30 m door faces)
const DOOR_W = 10;
const DOOR_H = 8;
const s3 = Math.sqrt(3) / 2;

// Corner directions (from C) and edge normals / travel directions (loop order S → NE → NW).
const V = { S: [0, -1] as V2, NE: [s3, 0.5] as V2, NW: [-s3, 0.5] as V2 };
const edges = [
  { name: 'se', from: 'S', to: 'NE', n: [s3, -0.5] as V2, d: [0.5, s3] as V2 },
  { name: 'n', from: 'NE', to: 'NW', n: [0, 1] as V2, d: [-1, 0] as V2 },
  { name: 'sw', from: 'NW', to: 'S', n: [-s3, -0.5] as V2, d: [0.5, -s3] as V2 },
] as const;
const corner = (k: keyof typeof V, dist: number) => add(C, mul(V[k], dist));

const COL = {
  shell: '#2a6a9a',
  building: '#20c8ff',
  lower: '#20e0ff',
  upper: '#a060ff',
  door: '#ff8c1a',
  med: '#30ff90',
  armory: '#ff9a2a',
  crate: '#3a90c0',
};

const out: any[] = [];
const box = (id: string, group: string, p: [number, number, number], size: [number, number, number], extra: any = {}) =>
  out.push({ id, group, type: 'box', position: p.map(r2), size: size.map(r2), color: COL.shell, ...extra });

// ---- shell: three long walls, three door faces ----
for (const e of edges) {
  const a = corner(e.from, R), b = corner(e.to, R);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) - 2 * (CLIP / s3) + 2; // +2: overlap the door faces
  const m = add(mul(add(a, b), 0.5), mul(e.n, WALL / 2));
  box(`wall-${e.name}`, 'shell', [m[0], H / 2 - 0.5, m[1]], [len, H + 1, WALL], { rotation: [0, yawX(e.d), 0], union: 'shell' });
}

for (const k of ['S', 'NE', 'NW'] as const) {
  const v = V[k];
  const t: V2 = [-v[1], v[0]];
  const yaw = yawX(t);
  const id = k.toLowerCase();
  const sill = k === 'S' ? 4 : 0; // the south door opens onto connector-1's lane (top at y 4)
  const face = corner(k, R - CLIP);
  const mid = add(face, mul(v, WALL / 2));
  const at = (side: number, y: number, out = 0): [number, number, number] => {
    const p = add(add(mid, mul(t, side)), mul(v, out));
    return [p[0], y, p[1]];
  };
  const faceW = 2 * CLIP * Math.tan(Math.PI / 6) + 2;
  const post = (faceW - DOOR_W) / 2;
  const top = sill + DOOR_H;
  const g = `door-${id}`;
  box(`${g}-l`, g, at(-(DOOR_W + post) / 2, H / 2 - 0.5), [post, H + 1, WALL], { rotation: [0, yaw, 0], union: 'shell' });
  box(`${g}-r`, g, at((DOOR_W + post) / 2, H / 2 - 0.5), [post, H + 1, WALL], { rotation: [0, yaw, 0], union: 'shell' });
  box(`${g}-top`, g, at(0, (top + H) / 2), [DOOR_W, H - top, WALL], { rotation: [0, yaw, 0], union: 'shell' });
  if (sill > 0) box(`${g}-sill`, g, at(0, (sill - 1) / 2), [DOOR_W, sill + 1, WALL], { rotation: [0, yaw, 0], union: 'shell' });
  // Orange frame (light, no collider), just inside the face.
  const glow = { rotation: [0, yaw, 0], color: COL.door, glow: 4, solid: false };
  const inside = -WALL / 2 - 0.15;
  box(`${g}-glow-l`, g, at(-DOOR_W / 2 - 0.3, sill + DOOR_H / 2, inside), [0.4, DOOR_H, 0.2], glow);
  box(`${g}-glow-r`, g, at(DOOR_W / 2 + 0.3, sill + DOOR_H / 2, inside), [0.4, DOOR_H, 0.2], glow);
  box(`${g}-glow-top`, g, at(0, top + 0.3, inside), [DOOR_W + 1, 0.4, 0.2], glow);

  if (k !== 'S') {
    // Open gate to a future route: a short corridor, capped for now.
    const L = 12;
    const c = (side: number, y: number, along: number): [number, number, number] => at(side, y, WALL / 2 + along);
    const rot = { rotation: [0, yaw, 0] };
    box(`${g}-floor`, g, c(0, -0.3, L / 2), [DOOR_W + 2, 1, L + 1], rot); // top at 0.2: a sill, not coplanar with the hall floor
    box(`${g}-wall-l`, g, c(-(DOOR_W / 2 + 0.5), DOOR_H / 2, L / 2), [1, DOOR_H + 1, L], rot);
    box(`${g}-wall-r`, g, c(DOOR_W / 2 + 0.5, DOOR_H / 2, L / 2), [1, DOOR_H + 1, L], rot);
    box(`${g}-roof`, g, c(0, DOOR_H + 0.5, L / 2), [DOOR_W + 2, 1, L], rot);
    box(`${g}-end`, g, c(0, DOOR_H / 2, L + 0.5), [DOOR_W + 2, DOOR_H + 1, 1], rot);
    box(`${g}-end-glow`, g, c(0, DOOR_H / 2, L - 0.15), [DOOR_W - 2, DOOR_H - 2, 0.2], { ...glow, glow: 1.5 });
  }
}

// ---- floor and ceiling: strips that follow the triangle (little overhang outside the walls) ----
const zV = C[1] - R; // south (virtual) corner
const widthAt = (z: number) => (z - zV) * 2 * Math.tan(Math.PI / 6);
const zStart = C[1] - (R - CLIP) - WALL;
const zEnd = C[1] + INR + WALL;
const SLOT = 10; // ceiling slot above the tower
const cuts = [zStart];
for (let z = zStart + 26; z < C[1] - SLOT / 2 - 8; z += 26) cuts.push(z);
cuts.push(C[1] - SLOT / 2, C[1] + SLOT / 2);
for (let z = C[1] + SLOT / 2 + 26; z < zEnd - 8; z += 26) cuts.push(z);
cuts.push(zEnd);
cuts.forEach((z0, i) => {
  const z1 = cuts[i + 1];
  if (z1 === undefined) return;
  const w = Math.min(widthAt(z1), 2 * (R * s3)) + 2 * WALL + 2;
  const zc = (z0 + z1) / 2, d = z1 - z0;
  box(`floor-${i}`, 'floor', [C[0], -0.5, zc], [w, 1, d], { union: undefined });
  if (z0 === C[1] - SLOT / 2) {
    const half = (w / 2 - SLOT / 2);
    box(`ceiling-${i}a`, 'ceiling', [C[0] - SLOT / 2 - half / 2, H + 0.5, zc], [half, 1, d]);
    box(`ceiling-${i}b`, 'ceiling', [C[0] + SLOT / 2 + half / 2, H + 0.5, zc], [half, 1, d]);
  } else box(`ceiling-${i}`, 'ceiling', [C[0], H + 0.5, zc], [w, 1, d]);
});

// South entrance: landing at lane height and a ramp down to the floor.
{
  const landNear = R - CLIP - 8, landFar = R - CLIP;
  const lz = C[1] - (landNear + landFar) / 2;
  box('entry-landing', 'entry', [C[0], 3.5, lz], [DOOR_W, 1, landFar - landNear]);
  const run = 14, rise = 4;
  const a = Math.atan2(rise, run);
  const zTop = C[1] - (landNear - run / 2);
  box('entry-ramp', 'entry', [C[0], rise / 2 - 0.5 * Math.cos(a), zTop - 0.5 * Math.sin(a)], [DOOR_W, 1, Math.hypot(run, rise)], {
    rotation: [deg(a), 0, 0],
  });
}

// Ceiling slot → final zone (locked until all three arenas are done).
{
  const y0 = H + 1, sh = 20;
  const g = 'final-shaft';
  box(`${g}-n`, g, [C[0], y0 + sh / 2, C[1] + SLOT / 2 + 0.5], [SLOT + 2, sh, 1]);
  box(`${g}-s`, g, [C[0], y0 + sh / 2, C[1] - SLOT / 2 - 0.5], [SLOT + 2, sh, 1]);
  box(`${g}-e`, g, [C[0] + SLOT / 2 + 0.5, y0 + sh / 2, C[1]], [1, sh, SLOT]);
  box(`${g}-w`, g, [C[0] - SLOT / 2 - 0.5, y0 + sh / 2, C[1]], [1, sh, SLOT]);
  box(`${g}-cap`, g, [C[0], y0 + sh + 0.5, C[1]], [SLOT + 2, 1, SLOT + 2]);
  out.push({ id: 'final-gate', name: 'To the final zone (all 3 arenas)', group: g, type: 'gate', position: [C[0], H + 0.5, C[1]], size: [SLOT, 1, SLOT], requiresCount: 3 });
}

// ---- buildings: all share one footprint (1.5x the original tower's 20 m); 3x the original heights ----
// Vertical pad on the tower: up past the ceiling into the shaft (v = sqrt(2 g h), g = 25).
const TOWER_PAD_SPEED = 55;
const BLD = 30, TOWER_H = 102, BLD_H = 72, BLD_D = 48, FRONT_H = 24;
// Alcove (side buildings): floor ALC_Y up, ALC_W wide, ALC_H tall, ALC_D deep, on the south face.
const ALC_Y = 30, ALC_W = 12, ALC_H = 6, ALC_D = 6;

// ---- center tower: the high point, jump pad to the ceiling slot ----
{
  const g = 'tower';
  box('tower-base', g, [C[0], TOWER_H / 2 - 6, C[1]], [BLD, TOWER_H - 12, BLD], { color: COL.building, union: 'tower' });
  box('tower-cap', g, [C[0], TOWER_H - 6, C[1]], [BLD * 0.7, 12, BLD * 0.7], { color: COL.building, union: 'tower' });
  out.push({ id: 'tower-ring', group: g, type: 'cylinder', position: [C[0], TOWER_H + 0.05, C[1]], radius: 3, innerRadius: 2.5, height: 0.1, color: COL.lower, glow: 4, solid: false });
  out.push({ id: 'tower-pad', name: 'Tower → final zone', group: g, type: 'jumpPad', position: [C[0], TOWER_H, C[1]], mode: 'vertical', speed: TOWER_PAD_SPEED });
}

// ---- side buildings: med bay (NW, green) and armory (NE, orange), alcove on the south face ----
const building = (id: string, k: 'NW' | 'NE', light: string) => {
  const [bx, bz] = corner(k, BLD_D);
  const u = id, h = BLD / 2;
  const front = bz - h, back = front + ALC_D; // alcove depth range (z)
  const post = (BLD - ALC_W) / 2, top = ALC_Y + ALC_H;
  const o = { color: COL.building, union: id };
  box(`${u}-base`, u, [bx, ALC_Y / 2, bz], [BLD, ALC_Y, BLD], o);
  box(`${u}-back`, u, [bx, (ALC_Y + BLD_H) / 2, (back + bz + h) / 2], [BLD, BLD_H - ALC_Y, bz + h - back], o);
  box(`${u}-post-l`, u, [bx - (ALC_W + post) / 2, ALC_Y + ALC_H / 2, front + ALC_D / 2], [post, ALC_H, ALC_D], o);
  box(`${u}-post-r`, u, [bx + (ALC_W + post) / 2, ALC_Y + ALC_H / 2, front + ALC_D / 2], [post, ALC_H, ALC_D], o);
  box(`${u}-lintel`, u, [bx, (top + BLD_H) / 2, front + ALC_D / 2], [BLD, BLD_H - top, ALC_D], o);
  box(`${u}-light`, u, [bx, ALC_Y + ALC_H / 2, back - 0.15], [ALC_W, ALC_H, 0.2], { color: light, glow: 2.5, solid: false });
  out.push({ id: `${u}-pad`, name: `${id} alcove`, group: u, type: 'jumpPad', position: [r2(bx), 0, r2(front - 10)], target: [r2(bx), ALC_Y, r2(front + ALC_D / 2)], apex: 3 });
  return [bx, bz] as V2;
};
const alc = (b: V2, dx: number): [number, number, number] => [r2(b[0] + dx), ALC_Y, r2(b[1] - BLD / 2 + ALC_D / 2)];
const med = building('medbay', 'NW', COL.med);
const arm = building('armory', 'NE', COL.armory);
out.push(
  { id: 'med-health-1', group: 'medbay', type: 'pickup', position: alc(med, -3) },
  { id: 'med-armor', group: 'medbay', type: 'pickup', position: alc(med, 0), item: 'armor' },
  { id: 'med-health-2', group: 'medbay', type: 'pickup', position: alc(med, 3) },
  { id: 'arm-rockets', group: 'armory', type: 'pickup', position: alc(arm, -3), item: 'weapon', weapon: 'packetBurst' },
  { id: 'arm-plasma', group: 'armory', type: 'pickup', position: alc(arm, 3), item: 'weapon', weapon: 'bufferOverflow' },
);

// Front building (companion / story spot).
const FRONT_D = 44;
box('front-block', 'front', [C[0], FRONT_H / 2, C[1] - FRONT_D], [BLD, FRONT_H, BLD], { color: COL.building });

// ---- surf loops: rounded triangles, cyan lower and purple upper ----
// Lower: around the buildings, its top edge just above the side roofs (hop off onto them).
// Upper: inside, over the roofs (roof pads launch onto it) and close to the tower, so you can glide from it onto the top.
// Straight sides at distance `a` from C, corners are 120° arcs of radius `rho`. Travel S → NE → NW.
const HW = 5, ANGLE = 60, tan = Math.tan((ANGLE * Math.PI) / 180);
const loop = (id: string, a: number, rho: number, y: number, color: string, accel: number) => {
  const k = (4 / 3) * Math.tan(Math.PI / 6) * rho; // Bézier handle for a 120° arc
  const pts: any[] = [];
  const order = ['S', 'NE', 'NW'] as const;
  order.forEach((ck, i) => {
    const eIn = edges[(i + 2) % 3], eOut = edges[i];
    const O = mul(V[ck], 2 * (a - rho));
    const tIn = add(O, mul(eIn.n, rho)), tOut = add(O, mul(eOut.n, rho));
    pts.push({ p: [r2(tIn[0]), 0, r2(tIn[1])], out: [r2(eIn.d[0] * k), 0, r2(eIn.d[1] * k)] });
    pts.push({ p: [r2(tOut[0]), 0, r2(tOut[1])], in: [r2(-eOut.d[0] * k), 0, r2(-eOut.d[1] * k)] });
  });
  out.push({ id, group: id, type: 'curveRamp', position: [C[0], y, C[1]], points: pts, profile: 'surf', halfWidth: HW, angle: ANGLE, closed: true, color });
  // Accel zones spread along each straight, pushing along the travel direction.
  const half = Math.sqrt(3) * (a - rho); // half the straight's length
  edges.forEach((e) => {
    BOOST_AT.forEach((f, bi) => {
      const p = add(add(C, mul(e.n, a)), mul(e.d, f * half));
      out.push({ id: `${id}-boost-${e.name}${bi + 1}`, group: id, type: 'accelZone', position: [r2(p[0]), r2(y + 4.5), r2(p[1])], rotation: [0, yawFace(e.d), 0], size: [2 * HW + 2, 10, 6], speed: accel });
    });
  });
};
const BOOST_AT = [-2 / 3, 0, 2 / 3];
const LOW = { a: 54, rho: 24, y: 64 }, UP = { a: 30, rho: 14, y: 100 };
loop('surf-lower', LOW.a, LOW.rho, LOW.y, COL.lower, 30);
loop('surf-upper', UP.a, UP.rho, UP.y, COL.upper, 34);
const faceY = (base: number, u: number) => r2(base + (HW - u) * tan); // height of a surf face u m from the centerline

// Floor pads onto the lower loop: land on the outer face inside each straight's first boost.
for (const e of edges) {
  const along = BOOST_AT[0] * Math.sqrt(3) * (LOW.a - LOW.rho);
  const tgt = add(add(C, mul(e.n, LOW.a + 2.5)), mul(e.d, along));
  const pad = add(add(C, mul(e.n, LOW.a + 16)), mul(e.d, along - 4));
  out.push({ id: `pad-lower-${e.name}`, group: 'surf-pads', type: 'jumpPad', position: [r2(pad[0]), 0, r2(pad[1])], target: [r2(tgt[0]), faceY(LOW.y, 2.5), r2(tgt[1])], apex: 3 });
}
// Roof pads onto the upper loop: straight up-and-in onto the inner face, inside a boost (mirror images of each other:
// the med bay's lands on the SW straight's first boost, the armory's on the SE straight's last).
for (const [id, b, e, f] of [['medbay', med, edges[2], BOOST_AT[0]], ['armory', arm, edges[0], BOOST_AT[2]]] as const) {
  const tgt = add(add(C, mul(e.n, UP.a - 2.5)), mul(e.d, f * Math.sqrt(3) * (UP.a - UP.rho)));
  const pad = add(b, mul([C[0] - b[0], C[1] - b[1]], 10 / BLD_D)); // inside the loop's corner, so the arc clears its underside
  out.push({ id: `pad-upper-${id}`, group: 'surf-pads', type: 'jumpPad', position: [r2(pad[0]), BLD_H, r2(pad[1])], target: [r2(tgt[0]), faceY(UP.y, 2.5), r2(tgt[1])], apex: 3 });
}

const SPAWN_Z = r2(C[1] - 95);

// ---- cover blocks on the floor (seeded scatter, clear of pads, buildings and the entrance) ----
{
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const keepOut: { p: V2; r: number }[] = out
    .filter((e) => e.type === 'jumpPad' && e.position[1] === 0)
    .map((e) => ({ p: [e.position[0], e.position[2]] as V2, r: 5 }));
  keepOut.push({ p: C, r: 26 }, { p: med, r: 26 }, { p: arm, r: 26 }, { p: [C[0], C[1] - FRONT_D], r: 25 }, { p: [C[0], C[1] - (R - CLIP) + 12], r: 16 }, { p: [C[0], SPAWN_Z - 3], r: 8 });
  const inside = (p: V2) => edges.every((e) => (p[0] - C[0]) * e.n[0] + (p[1] - C[1]) * e.n[1] < INR - 5) && (p[1] - C[1]) > -(R - CLIP - 6);
  const placed: V2[] = [];
  let n = 0;
  for (let tries = 0; n < 48 && tries < 6000; tries++) {
    const p: V2 = [C[0] + (rnd() * 2 - 1) * 150, C[1] + (rnd() * 2 - 1) * 150];
    if (!inside(p) || keepOut.some((k) => Math.hypot(p[0] - k.p[0], p[1] - k.p[1]) < k.r)) continue;
    if (placed.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 12)) continue;
    placed.push(p);
    const big = rnd() < 0.4;
    const s = big ? 3 : 2, h = big ? 1.5 : 2;
    box(`cover-${++n}`, 'cover', [p[0], h / 2, p[1]], [s, h, s], { color: COL.crate, rotation: [0, Math.round(rnd() * 4) * 22.5, 0] });
  }
}

// ---- kept gameplay hooks, moved to the south end ----
const kept = (id: string, patch: any) => ({ ...keep.get(id), ...patch });
out.push(
  kept('spawn', { position: [C[0], 0, SPAWN_Z], rotation: [0, 180, 0] }),
  kept('intro-talk', { position: [C[0], 2, SPAWN_Z] }),
  kept('return-pad', { position: [C[0], 0, r2(SPAWN_Z - 6)], rotation: [0, 180, 0] }),
  kept('return-talk', { position: [C[0], 2, r2(SPAWN_Z - 6)] }),
  kept('kill', { position: [C[0], -20, C[1]], size: [460, 460] }),
);

for (const e of out) if (e.union === undefined) delete e.union;
// --shell-only: keep every entity that isn't part of the shell from the current file.
const SHELL = /^(shell|door-\w+|floor|ceiling|entry|final-shaft)$/;
const isShell = (e: any) => (e.group && SHELL.test(e.group)) || e.id === 'kill';
if (process.argv.includes('--shell-only')) {
  const fresh = new Map(out.filter(isShell).map((e) => [e.id, e]));
  const merged = old.entities.filter((e: any) => !isShell(e));
  merged.unshift(...fresh.values());
  out.length = 0;
  out.push(...merged);
  const pad = out.find((e) => e.id === 'tower-pad');
  if (pad) pad.speed = TOWER_PAD_SPEED;
}
const zone = parseZone({ version: 1, id: 'hub', name: 'Central Processing', neighbours: old.neighbours, entities: out });
writeFileSync(FILE, serializeZone(zone));
console.log(`wrote ${zone.entities.length} entities`);
