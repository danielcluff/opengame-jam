// Level Design Lab: whole-room concepts after Quake / Jedi Knight. See docs/level-lab.md.
// Regenerates content/zones/level-lab/zone.json. Once a bay is hand-tuned in the editor, patch the zone instead.
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseZone, serializeZone, type EntityInput, type EnemyKind, type Vec3 } from '../packages/engine/src/zone/schema.ts';

const id = 'level-lab';
const OX = 2000; // the lab sits east of everything else
const OZ = 0;
const palette = ['#3fe0ff', '#ff4fd8', '#ffb347', '#9dff5c'];
const gray = '#747888';
const dark = '#4b4f60';
const steel = '#5d6478';
const orange = '#ff9a56';
const white = '#e6f2ff';
const hot = '#ff3355';
const entities: EntityInput[] = [];

function deck(id: string, x: number, top: number, z: number, width: number, length: number, color = gray, depth = 0.7): EntityInput {
  return { id, type: 'box', position: [x, top - depth / 2, z], size: [width, depth, length], color };
}

function teleporter(id: string, name: string, position: Vec3, target: string, color: string, yaw = 0, size = 3): EntityInput {
  return { id, name, type: 'teleporter', position, target, size, color, rotation: [0, yaw, 0] };
}

// Selector deck: rows of 5 numbered gates, one row per 5 bays.
entities.push(
  deck('selector-deck', OX, 0, OZ - 68, 70, 168, dark),
  { id: 'spawn', type: 'spawn', position: [OX, 0.06, OZ + 10] },
  { id: 'selector-checkpoint', type: 'checkpoint', position: [OX, 1, OZ + 6], size: [16, 4, 10], spawn: 'spawn' },
  { id: 'fall-reset', type: 'killPlane', position: [OX, -60, OZ - 2400], size: [3000, 6000] },
  teleporter('selector-return', 'Lab arrival', [OX, 0, OZ + 4], '', white),
);

const digitSegments = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg'];
const strokes: [string, number, number, number, number][] = [
  ['a', 0, -0.85, 0.65, 0.1], ['b', 0.36, -0.45, 0.1, 0.65],
  ['c', 0.36, 0.45, 0.1, 0.65], ['d', 0, 0.85, 0.65, 0.1],
  ['e', -0.36, 0.45, 0.1, 0.65], ['f', -0.36, -0.45, 0.1, 0.65],
  ['g', 0, 0, 0.65, 0.1],
];

type Bay = ReturnType<typeof bay>;

function bay(number: number, name: string, startY = 0, entryWidth = 14) {
  const label = String(number);
  const group = `${label} ${name}`;
  const index = number - 21;
  const column = index % 5;
  const row = Math.floor(index / 5);
  const centerX = OX + (column - 2) * 260;
  const centerZ = OZ - 300 - row * 300;
  const color = palette[row % palette.length];
  const xGate = OX + (column - 2) * 12;
  const zGate = OZ - 8 - row * 11;
  const entry = `${label}-entry`;
  const at = ([x, y, z]: Vec3): Vec3 => [x + centerX, y, z + centerZ];
  const ref = (key: string) => `${label}-${key}`;
  const flag = (key: string) => `lab${label}-${key}`;
  function add(entity: EntityInput) {
    entities.push({ ...entity, group, id: ref(entity.id), position: at(entity.position ?? [0, 0, 0]) } as EntityInput);
  }
  function floor(key: string, x: number, top: number, z: number, width: number, length: number, tint = gray, depth = 0.7, extra: Partial<EntityInput> = {}) {
    add({ ...deck(key, x, top, z, width, length, tint, depth), ...extra } as EntityInput);
  }
  function box(key: string, position: Vec3, size: Vec3, tint = dark, extra: Partial<EntityInput> = {}) {
    add({ id: key, type: 'box', position, size, color: tint, ...extra } as EntityInput);
  }
  /** Wall from (x0,z0) to (x1,z1) (axis-aligned), bottom at y, `height` tall. */
  function wall(key: string, x0: number, z0: number, x1: number, z1: number, y: number, height: number, thick = 1, tint = steel) {
    const w = Math.abs(x1 - x0) || thick;
    const l = Math.abs(z1 - z0) || thick;
    box(key, [(x0 + x1) / 2, y + height / 2, (z0 + z1) / 2], [w, height, l], tint);
  }
  /** Flat glowing strip (no collider). */
  function strip(key: string, position: Vec3, size: Vec3, tint = color, glow = 2, when?: string) {
    box(key, position, size, tint, { glow, solid: false, ...(when ? { when } : {}) } as Partial<EntityInput>);
  }
  /** Hot data pool: glowing, not solid, kills below. `top` is the glowing surface. */
  function lava(key: string, x: number, z: number, width: number, length: number, top = -0.6) {
    box(key, [x, top - 0.25, z], [width, 0.5, length], '#c8203f', { glow: 0.9, solid: false } as Partial<EntityInput>);
    add({ id: `${key}-kill`, type: 'killPlane', position: [x, top - 0.6, z], size: [width, length] });
  }
  function end(x: number, y: number, z: number, width = 14, length = 10, yaw = 0) {
    floor('runout', x, y, z, width, length);
    add(teleporter('finish', 'Return to selector', [x, y, z - length / 2 + 2.5], 'selector-return', white, yaw, 4));
  }
  function mover(key: string, targets: string[], position: Vec3, path: Vec3[], opts: Partial<{ duration: number; wait: number; mode: 'pingpong' | 'loop' | 'once'; active: string; on: boolean; ease: boolean; speed: number }> = {}) {
    add({ id: key, type: 'mover', position, targets: targets.map(ref), path, ...opts } as EntityInput);
  }
  function enemy(key: string, kind: EnemyKind, position: Vec3, extra: Partial<EntityInput> = {}) {
    add({ id: key, type: 'enemy', enemy: kind, position, ai: 'patrol', activation: 70, aggro: 30, respawn: 25, ...extra } as EntityInput);
  }
  function pickup(key: string, item: string, position: Vec3, extra: Partial<EntityInput> = {}) {
    add({ id: key, type: 'pickup', item, position, ...extra } as EntityInput);
  }
  function sw(key: string, position: Vec3, yaw: number, target: string, name?: string, extra: Partial<EntityInput> = {}) {
    add({ id: key, type: 'switch', name, position, rotation: [0, yaw, 0], target: target ? ref(target) : '', color, ...extra } as EntityInput);
  }
  /** A post with a switch on the side that faces `yaw` (yaw 0 = the switch faces -Z). */
  function switchPost(key: string, x: number, y: number, z: number, yaw: number, target: string, name?: string, extra: Partial<EntityInput> = {}) {
    const r = (yaw * Math.PI) / 180;
    const fx = -Math.sin(r);
    const fz = -Math.cos(r);
    box(`${key}-post`, [x, y + 0.85, z], [0.6, 1.7, 0.6]);
    sw(key, [x + fx * 0.35, y + 1.15, z + fz * 0.35], yaw, target, name, extra);
  }
  function trigger(key: string, flagName: string, position: Vec3, size: Vec3, value = true) {
    add({ id: key, type: 'flagTrigger', flag: flagName, value, position, size });
  }
  function checkpoint(key: string, position: Vec3, size: Vec3, spawnAt: Vec3, yaw = 0) {
    add({ id: `${key}-spawn`, type: 'checkpointSpawn', position: spawnAt, rotation: [0, yaw, 0] });
    add({ id: key, type: 'checkpoint', position, size, spawn: ref(`${key}-spawn`) });
  }

  entities.push({ ...teleporter(`select-${label}`, group, [xGate, 0, zGate], entry, color), group: 'Selector' });
  [...label].forEach((digit, i) => {
    for (const [stroke, x, z, width, length] of strokes) {
      if (!digitSegments[Number(digit)].includes(stroke)) continue;
      entities.push({
        id: `number-${label}-${i}-${stroke}`, group: 'Selector', type: 'box',
        position: [xGate + (i - 0.5) * 1.02 + x, 0.022, zGate + 3 + z],
        size: [width, 0.022, length], color, glow: 1.6, solid: false,
      });
    }
  });

  floor('start-deck', 0, startY, 4, entryWidth, 20, dark);
  add(teleporter('entry', group, [0, startY, 6], '', color));
  add(teleporter('leave', 'Leave bay', [0, startY, 11], 'selector-return', orange, 180));
  add({ id: 'retry', type: 'checkpointSpawn', position: [0, startY + 0.06, 6] });
  add({ id: 'checkpoint', type: 'checkpoint', position: [0, startY + 1, 5], size: [entryWidth, 4, 13], spawn: ref('retry') });
  return { label, color, ref, flag, at, add, floor, box, wall, strip, lava, end, mover, enemy, pickup, sw, switchPost, trigger, checkpoint };
}

/** Bays register here in order; `node scripts/gen-level-lab.ts` builds them all. */
const bays: [number, string, (b: Bay) => void, number?, number?][] = [];
function define(number: number, name: string, build: (b: Bay) => void, startY = 0, entryWidth = 14) {
  bays.push([number, name, build, startY, entryWidth]);
}

// ---------------------------------------------------------------------------------------------------------------
// 21 Lockstep Lift (Quake E2M6: the tower elevator that never stops)
define(21, 'Lockstep Lift', (b) => {
  const cz = -26; // tower center
  const levels = [0, 9, 18, 27];
  b.floor('approach', 0, 0, -11, 10, 14);
  b.box('pit-floor', [0, -2.35, cz], [8, 0.7, 8], dark);
  levels.forEach((y, i) => {
    // Ring balcony around a 8x8 shaft: four slabs.
    b.floor(`ring-${i}-n`, 0, y, cz - 8, 20, 8);
    b.floor(`ring-${i}-s`, 0, y, cz + 8, 20, 8, i === 0 ? gray : steel);
    b.floor(`ring-${i}-w`, -8, y, cz, 4, 8);
    b.floor(`ring-${i}-e`, 8, y, cz, 4, 8);
    if (i > 0) {
      b.strip(`ring-${i}-lip`, [0, y + 0.02, cz + 4.15], [8, 0.04, 0.3]);
      b.pickup(`shard-${i}`, 'armorShard', [i % 2 ? -7 : 7, y + 0.5, cz + (i % 2 ? -8 : 8)]);
    }
  });
  // Corner pillars and slit walls so floors read as storeys.
  for (const [x, z] of [[-9.5, cz - 11.5], [9.5, cz - 11.5], [-9.5, cz + 11.5], [9.5, cz + 11.5]] as [number, number][]) {
    b.box(`pillar-${x > 0 ? 'e' : 'w'}${z < cz ? 'n' : 's'}`, [x, 16, z], [1, 32, 1], steel);
  }
  for (let i = 1; i < 4; i++) {
    b.wall(`back-wall-${i}`, -10, cz - 12, 10, cz - 12, levels[i], 2.5);
    b.box(`cover-${i}`, [i % 2 ? 5 : -5, levels[i] + 0.6, cz - 9], [3, 1.2, 1.5]);
  }
  b.floor('lift', 0, 0, cz, 7.6, 7.6, orange, 0.6);
  b.mover('lift-motion', ['lift'], [0, 0, cz], [[0, 27, 0]], { duration: 7, wait: 1.6 });
  b.enemy('floor-1-crawler', 'crawler', [-6, 9.05, cz - 8]);
  b.enemy('floor-2-drone', 'drone', [6, 21.5, cz - 8]);
  b.enemy('floor-3-spider', 'spider', [0, 27.05, cz - 10]);
  b.floor('top-bridge', 0, 27, cz - 18, 5, 12);
  b.end(0, 27, cz - 29, 14, 10);
});

// 22 Grounding Pylons (Quake E1M7: Chthon dies to the room, not the gun)
define(22, 'Grounding Pylons', (b) => {
  const cz = -40;
  b.floor('approach', 0, 0, -11, 14, 10);
  // Ring catwalk around a hot pit.
  b.floor('ring-s', 0, 0, cz + 22, 48, 4);
  b.floor('ring-n', 0, 0, cz - 22, 48, 4);
  b.floor('ring-w', -22, 0, cz, 4, 40);
  b.floor('ring-e', 22, 0, cz, 4, 40);
  b.lava('pit', 0, cz, 40, 40);
  b.floor('island', 0, 0, cz, 10, 10, steel);
  b.add({ id: 'core', type: 'cylinder', position: [0, 3, cz], radius: 2.2, height: 6, color: hot, glow: 1.2 });
  b.add({ id: 'core-ring', type: 'cylinder', position: [0, 6.5, cz], radius: 3.4, innerRadius: 2.6, height: 0.4, color: b.color, glow: 2, solid: false });
  // Four pylons hang over the pit; each switch drops one flat as a bridge (one is enough to reach the island).
  const sides: [string, number, number, number, number, number][] = [
    // key, bridge center x, z, width x, length z, switch yaw
    ['south', 0, cz + 12.5, 4, 15, 180],
    ['north', 0, cz - 12.5, 4, 15, 0],
    ['west', -12.5, cz, 15, 4, 90],
    ['east', 12.5, cz, 15, 4, 270],
  ];
  for (const [key, x, z, w, l, yaw] of sides) {
    b.floor(`pylon-${key}`, x, 14, z, w, l, orange, 0.8);
    b.mover(`drop-${key}`, [`pylon-${key}`], [x, 14, z], [[0, -14, 0]], { mode: 'once', on: false, duration: 1.8 });
    // Posts sit on the ring beside each bridge, switches facing along the ring.
    const px = x === 0 ? 4 : Math.sign(x) * 22;
    const pz = x === 0 ? cz + Math.sign(z - cz) * 22 : cz + 4;
    b.switchPost(`lower-${key}`, px, 0, pz, x === 0 ? 270 : 0, `drop-${key}`, `Lower ${key} pylon`);
  }
  b.enemy('pit-drone-a', 'drone', [-10, 6, cz - 10]);
  b.enemy('pit-drone-b', 'drone', [10, 7, cz + 8]);
  b.enemy('ring-crimson', 'crimson', [0, 8, cz - 26]);
  b.add(teleporter('finish', 'Return to selector', [0, 0, cz - 3.5], 'selector-return', white, 0, 3));
});

// 23 Bait Pedestal (Quake E3M2: the key you can see is the trap)
define(23, 'Bait Pedestal', (b) => {
  const bait = b.flag('bait');
  b.trigger('rearm', bait, [0, 1.5, 0], [14, 3, 4], false);
  b.floor('hall', 0, 0, -26, 24, 44);
  for (const [side, x] of [['west', -12.5], ['east', 12.5]] as [string, number][]) {
    b.wall(`hall-${side}-a`, x, -4, x, -15, 0, 7);
    b.wall(`hall-${side}-b`, x, -21, x, -33, 0, 7);
    b.wall(`hall-${side}-c`, x, -39, x, -48, 0, 7);
    b.box(`hall-${side}-top-a`, [x, 6, -18], [1, 2, 6], steel);
    b.box(`hall-${side}-top-b`, [x, 6, -36], [1, 2, 6], steel);
  }
  b.wall('hall-end-w', -12.5, -48, -3, -48, 0, 7);
  b.wall('hall-end-e', 3, -48, 12.5, -48, 0, 7);
  b.box('lintel', [0, 6, -48], [6, 2, 1], steel);
  // The exit is in plain view through a hologram pane, behind a shutter that only lifts once the bait is taken.
  b.box('exit-shutter', [0, 2.5, -48], [6, 5, 0.8], orange);
  b.mover('shutter-lift', ['exit-shutter'], [0, 2.5, -48], [[0, 5.2, 0]], { mode: 'once', active: bait, duration: 2.5 });
  b.add({ id: 'pedestal', type: 'cylinder', position: [0, 0.125, -34], radius: 2, height: 0.25, color: steel });
  b.add({ id: 'pedestal-ring', type: 'cylinder', position: [0, 0.3, -34], radius: 2.4, innerRadius: 2, height: 0.1, color: b.color, glow: 3, solid: false });
  b.pickup('bait-health', 'megaHealth', [0, 0.9, -34], { respawn: 30 });
  b.trigger('take-bait', bait, [0, 1.5, -34], [4, 3, 4]);
  // Four alcoves whose fronts rise when the bait is taken.
  for (const [key, x, z] of [['nw', -1, -18], ['ne', 1, -18], ['sw', -1, -36], ['se', 1, -36]] as [string, number, number][]) {
    const sx = x * 12.5;
    const ox = x * 16;
    b.floor(`alcove-${key}`, ox, 0, z, 6, 6, dark);
    b.wall(`alcove-${key}-back`, x * 19.5, z - 3, x * 19.5, z + 3, 0, 5);
    b.wall(`alcove-${key}-side-a`, sx, z - 3.5, ox + x * 3.5, z - 3.5, 0, 5);
    b.wall(`alcove-${key}-side-b`, sx, z + 3.5, ox + x * 3.5, z + 3.5, 0, 5);
    b.box(`alcove-${key}-roof`, [ox, 5.25, z], [7, 0.5, 8], steel);
    b.box(`alcove-${key}-front`, [sx, 2.5, z], [1.1, 5, 6], orange);
    b.strip(`alcove-${key}-seam`, [sx - x * 0.6, 0.03, z], [0.2, 0.04, 6], hot, 2);
    b.mover(`alcove-${key}-open`, [`alcove-${key}-front`], [sx, 2.5, z], [[0, -5.1, 0]], { mode: 'once', active: bait, duration: 0.8 });
  }
  b.enemy('ambush-nw', 'crawler', [-16, 0.05, -18]);
  b.enemy('ambush-ne', 'spider', [16, 0.05, -18]);
  b.enemy('ambush-sw', 'crawler', [-16, 0.05, -36]);
  b.enemy('ambush-se', 'crawler', [16, 0.05, -36]);
  b.strip('exit-glow', [0, 0.02, -46], [6, 0.04, 1.2]);
  b.end(0, 0, -56, 14, 14);
});

// 24 Blackout Armory (Quake E1M1: take the nailgun, the lights die, the wall opens)
define(24, 'Blackout Armory', (b) => {
  const dark24 = b.flag('dark');
  b.trigger('rearm', dark24, [0, 1.5, 0], [14, 3, 4], false);
  b.floor('armory', 0, 0, -24, 30, 36);
  for (const [side, x] of [['west', -15.5], ['east', 15.5]] as [string, number][]) {
    b.wall(`${side}-a`, x, -6, x, -25, 0, 8);
    b.wall(`${side}-b`, x, -35, x, -42, 0, 8);
    b.box(`${side}-top`, [x, 6.5, -30], [1, 3, 10], steel);
  }
  b.wall('north-w', -15.5, -42, -2.5, -42, 0, 8);
  b.wall('north-e', 2.5, -42, 15.5, -42, 0, 8);
  b.box('north-lintel', [0, 6.5, -42], [5, 3, 1], steel);
  b.add({ id: 'exit-door', type: 'door', position: [0, 0, -42], size: [5, 5, 0.6], color: orange, stayOpen: 6 });
  // Light: bright wall strips while lit, dim red ones after the blackout.
  for (const [i, x] of [[0, -14.9], [1, 14.9]] as [number, number][]) {
    for (let k = 0; k < 4; k++) {
      const z = -10 - k * 9;
      b.strip(`lamp-${i}-${k}`, [x, 5.5, z], [0.2, 0.5, 6], white, 4, `!${dark24}`);
      b.strip(`emergency-${i}-${k}`, [x, 1, z], [0.2, 0.25, 3], hot, 1.4, dark24);
    }
  }
  b.add({ id: 'plinth', type: 'cylinder', position: [0, 0.5, -24], radius: 1.6, height: 1, color: steel });
  b.pickup('prize', 'weapon', [0, 1.5, -24], { weapon: 'packetBurst' });
  b.trigger('take-prize', dark24, [0, 2, -24], [3, 2.5, 3]);
  // Two wall sections slide aside into the wall: closets with the ambush and the exit switch.
  for (const [key, side] of [['west', -1], ['east', 1]] as [string, number][]) {
    const x = side * 15.5;
    b.floor(`closet-${key}`, side * 19.5, 0, -30, 7, 10, dark);
    b.wall(`closet-${key}-back`, side * 23.5, -35, side * 23.5, -25, 0, 5);
    b.wall(`closet-${key}-n`, x, -35.5, side * 23.5, -35.5, 0, 5);
    b.wall(`closet-${key}-s`, x, -24.5, side * 23.5, -24.5, 0, 5);
    b.box(`closet-${key}-roof`, [side * 19.5, 5.25, -30], [8, 0.5, 12], steel);
    b.box(`panel-${key}`, [x, 2.5, -30], [1.2, 5, 10], '#5a5f72');
    b.mover(`panel-${key}-slide`, [`panel-${key}`], [x, 2.5, -30], [[0, 0, 10.6]], { mode: 'once', active: dark24, duration: 1.2 });
  }
  b.enemy('closet-crawler', 'crawler', [-19.5, 0.05, -30]);
  b.enemy('closet-spider', 'spider', [19.5, 0.05, -32]);
  b.switchPost('exit-switch', 21.5, 0, -26, 0, 'exit-door', 'Open armory door');
  b.end(0, 0, -50, 14, 12);
});

// 25 Exhaust Vents (JK Valley approach: ride the mining exhaust ports; Quake E3M4's wind tunnel)
define(25, 'Exhaust Vents', (b) => {
  b.floor('ledge-a', 0, 0, -9, 12, 6);
  b.lava('vent-floor', 0, -36, 40, 54, -8);
  b.wall('shaft-w', -20.5, -9, -20.5, -63, -8, 34, 1, dark);
  b.wall('shaft-e', 20.5, -9, 20.5, -63, -8, 34, 1, dark);
  b.wall('shaft-n', -20, -63.5, 20, -63.5, -8, 34, 1, dark);
  /** A vent grate standing out of the hot floor: land on it and the exhaust throws you to `target`. */
  function vent(key: string, x: number, top: number, z: number, radius: number, target: Vec3, apex: number) {
    b.add({ id: `${key}-stack`, type: 'cylinder', position: [x, (top - 8) / 2, z], radius: radius + 0.4, height: top + 8, color: dark });
    b.add({ id: `${key}-grate`, type: 'cylinder', position: [x, top + 0.02, z], radius, innerRadius: radius * 0.25, height: 0.04, color: b.color, glow: 2.5, solid: false });
    for (let k = 1; k <= 3; k++) {
      b.add({ id: `${key}-plume-${k}`, type: 'cylinder', position: [x, top + k * 2.2, z], radius: radius * (1 + k * 0.08), innerRadius: radius * (1 + k * 0.08) - 0.12, height: 0.1, color: b.color, glow: 1.6 - k * 0.35, solid: false });
    }
    b.add({ id: key, type: 'jumpPad', position: [x, top + 0.04, z], radius, target: b.at(target), apex, guided: true, color: b.color });
  }
  vent('vent-1', 0, -3, -17, 2.6, [-10, 6.06, -23], 3);
  b.floor('tunnel-feed', -10, 6, -23, 6, 6, steel);
  // Wind tunnel: a box tube whose draft throws you across the open shaft to the second vent.
  b.box('tunnel-roof', [-10, 11, -32], [6, 0.6, 12], steel);
  b.box('tunnel-wall-a', [-13.2, 8.5, -32], [0.6, 5, 12], steel);
  b.box('tunnel-wall-b', [-6.8, 8.5, -32], [0.6, 5, 12], steel);
  b.box('tunnel-floor', [-10, 5.65, -32], [6, 0.7, 12], steel, { surface: 'skate' } as Partial<EntityInput>);
  b.add({ id: 'tunnel-draft', type: 'accelZone', position: [-10, 8.4, -34], size: [5.4, 4.6, 6], speed: 16, duration: 0.3, color: b.color });
  b.strip('tunnel-chevrons', [-10, 6.03, -34], [1.2, 0.04, 6]);
  vent('vent-2', -10, 0, -46, 4, [4, 14.06, -57], 4);
  b.floor('top-walk', 6, 14, -57, 16, 6, steel);
  b.enemy('vent-drone', 'drone', [8, 12, -40]);
  b.pickup('tunnel-armor', 'armor', [-10, 6.5, -29]);
  b.checkpoint('mid', [-10, 7.5, -23], [6, 3, 6], [-10, 6.06, -22], 0);
  b.end(16, 14, -57, 8, 10, 90);
});

// 26 Cargo Lanes (JK Nar Shaddaa: crates carried across a void between towers)
define(26, 'Cargo Lanes', (b) => {
  b.floor('dock', 0, 0, -9, 14, 6);
  const lanes = [
    // z, top, crate count, travel duration (s), direction
    [-16, 0, 3, 5.5, 1],
    [-22, 0.6, 2, 3.8, -1],
    [-28, 1.2, 3, 6.5, 1],
    [-34, 1.2, 2, 3.2, -1],
    [-40, 1.8, 3, 4.6, 1],
  ] as const;
  lanes.forEach(([z, top, count, duration, dir], i) => {
    b.strip(`rail-${i}`, [0, top - 1.2, z], [46, 0.1, 0.3], b.color, 1.4);
    b.box(`rail-${i}-west`, [-23.5, top - 1.6, z], [1, 1, 1], steel);
    b.box(`rail-${i}-east`, [23.5, top - 1.6, z], [1, 1, 1], steel);
    for (let k = 0; k < count; k++) {
      const x = -18 + (36 / count) * k + (i % 2) * 4;
      b.floor(`crate-${i}-${k}`, x, top, z, 4, 4, k % 2 ? '#7c96aa' : orange, 2);
      b.mover(`lane-${i}-${k}`, [`crate-${i}-${k}`], [x, top, z], [[dir * 18, 0, 0]], { duration, wait: 0.2, ease: false });
    }
  });
  b.floor('landing-pad', 0, 2.4, -51, 18, 12, steel);
  b.strip('pad-ring', [0, 2.42, -51], [10, 0.04, 0.4]);
  b.add({ id: 'pad-mark', type: 'cylinder', position: [0, 2.43, -51], radius: 4, innerRadius: 3.7, height: 0.04, color: b.color, glow: 2, solid: false });
  // The city: tall dark towers with glowing seams, far below and far away.
  for (const [k, x, z, h, w] of [[0, -60, -30, 90, 14], [1, 55, -10, 120, 18], [2, -40, -110, 140, 20], [3, 70, -90, 70, 12], [4, 10, -150, 160, 24], [5, -90, -70, 110, 16]] as number[][]) {
    b.box(`tower-${k}`, [x, h / 2 - 60, z], [w, h, w], '#2a2d3a');
    b.strip(`tower-${k}-seam`, [x + w / 2 + 0.05, h / 2 - 60, z], [0.1, h, 0.6], k % 2 ? palette[1] : b.color, 1.8);
    b.strip(`tower-${k}-cap`, [x, h - 59.9, z], [w * 0.7, 0.2, w * 0.7], palette[2], 2);
  }
  b.enemy('lane-drone', 'drone', [10, 8, -30]);
  b.add({ id: 'void', type: 'killPlane', position: [0, -14, -30], size: [80, 60] });
  b.end(0, 2.4, -62, 14, 10);
}, 0, 14);

// 27 Fuel Line (JK Sulon Star fuel station: drain the line, then run through it)
define(27, 'Fuel Line', (b) => {
  const drained = b.flag('drained');
  b.trigger('rearm', drained, [0, 1.5, 0], [14, 3, 4], false);
  // A channel 8 wide, floor 2.4 below the deck, flooded to just under the lip.
  b.box('channel-floor', [0, -2.75, -32], [8, 0.7, 52], steel, { surface: 'skate' } as Partial<EntityInput>);
  b.wall('channel-south', -4, -6.5, 4, -6.5, -2.4, 2.4);
  b.wall('channel-west', -4.5, -6, -4.5, -58, -2.4, 6.4, 1, dark);
  b.wall('channel-east', 4.5, -6, 4.5, -46, -2.4, 6.4, 1, dark);
  b.wall('channel-east-end', 4.5, -46, 4.5, -58, -2.4, 2.4, 1, dark);
  b.floor('exit-step', 0, -1.2, -59.5, 8, 3, steel);
  b.add({ id: 'fuel', type: 'water', position: [0, -0.5, -20], maxRadius: 60, cell: 1, color: '#d07a1c', when: `!${drained}` });
  b.add({ id: 'boost', type: 'accelZone', position: [0, -1.2, -12], size: [7, 2.4, 4], speed: 14, duration: 0.4, color: b.color, when: drained });
  b.strip('drained-lights', [0, -2.38, -32], [0.4, 0.04, 50], b.color, 2.4, drained);
  // The long way: a catwalk along the east rim to the pump house and its drain valve.
  b.floor('rim-walk', 7, 0, -26, 4, 40, gray);
  b.floor('pump-house', 11, 0, -50, 12, 12, gray);
  b.wall('pump-back', 5, -56.5, 17, -56.5, 0, 4);
  b.wall('pump-side', 17.5, -44, 17.5, -56, 0, 4);
  b.box('pump-roof', [11, 4.25, -50], [12, 0.5, 13], steel);
  b.add({ id: 'pump-drum', type: 'cylinder', position: [13, 1.5, -52], radius: 1.8, height: 3, color: '#d07a1c', glow: 0.6 });
  b.switchPost('drain-valve', 9, 0, -54, 180, '', 'Drain the fuel line', { flag: drained });
  b.enemy('rim-crawler', 'crawler', [7, 0.05, -34]);
  b.enemy('pump-spider', 'spider', [12, 0.05, -46]);
  b.enemy('line-drone', 'drone', [0, 5, -40]);
  b.end(0, 0, -66, 14, 10);
});

// 28 Listing Deck (JK Sulon Star crash: every corridor rolls further until the floor is a surf wall)
define(28, 'Listing Deck', (b) => {
  /** A corridor segment rolled `roll` degrees about the line along its floor center (x = 0, y = 0). */
  function segment(key: string, z0: number, length: number, roll: number, width = 8, height = 5) {
    const r = (roll * Math.PI) / 180;
    const place = (x: number, y: number): [number, number] => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
    const z = z0 - length / 2;
    const part = (name: string, x: number, y: number, size: Vec3, tint: string) => {
      const [px, py] = place(x, y);
      b.box(`${key}-${name}`, [px, py, z], size, tint, { rotation: [0, 0, roll] } as Partial<EntityInput>);
    };
    part('floor', 0, -0.35, [width, 0.7, length], gray);
    part('ceiling', 0, height + 0.35, [width, 0.7, length], steel);
    part('wall-l', -width / 2 - 0.35, height / 2, [0.7, height, length], dark);
    part('wall-r', width / 2 + 0.35, height / 2, [0.7, height, length], dark);
    const [lx, ly] = place(0, height - 0.2);
    b.strip(`${key}-lamp`, [lx, ly, z], [1.2, 0.1, length - 2], hot, 1.6);
  }
  segment('deck-a', -6, 14, 6);
  segment('deck-b', -20, 14, 14);
  segment('deck-c', -34, 14, 24);
  segment('deck-d', -48, 14, 34);
  b.add({ id: 'crate-b', type: 'dynamicBox', position: [1.5, 1, -26], size: [1.2, 1.2, 1.2], color: orange });
  b.add({ id: 'crate-c', type: 'dynamicBox', position: [1.5, 1.5, -38], size: [1.4, 1.4, 1.4], color: orange });
  b.add({ id: 'crate-d', type: 'dynamicBox', position: [0, 1.5, -51], size: [1, 1, 1], color: orange });
  // The ship has rolled past walking: the next stretch is a wall you surf along.
  // The ship has rolled past walking: the next stretch is the hull plate itself, steep enough to surf.
  {
    const roll = 55;
    const r = (roll * Math.PI) / 180;
    b.box('hull-plate', [0.35 * Math.sin(r), -0.35 * Math.cos(r), -75], [12, 0.7, 40], b.color, { rotation: [0, 0, roll], surface: 'skate' } as Partial<EntityInput>);
    b.add({ id: 'hull-boost', type: 'accelZone', position: [0, 1, -58], size: [12, 6, 4], speed: 16, duration: 0.4, color: b.color });
    b.strip('hull-chevrons', [0, 0.05, -58], [0.4, 0.04, 4]);
  }
  b.lava('breach', -6, -76, 24, 44, -8);
  b.floor('hangar-lip', 6, -4, -104, 24, 10, steel);
  b.box('hangar-door-l', [-2, 0, -109.5], [8, 8, 1], dark);
  b.box('hangar-door-r', [14, 0, -109.5], [8, 8, 1], dark);
  b.strip('hangar-sky', [6, 0, -110.2], [8, 8, 0.2], palette[2], 1.2);
  b.enemy('hangar-tripod', 'tripod', [8, -3.95, -103]);
  b.checkpoint('hull', [0, 1.5, -52], [8, 4, 6], [0, 0.4, -50], 0);
  b.add(teleporter('finish', 'Return to selector', [2, -4, -106], 'selector-return', white, 0, 4));
});

// 29 Ziggurat Vertigo (Quake E1M8: one rule changes every jump; here, long floating pad arcs around a stepped temple)
define(29, 'Ziggurat Vertigo', (b) => {
  const cz = -46;
  b.floor('approach', 0, 0, -11, 10, 14);
  b.lava('moat', 0, cz, 60, 64, -2);
  const stones: [number, number, number][] = [[-2, -15, 0.3], [1, -20, 0.8], [-1, -25, 1.4]];
  stones.forEach(([x, z, top], i) => b.add({ id: `stone-${i}`, type: 'cylinder', position: [x, (top - 2) / 2, z], radius: 1.6, height: top + 2, color: steel }));
  const tiers = [[34, 2], [24, 6.5], [15, 11], [7, 15.5]] as const;
  tiers.forEach(([size, top], i) => {
    b.floor(`tier-${i}`, 0, top, cz, size, size, i % 2 ? steel : gray, top + 2);
    b.strip(`tier-${i}-edge`, [0, top + 0.02, cz + size / 2 - 0.3], [size - 1, 0.04, 0.2], b.color, 1.8);
  });
  /** Each pad floats you a long way up and around to the next tier (apex 8: lots of hang time). */
  const pad = (key: string, from: Vec3, to: Vec3) => {
    b.add({ id: key, type: 'jumpPad', position: from, radius: 1.4, target: b.at(to), apex: 8, color: b.color });
    b.add({ id: `${key}-ring`, type: 'cylinder', position: [from[0], from[1] + 0.03, from[2]], radius: 1.8, innerRadius: 1.5, height: 0.05, color: b.color, glow: 2.4, solid: false });
  };
  pad('pad-1', [0, 2.04, cz + 14], [10, 6.56, cz - 2]);
  pad('pad-2', [-9.5, 6.54, cz + 2], [-1, 11.06, cz - 6]);
  pad('pad-3', [5.5, 11.04, cz + 4], [0, 15.56, cz]);
  b.pickup('apex-quad', 'megaHealth', [0, 16.3, cz]);
  b.enemy('tier-crawler', 'crawler', [-10, 2.05, cz - 14]);
  b.enemy('tier-crimson', 'crimson', [12, 12, cz - 8]);
  b.enemy('tier-drone', 'drone', [-10, 14, cz + 6]);
  // Leave from the top by a long pad back out over the moat.
  pad('pad-out', [-2.2, 15.54, cz - 1.5], [0, 0.06, cz - 42]);
  b.end(0, 0, cz - 44, 14, 10);
});

// 30 Moat Keep (Quake E2M3: a tower ringed by canals; the front door is a drawbridge, the back door is underwater)
define(30, 'Moat Keep', (b) => {
  const cz = -44;
  const keep = 16;
  const moat = 8;
  const outer = keep + moat * 2;
  // Outer bank (ring of decks) and the moat bed.
  b.floor('bank-s', 0, 0, cz + outer / 2 + 5, outer + 20, 10);
  b.floor('bank-n', 0, 0, cz - outer / 2 - 5, outer + 20, 10);
  b.floor('bank-w', -outer / 2 - 5, 0, cz, 10, outer);
  b.floor('bank-e', outer / 2 + 5, 0, cz, 10, outer);
  b.floor('approach', 0, 0, -13, 14, 14);
  b.floor('moat-bed', 0, -3, cz, outer, outer, '#3a4050');
  b.add({ id: 'moat-water', type: 'water', position: [0, -0.4, cz + keep / 2 + moat / 2], maxRadius: 50, cell: 1 });
  // The keep: four walls, a doorway on the south (drawbridge) and an underwater culvert on the north.
  const h = 13.2;
  const k2 = keep / 2;
  b.floor('keep-floor', 0, 0, cz + 2, keep, keep - 4, gray);
  b.floor('cellar-floor', 0, -3, cz - k2 + 2, keep, 4, '#3a4050');
  b.wall('keep-w', -k2 - 0.5, cz - k2, -k2 - 0.5, cz + k2, -3, h + 3);
  b.wall('keep-e', k2 + 0.5, cz - k2, k2 + 0.5, cz + k2, -3, h + 3);
  b.wall('keep-s-a', -k2 - 1, cz + k2 + 0.5, -2.5, cz + k2 + 0.5, -3, h + 3);
  b.wall('keep-s-b', 2.5, cz + k2 + 0.5, k2 + 1, cz + k2 + 0.5, -3, h + 3);
  b.wall('keep-s-sill', -2.5, cz + k2 + 0.5, 2.5, cz + k2 + 0.5, -3, 3);
  b.box('keep-s-lintel', [0, (h + 4) / 2, cz + k2 + 0.5], [5, h - 4, 1], steel);
  b.wall('keep-n-a', -k2 - 1, cz - k2 - 0.5, -2, cz - k2 - 0.5, -3, h + 3);
  b.wall('keep-n-b', 2, cz - k2 - 0.5, k2 + 1, cz - k2 - 0.5, -3, h + 3);
  b.box('keep-n-over', [0, (h - 1) / 2, cz - k2 - 0.5], [4, h + 1, 1], steel);
  // Culvert under the north wall: 2 m high, -3 to -1, so it's underwater.
  b.box('keep-n-culvert-top', [0, -0.5, cz - k2 - 0.5], [4, 1, 1], steel);
  // Drawbridge: slides out of the keep over the moat when the switch on the bank is used.
  b.floor('drawbridge', 0, 0.25, cz + k2 - 3, 4.6, 7.6, orange, 0.5);
  b.mover('drawbridge-run', ['drawbridge'], [0, 0.25, cz + k2 - 3], [[0, 0, 8]], { mode: 'once', on: false, duration: 2 });
  b.switchPost('bridge-switch', 4, 0, cz + outer / 2 + 2, 180, 'drawbridge-run', 'Lower the drawbridge');
  // Climb inside: ledges spiral up the walls to the roof.
  const ledges: [number, number, number][] = [[-5.5, 1.2, cz + 5], [-5.5, 2.4, cz], [-5.5, 3.6, cz - 4.5], [-1, 4.8, cz - 5.5], [3.5, 6, cz - 5.5], [5.5, 7.2, cz - 1], [5.5, 8.4, cz + 3.5], [1, 9.6, cz + 5.5], [-3.5, 10.8, cz + 5.5], [-5.5, 12, cz + 1]];
  ledges.forEach(([x, y, z], i) => b.floor(`ledge-${i}`, x, y, z, 4, 4, i % 2 ? steel : gray));
  b.floor('roof-w', -5.5, 13.2, cz - 4, 5, 8, gray);
  b.floor('roof-walk', 0, 13.2, cz - 10, 6, 6, gray);
  b.enemy('keep-crawler', 'crawler', [3, 0.05, cz + 2]);
  b.enemy('moat-drone', 'drone', [-18, 6, cz]);
  b.enemy('roof-crimson', 'crimson', [8, 18, cz - 8]);
  b.pickup('cellar-armor', 'heavyArmor', [0, -2.5, cz - k2 + 2]);
  b.end(0, 13.2, cz - 17, 8, 8);
});

/** A walkable ramp (box) from (x, y0, z0) up or down to (x, y1, z1) along Z, top surface on that line. */
function ramp(b: Bay, key: string, x: number, y0: number, z0: number, y1: number, z1: number, width: number, tint = gray, extra: Partial<EntityInput> = {}) {
  const depth = 0.6;
  const run = z0 - z1;
  const len = Math.hypot(run, y1 - y0);
  const a = Math.atan2(y1 - y0, run);
  const cy = (y0 + y1) / 2 - (Math.cos(a) * depth) / 2;
  const cz = (z0 + z1) / 2 - (Math.sin(a) * depth) / 2 * Math.sign(run);
  b.box(key, [x, cy, cz], [width, depth, len], tint, { rotation: [(a * 180) / Math.PI * Math.sign(run), 0, 0], ...extra } as Partial<EntityInput>);
}

/** A rectangular frame around a portal opening (posts and lintel), facing along `yaw`. */
function portalFrame(b: Bay, key: string, center: Vec3, yaw: number, w: number, h: number, tint = steel) {
  const r = (yaw * Math.PI) / 180;
  const ax = Math.cos(r);
  const az = -Math.sin(r); // local +X in world
  const [x, y, z] = center;
  const bottom = y - h / 2;
  const t = 0.6;
  const rot = { rotation: [0, yaw, 0] } as Partial<EntityInput>;
  b.box(`${key}-post-l`, [x - ax * (w / 2 + t / 2), bottom + h / 2 + 0.3, z - az * (w / 2 + t / 2)], [t, h + 0.6, 1.2], tint, rot);
  b.box(`${key}-post-r`, [x + ax * (w / 2 + t / 2), bottom + h / 2 + 0.3, z + az * (w / 2 + t / 2)], [t, h + 0.6, 1.2], tint, rot);
  b.box(`${key}-lintel`, [x, bottom + h + 0.3, z], [w, 0.6, 1.2], tint, rot);
  b.box(`${key}-glow`, [x, bottom + h + 0.02, z], [w, 0.04, 1.25], b.color, { ...rot, glow: 2.5, solid: false } as Partial<EntityInput>);
}

// 31 Layer Cake (Quake DM6: three stacked layers, pads and ramps between them, an item on each)
define(31, 'Layer Cake', (b) => {
  const cz = -32;
  b.floor('ground', 0, 0, cz, 40, 40, gray);
  b.floor('approach', 0, 0, -11, 10, 14);
  for (const [k, x, z] of [[0, -20.5, 0], [1, 20.5, 0], [2, 0, -20.5]] as [number, number, number][]) {
    b.wall(`wall-${k}`, x === 0 ? -20 : x, x === 0 ? cz + z : cz - 20, x === 0 ? 20 : x, x === 0 ? cz + z : cz + 20, 0, 18, 1, dark);
  }
  // Middle layer: an L of shelves at 6 m along the west and north walls.
  b.floor('mid-west', -15, 6, cz, 10, 40, steel, 1);
  b.floor('mid-north', 2, 6, cz - 15, 24, 10, steel, 1);
  ramp(b, 'ramp-mid', -6, 0, cz + 16, 6, cz + 2, 4);
  b.floor('ramp-mid-top', -8, 6, cz + 0.5, 4, 3, steel);
  b.add({ id: 'pad-mid', type: 'jumpPad', position: [12, 0.04, cz + 12], radius: 1.4, target: b.at([8, 6.06, cz - 15]), apex: 2.5, color: b.color });
  // Top layer: a bridge across the room at 12 m, reached from the shelves.
  b.floor('top-bridge', 0, 12, cz - 2, 28, 5, gray, 1);
  b.floor('top-perch', 14, 12, cz + 10, 8, 8, gray, 1);
  b.add({ id: 'pad-top', type: 'jumpPad', position: [-15, 6.04, cz + 14], radius: 1.4, target: b.at([-10, 12.06, cz - 2]), apex: 2, color: b.color });
  b.add({ id: 'drop-pad', type: 'jumpPad', position: [10, 6.04, cz - 15], radius: 1.2, target: b.at([14, 12.06, cz + 10]), apex: 2.5, color: b.color });
  // Pillars to fight around on the ground, a pit under the bridge with a lift back up.
  for (const [k, x, z] of [[0, 6, cz + 4], [1, -2, cz - 6], [2, 10, cz - 4]] as [number, number, number][]) b.box(`pillar-${k}`, [x, 3, z], [2, 6, 2], dark);
  b.pickup('ground-armor', 'armor', [-4, 0.5, cz + 10]);
  b.pickup('mid-health', 'health', [-15, 6.5, cz - 12]);
  b.pickup('mid-weapon', 'weapon', [4, 6.5, cz - 16], { weapon: 'bufferOverflow' });
  b.pickup('top-mega', 'megaHealth', [14, 12.5, cz + 10]);
  b.add({ id: 'waves', type: 'enemySpawn', enemy: 'crawler', position: [4, 0.05, cz - 4], count: 4, radius: 8, activation: 30, respawn: 20, aggro: 25 });
  b.add({ id: 'air-waves', type: 'enemySpawn', enemy: 'drone', position: [0, 9, cz], count: 2, radius: 6, activation: 30, respawn: 25, aggro: 30 });
  b.add(teleporter('finish', 'Return to selector', [0, 12, cz - 2], 'selector-return', white, 0, 3));
}, 0, 14);

// 32 Block Maze (Quake DM3's crate maze: some blocks you hop, some you climb, some you go around)
define(32, 'Block Maze', (b) => {
  const cz = -32;
  const cells = 8;
  const size = 5;
  b.floor('maze-floor', 0, 0, cz, cells * size + 4, cells * size + 4, gray);
  b.floor('approach', 0, 0, -11, 10, 14);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const heights = [0, 0, 0, 1.2, 1.2, 2.4, 4.5];
  for (let i = 0; i < cells; i++) {
    for (let j = 0; j < cells; j++) {
      const x = (i - cells / 2 + 0.5) * size;
      const z = cz + (j - cells / 2 + 0.5) * size;
      if ((i === 3 || i === 4) && j === cells - 1) continue; // the entrance stays open
      if (i === 0 && j === 0) continue; // the exit corner
      if (i === cells - 1 && j === cells - 1) continue; // the pad corner
      const h = heights[Math.floor(rand() * heights.length)];
      if (!h) continue;
      const w = size - 1 - Math.floor(rand() * 2);
      b.box(`block-${i}-${j}`, [x, h / 2, z], [w, h, w], h > 3 ? dark : h > 2 ? steel : '#7c96aa');
      if (h > 3) b.strip(`block-${i}-${j}-cap`, [x, h + 0.02, z], [w - 0.6, 0.04, w - 0.6], b.color, 1.2);
    }
  }
  // A catwalk over the maze for whoever gets up there (rocket jump or the corner pad).
  b.floor('catwalk', 0, 7, cz - 8, 36, 2.5, steel);
  b.add({ id: 'corner-pad', type: 'jumpPad', position: [17.5, 0.04, cz + 17.5], radius: 1.2, target: b.at([16, 7.06, cz - 8]), apex: 2, color: b.color });
  b.pickup('catwalk-armor', 'heavyArmor', [0, 7.5, cz - 8]);
  b.add({ id: 'maze-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 0.05, cz - 6], count: 5, radius: 14, activation: 28, respawn: 20, aggro: 18 });
  b.enemy('maze-drone', 'drone', [8, 9, cz - 14]);
  b.end(-17.5, 0, cz - 25, 10, 8);
}, 0, 14);

// 33 Rush Bridge (JK: cross with Force Speed before the bridge retracts)
define(33, 'Rush Bridge', (b) => {
  b.floor('run-up', 0, 0, -9, 10, 6);
  b.box('kick-pad', [0, -0.35, -15], [10, 0.7, 6], steel, { surface: 'skate' } as Partial<EntityInput>);
  b.lava('chasm', 0, -40, 30, 44, -10);
  b.add({ id: 'kick', type: 'accelZone', position: [0, 1, -15], size: [6, 2, 4], speed: 12, duration: 0.3, color: b.color });
  b.strip('kick-chevrons', [0, 0.03, -15], [1.2, 0.04, 4]);
  // The bridge is stowed under the run-up; the switch runs it out and back on a cycle (out 1 s, held 3 s).
  // It's a frictionless rail 1 m below the deck, so the kick's speed carries all the way across.
  b.box('bridge', [0, -1.25, 4.5], [5, 0.5, 44], orange, { surface: 'skate' } as Partial<EntityInput>);
  b.mover('bridge-cycle', ['bridge'], [0, -1, 4.5], [[0, 0, -44]], { mode: 'pingpong', on: false, duration: 1, wait: 3 });
  b.switchPost('run-switch', 3.5, 0, -8, 180, 'bridge-cycle', 'Run the bridge');
  b.floor('far-ledge', 0, -1, -66, 14, 10);
  b.strip('far-lip', [0, -0.98, -61.2], [10, 0.04, 0.3]);
  b.enemy('far-crimson', 'crimson', [0, 6, -70]);
  b.end(0, -1, -77, 14, 10);
});

// 34 Spoke Hub (Quake E2M6: four wings off one bridge; here each door is a portal to a room that can't fit)
define(34, 'Spoke Hub', (b) => {
  const cz = -30;
  b.floor('bridge', 0, 0, -12, 5, 12);
  b.lava('pit', 0, cz, 50, 40, -12);
  b.add({ id: 'hub', type: 'cylinder', position: [0, -0.5, cz], radius: 11, height: 1, color: gray });
  const keys = ['jump', 'fight', 'lift', 'skate'];
  // The exit sits inside four rings; each key taken in a wing drops one ring.
  keys.forEach((k, i) => {
    b.add({ id: `seal-${k}`, type: 'cylinder', position: [0, 0.5 + i * 1.1, cz], radius: 2.4, innerRadius: 2, height: 1, color: palette[i], glow: 0.7, when: `!${b.flag(k)}` });
  });
  b.add(teleporter('finish', 'Return to selector', [0, 0, cz], 'selector-return', white, 0, 2.5));
  for (const k of keys) b.trigger(`rearm-${k}`, b.flag(k), [0, 1.5, 0], [14, 3, 4], false);
  // Door i on the hub at angle a (facing outward); its room sits far away, entered facing -Z.
  const doors: [string, number, Vec3][] = [
    ['jump', 90, [-95, 0, -40]],
    ['fight', 270, [95, 0, -40]],
    ['lift', 0, [-95, 0, -140]],
    ['skate', 180, [95, 0, -140]],
  ];
  for (const [k, yaw, room] of doors) {
    const r = (yaw * Math.PI) / 180;
    const dx = -Math.sin(r);
    const dz = -Math.cos(r);
    const door: Vec3 = [dx * 8.5, 2.5, cz + dz * 8.5];
    // Hub side: frame + portal facing out from the center (walking out goes through it).
    portalFrame(b, `door-${k}`, door, yaw, 4, 5);
    b.add({ id: `door-${k}`, type: 'portal', position: door, rotation: [0, yaw, 0], size: [4, 5], target: b.ref(`room-${k}-door`), viewDistance: 60 });
    // Room side: a deck behind the portal and its frame; you arrive walking -Z.
    const [rx, , rz] = room;
    // Nothing behind the room's portal: a portal view can show what's behind its exit.
    b.floor(`room-${k}-entry`, rx, 0, rz - 1.5, 8, 3, dark);
    portalFrame(b, `room-${k}-frame`, [rx, 2.5, rz], 0, 4, 5);
    b.add({ id: `room-${k}-door`, type: 'portal', position: [rx, 2.5, rz], rotation: [0, 0, 0], size: [4, 5], target: b.ref(`door-${k}`), viewDistance: 60 });
    if (k === 'fight' || k === 'lift') b.floor(`room-${k}-floor`, rx, 0, rz - 16, 30, 26, gray);
    b.add({ id: `room-${k}-key`, type: 'cylinder', position: [rx, 0.6, rz - 26], radius: 0.8, height: 1.2, color: palette[keys.indexOf(k)], glow: 2 });
    b.trigger(`room-${k}-take`, b.flag(k), [rx, 1.5, rz - 26], [3, 3, 3]);
    b.wall(`room-${k}-back`, rx - 15, rz - 29.5, rx + 15, rz - 29.5, 0, 10, 1, dark);
    b.strip(`room-${k}-band`, [rx, 6, rz - 28.95], [26, 1.2, 0.1], palette[keys.indexOf(k)], 2.2);
    b.strip(`room-${k}-band-low`, [rx, 2, rz - 28.95], [26, 0.3, 0.1], palette[keys.indexOf(k)], 1.6);
  }
  // What each wing asks of you.
  const [jx, , jz] = doors[0][2];
  b.lava('jump-gap', jx, jz - 16, 30, 14, -6);
  b.floor('room-jump-floor-near', jx, 0, jz - 5, 30, 6, gray);
  b.floor('room-jump-floor-far', jx, 0, jz - 26, 30, 6, gray);
  for (const [i, x, z] of [[0, -2, -12], [1, 2, -16], [2, -1, -20]] as [number, number, number][]) b.floor(`jump-stone-${i}`, jx + x, 0.4, jz + z, 3, 3, steel);
  const [fx, , fz] = doors[1][2];
  b.enemy('fight-tripod', 'tripod', [fx + 6, 0.05, fz - 20]);
  b.enemy('fight-crawler', 'crawler', [fx - 6, 0.05, fz - 16]);
  b.box('fight-cover', [fx, 1.2, fz - 14], [6, 2.4, 1.5], dark);
  const [lx, , lz] = doors[2][2];
  b.floor('lift-shelf', lx, 9, lz - 26, 10, 6, steel);
  b.floor('lift-car', lx, 0, lz - 18, 5, 5, orange, 0.5);
  b.mover('lift-run', ['lift-car'], [lx, 0, lz - 18], [[0, 9, 0]], { duration: 3, wait: 1.5 });
  const [sx, , sz] = doors[3][2];
  b.add({ id: 'skate-pipe', type: 'surfRamp', position: [0, 0, 0], profile: 'halfpipe', halfWidth: 6, depth: 4, surface: 'skate', shader: 'neon', color: b.color, points: [{ p: [sx, 0, sz - 3] }, { p: [sx, -3, sz - 13] }, { p: [sx, 0, sz - 24] }] });
  b.floor('skate-far', sx, 0, sz - 27, 30, 6, steel);
}, 0, 5);

// 35 Recursion (a corridor that comes back to itself until you break the loop)
define(35, 'Recursion', (b) => {
  const broken = b.flag('broken');
  b.trigger('rearm', broken, [0, 1.5, 0], [14, 3, 4], false);
  // A walkway out along x = -12 to the corridor's side door. The corridor runs -Z from z -50; the space behind
  // its near portal (z -50 back toward the start) stays empty, because a portal view shows what's behind its exit.
  b.floor('walkway', -12, 0, -32, 4, 52);
  b.floor('walkway-link', -8.5, 0, -7, 5, 4);
  b.floor('side-hall', -7, 0, -56, 8, 6);
  const z0 = -50;
  b.floor('corridor', 0, 0, z0 - 20, 6, 40, gray);
  b.wall('corridor-w-a', -3.5, z0, -3.5, z0 - 3, 0, 5);
  b.wall('corridor-w-b', -3.5, z0 - 9, -3.5, z0 - 40, 0, 5);
  b.wall('corridor-e-a', 3.5, z0, 3.5, z0 - 22, 0, 5);
  b.wall('corridor-e-b', 3.5, z0 - 26, 3.5, z0 - 40, 0, 5);
  b.box('corridor-roof', [0, 5.25, z0 - 20], [8, 0.5, 40], steel);
  // The loop: walking through the far portal brings you back in at the near one.
  b.add({ id: 'loop-far', type: 'portal', position: [0, 2.5, z0 - 36], size: [6, 5], target: b.ref('loop-near'), when: `!${broken}` });
  b.add({ id: 'loop-near', type: 'portal', position: [0, 2.5, z0 - 2], size: [6, 5], target: b.ref('loop-far'), when: `!${broken}` });
  for (let k = 0; k < 4; k++) b.strip(`marker-${k}`, [0, 0.02, z0 - 10 - k * 7], [5, 0.04, 0.3], k === 2 ? hot : b.color, 2);
  // The way out: a niche in the east wall, behind you on the first lap.
  b.floor('niche', 5.5, 0, z0 - 24, 4, 4, dark);
  b.box('niche-lintel', [3.5, 4, z0 - 24], [1, 2, 4], steel);
  b.box('niche-back', [8, 2, z0 - 24], [1, 4, 5], dark);
  b.box('niche-roof', [5.5, 4.25, z0 - 24], [5, 0.5, 5], steel);
  b.switchPost('break-loop', 6, 0, z0 - 25.5, 0, '', 'Break the loop', { flag: broken });
  // Past the far portal: nothing until the loop is broken, then a bridge appears to the exit.
  b.box('beyond', [0, -0.35, z0 - 47], [6, 0.7, 14], steel, { when: broken } as Partial<EntityInput>);
  b.add({ id: 'beyond-gap', type: 'killPlane', position: [0, -6, z0 - 47], size: [20, 30] });
  b.end(0, 0, z0 - 59, 14, 10);
}, 0, 14);

/**
 * A wall along X (at z) or along Z (at x) from a0 to a1, bottom y0, `height` tall, with rectangular holes
 * [center along the wall, width, bottom, height].
 */
function holedWall(b: Bay, key: string, axis: 'x' | 'z', at: number, a0: number, a1: number, y0: number, height: number, holes: [number, number, number, number][], tint = steel, thick = 1) {
  const top = y0 + height;
  const place = (name: string, from: number, to: number, bottom: number, upTo: number) => {
    if (to - from < 0.01 || upTo - bottom < 0.01) return;
    const c = (from + to) / 2;
    const pos: Vec3 = axis === 'x' ? [c, (bottom + upTo) / 2, at] : [at, (bottom + upTo) / 2, c];
    const size: Vec3 = axis === 'x' ? [to - from, upTo - bottom, thick] : [thick, upTo - bottom, to - from];
    b.box(`${key}-${name}`, pos, size, tint);
  };
  const sorted = [...holes].sort((p, q) => p[0] - q[0]);
  let cursor = a0;
  sorted.forEach(([c, w, bottom, h], i) => {
    place(`span-${i}`, cursor, c - w / 2, y0, top);
    place(`below-${i}`, c - w / 2, c + w / 2, y0, bottom);
    place(`above-${i}`, c - w / 2, c + w / 2, bottom + h, top);
    cursor = c + w / 2;
  });
  place('span-end', cursor, a1, y0, top);
}

// 36 Peepholes (Quake's windows onto the next arena; here the windows are portals into a room 90 m away)
define(36, 'Peepholes', (b) => {
  // Room A: you start here. Its north wall has two windows and a door, all portals into room B.
  const az = -24;
  b.floor('room-a', 0, 0, az, 24, 24, gray);
  b.wall('a-west', -12.5, az + 12, -12.5, az - 12, 0, 6);
  b.wall('a-east', 12.5, az + 12, 12.5, az - 12, 0, 6);
  holedWall(b, 'a-north', 'x', az - 12.5, -13, 13, 0, 6, [[-7, 3, 1.2, 2], [0, 4, 0, 4], [7, 3, 1.2, 2]]);
  b.box('a-cover', [0, 1, az + 2], [6, 2, 1.5], dark);
  // Room B: 90 m east. Windows land in its west wall, the door in its south wall; behind each is open air.
  const bx = 90;
  const bz = -70;
  b.floor('room-b', bx, 0, bz, 30, 30, gray);
  holedWall(b, 'b-west', 'z', bx - 15.5, bz - 15, bz + 15, 0, 8, [[bz - 6, 3, 1.2, 2], [bz + 6, 3, 1.2, 2]]);
  holedWall(b, 'b-south', 'x', bz + 15.5, bx - 15, bx + 15, 0, 8, [[bx, 4, 0, 4]]);
  b.wall('b-east', bx + 15.5, bz - 15, bx + 15.5, bz + 15, 0, 8);
  b.wall('b-north', bx - 15, bz - 15.5, bx + 15, bz - 15.5, 0, 8);
  b.floor('b-door-sill', bx, 0, bz + 15.5, 4, 1.2, dark);
  const windows: [string, Vec3, number, Vec3, number, [number, number]][] = [
    ['win-l', [-7, 2.2, az - 12.5], 0, [bx - 15.5, 2.2, bz + 6], 270, [3, 2]],
    ['win-r', [7, 2.2, az - 12.5], 0, [bx - 15.5, 2.2, bz - 6], 270, [3, 2]],
    ['door', [0, 2, az - 12.5], 0, [bx, 2, bz + 15.5], 0, [4, 4]],
  ];
  for (const [key, from, fromYaw, to, toYaw, size] of windows) {
    b.add({ id: `${key}-a`, type: 'portal', position: from, rotation: [0, fromYaw, 0], size, target: b.ref(`${key}-b`), viewDistance: 50 });
    b.add({ id: `${key}-b`, type: 'portal', position: to, rotation: [0, toYaw, 0], size, target: b.ref(`${key}-a`), viewDistance: 50 });
  }
  // Inside B: a perch, sentinels, the prize, the exit in the far corner.
  b.floor('b-perch', bx + 8, 4, bz - 8, 10, 10, steel, 4);
  b.add({ id: 'b-perch-pad', type: 'jumpPad', position: [bx - 4, 0.04, bz + 6], radius: 1.3, target: b.at([bx + 6, 4.06, bz - 6]), apex: 2, color: b.color });
  b.enemy('b-crimson', 'crimson', [bx + 8, 8, bz - 8]);
  b.enemy('b-spider', 'spider', [bx - 4, 0.05, bz - 6]);
  b.enemy('b-tripod', 'tripod', [bx + 8, 0.05, bz + 8]);
  b.pickup('b-mega', 'megaHealth', [bx + 10, 4.5, bz - 10]);
  b.add(teleporter('finish', 'Return to selector', [bx + 11, 0, bz + 11], 'selector-return', white, 0, 3));
}, 0, 14);

// 37 Shaft Descent (Quake E2M6's finale: a slow lift down a deep shaft while things come at you)
define(37, 'Shaft Descent', (b) => {
  const cz = -24;
  const depth = 52;
  b.floor('approach', 0, 0, -11, 10, 14);
  b.wall('shaft-w', -9, cz + 8, -9, cz - 8, -depth, depth + 4, 1, dark);
  b.wall('shaft-e', 9, cz + 8, 9, cz - 8, -depth, depth + 4, 1, dark);
  b.wall('shaft-n', -9, cz - 8.5, 9, cz - 8.5, -depth + 6, depth - 2, 1, dark);
  b.wall('shaft-s', -9, cz + 8.5, 9, cz + 8.5, -depth, depth - 1, 1, dark);
  for (let k = 1; k <= 5; k++) {
    const y = -k * 9;
    b.strip(`depth-w-${k}`, [-8.45, y, cz], [0.1, 0.25, 16], k % 2 ? b.color : palette[2], 2);
    b.strip(`depth-e-${k}`, [8.45, y, cz], [0.1, 0.25, 16], k % 2 ? b.color : palette[2], 2);
  }
  b.floor('lift', 0, 0, cz, 12, 12, orange, 0.8);
  b.box('lift-cover', [0, 1, cz], [2, 2, 5], dark);
  b.mover('lift-descent', ['lift'], [0, 0, cz], [[0, -depth, 0]], { duration: 20, wait: 6 });
  // Fliers wait at depths along the walls; they wake as the lift passes.
  const fliers: [string, 'drone' | 'crimson', number, number][] = [
    ['drone-a', 'drone', -6, -12], ['drone-b', 'drone', 6, -20], ['crimson-a', 'crimson', -5, -28],
    ['drone-c', 'drone', 5, -40],
  ];
  for (const [key, kind, x, y] of fliers) b.enemy(key, kind, [x, y, cz - 6], { activation: 22, aggro: 18 });
  // Ledges along the way: a health on one, armor on another, if you dare step off.
  b.floor('ledge-health', -7.5, -22, cz + 5, 2, 4, steel);
  b.pickup('ledge-health-item', 'health', [-7.5, -21.5, cz + 5]);
  b.floor('ledge-armor', 7.5, -36, cz - 4, 2, 4, steel);
  b.pickup('ledge-armor-item', 'armor', [7.5, -35.5, cz - 4]);
  // The bottom: the exit corridor opens to the north.
  b.floor('bottom', 0, -depth - 0.8, cz, 18, 17, dark);
  b.floor('bottom-hall', 0, -depth, cz - 14, 8, 12, gray);
  b.end(0, -depth, cz - 25, 12, 10);
  b.checkpoint('bottom-cp', [0, -depth + 1.5, cz - 12], [8, 3, 4], [0, -depth + 0.06, cz - 12], 0);
});

// 38 Roundabout (JK Sulon irrigation channels as a frictionless ring you circle until you choose an exit)
define(38, 'Roundabout', (b) => {
  const cz = -40;
  const R = 22;
  const k = 0.5523 * R;
  b.floor('drop-deck', 0, 8, -12, 10, 8, steel, 8);
  b.floor('drop-lip', 0, 8, cz + R + 5, 6, 6, steel, 8);
  b.add({
    id: 'ring', type: 'surfRamp', position: [0, 0, cz], profile: 'halfpipe', halfWidth: 6, depth: 4, surface: 'skate', shader: 'neon', color: b.color, closed: true,
    points: [
      { p: [0, 0, R], in: [-k, 0, 0], out: [k, 0, 0] },
      { p: [R, 0, 0], in: [0, 0, k], out: [0, 0, -k] },
      { p: [0, 0, -R], in: [k, 0, 0], out: [-k, 0, 0] },
      { p: [-R, 0, 0], in: [0, 0, -k], out: [0, 0, k] },
    ],
  });
  b.add({ id: 'ring-kick', type: 'rampBoost', ramp: b.ref('ring'), from: 20, to: 34, speed: 14, duration: 0.5, color: b.color });
  b.add({ id: 'island', type: 'cylinder', position: [0, 1.7, cz], radius: R - 6.2, height: 4.6, color: dark });
  b.add({ id: 'island-pad', type: 'jumpPad', position: [0, 4.04, cz], radius: 1.4, target: b.at([0, 8.06, cz - R - 9]), apex: 3, color: b.color });
  // Exits over the outer lip at three bearings: health (west), the high ledge (north), the way out (east).
  b.floor('exit-west', -R - 10, 4.4, cz, 6, 10, gray);
  b.pickup('west-health', 'health', [-R - 10, 4.9, cz]);
  b.floor('exit-north', 0, 8, cz - R - 9, 10, 6, gray);
  b.pickup('north-armor', 'heavyArmor', [0, 8.5, cz - R - 9]);
  b.floor('exit-east', R + 10, 4.4, cz, 6, 10, gray);
  b.add(teleporter('finish', 'Return to selector', [R + 11, 4.4, cz], 'selector-return', white, 270, 3));
  b.lava('outside', 0, cz, 90, 90, -6);
});

// 39 Crusher Hall (Quake crushers; here they stop low enough to slide under)
define(39, 'Crusher Hall', (b) => {
  b.floor('hall', 0, 0, -32, 6, 52, gray);
  b.wall('hall-w', -3.5, -6, -3.5, -58, 0, 7, 1, dark);
  b.wall('hall-e', 3.5, -6, 3.5, -58, 0, 7, 1, dark);
  b.box('hall-roof', [0, 7.25, -32], [8, 0.5, 52], steel);
  // Each crusher drops to 1.2 m: stand and it pushes you; crouch or slide and you pass.
  const crushers: [number, number, number][] = [[-16, 1.4, 0.6], [-26, 1.1, 0.4], [-36, 1.7, 0.3], [-46, 0.9, 0.5]];
  crushers.forEach(([z, duration, wait], i) => {
    b.box(`crusher-${i}`, [0, 4.6, z], [5.6, 4.6, 3], orange);
    b.strip(`crusher-${i}-warn`, [0, 0.02, z], [5.6, 0.04, 3], hot, 1.2);
    b.mover(`crusher-${i}-stroke`, [`crusher-${i}`], [0, 4.6, z], [[0, -1.1, 0]], { duration, wait, ease: true });
  });
  b.strip('slide-hint', [0, 0.02, -10], [0.3, 0.04, 6], b.color, 2);
  b.end(0, 0, -63, 14, 10);
});

// 40 Glimpse (Quake's secrets: you see the prize from the main route long before you find the way to it)
define(40, 'Glimpse', (b) => {
  const cz = -28;
  b.floor('route', 0, 0, cz, 12, 44, gray);
  b.wall('route-w', -6.5, -6, -6.5, cz - 22, 0, 6, 1, dark);
  // East wall: a window 2 m up (too high to jump) onto the vault, and near the end a crawl hole hidden by crates.
  holedWall(b, 'route-e', 'z', 6.5, cz - 22, -6, 0, 6, [[cz, 8, 2, 3], [cz - 16, 3, 0, 2.4]], dark);
  b.floor('vault', 12, 0.6, cz, 10, 10, steel, 1.3);
  b.wall('vault-e', 17.5, cz + 5.5, 17.5, cz - 5.5, 0, 6, 1, dark);
  b.wall('vault-n', 7, cz - 5.5, 17, cz - 5.5, 0, 6, 1, dark);
  b.wall('vault-s', 7, cz + 5.5, 17, cz + 5.5, 0, 6, 1, dark);
  b.strip('vault-glow', [12, 5.8, cz], [10, 0.2, 0.2], palette[2], 2);
  b.pickup('vault-armor', 'heavyArmor', [12, 1.3, cz]);
  // The way in: the crawl hole behind the crates opens on a pad that throws you over the vault wall.
  const hz = cz - 16;
  b.floor('alcove', 9, 0, hz, 4, 3, dark);
  b.wall('alcove-e', 11, hz + 1.5, 11, hz - 1.5, 0, 2.4, 0.6, dark);
  for (const [i, y] of [[0, 0.5], [1, 1.5]] as [number, number][]) b.add({ id: `crate-${i}`, type: 'dynamicBox', position: [5.6, y, hz], size: [1, 1, 2.6], density: 0.4, color: orange });
  b.add({ id: 'alcove-pad', type: 'jumpPad', position: [9.4, 0.04, hz], radius: 0.9, target: b.at([12, 0.66, cz - 2]), apex: 9.5, guided: true, color: b.color });
  // Leave the vault through the window, back onto the route.
  b.add({ id: 'vault-hatch', type: 'jumpPad', position: [10.5, 0.64, cz + 1], target: b.at([1, 0.06, cz + 1]), apex: 2, guided: true, radius: 0.9, color: palette[2] });
  b.add({ id: 'route-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 0.05, cz - 10], count: 3, radius: 4, activation: 24, respawn: 25, aggro: 20 });
  b.end(0, 0, cz - 27, 12, 10);
});

// 41 Rooftops (JK's Nar Shaddaa: a vertical city where the route is roof to roof over a drop)
define(41, 'Rooftops', (b) => {
  const roof = (key: string, x: number, z: number, w: number, l: number, top: number, tint = steel) => {
    b.floor(key, x, top, z, w, l, tint, top + 30);
    b.strip(`${key}-edge`, [x, top + 0.02, z + l / 2 - 0.3], [w, 0.04, 0.3], b.color, 1.6);
  };
  roof('r1', 0, -11, 10, 10, 20);
  roof('r2', 2, -24, 8, 8, 18);
  roof('r3', -2, -35.5, 8, 8, 18);
  b.add({ id: 'r3-pad', type: 'jumpPad', position: [-2, 18.04, -37], radius: 1.3, target: b.at([10, 26.06, -50]), apex: 3, color: b.color });
  roof('r4', 10, -50, 8, 8, 26);
  b.add({ id: 'r4-antenna', type: 'cylinder', position: [12.5, 30, -52.5], radius: 0.25, height: 8, color: hot, glow: 1.4 });
  ramp(b, 'r4-slope', 10, 26, -54, 17, -68, 6, orange);
  roof('r5', 10, -77, 10, 14, 14);
  b.pickup('r5-health', 'health', [12, 14.5, -82]);
  b.enemy('r5-crimson', 'crimson', [6, 18, -84]);
  b.checkpoint('r5-cp', [10, 15.5, -78], [10, 3, 5], [10, 14.06, -78], 0);
  // A beam to the last roof, a long hop off its end down to a ledge, the finish.
  b.box('beam', [10, 13.85, -94.5], [0.7, 0.3, 21], orange);
  roof('r6', 10, -109, 8, 8, 14);
  roof('r7', 10, -121, 10, 10, 10);
  b.add(teleporter('finish', 'Return to selector', [10, 10, -124], 'selector-return', white, 0, 3));
  b.add({ id: 'street', type: 'killPlane', position: [0, -2, -70], size: [80, 140] });
  b.floor('street-glow', 0, -3, -70, 80, 140, dark, 0.5);
}, 20, 10);

// 42 Helix (JK's giant shafts: one long climb on a spiral around a core, with fliers watching from inside it)
define(42, 'Helix', (b) => {
  const cz = -44;
  const R = 15;
  const turns = 3;
  const perTurn = 8;
  const rise = 1.6; // per point
  const k = (4 / 3) * Math.tan(Math.PI / (2 * perTurn)) * R;
  const points: { p: Vec3; in: Vec3; out: Vec3 }[] = [];
  for (let i = 0; i <= turns * perTurn; i++) {
    const t = (i / perTurn) * Math.PI * 2;
    const y = 0.2 + i * rise;
    const tx = Math.cos(t);
    const tz = -Math.sin(t);
    const dy = rise / 3;
    points.push({ p: [R * Math.sin(t), y, R * Math.cos(t)], in: [-tx * k, -dy, -tz * k], out: [tx * k, dy, tz * k] });
  }
  b.floor('approach', 0, 0, -16, 10, 22);
  b.add({ id: 'ground', type: 'cylinder', position: [0, -0.35, cz], radius: R + 6, height: 0.7, color: gray });
  b.add({ id: 'helix', type: 'surfRamp', position: [0, 0, cz], profile: 'flat', halfWidth: 3, thickness: 0.6, shader: 'neon', color: b.color, points });
  const top = 0.2 + turns * perTurn * rise;
  b.add({ id: 'core', type: 'cylinder', position: [0, top / 2, cz], radius: 7, height: top + 4, color: dark });
  for (let i = 1; i <= turns; i++) b.add({ id: `core-band-${i}`, type: 'cylinder', position: [0, i * perTurn * rise - 3, cz], radius: 7.05, height: 0.3, color: b.color, glow: 1.6, solid: false });
  const fliers: [number, number][] = [[1.5, 9], [2.25, 19], [3, 29], [3.5, 34]];
  fliers.forEach(([turn, y], i) => {
    const t = turn * Math.PI * 2 + Math.PI / 2;
    b.enemy(`drone-${i}`, 'drone', [(R + 7) * Math.sin(t), y, cz + (R + 7) * Math.cos(t)], { activation: 26, aggro: 22 });
  });
  b.pickup('mid-armor', 'armor', [-R, 23.2, cz]);
  b.floor('summit', 0, top, cz + R + 6, 10, 8, steel);
  b.add(teleporter('finish', 'Return to selector', [0, top, cz + R + 8], 'selector-return', white, 180, 3));
});

// 43 Switchboard (Quake's teleporter puzzles: rooms that only connect through pads; read the colors to find the way)
define(43, 'Switchboard', (b) => {
  const rooms: Record<string, { at: [number, number]; tint: string }> = {
    a: { at: [0, -28], tint: white },
    b: { at: [-40, -72], tint: palette[0] },
    c: { at: [0, -72], tint: palette[1] },
    d: { at: [40, -72], tint: palette[2] },
    e: { at: [0, -116], tint: palette[3] },
  };
  for (const [key, { at: [x, z], tint }] of Object.entries(rooms)) {
    b.floor(`room-${key}`, x, 0, z, 18, 18, gray);
    if (key !== 'a') b.wall(`room-${key}-s`, x - 9.5, z + 9.5, x + 9.5, z + 9.5, 0, 5, 1, dark);
    b.wall(`room-${key}-n`, x - 9.5, z - 9.5, x + 9.5, z - 9.5, 0, 5, 1, dark);
    b.wall(`room-${key}-w`, x - 9.5, z - 9, x - 9.5, z + 9, 0, 5, 1, dark);
    b.wall(`room-${key}-e`, x + 9.5, z - 9, x + 9.5, z + 9, 0, 5, 1, dark);
    b.strip(`room-${key}-band`, [x, 4.6, z - 8.95], [18, 0.3, 0.1], tint, 2);
    b.strip(`room-${key}-band-w`, [x - 8.95, 4.6, z], [0.1, 0.3, 18], tint, 2);
    b.strip(`room-${key}-band-e`, [x + 8.95, 4.6, z], [0.1, 0.3, 18], tint, 2);
    if (key !== 'a') b.add(teleporter(`arrive-${key}`, `Room ${key.toUpperCase()}`, [x, 0, z + 6], '', tint, 0, 2.4));
  }
  b.add(teleporter('arrive-a', 'Room A', [0, 0, -22], '', white, 0, 2.4));
  // Pads take the color of the room they lead to. Wrong turns lead back to A; C is a dead end that only knows B.
  const pads: [string, string, number][] = [
    ['a', 'b', -5], ['a', 'c', 0], ['a', 'd', 5],
    ['b', 'a', -5], ['b', 'c', 0], ['b', 'e', 5],
    ['c', 'a', -4], ['c', 'b', 4],
    ['d', 'a', -5], ['d', 'c', 0], ['d', 'b', 5],
  ];
  for (const [from, to, dx] of pads) {
    const [x, z] = rooms[from].at;
    b.add(teleporter(`pad-${from}-${to}`, `To ${to.toUpperCase()}`, [x + dx, 0, z - 5], b.ref(`arrive-${to}`), rooms[to].tint, 0, 2.4));
  }
  // A hint at A: a line of the right color (D) on the floor.
  b.strip('hint-a', [2.5, 0.02, -28], [5, 0.04, 0.2], palette[2], 1.4);
  b.enemy('d-tripod', 'tripod', [44, 0.05, -76]);
  b.enemy('b-spider', 'spider', [-36, 0.05, -70]);
  b.end(0, 0, -122, 12, 4);
});

// 44 Collapse (JK: the level falls apart behind you; each tile you step on drops the one you left)
define(44, 'Collapse', (b) => {
  const tiles = 13;
  const z0 = -6;
  const len = 4;
  for (let i = 0; i < tiles; i++) {
    const z = z0 - len / 2 - i * len;
    if (i === 7) continue; // already gone: jump it
    b.floor(`tile-${i}`, 0, 0, z, 4, len - 0.15, i % 2 ? steel : gray, 0.5);
    if (i > 0 && i - 1 !== 7) {
      b.trigger(`step-${i}`, b.flag(`t${i}`), [0, 1, z], [4, 2, len - 0.4]);
      b.mover(`tile-${i - 1}-drop`, [`tile-${i - 1}`], [0, 0, z + len], [[0, -40, 0]], { mode: 'once', active: b.flag(`t${i}`), duration: 1.6, ease: true });
    }
    if (i === 8) {
      b.trigger(`step-${i}-b`, b.flag('t8'), [0, 1, z], [4, 2, len - 0.4]);
      b.mover('tile-6-drop', ['tile-6'], [0, 0, z + 2 * len], [[0, -40, 0]], { mode: 'once', active: b.flag('t8'), duration: 1.6, ease: true });
    }
  }
  // Re-arm: walking back onto the start deck raises every tile.
  for (let i = 1; i < tiles; i++) if (i !== 7) b.trigger(`rearm-${i}`, b.flag(`t${i}`), [0, 1, 6], [10, 2, 8], false);
  const farZ = z0 - tiles * len;
  b.end(0, 0, farZ - 5, 10, 10);
  b.add({ id: 'abyss', type: 'killPlane', position: [0, -12, -36], size: [40, 80] });
  b.floor('abyss-glow', 0, -14, -36, 40, 80, dark, 0.5);
  b.strip('abyss-line', [0, -13.9, -36], [0.3, 0.04, 70], hot, 1.4);
});

// 45 Crosswinds (Quake's currents and JK's water channels as push zones on a frictionless floor over lava).
// A push against your heading is cancelled by running, but a push to the side stays: steer against it, or jump it.
define(45, 'Crosswinds', (b) => {
  const L = 72;
  b.box('channel', [0, -0.35, -7 - L / 2], [8, 0.7, L + 2], dark, { surface: 'skate' } as Partial<EntityInput>);
  b.lava('gutter', 0, -8 - L / 2, 40, L + 4, -2);
  // Box edges catch the capsule like a surf ramp; kill planes just under the floor top beside it make the lip deadly.
  for (const sx of [-1, 1]) b.add({ id: `lip-${sx > 0 ? 'e' : 'w'}`, type: 'killPlane', position: [sx * 14, -0.06, -8 - L / 2], size: [20, L] });
  for (let i = 0; i < 6; i++) {
    const z = -16 - i * 11;
    const side = i % 2 ? 90 : -90; // alternate: toward the east gutter (-90), then the west (90)
    b.add({ id: `wind-${i}`, type: 'accelZone', position: [0, 0.15, z], rotation: [0, side, 0], size: [8, 0.3, 2], speed: 7, duration: 0.3, color: palette[0] });
    b.strip(`wind-${i}-arrow`, [side > 0 ? -2 : 2, 0.02, z], [3, 0.04, 0.3], palette[0], 1.6);
    // Grip islands (ordinary floor) between the winds: the only places that stop a slide.
    b.floor(`grip-${i}`, 0, 0.05, z - 5.5, 3, 2.5, gray, 0.4);
  }
  b.end(0, 0, -8 - L - 5, 8, 10);
});

// 46 Overwatch (Quake DM perches: a tower with the long gun over a courtyard; the courtyard is the other way through)
define(46, 'Overwatch', (b) => {
  const cz = -44;
  b.floor('approach', 0, 0, -14, 10, 16);
  b.floor('yard', 0, 0, cz, 44, 44, gray);
  b.wall('yard-w', -22.5, cz + 22, -22.5, cz - 22, 0, 6, 1, dark);
  b.wall('yard-e', 22.5, cz + 22, 22.5, cz - 22, 0, 6, 1, dark);
  holedWall(b, 'yard-n', 'x', cz - 22.5, -23, 23, 0, 6, [[0, 6, 0, 5]], dark);
  holedWall(b, 'yard-s', 'x', cz + 22.5, -23, 23, 0, 6, [[0, 8, 0, 5]], dark);
  for (const [i, x, z] of [[0, -10, -36], [1, 9, -50], [2, -4, -56], [3, 13, -34]] as number[][]) b.box(`cover-${i}`, [x, 1.1, z], [3, 2.2, 1.2], steel);
  // The tower: a pad at its foot, the long gun on top, and a pad that throws you over the yard to the exit.
  b.floor('tower', -12, 12, -14, 8, 8, steel, 12);
  b.add({ id: 'tower-pad', type: 'jumpPad', position: [0, 0.04, -14], radius: 1.2, target: b.at([-12, 12.06, -14]), apex: 3, color: b.color });
  b.pickup('long-gun', 'weapon', [-12, 12.5, -16], { weapon: 'zeroDay' } as Partial<EntityInput>);
  b.pickup('perch-shard', 'armorShard', [-14, 12.5, -12]);
  b.box('perch-parapet', [-12, 12.5, -18.25], [8, 1, 0.5], dark);
  b.add({ id: 'perch-zip', type: 'jumpPad', position: [-9.5, 12.04, -11.5], radius: 0.9, target: b.at([0, 0.06, cz - 26]), apex: 4, guided: true, color: palette[2] });
  b.add({ id: 'yard-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 0.05, cz - 4], count: 4, radius: 8, activation: 40, respawn: 25, aggro: 30 });
  b.enemy('yard-drone-a', 'drone', [-10, 7, cz - 10], { activation: 40 });
  b.enemy('yard-drone-b', 'drone', [10, 8, cz + 4], { activation: 40 });
  b.enemy('yard-tripod', 'tripod', [0, 0.05, cz - 16], { activation: 40 });
  b.end(0, 0, cz - 28, 12, 10);
});

// 47 Pillar Forest (JK's dark caverns: dense cover, short sightlines, things that hunt you between the pillars)
define(47, 'Pillar Forest', (b) => {
  const cz = -40;
  b.floor('ground', 0, 0, cz, 50, 50, dark);
  b.floor('approach', 0, 0, -11, 8, 10, dark);
  b.wall('rim-w', -25.5, cz + 25, -25.5, cz - 25, 0, 5, 1, steel);
  b.wall('rim-e', 25.5, cz + 25, 25.5, cz - 25, 0, 5, 1, steel);
  holedWall(b, 'rim-s', 'x', cz + 25.5, -26, 26, 0, 5, [[0, 6, 0, 4]], steel);
  holedWall(b, 'rim-n', 'x', cz - 25.5, -26, 26, 0, 5, [[18, 5, 0, 4]], steel);
  let seed = 4711;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const placed: [number, number, number][] = [];
  for (let tries = 0; placed.length < 42 && tries < 600; tries++) {
    const x = -22 + rand() * 44;
    const z = cz - 22 + rand() * 44;
    const r = 0.7 + rand() * 1.1;
    if (Math.hypot(x, z - (cz + 22)) < 6 || Math.hypot(x - 18, z - (cz - 22)) < 6) continue; // keep the doors clear
    if (placed.some(([px, pz, pr]) => Math.hypot(px - x, pz - z) < pr + r + 2.2)) continue;
    placed.push([x, z, r]);
  }
  placed.forEach(([x, z, r], i) => {
    const h = 6 + rand() * 6;
    b.add({ id: `pillar-${i}`, type: 'cylinder', position: [x, h / 2, z], radius: r, height: h, color: steel });
    if (i % 3 === 0) b.add({ id: `pillar-${i}-glow`, type: 'cylinder', position: [x, 0.15, z], radius: r + 0.06, height: 0.3, color: i % 2 ? b.color : palette[1], glow: 1.4, solid: false });
  });
  b.enemy('spider-a', 'spider', [-12, 0.05, cz - 6]);
  b.enemy('spider-b', 'spider', [10, 0.05, cz + 4]);
  b.enemy('spider-c', 'spider', [4, 0.05, cz - 16]);
  b.add({ id: 'crawlers', type: 'enemySpawn', enemy: 'crawler', position: [-8, 0.05, cz - 14], count: 3, radius: 5, activation: 30, respawn: 25, aggro: 14 });
  b.pickup('health-a', 'health', [-18, 0.5, cz + 18]);
  b.pickup('health-b', 'health', [16, 0.5, cz - 4]);
  b.end(18, 0, cz - 30, 8, 10);
});

// 48 Tram (JK's moving platforms through the city: ride a car around a loop, duck the bridge, hop the beam, jump off)
define(48, 'Tram', (b) => {
  b.floor('station-1', 0, 0, -4, 8, 4, steel);
  b.floor('car', 0, 0, -9, 5, 5, orange, 0.5);
  b.strip('car-rail-w', [-2.4, 0.03, -9], [0.15, 0.04, 5], hot, 1.6);
  b.strip('car-rail-e', [2.4, 0.03, -9], [0.15, 0.04, 5], hot, 1.6);
  b.mover('car-run', ['car'], [0, 0, -9], [[0, 0, -60], [30, 0, -60], [30, 0, 0]], { mode: 'loop', speed: 5, wait: 4 });
  // Track markers under the loop.
  for (const [key, x, z, w, l] of [['track-w', 0, -39, 0.4, 60], ['track-n', 15, -69, 30, 0.4], ['track-e', 30, -39, 0.4, 60], ['track-s', 15, -9, 30, 0.4]] as [string, number, number, number, number][]) {
    b.strip(key, [x, -3, z], [w, 0.1, l], b.color, 1.2);
  }
  // The low bridge: 1.3 m over the car, so stand and it sweeps you off; crouch to pass.
  b.box('bridge', [0, 1.7, -40], [12, 0.8, 2], steel);
  b.box('bridge-post-w', [-5.5, -3, -40], [1, 9.4, 1], steel);
  b.box('bridge-post-e', [5.5, -3, -40], [1, 9.4, 1], steel);
  b.strip('bridge-warn', [0, 1.28, -39], [5, 0.04, 0.1], hot, 2);
  // The beam: knee high across the far side; jump it.
  b.box('beam', [15, 0.45, -69], [1, 0.5, 8], orange);
  b.box('beam-post-n', [15, -3, -73.5], [1, 7.4, 1], steel);
  b.box('beam-post-s', [15, -3, -64.5], [1, 7.4, 1], steel);
  // Station 2 off the far corner: jump off as the car passes.
  b.floor('station-2', 36, 0, -69, 6, 6, steel);
  b.end(36, 0, -79, 6, 8);
  b.add({ id: 'void', type: 'killPlane', position: [15, -8, -40], size: [70, 90] });
  b.floor('void-glow', 15, -9, -40, 70, 90, dark, 0.5);
});

// 49 Sprint Door (Quake's timed doors: the switch is here, the door is down there, and it doesn't wait)
define(49, 'Sprint Door', (b) => {
  const L = 44;
  b.floor('hall', 0, 0, -7 - L / 2, 8, L + 2, gray);
  b.wall('hall-w', -4.5, -8, -4.5, -8 - L, 0, 6, 1, dark);
  b.wall('hall-e', 4.5, -8, 4.5, -8 - L, 0, 6, 1, dark);
  b.switchPost('start-switch', 2.5, 0, -6.5, 180, 'far-door', 'Open the far door');
  for (const [i, z] of [[0, -20], [1, -34]] as number[][]) {
    b.box(`hurdle-${i}`, [0, 0.25, z], [8, 0.5, 0.4], orange);
    b.strip(`hurdle-${i}-glow`, [0, 0.52, z], [8, 0.04, 0.4], hot, 1.6);
  }
  for (let k = 1; k <= 4; k++) b.strip(`pace-${k}`, [0, 0.02, -8 - k * (L / 5)], [8, 0.04, 0.3], b.color, 1.4);
  b.add({ id: 'far-door', type: 'door', position: [0, 0, -8 - L], size: [8, 6, 0.6], color: orange, stayOpen: 5.2, lights: [b.ref('door-light')] });
  b.strip('door-light', [0, 6.2, -8 - L + 0.4], [8, 0.2, 0.2], hot, 2);
  b.end(0, 0, -8 - L - 6, 10, 10);
});

// 50 Piston Alley (Quake's pushers: walls that shove you into the trench beside the path)
define(50, 'Piston Alley', (b) => {
  const L = 60;
  b.floor('lane', -2.75, 0, -7 - L / 2, 7.5, L + 2, gray);
  b.lava('trench', 2.5, -8 - L / 2, 3, L, -1.5);
  b.wall('trench-far', 4.5, -8, 4.5, -8 - L, -2, 7, 1, dark);
  b.add({ id: 'trench-lip', type: 'killPlane', position: [2.5, -0.06, -8 - L / 2], size: [3, L] });
  b.wall('piston-wall', -6.5, -8, -6.5, -8 - L, 0, 6, 1, dark);
  const pistons = 7;
  for (let i = 0; i < pistons; i++) {
    const z = -14 - i * 7.5;
    b.box(`piston-${i}`, [-5, 1.5, z], [3, 3, 3], i % 2 ? orange : steel);
    b.strip(`piston-${i}-face`, [-3.48, 1.5, z], [0.04, 2.6, 2.6], hot, 1.2);
    b.mover(`piston-${i}-stroke`, [`piston-${i}`], [-5, 1.5, z], [[6, 0, 0]], { duration: 0.5, wait: 1 + (i % 3) * 0.45, ease: true });
    // Safe pockets between pistons, set back against the wall.
    if (i < pistons - 1) b.strip(`pocket-${i}`, [-5, 0.02, z - 3.75], [3, 0.04, 2.4], b.color, 0.8);
  }
  b.end(-1.5, 0, -8 - L - 5, 8, 10);
});

// 51 Surf Bowl (Quake DM's round arenas as an octagon of surf plates around a pillar; ride the walls to reach the top)
define(51, 'Surf Bowl', (b) => {
  const cz = -26;
  const inner = 8;
  const L = 10;
  const tilt = 55;
  const t = (tilt * Math.PI) / 180;
  const outer = inner + L * Math.cos(t);
  const w = 2 * outer * Math.tan(Math.PI / 8) + 0.4;
  for (let k = 0; k < 8; k++) {
    const phi = (k * Math.PI) / 4;
    const rc = inner + (L / 2) * Math.cos(t) + 0.3 * Math.sin(t);
    const yc = (L / 2) * Math.sin(t) - 0.3 * Math.cos(t);
    b.box(`plate-${k}`, [rc * Math.sin(phi), yc, cz + rc * Math.cos(phi)], [w, 0.6, L], k % 2 ? steel : gray, { rotation: [-tilt, k * 45, 0] } as Partial<EntityInput>);
  }
  b.floor('approach', 0, 10, -9, 6, 6, steel);
  b.lava('pit', 0, cz, 18, 18, -0.4);
  // Dropping in from the deck gives no speed along the wall: a kick on the entry plate sends you around it.
  b.add({ id: 'entry-kick', type: 'accelZone', position: [0, 5.5, cz + outer - 3.5], rotation: [0, -90, 0], size: [6, 5, 5], speed: 15, duration: 0.4, color: b.color });
  // Kicks on three more plates along the way around keep a rider going (counter-clockwise seen from above).
  for (const k of [2, 4, 6]) {
    const phi = (k * Math.PI) / 4;
    const rm = inner + (L / 2) * Math.cos(t);
    b.add({ id: `kick-${k}`, type: 'accelZone', position: [rm * Math.sin(phi), 4.5, cz + rm * Math.cos(phi)], rotation: [0, k * 45 - 90, 0], size: [6, 5, 5], speed: 12, duration: 0.4, color: b.color });
  }
  b.add({ id: 'pillar', type: 'cylinder', position: [0, 3, cz], radius: 2.2, height: 6, color: dark });
  b.add({ id: 'pillar-ring', type: 'cylinder', position: [0, 6.05, cz], radius: 2.2, innerRadius: 1.8, height: 0.1, color: b.color, glow: 2, solid: false });
  b.pickup('mega', 'megaHealth', [0, 6.5, cz]);
  b.add({ id: 'pillar-pad', type: 'jumpPad', position: [0, 6.04, cz - 1], radius: 0.8, target: b.at([0, 9.06, cz - outer - 4]), apex: 2, color: palette[2] });
  b.floor('rim-exit', 0, 9, cz - outer - 4, 10, 6, steel);
  b.add({ id: 'outside', type: 'killPlane', position: [0, -3, cz - 6], size: [60, 60] });
  b.end(0, 9, cz - outer - 12, 10, 10);
}, 10, 10);

// 52 Paternoster (JK's industrial lifts: a chain of open cars going up one side and down the other, never stopping)
define(52, 'Paternoster', (b) => {
  const z = -18;
  const H = 24;
  const corners: [number, number][] = [[-3, 0], [-3, H], [3, H], [3, 0]];
  const seg = corners.map((c, i) => { const d = corners[(i + 1) % 4]; return Math.hypot(d[0] - c[0], d[1] - c[1]); });
  const total = seg.reduce((a, v) => a + v, 0);
  const cars = 6;
  for (let i = 0; i < cars; i++) {
    let d = (i * total) / cars + 1;
    let k = 0;
    while (d > seg[k]) d -= seg[k++];
    const [cx0, cy0] = corners[k];
    const [cx1, cy1] = corners[(k + 1) % 4];
    const f = d / seg[k];
    const p: [number, number] = [cx0 + (cx1 - cx0) * f, cy0 + (cy1 - cy0) * f];
    const path: Vec3[] = [1, 2, 3, 4].map((j) => { const c = corners[(k + j) % 4]; return [c[0] - p[0], c[1] - p[1], 0]; });
    b.floor(`car-${i}`, p[0], p[1], z, 4, 4, i % 2 ? orange : steel, 0.4);
    b.mover(`car-${i}-chain`, [`car-${i}`], [p[0], p[1], z], path, { mode: 'loop', speed: 2, wait: 0, ease: false });
  }
  b.floor('pit', 0, -3, z, 12, 8, dark);
  b.floor('approach', -3, 0, -11, 6, 10);
  b.wall('back', -6, z - 2.6, 6, z - 2.6, -3, H + 6, 1, dark);
  for (let k = 1; k <= 5; k++) b.strip(`floor-mark-${k}`, [0, k * 4, z - 2.05], [12, 0.15, 0.1], b.color, 1.6);
  b.enemy('crimson', 'crimson', [-10, 14, z + 4]);
  b.floor('ledge-mid', -8, 12, z, 4, 4, steel);
  b.pickup('ledge-mid-armor', 'armor', [-8, 12.5, z]);
  b.floor('top-ledge', -8, H, z, 4, 4, steel);
  b.floor('top-walk', -8, H, z - 9, 4, 14, steel);
  b.end(-8, H, z - 20, 8, 8);
});

// 53 Piano Keys (rising and falling columns at different tempos; hop up the high notes to the exit)
define(53, 'Piano Keys', (b) => {
  const cols = 5;
  const rows = 5;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c - 2) * 3.4;
      const z = -10 - r * 3.4;
      const key = `key-${r}-${c}`;
      const black = (r + c) % 2 === 1;
      b.box(key, [x, -5, z], [3, 10, 3], black ? dark : steel);
      b.strip(`${key}-top`, [x, 0.02, z], [2.6, 0.04, 2.6], black ? palette[1] : b.color, 0.8);
      const duration = 1.6 + ((r * 7 + c * 3) % 5) * 0.45;
      b.mover(`${key}-note`, [key, `${key}-top`], [x, 0, z], [[0, 1.2 + r * 1.2, 0]], { duration, wait: 0.4 + (c % 3) * 0.3, ease: true });
    }
  }
  b.floor('approach', 0, 0, -7, 6, 2.4);
  b.floor('exit-ledge', 0, 6.8, -10 - rows * 3.4 - 1, 16, 4, steel);
  b.end(0, 6.8, -10 - rows * 3.4 - 8, 10, 10);
  b.add({ id: 'pit', type: 'killPlane', position: [0, -4, -22], size: [30, 30] });
  b.floor('pit-glow', 0, -5, -22, 30, 30, dark, 0.5);
});

// 54 Counterweight (two linked lifts: whichever you stand on at the bottom rises and the other sinks)
define(54, 'Counterweight', (b) => {
  const z = -20;
  const H = 12;
  const up = b.flag('a-up');
  b.floor('approach', 0, 0, -11.5, 16, 11);
  b.floor('lift-a', -4, 0, z, 4, 4, orange, 0.5);
  b.floor('lift-b', 4, H, z, 4, 4, palette[1], 0.5);
  b.mover('lift-a-move', ['lift-a'], [-4, 0, z], [[0, H, 0]], { mode: 'once', active: up, duration: 3, ease: true });
  b.mover('lift-b-move', ['lift-b'], [4, H, z], [[0, -H, 0]], { mode: 'once', active: up, duration: 3, ease: true });
  b.trigger('call-a', up, [-4, 1, z], [3.6, 2, 3.6], true);
  b.trigger('call-b', up, [4, 1, z], [3.6, 2, 3.6], false);
  b.add({ id: 'cable-a', type: 'cylinder', position: [-4, H / 2 + 4, z], radius: 0.08, height: H + 8, color: hot, glow: 1.2, solid: false });
  b.add({ id: 'cable-b', type: 'cylinder', position: [4, H / 2 + 4, z], radius: 0.08, height: H + 8, color: hot, glow: 1.2, solid: false });
  b.box('pulley', [0, H + 8, z], [10, 0.6, 0.6], steel);
  b.floor('shaft-floor', 0, -0.6, z, 14, 6, dark);
  // Ride A up: it's a dead end on the west, except you can now see the east ledge is where B was.
  b.floor('west-ledge', -9, H, z, 6, 4, steel);
  b.pickup('west-shard', 'armorShard', [-9, H + 0.5, z]);
  // Drop onto B (now down): it rises, A sinks, and the east ledge leads out.
  b.floor('east-ledge', 9, H, z, 6, 4, steel);
  b.floor('east-walk', 9, H, z - 9, 4, 14, steel);
  b.end(9, H, z - 21, 8, 10);
  b.wall('back', -12, z - 2.6, 12, z - 2.6, -1, H + 9, 1, dark);
});

// 55 Alarm Vault (Quake: taking the prize changes the level; the way in shuts and a new way out opens)
define(55, 'Alarm Vault', (b) => {
  const cz = -28;
  const alarm = b.flag('alarm');
  b.floor('hall', 0, 0, -12, 8, 12);
  b.floor('vault', 0, 0, cz, 20, 20, gray);
  b.wall('vault-w', -10.5, cz + 10, -10.5, cz - 10, 0, 7, 1, dark);
  holedWall(b, 'vault-s', 'x', cz + 10.5, -11, 11, 0, 7, [[0, 6, 0, 5]], dark);
  holedWall(b, 'vault-n', 'x', cz - 10.5, -11, 11, 0, 7, [[6, 4, 0, 4]], dark);
  holedWall(b, 'vault-e', 'z', 10.5, cz - 11, cz + 11, 0, 7, [[cz - 4, 3, 0, 3], [cz + 4, 3, 0, 3]], dark);
  b.add({ id: 'altar', type: 'cylinder', position: [0, 0.125, cz], radius: 1.6, height: 0.25, color: steel });
  b.pickup('prize', 'heavyArmor', [0, 0.8, cz]);
  b.trigger('lift-prize', alarm, [0, 1.5, cz], [3.2, 3, 3.2], true);
  // The way in shuts, the north exit's shutter rises.
  b.box('in-shutter', [0, 7.5, cz + 10.5], [6.4, 5, 1.2], hot);
  b.mover('in-shutter-drop', ['in-shutter'], [0, 7.5, cz + 10.5], [[0, -5, 0]], { mode: 'once', active: alarm, duration: 0.6, ease: true });
  b.box('out-shutter', [6, 2, cz - 10.5], [4.4, 4, 1.2], hot);
  b.mover('out-shutter-rise', ['out-shutter'], [6, 2, cz - 10.5], [[0, 4.2, 0]], { mode: 'once', active: alarm, duration: 4, wait: 0 });
  // Closets in the east wall hold the response; it exists only once the alarm is on.
  for (const [i, dz] of [[0, -4], [1, 4]] as number[][]) {
    b.floor(`closet-${i}`, 13, 0, cz + dz, 4, 4, dark);
    b.wall(`closet-${i}-back`, 15.5, cz + dz - 2, 15.5, cz + dz + 2, 0, 4, 1, dark);
    b.add({ id: `response-${i}`, type: 'enemySpawn', enemy: 'crawler', position: [13, 0.05, cz + dz], count: 2, radius: 1, activation: 40, respawn: 0, aggro: 40, when: alarm } as EntityInput);
  }
  b.enemy('response-drone', 'drone', [0, 6, cz - 6], { when: alarm, activation: 40, aggro: 40 } as Partial<EntityInput>);
  for (const side of [-1, 1]) {
    b.strip(`calm-${side}`, [side * 9.9, 6.6, cz], [0.1, 0.2, 20], white, 1.6, `!${alarm}`);
    b.strip(`alarm-${side}`, [side * 9.9, 6.6, cz], [0.1, 0.2, 20], hot, 2.4, alarm);
  }
  b.floor('north-hall', 6, 0, cz - 16, 4, 11);
  b.end(6, 0, cz - 26, 8, 10);
  b.trigger('rearm', alarm, [0, 1, 6], [10, 2, 8], false);
});

/** Bezier points through `pts` with smooth handles (Catmull-Rom tangents), for curves that pass through given spots. */
function smoothPoints(pts: Vec3[]): { p: Vec3; in: Vec3; out: Vec3 }[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const c = pts[Math.min(pts.length - 1, i + 1)];
    const span = i === 0 || i === pts.length - 1 ? 1 : 2;
    const h: Vec3 = [((c[0] - a[0]) / span) / 3, ((c[1] - a[1]) / span) / 3, ((c[2] - a[2]) / span) / 3];
    return { p, in: [-h[0], -h[1], -h[2]], out: h };
  });
}

// 56 Sneak (JK's stormtrooper yards: guards walk a beat with short eyes; stay in the dark lanes between the crates)
define(56, 'Sneak', (b) => {
  const cz = -38;
  b.floor('approach', 0, 0, -11, 8, 10, dark);
  b.floor('yard', 0, 0, cz, 40, 44, dark);
  b.wall('yard-w', -20.5, cz + 22, -20.5, cz - 22, 0, 5, 1, steel);
  b.wall('yard-e', 20.5, cz + 22, 20.5, cz - 22, 0, 5, 1, steel);
  holedWall(b, 'yard-s', 'x', cz + 22.5, -21, 21, 0, 5, [[0, 5, 0, 4]], steel);
  holedWall(b, 'yard-n', 'x', cz - 22.5, -21, 21, 0, 5, [[-14, 5, 0, 4]], steel);
  // The beat: a lit square the guards walk; crate stacks make dark lanes across it.
  const beat: [number, number][] = [[-12, 12], [12, 12], [12, -12], [-12, -12]];
  beat.forEach(([x, z], i) => {
    const [nx, nz] = beat[(i + 1) % 4];
    b.add({ id: `wp-${i}`, type: 'waypoint', position: [x, 0.5, cz + z], next: b.ref(`wp-${(i + 1) % 4}`), wait: 1.5 });
    b.strip(`beat-${i}`, [(x + nx) / 2, 0.02, cz + (z + nz) / 2], [Math.abs(nx - x) + 3, 0.04, Math.abs(nz - z) + 3], palette[2], 0.35);
  });
  b.add({ id: 'guard-drone', type: 'enemySpawn', enemy: 'drone', position: [-12, 3, cz + 12], count: 1, radius: 0, activation: 50, respawn: 30, patrol: b.ref('wp-0'), aggro: 9 });
  b.add({ id: 'guard-walker', type: 'enemySpawn', enemy: 'crawler', position: [12, 0.05, cz - 12], count: 2, radius: 1, activation: 50, respawn: 30, patrol: b.ref('wp-2'), aggro: 8 });
  for (const [i, x, z, h] of [[0, -6, -16, 2.6], [1, 6, -16, 2.6], [2, -16, -30, 3.4], [3, 16, -30, 3.4], [4, -6, -46, 2.6], [5, 6, -46, 2.6], [6, 0, -38, 4], [7, -16, -48, 3], [8, 16, -48, 3]] as number[][]) {
    b.box(`stack-${i}`, [x, h / 2, z], [3, h, 3], orange);
  }
  b.pickup('reward', 'megaHealth', [0, 4.5, cz]);
  b.floor('approach-n', -14, 0, cz - 26.5, 6, 9, dark);
  b.end(-14, 0, cz - 36, 8, 10);
});

// 57 Wraparound (portals in a room's side walls joined to each other: walk out east, come in west)
define(57, 'Wraparound', (b) => {
  const cz = -26;
  const W = 20;
  const D = 16;
  b.floor('hall', 5, 0, -12, 4, 12);
  b.floor('room', 0, 0, cz, W, D, gray);
  holedWall(b, 'room-s', 'x', cz + D / 2 + 0.5, -W / 2, W / 2, 0, 5, [[5, 4, 0, 4]], dark);
  holedWall(b, 'room-n', 'x', cz - D / 2 - 0.5, -W / 2, W / 2, 0, 5, [[-5, 4, 0, 4]], dark);
  // A wall splits the room: the only way from the east half to the west half is out through the east wall.
  b.wall('divider', 0, cz + D / 2, 0, cz - D / 2, 0, 5, 1, steel);
  b.add({ id: 'wrap-east', type: 'portal', position: [W / 2, 2.5, cz], rotation: [0, 270, 0], size: [D, 5], target: b.ref('wrap-west'), viewDistance: 60 });
  b.add({ id: 'wrap-west', type: 'portal', position: [-W / 2, 2.5, cz], rotation: [0, 270, 0], size: [D, 5], target: b.ref('wrap-east'), viewDistance: 60 });
  for (const sx of [-1, 1]) {
    b.box(`lintel-${sx > 0 ? 'e' : 'w'}`, [sx * (W / 2), 5.3, cz], [0.6, 0.6, D + 2], b.color, { glow: 1.2, solid: false } as Partial<EntityInput>);
  }
  b.enemy('spider', 'spider', [-5, 0.05, cz]);
  b.pickup('east-health', 'health', [6, 0.5, cz - 5]);
  b.floor('exit-hall', -5, 0, cz - D / 2 - 6, 4, 11);
  b.end(-5, 0, cz - D / 2 - 16, 8, 10);
});

// 58 Corkscrew (CS surf around a tower: a two-sided surf ramp spiraling down two turns)
define(58, 'Corkscrew', (b) => {
  const cz = -44;
  const R = 16;
  const per = 8;
  const turns = 2;
  const drop = 1.8;
  const ridge = 4 * Math.tan((58 * Math.PI) / 180); // the surf profile's base is on the curve, its ridge this far above
  const top = 37 - 2 - ridge;
  const t0 = Math.PI / 2; // start on the east side heading north (-Z), the way you arrive
  const k = (4 / 3) * Math.tan(Math.PI / (2 * per)) * R;
  const points: { p: Vec3; in: Vec3; out: Vec3 }[] = [];
  for (let i = 0; i <= turns * per; i++) {
    const t = t0 + (i / per) * Math.PI * 2;
    const tx = Math.cos(t);
    const tz = -Math.sin(t);
    points.push({ p: [R * Math.sin(t), top - i * drop, R * Math.cos(t)], in: [-tx * k, drop / 3, -tz * k], out: [tx * k, -drop / 3, tz * k] });
  }
  // A straight lead-in under the end of the chute, so the drop lands on the ridge, not against the wedge's end.
  points.unshift({ p: [R, top + 0.8, 12], in: [0, 0, 4], out: [0, -0.27, -4] });
  b.add({ id: 'tower', type: 'cylinder', position: [0, (top + 12) / 2, cz], radius: 7, height: top + 12, color: dark });
  for (let i = 0; i < 6; i++) b.add({ id: `tower-band-${i}`, type: 'cylinder', position: [0, 3 + i * 6, cz], radius: 7.05, height: 0.3, color: b.color, glow: 1.6, solid: false });
  b.add({ id: 'screw', type: 'surfRamp', position: [0, 0, cz], profile: 'surf', halfWidth: 4, angle: 58, color: b.color, points });
  // From the start deck east along a bridge, then north down a chute that drops you onto the ridge heading along it.
  b.floor('bridge', 8, 37, -10, 20, 8, steel);
  b.floor('chute', R, 37, -26, 4, 24, steel);
  b.strip('chute-line', [R, 37.02, -26], [0.3, 0.04, 24], b.color, 1.6);
  b.floor('runout', R, 0, cz - 12, 10, 16, gray);
  b.add(teleporter('finish', 'Return to selector', [R, 0, cz - 17], 'selector-return', white, 0, 4));
  b.add({ id: 'catch', type: 'killPlane', position: [0, -4, cz], size: [70, 70] });
  b.floor('catch-glow', 0, -5, cz, 70, 70, dark, 0.5);
}, 37, 8);

// 59 Waterslide (JK's Sulon flumes: a skate halfpipe snaking downhill into a pool)
define(59, 'Waterslide', (b) => {
  const pts: Vec3[] = [[0, 18, -5], [0, 15.5, -22], [5, 12.5, -38], [0, 9.5, -54], [-5, 6.5, -70], [0, 3.5, -84], [0, 1.6, -92]];
  b.add({ id: 'flume', type: 'surfRamp', position: [0, 0, 0], profile: 'halfpipe', halfWidth: 3, depth: 3.5, surface: 'skate', shader: 'neon', color: b.color, points: smoothPoints(pts) });
  // The pool: a basin the water fills, steps out on the far side.
  const pz = -106;
  const pl = 34;
  b.floor('pool-floor', 0, -3, pz, 22, pl, dark);
  b.wall('pool-w', -11.5, pz + pl / 2, -11.5, pz - pl / 2, -3, 3.4, 1, steel);
  b.wall('pool-e', 11.5, pz + pl / 2, 11.5, pz - pl / 2, -3, 3.4, 1, steel);
  b.wall('pool-s', -11.5, pz + pl / 2 + 0.5, 11.5, pz + pl / 2 + 0.5, -3, 3.4, 1, steel);
  b.wall('pool-n', -11.5, pz - pl / 2 - 0.5, 11.5, pz - pl / 2 - 0.5, -3, 3.4, 1, steel);
  b.add({ id: 'pool', type: 'water', position: [0, -0.2, pz], maxRadius: 30, cell: 1 });
  for (let k = 0; k < 4; k++) b.floor(`steps-${k}`, 0, -2.2 + k * 0.6, pz - pl / 2 + 2 - k * 0.01, 6, 3 - k * 0.5, steel);
  b.floor('deck-out', 0, 0.4, pz - pl / 2 - 3, 10, 6, steel);
  b.end(0, 0.4, pz - pl / 2 - 11, 10, 10);
  b.add({ id: 'spill', type: 'killPlane', position: [0, -4, -50], size: [60, 120] });
}, 18, 8);

// 60 Fortify (Quake's arena as a weapon: step in and the room rebuilds itself for the fight)
define(60, 'Fortify', (b) => {
  const cz = -32;
  const fight = b.flag('fight');
  b.floor('approach', 0, 0, -10, 8, 8);
  b.floor('arena', 0, 0, cz, 36, 36, gray);
  b.wall('arena-w', -18.5, cz + 18, -18.5, cz - 18, 0, 6, 1, dark);
  b.wall('arena-e', 18.5, cz + 18, 18.5, cz - 18, 0, 6, 1, dark);
  holedWall(b, 'arena-s', 'x', cz + 18.5, -19, 19, 0, 6, [[0, 6, 0, 5]], dark);
  holedWall(b, 'arena-n', 'x', cz - 18.5, -19, 19, 0, 6, [[0, 6, 0, 5]], dark);
  b.trigger('enter', fight, [0, 1.5, cz + 10], [12, 3, 4], true);
  // Cover rises out of the floor in a ring, the entrance shuts behind you; health appears in the corners.
  const cover: [number, number, number, number][] = [[-8, -6, 4, 1.2], [8, -6, 4, 1.2], [-8, 6, 1.2, 4], [8, 6, 1.2, 4], [0, -12, 6, 1.2], [-13, 0, 1.2, 5], [13, 0, 1.2, 5]];
  cover.forEach(([x, z, w, l], i) => {
    b.box(`cover-${i}`, [x, -1.6, cz + z], [w, 3, l], orange);
    b.mover(`cover-${i}-rise`, [`cover-${i}`], [x, -1.6, cz + z], [[0, 3.1, 0]], { mode: 'once', active: fight, duration: 1.2 + i * 0.15, ease: true });
  });
  b.box('gate', [0, 8.6, cz + 18.5], [6.4, 5, 1.2], hot);
  b.mover('gate-drop', ['gate'], [0, 8.6, cz + 18.5], [[0, -6.1, 0]], { mode: 'once', active: fight, duration: 0.5, ease: true });
  b.add({ id: 'wave-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 0.05, cz - 10], count: 5, radius: 6, activation: 50, respawn: 0, aggro: 50, when: fight } as EntityInput);
  b.add({ id: 'wave-drones', type: 'enemySpawn', enemy: 'drone', position: [0, 6, cz - 4], count: 2, radius: 8, activation: 50, respawn: 0, aggro: 50, when: fight } as EntityInput);
  for (const [i, x, z] of [[0, -15, -15], [1, 15, -15], [2, -15, 15], [3, 15, 15]] as number[][]) b.pickup(`corner-${i}`, 'health', [x, 0.5, cz + z], { when: fight } as Partial<EntityInput>);
  b.floor('exit-hall', 0, 0, cz - 23, 6, 10);
  b.end(0, 0, cz - 33, 10, 10);
  b.trigger('rearm', fight, [0, 1, 6], [10, 2, 8], false);
});

// 61 Pad Chain (Quake's jump pads as a pinball: each landing is on the next pad, so one step in rides you to the top)
define(61, 'Pad Chain', (b) => {
  const z0 = -16;
  const ledges: Vec3[] = [[0, 0, z0], [-7, 5, z0 - 8], [7, 10, z0 - 14], [-7, 15, z0 - 20], [7, 20, z0 - 26], [0, 25, z0 - 34]];
  b.floor('approach', 0, 0, -10, 6, 8);
  ledges.forEach(([x, y, z], i) => {
    b.floor(`ledge-${i}`, x, y, z, 4, 4, i % 2 ? steel : gray, y + 1);
    if (i < ledges.length - 1) {
      const [nx, ny, nz] = ledges[i + 1];
      b.add({ id: `pad-${i}`, type: 'jumpPad', position: [x, y + 0.04, z], radius: 1.1, target: b.at([nx, ny + 0.06, nz]), apex: 2.5, guided: true, color: i % 2 ? palette[0] : palette[2] });
    }
  });
  // Ledge 2 has a second pad off to the side: a detour to an armor perch and back into the chain.
  b.floor('perch', 16, 13, z0 - 14, 4, 4, steel, 14);
  b.add({ id: 'detour', type: 'jumpPad', position: [8.4, 10.04, z0 - 12.6], radius: 0.6, target: b.at([16, 13.06, z0 - 14]), apex: 1.5, guided: true, color: palette[1] });
  b.pickup('perch-armor', 'armor', [16, 13.5, z0 - 15]);
  b.add({ id: 'perch-return', type: 'jumpPad', position: [16, 13.04, z0 - 13], radius: 0.7, target: b.at([-7, 15.06, z0 - 20]), apex: 3, guided: true, color: palette[1] });
  b.end(0, 25, z0 - 43, 8, 10);
  b.add({ id: 'floor-glow', type: 'box', position: [0, -2, z0 - 18], size: [30, 0.5, 50], color: dark });
  b.add({ id: 'pit', type: 'killPlane', position: [0, -1, z0 - 18], size: [30, 50] });
});

// 62 Flood Room (Quake's water levels: open the valve and the room fills, carrying you up to the door near the ceiling)
define(62, 'Flood Room', (b) => {
  const cz = -24;
  const flooded = b.flag('flooded');
  // You drop in from a walkway at the top of the walls: the room has no door at the bottom for the water to leak out of.
  b.floor('walkway', 0, 10, -11, 4, 10, steel);
  b.floor('room', 0, 0, cz, 18, 18, gray);
  b.wall('room-w', -9.5, cz + 9.5, -9.5, cz - 9.5, 0, 10, 1, steel);
  b.wall('room-e', 9.5, cz + 9.5, 9.5, cz - 9.5, 0, 10, 1, steel);
  b.wall('room-s', -9, cz + 9.5, 9, cz + 9.5, 0, 10, 1, steel);
  holedWall(b, 'room-n', 'x', cz - 9.5, -9, 9, 0, 10, [[4, 3, 6.9, 3]], steel);
  b.switchPost('valve', -6, 0, cz - 6, 0, '', 'Open the valve', { flag: flooded } as Partial<EntityInput>);
  b.add({ id: 'flood', type: 'water', position: [0, 6.8, cz], maxRadius: 14, cell: 1, when: flooded } as EntityInput);
  // Solid to the floor, its face on a fill-cell boundary (cells are 1 m around the water's position): a cell the face
  // cuts through reads the ledge top and leaves a dry strip in front of it that drops swimmers to the floor.
  b.floor('high-ledge', 4, 6.6, cz - 7.25, 6, 3.5, steel, 6.6);
  for (let k = 1; k <= 3; k++) b.strip(`level-${k}`, [0, k * 2.2, cz - 8.95], [18, 0.12, 0.1], b.color, 1.6);
  b.floor('out-hall', 4, 6.9, cz - 15, 3, 10);
  b.end(4, 6.9, cz - 25, 8, 10);
  b.trigger('rearm', flooded, [0, 11, 6], [10, 2, 8], false);
}, 10, 8);

// 63 Shaft Climb (moving platforms stacked up a shaft, each sliding across at its own pace; hop up the stack)
define(63, 'Shaft Climb', (b) => {
  const cz = -22;
  const n = 15;
  const step = 1.3;
  b.floor('hall', 0, 0, -10.5, 4, 9);
  b.floor('bottom', 0, 0, cz, 14, 14, dark);
  b.wall('shaft-w', -7.5, cz + 7.5, -7.5, cz - 7.5, 0, n * step + 6, 1, dark);
  b.wall('shaft-e', 7.5, cz + 7.5, 7.5, cz - 7.5, 0, n * step + 6, 1, dark);
  b.wall('shaft-n', -7, cz - 7.5, 7, cz - 7.5, 0, n * step + 1.2, 1, dark);
  b.floor('top-ledge', 0, n * step + 1.2, cz - 5.75, 14, 2.5, steel);
  holedWall(b, 'shaft-s', 'x', cz + 7.5, -8, 8, 0, n * step + 6, [[0, 3, 0, 3]], dark);
  for (let i = 1; i <= n; i++) {
    const y = i * step;
    const alongX = i % 2 === 1;
    const lane = ((i >> 1) % 2 ? 1 : -1) * 2.2;
    const pos: Vec3 = alongX ? [-4, y, cz + lane] : [lane, y, cz - 4];
    b.floor(`step-${i}`, pos[0], y, pos[2], 3, 3, i % 3 === 0 ? orange : steel, 0.4);
    b.mover(`step-${i}-slide`, [`step-${i}`], pos, [alongX ? [8, 0, 0] : [0, 0, 8]], { duration: 2 + (i % 4) * 0.6, wait: 0.5, ease: true });
  }
  b.floor('top', 0, n * step + 1.2, cz - 10, 14, 5, steel);
  b.end(0, n * step + 1.2, cz - 17.5, 8, 10);
});

// 64 Bigger Inside (a hut whose front door leads into a long hall elsewhere, whose far door leads out of the hut's back)
define(64, 'Bigger Inside', (b) => {
  const hz = -20;
  b.floor('path', 0, 0, -11.5, 4, 11);
  b.floor('hut-floor', 0, 0, hz, 7, 6, gray);
  b.wall('hut-w', -3.5, hz + 3, -3.5, hz - 3, 0, 4, 1, steel);
  b.wall('hut-e', 3.5, hz + 3, 3.5, hz - 3, 0, 4, 1, steel);
  holedWall(b, 'hut-front', 'x', hz + 3, -4, 4, 0, 4, [[0, 3, 0, 3]], steel);
  holedWall(b, 'hut-back', 'x', hz - 3, -4, 4, 0, 4, [[0, 3, 0, 3]], steel);
  b.box('hut-roof', [0, 4.25, hz], [8, 0.5, 7], dark);
  b.strip('hut-sign', [0, 3.7, hz + 3.55], [3, 0.25, 0.05], b.color, 2);
  // The hall: 90 m east, 60 m long, with its own end walls shaped like the hut's.
  const hx = 90;
  const h0 = -30;
  const L = 60;
  b.floor('hall', hx, 0, h0 - L / 2, 12, L, gray);
  b.wall('hall-w', hx - 6.5, h0, hx - 6.5, h0 - L, 0, 7, 1, steel);
  b.wall('hall-e', hx + 6.5, h0, hx + 6.5, h0 - L, 0, 7, 1, steel);
  holedWall(b, 'hall-s', 'x', h0, hx - 7, hx + 7, 0, 7, [[hx, 3, 0, 3]], steel);
  holedWall(b, 'hall-n', 'x', h0 - L, hx - 7, hx + 7, 0, 7, [[hx, 3, 0, 3]], steel);
  for (let k = 0; k < 5; k++) {
    for (const sx of [-1, 1]) b.add({ id: `column-${k}-${sx > 0 ? 'e' : 'w'}`, type: 'cylinder', position: [hx + sx * 4, 3.5, h0 - 8 - k * 11], radius: 0.6, height: 7, color: dark });
    b.strip(`hall-band-${k}`, [hx, 0.02, h0 - 8 - k * 11], [12, 0.04, 0.4], b.color, 1.2);
  }
  b.enemy('hall-spider', 'spider', [hx, 0.05, h0 - 30]);
  b.pickup('hall-mega', 'megaHealth', [hx, 0.5, h0 - 52]);
  const door = (key: string, at: Vec3, target: string) => b.add({ id: key, type: 'portal', position: at, size: [3, 3], target: b.ref(target), viewDistance: 70 });
  door('hut-in', [0, 1.5, hz + 3], 'hall-in');
  door('hall-in', [hx, 1.5, h0], 'hut-in');
  door('hall-out', [hx, 1.5, h0 - L], 'hut-out');
  door('hut-out', [0, 1.5, hz - 3], 'hall-out');
  b.floor('back-path', 0, 0, hz - 8, 4, 10);
  b.end(0, 0, hz - 18, 8, 10);
});

// 65 Ski Jump (a frictionless in-run, a kicker, a long flight over a chasm to a landing slope)
define(65, 'Ski Jump', (b) => {
  ramp(b, 'in-run', 0, 30, -6, 12, -44, 6, steel, { surface: 'skate' } as Partial<EntityInput>);
  ramp(b, 'kicker', 0, 12, -44, 13.6, -50, 6, orange, { surface: 'skate' } as Partial<EntityInput>);
  b.strip('kicker-lip', [0, 13.7, -50], [6, 0.08, 0.3], hot, 2);
  // The landing hill sits under the measured flight (about 20 m/s off the lip): touch down around 10-20 m out.
  ramp(b, 'landing', 0, 11, -56, -6, -100, 10, gray, { surface: 'skate' } as Partial<EntityInput>);
  for (let k = 1; k <= 4; k++) b.strip(`distance-${k}`, [0, 11 - (k * 8 * 17) / 44 + 0.35, -56 - k * 8], [10, 0.05, 0.3], b.color, 1.2);
  b.floor('outrun', 0, -6, -115, 12, 30, gray);
  b.end(0, -6, -135, 12, 10);
  b.add({ id: 'chasm', type: 'killPlane', position: [0, -9, -70], size: [40, 80] });
  b.floor('chasm-glow', 0, -10, -70, 40, 80, dark, 0.5);
}, 30, 6);

// 66 Data Highway (a long gauntlet: pad chain over the void, crushers, pistons, a ferry, then a surf finale)
define(66, 'Data Highway', (b) => {
  b.floor('runway', 0, 0, -15, 8, 18);
  // 1. Pad chain over the void.
  b.add({ id: 'pad-0', type: 'jumpPad', position: [0, 0.04, -21], radius: 1.2, target: b.at([6, 3.06, -38]), apex: 2.5, guided: true, color: b.color });
  b.floor('pillar-1', 6, 3, -38, 4, 4, steel, 30);
  b.add({ id: 'pad-1', type: 'jumpPad', position: [6, 3.04, -38], radius: 1.2, target: b.at([-6, 6.06, -52]), apex: 2.5, guided: true, color: palette[2] });
  b.floor('pillar-2', -6, 6, -52, 4, 4, steel, 33);
  b.add({ id: 'pad-2', type: 'jumpPad', position: [-6, 6.04, -52], radius: 1.2, target: b.at([0, 4.06, -68]), apex: 2.5, guided: true, color: b.color });
  b.enemy('chain-drone', 'drone', [10, 10, -50]);
  // 2. Crusher corridor (crouch).
  b.floor('deck-1', 0, 4, -70, 10, 12, steel);
  b.checkpoint('cp-1', [0, 5.5, -70], [10, 3, 6], [0, 4.06, -70], 0);
  b.floor('crush-floor', 0, 4, -90, 6, 28, gray);
  b.wall('crush-w', -3.5, -76, -3.5, -104, 4, 7, 1, dark);
  b.wall('crush-e', 3.5, -76, 3.5, -104, 4, 7, 1, dark);
  for (const [i, z, d] of [[0, -82, 1.2], [1, -90, 0.9], [2, -98, 1.5]] as number[][]) {
    b.box(`crusher-${i}`, [0, 8.6, z], [5.6, 4.6, 3], orange);
    b.strip(`crusher-${i}-warn`, [0, 4.02, z], [5.6, 0.04, 3], hot, 1.2);
    b.mover(`crusher-${i}-stroke`, [`crusher-${i}`], [0, 8.6, z], [[0, -1.1, 0]], { duration: d, wait: 0.4, ease: true });
  }
  // 3. Piston lane over a lava trench.
  b.floor('lane', -2.75, 4, -119, 7.5, 30, gray);
  b.lava('trench', 2.5, -119, 3, 30, 2.5);
  b.add({ id: 'trench-lip', type: 'killPlane', position: [2.5, 3.94, -119], size: [3, 30] });
  b.wall('piston-wall', -6.5, -104, -6.5, -134, 4, 6, 1, dark);
  for (const [i, z] of [[0, -110], [1, -118], [2, -126]] as number[][]) {
    b.box(`piston-${i}`, [-5, 5.5, z], [3, 3, 3], i % 2 ? orange : steel);
    b.mover(`piston-${i}-stroke`, [`piston-${i}`], [-5, 5.5, z], [[6, 0, 0]], { duration: 0.5, wait: 1 + i * 0.45, ease: true });
  }
  // 4. The ferry.
  b.floor('deck-2', 0, 4, -138, 10, 8, steel);
  b.checkpoint('cp-2', [0, 5.5, -138], [10, 3, 6], [0, 4.06, -138], 0);
  b.floor('ferry', 0, 4, -145, 6, 6, orange, 0.5);
  b.mover('ferry-run', ['ferry'], [0, 4, -145], [[0, 0, -30]], { duration: 4, wait: 1.5, ease: true });
  b.floor('deck-3', 0, 4, -182, 10, 8, steel);
  b.add({ id: 'deck-3-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 4.05, -182], count: 2, radius: 2, activation: 30, respawn: 25, aggro: 20 });
  // 5. Surf finale: drop off deck 3 onto a two-sided ramp running away from you.
  const ridge = 4 * Math.tan((58 * Math.PI) / 180);
  b.add({ id: 'finale', type: 'surfRamp', position: [0, 0, 0], profile: 'surf', halfWidth: 4, angle: 58, color: b.color, points: smoothPoints([[0, 2 - ridge, -183], [0, 1 - ridge, -195], [0, -8 - ridge, -225], [0, -14 - ridge, -248]]) });
  b.floor('runout', 0, -16, -258, 12, 14, gray);
  b.add(teleporter('finish', 'Return to selector', [0, -16, -262], 'selector-return', white, 0, 4));
  b.add({ id: 'void', type: 'killPlane', position: [0, -25, -140], size: [60, 280] });
  b.floor('void-glow', 0, -26, -140, 60, 280, dark, 0.5);
});

// 67 Freefall (JK's long drops, made a game: dive 150 m down a shaft, slipping past red kill panels, into a pool)
define(67, 'Freefall', (b) => {
  const cz = -30;
  const top = 150;
  b.floor('board', 0, top, -11.5, 4, 11, steel);
  b.wall('shaft-w', -15.5, cz + 15, -15.5, cz - 15, -6, top + 6, 1, dark);
  b.wall('shaft-e', 15.5, cz + 15, 15.5, cz - 15, -6, top + 6, 1, dark);
  b.wall('shaft-s', -16, cz + 15.5, 16, cz + 15.5, -6, top - 2, 1, dark);
  holedWall(b, 'shaft-n', 'x', cz - 15.5, -16, 16, -6, top + 12, [[0, 3, 0.1, 3]], dark);
  for (let k = 1; k <= 9; k++) {
    const y = k * 15;
    b.strip(`depth-w-${k}`, [-14.95, y, cz], [0.1, 0.3, 30], k % 2 ? b.color : palette[2], 2);
    b.strip(`depth-e-${k}`, [14.95, y, cz], [0.1, 0.3, 30], k % 2 ? b.color : palette[2], 2);
  }
  // Kill panels. At 50+ m/s you can only drift a meter or two sideways, so this is a read-it-from-the-top dive: every
  // panel leaves the same north-east column open, narrowing with depth. Line up on the board, then commit.
  const panel = (i: number, x0: number, x1: number, z0: number, z1: number, y: number) => {
    b.box(`panel-${i}`, [(x0 + x1) / 2, y, cz + (z0 + z1) / 2], [x1 - x0, 0.2, z1 - z0], '#c8203f', { glow: 0.8, solid: false } as Partial<EntityInput>);
    b.add({ id: `panel-${i}-kill`, type: 'killPlane', position: [(x0 + x1) / 2, y, cz + (z0 + z1) / 2], size: [x1 - x0, z1 - z0] });
  };
  [[125, 0], [100, 2], [75, 4], [50, 6]].forEach(([y, g], k) => {
    panel(k * 2, -15, g, -15, 15, y);
    panel(k * 2 + 1, g, 15, -g, 15, y);
  });
  for (const [i, y] of [[0, 112], [1, 87], [2, 62], [3, 37]] as number[][]) b.pickup(`shard-${i}`, 'armorShard', [10.5, y, cz - 10.5]);
  // A plank out over the open column: walk off its end (momentum carries you to the north wall, inside the column).
  b.floor('plank-east', 6, top, -16, 10, 1.6, steel);
  b.floor('plank', 10.5, top, -26.4, 1.6, 21, steel);
  b.strip('plank-line', [10.5, top + 0.02, -26.4], [0.2, 0.04, 21], b.color, 2);
  // The pool: water to 0 m in a 6 m deep basin, a ledge on the north side to climb out on.
  b.floor('pool-floor', 0, -6, cz, 30, 30, dark);
  b.add({ id: 'pool', type: 'water', position: [0, 0, cz], maxRadius: 24, cell: 1 });
  b.floor('exit-ledge', 0, -0.2, cz - 13.75, 30, 2.5, steel, 5.8);
  b.floor('out-hall', 0, 0.1, cz - 21, 4, 10);
  b.end(0, 0.1, cz - 31, 8, 10);
}, 150, 8);

// 68 Long Surf (CS surf at length: a 250 m snaking two-sided ramp from 66 m up, with boosts along the way)
define(68, 'Long Surf', (b) => {
  const hw = 5;
  const angle = 60;
  const ridge = hw * Math.tan((angle * Math.PI) / 180);
  const base = 66 - 2 - ridge;
  const pts: Vec3[] = [[0, base, -2], [0, base - 0.5, -14], [0, base - 8, -50], [18, base - 17, -90], [-18, base - 27, -135], [18, base - 37, -180], [0, base - 45, -220], [0, base - 49, -245]];
  b.add({ id: 'snake', type: 'surfRamp', position: [0, 0, 0], profile: 'surf', halfWidth: hw, angle, color: b.color, points: smoothPoints(pts) });
  b.add({ id: 'boost-1', type: 'rampBoost', ramp: b.ref('snake'), from: 60, to: 95, speed: 10, color: b.color });
  b.add({ id: 'boost-2', type: 'rampBoost', ramp: b.ref('snake'), from: 165, to: 200, speed: 10, color: b.color });
  b.floor('runout', 0, base - 49 + ridge - 4, -258, 14, 16, gray);
  b.add(teleporter('finish', 'Return to selector', [0, base - 49 + ridge - 4, -262], 'selector-return', white, 0, 4));
  b.add({ id: 'catch', type: 'killPlane', position: [0, -5, -130], size: [120, 280] });
  b.floor('catch-glow', 0, -6, -130, 120, 280, dark, 0.5);
}, 66, 8);

// 69 Fling (Portal's fling: fall 40 m into a floor portal, come out of a wall portal flying flat across a chasm)
define(69, 'Fling', (b) => {
  const top = 40;
  b.floor('board', 0, top, -10, 4, 8, steel);
  // A tube under the end of the board keeps the fall straight.
  b.wall('tube-w', -2.5, -14, -2.5, -18, 0, top - 2, 1, dark);
  b.wall('tube-e', 2.5, -14, 2.5, -18, 0, top - 2, 1, dark);
  b.wall('tube-n', -3, -18.5, 3, -18.5, 0, top + 3, 1, dark);
  b.wall('tube-s', -3, -13.5, 3, -13.5, 0, top - 2, 1, dark);
  for (let k = 1; k <= 4; k++) b.strip(`tube-ring-${k}`, [0, k * 8, -18], [4, 0.3, 0.1], b.color, 2);
  b.add({ id: 'well', type: 'portal', position: [0, 0.1, -16], rotation: [-90, 0, 0], size: [4, 4], target: b.ref('muzzle'), viewDistance: 120 });
  b.add({ id: 'muzzle', type: 'portal', position: [0, 12, -40], size: [4, 4], target: b.ref('well'), viewDistance: 120 });
  b.box('muzzle-frame-top', [0, 14.3, -40], [5.2, 0.6, 0.6], b.color, { glow: 1.4, solid: false } as Partial<EntityInput>);
  b.box('muzzle-frame-bottom', [0, 9.7, -40], [5.2, 0.6, 0.6], b.color, { glow: 1.4, solid: false } as Partial<EntityInput>);
  b.add({ id: 'under-well', type: 'killPlane', position: [0, -6, -16], size: [6, 6] });
  // The landing hill far across the chasm.
  // The landing hill lies under the flight (about 45 m/s out of the muzzle): touchdown around 60 m out.
  ramp(b, 'landing', 0, 4, -66, -24, -170, 16, gray, { surface: 'skate' } as Partial<EntityInput>);
  for (let k = 1; k <= 6; k++) b.strip(`distance-${k}`, [0, 4 - (k * 15 * 28) / 104 + 0.35, -66 - k * 15], [16, 0.05, 0.3], b.color, 1.2);
  b.floor('outrun', 0, -24, -185, 16, 30, gray);
  b.end(0, -24, -205, 12, 10);
  b.add({ id: 'chasm', type: 'killPlane', position: [0, -32, -110], size: [40, 200] });
  b.floor('chasm-glow', 0, -33, -110, 40, 200, dark, 0.5);
}, 40, 6);

// 70 Convoy (JK's chase across moving craft: three cars at different speeds and heights, hop forward from car to car)
define(70, 'Convoy', (b) => {
  // One shared rhythm: every car takes `d` s per trip and waits `w` s at each end. Car B starts at its far end, so
  // whenever A waits at its end B waits at its start, and when B waits at its end C waits at its start: hop then.
  const d = 6;
  const w = 2.5;
  const cars: [string, number, number, number][] = [
    ['car-a', 0, -12, -55],
    ['car-b', 1.2, -133, 55],
    ['car-c', 2.4, -144, -62],
  ];
  cars.forEach(([key, y, z, run], i) => {
    b.floor(key, 0, y, z, 6, 10, i === 1 ? orange : steel, 0.6);
    b.strip(`${key}-nose`, [0, y + 0.02, z - 4.7], [6, 0.04, 0.3], b.color, 2);
    b.mover(`${key}-run`, [key], [0, y, z], [[0, 0, run]], { duration: d, wait: w, ease: true });
  });
  b.floor('terminal', 0, 2.4, -223.5, 12, 23, steel);
  b.end(0, 2.4, -240, 12, 10);
  for (const [i, x, z] of [[0, -12, -40], [1, 12, -90], [2, -12, -140], [3, 12, -190]] as number[][]) b.enemy(`escort-${i}`, 'drone', [x, 7, z], { activation: 40, aggro: 30 } as Partial<EntityInput>);
  b.add({ id: 'void', type: 'killPlane', position: [0, -10, -120], size: [60, 260] });
  b.floor('void-glow', 0, -11, -120, 60, 260, dark, 0.5);
});

// 71 Cannonball (an extreme jump pad: a 100 m high arc over 150 m to an island in the sky)
define(71, 'Cannonball', (b) => {
  b.floor('breech', 0, 0, -16, 10, 20, steel);
  b.add({ id: 'barrel', type: 'cylinder', position: [0, 1.5, -22], radius: 2.6, innerRadius: 2.1, height: 3, arc: 290, color: orange }); // open toward you
  b.add({ id: 'cannon', type: 'jumpPad', position: [0, 0.04, -22], radius: 1.8, target: b.at([0, 60.06, -170]), apex: 100, guided: true, color: hot });
  for (let k = 1; k <= 6; k++) b.add({ id: `tracer-${k}`, type: 'cylinder', position: [0, 2 + k * 12, -22 - k * 7], radius: 1.4, innerRadius: 1.2, height: 0.2, color: b.color, glow: 1.6, solid: false, rotation: [90, 0, 0] } as EntityInput);
  b.floor('island', 0, 60, -170, 22, 22, gray, 8);
  b.add({ id: 'island-rock', type: 'cylinder', position: [0, 52, -170], radius: 9, height: 8, color: dark });
  b.add({ id: 'island-crawlers', type: 'enemySpawn', enemy: 'crawler', position: [0, 60.05, -174], count: 3, radius: 4, activation: 30, respawn: 25, aggro: 20 });
  b.pickup('island-mega', 'megaHealth', [6, 60.5, -176]);
  b.add(teleporter('finish', 'Return to selector', [0, 60, -178], 'selector-return', white, 0, 3));
  b.add({ id: 'sky-catch', type: 'killPlane', position: [0, -10, -100], size: [80, 220] });
});

// 72 Velodrome (a banked skate oval with boosts on both straights; fly off the far turn onto the exit perch)
define(72, 'Velodrome', (b) => {
  const cz = -70;
  const R = 18;
  const S = 30; // half the straight
  const k = 0.5523 * R;
  const points: { p: Vec3; in: Vec3; out: Vec3 }[] = [
    { p: [-R, 0, S], in: [0, 0, k], out: [0, 0, -k] },
    { p: [-R, 0, -S], in: [0, 0, k], out: [0, 0, -k] },
    { p: [0, 0, -S - R], in: [-k, 0, 0], out: [k, 0, 0] },
    { p: [R, 0, -S], in: [0, 0, -k], out: [0, 0, k] },
    { p: [R, 0, S], in: [0, 0, -k], out: [0, 0, k] },
    { p: [0, 0, S + R], in: [k, 0, 0], out: [-k, 0, 0] },
  ];
  b.add({ id: 'track', type: 'surfRamp', position: [0, 0, cz], profile: 'halfpipe', halfWidth: 5, depth: 4, surface: 'skate', shader: 'neon', color: b.color, closed: true, points });
  b.add({ id: 'boost-west', type: 'rampBoost', ramp: b.ref('track'), from: 4, to: 2 * S - 4, speed: 12, color: b.color });
  const half = 2 * S + Math.PI * R;
  b.add({ id: 'boost-east', type: 'rampBoost', ramp: b.ref('track'), from: half + 4, to: half + 2 * S - 4, speed: 12, color: b.color });
  b.floor('bridge', 0, 6, -12, 6, 12, steel);
  b.floor('infield', 0, -0.3, cz, 2 * R - 10.4, 2 * S, dark);
  // Jump off the north wall at full speed: the perch sits just behind it, a little above the rim.
  b.floor('perch', 0, 3, cz - S - R - 18, 30, 22, steel);
  b.end(0, 3, cz - S - R - 34, 10, 10);
  b.add({ id: 'outside', type: 'killPlane', position: [0, -4, cz - 8], size: [80, 140] });
  b.floor('outside-glow', 0, -5, cz - 8, 80, 140, dark, 0.5);
}, 6, 6);

// 73 Retreat (a rail shooter: a cart rolls 150 m on its own once you board; crawlers pour in behind and ahead)
define(73, 'Retreat', (b) => {
  const go = b.flag('go');
  const L = 150;
  b.floor('dock', 0, 0, -7, 8, 2, steel);
  b.floor('cart', 0, 0, -12, 8, 8, orange, 0.6);
  b.box('cart-rail-w', [-3.8, 0.5, -12], [0.4, 1, 8], steel);
  b.box('cart-rail-e', [3.8, 0.5, -12], [0.4, 1, 8], steel);
  b.box('cart-rail-n', [0, 0.12, -15.8], [7.2, 0.24, 0.4], steel); // a curb you can step over at the station
  b.mover('cart-run', ['cart', 'cart-rail-w', 'cart-rail-e', 'cart-rail-n'], [0, 0, -12], [[0, 0, -L]], { mode: 'once', active: go, duration: 45, ease: true });
  b.trigger('board', go, [0, 1.2, -12], [6, 2, 5], true);
  for (const sx of [-1, 1]) b.strip(`rail-${sx > 0 ? 'e' : 'w'}`, [sx * 4.5, -0.8, -12 - L / 2], [0.3, 0.2, L + 8], b.color, 1.6);
  // Side platforms along the track where the waves come from.
  for (let i = 0; i < 6; i++) {
    const z = -35 - i * 24;
    const sx = i % 2 ? 1 : -1;
    b.floor(`ledge-${i}`, sx * 13, 0, z, 10, 12, gray);
    b.add({ id: `wave-${i}`, type: 'enemySpawn', enemy: i % 3 === 2 ? 'drone' : 'crawler', position: [sx * 13, i % 3 === 2 ? 5 : 0.05, z], count: 3, radius: 3, activation: 40, respawn: 0, aggro: 40, when: go } as EntityInput);
    b.add({ id: `ledge-${i}-ramp`, type: 'box', position: [sx * 6.3, -0.35, z], size: [3.4, 0.7, 4], color: steel });
  }
  b.floor('station', 0, 0, -12 - L - 8, 12, 8, steel);
  b.end(0, 0, -12 - L - 17, 10, 10);
  b.trigger('rearm', go, [0, 1, 6], [10, 2, 8], false);
  b.add({ id: 'void', type: 'killPlane', position: [0, -8, -90], size: [60, 200] });
  b.floor('void-glow', 0, -9, -90, 60, 200, dark, 0.5);
});

// 74 Siege (Quake's hold-the-room: step on the plate and the exit grinds open over 30 s while waves keep coming)
define(74, 'Siege', (b) => {
  const cz = -30;
  const siege = b.flag('siege');
  b.floor('approach', 0, 0, -10.5, 6, 9);
  b.floor('arena', 0, 0, cz, 30, 30, gray);
  holedWall(b, 'arena-s', 'x', cz + 15.5, -16, 16, 0, 7, [[0, 5, 0, 4]], dark);
  holedWall(b, 'arena-n', 'x', cz - 15.5, -16, 16, 0, 7, [[0, 5, 0, 4]], dark);
  holedWall(b, 'arena-w', 'z', -15.5, cz - 16, cz + 16, 0, 7, [[cz, 4, 0, 3.5]], dark);
  holedWall(b, 'arena-e', 'z', 15.5, cz - 16, cz + 16, 0, 7, [[cz, 4, 0, 3.5]], dark);
  b.add({ id: 'plate', type: 'cylinder', position: [0, 0.05, cz], radius: 2, height: 0.1, color: hot, glow: 0.8, solid: false });
  b.trigger('plate-trigger', siege, [0, 1, cz], [3.6, 2, 3.6], true);
  b.box('in-gate', [0, 9.5, cz + 15.5], [5.4, 4, 1.2], hot);
  b.mover('in-gate-drop', ['in-gate'], [0, 9.5, cz + 15.5], [[0, -7.5, 0]], { mode: 'once', active: siege, duration: 0.5, ease: true });
  b.box('out-gate', [0, 2, cz - 15.5], [5.4, 4, 1.2], hot);
  b.mover('out-gate-rise', ['out-gate'], [0, 2, cz - 15.5], [[0, 4.2, 0]], { mode: 'once', active: siege, duration: 30, ease: false });
  for (const [i, x, z] of [[0, -21, cz], [1, 21, cz]] as number[][]) {
    b.floor(`pen-${i}`, x, 0, z, 10, 8, dark);
    b.add({ id: `pen-${i}-wave`, type: 'enemySpawn', enemy: 'crawler', position: [x, 0.05, z], count: 2, radius: 2, activation: 50, respawn: 9, aggro: 60, when: siege } as EntityInput);
  }
  b.add({ id: 'air-wave', type: 'enemySpawn', enemy: 'drone', position: [0, 9, cz], count: 1, radius: 10, activation: 50, respawn: 14, aggro: 60, when: siege } as EntityInput);
  for (const [i, x, z] of [[0, -11, cz - 11], [1, 11, cz - 11], [2, -11, cz + 11], [3, 11, cz + 11]] as number[][]) {
    b.box(`pillar-${i}`, [x, 2, z], [2, 4, 2], steel);
    b.pickup(`health-${i}`, 'health', [x + (x > 0 ? -2 : 2), 0.5, z]);
    b.pickup(`armor-${i}`, 'armorShard', [x, 0.5, z + (z > cz ? -2 : 2)]);
  }
  for (let k = 0; k < 10; k++) b.strip(`clock-${k}`, [-4.5 + k, 6.6, cz - 14.9], [0.6, 0.4, 0.1], k < 5 ? b.color : palette[1], 1.6);
  b.floor('out-hall', 0, 0, cz - 21, 6, 10);
  b.end(0, 0, cz - 31, 10, 10);
  b.trigger('rearm', siege, [0, 1, 6], [10, 2, 8], false);
});

// 75 Tightrope (a 0.8 m skate beam falling 50 m over 150 m: any strafe slides you off its edge; east gusts shove you onto the corner)
define(75, 'Tightrope', (b) => {
  const y0 = 59;
  const y1 = 9;
  const z0 = -6;
  const z1 = -156;
  ramp(b, 'beam', 0, y0, z0, y1, z1, 0.8, b.color, { surface: 'skate' } as Partial<EntityInput>);
  const slope = (y1 - y0) / (z0 - z1);
  for (let i = 0; i < 4; i++) {
    const z = -40 - i * 30;
    const y = y0 + slope * (z0 - z) + 0.6;
    b.add({ id: `gust-${i}`, type: 'accelZone', position: [0, y, z], rotation: [0, 90, 0], size: [2, 2, 2], speed: 9, duration: 0.25, color: palette[0] });
    b.box(`gust-${i}-fan`, [3, y, z], [0.4, 2, 2], steel); // every gust blows from the east: lean into it
  }
  b.floor('top', 0, y0, -3, 4, 6, steel);
  b.floor('slowdown', 0, y1 - 0.5, z1 - 20, 10, 40, gray);
  b.end(0, y1 - 0.5, z1 - 45, 10, 10);
  b.add({ id: 'abyss', type: 'killPlane', position: [0, -5, -90], size: [60, 200] });
  b.floor('abyss-glow', 0, -6, -90, 60, 200, dark, 0.5);
}, 59, 6);

// 76 Lift Fight (the elevator ambush: an open lift climbs 60 m in 25 s while drones come at you; fall off and it's gone)
define(76, 'Lift Fight', (b) => {
  const up = b.flag('up');
  // The lift sits flush in a cutout in the yard (no step onto a moving body).
  b.floor('yard-front', 0, 0, -8.5, 30, 5, gray);
  b.floor('yard-back', 0, 0, -25.5, 30, 17, gray);
  b.floor('yard-w', -9.05, 0, -14, 11.9, 6, gray);
  b.floor('yard-e', 9.05, 0, -14, 11.9, 6, gray);
  b.floor('lift', 0, 0, -14, 6, 6, orange, 0.3);
  for (const [i, x, z] of [[0, -2.8, -11.2], [1, 2.8, -11.2], [2, -2.8, -16.8], [3, 2.8, -16.8]] as number[][]) b.box(`lift-post-${i}`, [x, 1.3, z], [0.3, 2, 0.3], steel);
  b.trigger('lift-trigger', up, [0, 1.3, -14], [5, 2, 5], true);
  b.mover('lift-climb', ['lift', 'lift-post-0', 'lift-post-1', 'lift-post-2', 'lift-post-3'], [0, 0, -14], [[0, 60, 0]], { mode: 'once', active: up, duration: 25, ease: true });
  for (let k = 1; k <= 5; k++) {
    const tint = k % 2 ? b.color : palette[2];
    b.strip(`shaft-ring-${k}-w`, [-4.5, k * 12, -14], [0.3, 0.3, 9], tint, 1.4);
    b.strip(`shaft-ring-${k}-e`, [4.5, k * 12, -14], [0.3, 0.3, 9], tint, 1.4);
    if (k < 5) b.strip(`shaft-ring-${k}-n`, [0, k * 12, -18.5], [9, 0.3, 0.3], tint, 1.4); // the top ring stays open toward the deck
    b.strip(`shaft-ring-${k}-s`, [0, k * 12, -9.5], [9, 0.3, 0.3], tint, 1.4);
  }
  for (const [i, y, x] of [[0, 18, 12], [1, 32, -12], [2, 46, 12]] as number[][]) b.add({ id: `ambush-${i}`, type: 'enemySpawn', enemy: 'drone', position: [x, y, -14], count: 2, radius: 3, activation: 60, respawn: 0, aggro: 60, when: up } as EntityInput);
  b.floor('top-deck', 0, 60, -21, 10, 8, steel);
  b.end(0, 60, -30, 10, 10);
  b.trigger('rearm', up, [0, 1, 6], [10, 2, 8], false);
});

// 77 Pinball (a skate table: bumpers fling you about; hit all three targets to raise the exit gate)
define(77, 'Pinball', (b) => {
  const cz = -31;
  const hits = ['a', 'b', 'c'].map((k) => b.flag(`target-${k}`));
  b.floor('table', 0, 0, cz, 30, 50, gray, 0.5, { surface: 'skate' } as Partial<EntityInput>);
  for (const [k, x0, z0, x1, z1] of [['w', -15.5, cz + 25, -15.5, cz - 25], ['e', 15.5, cz + 25, 15.5, cz - 25]] as [string, number, number, number, number][]) b.wall(`table-${k}`, x0, z0, x1, z1, 0, 3, 1, dark);
  holedWall(b, 'table-s', 'x', cz + 25.5, -16, 16, 0, 3, [[0, 5, 0, 3]], dark);
  holedWall(b, 'table-n', 'x', cz - 25.5, -16, 16, 0, 3, [[0, 4, 0, 3]], dark);
  // Bumpers: a post with a kick zone around it.
  const bumpers: [number, number, number][] = [[-6, cz + 8, 135], [6, cz + 8, -135], [0, cz - 2, 180], [-8, cz - 12, 60], [8, cz - 12, -60], [0, cz - 18, 0]];
  bumpers.forEach(([x, z, yaw], i) => {
    b.add({ id: `bumper-${i}`, type: 'cylinder', position: [x, 0.75, z], radius: 1.2, height: 1.5, color: hot, glow: 0.6 } as EntityInput);
    b.add({ id: `bumper-${i}-kick`, type: 'accelZone', position: [x, 1, z], rotation: [0, yaw, 0], size: [5, 2, 5], speed: 18, color: hot });
  });
  // Targets on the walls: flung into one, it lights.
  const targets: [number, number][] = [[-14.6, cz - 4], [14.6, cz - 4], [-14.6, cz - 20]];
  targets.forEach(([x, z], i) => {
    b.box(`target-${i}`, [x, 1.5, z], [0.3, 2, 3], palette[i], { glow: 1.2, solid: false } as Partial<EntityInput>);
    b.trigger(`target-${i}-hit`, hits[i], [x + (x > 0 ? -0.8 : 0.8), 1.5, z], [1.6, 3, 3.4], true);
    b.trigger(`target-${i}-rearm`, hits[i], [0, 1, 6], [10, 2, 8], false);
  });
  b.box('exit-gate', [0, 1.5, cz - 25.5], [4.2, 3, 1.2], hot);
  b.mover('exit-gate-rise', ['exit-gate'], [0, 1.5, cz - 25.5], [[0, 3.2, 0]], { mode: 'once', active: hits.join(' '), duration: 1, ease: true });
  b.floor('apron', 0, 0, -6.5, 6, 1);
  b.floor('out-hall', 0, 0, cz - 31, 5, 10);
  b.end(0, 0, cz - 41, 10, 10);
});

// 78 Bullet Train (a 30 m/s skate slalom: one open lane per gate, then a ramp over a chasm that needs the speed)
define(78, 'Bullet Train', (b) => {
  b.floor('tube', 0, 0, -146, 12, 280, gray, 0.5, { surface: 'skate' } as Partial<EntityInput>);
  b.wall('tube-w', -6.5, -6, -6.5, -286, 0, 5, 1, dark);
  b.wall('tube-e', 6.5, -6, 6.5, -286, 0, 5, 1, dark);
  b.add({ id: 'launch', type: 'accelZone', position: [0, 1, -18], size: [12, 2, 8], speed: 30, color: b.color });
  const gates: number[] = [1, 0, 2, 1, 0];
  gates.forEach((open, g) => {
    const z = -70 - g * 40;
    for (let lane = 0; lane < 3; lane++) {
      if (lane === open) {
        b.strip(`gate-${g}-open`, [(lane - 1) * 4, 0.03, z + 12], [3.6, 0.04, 6], b.color, 2);
        continue;
      }
      b.box(`gate-${g}-block-${lane}`, [(lane - 1) * 4, 2, z], [4, 4, 1.5], hot);
    }
  });
  ramp(b, 'kicker', 0, 0, -276, 4, -296, 12, gray, { surface: 'skate' } as Partial<EntityInput>);
  b.floor('landing', 0, -4, -354, 16, 72, gray);
  b.end(0, -4, -395, 12, 10);
  b.add({ id: 'chasm', type: 'killPlane', position: [0, -20, -307], size: [40, 22] });
  b.floor('chasm-glow', 0, -21, -307, 40, 22, dark, 0.5);
});

// 79 Spire (pad by pad around a 100 m tower, drones circling; a slip drops you back to the yard)
define(79, 'Spire', (b) => {
  const cz = -40;
  b.floor('yard', 0, 0, -38, 44, 64, gray);
  b.add({ id: 'tower', type: 'cylinder', position: [0, 45, cz], radius: 6, height: 90, color: dark });
  for (let k = 1; k <= 7; k++) b.add({ id: `tower-band-${k}`, type: 'cylinder', position: [0, k * 12, cz], radius: 6.05, height: 0.3, color: k % 2 ? b.color : palette[2], glow: 1.2, solid: false } as EntityInput);
  const ledges: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 2;
    ledges.push([Math.cos(a) * 11, 12 + k * 12, cz + Math.sin(a) * 11]);
  }
  b.add({ id: 'pad-start', type: 'jumpPad', position: [0, 0.04, -14], radius: 1.2, target: b.at([ledges[0][0], ledges[0][1] + 0.06, ledges[0][2]]), apex: 3, guided: true, color: b.color });
  ledges.forEach(([x, y, z], k) => {
    b.floor(`ledge-${k}`, x, y, z, 4, 4, steel, 0.6);
    const last = k + 1 === ledges.length;
    const next: Vec3 = last ? [0, 90, cz] : ledges[k + 1]; // the last ledge is above the crown: hop down onto it
    b.add({ id: `pad-${k}`, type: 'jumpPad', position: [x, y + 0.04, z], radius: 1.1, target: b.at([next[0], next[1] + 0.06, next[2]]), apex: last ? 2 : 3, guided: true, color: k % 2 ? b.color : palette[2] });
  });
  b.add({ id: 'crown', type: 'cylinder', position: [0, 89.75, cz], radius: 7, height: 0.5, color: steel });
  b.add(teleporter('finish', 'Return to selector', [0, 90, cz], 'selector-return', white, 0, 3));
  for (const [i, y] of [[0, 30], [1, 55], [2, 80]] as number[][]) b.add({ id: `circlers-${i}`, type: 'enemySpawn', enemy: 'drone', position: [0, y, cz], count: 2, radius: 14, activation: 40, respawn: 20, aggro: 30 } as EntityInput);
});

// 80 Cascade (a downhill sprint: 14 slabs zigzagging 70 m down a cliff; run off each edge at full speed, steer to the next)
define(80, 'Cascade', (b) => {
  const n = 14;
  const step = 11; // slab start to slab start: 8 m slab + 3 m gap (running off an edge carries ~6 m over a 5 m drop)
  b.floor('brink', 0, 75, -9, 6, 6, steel);
  for (let i = 0; i < n; i++) {
    const x = i % 2 ? 3.2 : -3.2; // no straight line: a straight run is on the edge of every slab
    const y = 70 - i * 5;
    const z = -16 - i * step;
    b.floor(`slab-${i}`, x, y, z, 6, 8, i % 2 ? steel : gray, 1);
    b.strip(`slab-${i}-lip`, [x, y + 0.02, z - 3.8], [6, 0.04, 0.3], b.color, 2);
  }
  const zEnd = -16 - n * step;
  b.floor('base', 0, 0, zEnd - 4, 16, 24, gray);
  b.end(0, 0, zEnd - 21, 10, 10);
  b.add({ id: 'abyss', type: 'killPlane', position: [0, -12, zEnd / 2], size: [60, -zEnd + 40] });
  b.floor('abyss-glow', 0, -13, zEnd / 2, 60, -zEnd + 40, dark, 0.5);
}, 75, 6);

// 81 Halfpipe Leap (a halfpipe that ends in mid-air: keep to its center and you fly the gap into the next one)
define(81, 'Halfpipe Leap', (b) => {
  b.add({ id: 'pipe-1', type: 'surfRamp', position: [0, 0, 0], profile: 'halfpipe', halfWidth: 5, depth: 3, surface: 'skate', shader: 'neon', color: b.color, points: smoothPoints([[0, 20, -6], [0, 19.5, -14], [0, 10, -50], [0, 7, -72], [0, 7.5, -80]]) } as EntityInput);
  b.add({ id: 'pipe-1-boost', type: 'rampBoost', ramp: b.ref('pipe-1'), from: 10, to: 30, speed: 8, color: b.color });
  b.add({ id: 'pipe-2', type: 'surfRamp', position: [0, 0, 0], profile: 'halfpipe', halfWidth: 6, depth: 3, surface: 'skate', shader: 'neon', color: palette[2], points: smoothPoints([[0, 2, -94], [0, 1.5, -110], [0, 0, -150]]) } as EntityInput);
  b.floor('outrun', 0, 0, -165, 12, 30, gray, 0.7, { surface: 'skate' } as Partial<EntityInput>);
  b.end(0, 0, -185, 10, 10);
  b.add({ id: 'gap', type: 'killPlane', position: [0, -10, -100], size: [40, 120] });
  b.floor('gap-glow', 0, -11, -100, 40, 120, dark, 0.5);
}, 20, 8);

// 82 Sump (Quake's underwater passages: the way on is a tunnel under the wall between two flooded pools)
define(82, 'Sump', (b) => {
  b.floor('poolside', 0, 0, -9, 10, 6);
  // Pool A z -12..-30, pool B z -40..-58: floors 6 m down, water to 0, joined by a 3 m tunnel at the bottom.
  b.floor('pool-a-floor', 0, -6, -21, 10, 18, dark);
  b.floor('pool-b-floor', 0, -6, -49, 10, 18, dark);
  b.wall('pools-w', -5.5, -12, -5.5, -58, -6, 1.5, 1, dark);
  b.wall('pools-e', 5.5, -12, 5.5, -58, -6, 1.5, 1, dark);
  b.box('entry-face', [0, -3, -11.5], [10, 6, 1], dark);
  b.box('dam-top', [0, -1, -35], [10, 5, 10], steel);
  b.box('dam-w', [-3.5, -4.5, -35], [3, 3, 10], steel);
  b.box('dam-e', [3.5, -4.5, -35], [3, 3, 10], steel);
  b.floor('tunnel-floor', 0, -6, -35, 4, 10, dark);
  b.strip('tunnel-lights-w', [-1.9, -4.5, -35], [0.1, 0.2, 10], b.color, 2);
  b.strip('tunnel-lights-e', [1.9, -4.5, -35], [0.1, 0.2, 10], b.color, 2);
  // Water cells are 1 m around its position: offset half a cell so every wall face (all on whole meters) is a cell edge.
  b.add({ id: 'water', type: 'water', position: [0.5, 0, -21.5], maxRadius: 40, cell: 1 });
  b.pickup('air-shard', 'armorShard', [0, -5, -35]);
  b.floor('exit-ledge', 0, -0.2, -59.5, 10, 3, steel, 5.8);
  b.floor('out-hall', 0, 0, -66, 5, 10);
  b.end(0, 0, -76, 10, 10);
});

// 83 Ramp Ladder (boost, kicker, fly to the next shelf up; three times)
define(83, 'Ramp Ladder', (b) => {
  let y = 0;
  let z = -6;
  for (let i = 0; i < 4; i++) {
    b.floor(`shelf-${i}`, 0, y, z - 10, 10, 20, i % 2 ? steel : gray, 0.7, { surface: 'skate' } as Partial<EntityInput>);
    if (i === 0) b.add({ id: `boost-${i}`, type: 'accelZone', position: [0, y + 1, z - 8], size: [10, 2, 6], speed: 24, color: b.color }); // one boost: the skate shelves carry it up the ladder
    ramp(b, `kicker-${i}`, 0, y, z - 20, y + 3, z - 28, 10, b.color, { surface: 'skate' } as Partial<EntityInput>);
    z -= 28 + 8; // the skate shelves bleed a little speed each climb: keep the gaps short
    y += 3;
  }
  b.floor('summit', 0, y, z - 10, 14, 20, steel);
  b.end(0, y, z - 25, 10, 10);
  b.add({ id: 'drop', type: 'killPlane', position: [0, -10, -110], size: [40, 240] });
  b.floor('drop-glow', 0, -11, -110, 40, 240, dark, 0.5);
});

// 84 Cover Dash (a 120 m yard under drone fire from a far balcony: run cover to cover)
define(84, 'Cover Dash', (b) => {
  b.floor('yard', 0, 0, -66, 24, 120, gray);
  b.wall('yard-w', -12.5, -6, -12.5, -126, 0, 4, 1, dark);
  b.wall('yard-e', 12.5, -6, 12.5, -126, 0, 4, 1, dark);
  for (let i = 0; i < 8; i++) {
    const z = -18 - i * 13;
    const x = [-6, 5, -2, 7, -7, 2, -5, 6][i];
    b.box(`cover-${i}`, [x, 1.25, z], [5, 2.5, 1], steel);
    if (i % 2) b.pickup(`cover-${i}-health`, 'health', [x, 0.5, z + 1.6]);
  }
  b.floor('balcony', 0, 8, -132, 24, 10, dark);
  b.add({ id: 'gunners', type: 'enemySpawn', enemy: 'drone', position: [0, 11, -132], count: 3, radius: 6, activation: 40, respawn: 15, aggro: 80 } as EntityInput);
  ramp(b, 'balcony-ramp', 9, 0, -111, 8, -127, 5, steel);
  b.end(0, 8, -142, 24, 10);
});

// 85 Ziggurat (climb a stepped pyramid, one jump per tier, while crawlers pour down from the top)
define(85, 'Ziggurat', (b) => {
  const cz = -40;
  b.floor('plaza', 0, 0, -22, 40, 32, gray);
  for (let t = 0; t < 6; t++) {
    const w = 30 - t * 5;
    b.box(`tier-${t}`, [0, (t + 1) * 1 - 0.5, cz - 6], [w, 1, w], t % 2 ? steel : gray);
    b.strip(`tier-${t}-edge`, [0, (t + 1) * 1 + 0.02, cz - 6 + w / 2 - 0.2], [w, 0.04, 0.3], b.color, 1.6);
  }
  b.add({ id: 'pourers', type: 'enemySpawn', enemy: 'crawler', position: [0, 5.05, cz - 16], count: 4, radius: 1, activation: 35, respawn: 8, aggro: 40 } as EntityInput);
  b.add(teleporter('finish', 'Return to selector', [0, 6, cz - 6], 'selector-return', white, 0, 3));
  b.pickup('base-armor', 'armorShard', [-8, 0.5, -12]);
});

for (const [number, name, build, startY, entryWidth] of bays) build(bay(number, name, startY, entryWidth));

const zone = parseZone({
  version: 1, id, name: 'Level Design Lab', grid: false,
  ambient: { sky: '#cedaed', ground: '#706c86' },
  sky: { zenith: '#151827', horizon: '#3b3150', ground: '#1b1c28', fogNear: 120, fogFar: 190 },
  entities,
});
const dir = new URL(`../content/zones/${id}/`, import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('zone.json', dir), serializeZone(zone));
console.log(`${id}: ${entities.length} entities`);
