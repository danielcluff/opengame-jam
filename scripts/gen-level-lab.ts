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

// Selector deck: 4 rows of 5 numbered cubes.
entities.push(
  deck('selector-deck', OX, 0, OZ - 14, 70, 60, dark),
  { id: 'spawn', type: 'spawn', position: [OX, 0.06, OZ + 10] },
  { id: 'selector-checkpoint', type: 'checkpoint', position: [OX, 1, OZ + 6], size: [16, 4, 10], spawn: 'spawn' },
  { id: 'fall-reset', type: 'killPlane', position: [OX, -60, OZ - 600], size: [3000, 3000] },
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
  function floor(key: string, x: number, top: number, z: number, width: number, length: number, tint = gray, depth = 0.7) {
    add(deck(key, x, top, z, width, length, tint, depth));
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
  b.floor('approach', 0, 0, -9, 10, 6);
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
