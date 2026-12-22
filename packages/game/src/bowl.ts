import * as THREE from 'three/webgpu';
import { bowlShellGeometry, colorNumber, cylinderGeometry, sharedGlassSurface, type Entity, type ZoneSet } from '@game/engine';
import type { AssetProvider } from './assets';
import type { Combat } from './combat/combat';
import { prefractureReady, readyPieces, readySet, type FractureSet, type FractureSystem } from './fracture/fracture';

type Bowl = Extract<Entity, { type: 'bowlShell' }>;
type Floor = Extract<Entity, { type: 'cylinder' }>;
type Shatterable = Bowl | Floor;

/** Flag that removes the arena's glass floor (`bowl-base`) after the Emberclaw's final slam shatters it. */
export const ARENA_FLOOR_BROKEN_FLAG = 'collector-floor-broken';
/** Fracture tag on the fishbowl's shards, so the arena can end just them when the boss fight begins. */
export const BOWL_SHARD_TAG = 'bowl';

/**
 * The glass bowl's shatter (fracture/fracture.ts): the Disintegrator's blast throws the shards out from the beam's
 * impact point (the liquid surface) in every direction; they land and lie around the arena, then fizzle out.
 */
export const bowlShatterTuning = {
  /** 240 shards: half the size of the original 120. */
  pieces: 240,
  /** Outward speed (m/s) away from the impact point, extra upward speed, random spin (rad/s). */
  speed: 12,
  up: 7,
  spin: 1.6,
  /** Pull into the abyss (m/s², 0 = off): toward a point `outward` m further out than the piece, `depth` below the bowl. */
  pull: 0,
  outward: 60,
  depth: -220,
  /** Pieces below this height (relative to the bowl) are dropped; ones still around after `life` s fizzle out. */
  killBelow: -90,
  life: 60,
};

/** Shatter tuning for a flag-broken glass cylinder (flat disc): fewer pieces than the bowl, still thrown outward. */
export const floorShatterTuning = {
  pieces: 120,
  speed: 13,
  up: 6,
  spin: 2.0,
  killBelow: -90,
  life: 60,
};

const keyOf = (zone: string, def: Shatterable) =>
  def.type === 'bowlShell'
    ? `bowl:${zone}/${def.id}:${bowlShatterTuning.pieces}:${def.thickness}:${def.profile.flat().join(',')}`
    : `floor:${zone}/${def.id}:${floorShatterTuning.pieces}:${def.radius}:${def.height}:${def.segments}:${def.arc}:${def.innerRadius}:${def.topRadius ?? def.radius}:${def.anchor}`;

/** Voronoi jobs still running (so a break before the prefracture finishes still gets the giant shards). */
const pending = new Map<string, Promise<FractureSet>>();

/** Even-area Voronoi seeds over a flat cylinder disc (golden-angle spiral, radius sqrt(k)). */
function floorSeeds(def: Floor, count: number) {
  const outer = Math.min(def.radius, def.topRadius ?? def.radius);
  const inner = Math.min(def.innerRadius ?? 0, outer * 0.999);
  let seed = 20261219;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const seeds: THREE.Vector3[] = [];
  for (let k = 0; k < count; k++) {
    const r = Math.sqrt(inner * inner + (outer * outer - inner * inner) * ((k + 0.5) / count));
    const a = k * 2.39996 + rnd() * 0.25;
    seeds.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  return seeds;
}

/** Voronoi seeds spread evenly over the shell (by area): even shards, none spanning half the bowl. */
function shellSeeds(def: Bowl, count: number) {
  const { profile, thickness } = def;
  const lengths = profile.slice(1).map(([r, y], i) => {
    const [r0, y0] = profile[i];
    return Math.hypot(r - r0, y - y0) * (r + r0) / 2; // ring area / π
  });
  const total = lengths.reduce((a, b) => a + b, 0);
  let seed = 20261218;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const seeds: THREE.Vector3[] = [];
  for (let k = 0; k < count; k++) {
    let t = ((k + 0.25 + rnd() * 0.5) / count) * total;
    let row = 0;
    while (row < lengths.length - 1 && t > lengths[row]) t -= lengths[row++];
    const f = Math.min(1, t / lengths[row]);
    const [r0, y0] = profile[row];
    const [r1, y1] = profile[row + 1];
    const r = r0 + (r1 - r0) * f - thickness / 2;
    const a = k * 2.39996 + rnd() * 0.3; // golden angle: no two neighbours in the same direction
    seeds.push(new THREE.Vector3(r * Math.cos(a), y0 + (y1 - y0) * f, r * Math.sin(a)));
  }
  return seeds;
}

/** Fracture every shatterable bowl when its zone loads (ZoneAssets provider), so the break is instant. */
export const bowlFractureProvider: AssetProvider = {
  urls: () => [],
  prepare: (def, zone) => {
    if (def.type !== 'bowlShell' && def.type !== 'cylinder') return;
    if (!('shatterOn' in def) || !def.shatterOn) return;
    const sdef = def as Shatterable;
    const isBowl = sdef.type === 'bowlShell';
    const count = isBowl ? bowlShatterTuning.pieces : floorShatterTuning.pieces;
    const seeds = isBowl ? shellSeeds(sdef, count) : floorSeeds(sdef, count);
    const geometry = isBowl
      ? bowlShellGeometry(sdef).geometry
      : cylinderGeometry(sdef.radius, sdef.innerRadius, sdef.height, sdef.arc, sdef.segments, sdef.glass, sdef.topRadius ?? sdef.radius, sdef.anchor).render;
    const key = keyOf(zone, sdef);
    const p = prefractureReady(key, geometry, { count, seedPoints: seeds, approximate: true });
    pending.set(key, p);
    p.finally(() => {
      if (pending.get(key) === p) pending.delete(key);
    }).catch(() => {});
    geometry.dispose();
    // The glass both are built with (buildBowl, the cylinder's `glass`)
    return p.then((set) => readyPieces(set, sharedGlassSurface({ texture: 'clear' })), () => {});
  },
};

/** The flat-shard fallback used only when no fracture set exists at all (no fracture system / failed job). */
function fallbackShards(inst: { object: THREE.Object3D }, def: Shatterable, combat: Combat, tint: number) {
  if (def.type === 'bowlShell') {
    for (let i = 0; i < 40; i++) {
      const angle = i * 2.39996;
      const [radius, y] = def.profile[Math.floor(i / 40 * (def.profile.length - 1)) + 1];
      const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const at = inst.object.localToWorld(outward.clone().multiplyScalar(radius).setY(y));
      combat.vfx.shard(at, outward.multiplyScalar(7 + i % 5).setY(4 + i % 7), 0.9 + i % 4 * 0.55, tint);
    }
    return;
  }
  const outer = Math.min(def.radius, def.topRadius ?? def.radius);
  for (let i = 0; i < 48; i++) {
    const angle = i * 2.39996;
    const radius = Math.sqrt((i + 0.5) / 48) * outer;
    const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const at = inst.object.localToWorld(outward.clone().multiplyScalar(radius));
    combat.vfx.shard(at, outward.multiplyScalar(7 + i % 5).setY(4 + i % 7), 0.9 + i % 4 * 0.55, tint);
  }
}

/** Play the breakup while the intact shell/glass floor is still present, before the flag rebuilds the arena. */
export function shatterBowls(world: ZoneSet, combat: Combat, flag: string, fracture?: FractureSystem) {
  for (const inst of world.entities()) {
    const def = inst.def;
    if (def.type !== 'bowlShell' && def.type !== 'cylinder') continue;
    if (!('shatterOn' in def) || !def.shatterOn || def.shatterOn.flag !== flag) continue;
    const sdef = def as Shatterable;
    const isBowl = sdef.type === 'bowlShell';
    if (isBowl) {
      const liquid = inst.object.getObjectByName('bowl-liquid');
      if (liquid && sdef.shatterOn?.drainTo) {
        combat.vfx.drain(liquid, inst.object.localToWorld(new THREE.Vector3(...sdef.shatterOn.drainTo)));
        combat.sfx.playBowlDrain();
      }
    }
    const tint = colorNumber(sdef.color);
    const key = keyOf(inst.key.slice(0, inst.key.indexOf('/')), sdef);
    const glass = isBowl
      ? (inst.object.children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh | undefined)
      : ((inst.object as THREE.Mesh).isMesh ? (inst.object as THREE.Mesh) : undefined);
    if (fracture && glass) {
      inst.object.updateWorldMatrix(true, false);
      const base = inst.object.getWorldPosition(new THREE.Vector3());
      const matrix = inst.object.matrixWorld.clone();
      const material = glass.material as THREE.Material;
      const origin = base.clone();
      if (sdef.type === 'bowlShell') origin.setY(base.y + (sdef.liquidLevel ?? sdef.profile[0][1])); // the beam's impact point
      const spawn = (set: FractureSet) => {
        const t = isBowl ? bowlShatterTuning : floorShatterTuning;
        fracture.shatter(set, matrix, material, tint, {
          origin,
          speed: t.speed, up: t.up, spin: t.spin, life: t.life, killY: base.y + t.killBelow,
          pull: isBowl && bowlShatterTuning.pull > 0
            ? { center: base, outward: bowlShatterTuning.outward, depth: base.y + bowlShatterTuning.depth, accel: bowlShatterTuning.pull }
            : undefined,
          tint, selfCollide: false, boxShape: 0.5, spark: false, density: 0.3,
          tag: isBowl ? BOWL_SHARD_TAG : undefined,
        });
      };
      const set = readySet(key);
      if (set) spawn(set);
      else {
        const job = pending.get(key);
        if (job) job.then(spawn, () => fallbackShards(inst, sdef, combat, tint));
        else fallbackShards(inst, sdef, combat, tint);
      }
      inst.object.visible = false; // the flag rebuilds the arena without it right after
    } else {
      // No fracture system: the old flat shards
      fallbackShards(inst, sdef, combat, tint);
    }
    if (isBowl) {
      combat.sfx.playBowlShatter();
      combat.hud.message('Bowl shattered. Take a blue pad into the basin.');
    }
  }
}
